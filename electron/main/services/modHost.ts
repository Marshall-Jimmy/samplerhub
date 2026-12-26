/**
 * 主进程模组宿主（Mod Host）
 *
 * 职责：
 * 1. 模组包落盘管理（<userData>/mods/<id>/），避免大体积模组代码塞爆 localStorage 配额。
 * 2. main.js 主进程入口隔离沙箱执行（Node vm.Script + 2s 同步超时），提供受限 api：
 *    ipc.handle / ipc.invoke / db.query / db.insert / fs（沙箱目录）/ classifier.registerRule / storage / notifications。
 * 3. 生命周期自动回收：停用模组时自动清理其注册的 RPC handler、定时器、模组新增的分类规则与事件资源。
 * 4. 权威权限校验：所有 mod:* 数据/文件/网络/IPC 请求均在主进程依据磁盘 manifest.permissions 校验权限。
 */
import { logger } from './logger';

import { app, ipcMain, net, Notification } from 'electron';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { IPC_CHANNELS } from '../../../shared/types/ipc.types';
import type { IpcContext } from './ipcTypes';
import { parseMidiFile, isMidiFile } from './midiParser';
import { listBackups, createBackup } from './backupService';
import { perfMonitor } from './performanceMonitor';
import { ModKvStore } from './modKvStore';

interface ModHostStateFile {
  enabled: Record<string, boolean>;
}

interface MainModuleRuntime {
  modObj: any;
  api: any;
  deactivate?: (api: any) => any;
  disposables: Set<() => void>;
  timers: Set<ReturnType<typeof setTimeout> | ReturnType<typeof setInterval>>;
}

// 渲染端每次启用由主进程签发一次性能力令牌；所有 mod:* 数据通道需携带对应 modId 的令牌。
// 令牌只存在于该次启用的 api 闭包中，不挂载 window，降低跨模组身份冒用风险。
const modCapabilityTokens = new Map<string, string>();
function mintCapabilityToken(modId: string): string {
  const token = crypto.randomBytes(24).toString('hex');
  modCapabilityTokens.set(modId, token);
  return token;
}
function requireCapability(payload: any, modId: string): void {
  const expected = modCapabilityTokens.get(modId);
  if (!expected || typeof payload?.capabilityToken !== 'string' || payload.capabilityToken !== expected) {
    throw new Error('Invalid mod capability token: 模组未激活或调用来源不受信任');
  }
}

let ctxRef: IpcContext | null = null;
const mainRuntimes = new Map<string, MainModuleRuntime>();
const mainRpcHandlers = new Map<string, Map<string, (...args: any[]) => any>>();
const modClassifierRuleIds = new Map<string, number[]>();

function getModsRoot(): string {
  const dir = path.join(app.getPath('userData'), 'mods');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function getModDataRoot(modId: string): string {
  const dir = path.join(app.getPath('userData'), 'mods-data');
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, safeModId(modId));
}

function safeModId(id: unknown): string {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(id) || id.includes('..')) {
    throw new Error('无效的模组 ID（仅允许字母、数字、点、下划线、连字符）');
  }
  return id;
}

function stateFile(): string {
  return path.join(getModsRoot(), 'state.json');
}

function readState(): ModHostStateFile {
  try {
    const raw = JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
    if (raw && typeof raw.enabled === 'object' && raw.enabled) return raw;
  } catch { /* ignore */ }
  return { enabled: {} };
}

function writeState(s: ModHostStateFile): void {
  fs.writeFileSync(stateFile(), JSON.stringify(s, null, 2), 'utf8');
}

function getModDir(modId: string): string {
  return path.join(getModsRoot(), safeModId(modId));
}

function readManifest(modId: string): any | null {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(getModDir(modId), 'manifest.json'), 'utf8'));
    if (!raw || typeof raw !== 'object') return null;
    return { ...raw, permissions: Array.isArray(raw.permissions) ? raw.permissions : [] };
  } catch {
    return null;
  }
}

function getPerms(modId: string): Set<string> {
  const m = readManifest(modId);
  return new Set<string>(Array.isArray(m?.permissions) ? m.permissions : []);
}

function requirePerm(modId: string, perm: string): void {
  const perms = getPerms(modId);
  if (!perms.has(perm)) {
    throw new Error(`Permission denied: 模组需要权限 "${perm}"`);
  }
}

// ── 沙箱文件系统路径解析（严格限制在模组自己的数据目录内） ──
function resolveSandboxPath(modId: string, relPath: unknown): string {
  const base = path.resolve(getModDataRoot(modId));
  const rel = typeof relPath === 'string' && relPath.trim() ? relPath : '.';
  const target = path.resolve(base, rel);
  if (target !== base && !target.startsWith(base + path.sep)) {
    throw new Error('拒绝访问：路径超出模组沙箱目录');
  }
  return target;
}

// ── 数据库访问（参数化 + 只读校验 + 表/列白名单） ──
function dbQuery(modId: string, sqlText: unknown, params?: unknown): any[] {
  requirePerm(modId, 'library:read');
  if (!ctxRef?.sqlite || typeof sqlText !== 'string' || !sqlText.trim()) throw new Error('无效的 SQL 查询');
  const sqlite = ctxRef.sqlite;
  const stmt = sqlite.prepare(sqlText);
  if (!stmt.readonly) throw new Error('db.query 仅允许只读 SELECT 查询（写入请使用 db.insert）');
  if (Array.isArray(params)) return stmt.all(...params);
  if (params && typeof params === 'object') return stmt.all(params as Record<string, unknown>);
  if (params !== undefined) return stmt.all(params);
  return stmt.all();
}

function dbInsert(modId: string, table: unknown, data: unknown): { changes: number; lastInsertRowid: number } {
  requirePerm(modId, 'library:write');
  if (!ctxRef?.sqlite) throw new Error('数据库未初始化');
  if (typeof table !== 'string' || !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(table) || table.startsWith('sqlite_')) {
    throw new Error('非法的表名');
  }
  if (table === 'samples' || table === 'migrations') {
    throw new Error('出于数据完整性保护，不允许直接插入该核心表');
  }
  const sqlite = ctxRef.sqlite;
  const exists = sqlite.prepare('SELECT name FROM sqlite_master WHERE type = ? AND name = ?').get('table', table);
  if (!exists) throw new Error(`表不存在: ${table}`);
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('data 必须是对象');

  const cols = (sqlite.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string }>).map(c => c.name);
  const entries = Object.entries(data).filter(([k]) => cols.includes(k));
  if (entries.length === 0) throw new Error('没有可写入的有效字段');

  const colSql = entries.map(([k]) => `"${k}"`).join(', ');
  const placeholders = entries.map(() => '?').join(', ');
  const stmt = sqlite.prepare(`INSERT INTO "${table}" (${colSql}) VALUES (${placeholders})`);
  const info = stmt.run(...entries.map(([, v]) => (v === undefined ? null : v)));
  return { changes: Number(info.changes || 0), lastInsertRowid: Number(info.lastInsertRowid || 0) };
}

// ── KV 存储（主进程磁盘，按 manifest.permissions 权威校验） ──
let kvStore: ModKvStore | null = null;
function getKvStore(): ModKvStore {
  if (!kvStore) {
    kvStore = new ModKvStore({
      rootDir: path.join(app.getPath('userData'), 'mods-data'),
      getPermissions: (modId) => Array.from(getPerms(modId)),
    });
  }
  return kvStore;
}

// ── 通用 App IPC 代理（显式白名单 + 权限 + 参数校验） ──
async function invokeAppInternal(modId: string, channel: string, args: any[]): Promise<any> {
  if (!ctxRef?.sqlite) throw new Error('数据库未初始化');
  const sqlite = ctxRef.sqlite;
  const a0: any = args[0];

  const mapSample = (r: any) => ({
    id: r.id,
    filePath: r.file_path,
    fileName: r.file_name,
    fileSize: r.file_size,
    duration: r.duration,
    sampleRate: r.sample_rate,
    bpm: r.bpm,
    key: r.key,
    categoryId: r.category_id,
    isFavorite: !!r.is_favorite,
    playCount: r.play_count,
    fileType: r.file_type,
  });

  switch (channel) {
    case 'categories:get':
      requirePerm(modId, 'library:read');
      return sqlite.prepare('SELECT id, name, parent_id AS parentId, sort_order AS sortOrder, (SELECT COUNT(*) FROM samples s WHERE s.category_id = c.id) AS sampleCount FROM categories c ORDER BY sort_order ASC, name ASC').all();
    case 'tags:get':
      requirePerm(modId, 'library:read');
      return sqlite.prepare('SELECT * FROM tags ORDER BY name ASC').all();
    case 'folders:get':
    case 'folders:getTree':
      requirePerm(modId, 'library:read');
      return sqlite.prepare('SELECT * FROM watched_folders').all();
    case 'playlists:get':
      requirePerm(modId, 'library:read');
      return sqlite.prepare('SELECT * FROM playlists ORDER BY created_at DESC').all();
    case 'smartFolders:get':
      requirePerm(modId, 'library:read');
      try { return sqlite.prepare('SELECT * FROM smart_folders ORDER BY sort_order ASC').all(); } catch { return []; }
    case 'ucs:getCategories':
      requirePerm(modId, 'library:read');
      try { return sqlite.prepare('SELECT * FROM ucs_categories ORDER BY sort_order ASC').all(); } catch { return []; }
    case 'ucs:getSubcategories':
      requirePerm(modId, 'library:read');
      try { return sqlite.prepare('SELECT * FROM ucs_categories WHERE parent_id IS NOT NULL ORDER BY sort_order ASC').all(); } catch { return []; }
    case 'favorites:get':
      requirePerm(modId, 'library:read');
      return (sqlite.prepare('SELECT * FROM samples WHERE is_favorite = 1 ORDER BY last_played_at DESC LIMIT 500').all() as any[]).map(mapSample);
    case 'recent:get':
      requirePerm(modId, 'library:read');
      return (sqlite.prepare('SELECT * FROM samples WHERE last_played_at IS NOT NULL ORDER BY last_played_at DESC LIMIT 100').all() as any[]).map(mapSample);
    case 'samples:get':
    case 'samples:getPaginated': {
      requirePerm(modId, 'library:read');
      const limit = Math.max(1, Math.min(1000, Math.trunc(Number(a0?.limit ?? (typeof a0 === 'number' ? a0 : 200)) || 200)));
      const offset = Math.max(0, Math.trunc(Number(a0?.offset ?? args[1] ?? 0) || 0));
      const total = (sqlite.prepare('SELECT COUNT(*) AS c FROM samples').get() as any).c;
      const rows = sqlite.prepare('SELECT * FROM samples ORDER BY id DESC LIMIT ? OFFSET ?').all(limit, offset).map(mapSample);
      return channel === 'samples:getPaginated' ? { items: rows, samples: rows, total, offset, limit } : rows;
    }
    case 'samples:getById':
    case 'samples:getSampleById': {
      requirePerm(modId, 'library:read');
      const id = Math.trunc(Number(a0?.id ?? a0));
      if (!Number.isFinite(id) || id <= 0) return null;
      const r = sqlite.prepare('SELECT * FROM samples WHERE id = ?').get(id) as any;
      return r ? mapSample(r) : null;
    }
    case 'samples:search': {
      requirePerm(modId, 'library:read');
      const f = (a0?.filters && typeof a0.filters === 'object') ? a0.filters : (a0 || {});
      const q = typeof f.query === 'string' ? f.query.trim() : (typeof a0 === 'string' ? a0.trim() : '');
      const limit = Math.max(1, Math.min(1000, Math.trunc(Number(f.limit || 100))));
      const offset = Math.max(0, Math.trunc(Number(f.offset || 0)));
      const where: string[] = [];
      const params: any[] = [];
      if (q) { where.push('file_name LIKE ?'); params.push(`%${q}%`); }
      if (f.categoryId != null && Number.isFinite(Number(f.categoryId))) {
        where.push('(category_id = ? OR category_id IN (SELECT id FROM categories WHERE parent_id = ?))');
        params.push(Number(f.categoryId), Number(f.categoryId));
      }
      const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
      const total = (sqlite.prepare(`SELECT COUNT(*) AS c FROM samples ${whereSql}`).get(...params) as any).c;
      const rows = (sqlite.prepare(`SELECT * FROM samples ${whereSql} ORDER BY id DESC LIMIT ? OFFSET ?`).all(...params, limit, offset) as any[]).map(mapSample);
      return { items: rows, samples: rows, total, limit, offset };
    }
    case 'classify:rules':
    case 'rules:get':
      requirePerm(modId, 'library:read');
      return sqlite.prepare('SELECT * FROM classification_rules ORDER BY priority DESC, id ASC').all();
    case 'usage:getStats':
      requirePerm(modId, 'library:read');
      return {
        sampleCount: (sqlite.prepare('SELECT COUNT(*) AS c FROM samples').get() as any).c,
        categoryCount: (sqlite.prepare('SELECT COUNT(*) AS c FROM categories').get() as any).c,
        favoriteCount: (sqlite.prepare('SELECT COUNT(*) AS c FROM samples WHERE is_favorite = 1').get() as any).c,
      };
    case 'perf:getMetrics':
      requirePerm(modId, 'library:read');
      return {
        startupTime: perfMonitor.getStartupTime(),
        memory: process.memoryUsage(),
        sampleCount: (sqlite.prepare('SELECT COUNT(*) FROM samples').pluck().get() as number),
        metrics: perfMonitor.getMetrics(),
      };
    case 'midi:parse':
      requirePerm(modId, 'audio:engine');
      return await parseMidiFile(String(a0?.filePath || a0 || ''));
    case 'midi:getPreview': {
      requirePerm(modId, 'audio:engine');
      const fp = String(a0?.filePath || a0 || '');
      if (!isMidiFile(fp)) throw new Error('Not a MIDI file');
      const { Midi } = await import('@tonejs/midi');
      const buf = await fsp.readFile(fp);
      const midi = new Midi(buf);
      const tracks = midi.tracks.map((track: any) => ({
        name: track.name || `Track ${(track.channel ?? 0) + 1}`,
        channel: track.channel,
        notes: track.notes.map((n: any) => ({ midi: n.midi, time: n.time, duration: n.duration, velocity: n.velocity, name: n.name })),
        instrument: track.instrument?.name || null,
      }));
      return {
        duration: midi.duration,
        tracks,
        header: {
          tempos: midi.header.tempos.map((t: any) => ({ bpm: t.bpm, time: t.time ?? t.ticks })),
          timeSignatures: midi.header.timeSignatures.map((ts: any) => ({ timeSignature: ts.timeSignature, time: ts.time ?? ts.ticks })),
        },
      };
    }
    case 'samples:updateRatingNotes': {
      requirePerm(modId, 'library:write');
      const sid = Math.trunc(Number(a0?.sampleId ?? a0?.id));
      if (!Number.isFinite(sid) || sid <= 0) throw new Error('无效的 sampleId');
      if (a0?.rating !== undefined) sqlite.prepare('UPDATE samples SET rating = ? WHERE id = ?').run(Number(a0.rating), sid);
      if (a0?.notes !== undefined) sqlite.prepare('UPDATE samples SET notes = ? WHERE id = ?').run(String(a0.notes), sid);
      return { success: true, updated: true };
    }
    case 'samples:getAudioSegments':
    case 'getAudioSegments': {
      if (!getPerms(modId).has('audio:engine') && !getPerms(modId).has('library:read')) {
        throw new Error('Permission denied: 需要权限 "audio:engine" 或 "library:read"');
      }
      const sid = Math.trunc(Number(a0?.sampleId ?? a0));
      if (!Number.isFinite(sid) || sid <= 0) return [];
      try { return sqlite.prepare('SELECT * FROM audio_segments WHERE sample_id = ? ORDER BY start_time ASC').all(sid); }
      catch { return []; }
    }
    case 'audio:analyzeFile': {
      requirePerm(modId, 'audio:engine');
      const fp = String(a0?.filePath || a0 || '');
      if (!fp || !fs.existsSync(fp)) throw new Error('音频文件不存在');
      const { analyzeAudioFile } = await import('./audioAnalyzer');
      const res: any = await analyzeAudioFile(fp);
      return { ...res, features: res.features || res };
    }
    case 'samples:semanticSearch': {
      if (!getPerms(modId).has('library:read') && !getPerms(modId).has('audio:engine')) {
        throw new Error('Permission denied: 需要权限 "library:read"');
      }
      const kws: string[] = Array.isArray(a0?.keywords) ? a0.keywords : (a0?.query ? [String(a0.query)] : []);
      const limit = Math.max(1, Math.min(200, Number(a0?.limit || 20)));
      const out: any[] = [];
      for (const kw of kws.slice(0, 12)) {
        const word = String(kw).split(/\s+/)[0];
        if (!word) continue;
        const rows = sqlite.prepare('SELECT * FROM samples WHERE file_name LIKE ? LIMIT ?').all(`%${word}%`, limit) as any[];
        out.push(...rows.map(mapSample));
        if (out.length >= limit) break;
      }
      return out.slice(0, limit);
    }
    case 'backup:list':
      requirePerm(modId, 'library:read');
      return listBackups();
    case 'backup:create':
      requirePerm(modId, 'library:write');
      return await createBackup();

    // ── 写入操作（library:write） ──
    case 'favorites:toggle': {
      requirePerm(modId, 'library:write');
      const id = Math.trunc(Number(a0?.sampleId ?? a0?.id ?? a0));
      if (!Number.isFinite(id) || id <= 0) throw new Error('无效的 sampleId');
      sqlite.prepare('UPDATE samples SET is_favorite = 1 - is_favorite WHERE id = ?').run(id);
      return !!(sqlite.prepare('SELECT is_favorite FROM samples WHERE id = ?').pluck().get(id));
    }
    case 'tags:create': {
      requirePerm(modId, 'library:write');
      const name = String(typeof a0 === 'string' ? a0 : a0?.name || '').trim();
      if (!name) throw new Error('标签名称不能为空');
      const color = String(a0?.color || '#007AFF');
      const info = sqlite.prepare('INSERT INTO tags (name, color, created_at) VALUES (?, ?, ?)').run(name, color, Math.floor(Date.now() / 1000));
      return { id: Number(info.lastInsertRowid), name, color };
    }
    case 'rules:create': {
      requirePerm(modId, 'library:write');
      const r = a0 || {};
      const info = sqlite.prepare('INSERT INTO classification_rules (name, pattern, rule_type, target_category_id, priority, is_active) VALUES (?, ?, ?, ?, ?, ?)')
        .run(String(r.name || 'Mod Rule'), String(r.pattern || ''), String(r.ruleType || r.rule_type || 'keyword'), Number(r.targetCategoryId || r.target_category_id || 1), Number(r.priority || 0), r.isActive === false ? 0 : 1);
      return { id: Number(info.lastInsertRowid) };
    }
    case 'rules:delete': {
      requirePerm(modId, 'library:write');
      const id = Math.trunc(Number(a0?.id ?? a0));
      sqlite.prepare('DELETE FROM classification_rules WHERE id = ?').run(id);
      return true;
    }
    default:
      // 若目标是本模组注册的主进程 RPC 处理器，直接转发
      if (mainRpcHandlers.get(modId)?.has(channel)) {
        return await mainRpcHandlers.get(modId)!.get(channel)!(...args);
      }
      throw new Error(`IPC channel '${channel}' is not allowed for mods`);
  }
}

// ── 网络请求（走主进程 net.fetch，无浏览器 CORS 限制，校验 network 权限） ──
async function httpProxy(modId: string, payload: any): Promise<any> {
  requirePerm(modId, 'network');
  const { url, method = 'GET', headers = {}, body, params, timeout = 20000, responseType = 'json' } = payload || {};
  const u = new URL(String(url || ''));
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('仅允许 http/https 网络请求');
  if (params && typeof params === 'object') {
    for (const [k, v] of Object.entries(params)) u.searchParams.set(k, String(v));
  }
  const ms = Math.max(1000, Math.min(60000, Number(timeout) || 20000));
  const ctrl = new AbortController();
  const tid = setTimeout(() => ctrl.abort(), ms);
  try {
    const res = await net.fetch(u.toString(), {
      method: String(method).toUpperCase(),
      headers: headers as Record<string, string>,
      body: body !== undefined && String(method).toUpperCase() !== 'GET' && String(method).toUpperCase() !== 'HEAD' ? body : undefined,
      signal: ctrl.signal,
    });
    const respHeaders: Record<string, string> = {};
    res.headers.forEach((v, k) => { respHeaders[k] = v; });
    let data: any;
    if (responseType === 'arraybuffer') {
      data = new Uint8Array(await res.arrayBuffer());
    } else {
      const text = await res.text();
      if (responseType === 'text') data = text;
      else { try { data = JSON.parse(text); } catch { data = text; } }
    }
    return { ok: res.ok, status: res.status, statusText: res.statusText, headers: respHeaders, data, url: res.url };
  } finally {
    clearTimeout(tid);
  }
}

// ── 主进程模组沙箱执行 ──
function transformEsmForScript(code: string): string {
  return code
    .replace(/(^|\n)\s*import\s+[^\n;]*from\s+['"][^'"]+['"]\s*;?/g, '$1// (mod import stripped, use api.*)')
    .replace(/(^|\n)\s*export\s+default\s+/g, '$1module.exports = ')
    .replace(/(^|\n)\s*export\s+(async\s+)?function\s+/g, '$1$2function ')
    .replace(/(^|\n)\s*export\s+(const|let|var|class)\s+/g, '$1$2 ')
    + '\n;({ __modExports: module.exports, __activate: (typeof activate === "function" ? activate : undefined), __deactivate: (typeof deactivate === "function" ? deactivate : undefined) });';
}

function createMainSandboxTimers(modId: string, state: MainModuleRuntime) {
  const timers = state.timers;
  return {
    setTimeout: (fn: (...a: any[]) => void, ms?: number, ...args: any[]) => {
      const h = setTimeout(() => { timers.delete(h); try { fn(...args); } catch (e) { logger.error(`[Mod:${modId}] timer error`, e); } }, Number(ms) || 0);
      timers.add(h);
      return h;
    },
    clearTimeout: (h: any) => { clearTimeout(h); timers.delete(h); },
    setInterval: (fn: (...a: any[]) => void, ms?: number, ...args: any[]) => {
      const h = setInterval(() => { try { fn(...args); } catch (e) { logger.error(`[Mod:${modId}] interval error`, e); } }, Number(ms) || 10);
      timers.add(h);
      return h;
    },
    clearInterval: (h: any) => { clearInterval(h); timers.delete(h); },
  };
}

function buildMainApi(modId: string, state: MainModuleRuntime): any {
  const prefix = `[ModMain:${modId}]`;
  return {
    logger: {
      info: (...args: any[]) => logger.info(prefix, ...args),
      warn: (...args: any[]) => logger.warn(prefix, ...args),
      error: (...args: any[]) => logger.error(prefix, ...args),
    },
    ipc: {
      handle: (channel: string, handler: (...args: any[]) => any) => {
        if (typeof channel !== 'string' || !channel || channel.length > 120) throw new Error('非法的 IPC channel 名称');
        if (typeof handler !== 'function') throw new Error('handler 必须是函数');
        if (!mainRpcHandlers.has(modId)) mainRpcHandlers.set(modId, new Map());
        mainRpcHandlers.get(modId)!.set(channel, handler);
        const dispose = () => { mainRpcHandlers.get(modId)?.delete(channel); };
        state.disposables.add(dispose);
        return dispose;
      },
      invoke: async (channel: string, ...args: any[]) => {
        if (mainRpcHandlers.get(modId)?.has(channel)) {
          return await mainRpcHandlers.get(modId)!.get(channel)!(...args);
        }
        return await invokeAppInternal(modId, channel, args);
      },
    },
    db: {
      query: async (sqlText: string, params?: any) => dbQuery(modId, sqlText, params),
      insert: async (table: string, data: Record<string, any>) => dbInsert(modId, table, data),
    },
    fs: {
      readFile: async (relPath: string) => {
        const p = resolveSandboxPath(modId, relPath);
        return await fsp.readFile(p, 'utf8');
      },
      writeFile: async (relPath: string, content: string) => {
        const p = resolveSandboxPath(modId, relPath);
        if (Buffer.byteLength(String(content), 'utf8') > 10 * 1024 * 1024) throw new Error('文件超过 10MB 限制');
        await fsp.mkdir(path.dirname(p), { recursive: true });
        await fsp.writeFile(p, String(content), 'utf8');
        return true;
      },
      list: async (relPath = '.') => {
        const p = resolveSandboxPath(modId, relPath);
        await fsp.mkdir(p, { recursive: true });
        const list = await fsp.readdir(p, { withFileTypes: true });
        return list.map(d => ({ name: d.name, isDirectory: d.isDirectory() }));
      },
    },
    storage: {
      get: (key: string) => getKvStore().get(modId, key),
      set: (key: string, val: any) => { getKvStore().set(modId, key, val); },
      remove: (key: string) => { getKvStore().remove(modId, key); },
    },
    classifier: {
      registerRule: (rule: any) => {
        requirePerm(modId, 'library:write');
        if (!ctxRef?.sqlite) throw new Error('数据库未初始化');
        const sqlite = ctxRef.sqlite;
        let targetId = Number(rule?.targetCategoryId || 0);
        if (!targetId && rule?.category) {
          const row = sqlite.prepare('SELECT id FROM categories WHERE name = ? LIMIT 1').get(String(rule.category)) as any;
          targetId = row?.id || 0;
        }
        if (!targetId) targetId = (sqlite.prepare('SELECT id FROM categories ORDER BY sort_order ASC LIMIT 1').get() as any)?.id || 1;
        const pattern = String(rule?.pattern || (rule?.match?.toString().match(/includes\(['"](.+?)['"]\)/)?.[1] || ''));
        if (!pattern) throw new Error('classifier.registerRule 需要 pattern 关键字');
        const info = sqlite.prepare('INSERT INTO classification_rules (name, pattern, rule_type, target_category_id, priority, is_active) VALUES (?, ?, ?, ?, ?, 1)')
          .run(String(rule.name || `${modId}-rule`), pattern, String(rule.ruleType || rule.type || 'keyword'), targetId, Number(rule.priority ?? 100));
        const id = Number(info.lastInsertRowid);
        if (!modClassifierRuleIds.has(modId)) modClassifierRuleIds.set(modId, []);
        modClassifierRuleIds.get(modId)!.push(id);
        return id;
      },
    },
    notifications: {
      show: (title: string, opts?: any) => {
        try {
          if (Notification.isSupported()) {
            const body = typeof opts === 'string' ? opts : (opts?.body || opts?.description || '');
            new Notification({ title: String(title), body: String(body) }).show();
          }
        } catch { /* ignore */ }
      },
    },
  };
}

async function activateMainModule(modId: string): Promise<void> {
  if (mainRuntimes.has(modId)) return;
  const dir = getModDir(modId);
  const mainPath = path.join(dir, 'main.js');
  if (!fs.existsSync(mainPath)) return;

  const code = fs.readFileSync(mainPath, 'utf8');
  const state: MainModuleRuntime = { modObj: null, api: null, disposables: new Set(), timers: new Set() };

  const moduleObj: { exports: any } = { exports: {} };
  const timersApi = createMainSandboxTimers(modId, state);
  const sandbox: Record<string, any> = {
    module: moduleObj,
    exports: moduleObj.exports,
    console: { log: (...a: any[]) => logger.info(`[Mod:${modId}]`, ...a), warn: (...a: any[]) => logger.warn(`[Mod:${modId}]`, ...a), error: (...a: any[]) => logger.error(`[Mod:${modId}]`, ...a) },
    setTimeout: timersApi.setTimeout,
    clearTimeout: timersApi.clearTimeout,
    setInterval: timersApi.setInterval,
    clearInterval: timersApi.clearInterval,
    TextEncoder,
    TextDecoder,
    URL,
    URLSearchParams,
    setImmediate: undefined,
  };
  // codeGeneration.strings=false 阻止沙箱内部通过 eval / new Function / constructor.constructor
  // 动态编译字符串逃逸出 vm 上下文获取 Node process/require
  const vmContext = vm.createContext(sandbox, {
    name: `mod-sandbox-${modId}`,
    codeGeneration: { strings: false, wasm: false },
  });

  try {
    const script = new vm.Script(transformEsmForScript(code), { filename: `mod://${modId}/main.js` });
    const evalRes: any = script.runInContext(vmContext, { timeout: 2000 });
    const modObj = moduleObj.exports?.default && typeof moduleObj.exports.default === 'object' ? moduleObj.exports.default : (moduleObj.exports || {});
    const activateFn = (typeof modObj.activate === 'function' && modObj.activate) || (typeof evalRes?.__activate === 'function' && evalRes.__activate);
    const deactivateFn = (typeof modObj.deactivate === 'function' && modObj.deactivate) || (typeof evalRes?.__deactivate === 'function' && evalRes.__deactivate);
    const api = buildMainApi(modId, state);
    state.modObj = modObj;
    state.api = api;
    state.deactivate = deactivateFn ? deactivateFn.bind(modObj) : undefined;
    mainRuntimes.set(modId, state);

    if (activateFn) {
      await Promise.race([
        Promise.resolve(activateFn.call(modObj, api)),
        new Promise((_, rej) => setTimeout(() => rej(new Error('主进程模组 activate 超时(8s)')), 8000)),
      ]);
    }
    logger.info(`[ModHost] 主进程模组已激活: ${modId}`);
  } catch (err) {
    logger.error(`[ModHost] 主进程模组激活失败: ${modId}`, err);
    await deactivateMainModule(modId);
    throw err;
  }
}

async function deactivateMainModule(modId: string): Promise<void> {
  modCapabilityTokens.delete(modId);
  const state = mainRuntimes.get(modId);
  if (state) {
    mainRuntimes.delete(modId);
    try { if (state.deactivate) await state.deactivate(state.api); } catch (e) { logger.warn(`[ModHost] ${modId} deactivate 警告:`, e); }
    for (const fn of Array.from(state.disposables).reverse()) { try { fn(); } catch { /* noop */ } }
    state.disposables.clear();
    for (const t of state.timers) { try { clearTimeout(t as any); clearInterval(t as any); } catch { /* noop */ } }
    state.timers.clear();
  }
  mainRpcHandlers.delete(modId);

  // 清理该模组注入的分类规则
  const ruleIds = modClassifierRuleIds.get(modId);
  if (ruleIds && ruleIds.length > 0 && ctxRef?.sqlite) {
    try {
      const del = ctxRef.sqlite.prepare('DELETE FROM classification_rules WHERE id = ?');
      for (const id of ruleIds) del.run(id);
    } catch { /* noop */ }
    modClassifierRuleIds.delete(modId);
  }
}

// ── 磁盘包操作 ──
async function savePackage(payload: any): Promise<{ id: string }> {
  const manifestIn = payload?.manifest || {};
  const id = safeModId(manifestIn.id);
  const dir = getModDir(id);
  fs.mkdirSync(dir, { recursive: true });

  const manifest = {
    id,
    name: String(manifestIn.name || id),
    version: String(manifestIn.version || '1.0.0'),
    author: String(manifestIn.author || 'Unknown'),
    description: String(manifestIn.description || ''),
    ...(manifestIn.apiVersion ? { apiVersion: String(manifestIn.apiVersion) } : {}),
    ...(manifestIn.minAppVersion ? { minAppVersion: String(manifestIn.minAppVersion) } : {}),
    ...(manifestIn.homepage ? { homepage: String(manifestIn.homepage) } : {}),
    permissions: Array.isArray(manifestIn.permissions) ? manifestIn.permissions.map(String) : [],
    ...(manifestIn.entry ? { entry: manifestIn.entry } : {}),
    ...(manifestIn.hooks ? { hooks: manifestIn.hooks } : {}),
  };

  const prevState = readState();
  const enabled = payload.enabled !== undefined ? !!payload.enabled : prevState.enabled[id] !== false;

  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  if (typeof payload.rendererCode === 'string') {
    fs.writeFileSync(path.join(dir, 'renderer.js'), payload.rendererCode, 'utf8');
  }
  if (typeof payload.styles === 'string' && payload.styles.length > 0) {
    fs.writeFileSync(path.join(dir, 'styles.css'), payload.styles, 'utf8');
  } else if (payload.styles === null) {
    try { fs.unlinkSync(path.join(dir, 'styles.css')); } catch { /* noop */ }
  }
  if (typeof payload.mainCode === 'string' && payload.mainCode.length > 0) {
    fs.writeFileSync(path.join(dir, 'main.js'), payload.mainCode, 'utf8');
  } else if (payload.mainCode === null) {
    try { fs.unlinkSync(path.join(dir, 'main.js')); } catch { /* noop */ }
  }

  prevState.enabled[id] = enabled;
  writeState(prevState);
  return { id };
}

async function listPackages(): Promise<any[]> {
  const root = getModsRoot();
  const entries = fs.readdirSync(root, { withFileTypes: true });
  const st = readState();
  const out: any[] = [];
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    let id: string;
    try { id = safeModId(e.name); } catch { continue; }
    const manifest = readManifest(id);
    if (!manifest) continue;
    const dir = path.join(root, id);
    let code = '';
    try { code = fs.readFileSync(path.join(dir, 'renderer.js'), 'utf8'); } catch { /* main-only mod */ }
    let styles = '';
    try { styles = fs.readFileSync(path.join(dir, 'styles.css'), 'utf8'); } catch { /* none */ }
    let mainCode: string | undefined;
    try { mainCode = fs.readFileSync(path.join(dir, 'main.js'), 'utf8'); } catch { /* none */ }
    out.push({ manifest, enabled: st.enabled[id] !== false, code, styles, mainCode });
  }
  return out;
}

export function registerModHostHandlers(ctx: IpcContext): void {
  ctxRef = ctx;

  ipcMain.handle(IPC_CHANNELS.MOD_LIST, async () => {
    try { return { success: true, data: await listPackages() }; }
    catch (e: any) { return { success: false, error: e?.message || String(e) }; }
  });

  ipcMain.handle(IPC_CHANNELS.MOD_INSTALL, async (_ev, payload: any) => {
    try { return { success: true, data: await savePackage(payload) }; }
    catch (e: any) { return { success: false, error: e?.message || String(e) }; }
  });

  ipcMain.handle(IPC_CHANNELS.MOD_REMOVE, async (_ev, payload: { id: string }) => {
    try {
      const id = safeModId(payload?.id);
      modCapabilityTokens.delete(id);
      await deactivateMainModule(id);
      const dir = getModDir(id);
      const resolvedRoot = path.resolve(getModsRoot()) + path.sep;
      if (path.resolve(dir).startsWith(resolvedRoot) && fs.existsSync(dir)) {
        await fsp.rm(dir, { recursive: true, force: true });
      }
      const st = readState();
      delete st.enabled[id];
      writeState(st);
      return { success: true, data: true };
    } catch (e: any) { return { success: false, error: e?.message || String(e) }; }
  });

  ipcMain.handle(IPC_CHANNELS.MOD_SET_ENABLED, async (_ev, payload: { id: string; enabled: boolean }) => {
    try {
      const id = safeModId(payload?.id);
      const st = readState();
      st.enabled[id] = !!payload.enabled;
      writeState(st);
      if (payload.enabled) {
        await activateMainModule(id);
        return { success: true, data: { token: mintCapabilityToken(id) } };
      }
      modCapabilityTokens.delete(id);
      await deactivateMainModule(id);
      return { success: true, data: { token: null } };
    } catch (e: any) { return { success: false, error: e?.message || String(e) }; }
  });

  ipcMain.handle(IPC_CHANNELS.MOD_RPC_INVOKE, async (_ev, payload: { modId: string; channel: string; args?: any[] }) => {
    try {
      const modId = safeModId(payload?.modId);
      requireCapability(payload, modId);
      const channel = String(payload?.channel || '');
      const args = Array.isArray(payload?.args) ? payload.args : [];
      if (mainRpcHandlers.get(modId)?.has(channel)) {
        const res = await mainRpcHandlers.get(modId)!.get(channel)!(...args);
        return { success: true, data: res === undefined ? null : res };
      }
      // 兼容直接通过 RPC 调用允许的 App 只读/写入通道
      const res = await invokeAppInternal(modId, channel, args);
      return { success: true, data: res === undefined ? null : res };
    } catch (e: any) { return { success: false, error: e?.message || String(e) }; }
  });

  ipcMain.handle(IPC_CHANNELS.MOD_INVOKE_APP, async (_ev, payload: { modId: string; channel: string; args?: any[] }) => {
    try {
      const modId = safeModId(payload?.modId);
      requireCapability(payload, modId);
      const res = await invokeAppInternal(modId, String(payload?.channel || ''), Array.isArray(payload?.args) ? payload.args : []);
      return { success: true, data: res === undefined ? null : res };
    } catch (e: any) { return { success: false, error: e?.message || String(e) }; }
  });

  ipcMain.handle(IPC_CHANNELS.MOD_DB_QUERY, async (_ev, payload: { modId: string; sql: string; params?: any[] }) => {
    try {
      const modId = safeModId(payload?.modId);
      requireCapability(payload, modId);
      return { success: true, data: dbQuery(modId, payload?.sql, payload?.params) };
    } catch (e: any) { return { success: false, error: e?.message || String(e) }; }
  });

  ipcMain.handle(IPC_CHANNELS.MOD_DB_INSERT, async (_ev, payload: { modId: string; table: string; data: Record<string, any> }) => {
    try {
      const modId = safeModId(payload?.modId);
      requireCapability(payload, modId);
      return { success: true, data: dbInsert(modId, payload?.table, payload?.data) };
    } catch (e: any) { return { success: false, error: e?.message || String(e) }; }
  });

  ipcMain.handle(IPC_CHANNELS.MOD_FS_READ, async (_ev, payload: { modId: string; path: string }) => {
    try {
      const modId = safeModId(payload?.modId);
      requireCapability(payload, modId);
      const perms = getPerms(modId);
      if (!perms.has('storage:read') && !perms.has('storage:write')) throw new Error('Permission denied: storage:read');
      const p = resolveSandboxPath(modId, payload?.path);
      const content = await fsp.readFile(p, 'utf8');
      return { success: true, data: content };
    } catch (e: any) { return { success: false, error: e?.message || String(e) }; }
  });

  ipcMain.handle(IPC_CHANNELS.MOD_FS_WRITE, async (_ev, payload: { modId: string; path: string; content: string }) => {
    try {
      const modId = safeModId(payload?.modId);
      requireCapability(payload, modId);
      requirePerm(modId, 'storage:write');
      const p = resolveSandboxPath(modId, payload?.path);
      const content = String(payload?.content ?? '');
      if (Buffer.byteLength(content, 'utf8') > 10 * 1024 * 1024) throw new Error('文件超过 10MB 限制');
      await fsp.mkdir(path.dirname(p), { recursive: true });
      await fsp.writeFile(p, content, 'utf8');
      return { success: true, data: true };
    } catch (e: any) { return { success: false, error: e?.message || String(e) }; }
  });

  ipcMain.handle(IPC_CHANNELS.MOD_FS_LIST, async (_ev, payload: { modId: string; path?: string }) => {
    try {
      const modId = safeModId(payload?.modId);
      requireCapability(payload, modId);
      const perms = getPerms(modId);
      if (!perms.has('storage:read') && !perms.has('storage:write')) throw new Error('Permission denied: storage:read');
      const p = resolveSandboxPath(modId, payload?.path || '.');
      await fsp.mkdir(p, { recursive: true });
      const list = await fsp.readdir(p, { withFileTypes: true });
      return { success: true, data: list.map(d => ({ name: d.name, isDirectory: d.isDirectory() })) };
    } catch (e: any) { return { success: false, error: e?.message || String(e) }; }
  });

  ipcMain.handle(IPC_CHANNELS.MOD_HTTP, async (_ev, payload: any) => {
    try {
      const modId = safeModId(payload?.modId);
      requireCapability(payload, modId);
      const res = await httpProxy(modId, payload);
      return { success: true, data: res };
    } catch (e: any) { return { success: false, error: e?.message || String(e) }; }
  });

  // ── 模组 KV 存储（渲染层 api.storage 的权威落盘实现） ──
  ipcMain.handle(IPC_CHANNELS.MOD_KV_GET, async (_ev, payload: { modId: string; key: string }) => {
    try {
      const modId = safeModId(payload?.modId);
      requireCapability(payload, modId);
      const value = getKvStore().get(modId, payload?.key);
      return { success: true, data: { found: value !== undefined, value: value === undefined ? null : value } };
    } catch (e: any) { return { success: false, error: e?.message || String(e) }; }
  });

  ipcMain.handle(IPC_CHANNELS.MOD_KV_SET, async (_ev, payload: { modId: string; key: string; value: unknown }) => {
    try {
      const modId = safeModId(payload?.modId);
      requireCapability(payload, modId);
      getKvStore().set(modId, payload?.key, payload?.value);
      return { success: true, data: { saved: true } };
    } catch (e: any) { return { success: false, error: e?.message || String(e) }; }
  });

  ipcMain.handle(IPC_CHANNELS.MOD_KV_DELETE, async (_ev, payload: { modId: string; key: string }) => {
    try {
      const modId = safeModId(payload?.modId);
      requireCapability(payload, modId);
      const removed = getKvStore().remove(modId, payload?.key);
      return { success: true, data: { removed } };
    } catch (e: any) { return { success: false, error: e?.message || String(e) }; }
  });

  ipcMain.handle(IPC_CHANNELS.MOD_KV_KEYS, async (_ev, payload: { modId: string }) => {
    try {
      const modId = safeModId(payload?.modId);
      requireCapability(payload, modId);
      return { success: true, data: getKvStore().keys(modId) };
    } catch (e: any) { return { success: false, error: e?.message || String(e) }; }
  });

  ipcMain.handle(IPC_CHANNELS.MOD_KV_CLEAR, async (_ev, payload: { modId: string }) => {
    try {
      const modId = safeModId(payload?.modId);
      requireCapability(payload, modId);
      getKvStore().clear(modId);
      return { success: true, data: { cleared: true } };
    } catch (e: any) { return { success: false, error: e?.message || String(e) }; }
  });

  // 应用启动后延迟激活已启用的主进程模组入口（避免拖慢主进程启动）
  setTimeout(() => {
    (async () => {
      try {
        const pkgs = await listPackages();
        for (const p of pkgs) {
          if (p.enabled && p.mainCode) {
            await activateMainModule(p.manifest.id);
          }
        }
      } catch (e) {
        logger.warn('[ModHost] 启动恢复主进程模组失败:', e);
      }
    })();
  }, 2500);

  app.on('before-quit', () => {
    for (const id of Array.from(mainRuntimes.keys())) {
      void deactivateMainModule(id);
    }
  });
}

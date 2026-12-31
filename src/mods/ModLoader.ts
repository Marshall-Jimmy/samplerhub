/**
 * ModLoader - 模组加载与生命周期管理器
 *
 * 重构要点：
 * 1. 同步解析与激活：废弃原先“requestIdleCallback 里才解析 activate，enableMod 却立即运行”的竞态，
 *    保证模组一启用 activate 一定存在且先执行。
 * 2. 每次启用重新实例化模块作用域：模组顶部的 let/const 与 export default 对象内的可变字段
 *    （如 _nodes / _audioCtx）每次都是全新的，不残留上一次启用的脏状态。
 * 3. 兼容多种模组写法：
 *    - export default { id, ..., activate(api){}, deactivate(api){} }
 *    - export default { id, ...元数据... }; async function activate(api){} function deactivate(api){}
 *    - module.exports = { ... } / exports.activate = ...
 * 4. 全量副作用自动清理（Scope）：所有 UI 注册、主题、混音旋钮、hooks、store 订阅、setTimeout/setInterval、
 *    效果器、通过 api.audio.getContext() 创建的音频节点与注入 CSS，在模组禁用时一律强制清理。
 * 5. 持久化：模组包存储于主进程磁盘（<userData>/mods/<id>/），避免塞爆 localStorage；
 *    首次运行时自动把旧版 localStorage 中的模组迁移到磁盘。
 */
import { logger } from '../utils/logger';
import { tr } from '../i18n/uiLang';

import { ModManifest, ModInstance, ModAPI, isApiCompatible } from './types';
import { createVersionedApi } from './createModAPI';
import { IPC_CHANNELS } from '../../shared/types/ipc.types';
import { createModRuntimeArgs, loadModFactory, type ModTimerApi } from './modSandbox';

const LEGACY_STORAGE_KEY = 'samplerhub-mods';
const APP_VERSION = '1.0.0';

interface ModScope {
  disposables: Set<() => void>;
  timers: Set<any>;
  styleEl: HTMLStyleElement | null;
  modObj: any;
  api: ModAPI | null;
  deactivateFn?: (api: ModAPI) => void | Promise<void>;
}

interface CompiledModule {
  modObj: any;
  manifestData: Partial<ModManifest>;
  activateFn?: (api: ModAPI) => void | Promise<void>;
  deactivateFn?: (api: ModAPI) => void | Promise<void>;
}

const NOOP_TIMERS: ModTimerApi = {
  setTimeout: (() => 0) as any,
  clearTimeout: (() => {}) as any,
  setInterval: (() => 0) as any,
  clearInterval: (() => {}) as any,
  requestAnimationFrame: (() => 0) as any,
  cancelAnimationFrame: (() => {}) as any,
};

const idHintPattern = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;

/** 静态提取 id / permissions，用于在实例化（执行模组顶层代码）之前先校验身份合法性 */
function extractStaticMeta(code: string, explicitManifest?: Partial<ModManifest>): Partial<ModManifest> {
  const meta: Partial<ModManifest> = {};
  const m = code.match(/\/\*\*\s*@manifest\s*([\s\S]*?)\*\//);
  if (m) { try { Object.assign(meta, JSON.parse(m[1])); } catch { /* ignore */ } }
  const head = code.match(/(?:export\s+default|module\.exports\s*=)\s*\{([\s\S]{0,4000})/);
  if (head) {
    if (!meta.id) {
      const idMatch = head[1].match(/\bid\s*:\s*['"]([^'"]+)['"]/);
      if (idMatch) meta.id = idMatch[1];
    }
    if (!meta.permissions) {
      const permMatch = head[1].match(/permissions\s*:\s*\[([^\]]*)\]/);
      if (permMatch) {
        meta.permissions = Array.from(permMatch[1].matchAll(/['"]([^'"]+)['"]/g)).map((x) => x[1]) as any;
      }
    }
  }
  return { ...meta, ...(explicitManifest || {}) };
}


/**
 * 实例化一次模组代码：原生 ES 模块工厂 + 每实例全新受控作用域。
 * 模组顶层 let/const 与默认导出对象内的可变字段都是全新实例，互不共享。
 */
async function instantiateModule(
  code: string,
  timers: ModTimerApi,
  opts: { modId: string; track: (dispose: () => void) => void },
): Promise<CompiledModule> {
  if (!code || !code.trim()) {
    return { modObj: {}, manifestData: {} };
  }

  const factory = await loadModFactory(code);
  const { args, moduleObj, exportsObj } = createModRuntimeArgs({
    modId: opts.modId,
    timers,
    track: opts.track,
  });
  const localFns = factory(args) || {};

  let modObj: any = { ...exportsObj };
  if (moduleObj.exports && typeof moduleObj.exports === 'object') {
    modObj = { ...modObj, ...moduleObj.exports };
  }
  if (modObj.default && typeof modObj.default === 'object') {
    modObj = { ...modObj.default, ...modObj };
  }

  const rawActivate = typeof modObj.activate === 'function' ? modObj.activate : localFns.__localActivate;
  const rawDeactivate = typeof modObj.deactivate === 'function' ? modObj.deactivate : localFns.__localDeactivate;

  const manifestData: Partial<ModManifest> = {};
  const metaKeys = ['id', 'name', 'version', 'author', 'description', 'apiVersion', 'minAppVersion', 'homepage', 'permissions', 'entry', 'hooks'];
  for (const k of metaKeys) {
    if (modObj[k] !== undefined && typeof modObj[k] !== 'function') (manifestData as any)[k] = modObj[k];
  }
  // 兼容 @manifest JSON 注释写法
  if (!manifestData.id) {
    const m = code.match(/\/\*\*\s*@manifest\s*([\s\S]*?)\*\//);
    if (m) {
      try { Object.assign(manifestData, JSON.parse(m[1])); } catch { /* ignore */ }
    }
  }

  return {
    modObj,
    manifestData,
    activateFn: typeof rawActivate === 'function' ? rawActivate.bind(modObj) : undefined,
    deactivateFn: typeof rawDeactivate === 'function' ? rawDeactivate.bind(modObj) : undefined,
  };
}

/** 启用作用域内被追踪的定时器、rAF 与事件监听（停用时统一回收） */
function createTrackedTimers(modId: string, scope: ModScope): ModTimerApi {
  const rafIds = new Set<any>();
  const hasNativeRaf = typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function';
  const timers: ModTimerApi = {
    setTimeout: ((fn: any, ms?: any, ...args: any[]) => {
      const h = setTimeout(() => {
        scope.timers.delete(h);
        try { fn(...args); } catch (e) { logger.error(`[Mod:${modId}] timer error`, e); }
      }, ms);
      scope.timers.add(h);
      return h;
    }) as any,
    clearTimeout: ((h: any) => { clearTimeout(h); scope.timers.delete(h); }) as any,
    setInterval: ((fn: any, ms?: any, ...args: any[]) => {
      const h = setInterval(() => {
        try { fn(...args); } catch (e) { logger.error(`[Mod:${modId}] interval error`, e); }
      }, ms);
      scope.timers.add(h);
      return h;
    }) as any,
    clearInterval: ((h: any) => { clearInterval(h); scope.timers.delete(h); }) as any,
    requestAnimationFrame: ((cb: FrameRequestCallback) => {
      const run = (ts: number) => {
        rafIds.delete(id);
        try { cb(ts); } catch (e) { logger.error(`[Mod:${modId}] rAF error`, e); }
      };
      const id: any = hasNativeRaf
        ? window.requestAnimationFrame(run)
        : timers.setTimeout(() => run(Date.now()), 16);
      rafIds.add(id);
      return id;
    }) as any,
    cancelAnimationFrame: ((id: any) => {
      rafIds.delete(id);
      if (hasNativeRaf) {
        try { window.cancelAnimationFrame(id); } catch { /* noop */ }
      } else {
        timers.clearTimeout(id);
      }
    }) as any,
  };
  scope.disposables.add(() => {
    for (const id of Array.from(rafIds)) {
      try { timers.cancelAnimationFrame(id); } catch { /* noop */ }
    }
    rafIds.clear();
  });
  return timers;
}

function compareSemver(a: string, b: string): number {
  const pa = a.split('.').map(n => parseInt(n, 10) || 0);
  const pb = b.split('.').map(n => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function hasMainIpc(): boolean {
  return typeof window !== 'undefined' && !!(window as any).electronAPI?.invoke;
}

async function callMainMod<T = any>(channel: string, payload: any): Promise<T | null> {
  if (!hasMainIpc()) return null;
  const res = await (window as any).electronAPI.invoke(channel, payload);
  if (res && typeof res === 'object' && 'success' in res) {
    if (!res.success) throw new Error(res.error || `${channel} failed`);
    return res.data as T;
  }
  return res as T;
}

export class ModLoader {
  private mods: Map<string, ModInstance> = new Map();
  private scopes: Map<string, ModScope> = new Map();
  private listeners = new Set<() => void>();
  private loadSavedPromise: Promise<void> | null = null;

  constructor(private baseApi?: ModAPI) {
    void this.baseApi;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private notify(): void {
    for (const fn of Array.from(this.listeners)) {
      try { fn(); } catch { /* noop */ }
    }
  }

  // ── 加载已保存的模组（磁盘 + 旧 localStorage 一次性迁移） ──
  loadSavedMods(): Promise<void> {
    if (this.loadSavedPromise) return this.loadSavedPromise;
    this.loadSavedPromise = (async () => {
      try {
        // 先迁移旧版 localStorage 中的模组到磁盘
        if (hasMainIpc()) {
          try {
            const legacyRaw = localStorage.getItem(LEGACY_STORAGE_KEY);
            if (legacyRaw) {
              const legacy = JSON.parse(legacyRaw);
              if (Array.isArray(legacy)) {
                for (const item of legacy) {
                  if (item && typeof item.code === 'string') {
                    try { await this.loadModFromCode(item.code, !!item.enabled); }
                    catch (e) { logger.warn('[ModLoader] 旧模组迁移跳过:', e); }
                  }
                }
              }
              localStorage.removeItem(LEGACY_STORAGE_KEY);
            }
          } catch (e) { logger.warn('[ModLoader] 迁移 localStorage 模组失败:', e); }

          // 从磁盘加载所有包
          const packages = await callMainMod<Array<{
            manifest: ModManifest; enabled: boolean; code: string; styles?: string; mainCode?: string;
          }>>(IPC_CHANNELS.MOD_LIST, {});

          if (Array.isArray(packages)) {
            for (const pkg of packages) {
              try {
                await this.registerPackageInMemory(pkg.code || '', pkg.manifest, !!pkg.enabled, {
                  styles: pkg.styles,
                  mainCode: pkg.mainCode,
                }, false);
              } catch (err: any) {
                logger.error(`[ModLoader] 加载磁盘模组失败 ${pkg.manifest?.id}:`, err);
                if (pkg.manifest?.id && !this.mods.has(pkg.manifest.id)) {
                  const m = pkg.manifest;
                  this.mods.set(m.id, { manifest: m, enabled: false, lastError: err?.message || String(err), code: pkg.code });
                }
              }
            }
          }
        } else {
          // 非 Electron 环境（测试）回退 localStorage
          const raw = localStorage.getItem(LEGACY_STORAGE_KEY);
          if (raw) {
            const list = JSON.parse(raw);
            if (Array.isArray(list)) {
              for (const item of list) {
                try { await this.loadModFromCode(item.code, !!item.enabled); } catch { /* skip broken */ }
              }
            }
          }
        }
      } catch (err) {
        logger.warn('[ModLoader] loadSavedMods 失败:', err);
      } finally {
        this.notify();
      }
    })();
    return this.loadSavedPromise;
  }

  // ── 从代码字符串加载（自动识别 manifest） ──
  async loadModFromCode(
    code: string,
    enabled: boolean = true,
    explicitManifest?: Partial<ModManifest>,
    extras?: { mainCode?: string; styles?: string },
  ): Promise<ModInstance> {
    return await this.registerPackageInMemory(code, explicitManifest, enabled, extras, true);
  }

  private async registerPackageInMemory(
    code: string,
    explicitManifest?: Partial<ModManifest>,
    enabled: boolean = true,
    extras?: { mainCode?: string; styles?: string },
    persist: boolean = true,
  ): Promise<ModInstance> {
    // 先静态校验 id 合法性，再实例化执行模组顶层代码（避免非法包在被拒绝前运行副作用）
    const staticMeta = extractStaticMeta(code, explicitManifest);
    const validatedId = this.normalizeManifest(staticMeta).id;
    const compiled = code?.trim()
      ? await instantiateModule(code, NOOP_TIMERS, { modId: validatedId, track: () => {} })
      : { modObj: {}, manifestData: {} };
    const mergedMeta: Partial<ModManifest> = { ...compiled.manifestData, ...(explicitManifest || {}) };
    // permissions 特殊处理：若显式 manifest 未提供 permissions 才用代码内提取的
    if (explicitManifest && explicitManifest.permissions === undefined && compiled.manifestData.permissions) {
      mergedMeta.permissions = compiled.manifestData.permissions;
    }

    const manifest = this.normalizeManifest(mergedMeta);

    // 同 id 已存在：先干净卸载旧实例再替换
    if (this.mods.has(manifest.id)) {
      await this.unloadMod(manifest.id, { removeFromDisk: false });
    }

    const mod: ModInstance = {
      manifest,
      enabled: false,
      code,
      mainCode: extras?.mainCode,
      styles: extras?.styles,
    };
    this.mods.set(manifest.id, mod);

    if (persist) {
      try {
        await callMainMod(IPC_CHANNELS.MOD_INSTALL, {
          manifest: mod.manifest,
          rendererCode: code || '',
          // null 明确表示删除旧的 main.js；undefined 表示保持不变
          mainCode: extras?.mainCode === undefined ? (persist ? null : undefined) : extras.mainCode,
          styles: extras?.styles ?? null,
          enabled: false,
        });
        await callMainMod(IPC_CHANNELS.MOD_SET_ENABLED, { id: manifest.id, enabled: false });
      } catch (e) {
        logger.warn('[ModLoader] 持久化模组到磁盘失败（仅本次会话有效）:', e);
      }
    }

    this.notify();

    if (enabled) {
      await this.enableMod(manifest.id);
    }
    return mod;
  }

  // ── 从文件与 ZIP 加载 ──
  async loadModFromFile(file: File): Promise<ModInstance> {
    if (file.name.toLowerCase().endsWith('.zip')) return this.loadModFromZip(file);
    const code = await file.text();
    return this.loadModFromCode(code, true);
  }

  async loadModFromZip(zipFile: File): Promise<ModInstance> {
    const JSZipMod = await import('jszip');
    const JSZip = (JSZipMod as any).default || JSZipMod;
    const zip = await JSZip.loadAsync(zipFile);

    // 支持平铺 zip 或外层套一层目录的 zip
    let manifestPath = 'manifest.json';
    let manifestFile = zip.file('manifest.json');
    if (!manifestFile) {
      const candidate = Object.keys(zip.files).find(p => /(^|\/)manifest\.json$/.test(p) && !p.startsWith('__MACOSX') && p.split('/').length <= 2);
      if (candidate) { manifestPath = candidate; manifestFile = zip.file(candidate); }
    }
    if (!manifestFile) throw new Error(tr('无效的模组压缩包：未找到 manifest.json', 'Invalid mod archive: manifest.json not found'));

    const prefix = manifestPath.includes('/') ? manifestPath.slice(0, manifestPath.lastIndexOf('/') + 1) : '';
    const manifest: ModManifest = JSON.parse(await manifestFile.async('text'));
    if (!manifest.id || !manifest.name) throw new Error(tr('manifest.json 缺少必需的 id / name 字段', 'manifest.json is missing required id / name fields'));

    const findInZip = (rel: string) => zip.file(prefix + rel) || zip.file(rel);

    let code = '';
    const rendererRel = manifest.entry?.renderer || 'renderer.js';
    const rendererFile = findInZip(rendererRel);
    if (rendererFile) code = await rendererFile.async('text');
    else if (!manifest.entry?.main) throw new Error(tr('模组压缩包缺少渲染入口文件 {{file}}', 'Mod archive is missing renderer entry file {{file}}').replace('{{file}}', rendererRel));

    let mainCode: string | undefined;
    if (manifest.entry?.main) {
      const rawMain = String(manifest.entry.main);
      const mf = findInZip(rawMain) || findInZip(`${rawMain}.js`) || findInZip('main.js');
      if (mf) mainCode = await mf.async('text');
    } else {
      const mf = findInZip('main.js');
      if (mf) mainCode = await mf.async('text');
    }

    let styles: string | undefined;
    const sf = findInZip('styles.css');
    if (sf) styles = await sf.async('text');

    return this.loadModFromCode(code, true, manifest, { mainCode, styles });
  }

  // ── 启用 ──
  async enableMod(id: string): Promise<void> {
    const mod = this.mods.get(id);
    if (!mod) throw new Error(tr('未找到模组: {{id}}', 'Mod not found: {{id}}').replace('{{id}}', id));
    if (mod.enabled) return;

    const compat = isApiCompatible(mod.manifest.apiVersion);
    if (!compat.compatible) {
      mod.lastError = compat.reason;
      this.notify();
      throw new Error(compat.reason);
    }

    // 检查应用最低版本要求
    if (mod.manifest.minAppVersion && compareSemver(APP_VERSION, mod.manifest.minAppVersion) < 0) {
      const msg = tr('模组需要应用版本 >= {{min}}（当前 {{cur}}）', 'Mod requires app version >= {{min}} (current {{cur}})').replace('{{min}}', mod.manifest.minAppVersion).replace('{{cur}}', APP_VERSION);
      mod.lastError = msg;
      this.notify();
      throw new Error(msg);
    }

    // 全新作用域：定时器包装器自动追踪，停用一键清空
    const scope: ModScope = {
      disposables: new Set(),
      timers: new Set(),
      styleEl: null,
      modObj: null,
      api: null,
    };

    const timers = createTrackedTimers(id, scope);

    try {
      const track = (dispose: () => void) => { scope.disposables.add(dispose); };
      const inst = await instantiateModule(mod.code || '', timers, { modId: id, track });
      scope.modObj = inst.modObj;
      scope.deactivateFn = inst.deactivateFn;

      // 先激活主进程入口（main.js），并获取主进程签发的一次性能力令牌
      let capabilityToken = '';
      if (hasMainIpc()) {
        try {
          const enableRes = await callMainMod<{ token?: string } | boolean>(IPC_CHANNELS.MOD_SET_ENABLED, { id, enabled: true });
          if (enableRes && typeof enableRes === 'object' && typeof enableRes.token === 'string') {
            capabilityToken = enableRes.token;
          }
        } catch (mainErr: any) {
          throw new Error(tr('主进程入口 main.js 激活失败: {{msg}}', 'Main-process entry main.js activation failed: {{msg}}').replace('{{msg}}', mainErr?.message || String(mainErr)));
        }
      }

      const api = createVersionedApi(id, mod.manifest.apiVersion, {
        permissions: mod.manifest.permissions || [],
        track,
        capabilityToken,
      });
      scope.api = api;
      this.scopes.set(id, scope);

      // 注入样式（启用期间生效，禁用自动移除）
      if (mod.styles && typeof document !== 'undefined') {
        const styleEl = document.createElement('style');
        styleEl.setAttribute('data-mod-style', id);
        styleEl.textContent = mod.styles;
        document.head.appendChild(styleEl);
        scope.styleEl = styleEl;
      }

      mod.activate = inst.activateFn;
      mod.deactivate = inst.deactivateFn;

      if (mod.activate) {
        await Promise.resolve(mod.activate(api));
      }

      mod.enabled = true;
      mod.lastError = undefined;
      this.apiLog('info', `[ModLoader] Mod ${id} ${tr('已启用', 'enabled')} (API v${mod.manifest.apiVersion || 'legacy'})`);
      this.notify();
    } catch (err: any) {
      mod.lastError = err?.message || String(err);
      mod.enabled = false;
      this.cleanupScope(id);
      if (hasMainIpc()) {
        try { await callMainMod(IPC_CHANNELS.MOD_SET_ENABLED, { id, enabled: false }); } catch { /* ignore */ }
      }
      this.notify();
      throw err;
    }
  }

  // ── 禁用 ──
  async disableMod(id: string): Promise<void> {
    const mod = this.mods.get(id);
    if (!mod) return;
    const scope = this.scopes.get(id);

    try {
      if (mod.enabled && mod.deactivate && scope?.api) {
        await Promise.race([
          Promise.resolve(mod.deactivate(scope.api)),
          new Promise(resolve => setTimeout(resolve, 2000)), // 防止模组 deactivate 挂死导致无法关闭
        ]);
      }
    } catch (err) {
      // 即使模组 deactivate 内部有 bug（例如变量作用域错误），也不影响强制清理
      logger.warn(`[ModLoader] Mod ${id} deactivate 内部警告（已继续清理）:`, err);
    }

    this.cleanupScope(id);
    mod.enabled = false;
    if (hasMainIpc()) {
      try { await callMainMod(IPC_CHANNELS.MOD_SET_ENABLED, { id, enabled: false }); } catch { /* ignore */ }
    }
    this.apiLog('info', `[ModLoader] Mod ${id} ${tr('已停用', 'disabled')}`);
    this.notify();
  }

  private cleanupScope(id: string): void {
    const scope = this.scopes.get(id);
    if (!scope) return;
    this.scopes.delete(id);

    for (const dispose of Array.from(scope.disposables).reverse()) {
      try { dispose(); } catch { /* noop */ }
    }
    scope.disposables.clear();

    for (const h of scope.timers) {
      try { clearTimeout(h); clearInterval(h); } catch { /* noop */ }
    }
    scope.timers.clear();

    if (scope.styleEl && scope.styleEl.parentNode) {
      try { scope.styleEl.parentNode.removeChild(scope.styleEl); } catch { /* noop */ }
    }
    scope.styleEl = null;
  }

  // ── 卸载（删除磁盘包） ──
  async unloadMod(id: string, opts?: { removeFromDisk?: boolean }): Promise<void> {
    const mod = this.mods.get(id);
    if (!mod) return;
    if (mod.enabled) await this.disableMod(id);
    this.cleanupScope(id);
    this.mods.delete(id);

    if (opts?.removeFromDisk !== false && hasMainIpc()) {
      try { await callMainMod(IPC_CHANNELS.MOD_REMOVE, { id }); } catch (e) { logger.warn('[ModLoader] 删除磁盘模组失败:', e); }
    }
    this.notify();
  }

  getMods(): ModInstance[] {
    return Array.from(this.mods.values());
  }

  getMod(id: string): ModInstance | undefined {
    return this.mods.get(id);
  }

  // ── 内部工具 ──
  private normalizeManifest(meta: Partial<ModManifest>): ModManifest {
    const m: ModManifest = {
      id: String(meta.id || ''),
      name: String(meta.name || meta.id || ''),
      version: String(meta.version || '1.0.0'),
      author: String(meta.author || 'Unknown'),
      description: String(meta.description || ''),
      permissions: Array.isArray(meta.permissions) ? meta.permissions.map(String) as any : [],
      ...(meta.apiVersion ? { apiVersion: String(meta.apiVersion) } : {}),
      ...(meta.minAppVersion ? { minAppVersion: String(meta.minAppVersion) } : {}),
      ...(meta.homepage ? { homepage: String(meta.homepage) } : {}),
      ...(meta.entry ? { entry: meta.entry } : {}),
      ...(meta.hooks ? { hooks: meta.hooks } : {}),
    };
    if (!m.id || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(m.id) || m.id.includes('..')) {
      throw new Error(tr('无效的模组：缺少合法的 id（字母/数字/点/下划线/连字符）', 'Invalid mod: missing a valid id (letters, digits, dot, underscore, hyphen)'));
    }
    if (!m.name) m.name = m.id;
    return m;
  }

  private apiLog(level: 'info' | 'warn' | 'error', ...args: any[]) {
    const fn = (this.baseApi?.logger as any)?.[level] || (console as any)[level];
    try { fn(...args); } catch { logger.info(...args); }
  }
}

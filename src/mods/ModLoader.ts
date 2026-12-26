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

import React from 'react';
import { ModManifest, ModInstance, ModAPI, isApiCompatible } from './types';
import { createVersionedApi } from './createModAPI';
import { IPC_CHANNELS } from '../../shared/types/ipc.types';

const LEGACY_STORAGE_KEY = 'samplerhub-mods';
const APP_VERSION = '1.0.0';

interface TimerApi {
  setTimeout: typeof window.setTimeout;
  clearTimeout: typeof window.clearTimeout;
  setInterval: typeof window.setInterval;
  clearInterval: typeof window.clearInterval;
}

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

const factoryCache = new Map<string, Function>();
let sonnerModulePromise: Promise<any> | null = null;

function ensureModGlobals(): void {
  if (typeof window === 'undefined') return;
  const w = window as any;
  w.React = React;
  // 兼容部分模组 `const { React, useState, ... } = window` 的写法
  const hooks = [
    'useState', 'useEffect', 'useLayoutEffect', 'useMemo', 'useRef',
    'useCallback', 'useReducer', 'useContext', 'useId', 'useSyncExternalStore',
  ] as const;
  for (const h of hooks) {
    if (!w[h] && (React as any)[h]) w[h] = (React as any)[h];
  }
  if (!w.__modImport) {
    w.__modImport = (specifier: string): Promise<any> => {
      if (specifier === 'sonner') {
        if (!sonnerModulePromise) sonnerModulePromise = import('sonner');
        return sonnerModulePromise;
      }
      if (specifier === 'react') {
        return Promise.resolve({ ...(React as any), default: React });
      }
      if (specifier === 'tone') {
        if (w.Tone) return Promise.resolve({ ...w.Tone, default: w.Tone });
        return Promise.reject(new Error('Tone.js 尚未加载完成，请稍后再试'));
      }
      return Promise.reject(new Error(`模组沙箱不允许动态导入模块: "${specifier}"（支持 sonner / react / tone）`));
    };
  }
}

function transformModCode(code: string): string {
  return code
    // 去掉顶层静态 import 行（ESM 语法不能在 Function 体内执行）
    .replace(/^[ \t]*import\s+[\s\S]*?from\s*['"][^'"]+['"]\s*;?[ \t]*$/gm, '// import removed')
    .replace(/^[ \t]*import\s*['"][^'"]+['"]\s*;?[ \t]*$/gm, '// import removed')
    // export default -> module.exports =
    .replace(/(^|\n)[ \t]*export\s+default\s+/g, '$1module.exports = ')
    // export function/const/... -> 去掉 export 关键字（保留顶层声明供 __localActivate 捕获）
    .replace(/(^|\n)[ \t]*export\s+(?=(async\s+function|function|const|let|var|class)\b)/g, '$1')
    // 动态 import('...') -> 受控 __modImport('...')
    .replace(/\bimport\s*\(/g, '__modImport(')
    + '\n;return { __localActivate: (typeof activate === "function" ? activate : undefined), __localDeactivate: (typeof deactivate === "function" ? deactivate : undefined) };';
}

function getModuleFactory(code: string): Function {
  let fn = factoryCache.get(code);
  if (!fn) {
    if (factoryCache.size >= 48) {
      const oldest = factoryCache.keys().next().value;
      if (oldest) factoryCache.delete(oldest);
    }
    fn = new Function(
      'module', 'exports', 'window', 'document', 'globalThis', 'self',
      'React', 'Tone', '__modImport',
      'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval',
      transformModCode(code),
    );
    factoryCache.set(code, fn);
  }
  return fn;
}

const NOOP_TIMERS: TimerApi = {
  setTimeout: (() => 0) as any,
  clearTimeout: (() => {}) as any,
  setInterval: (() => 0) as any,
  clearInterval: (() => {}) as any,
};

/** 实例化一次模组代码，返回全新的 modObj（内部可变字段互不共享）与生命周期函数 */
function instantiateModule(code: string, timers: TimerApi): CompiledModule {
  ensureModGlobals();
  const w = window as any;

  if (!code || !code.trim()) {
    return { modObj: {}, manifestData: {} };
  }

  const origExports: any = {};
  const moduleObj: { exports: any } = { exports: origExports };
  const factory = getModuleFactory(code);

  const localFns = factory(
    moduleObj, origExports,
    w, document, w, w,
    React, w.Tone, w.__modImport,
    timers.setTimeout, timers.clearTimeout, timers.setInterval, timers.clearInterval,
  );

  let modObj: any = { ...origExports };
  if (moduleObj.exports && typeof moduleObj.exports === 'object') {
    modObj = { ...modObj, ...moduleObj.exports };
  }
  if (modObj.default && typeof modObj.default === 'object') {
    modObj = { ...modObj.default, ...modObj };
  }

  const rawActivate = typeof modObj.activate === 'function' ? modObj.activate : localFns?.__localActivate;
  const rawDeactivate = typeof modObj.deactivate === 'function' ? modObj.deactivate : localFns?.__localDeactivate;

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
    ensureModGlobals();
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
    const compiled = code?.trim() ? instantiateModule(code, NOOP_TIMERS) : { modObj: {}, manifestData: {} };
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
    if (!manifestFile) throw new Error('无效的模组压缩包：未找到 manifest.json');

    const prefix = manifestPath.includes('/') ? manifestPath.slice(0, manifestPath.lastIndexOf('/') + 1) : '';
    const manifest: ModManifest = JSON.parse(await manifestFile.async('text'));
    if (!manifest.id || !manifest.name) throw new Error('manifest.json 缺少必需的 id / name 字段');

    const findInZip = (rel: string) => zip.file(prefix + rel) || zip.file(rel);

    let code = '';
    const rendererRel = manifest.entry?.renderer || 'renderer.js';
    const rendererFile = findInZip(rendererRel);
    if (rendererFile) code = await rendererFile.async('text');
    else if (!manifest.entry?.main) throw new Error(`模组压缩包缺少渲染入口文件 ${rendererRel}`);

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
    if (!mod) throw new Error(`未找到模组: ${id}`);
    if (mod.enabled) return;

    const compat = isApiCompatible(mod.manifest.apiVersion);
    if (!compat.compatible) {
      mod.lastError = compat.reason;
      this.notify();
      throw new Error(compat.reason);
    }

    // 检查应用最低版本要求
    if (mod.manifest.minAppVersion && compareSemver(APP_VERSION, mod.manifest.minAppVersion) < 0) {
      const msg = `模组需要应用版本 >= ${mod.manifest.minAppVersion}（当前 ${APP_VERSION}）`;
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

    const timers: TimerApi = {
      setTimeout: ((fn: any, ms?: any, ...args: any[]) => {
        const h = setTimeout(() => {
          scope.timers.delete(h);
          try { fn(...args); } catch (e) { logger.error(`[Mod:${id}] timer error`, e); }
        }, ms);
        scope.timers.add(h);
        return h;
      }) as any,
      clearTimeout: ((h: any) => { clearTimeout(h); scope.timers.delete(h); }) as any,
      setInterval: ((fn: any, ms?: any, ...args: any[]) => {
        const h = setInterval(() => {
          try { fn(...args); } catch (e) { logger.error(`[Mod:${id}] interval error`, e); }
        }, ms);
        scope.timers.add(h);
        return h;
      }) as any,
      clearInterval: ((h: any) => { clearInterval(h); scope.timers.delete(h); }) as any,
    };

    try {
      const inst = instantiateModule(mod.code || '', timers);
      scope.modObj = inst.modObj;
      scope.deactivateFn = inst.deactivateFn;

      const track = (dispose: () => void) => { scope.disposables.add(dispose); };
      const api = createVersionedApi(id, mod.manifest.apiVersion, {
        permissions: mod.manifest.permissions || [],
        track,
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

      // 先激活主进程入口（main.js），确保渲染进程 activate 内调用 api.ipc.invoke 时主进程 RPC handler 已就绪
      if (hasMainIpc()) {
        try {
          await callMainMod(IPC_CHANNELS.MOD_SET_ENABLED, { id, enabled: true });
        } catch (mainErr: any) {
          throw new Error(`主进程入口 main.js 激活失败: ${mainErr?.message || String(mainErr)}`);
        }
      }

      if (mod.activate) {
        await Promise.resolve(mod.activate(api));
      }

      mod.enabled = true;
      mod.lastError = undefined;
      this.apiLog('info', `[ModLoader] Mod ${id} 已启用 (API v${mod.manifest.apiVersion || 'legacy'})`);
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
    this.apiLog('info', `[ModLoader] Mod ${id} 已停用`);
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
      throw new Error('无效的模组：缺少合法的 id（字母/数字/点/下划线/连字符）');
    }
    if (!m.name) m.name = m.id;
    return m;
  }

  private apiLog(level: 'info' | 'warn' | 'error', ...args: any[]) {
    const fn = (this.baseApi?.logger as any)?.[level] || (console as any)[level];
    try { fn(...args); } catch { logger.info(...args); }
  }
}

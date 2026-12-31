/**
 * 创建完整、真实可用的 ModAPI 实例
 *
 * 设计原则：
 * 1. 所有 API 均为真实实现（不再返回 TODO 桩或幽灵对象）。
 * 2. 权限失败抛出清晰的 Error（而不是 undefined 导致 "Cannot read properties of undefined"）。
 *    渲染进程做前置权限检查提供友好报错，主进程 modHost 再做权威二次校验。
 * 3. 每个 ModAPI 实例可接收 track(dispose) 收集器：模组注册的所有按钮、面板、设置 Tab、
 *    主题、混音旋钮、钩子、订阅、定时器、音频节点与效果器，在模组禁用时由 ModLoader 自动清理。
 * 4. 签名兼容：UI/通知/网络 API 同时兼容对象参数与 (id, config) 双参数写法。
 */
import { logger } from '../utils/logger';
import { tr } from '../i18n/uiLang';

import { modUIRegistry, type ModPanelPosition } from './modUIRegistry';
import { createModNetwork } from './ModNetwork';
import { usePlayerStore } from '../stores/playerStore';
import { useLibraryStore } from '../stores/libraryStore';
import { useSettingsStore } from '../stores/settingsStore';
import { usePadStore } from '../stores/padStore';
import { useProfileStore } from '../stores/profileStore';
import { ipcClient } from '../services/ipcClient';
import { feedback } from '../utils/feedback';
import { midiPlay, midiStop, midiIsPlaying } from '../hooks/useMidiPreview';
import { getSharedAudioContext, insertMasterEffect, removeMasterEffect } from '../services/audio/masterRack';
import { IPC_CHANNELS } from '../../shared/types/ipc.types';
import type { ModAPI, ModLogger, ModStorage, ModPermission } from './types';
import { CURRENT_API_VERSION, isApiCompatible } from './types';

export interface CreateModApiOptions {
  permissions?: string[];
  track?: (dispose: () => void) => void;
  /** 主进程在 MOD_SET_ENABLED 时签发的一次性能力令牌（仅存于 api 闭包，不挂载 window） */
  capabilityToken?: string;
}

const ALL_PERMISSIONS: ModPermission[] = [
  'audio:engine', 'audio:mixer', 'audio:midi', 'ui:inject', 'ui:theme',
  'storage:read', 'storage:write', 'ipc:invoke', 'library:read', 'library:write', 'network',
];

/** App 常用 IPC 通道所需的权限（数组表示满足其一即可） */
export const APP_CHANNEL_PERMISSIONS: Record<string, string[]> = {
  'samples:get': ['library:read'],
  'samples:getPaginated': ['library:read'],
  'samples:getById': ['library:read'],
  'samples:getSampleById': ['library:read'],
  'samples:search': ['library:read'],
  'categories:get': ['library:read'],
  'tags:get': ['library:read'],
  'playlists:get': ['library:read'],
  'favorites:get': ['library:read'],
  'recent:get': ['library:read'],
  'folders:get': ['library:read'],
  'folders:getTree': ['library:read'],
  'smartFolders:get': ['library:read'],
  'usage:getStats': ['library:read'],
  'classify:rules': ['library:read'],
  'rules:get': ['library:read'],
  'ucs:getCategories': ['library:read'],
  'ucs:getSubcategories': ['library:read'],
  'perf:getMetrics': ['library:read'],
  'backup:list': ['library:read'],

  'favorites:toggle': ['library:write'],
  'tags:create': ['library:write'],
  'rules:create': ['library:write'],
  'rules:delete': ['library:write'],
  'backup:create': ['library:write'],
  'samples:updateRatingNotes': ['library:write'],

  'midi:parse': ['audio:engine'],
  'midi:getPreview': ['audio:engine'],
  'audio:analyzeFile': ['audio:engine'],
  'samples:getAudioSegments': ['audio:engine', 'library:read'],
  'getAudioSegments': ['audio:engine', 'library:read'],
  'samples:semanticSearch': ['library:read', 'audio:engine'],
};

// ── 模组间/应用级共享事件总线 ──
const globalEventBus = new Map<string, Set<(...args: any[]) => any>>();

export function emitGlobalEvent(name: string, ...args: any[]): any[] {
  const listeners = globalEventBus.get(name);
  const results: any[] = [];
  if (listeners) {
    for (const cb of Array.from(listeners)) {
      try { results.push(cb(...args)); }
      catch (e) { logger.error(`[ModHook] ${name} error:`, e); }
    }
  }
  return results;
}

export function onGlobalEvent(name: string, cb: (...args: any[]) => any): () => void {
  if (!globalEventBus.has(name)) globalEventBus.set(name, new Set());
  globalEventBus.get(name)!.add(cb);
  return () => { globalEventBus.get(name)?.delete(cb); };
}

if (typeof window !== 'undefined') {
  (window as any).__modEventBus = {
    emit: emitGlobalEvent,
    on: onGlobalEvent,
    off: (name: string, cb: (...args: any[]) => any) => { globalEventBus.get(name)?.delete(cb); },
  };
}

// ── 库只读镜像（为 api.stores.library.categories / samples 提供真实数据） ──
let libCategoriesMirror: any[] = [];
let libSamplesMirror: any[] = [];
let libMirrorLastFetch = 0;
let libMirrorInFlight: Promise<void> | null = null;

export function refreshLibraryMirror(force = false): Promise<void> {
  const now = Date.now();
  if (!force && (now - libMirrorLastFetch < 15000 || libMirrorInFlight)) return libMirrorInFlight || Promise.resolve();
  libMirrorInFlight = (async () => {
    try {
      const [cats, page] = await Promise.all([
        ipcClient.getCategories().catch(() => []),
        ipcClient.getSamplesPaginated(0, 1000).catch(() => ({ items: [], total: 0 })),
      ]);
      if (Array.isArray(cats) && cats.length) libCategoriesMirror = cats;
      if (page && Array.isArray(page.items)) libSamplesMirror = page.items;
      libMirrorLastFetch = Date.now();
    } catch { /* ignore */ } finally {
      libMirrorInFlight = null;
    }
  })();
  return libMirrorInFlight;
}

if (typeof window !== 'undefined') {
  setTimeout(() => { void refreshLibraryMirror(true); }, 1500);
}

function createModLogger(modId: string): ModLogger {
  const prefix = `[Mod:${modId}]`;
  return {
    info: (...args: any[]) => logger.info(prefix, ...args),
    warn: (...args: any[]) => logger.warn(prefix, ...args),
    error: (...args: any[]) => logger.error(prefix, ...args),
  };
}

function normalizePosition(pos: any): ModPanelPosition {
  if (pos === 'modal') return 'modal';
  if (pos === 'sidebar' || pos === 'left') return 'sidebar';
  return 'floating'; // 'right' / 'floating' / undefined 均映射为可拖动浮动面板
}

/** 创建绑定共享 AudioContext 的安全代理：禁止模组 close/suspend 整个应用上下文，自动回收模组创建的所有节点 */
function createSafeAudioContextProxy(
  track: (fn: () => void) => void,
): { proxy: AudioContext; cleanup: () => void } {
  const ctx = getSharedAudioContext();
  const ownedNodes = new Set<AudioNode>();
  const ownedSources = new Set<AudioScheduledSourceNode>();
  const methodCache = new Map<PropertyKey, any>();

  const cleanup = () => {
    for (const s of Array.from(ownedSources)) { try { s.stop(); } catch { /* noop */ } }
    ownedSources.clear();
    for (const n of Array.from(ownedNodes)) { try { n.disconnect(); } catch { /* noop */ } }
    ownedNodes.clear();
  };
  track(cleanup);

  const proxy = new Proxy(ctx, {
    get(target, prop) {
      if (prop === 'close' || prop === 'suspend') {
        return () => { cleanup(); return Promise.resolve(); };
      }
      if (prop === 'resume') return () => target.resume();
      if (methodCache.has(prop)) return methodCache.get(prop);
      const val = Reflect.get(target, prop, target);
      if (typeof val === 'function') {
        const wrapped = (...args: any[]) => {
          const res = val.apply(target, args);
          if (res && typeof res === 'object' && typeof (res as AudioNode).connect === 'function') {
            ownedNodes.add(res as AudioNode);
            if (typeof (res as AudioScheduledSourceNode).start === 'function') {
              ownedSources.add(res as AudioScheduledSourceNode);
            }
          }
          return res;
        };
        methodCache.set(prop, wrapped);
        return wrapped;
      }
      return val;
    },
  });

  return { proxy: proxy as AudioContext, cleanup };
}

// ── Store 代理：既支持 getState()/subscribe()，也支持直接属性读取 api.stores.player.isPlaying ──
function makeStoreProxy(store: { getState: () => any; subscribe: (cb: (s: any) => void) => () => void }, snapshotFn: () => any, track: (fn: () => void) => void) {
  const target = {
    getState: snapshotFn,
    subscribe: (cb: (s: any) => void) => {
      const unsub = store.subscribe(() => cb(snapshotFn()));
      track(unsub);
      return unsub;
    },
  };
  return new Proxy(target, {
    get(t, prop, receiver) {
      if (prop in t) return Reflect.get(t, prop, receiver);
      return snapshotFn()[prop as string];
    },
  }) as any;
}

function createModStorage(
  modId: string,
  perms: string[],
  callMain: <T = any>(channel: string, payload: any) => Promise<T>,
): ModStorage {
  const canRead = () => perms.includes('storage:read') || perms.includes('storage:write');
  const canWrite = () => perms.includes('storage:write');
  const deny = (need: string): never => { throw new Error(tr('Permission denied: 模组需要权限 "{{need}}"', 'Permission denied: mod requires "{{need}}"').replace('{{need}}', need)); };
  const MAX_KEY_LENGTH = 256;
  const legacyPrefix = `mod:data:${modId}:`;
  let migrationPromise: Promise<void> | null = null;
  // 旧版 api.storage 写在 localStorage；具备写权限时首次访问自动迁移到主进程 KV 并清理旧键
  const migrateLegacy = (): Promise<void> => {
    if (!canWrite()) return Promise.resolve();
    if (migrationPromise) return migrationPromise;
    migrationPromise = (async () => {
      try {
        if (typeof localStorage === 'undefined') return;
        const rawKeys: string[] = [];
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k && k.startsWith(legacyPrefix)) rawKeys.push(k);
        }
        for (const rawKey of rawKeys) {
          const key = rawKey.slice(legacyPrefix.length);
          try {
            const existing = await callMain<{ found: boolean }>(IPC_CHANNELS.MOD_KV_GET, { modId, key });
            if (!existing?.found) {
              const raw = localStorage.getItem(rawKey);
              const value = raw ? JSON.parse(raw) : null;
              await callMain(IPC_CHANNELS.MOD_KV_SET, { modId, key, value });
            }
            localStorage.removeItem(rawKey);
          } catch { /* 保留旧键，下次可重试 */ }
        }
      } catch { /* 迁移失败不阻断新 API */ }
    })();
    return migrationPromise;
  };
  const validKey = (key: unknown): string => {
    if (typeof key !== 'string' || !key.trim() || key.length > MAX_KEY_LENGTH) {
      throw new Error(tr('无效的存储键（需为非空字符串且不超过 {{n}} 字符）', 'Invalid storage key (must be a non-empty string of at most {{n}} characters)').replace('{{n}}', String(MAX_KEY_LENGTH)));
    }
    return key;
  };

  return {
    get: async <T = any>(key: string): Promise<T | undefined> => {
      await migrateLegacy();
      if (!canRead()) deny('storage:read');
      validKey(key);
      const res = await callMain<{ found: boolean; value: T | null }>(IPC_CHANNELS.MOD_KV_GET, { modId, key });
      return res?.found ? (res.value as T) : undefined;
    },
    set: async (key: string, value: any): Promise<void> => {
      await migrateLegacy();
      if (!canWrite()) deny('storage:write');
      validKey(key);
      await callMain(IPC_CHANNELS.MOD_KV_SET, { modId, key, value });
    },
    remove: async (key: string): Promise<void> => {
      await migrateLegacy();
      if (!canWrite()) deny('storage:write');
      validKey(key);
      await callMain(IPC_CHANNELS.MOD_KV_DELETE, { modId, key });
    },
    keys: async (): Promise<string[]> => {
      await migrateLegacy();
      if (!canRead()) deny('storage:read');
      const res = await callMain<string[]>(IPC_CHANNELS.MOD_KV_KEYS, { modId });
      return Array.isArray(res) ? res : [];
    },
    clear: async (): Promise<void> => {
      await migrateLegacy();
      if (!canWrite()) deny('storage:write');
      await callMain(IPC_CHANNELS.MOD_KV_CLEAR, { modId });
    },
  };
}

/** 通过主进程 mod:* 通道调用并解包 { success, data } */
async function invokeMainMod<T = any>(channel: string, payload: any): Promise<T> {
  if (typeof window === 'undefined' || !(window as any).electronAPI?.invoke) {
    throw new Error(tr('当前环境不支持模组 IPC（需在 Electron 应用中运行）', 'Mod IPC is unavailable in this environment (run inside the Electron app)'));
  }
  const res = await (window as any).electronAPI.invoke(channel, payload);
  if (res && typeof res === 'object' && 'success' in res) {
    if (!res.success) throw new Error(res.error || tr('IPC {{ch}} 调用失败', 'IPC {{ch}} call failed').replace('{{ch}}', channel));
    return res.data as T;
  }
  return res as T;
}

export function createModAPI(modId: string, opts?: CreateModApiOptions): ModAPI {
  const permissions = opts?.permissions ?? (ALL_PERMISSIONS as string[]);
  const track = opts?.track ?? (() => { /* no-op */ });
  const capabilityToken = opts?.capabilityToken || '';
  const callMain = <T = any>(channel: string, payload: any): Promise<T> =>
    invokeMainMod<T>(channel, capabilityToken ? { ...payload, capabilityToken } : payload);
  const storage = createModStorage(modId, permissions, callMain);
  const logger = createModLogger(modId);
  let safeAudioCtxRef: AudioContext | null = null;
  const getSafeAudioContext = (): AudioContext => {
    if (!safeAudioCtxRef) safeAudioCtxRef = createSafeAudioContextProxy(track).proxy;
    return safeAudioCtxRef;
  };

  const hasPerm = (p: string) => permissions.includes(p);
  const requirePerm = (p: string) => {
    if (!hasPerm(p)) throw new Error(tr('Permission denied: 模组 "{{mod}}" 需要权限 "{{p}}"', 'Permission denied: mod "{{mod}}" requires "{{p}}"').replace('{{mod}}', modId).replace('{{p}}', p));
  };

  const trackableUnsub = (unsub: () => void) => {
    track(unsub);
    return unsub;
  };

  // ── Stores 只读代理 ──
  const playerProxy = makeStoreProxy(usePlayerStore, () => {
    const s = usePlayerStore.getState();
    return {
      currentSampleId: s.currentSampleId,
      currentSampleName: s.currentSampleName,
      currentSamplePath: s.currentSamplePath,
      currentSample: (s.currentSampleId || s.currentSamplePath) ? { id: s.currentSampleId, filePath: s.currentSamplePath, fileName: s.currentSampleName } : null,
      isPlaying: s.isPlaying,
      duration: s.duration,
      currentTime: s.currentTime,
      progress: s.progress,
      volume: s.volume,
      isLooping: s.isLooping,
      playbackRate: s.playbackRate,
      loopStart: s.loopStart,
      loopEnd: s.loopEnd,
      isABLooping: s.isABLooping,
    };
  }, track);

  const libraryProxy = makeStoreProxy(useLibraryStore, () => {
    void refreshLibraryMirror(false);
    const s = useLibraryStore.getState();
    const ids = Array.from((s.selectedIds as Set<number>) || []);
    return {
      activeCategoryId: s.activeCategoryId,
      activeFolderPath: s.activeFolderPath,
      activeSection: s.activeSection,
      selectedSampleId: s.selectedSampleId,
      selectedIds: ids,
      selectedSampleIds: ids,
      searchQuery: s.searchQuery,
      viewMode: s.viewMode,
      sortField: s.sortField,
      sortDirection: s.sortDirection,
      isScanning: s.isScanning,
      activeSmartFolderId: s.activeSmartFolderId,
      isMultiSelectMode: s.isMultiSelectMode,
      categories: libCategoriesMirror,
      samples: libSamplesMirror,
    };
  }, track);

  const settingsProxy = makeStoreProxy(useSettingsStore, () => {
    const s: any = useSettingsStore.getState();
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(s)) if (typeof v !== 'function') out[k] = v;
    return out;
  }, track);

  const profileProxy = makeStoreProxy(useProfileStore, () => {
    const s: any = useProfileStore.getState();
    return { appMode: s.appMode, config: s.config || s.profileConfig || null, profile: s.profile };
  }, track);

  const padProxy = makeStoreProxy(usePadStore, () => {
    const s = usePadStore.getState();
    return { pads: s.pads, masterVolume: s.masterVolume };
  }, track);

  function panelRegisterCompat(configOrId: any, maybeConfig?: any): string {
    requirePerm('ui:inject');
    const cfg = typeof configOrId === 'string' ? { ...(maybeConfig || {}), id: configOrId } : { ...(configOrId || {}) };
    if (!cfg.id) throw new Error(tr('panel.register 需要 id', 'panel.register requires id'));
    const id = String(cfg.id);
    let component = cfg.component;
    if (!component && typeof cfg.render === 'function') {
      const renderFn = cfg.render;
      component = function ModRenderComponent() { return renderFn(); };
    }
    if (typeof component !== 'function') throw new Error(tr('panel.register 需要 component 组件或 render 函数', 'panel.register requires a component or render function'));
    modUIRegistry.registerPanel({
      id,
      title: String(cfg.title || id),
      icon: cfg.icon,
      component,
      position: normalizePosition(cfg.position) as ModPanelPosition,
    });
    track(() => modUIRegistry.unregisterPanel(id));
    return id;
  }

  return {
    logger,

    notifications: {
      show: (...args: any[]) => {
        const types = ['info', 'success', 'warning', 'error'] as const;
        let title = '';
        let body: string | undefined;
        let kind: string | undefined;

        // 兼容 (type, title, body) 与 (title, body|options)
        if (typeof args[0] === 'string' && types.includes(args[0] as any) && typeof args[1] === 'string') {
          kind = args[0];
          title = args[1];
          body = args[2] !== undefined ? String(args[2]) : undefined;
        } else {
          title = String(args[0] ?? '');
          const opt = args[1];
          if (typeof opt === 'string') body = opt;
          else if (opt && typeof opt === 'object') {
            body = opt.body || opt.description;
            kind = opt.type;
          }
        }

        switch (kind) {
          case 'success': feedback.toast.success(title, { description: body }); break;
          case 'error': feedback.toast.error(title, { description: body }); break;
          case 'warning': feedback.toast.warning(title, { description: body }); break;
          case 'info': feedback.toast.info(title, { description: body }); break;
          default: feedback.toast.message(title, { description: body }); break;
        }
      },
    },

    storage,

    ui: {
      toolbar: {
        addButton: (configOrId: any, maybeConfig?: any): string => {
          requirePerm('ui:inject');
          const cfg = typeof configOrId === 'string' ? { ...(maybeConfig || {}), id: configOrId } : { ...(configOrId || {}) };
          if (!cfg.id) throw new Error(tr('toolbar.addButton 需要 id', 'toolbar.addButton requires id'));
          const id = String(cfg.id);
          modUIRegistry.addButton({
            id,
            icon: cfg.icon || '🔧',
            label: cfg.label,
            tooltip: cfg.tooltip || cfg.label || id,
            onClick: typeof cfg.onClick === 'function' ? cfg.onClick : () => {},
          });
          track(() => modUIRegistry.removeButton(id));
          return id;
        },
        removeButton: (id: string) => modUIRegistry.removeButton(id),
      },
      panel: {
        register: panelRegisterCompat,
        unregister: (id: string) => modUIRegistry.unregisterPanel(id),
        open: (id: string) => modUIRegistry.openPanel(id),
        close: (id: string) => modUIRegistry.closePanel(id),
      },
      settings: {
        addTab: (configOrId: any, maybeConfig?: any): string => {
          requirePerm('ui:inject');
          const cfg = typeof configOrId === 'string' ? { ...(maybeConfig || {}), id: configOrId } : { ...(configOrId || {}) };
          let component = cfg.component;
          if (!component && typeof cfg.render === 'function') {
            const renderFn = cfg.render;
            component = function ModSettingsRenderComponent() { return renderFn(); };
          }
          if (!cfg.id || typeof component !== 'function') throw new Error(tr('settings.addTab 需要 id 和 component（或 render 函数）', 'settings.addTab requires id and component (or render function)'));
          const id = String(cfg.id);
          modUIRegistry.addSettingsTab({ id, title: String(cfg.title || id), icon: cfg.icon, component });
          track(() => modUIRegistry.removeSettingsTab(id));
          return id;
        },
        removeTab: (id: string) => modUIRegistry.removeSettingsTab(id),
        getAll: () => settingsProxy.getState(),
      },
      theme: {
        register: (theme) => {
          requirePerm('ui:theme');
          modUIRegistry.registerTheme(theme);
          track(() => modUIRegistry.unregisterTheme(theme.id));
        },
        unregister: (id) => modUIRegistry.unregisterTheme(id),
        activate: (id) => {
          requirePerm('ui:theme');
          modUIRegistry.activateTheme(id);
        },
      },
      mixer: {
        addKnob: (configOrId: any, maybeConfig?: any) => {
          requirePerm('ui:inject');
          const cfg = typeof configOrId === 'string' ? { ...(maybeConfig || {}), id: configOrId } : { ...(configOrId || {}) };
          if (!cfg.id) throw new Error(tr('mixer.addKnob 需要 id', 'mixer.addKnob requires id'));
          const id = String(cfg.id);
          modUIRegistry.addKnob({
            id,
            label: String(cfg.label || id),
            min: Number(cfg.min ?? 0),
            max: Number(cfg.max ?? 1),
            value: Number(cfg.value ?? cfg.min ?? 0),
            defaultValue: Number(cfg.defaultValue ?? cfg.value ?? 0),
            onChange: typeof cfg.onChange === 'function' ? cfg.onChange : () => {},
          });
          track(() => modUIRegistry.removeKnob(id));
        },
        removeKnob: (id: string) => modUIRegistry.removeKnob(id),
      },
      inject: (configOrId: any, maybeConfig?: any): string => {
        return panelRegisterCompat(configOrId, maybeConfig);
      },
    },

    audio: {
      getContext: () => {
        requirePerm('audio:engine');
        const ctx = getSharedAudioContext();
        if (ctx.state === 'suspended') void ctx.resume();
        return getSafeAudioContext();
      },
      insertEffect: (idOrNode: any, nodeOrId?: any): AudioNode => {
        requirePerm('audio:engine');
        const inserted = insertMasterEffect(idOrNode, nodeOrId);
        track(() => { removeMasterEffect(inserted); });
        return inserted;
      },
      removeEffect: (idOrNode: any): boolean => {
        requirePerm('audio:engine');
        return removeMasterEffect(idOrNode);
      },
      onPadTrigger: (callback) => {
        requirePerm('audio:engine');
        const unsub = onGlobalEvent('pad:trigger', (padId: any, options: any) => callback(String(padId), options));
        return trackableUnsub(unsub);
      },
      getParam: (path: string) => {
        if (path === 'master.volume') return usePlayerStore.getState().volume;
        return (usePlayerStore.getState() as any)[path];
      },
      setParam: (path: string, value: any) => {
        requirePerm('audio:engine');
        if (path === 'master.volume') { usePlayerStore.getState().setVolume(Number(value)); return; }
        const st: any = usePlayerStore.getState();
        const setter = st[`set${path.charAt(0).toUpperCase()}${path.slice(1)}`];
        if (typeof setter === 'function') setter.call(st, value);
        else logger.warn(`Unknown audio param: ${path}`);
      },
      midi: {
        play: (filePath: string) => {
          if (!hasPerm('audio:midi') && !hasPerm('audio:engine')) return Promise.reject(new Error(tr('Permission denied: 模组需要权限 "audio:midi"', 'Permission denied: mod requires "audio:midi"')));
          return midiPlay(filePath);
        },
        stop: () => {
          if (!hasPerm('audio:midi') && !hasPerm('audio:engine')) throw new Error(tr('Permission denied: 模组需要权限 "audio:midi"', 'Permission denied: mod requires "audio:midi"'));
          midiStop();
        },
        isPlaying: (filePath: string) => {
          if (!hasPerm('audio:midi') && !hasPerm('audio:engine')) throw new Error(tr('Permission denied: 模组需要权限 "audio:midi"', 'Permission denied: mod requires "audio:midi"'));
          return midiIsPlaying(filePath);
        },
        onStateChange: (callback) => {
          if (!hasPerm('audio:midi') && !hasPerm('audio:engine')) throw new Error(tr('Permission denied: 模组需要权限 "audio:midi"', 'Permission denied: mod requires "audio:midi"'));
          const unsub = usePlayerStore.subscribe((state) => {
            const fp = state.currentSamplePath || '';
            const isMidi = /\.(mid|midi)$/i.test(fp);
            callback(isMidi && state.isPlaying ? fp : null, !!(isMidi && state.isPlaying));
          });
          return trackableUnsub(unsub);
        },
      },
    },

    stores: {
      player: playerProxy,
      library: libraryProxy,
      settings: settingsProxy,
      profile: profileProxy,
      pad: padProxy,
    },

    hooks: {
      register: (name: string, callback: (...args: any[]) => any) => {
        if (typeof name !== 'string' || !name || typeof callback !== 'function') {
          throw new Error(tr('hooks.register 需要 (name: string, callback: Function)', 'hooks.register requires (name: string, callback: Function)'));
        }
        return trackableUnsub(onGlobalEvent(name, callback));
      },
      unregister: (name: string, callback: (...args: any[]) => any) => {
        globalEventBus.get(name)?.delete(callback);
      },
      emit: (name: string, ...args: any[]) => emitGlobalEvent(name, ...args),
    },

    network: (() => {
      const raw = createModNetwork(modId, callMain);
      const guard = <T extends (...args: any[]) => any>(fn: T): T => {
        return ((...args: any[]) => {
          try { requirePerm('network'); } catch (e) { return Promise.reject(e); }
          return fn(...args);
        }) as T;
      };
      return {
        get: guard(raw.get),
        post: guard(raw.post),
        put: guard(raw.put),
        delete: guard(raw.delete),
        fetch: guard(raw.fetch),
        jsonp: guard(raw.jsonp),
      };
    })(),

    ipc: {
      handle: (_channel: string, _handler: (...args: any[]) => any) => {
        throw new Error(tr('api.ipc.handle 仅在主进程模组入口（zip 包内 main.js / entry.main）中可用；渲染进程请用 api.ipc.invoke 调用', 'api.ipc.handle is only available in the main-process mod entry (main.js / entry.main); use api.ipc.invoke in the renderer'));
      },
      invoke: async (channel: string, ...args: any[]) => {
        const required = APP_CHANNEL_PERMISSIONS[channel];
        if (required) {
          const ok = required.some(p => permissions.includes(p));
          if (!ok) throw new Error(tr('Permission denied: 调用 {{ch}} 需要权限 {{req}}', 'Permission denied: calling {{ch}} requires {{req}}').replace('{{ch}}', channel).replace('{{req}}', required.join(' / ')));
        } else if (!permissions.includes('ipc:invoke')) {
          // 非内置 App 通道视为模组自定义主进程 RPC（调用自身 main.js 注册的 handler 无需额外权限；
          // 若模组未声明 ipc:invoke 且通道不存在，主进程也会给出明确白名单拒绝错误）
        }
        return await callMain(IPC_CHANNELS.MOD_RPC_INVOKE, { modId, channel, args });
      },
    },

    db: {
      query: async (sqlText: string, params?: any[]) => {
        requirePerm('library:read');
        return await callMain(IPC_CHANNELS.MOD_DB_QUERY, { modId, sql: sqlText, params });
      },
      insert: async (table: string, data: Record<string, any>) => {
        requirePerm('library:write');
        return await callMain(IPC_CHANNELS.MOD_DB_INSERT, { modId, table, data });
      },
    },

    fs: {
      readFile: async (path: string) => {
        requirePerm('storage:read');
        return await callMain(IPC_CHANNELS.MOD_FS_READ, { modId, path });
      },
      writeFile: async (path: string, content: string) => {
        requirePerm('storage:write');
        return await callMain(IPC_CHANNELS.MOD_FS_WRITE, { modId, path, content });
      },
      list: async (path?: string) => {
        if (!hasPerm('storage:read') && !hasPerm('storage:write')) requirePerm('storage:read');
        return await callMain(IPC_CHANNELS.MOD_FS_LIST, { modId, path });
      },
    },
  };
}

export function createVersionedApi(
  modId: string,
  targetApiVersion?: string,
  opts?: CreateModApiOptions,
): ModAPI {
  const baseApi = createModAPI(modId, opts);
  const compat = isApiCompatible(targetApiVersion);

  if (!compat.compatible) {
    throw new Error(`API incompatible: ${compat.reason}`);
  }

  // 当前注册表只含 1.0.0，完整 API 与 baseApi 一致（保留版本注册表结构供未来扩展）
  void CURRENT_API_VERSION;
  return baseApi;
}

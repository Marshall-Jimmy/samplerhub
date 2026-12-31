import { tr } from '../i18n/uiLang';
/**
 * 模组系统类型定义
 */

/**
 * 当前应用支持的 Mod API 版本
 * 格式：major.minor.patch
 * - major: 不兼容变更（旧模组可能无法运行）
 * - minor: 向后兼容的新功能
 * - patch: bug 修复
 */
export const CURRENT_API_VERSION = '1.0.0';

/**
 * API 版本兼容性检查
 */
export function isApiCompatible(modApiVersion: string | undefined): {
  compatible: boolean;
  reason?: string;
  appVersion: string;
} {
  if (!modApiVersion) {
    // 未声明 apiVersion 的模组使用 legacy 模式（兼容 1.0.0 的基础 API）
    return { compatible: true, appVersion: CURRENT_API_VERSION };
  }

  const [modMajor] = modApiVersion.split('.').map(Number);
  const [appMajor] = CURRENT_API_VERSION.split('.').map(Number);

  if (modMajor > appMajor) {
    return {
      compatible: false,
      reason: tr('模组需要 API v{{mod}}，但当前应用只支持 v{{cur}}。请更新应用。', 'Mod requires API v{{mod}}, but this app only supports v{{cur}}. Please update the app.').replace('{{mod}}', modApiVersion).replace('{{cur}}', CURRENT_API_VERSION),
      appVersion: CURRENT_API_VERSION,
    };
  }

  if (modMajor < appMajor) {
    // 旧主版本：尝试向后兼容，但标记为 deprecated
    return {
      compatible: true,
      reason: tr('模组使用旧版 API v{{ver}}，部分新功能可能不可用。', 'Mod uses legacy API v{{ver}}; some newer features may be unavailable.').replace('{{ver}}', modApiVersion),
      appVersion: CURRENT_API_VERSION,
    };
  }

  return { compatible: true, appVersion: CURRENT_API_VERSION };
}

export interface ModManifest {
  id: string;
  name: string;
  version: string;
  apiVersion?: string;  // 模组声明兼容的 API 版本
  author: string;
  description: string;
  homepage?: string;
  minAppVersion?: string;
  permissions: ModPermission[];
  entry?: {
    main?: string;
    renderer?: string;
  };
  hooks?: Record<string, boolean>;
}

export type ModPermission =
  | 'audio:engine'
  | 'audio:mixer'
  | 'audio:midi'
  | 'ui:inject'
  | 'ui:theme'
  | 'storage:read'
  | 'storage:write'
  | 'ipc:invoke'
  | 'library:read'
  | 'library:write'
  | 'network';

export interface ModInstance {
  manifest: ModManifest;
  enabled: boolean;
  code?: string;
  mainCode?: string;
  styles?: string;
  lastError?: string;
  activate?: (api: ModAPI) => void | Promise<void>;
  deactivate?: (api: ModAPI) => void | Promise<void>;
}

export interface ModAPI {
  // 基础
  logger: ModLogger;
  notifications: ModNotifications;
  storage: ModStorage;

  // UI
  ui: ModUI;

  // 音频
  audio: ModAudio;

  // 状态
  stores: ModStores;

  // 钩子
  hooks: ModHooks;

  // 网络
  network: ModNetwork;

  // IPC（主进程 RPC 与受控 App 通道）
  ipc?: ModIPC;

  // 数据库（主进程沙箱查询）
  db?: ModDB;

  // 沙箱文件系统（userData/mods-data/<modId>/）
  fs?: ModFS;
}

export interface ModFS {
  readFile: (path: string) => Promise<string>;
  writeFile: (path: string, content: string) => Promise<boolean>;
  list: (path?: string) => Promise<Array<{ name: string; isDirectory: boolean }>>;
}

export interface ModLogger {
  info: (...args: any[]) => void;
  warn: (...args: any[]) => void;
  error: (...args: any[]) => void;
}

export interface ModNotifications {
  show: (...args: any[]) => void;
}

/** 模组 KV 存储（主进程磁盘 kv.json，按 manifest.permissions 权威校验；全部为异步 API） */
export interface ModStorage {
  get: <T = any>(key: string) => Promise<T | undefined>;
  set: <T = any>(key: string, value: T) => Promise<void>;
  remove: (key: string) => Promise<void>;
  keys: () => Promise<string[]>;
  clear: () => Promise<void>;
}

export interface ModUI {
  toolbar: {
    addButton: (configOrId: any, maybeConfig?: any) => string;
    removeButton: (id: string) => void;
  };
  panel: {
    register: (configOrId: any, maybeConfig?: any) => string;
    unregister: (id: string) => void;
    open: (id: string) => void;
    close: (id: string) => void;
  };
  settings: {
    addTab: (configOrId: any, maybeConfig?: any) => string;
    removeTab: (id: string) => void;
    getAll?: () => Record<string, any>;
  };
  theme: {
    register: (theme: { id: string; name: string; variables: Record<string, string> }) => void;
    unregister: (id: string) => void;
    activate: (id: string) => void;
  };
  mixer: {
    addKnob: (config: any, maybeConfig?: any) => void;
    removeKnob: (id: string) => void;
  };
  /** @deprecated Use panel.register instead */
  inject?: (config: any, maybeConfig?: any) => string;
}

export interface ModAudio {
  getContext: () => AudioContext | null;
  insertEffect: (idOrNode: any, nodeOrId?: any) => AudioNode;
  removeEffect: (idOrNode: any) => boolean;
  onPadTrigger: (callback: (padId: string, options: any) => void) => () => void;
  getParam: (path: string) => any;
  setParam: (path: string, value: any) => void;
  midi: {
    play: (filePath: string) => Promise<void>;
    stop: () => void;
    isPlaying: (filePath: string) => boolean;
    onStateChange: (callback: (filePath: string | null, playing: boolean) => void) => () => void;
  };
}

export interface ModStores {
  [storeName: string]: {
    getState: () => any;
    subscribe: (callback: (state: any) => void) => () => void;
    [prop: string]: any;
  };
}

export interface ModHooks {
  register: (name: string, callback: (...args: any[]) => any) => () => void;
  unregister: (name: string, callback: (...args: any[]) => any) => void;
  emit: (name: string, ...args: any[]) => void;
}

export interface ModIPC {
  handle: (channel: string, handler: (...args: any[]) => any) => void;
  invoke: (channel: string, ...args: any[]) => Promise<any>;
}

export interface ModDB {
  query: (sql: string, params?: any[]) => Promise<any[]>;
  insert: (table: string, data: Record<string, any>) => Promise<void>;
}

export interface ModNetwork {
  get: (url: string, optionsOrParams?: ModRequestOptions | Record<string, string>, maybeOptions?: ModRequestOptions) => Promise<ModResponse>;
  post: (url: string, data?: any, options?: ModRequestOptions) => Promise<ModResponse>;
  put: (url: string, data?: any, options?: ModRequestOptions) => Promise<ModResponse>;
  delete: (url: string, options?: ModRequestOptions | Record<string, string>) => Promise<ModResponse>;
  fetch: (url: string, init?: RequestInit & { timeout?: number }) => Promise<ModResponse>;
  jsonp: (url: string, callbackParam?: string, timeout?: number) => Promise<any>;
}

export interface ModRequestOptions {
  headers?: Record<string, string>;
  params?: Record<string, string>;
  timeout?: number;
  responseType?: 'json' | 'text' | 'blob' | 'arraybuffer';
}

export interface ModResponse {
  ok: boolean;
  status: number;
  statusText: string;
  headers: Record<string, string>;
  data: any;
  url: string;
}

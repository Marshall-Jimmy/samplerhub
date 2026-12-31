/**
 * 渲染层模组沙箱运行时（替代 new Function 动态编译）
 *
 * 设计：
 * 1. 模组代码不再交给 `new Function`/`eval` 编译，而是包装成原生 ES 模块，
 *    由浏览器通过 Blob URL `import()` 加载（Node 测试环境回退 data: URL）。
 *    配合 index.html 的 CSP（移除 'unsafe-eval'），渲染层获得与主进程 vm
 *    (`codeGeneration: { strings: false, wasm: false }`) 对等的动态代码生成约束。
 * 2. 包装后的模块只导出一个工厂函数；工厂把模组源码体放在一个带参数遮蔽的
 *    严格模式函数体里，`window / document / navigator / localStorage / fetch /
 *    XMLHttpRequest / WebSocket / Function / require / process / AudioContext ...`
 *    全部被收窄的 facade 遮蔽，模组只能看到白名单能力：
 *    - window.React / window.Tone / 受控 import('sonner' | 'react' | 'tone')
 *    - 受追踪的定时器 / requestAnimationFrame / window 事件监听（停用时自动回收）
 *    - 只读 document（仅查询）、只读基础 navigator 信息与 clipboard.writeText
 *    - 网络只能走 api.network（主进程 mod:http + network 权限二次校验）
 *    - 存储只能走 api.storage（主进程 mod:kv:* + storage 权限二次校验）
 * 3. 同 source 的模块命名空间按 LRU 缓存；每次启用重新调用工厂，模组顶层
 *    `let/const` 与默认导出对象都是全新实例，互不残留状态。
 */
import React from 'react';
import { tr } from '../i18n/uiLang';
import { logger } from '../utils/logger';

export interface ModTimerApi {
  setTimeout: typeof window.setTimeout;
  clearTimeout: typeof window.clearTimeout;
  setInterval: typeof window.setInterval;
  clearInterval: typeof window.clearInterval;
  requestAnimationFrame: (cb: FrameRequestCallback) => number;
  cancelAnimationFrame: (id: number) => void;
}

export interface ModRuntimeHooks {
  modId: string;
  timers: ModTimerApi;
  track: (dispose: () => void) => void;
}

export interface ModRuntimeArgs {
  args: unknown[];
  moduleObj: { exports: any };
  exportsObj: Record<string, any>;
}

export interface ModFactoryResult {
  __localActivate?: (api: any) => void | Promise<void>;
  __localDeactivate?: (api: any) => void | Promise<void>;
}

export type ModModuleFactory = (args: unknown[]) => ModFactoryResult | undefined;

/** 模组源码体里被参数遮蔽的全局名（顺序与 args 一一对应） */
const SHADOWED_PARAMS = [
  'module', 'exports',
  'window', 'self', 'globalThis', 'top', 'parent', 'frames', 'document', 'navigator', 'console',
  'fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource',
  'localStorage', 'sessionStorage', 'indexedDB',
  'Function', 'Worker', 'SharedWorker', 'importScripts', 'Blob', 'URL',
  'require', 'process', 'Buffer', 'global',
  'AudioContext', 'webkitAudioContext', 'OfflineAudioContext',
  'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval',
  'requestAnimationFrame', 'cancelAnimationFrame',
  'React', 'Tone', '__modImport',
] as const;

const FACTORY_CACHE_LIMIT = 48;
const factoryCache = new Map<string, Promise<ModModuleFactory>>();
let sonnerModulePromise: Promise<any> | null = null;

function isNodeRuntime(): boolean {
  // Node / Vitest：有 process 且 UA 不是 Electron；Electron 渲染进程使用 Blob URL
  try {
    if (typeof process === 'undefined' || !process.versions?.node) return false;
    const ua = typeof navigator !== 'undefined' ? String(navigator.userAgent || '') : '';
    return !/electron/i.test(ua);
  } catch {
    return false;
  }
}

/** 与旧实现保持兼容的 ESM → 工厂体 转换（仅做语法改写，不做任何代码执行） */
export function transformModCode(code: string): string {
  return code
    // 去掉顶层静态 import 行（模组不能解析裸模块名，受控动态 import 走 __modImport）
    .replace(/^[ \t]*import\s+[\s\S]*?from\s*['"][^'"]+['"]\s*;?[ \t]*$/gm, '// import removed')
    .replace(/^[ \t]*import\s*['"][^'"]+['"]\s*;?[ \t]*$/gm, '// import removed')
    // export default -> module.exports =
    .replace(/(^|\n)[ \t]*export\s+default\s+/g, '$1module.exports = ')
    // export function/const/... -> 去掉 export 关键字（保留顶层声明供 __localActivate 捕获）
    .replace(/(^|\n)[ \t]*export\s+(?=(async\s+function|function|const|let|var|class)\b)/g, '$1')
    // 动态 import('...') -> 受控 __modImport('...')
    .replace(/\bimport\s*\(/g, '__modImport(');
}

/** 预检模组代码括号配平（跳过字符串、模板字面量与注释），阻止闭合 IIFE 语法逃逸 */
function assertBalancedSyntax(body: string): void {
  const stack: string[] = [];
  const pairs: Record<string, string> = { '(': ')', '[': ']', '{': '}' };
  const closers = new Set([')', ']', '}']);
  let i = 0;
  const len = body.length;

  while (i < len) {
    const ch = body[i];
    const next = body[i + 1];

    // Single-line comment
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < len && body[i] !== '\n') i++;
      continue;
    }
    // Block comment
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < len && !(body[i] === '*' && body[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    // String literal
    if (ch === '\'' || ch === '"') {
      const quote = ch;
      i++;
      while (i < len) {
        if (body[i] === '\\') { i += 2; continue; }
        if (body[i] === quote) { i++; break; }
        i++;
      }
      continue;
    }
    // Template literal (simple scan respecting escapes and ${ ... } nesting)
    if (ch === '`') {
      i++;
      while (i < len) {
        if (body[i] === '\\') { i += 2; continue; }
        if (body[i] === '`') { i++; break; }
        if (body[i] === '$' && body[i + 1] === '{') {
          stack.push('`${');
          i += 2;
          break;
        }
        i++;
      }
      continue;
    }
    if (ch in pairs) {
      stack.push(ch);
      i++;
      continue;
    }
    if (closers.has(ch)) {
      const top = stack.pop();
      if (ch === '}' && top === '`${') {
        // Resume scanning template literal body
        i++;
        while (i < len) {
          if (body[i] === '\\') { i += 2; continue; }
          if (body[i] === '`') { i++; break; }
          if (body[i] === '$' && body[i + 1] === '{') {
            stack.push('`${');
            i += 2;
            break;
          }
          i++;
        }
        continue;
      }
      if (!top || pairs[top] !== ch) {
        throw new SyntaxError(tr('模组代码语法不平衡（疑似越界闭合 "{{ch}}"），已拒绝加载', 'Mod code has unbalanced syntax (possible out-of-bounds closing "{{ch}}") — loading refused').replace('{{ch}}', ch));
      }
      i++;
      continue;
    }
    i++;
  }
  if (stack.length > 0) {
    throw new SyntaxError(tr('模组代码括号未闭合，已拒绝加载', 'Mod code has unclosed brackets — loading refused'));
  }
}

/** 生成原生 ES 模块源码：导出以受控参数调用模组函数体的工厂 */
export function buildModModuleSource(code: string): string {
  const body = transformModCode(code);
  assertBalancedSyntax(body);
  return [
    '// SamplerHub mod module (native ESM; wrapped in a lexical scope with shadowed globals)',
    'export default function (__samplerhubArgs) {',
    `  return (function (${SHADOWED_PARAMS.join(', ')}) {`,
    body,
    '  ;return { __localActivate: typeof activate === "function" ? activate : undefined, __localDeactivate: typeof deactivate === "function" ? deactivate : undefined };',
    '  }).apply(undefined, __samplerhubArgs);',
    '}',
    '',
  ].join('\n');
}

async function importModModule(source: string): Promise<ModModuleFactory> {
  if (isNodeRuntime()) {
    // Node（Vitest）环境不支持 import(blob:)，改用 data: URL（同样是原生 ESM 加载，不走 new Function）
    const url = `data:text/javascript;charset=utf-8,${encodeURIComponent(source)}`;
    const ns = await import(/* @vite-ignore */ url);
    return ns.default as ModModuleFactory;
  }
  const blob = new Blob([source], { type: 'text/javascript' });
  const url = URL.createObjectURL(blob);
  try {
    const ns = await import(/* @vite-ignore */ url);
    return ns.default as ModModuleFactory;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** 按源码缓存模块命名空间工厂（LRU 48）；加载失败自动移除缓存便于修复后重试 */
export function loadModFactory(code: string): Promise<ModModuleFactory> {
  let pending = factoryCache.get(code);
  if (!pending) {
    if (factoryCache.size >= FACTORY_CACHE_LIMIT) {
      const oldest = factoryCache.keys().next().value;
      if (oldest !== undefined) factoryCache.delete(oldest);
    }
    pending = importModModule(buildModModuleSource(code)).catch((err: unknown) => {
      factoryCache.delete(code);
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(tr('模组代码加载失败: {{msg}}', 'Mod code failed to load: {{msg}}').replace('{{msg}}', msg));
    });
    factoryCache.set(code, pending);
  }
  return pending;
}

/** 仅供测试：清空模块缓存 */
export function clearModFactoryCache(): void {
  factoryCache.clear();
  sonnerModulePromise = null;
}

function blockedCall(label: string, hint: string): (...args: unknown[]) => never {
  // 普通函数（非箭头函数），既能被直接调用也能被 `new` 调用（如 new XMLHttpRequest()）
  return function blocked(): never {
    throw new Error(tr('{{label}} 不可用：{{hint}}', '{{label}} unavailable: {{hint}}').replace('{{label}}', label).replace('{{hint}}', hint));
  } as (...args: unknown[]) => never;
}

function blockedStorage(name: string): any {
  return new Proxy(Object.create(null), {
    get(_target, prop) {
      if (typeof prop === 'symbol') return undefined;
      throw new Error(tr('{{name}} 不可用：模组请使用 api.storage（需要 storage:read / storage:write 权限）', '{{name}} unavailable: mods must use api.storage (requires storage:read / storage:write permission)').replace('{{name}}', name));
    },
    set() {
      throw new Error(tr('{{name}} 不可用：模组请使用 api.storage（需要 storage:read / storage:write 权限）', '{{name}} unavailable: mods must use api.storage (requires storage:read / storage:write permission)').replace('{{name}}', name));
    },
  });
}

function readonlyObject<T extends object>(obj: T, name: string): T {
  return new Proxy(obj, {
    set() { throw new Error(tr('{{name}} 是共享只读对象，模组不能修改它', '{{name}} is a shared read-only object and cannot be modified by mods').replace('{{name}}', name)); },
    defineProperty() { throw new Error(tr('{{name}} 是共享只读对象，模组不能修改它', '{{name}} is a shared read-only object and cannot be modified by mods').replace('{{name}}', name)); },
    deleteProperty() { throw new Error(tr('{{name}} 是共享只读对象，模组不能修改它', '{{name}} is a shared read-only object and cannot be modified by mods').replace('{{name}}', name)); },
  });
}

const HOOK_NAMES = [
  'useState', 'useEffect', 'useLayoutEffect', 'useMemo', 'useRef',
  'useCallback', 'useReducer', 'useContext', 'useId', 'useSyncExternalStore',
] as const;

const WINDOW_SELF_KEYS = new Set(['window', 'self', 'globalThis', 'top', 'parent', 'frames']);
const WINDOW_BLOCKED: Record<string, string> = {
  electronAPI: tr('模组沙箱禁止访问主进程桥接 electronAPI，请使用 api.ipc / api.network / api.storage 等受权限控制的 API', 'Mod sandbox blocks electronAPI — use permission-gated api.ipc / api.network / api.storage instead'),
  ipcRenderer: tr('模组沙箱禁止访问主进程桥接 ipcRenderer', 'Mod sandbox blocks ipcRenderer'),
  require: tr('模组沙箱禁止访问 require()', 'Mod sandbox blocks require()'),
  module: tr('模组沙箱禁止访问 module 对象', 'Mod sandbox blocks the module object'),
  exports: tr('模组沙箱禁止访问 exports 对象', 'Mod sandbox blocks the exports object'),
  process: tr('模组沙箱禁止访问 process', 'Mod sandbox blocks process'),
  Buffer: tr('模组沙箱禁止访问 Buffer', 'Mod sandbox blocks Buffer'),
  global: tr('模组沙箱禁止访问 global', 'Mod sandbox blocks global'),
  __modImport: tr('请直接使用受控 import(\'sonner\' | \'react\' | \'tone\')', 'Use controlled import(\'sonner\' | \'react\' | \'tone\') instead'),
};
const WINDOW_RESERVED_WRITE = new Set([
  ...Object.keys(WINDOW_BLOCKED), ...WINDOW_SELF_KEYS, 'React', 'Tone', 'document', 'navigator', 'location',
  'localStorage', 'sessionStorage', 'fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource',
  'addEventListener', 'removeEventListener', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval',
  'requestAnimationFrame', 'cancelAnimationFrame', 'console',
]);

const DOCUMENT_QUERY_METHODS = new Set([
  'querySelector', 'querySelectorAll', 'getElementById', 'getElementsByClassName', 'getElementsByTagName', 'contains',
]);

/**
 * 把真实 DOM 节点/节点集合转成零引用的只读快照：
 * 不暴露节点对象本身、parentElement、style、dataset、innerHTML 等可写入口，
 * 防止模组通过 document.querySelector 的返回值反向拿到真实 document/window。
 */
function wrapDomValue(value: any): any {
  if (value === null || value === undefined || typeof value !== 'object') return value;
  const nodeType = value.nodeType;
  if (typeof nodeType === 'number' && nodeType >= 1) {
    return Object.freeze({
      nodeType,
      nodeName: String(value.nodeName ?? ''),
      tagName: value.tagName == null ? '' : String(value.tagName),
      id: value.id == null ? '' : String(value.id),
      className: value.className == null ? '' : String(value.className),
      textContent: value.textContent == null ? '' : String(value.textContent).slice(0, 4096),
      getAttribute: (name: string) => {
        try { const v = value.getAttribute(String(name)); return v == null ? null : String(v); }
        catch { return null; }
      },
      hasAttribute: (name: string) => {
        try { return !!value.hasAttribute(String(name)); } catch { return false; }
      },
      querySelector: (sel: string) => wrapDomValue(typeof value.querySelector === 'function' ? value.querySelector(String(sel)) : null),
      querySelectorAll: (sel: string) => wrapDomList(typeof value.querySelectorAll === 'function' ? value.querySelectorAll(String(sel)) : null),
      contains: () => false,
    });
  }
  if (typeof value.length === 'number' && (typeof value.item === 'function' || Array.isArray(value))) {
    return wrapDomList(value);
  }
  return Object.freeze({});
}

function wrapDomList(list: any): readonly any[] {
  if (!list || typeof list.length !== 'number') return Object.freeze([]);
  const out: any[] = [];
  const limit = Math.min(list.length, 500);
  for (let i = 0; i < limit; i++) {
    const item = list[i] ?? (typeof list.item === 'function' ? list.item(i) : null);
    out.push(wrapDomValue(item));
  }
  return Object.freeze(out);
}

/** 事件门面：只保留安全原始字段与 DOM 快照，绝不透出 event.view / 真实 target */
function sanitizeModEvent(event: any): any {
  if (!event || typeof event !== 'object') return event;
  const safe: Record<string, any> = Object.create(null);
  const primitives = [
    'type', 'key', 'code', 'keyCode', 'which', 'repeat',
    'shiftKey', 'ctrlKey', 'altKey', 'metaKey', 'button', 'buttons',
    'clientX', 'clientY', 'movementX', 'movementY', 'deltaX', 'deltaY', 'deltaMode',
    'timeStamp', 'isTrusted', 'pointerId', 'pageX', 'pageY', 'screenX', 'screenY',
  ];
  for (const k of primitives) {
    const v = event[k];
    if (v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') safe[k] = v;
  }
  safe.target = wrapDomValue(event.target);
  safe.currentTarget = wrapDomValue(event.currentTarget);
  safe.relatedTarget = wrapDomValue(event.relatedTarget);
  safe.preventDefault = () => { try { event.preventDefault?.(); } catch { /* noop */ } };
  safe.stopPropagation = () => { try { event.stopPropagation?.(); } catch { /* noop */ } };
  safe.stopImmediatePropagation = () => { try { event.stopImmediatePropagation?.(); } catch { /* noop */ } };
  return Object.freeze(safe);
}

/** 构建单次模组实例受控的运行时参数与 facade */
export function createModRuntimeArgs(hooks: ModRuntimeHooks): ModRuntimeArgs {
  const { modId, timers, track } = hooks;
  const prefix = `[Mod:${modId}]`;
  const realWindow: any = typeof window !== 'undefined' ? window : undefined;
  const tone = realWindow?.Tone;
  const reactFacade = readonlyObject(React as object, 'React') as typeof React;
  const toneFacade = tone && (typeof tone === 'object' || typeof tone === 'function')
    ? readonlyObject(tone as object, 'Tone')
    : undefined;

  const modImport = (specifier: string): Promise<any> => {
    if (specifier === 'sonner') {
      if (!sonnerModulePromise) sonnerModulePromise = import('sonner');
      return sonnerModulePromise;
    }
    if (specifier === 'react') {
      return Promise.resolve({ ...(React as any), default: reactFacade });
    }
    if (specifier === 'tone') {
      if (toneFacade) return Promise.resolve({ ...(toneFacade as any), default: toneFacade });
      return Promise.reject(new Error(tr('Tone.js 尚未加载完成，请稍后再试', 'Tone.js has not finished loading — try again shortly')));
    }
    return Promise.reject(new Error(tr('模组沙箱不允许动态导入模块: "{{spec}}"（支持 sonner / react / tone）', 'Mod sandbox disallows dynamic import of "{{spec}}" (supported: sonner / react / tone)').replace('{{spec}}', specifier)));
  };

  const consoleFacade = Object.freeze({
    log: (...args: unknown[]) => logger.info(prefix, ...args),
    info: (...args: unknown[]) => logger.info(prefix, ...args),
    debug: (...args: unknown[]) => logger.debug(prefix, ...args),
    warn: (...args: unknown[]) => logger.warn(prefix, ...args),
    error: (...args: unknown[]) => logger.error(prefix, ...args),
  });

  const navigatorFacade = new Proxy(Object.create(null), {
    get(_target, prop) {
      if (typeof prop === 'symbol') return undefined;
      if (prop === 'clipboard') {
        return Object.freeze({
          writeText: async (text: unknown) => {
            if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
              throw new Error(tr('当前环境不支持剪贴板写入', 'Clipboard writing is not supported in this environment'));
            }
            await navigator.clipboard.writeText(String(text ?? ''));
          },
        });
      }
      if (prop === 'userAgent' || prop === 'language' || prop === 'languages' || prop === 'platform') {
        return typeof navigator !== 'undefined' ? (navigator as any)[prop] : undefined;
      }
      throw new Error(tr('navigator.{{prop}} 不可用：模组沙箱仅开放 clipboard.writeText 与基础只读信息', 'navigator.{{prop}} unavailable: mod sandbox only exposes clipboard.writeText and basic read-only info').replace('{{prop}}', String(prop)));
    },
    set() { throw new Error(tr('navigator 是只读对象', 'navigator is read-only')); },
  });

  const documentFacade = new Proxy(Object.create(null), {
    get(_target, prop) {
      if (typeof prop === 'symbol') return undefined;
      if (typeof document === 'undefined') return undefined;
      if (DOCUMENT_QUERY_METHODS.has(prop)) {
        return (...args: any[]) => wrapDomValue((document as any)[prop].apply(document, args));
      }
      if (prop === 'readyState') return document.readyState;
      if (prop === 'visibilityState') return document.visibilityState;
      throw new Error(tr('document.{{prop}} 不可用：模组沙箱只允许只读查询（如 querySelector），界面请使用 api.ui 注册', 'document.{{prop}} unavailable: mod sandbox allows read-only queries (e.g. querySelector); register UI via api.ui').replace('{{prop}}', String(prop)));
    },
    set() { throw new Error(tr('document 是只读对象，界面请使用 api.ui 注册', 'document is read-only; register UI via api.ui')); },
  });

  // 原始 listener → 已包装 listener（停用/模组自行移除时一并解绑）
  const listenerWrappers = new Map<any, Map<string, Set<Function>>>();
  const addEventListenerFacade = (type: string, listener: any, options?: any) => {
    if (typeof listener !== 'function' && typeof listener !== 'object') {
      throw new TypeError(tr('addEventListener 的 listener 必须是函数或对象', 'addEventListener listener must be a function or object'));
    }
    const eventType = String(type);
    const wrapped = (...args: any[]) => {
      const safeEvent = sanitizeModEvent(args[0]);
      try {
        if (typeof listener === 'function') listener.call(windowFacade, safeEvent, ...args.slice(1));
        else if (listener && typeof listener.handleEvent === 'function') listener.handleEvent(safeEvent);
      } catch (e) { logger.error(`[Mod:${modId}] event listener error`, e); }
    };
    let byType = listenerWrappers.get(listener);
    if (!byType) { byType = new Map(); listenerWrappers.set(listener, byType); }
    let set = byType.get(eventType);
    if (!set) { set = new Set(); byType.set(eventType, set); }
    set.add(wrapped);
    realWindow?.addEventListener(eventType, wrapped, options);
    let removed = false;
    track(() => {
      if (removed) return;
      removed = true;
      try { realWindow?.removeEventListener(eventType, wrapped, options); } catch { /* noop */ }
      set!.delete(wrapped);
    });
  };
  const removeEventListenerFacade = (type: string, listener: any, options?: any) => {
    const eventType = String(type);
    const set = listenerWrappers.get(listener)?.get(eventType);
    if (set) {
      for (const wrapped of Array.from(set)) {
        try { realWindow?.removeEventListener(eventType, wrapped, options); } catch { /* noop */ }
      }
      set.clear();
    }
    listenerWrappers.get(listener)?.delete(eventType);
  };

  const locationFacade = (() => {
    try {
      const loc = typeof location !== 'undefined' ? location : null;
      return Object.freeze({
        href: loc?.href ?? '', origin: loc?.origin ?? '', pathname: loc?.pathname ?? '',
        search: loc?.search ?? '', hash: loc?.hash ?? '',
      });
    } catch {
      return Object.freeze({ href: '', origin: '', pathname: '', search: '', hash: '' });
    }
  })();

  const blockedAudioContext = function (): never {
    throw new Error(tr('直接创建 AudioContext 不可用：请使用 api.audio.getContext()（需要 audio:engine 权限）', 'Direct AudioContext creation is blocked — use api.audio.getContext() (requires audio:engine permission)'));
  };

  const expando: Record<string, any> = Object.create(null);
  const windowFacade: any = new Proxy(expando, {
    get(target, prop) {
      if (typeof prop === 'symbol') return undefined;
      switch (prop) {
        case 'React': return reactFacade;
        case 'Tone': return toneFacade;
        case 'document': return documentFacade;
        case 'navigator': return navigatorFacade;
        case 'location': return locationFacade;
        case 'console': return consoleFacade;
        case 'localStorage': return blockedStorage('localStorage');
        case 'sessionStorage': return blockedStorage('sessionStorage');
        case 'indexedDB': return blockedStorage('indexedDB');
        case 'fetch': return blockedCall('fetch', tr('请使用 api.network（需要 network 权限）', 'Use api.network (requires network permission)'));
        case 'XMLHttpRequest': return blockedCall('XMLHttpRequest', tr('请使用 api.network（需要 network 权限）', 'Use api.network (requires network permission)'));
        case 'WebSocket': return blockedCall('WebSocket', tr('请使用 api.network（需要 network 权限）', 'Use api.network (requires network permission)'));
        case 'EventSource': return blockedCall('EventSource', tr('请使用 api.network（需要 network 权限）', 'Use api.network (requires network permission)'));
        case 'AudioContext': case 'webkitAudioContext': case 'OfflineAudioContext':
          return blockedAudioContext;
        case 'addEventListener': return addEventListenerFacade;
        case 'removeEventListener': return removeEventListenerFacade;
        case 'setTimeout': return timers.setTimeout;
        case 'clearTimeout': return timers.clearTimeout;
        case 'setInterval': return timers.setInterval;
        case 'clearInterval': return timers.clearInterval;
        case 'requestAnimationFrame': return timers.requestAnimationFrame;
        case 'cancelAnimationFrame': return timers.cancelAnimationFrame;
        case '__modImport': return modImport;
        default: break;
      }
      if (WINDOW_SELF_KEYS.has(prop)) return windowFacade;
      if (prop in WINDOW_BLOCKED) throw new Error(WINDOW_BLOCKED[prop]);
      if ((HOOK_NAMES as readonly string[]).includes(prop)) return (React as any)[prop];
      if (prop in target) return target[prop];
      return undefined;
    },
    set(target, prop, value) {
      if (typeof prop === 'symbol') return false;
      if (WINDOW_RESERVED_WRITE.has(prop) || prop in WINDOW_BLOCKED) {
        throw new Error(tr('window.{{prop}} 是受保护属性，模组不能修改', 'window.{{prop}} is protected and cannot be modified by mods').replace('{{prop}}', prop));
      }
      target[prop] = value;
      return true;
    },
    deleteProperty(target, prop) {
      if (typeof prop === 'symbol') return true;
      if (WINDOW_RESERVED_WRITE.has(prop) || prop in WINDOW_BLOCKED) {
        throw new Error(tr('window.{{prop}} 是受保护属性，模组不能删除', 'window.{{prop}} is protected and cannot be deleted by mods').replace('{{prop}}', prop));
      }
      delete target[prop];
      return true;
    },
  });

  const exportsObj: Record<string, any> = {};
  const moduleObj = { exports: exportsObj };

  const safeUrlFacade = (() => {
    if (typeof URL === 'undefined') return undefined;
    const SafeURL = function (this: any, input: string | URL, base?: string | URL) {
      return new URL(String(input), base);
    } as unknown as typeof URL;
    Object.defineProperties(SafeURL, {
      canParse: { value: typeof (URL as any).canParse === 'function' ? (URL as any).canParse.bind(URL) : undefined },
      createObjectURL: { value: blockedCall('URL.createObjectURL', tr('模组沙箱禁止创建 Blob URL', 'Mod sandbox blocks creating Blob URLs')) },
      revokeObjectURL: { value: blockedCall('URL.revokeObjectURL', tr('模组沙箱禁止操作 Blob URL', 'Mod sandbox blocks manipulating Blob URLs')) },
    });
    return Object.freeze(SafeURL);
  })();

  const args: unknown[] = [
    moduleObj, exportsObj,
    windowFacade, windowFacade, windowFacade, windowFacade, windowFacade, windowFacade, documentFacade, navigatorFacade, consoleFacade,
    blockedCall('fetch', tr('请使用 api.network（需要 network 权限）', 'Use api.network (requires network permission)')),
    blockedCall('XMLHttpRequest', tr('请使用 api.network（需要 network 权限）', 'Use api.network (requires network permission)')),
    blockedCall('WebSocket', tr('请使用 api.network（需要 network 权限）', 'Use api.network (requires network permission)')),
    blockedCall('EventSource', tr('请使用 api.network（需要 network 权限）', 'Use api.network (requires network permission)')),
    blockedStorage('localStorage'), blockedStorage('sessionStorage'), blockedStorage('indexedDB'),
    blockedCall('Function', tr('模组沙箱禁止动态代码生成（Function / eval）', 'Mod sandbox blocks dynamic code generation (Function / eval)')),
    blockedCall('Worker', tr('模组沙箱禁止创建 Worker', 'Mod sandbox blocks creating Worker')),
    blockedCall('SharedWorker', tr('模组沙箱禁止创建 SharedWorker', 'Mod sandbox blocks creating SharedWorker')),
    blockedCall('importScripts', tr('模组沙箱禁止 importScripts', 'Mod sandbox blocks importScripts')),
    blockedCall('Blob', tr('模组沙箱禁止直接构造 Blob', 'Mod sandbox blocks direct Blob construction')),
    safeUrlFacade,
    blockedCall('require', tr('模组不支持 CommonJS require()，请使用受控 import() 或 api.*', 'Mods do not support CommonJS require(); use controlled import() or api.*')),
    undefined, undefined, undefined,
    blockedAudioContext, blockedAudioContext, blockedAudioContext,
    timers.setTimeout, timers.clearTimeout, timers.setInterval, timers.clearInterval,
    timers.requestAnimationFrame, timers.cancelAnimationFrame,
    reactFacade, toneFacade, modImport,
  ];

  return { args, moduleObj, exportsObj };
}

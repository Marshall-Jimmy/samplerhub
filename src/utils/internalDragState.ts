/**
 * 渲染端内部原生拖拽状态接收器
 *
 * 主进程在调用 `webContents.startDrag` 前后广播 `internal-drag:state`。
 * 由于 startDrag 在 Windows 上会阻塞主进程直到松手，本窗口收到 { active: false } 之前的整个拖拽期间，
 * 所有 dragover / drop 事件都可以安全地识别为“内部拖出”，不再弹出“释放以导入”蓝罩，也不触发自身导入。
 */

export interface InternalDragRendererState {
  active: boolean;
  kind: string | null;
  paths: string[];
  lastUpdateAt: number;
}

const STALE_TIMEOUT_MS = 90_000;

let state: InternalDragRendererState = {
  active: false,
  kind: null,
  paths: [],
  lastUpdateAt: 0,
};

let pathKeySet = new Set<string>();
const listeners = new Set<() => void>();
let bridgeInstalled = false;

function normalizePathKey(p: string): string {
  let s = String(p || '').trim().replace(/\//g, '\\').replace(/\\+/g, '\\');
  if (s.length > 3 && s.endsWith('\\')) s = s.slice(0, -1);
  return s.toLowerCase();
}

function notify(): void {
  for (const cb of Array.from(listeners)) {
    try { cb(); } catch { /* noop */ }
  }
}

export function applyInternalDragPayload(payload: unknown): void {
  const p = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
  const active = p.active === true;
  const paths = Array.isArray(p.paths) ? p.paths.filter((x): x is string => typeof x === 'string') : [];
  state = {
    active,
    kind: active && typeof p.kind === 'string' ? p.kind : null,
    paths: active ? paths : [],
    lastUpdateAt: Date.now(),
  };
  pathKeySet = new Set(state.paths.map(normalizePathKey));
  notify();
}

function ensureBridge(): void {
  if (bridgeInstalled || typeof window === 'undefined') return;
  bridgeInstalled = true;
  try {
    const api = (window as unknown as { electronAPI?: { on?: (ch: string, cb: (...a: unknown[]) => void) => unknown } }).electronAPI;
    if (api && typeof api.on === 'function') {
      api.on('internal-drag:state', (payload: unknown) => applyInternalDragPayload(payload));
    }
  } catch { /* noop */ }
}

export function isInternalDragActive(): boolean {
  ensureBridge();
  if (!state.active) return false;
  // 兜底过期：若超过 90 秒未收到主进程结束事件（例如应用刚挂载错过结束消息），不永久误锁外部导入
  if (Date.now() - state.lastUpdateAt > STALE_TIMEOUT_MS) return false;
  return true;
}

export function isInternalDragFilePath(filePath?: string | null): boolean {
  if (!filePath || !isInternalDragActive()) return false;
  return pathKeySet.has(normalizePathKey(filePath));
}

export function subscribeInternalDrag(cb: () => void): () => void {
  ensureBridge();
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}

export function resetInternalDragStateForTests(): void {
  state = { active: false, kind: null, paths: [], lastUpdateAt: 0 };
  pathKeySet = new Set();
  listeners.clear();
}

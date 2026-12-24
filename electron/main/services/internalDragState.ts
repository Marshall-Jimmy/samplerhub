/**
 * 主进程内部原生拖拽会话追踪
 *
 * 背景：Electron 的 `webContents.startDrag` 启动的是操作系统级 OLE 拖拽（Windows CF_HDROP），
 * 它绕过网页 HTML5 拖拽状态机。一旦鼠标回到本应用窗口，系统会派发带 `dataTransfer.files` 的
 * dragover/drop 事件，看起来和“从资源管理器拖外部文件进来”完全一样。
 *
 * 本模块在调用 startDrag 前后记录会话边界，并向所有渲染窗口广播 `internal-drag:state`：
 * - 拖拽进行中：渲染端据此屏蔽“释放以导入”蓝色蒙层，且不拦截正常内部投放目标；
 * - 松手后的短暂宽限期（DROP_GRACE_MS）：startDrag 在 Windows 上会同步阻塞到 OLE 循环结束，
 *   而渲染端 drop 里发出的 `samples:importFiles` IPC 会在主进程退出 startDrag 后才被处理。
 *   宽限期保证这些紧跟着 drop 到达的导入请求仍能被识别为内部拖拽并被主进程拒绝。
 */

import { libraryPathKey } from './scanFileSystem';

export type InternalDragKind = 'library' | 'prepared';

export interface InternalDragStatePayload {
  active: boolean;
  kind: InternalDragKind | null;
  paths: string[];
}

interface InternalDragSession {
  id: number;
  kind: InternalDragKind;
  originalPaths: string[];
  keySet: Set<string>;
  startedAt: number;
  endedAt: number | null;
}

export const INTERNAL_DRAG_MAX_ACTIVE_MS = 60_000;
export const INTERNAL_DRAG_DROP_GRACE_MS = 1_500;

let current: InternalDragSession | null = null;
let nextSessionId = 1;
let broadcaster: ((payload: InternalDragStatePayload) => void) | null = null;
let safetyTimer: ReturnType<typeof setTimeout> | null = null;
let graceTimer: ReturnType<typeof setTimeout> | null = null;

function emit(payload: InternalDragStatePayload): void {
  if (!broadcaster) return;
  try { broadcaster(payload); } catch { /* noop */ }
}

function clearTimers(): void {
  if (safetyTimer) { clearTimeout(safetyTimer); safetyTimer = null; }
  if (graceTimer) { clearTimeout(graceTimer); graceTimer = null; }
}

export function setInternalDragBroadcaster(fn: ((payload: InternalDragStatePayload) => void) | null): void {
  broadcaster = fn;
}

export function beginInternalDrag(
  filePaths: string[],
  kind: InternalDragKind,
  platform: NodeJS.Platform = process.platform,
): void {
  clearTimers();
  const keys = new Set<string>();
  for (const p of filePaths) {
    if (typeof p === 'string' && p.trim()) keys.add(libraryPathKey(p, platform));
  }
  current = {
    id: nextSessionId++,
    kind,
    originalPaths: filePaths.slice(),
    keySet: keys,
    startedAt: Date.now(),
    endedAt: null,
  };

  emit({ active: true, kind, paths: filePaths.slice() });

  // 安全兜底：极端情况下 startDrag 未正常返回时，最长 60 秒后自动复位，避免界面永久禁用导入蒙层
  safetyTimer = setTimeout(() => {
    safetyTimer = null;
    endInternalDrag();
  }, INTERNAL_DRAG_MAX_ACTIVE_MS);
}

export function endInternalDrag(): void {
  if (!current || current.endedAt !== null) return;
  current.endedAt = Date.now();
  if (safetyTimer) { clearTimeout(safetyTimer); safetyTimer = null; }

  emit({ active: false, kind: null, paths: [] });

  graceTimer = setTimeout(() => {
    graceTimer = null;
    if (current && current.endedAt !== null) current = null;
  }, INTERNAL_DRAG_DROP_GRACE_MS);
}

/** 包裹一次原生 startDrag：同步标记开始，无论成功/异常/阻塞返回都在 finally 结束会话 */
export function runTrackedNativeDrag<T>(
  filePaths: string[],
  kind: InternalDragKind,
  startFn: () => T,
  platform: NodeJS.Platform = process.platform,
): T {
  beginInternalDrag(filePaths, kind, platform);
  try {
    return startFn();
  } finally {
    endInternalDrag();
  }
}

export function isInternalDragActiveNow(): boolean {
  return !!current && current.endedAt === null && Date.now() - current.startedAt < INTERNAL_DRAG_MAX_ACTIVE_MS;
}

/**
 * 判断一批传入 importFiles 的路径是否属于正在拖拽（或刚刚松手、仍在宽限期内）的内部拖拽文件。
 * 只要其中任意一个文件匹配当前内部拖拽会话，就视为内部拖拽（Windows 同时只能有一个 OLE 拖拽）。
 */
export function isInternalDragImportPaths(
  filePaths: string[],
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (!current || !Array.isArray(filePaths) || filePaths.length === 0) return false;
  if (current.endedAt !== null && Date.now() - current.endedAt > INTERNAL_DRAG_DROP_GRACE_MS) return false;
  if (current.endedAt === null && Date.now() - current.startedAt > INTERNAL_DRAG_MAX_ACTIVE_MS) return false;

  for (const p of filePaths) {
    if (typeof p === 'string' && p.trim() && current.keySet.has(libraryPathKey(p, platform))) return true;
  }
  return false;
}

/** 测试辅助：清理定时器与模块状态 */
export function resetInternalDragForTests(): void {
  clearTimers();
  current = null;
  broadcaster = null;
}

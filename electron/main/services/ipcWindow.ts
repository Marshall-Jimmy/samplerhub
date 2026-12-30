import { ipcMain, BrowserWindow, webContents } from 'electron';
import crypto from 'node:crypto';

// 工具窗口管理（模块级变量，由 index.ts 注入）
var toolWindowsMap: Map<string, BrowserWindow> | null = null;
var createPadWindowFn: (() => BrowserWindow) | null = null;
var createSequencerWindowFn: (() => BrowserWindow) | null = null;
var mainWindowRef: BrowserWindow | null = null;

export function setToolWindowsMap(map: Map<string, BrowserWindow>) {
  toolWindowsMap = map;
}

export function setWindowCreators(padFn: () => BrowserWindow, seqFn: () => BrowserWindow) {
  createPadWindowFn = padFn;
  createSequencerWindowFn = seqFn;
}

// ── 音乐创作联动跨窗口中继（Pad / Sequencer 工具窗口 ↔ 主窗口 Stacks/在线采样） ──────────────
type MusicBridgeTarget = 'main' | 'pad' | 'sequencer';
interface MusicBridgeEnvelope {
  id: string;
  target: MusicBridgeTarget;
  action: string;
  payload: unknown;
  createdAt: number;
}

const BRIDGE_TARGETS: MusicBridgeTarget[] = ['main', 'pad', 'sequencer'];
const MAX_PENDING_PER_TARGET = 32;
const MAX_BRIDGE_MESSAGE_BYTES = 1024 * 1024;
const pendingBridge: Record<MusicBridgeTarget, MusicBridgeEnvelope[]> = {
  main: [],
  pad: [],
  sequencer: [],
};
const readySenderIds = new Map<MusicBridgeTarget, number>();
const hookedSenderIds = new Set<number>();

function isValidTarget(v: unknown): v is MusicBridgeTarget {
  return v === 'main' || v === 'pad' || v === 'sequencer';
}

function getTargetWindow(target: MusicBridgeTarget): BrowserWindow | null {
  if (target === 'main') {
    return mainWindowRef && !mainWindowRef.isDestroyed() ? mainWindowRef : null;
  }
  const win = toolWindowsMap?.get(target);
  return win && !win.isDestroyed() ? win : null;
}

function flushBridgeTarget(target: MusicBridgeTarget): void {
  const readyId = readySenderIds.get(target);
  if (!readyId) return;
  const queue = pendingBridge[target];
  if (queue.length === 0) return;
  const wc = webContents.fromId(readyId);
  const win = wc ? BrowserWindow.fromWebContents(wc) : null;
  if (!wc || wc.isDestroyed() || (target !== 'main' && (!win || win.isDestroyed())) || (target === 'main' && mainWindowRef && wc.id !== mainWindowRef.webContents.id)) {
    readySenderIds.delete(target);
    return;
  }
  const batch = queue.splice(0, queue.length);
  for (const msg of batch) {
    try {
      wc.send('music-bridge:event', msg);
    } catch {
      // 若窗口正在销毁，剩余未投递消息塞回队列头部等待 drain
      queue.unshift(msg);
      readySenderIds.delete(target);
      return;
    }
  }
}

function hookBridgeSenderLifecycle(target: MusicBridgeTarget, sender: Electron.WebContents): void {
  if (hookedSenderIds.has(sender.id)) return;
  hookedSenderIds.add(sender.id);
  sender.once('destroyed', () => {
    hookedSenderIds.delete(sender.id);
    for (const t of BRIDGE_TARGETS) {
      if (readySenderIds.get(t) === sender.id) readySenderIds.delete(t);
    }
  });
  sender.on('did-start-loading', () => {
    // 页面刷新期间暂停直接推送，新页面挂载后重新 drain
    if (readySenderIds.get(target) === sender.id) {
      readySenderIds.delete(target);
    }
  });
}

export function registerWindowHandlers(mainWindow: BrowserWindow): void {
  mainWindowRef = mainWindow;
  // 主窗口销毁时若它持有 ready 标记则清理
  mainWindow.webContents.once('destroyed', () => {
    for (const t of BRIDGE_TARGETS) {
      if (readySenderIds.get(t) === mainWindow.webContents.id) readySenderIds.delete(t);
    }
  });

  // 窗口控制
  ipcMain.handle('window:minimize', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    win?.minimize();
  });

  ipcMain.handle('window:maximize', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win?.isMaximized()) {
      win.unmaximize();
    } else {
      win?.maximize();
    }
  });

  ipcMain.handle('window:close', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    win?.close();
  });

  // 原生页面缩放（UI Scale）
  ipcMain.handle('window:setZoomFactor', (event, factor: unknown) => {
    const n = Number(factor);
    const f = Number.isFinite(n) ? Math.min(1.25, Math.max(0.8, n)) : 1;
    try { event.sender.setZoomFactor(f); } catch { /* window closing */ }
    return f;
  });

  // 工具窗口
  ipcMain.handle('window:createPad', async () => {
    if (!toolWindowsMap) return { success: false, error: 'Not initialized' };
    const existing = toolWindowsMap.get('pad');
    if (existing && !existing.isDestroyed()) {
      existing.focus();
      return { success: true, data: true };
    }
    if (createPadWindowFn) {
      createPadWindowFn();
      return { success: true, data: true };
    }
    return { success: false, error: 'Window creator not set' };
  });

  ipcMain.handle('window:createSequencer', async () => {
    if (!toolWindowsMap) return { success: false, error: 'Not initialized' };
    const existing = toolWindowsMap.get('sequencer');
    if (existing && !existing.isDestroyed()) {
      existing.focus();
      return { success: true, data: true };
    }
    if (createSequencerWindowFn) {
      createSequencerWindowFn();
      return { success: true, data: true };
    }
    return { success: false, error: 'Window creator not set' };
  });

  ipcMain.handle('window:setAlwaysOnTop', async (_event, { flag }: { flag: boolean }) => {
    const sender = BrowserWindow.fromWebContents(_event.sender);
    if (sender && !sender.isDestroyed()) {
      sender.setAlwaysOnTop(flag, 'floating');
      return { success: true, data: flag };
    }
    return { success: false, error: 'Window not found' };
  });

  // 联动消息投递：目标窗口未打开时自动唤起，渲染端就绪前先排队
  ipcMain.handle('music-bridge:send', (_event, raw: unknown) => {
    try {
      if (!raw || typeof raw !== 'object') return { success: false, error: 'Invalid bridge payload' };
      const r = raw as Record<string, unknown>;
      const target = r.target;
      const action = typeof r.action === 'string' ? r.action.trim() : '';
      if (!isValidTarget(target) || !action || action.length > 64) {
        return { success: false, error: 'Invalid bridge target or action' };
      }
      const serialized = JSON.stringify(r.payload ?? null);
      if (serialized.length > MAX_BRIDGE_MESSAGE_BYTES) {
        return { success: false, error: 'Bridge message too large' };
      }
      const msg: MusicBridgeEnvelope = {
        id: typeof r.id === 'string' && r.id ? r.id.slice(0, 64) : crypto.randomUUID(),
        target,
        action,
        payload: JSON.parse(serialized),
        createdAt: Date.now(),
      };
      const queue = pendingBridge[target];
      queue.push(msg);
      if (queue.length > MAX_PENDING_PER_TARGET) queue.splice(0, queue.length - MAX_PENDING_PER_TARGET);

      // 工具窗口若未打开则自动唤起，接收方挂载 bridge 后 drain 取走
      if (target === 'pad' || target === 'sequencer') {
        if (!getTargetWindow(target)) {
          const creator = target === 'pad' ? createPadWindowFn : createSequencerWindowFn;
          try { creator?.(); } catch { /* creator failure handled below */ }
        }
      }
      // 当工具窗口请求在主窗口落地 Stacks 节奏或打开设置时，把主窗口带到前台
      if (target === 'main' && (action === 'importPatternToStacks' || action === 'openSettings')) {
        const mainWin = getTargetWindow('main');
        if (mainWin) {
          if (mainWin.isMinimized()) mainWin.restore();
          try { mainWin.show(); mainWin.focus(); } catch { /* window busy */ }
        }
      }

      flushBridgeTarget(target);
      return { success: true, data: { delivered: queue.length === 0 } };
    } catch (error) {
      return { success: false, error: (error as Error).message || 'Bridge send failed' };
    }
  });

  // 原子 drain：渲染端先挂事件监听再调用此方法，保证积压消息与后续实时消息不丢不重
  ipcMain.handle('music-bridge:drain', (event, rawTarget: unknown) => {
    if (!isValidTarget(rawTarget)) return { success: false, error: 'Invalid bridge target' };
    const sender = event.sender;
    readySenderIds.set(rawTarget, sender.id);
    hookBridgeSenderLifecycle(rawTarget, sender);
    const items = pendingBridge[rawTarget].splice(0, pendingBridge[rawTarget].length);
    return { success: true, data: items };
  });
}

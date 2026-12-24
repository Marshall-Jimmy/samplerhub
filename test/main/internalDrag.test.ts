import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  beginInternalDrag,
  endInternalDrag,
  runTrackedNativeDrag,
  isInternalDragActiveNow,
  isInternalDragImportPaths,
  resetInternalDragForTests,
  setInternalDragBroadcaster,
  INTERNAL_DRAG_DROP_GRACE_MS,
  INTERNAL_DRAG_MAX_ACTIVE_MS,
} from '../../electron/main/services/internalDragState';
import {
  applyInternalDragPayload,
  isInternalDragActive,
  isInternalDragFilePath,
  subscribeInternalDrag,
  resetInternalDragStateForTests,
} from '../../src/utils/internalDragState';

describe('内部原生拖拽会话追踪（主进程权威状态机）', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetInternalDragForTests();
  });
  afterEach(() => {
    resetInternalDragForTests();
    vi.useRealTimers();
  });

  it('startDrag 阻塞期间处于 active，松手后宽限期内仍能识别紧随 drop 到达的 importFiles，宽限期后恢复外部导入', () => {
    const broadcast = vi.fn();
    setInternalDragBroadcaster(broadcast);
    const files = ['D:\\Samples\\Pack\\Kick 01.wav'];

    runTrackedNativeDrag(files, 'library', () => {
      // 模拟 Windows OLE 拖拽循环：doDragDrop 阻塞期间用户松手回库窗口
      expect(isInternalDragActiveNow()).toBe(true);
      expect(isInternalDragImportPaths(['D:\\Samples\\Pack\\Kick 01.wav'], 'win32')).toBe(true);
      expect(isInternalDragImportPaths(['D:\\Samples\\Pack\\Kick 01.wav'], 'win32')).toBe(true);
      // 非本次拖拽路径的外部文件路径不误伤
      expect(isInternalDragImportPaths(['E:\\Other\\External.wav'], 'win32')).toBe(false);
    }, 'win32');

    // startFn 已返回（startDrag 结束）-> active 立即变 false，广播了结束事件
    expect(isInternalDragActiveNow()).toBe(false);
    expect(broadcast).toHaveBeenLastCalledWith({ active: false, kind: null, paths: [] });

    // 但紧随 drop 异步派发的 IPC 仍在宽限期内 -> 主进程依旧拦截
    expect(isInternalDragImportPaths(['D:\\Samples\\Pack\\Kick 01.wav'], 'win32')).toBe(true);
    // Windows 盘符/目录大小写不敏感匹配
    expect(isInternalDragImportPaths(['d:\\samples\\pack\\KICK 01.WAV'], 'win32')).toBe(true);

    // 宽限期过后 -> 不再拦截（用户之后真的从外部拖同一个文件仍允许导入流程）
    vi.advanceTimersByTime(INTERNAL_DRAG_DROP_GRACE_MS + 50);
    expect(isInternalDragImportPaths(['D:\\Samples\\Pack\\Kick 01.wav'], 'win32')).toBe(false);
  });

  it('拖拽起点路径匹配使用规范化斜杠（/ 与 \\ 等价）', () => {
    beginInternalDrag(['D:\\Samples\\Sub\\Clap.wav'], 'library', 'win32');
    expect(isInternalDragImportPaths(['D:/Samples/Sub/Clap.wav'], 'win32')).toBe(true);
    endInternalDrag();
  });

  it('startDrag 抛异常时 finally 依然正确结束会话，不留卡死状态', () => {
    expect(() => runTrackedNativeDrag(['D:\\a.wav'], 'library', () => {
      throw new Error('OLE cancelled');
    }, 'win32')).toThrow('OLE cancelled');
    expect(isInternalDragActiveNow()).toBe(false);
  });

  it('极端未返回场景下安全兜底超时自动复位 active 广播', () => {
    const broadcast = vi.fn();
    setInternalDragBroadcaster(broadcast);
    beginInternalDrag(['D:\\a.wav'], 'library', 'win32');
    expect(isInternalDragActiveNow()).toBe(true);
    vi.advanceTimersByTime(INTERNAL_DRAG_MAX_ACTIVE_MS + 10);
    expect(isInternalDragActiveNow()).toBe(false);
    expect(broadcast).toHaveBeenLastCalledWith({ active: false, kind: null, paths: [] });
  });
});

describe('渲染端内部拖拽状态接收器', () => {
  beforeEach(() => resetInternalDragStateForTests());

  it('同步主进程 active 状态，支持大小写/斜杠不敏感路径判断，结束后立即复位并通知订阅者', () => {
    const listener = vi.fn();
    const unsub = subscribeInternalDrag(listener);

    applyInternalDragPayload({ active: true, kind: 'library', paths: ['D:\\Samples\\Kick 01.wav'] });
    expect(isInternalDragActive()).toBe(true);
    expect(isInternalDragFilePath('d:/samples/kick 01.wav')).toBe(true);
    expect(isInternalDragFilePath('D:\\Other\\External.wav')).toBe(false);
    expect(listener).toHaveBeenCalledTimes(1);

    applyInternalDragPayload({ active: false, kind: null, paths: [] });
    expect(isInternalDragActive()).toBe(false);
    expect(isInternalDragFilePath('D:\\Samples\\Kick 01.wav')).toBe(false);
    expect(listener).toHaveBeenCalledTimes(2);

    unsub();
  });
});

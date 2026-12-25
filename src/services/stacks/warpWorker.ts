/**
 * Web Worker：在后台线程执行 WSOLA 变速/变调，避免叠 8 层时卡主线程 UI 与鼠标滑块。
 */
import { computeWarpedLoopChannels, type WarpLoopOptions } from './warpDsp';

interface WarpRequest {
  id: number;
  channels: Float32Array[];
  sampleRate: number;
  opts: WarpLoopOptions;
}

self.onmessage = (event: MessageEvent<WarpRequest>) => {
  const { id, channels, sampleRate, opts } = event.data;
  try {
    const out = computeWarpedLoopChannels(channels, sampleRate, opts);
    const transfer = out.map(c => c.buffer);
    (self as unknown as Worker).postMessage({ id, ok: true, channels: out, sampleRate }, transfer);
  } catch (err) {
    self.postMessage({ id, ok: false, error: (err as Error)?.message || 'Loop warp failed' });
  }
};

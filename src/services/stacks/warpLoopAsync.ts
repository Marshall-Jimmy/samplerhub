/**
 * Warp 调度封装：优先用 Web Worker 后台计算并做 LRU 缓存；Worker 不可用时回退主线程。
 */
import { logger } from '../../utils/logger';
import { tr } from '../../i18n/uiLang';
import WarpWorkerInline from './warpWorker?worker&inline';
import { computeWarpedLoopChannels, type WarpLoopOptions } from './warpDsp';
import { audioBufferToChannels, channelsToAudioBuffer } from './onlineStacksSource';
import { getSharedAudioContext } from '../audio/masterRack';

const MAX_WARPED_CACHE = 64;
const warpedBufferCache = new Map<string, AudioBuffer>();

function touchCache(key: string, buf: AudioBuffer): void {
  if (warpedBufferCache.has(key)) warpedBufferCache.delete(key);
  warpedBufferCache.set(key, buf);
  while (warpedBufferCache.size > MAX_WARPED_CACHE) {
    const oldest = warpedBufferCache.keys().next().value;
    if (oldest === undefined) break;
    warpedBufferCache.delete(oldest);
  }
}

export function clearWarpedBufferCache(): void {
  warpedBufferCache.clear();
}

let worker: Worker | null = null;
let workerFailed = false;
let seq = 1;
const pending = new Map<number, {
  resolve: (channels: Float32Array[]) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}>();

function getWorker(): Worker | null {
  if (workerFailed) return null;
  if (worker) return worker;
  try {
    if (typeof Worker === 'undefined') {
      return null;
    }
    const w = new WarpWorkerInline();
    w.onmessage = (ev: MessageEvent<{ id: number; ok: boolean; channels?: Float32Array[]; error?: string }>) => {
      const msg = ev.data;
      const p = pending.get(msg.id);
      if (!p) return;
      clearTimeout(p.timer);
      pending.delete(msg.id);
      if (msg.ok && msg.channels) p.resolve(msg.channels);
      else p.reject(new Error(msg.error || 'warp failed'));
    };
    w.onerror = () => {
      // 单次 Worker 异常：重建实例（不永久禁用 Worker 回退主线程）
      workerFailed = false;
      try { w.terminate(); } catch { /* noop */ }
      worker = null;
      for (const [id, p] of pending.entries()) {
        clearTimeout(p.timer);
        pending.delete(id);
        p.reject(new Error('worker crashed'));
      }
    };
    worker = w;
    return w;
  } catch {
    workerFailed = true;
    return null;
  }
}

const WARP_JOB_TIMEOUT_MS = 25000;

export function warpChannelsAsync(
  channels: Float32Array[],
  sampleRate: number,
  opts: WarpLoopOptions,
): Promise<Float32Array[]> {
  const w = getWorker();
  if (!w) {
    // 仅在无 Worker 环境（如测试/SSR）回退，且 computeWarpedLoopChannels 内部有 32s 裁剪上限
    return new Promise((resolve, reject) => {
      setTimeout(() => {
        try { resolve(computeWarpedLoopChannels(channels, sampleRate, opts)); } catch (e) { reject(e); }
      }, 0);
    });
  }
  const id = seq++;
  return new Promise<Float32Array[]>((resolve, reject) => {
    const timer = setTimeout(() => {
      // Worker 超时说明有异常重任务卡死在 Worker 线程：直接 terminate 强杀，绝不在主线程重算（会卡死主线程/OOM）
      const stuckWorker = worker;
      worker = null;
      try { stuckWorker?.terminate(); } catch { /* noop */ }
      for (const [pid, job] of pending.entries()) {
        clearTimeout(job.timer);
        pending.delete(pid);
        job.reject(new Error(tr('音频变速超时，已终止后台任务（可点击「换同类型」换一条 Loop）', 'Audio time-stretch timed out and the background job was stopped (use “Swap same type” to pick another loop)')));
      }
    }, WARP_JOB_TIMEOUT_MS);
    pending.set(id, { resolve, reject, timer });
    const sendChannels = channels.map(c => new Float32Array(c.length > sampleRate * 32 ? c.subarray(0, Math.round(sampleRate * 32)) : c));
    try {
      w.postMessage({ id, channels: sendChannels, sampleRate, opts }, sendChannels.map(c => c.buffer));
    } catch (err) {
      clearTimeout(timer);
      pending.delete(id);
      reject(err instanceof Error ? err : new Error('warp postMessage failed'));
    }
  });
}

export function warpCacheKey(sourceKey: string, sampleRate: number, opts: WarpLoopOptions): string {
  return `${sourceKey}|sr=${sampleRate}|bpm=${opts.targetBpm.toFixed(2)}|semis=${opts.semitones.toFixed(2)}|beats=${opts.targetBeats}|srcBpm=${opts.sourceBpm || 0}`;
}

/** 把原始 AudioBuffer warp 到目标 BPM/半音/拍数并输出同 sampleRate 的 AudioBuffer（带缓存） */
export async function getWarpedAudioBuffer(
  sourceKey: string,
  original: AudioBuffer,
  opts: WarpLoopOptions,
): Promise<AudioBuffer> {
  const key = warpCacheKey(sourceKey, original.sampleRate, opts);
  const hit = warpedBufferCache.get(key);
  if (hit) {
    touchCache(key, hit);
    return hit;
  }
  const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
  const channels = audioBufferToChannels(original);
  const out = await warpChannelsAsync(channels, original.sampleRate, opts);
  if (t0 && typeof performance !== 'undefined' && performance.now() - t0 > 3500) {
    logger.warn(`[Stacks] slow warp ${(performance.now() - t0).toFixed(0)}ms (input ${original.duration.toFixed(2)}s -> ${opts.targetBeats} beats @${opts.targetBpm} BPM)`);
  }
  const ctx = getSharedAudioContext();
  const buf = ctx.createBuffer(Math.max(1, out.length), out[0]?.length || 64, original.sampleRate);
  for (let c = 0; c < buf.numberOfChannels; c++) {
    buf.getChannelData(c).set(out[Math.min(c, out.length - 1)].subarray(0, buf.length));
  }
  touchCache(key, buf);
  return buf;
}

/** 纯音频导出用（无需主线程 AudioContext）：把 warped 通道循环铺满指定拍数 */
export function tileChannelsToLength(channels: Float32Array[], targetLength: number): Float32Array[] {
  return channels.map((src) => {
    const out = new Float32Array(targetLength);
    const n = src.length;
    if (n === 0) return out;
    for (let i = 0; i < targetLength; i++) out[i] = src[i % n];
    // 末尾 5ms 微淡化避免截断爆音
    const fade = Math.min(out.length, Math.round(0.005 * 48000));
    for (let i = 0; i < fade; i++) out[targetLength - 1 - i] *= i / fade;
    return out;
  });
}

export { channelsToAudioBuffer };

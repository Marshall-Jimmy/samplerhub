/**
 * sampleAudioCache — 跨页面 / 跨弹窗共享的 AudioBuffer 解码缓存。
 *
 * 解决的问题：
 *  - SamplePickerModal 试听过的采样，点“选用”后轨道引擎又重新读盘 + decodeAudioData 一遍；
 *  - SequencerPage / PadPage 切换工具窗口再回来，重新串行下载解码全部轨道采样；
 *  - 连续点击或按住方向键扫过列表时，同一文件并发触发多个 IPC + decodeAudioData 任务造成主线程雪崩。
 *
 * 策略：同一 filePath 并发请求共享同一个 Promise（in-flight 去重），解码结果按总字节数做 LRU 淘汰。
 */
import { ipcClient } from '../ipcClient';
import { tr } from '../../i18n/uiLang';
import { getSharedAudioContext, resumeSharedAudio } from '../audio/masterRack';

const MAX_CACHE_BYTES = 160 * 1024 * 1024; // 160 MB 上限，避免长 Loop 吃爆内存
const MAX_CACHE_ITEMS = 80;

interface CacheEntry {
  buffer: AudioBuffer;
  bytes: number;
}

const cache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<AudioBuffer>>();
let totalBytes = 0;

function estimateBufferBytes(buf: AudioBuffer): number {
  return Math.max(1, buf.length) * Math.max(1, buf.numberOfChannels) * 4;
}

function touchEntry(key: string, entry: CacheEntry): void {
  cache.delete(key);
  cache.set(key, entry);
}

function evictIfNeeded(): void {
  while ((totalBytes > MAX_CACHE_BYTES || cache.size > MAX_CACHE_ITEMS) && cache.size > 0) {
    const oldestKey = cache.keys().next().value;
    if (!oldestKey) break;
    const entry = cache.get(oldestKey);
    cache.delete(oldestKey);
    if (entry) totalBytes = Math.max(0, totalBytes - entry.bytes);
  }
}

function decodeBytes(raw: ArrayBuffer): Promise<AudioBuffer> {
  const ctx = getSharedAudioContext();
  resumeSharedAudio();
  const copy = raw.slice(0);
  return new Promise<AudioBuffer>((resolve, reject) => {
    try {
      ctx.decodeAudioData(
        copy,
        (decoded) => resolve(decoded),
        (err) => reject(err || new Error(tr('音频解码失败', 'Audio decoding failed'))),
      );
    } catch (err) {
      reject(err instanceof Error ? err : new Error(tr('音频解码异常', 'Audio decoding error')));
    }
  });
}

/** 从本地路径（或 online-preview:// 协议路径）读取并解码音频，带 LRU 与并发去重。 */
export function loadSampleAudioBuffer(filePath: string): Promise<AudioBuffer> {
  const key = filePath;
  const hit = cache.get(key);
  if (hit) {
    touchEntry(key, hit);
    return Promise.resolve(hit.buffer);
  }
  const running = inflight.get(key);
  if (running) return running;

  const task = (async () => {
    const raw = await ipcClient.getAudioBuffer(filePath);
    return decodeBytes(raw);
  })()
    .then((buf) => {
      const entry: CacheEntry = { buffer: buf, bytes: estimateBufferBytes(buf) };
      cache.set(key, entry);
      totalBytes += entry.bytes;
      touchEntry(key, entry);
      evictIfNeeded();
      return buf;
    })
    .finally(() => {
      inflight.delete(key);
    });

  inflight.set(key, task);
  return task;
}

/** 把已解码的 AudioBuffer 放入共享缓存（例如引擎已解码后直接复用）。 */
export function cacheAudioBuffer(key: string, buffer: AudioBuffer): void {
  const bytes = estimateBufferBytes(buffer);
  const prev = cache.get(key);
  if (prev) totalBytes = Math.max(0, totalBytes - prev.bytes);
  cache.set(key, { buffer, bytes });
  totalBytes += bytes;
  touchEntry(key, cache.get(key)!);
  evictIfNeeded();
}

export function getCachedSampleAudioBuffer(filePath: string): AudioBuffer | undefined {
  const hit = cache.get(filePath);
  if (!hit) return undefined;
  touchEntry(filePath, hit);
  return hit.buffer;
}

export function invalidateSampleAudioCache(filePath?: string): void {
  if (filePath === undefined) {
    cache.clear();
    inflight.clear();
    totalBytes = 0;
    return;
  }
  const entry = cache.get(filePath);
  if (entry) {
    cache.delete(filePath);
    totalBytes = Math.max(0, totalBytes - entry.bytes);
  }
}

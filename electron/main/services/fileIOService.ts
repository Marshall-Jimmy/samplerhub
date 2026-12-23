import { readFile } from 'fs/promises';
import os from 'os';
import type { AudioFileHelper } from './audioFileHelper';

export interface FileIOOptions {
  /** 最大缓存条目数，默认 100 */
  maxCacheSize?: number;
  /** 最大缓存字节数，默认 500MB */
  maxCacheBytes?: number;
  /** 预读文件数，默认 5 */
  preloadAhead?: number;
}

export interface CachedFile {
  path: string;
  buffer: Buffer;
  size: number;
  lastAccessed: number;
}

class FileIOService {
  /** Map insertion order is used as the LRU order (oldest first). */
  private readonly cache = new Map<string, Buffer>();
  private readonly maxCacheSize: number;
  private readonly maxCacheBytes: number;
  private currentBytes = 0;
  private readonly inFlightReads = new Map<string, Promise<Buffer>>();

  constructor(options: FileIOOptions = {}) {
    const {
      maxCacheSize = 100,
      maxCacheBytes = 500 * 1024 * 1024,
    } = options;

    this.maxCacheSize = maxCacheSize;
    this.maxCacheBytes = maxCacheBytes;
  }

  /**
   * 读取文件，优先从缓存返回
   */
  async readFile(filePath: string): Promise<Buffer> {
    const cached = this.cache.get(filePath);
    if (cached) {
      // Refresh insertion order so the first key always remains the LRU entry.
      this.cache.delete(filePath);
      this.cache.set(filePath, cached);
      return cached;
    }

    const existingRead = this.inFlightReads.get(filePath);
    if (existingRead) {
      return existingRead;
    }

    const pendingRead = readFile(filePath).then((buffer) => {
      this.cacheBuffer(filePath, buffer);
      return buffer;
    }).finally(() => {
      this.inFlightReads.delete(filePath);
    });

    this.inFlightReads.set(filePath, pendingRead);
    return pendingRead;
  }

  private cacheBuffer(filePath: string, buffer: Buffer): void {
    if (buffer.byteLength > this.maxCacheBytes || this.maxCacheSize <= 0) return;

    const previous = this.cache.get(filePath);
    if (previous) {
      this.currentBytes -= previous.byteLength;
      this.cache.delete(filePath);
    }

    while (
      this.cache.size > 0 &&
      (this.cache.size >= this.maxCacheSize || this.currentBytes + buffer.byteLength > this.maxCacheBytes)
    ) {
      const oldestKey = this.cache.keys().next().value as string | undefined;
      if (oldestKey === undefined) break;
      const oldest = this.cache.get(oldestKey);
      this.cache.delete(oldestKey);
      if (oldest) this.currentBytes -= oldest.byteLength;
    }

    this.cache.set(filePath, buffer);
    this.currentBytes += buffer.byteLength;
  }

  /**
   * 批量预读文件到缓存
   */
  async preloadFiles(filePaths: string[]): Promise<void> {
    const uncached = filePaths.filter((p) => !this.cache.has(p));
    if (uncached.length === 0) return;

    // 限制并发数
    const concurrency = 8;
    for (let i = 0; i < uncached.length; i += concurrency) {
      const batch = uncached.slice(i, i + concurrency);
      await Promise.all(
        batch.map(async (filePath) => {
          try {
            await this.readFile(filePath);
          } catch (err) {
            console.warn(`[FileIO] Preload failed for ${filePath}:`, err);
          }
        })
      );
    }
  }

  /**
   * 清除缓存
   */
  clearCache(): void {
    this.cache.clear();
    this.currentBytes = 0;
    this.inFlightReads.clear();
  }

  /**
   * 获取缓存统计
   */
  getStats(): { size: number; bytes: number; keys: string[] } {
    return {
      size: this.cache.size,
      bytes: this.currentBytes,
      keys: Array.from(this.cache.keys()),
    };
  }
}

// 单例
let instance: FileIOService | null = null;

export function getFileIOService(options?: FileIOOptions): FileIOService {
  if (!instance) {
    instance = new FileIOService(options);
  }
  return instance;
}

export function resetFileIOService(): void {
  instance = null;
}

export { FileIOService };

// ============ AudioFileCache ============

export interface AudioFileCacheOptions {
  /** 最大内存占用（MB），默认 512 */
  maxMemoryMB?: number;
  /** 内存占用阈值（百分比），超过此值触发清理，默认 80 */
  memoryThreshold?: number;
}

class AudioFileCache {
  /** Map insertion order is the LRU order: oldest first, O(1) touch/evict. */
  private helpers = new Map<string, AudioFileHelper>();
  private readonly memoryThresholdHigh: number; // 触发清理的高水位（%）
  private readonly memoryThresholdLow: number;  // 清理后等待回落的低水位（%）
  private readonly maxEntries: number;
  private lastMemoryCheck = 0;
  private pressureCooldownUntil = 0;
  private lastMemoryPercent = 0;

  constructor(options: AudioFileCacheOptions & { maxEntries?: number } = {}) {
    this.memoryThresholdHigh = options.memoryThreshold ?? 85;
    this.memoryThresholdLow = Math.max(50, this.memoryThresholdHigh - 15);
    this.maxEntries = options.maxEntries ?? 24;
  }

  private touch(filePath: string): void {
    const existing = this.helpers.get(filePath);
    if (existing === undefined) return;
    this.helpers.delete(filePath);
    this.helpers.set(filePath, existing);
  }

  private memoryUsedPercent(): number {
    const totalMem = os.totalmem();
    if (totalMem <= 0) return 0;
    const usedPercent = ((totalMem - os.freemem()) / totalMem) * 100;
    this.lastMemoryPercent = usedPercent;
    return usedPercent;
  }

  private evictOldest(count: number): void {
    for (let i = 0; i < count && this.helpers.size > 0; i++) {
      const oldest = this.helpers.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      const helper = this.helpers.get(oldest);
      this.helpers.delete(oldest);
      if (helper) helper.dispose();
    }
  }

  /**
   * 容量 + 内存压力控制。
   * - 每次 get 不再都去调用 os.freemem()（最多 500ms 一次）；
   * - 内存压力采用滞回：超过高水位清掉 30% 最久未用条目，然后冷却 5 秒，
   *   避免旧实现“>80% 时每次 get 都清 30%”导致的缓存抖动。
   */
  private enforceLimits(forceMemoryCheck = false): void {
    const now = Date.now();
    if (this.helpers.size > this.maxEntries) {
      this.evictOldest(this.helpers.size - this.maxEntries);
    }
    if (forceMemoryCheck || now - this.lastMemoryCheck >= 500) {
      this.lastMemoryCheck = now;
      const used = this.memoryUsedPercent();
      if (used > this.memoryThresholdHigh && now >= this.pressureCooldownUntil) {
        const before = this.helpers.size;
        const target = Math.ceil(before * 0.7);
        this.evictOldest(before - target);
        this.pressureCooldownUntil = now + 5000;
        console.log(`[AudioFileCache] Memory pressure: ${used.toFixed(1)}% (>${this.memoryThresholdHigh}%), evicted ${before - this.helpers.size} entries`);
      } else if (used <= this.memoryThresholdLow) {
        this.pressureCooldownUntil = 0;
      }
    }
  }

  /**
   * 获取 AudioFileHelper（优先从缓存返回）
   * 如果已缓存，直接返回；否则加载文件并缓存
   */
  async get(filePath: string): Promise<AudioFileHelper> {
    const existing = this.helpers.get(filePath);
    if (existing) {
      this.touch(filePath);
      return existing;
    }

    this.enforceLimits();
    const { AudioFileHelper } = await import('./audioFileHelper');
    const helper = await AudioFileHelper.load(filePath);

    // 并发加载同一路径时，保留先插入的实例，避免重复持有内存。
    const raced = this.helpers.get(filePath);
    if (raced) {
      helper.dispose();
      this.touch(filePath);
      return raced;
    }

    this.helpers.set(filePath, helper);
    this.enforceLimits(true);
    return helper;
  }

  /**
   * 从已有 Buffer 创建（不重复读取文件）
   */
  async fromBuffer(filePath: string, buffer: Buffer): Promise<AudioFileHelper> {
    const existing = this.helpers.get(filePath);
    if (existing) {
      this.touch(filePath);
      return existing;
    }

    const { AudioFileHelper } = await import('./audioFileHelper');
    const helper = AudioFileHelper.fromBuffer(filePath, buffer);
    this.helpers.set(filePath, helper);
    this.enforceLimits(true);
    return helper;
  }

  /**
   * 手动清理所有缓存
   */
  clear(): void {
    for (const helper of this.helpers.values()) {
      helper.dispose();
    }
    this.helpers.clear();
  }

  /**
   * 缓存统计
   */
  get stats(): {
    count: number;
    accessOrder: string[];
    memoryThreshold: number;
    currentMemoryPercent: number;
  } {
    return {
      count: this.helpers.size,
      accessOrder: [...this.helpers.keys()],
      memoryThreshold: this.memoryThresholdHigh,
      currentMemoryPercent: this.memoryPercent(),
    };
  }

  private memoryPercent(): number {
    const totalMem = os.totalmem();
    if (totalMem <= 0) return 0;
    this.lastMemoryPercent = ((totalMem - os.freemem()) / totalMem) * 100;
    return this.lastMemoryPercent;
  }
}

// 单例
let cacheInstance: AudioFileCache | null = null;

export function getAudioFileCache(): AudioFileCache {
  if (!cacheInstance) {
    cacheInstance = new AudioFileCache();
  }
  return cacheInstance;
}

export function resetAudioFileCache(): void {
  if (cacheInstance) {
    cacheInstance.clear();
  }
  cacheInstance = null;
}

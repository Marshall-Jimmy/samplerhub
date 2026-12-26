import { logger } from './logger';
import { readFile } from 'fs/promises';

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
            logger.warn(`[FileIO] Preload failed for ${filePath}:`, err);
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

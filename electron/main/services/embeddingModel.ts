import { logger } from './logger';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);

let cachedDir: string | null = null;

/** Directory where the optional Transformers.js embedding model is cached. */
export function getEmbeddingCacheDir(): string {
  if (cachedDir) return cachedDir;
  let base: string | undefined;
  try {
    const electron = require('electron');
    if (typeof electron?.app?.getPath === 'function') {
      base = electron.app.getPath('userData');
    }
  } catch {
    // Outside Electron (unit tests)
  }
  if (!base) base = path.join(process.cwd(), '.cache', 'samplerhub');
  cachedDir = path.join(base, 'models');
  return cachedDir;
}

/** Test seam. */
export function setEmbeddingCacheDirForTests(dir: string | null): void {
  cachedDir = dir;
}

export function getEmbeddingReadyMarkerPath(): string {
  return path.join(getEmbeddingCacheDir(), 'all-MiniLM-L6-v2.ready');
}

/**
 * Marker written after the embedding model finished loading at least once.
 * Background auto-embedding only runs when this marker exists, so importing a
 * library never silently downloads a ~50 MB model over the network.
 */
export function isEmbeddingModelCached(): boolean {
  try {
    return fs.existsSync(getEmbeddingReadyMarkerPath());
  } catch {
    return false;
  }
}

export function markEmbeddingModelReady(): void {
  try {
    fs.mkdirSync(getEmbeddingCacheDir(), { recursive: true });
    fs.writeFileSync(getEmbeddingReadyMarkerPath(), JSON.stringify({ readyAt: new Date().toISOString() }), 'utf8');
  } catch (err) {
    logger.warn('[TextEmbedding] Failed to write model-ready marker:', err);
  }
}

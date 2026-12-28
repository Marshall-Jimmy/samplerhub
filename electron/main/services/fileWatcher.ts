/**
 * Real-time library file watcher.
 *
 * Why native fs.watch instead of chokidar on Windows/macOS:
 *  - chokidar v3 watches EVERY directory (and per-file paths on Windows), which
 *    turns a 37,000-file folder into ~54,000 open handles and a 6-minute CPU/IO
 *    storm on app startup (measured in real-world benchmark).
 *  - Native `fs.watch(dir, { recursive: true })` uses a single OS directory-watch
 *    handle per root (ReadDirectoryChangesW on Windows) with ZERO initial scan.
 *
 * Events are filtered to supported audio/MIDI extensions before entering a
 * debounced batch queue, then reconciled against the filesystem and DB.
 */
import { logger } from './logger';
import fs from 'node:fs';
import path from 'node:path';
import { extname } from 'path';
import { BrowserWindow } from 'electron';
import { MIDI_EXTENSIONS, ALL_SUPPORTED_EXTENSIONS } from '../../../shared/constants/audioFormats';
import { IPC_CHANNELS } from '../../../shared/types/ipc.types';
import { getDatabase, getSqlite } from './database';
import { samples, watchedFolders } from '../../../drizzle/schema';
import { eq } from 'drizzle-orm';
import { computeFileHash, enqueueMetadataJob } from './fileScanner';
import type { FileInfo } from './fileScanner';
import { canonicalizeLibraryPath } from './scanFileSystem';
import { deleteSamplesAndArtifacts } from './sampleDeletion';
import { ftsInsertNew } from './ftsSync';

const DEBOUNCE_DELAY = 350;
const MAX_BATCH_PER_FLUSH = 1500;
const NOTIFY_DEBOUNCE_MS = 800;

const pendingPaths = new Set<string>();
const nativeWatchers = new Map<string, fs.FSWatcher>();
const legacyWatchers = new Map<string, any>();
const watchedRoots = new Set<string>();
let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let flushRunning = false;
let notifyTimer: ReturnType<typeof setTimeout> | null = null;
let notifyCount = 0;

function shouldIgnorePath(filePath: string): boolean {
  const parts = filePath.split(/[\\/]/);
  for (const p of parts) {
    if (!p) continue;
    if (p.startsWith('.')) return true;
    const lower = p.toLowerCase();
    if (lower === '$recycle.bin' || lower === 'system volume information') return true;
  }
  return false;
}

function isSupportedFile(filePath: string): boolean {
  const ext = extname(filePath).toLowerCase();
  return ALL_SUPPORTED_EXTENSIONS.has(ext);
}

function scheduleNotify(count: number): void {
  notifyCount += count;
  if (notifyTimer) return;
  notifyTimer = setTimeout(() => {
    notifyTimer = null;
    const n = notifyCount;
    notifyCount = 0;
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send(IPC_CHANNELS.LIBRARY_CHANGED, { action: 'batch', count: n });
      }
    }
  }, NOTIFY_DEBOUNCE_MS);
  notifyTimer.unref?.();
}

function scheduleFlush(delayMs = DEBOUNCE_DELAY): void {
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    void flushPendingFiles();
  }, delayMs);
  debounceTimer.unref?.();
}

async function flushPendingFiles(): Promise<void> {
  if (flushRunning) {
    scheduleFlush(DEBOUNCE_DELAY);
    return;
  }
  if (pendingPaths.size === 0) return;
  flushRunning = true;
  try {
    while (pendingPaths.size > 0) {
      const batch: string[] = [];
      for (const p of pendingPaths) {
        batch.push(p);
        if (batch.length >= MAX_BATCH_PER_FLUSH) break;
      }
      for (const p of batch) pendingPaths.delete(p);

      let changed = 0;
      for (const filePath of batch) {
        try {
          await reconcilePath(filePath);
          changed++;
        } catch {
          // Per-path errors are non-fatal (file locked / removed mid-check).
        }
        // Yield periodically so main-process IPC stays responsive during bursts.
        if (changed % 50 === 0) await new Promise((r) => setImmediate(r));
      }
      if (changed > 0) scheduleNotify(changed);
      if (pendingPaths.size > 0) {
        await new Promise((r) => setTimeout(r, 10));
      }
    }
  } finally {
    flushRunning = false;
  }
}

function isMissingFileError(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException | null)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

async function reconcilePath(filePath: string): Promise<void> {
  if (shouldIgnorePath(filePath) || !isSupportedFile(filePath)) return;
  try {
    const st = await fs.promises.stat(filePath);
    if (!st.isFile()) return;
    await handleFileAdd(filePath);
  } catch (err) {
    // Only remove DB metadata when the file is actually missing; preserve on transient errors (EBUSY/EPERM/EIO).
    if (isMissingFileError(err)) {
      await handleFileRemove(filePath);
    } else {
      logger.warn('[Watcher] Transient stat error, skipping removal:', filePath, (err as Error)?.message);
    }
  }
}

export async function handleFileAdd(filePath: string): Promise<void> {
  filePath = canonicalizeLibraryPath(filePath);
  const ext = extname(filePath).toLowerCase();
  if (!ALL_SUPPORTED_EXTENSIONS.has(ext)) return;

  const sqlite = getSqlite();
  const existing = sqlite.prepare(
    'SELECT id, file_size, modified_at FROM samples WHERE file_path = ?',
  ).get(filePath) as { id: number; file_size: number; modified_at: number | null } | undefined;

  try {
    const stats = fs.statSync(filePath);
    if (!stats.isFile()) return;
    if (existing) {
      const dbMtimeMs = existing.modified_at != null ? (existing.modified_at < 100_000_000_000 ? existing.modified_at * 1000 : existing.modified_at) : 0;
      const sameSize = existing.file_size === stats.size;
      const sameMtime = Math.abs(dbMtimeMs - stats.mtimeMs) < 2000;
      if (sameSize && sameMtime) return; // unchanged → do NOT re-enqueue metadata
      await handleFileChange(filePath);
      return;
    }

    const hash = computeFileHash(filePath, stats.size, stats.mtimeMs);
    const fileName = path.basename(filePath);
    const isMidi = MIDI_EXTENSIONS.has(ext);
    const info = sqlite.prepare(
      'INSERT INTO samples (file_path, file_name, file_size, file_hash, file_type, created_at, modified_at, duration, sample_rate, bit_rate, channels) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0) ON CONFLICT(file_path) DO NOTHING',
    ).run(filePath, fileName, stats.size, hash, isMidi ? 'midi' : 'audio', Math.trunc(Date.now() / 1000), Math.trunc(stats.mtimeMs / 1000));

    if (info.changes > 0) {
      ftsInsertNew(sqlite, Number(info.lastInsertRowid), fileName, null);
      // Light filename-based BPM/category can be filled by background queue.
      const fileInfo: FileInfo = {
        path: filePath,
        name: fileName,
        size: stats.size,
        modifiedAt: stats.mtime,
        hash,
      };
      enqueueMetadataJob([fileInfo]);
    }
  } catch (err) {
    // Only remove DB row when file genuinely vanished (ENOENT/ENOTDIR); preserve on transient lock/permission errors.
    if (existing && isMissingFileError(err)) {
      await handleFileRemove(filePath);
    } else if (existing) {
      logger.warn('[Watcher] Transient stat error during add, keeping record:', filePath, (err as Error)?.message);
    }
  }
}

export async function handleFileRemove(filePath: string): Promise<void> {
  filePath = canonicalizeLibraryPath(filePath);
  const db = getDatabase();
  try {
    const existing = await db.select({ id: samples.id }).from(samples).where(eq(samples.filePath, filePath)).get();
    if (!existing) return;
    await deleteSamplesAndArtifacts(getSqlite(), [existing.id]);
    scheduleNotify(1);
  } catch {
    // Never let a failed cleanup crash the watcher.
  }
}

export async function handleFileChange(filePath: string): Promise<void> {
  filePath = canonicalizeLibraryPath(filePath);
  if (!isSupportedFile(filePath)) return;
  const sqlite = getSqlite();
  try {
    const stats = fs.statSync(filePath);
    if (!stats.isFile()) return;
    const hash = computeFileHash(filePath, stats.size, stats.mtimeMs);
    sqlite.prepare('UPDATE samples SET file_size = ?, file_hash = ?, modified_at = ? WHERE file_path = ?')
      .run(stats.size, hash, Math.trunc(stats.mtimeMs / 1000), filePath);
    const row = sqlite.prepare('SELECT id FROM samples WHERE file_path = ?').get(filePath) as { id: number } | undefined;
    const fileInfo: FileInfo = {
      path: filePath,
      name: path.basename(filePath),
      size: stats.size,
      modifiedAt: stats.mtime,
      hash,
    };
    enqueueMetadataJob([fileInfo]);
  } catch {
    await handleFileRemove(filePath);
  }
}

export function startWatching(folderPath: string): void {
  const root = canonicalizeLibraryPath(folderPath);
  if (watchedRoots.has(root)) return;

  // Verify root exists; offline drives are skipped without crashing.
  try {
    if (!fs.statSync(root).isDirectory()) return;
  } catch {
    logger.warn(`[Watcher] Skipping missing/unreadable folder: ${root}`);
    return;
  }

  watchedRoots.add(root);

  if (process.platform === 'win32' || process.platform === 'darwin') {
    try {
      const watcher = fs.watch(root, { recursive: true }, (_eventType, filename) => {
        if (!filename) return;
        const rel = typeof filename === 'string' ? filename : (filename as Buffer).toString('utf8');
        if (!rel) return;
        const full = path.resolve(root, rel);
        const rootLower = process.platform === 'win32' ? root.toLowerCase() : root;
        const fullLower = process.platform === 'win32' ? full.toLowerCase() : full;
        if (!fullLower.startsWith(rootLower.endsWith(path.sep) ? rootLower : rootLower + path.sep)) return;
        if (shouldIgnorePath(full) || !isSupportedFile(full)) return;
        pendingPaths.add(full);
        if (pendingPaths.size > 8000) {
          // Backpressure guard for massive bulk copies: flush immediately.
          scheduleFlush(0);
        } else {
          scheduleFlush();
        }
      });
      watcher.on('error', (err) => {
        logger.warn(`[Watcher] Native watcher error on ${root}:`, (err as Error).message);
      });
      nativeWatchers.set(root, watcher);
      logger.info(`[Watcher] Native recursive watch active: ${root} (1 handle)`);
      return;
    } catch (err) {
      logger.warn(`[Watcher] Native recursive watch unavailable, falling back to chokidar:`, (err as Error).message);
    }
  }

  // Fallback (e.g. Linux): chokidar lazily imported so startup doesn't load it.
  void import('chokidar').then(({ default: chokidar }) => {
    if (!watchedRoots.has(root)) return;
    const watcher = chokidar.watch(root, {
      ignored: /(^|[\/\\])\./,
      persistent: true,
      ignoreInitial: true,
    });
    watcher.on('add', (p: string) => { pendingPaths.add(p); scheduleFlush(); });
    watcher.on('change', (p: string) => { pendingPaths.add(p); scheduleFlush(); });
    watcher.on('unlink', (p: string) => { pendingPaths.add(p); scheduleFlush(); });
    legacyWatchers.set(root, watcher);
  }).catch((err) => logger.warn('[Watcher] chokidar fallback failed:', err?.message));
}

export function stopWatching(folderPath: string): void {
  const root = canonicalizeLibraryPath(folderPath);
  const nw = nativeWatchers.get(root);
  if (nw) {
    try { nw.close(); } catch { /* ignore */ }
    nativeWatchers.delete(root);
  }
  const lw = legacyWatchers.get(root);
  if (lw) {
    try { void lw.close(); } catch { /* ignore */ }
    legacyWatchers.delete(root);
  }
  watchedRoots.delete(root);
}

export async function startWatchingAllFolders(): Promise<void> {
  const db = getDatabase();
  const folders = await db.select().from(watchedFolders).where(eq(watchedFolders.isActive, true));
  for (const folder of folders) {
    startWatching(folder.path);
  }
}

export function stopAllWatchers(): void {
  if (debounceTimer) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  if (notifyTimer) {
    clearTimeout(notifyTimer);
    notifyTimer = null;
  }
  pendingPaths.clear();
  for (const root of Array.from(watchedRoots)) stopWatching(root);
}

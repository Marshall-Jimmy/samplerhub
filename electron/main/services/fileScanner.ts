import { logger } from './logger';
import fs from 'node:fs';
import os from 'node:os';
import { ALL_SUPPORTED_EXTENSIONS } from '../../../shared/constants/audioFormats';
import { getDatabase, getSqlite } from './database';
import { parseAudioFile } from './audioParser';
import { parseMidiFile, isMidiFile } from './midiParser';
import { reclassifySamplesSync } from './classifier';
import { extractBPMAndKey, normalizeKeyName } from './bpmKeyParser';
import { writeWaveformFile, deleteWaveformFiles } from './waveformGenerator';
import { extractAudioFeatures, hasFfmpeg } from './audioFeatureExtractor';
import { samples, watchedFolders, classificationRules } from '../../../drizzle/schema';
import { eq, inArray } from 'drizzle-orm';
import type { ClassificationRule, ScanProgress } from '../../../shared/types/sample.types';
import { analyzeAudioFile } from './audioAnalyzer';
import { getFileIOService } from './fileIOService';
import { perfMonitor } from './performanceMonitor';
import { BrowserWindow } from 'electron';
import {
  canonicalizeLibraryPath,
  collectSupportedFiles,
  computeFileFingerprint,
  dateToDatabaseTimestamp,
  diffScannedFiles,
  getDescendantPathRange,
  libraryPathKey,
  type ScannedFileInfo,
} from './scanFileSystem';
import { runChunkedTransaction } from './scanTransactions';
import { rustAnalyzeStream, rustAnalyze, rustScanStream, type RustAnalyzeResult } from './rustCore';
import { deleteSampleRowsInTransaction } from './sampleDeletion';
import { ftsInsertNew } from './ftsSync';

export interface FileInfo {
  path: string;
  name: string;
  size: number;
  modifiedAt: Date;
  hash: string;
}

// ── Tuning constants for large libraries ───────────────────────────────────
const INSERT_BATCH_SIZE = 1000;
const METADATA_DB_BATCH = 120;
const WAVEFORM_WRITE_CONCURRENCY = 12;
const PROGRESS_THROTTLE_MS = 200;

/**
 * Classify a set of files inside chunked transactions using numeric sample ids
 * (no per-file `WHERE file_path = ?` subqueries). An optional id map avoids
 * redundant lookups when the caller already has one for the scanned root.
 */
function classifyFilesInTransactions(
  files: readonly FileInfo[],
  rules: ClassificationRule[],
  sqlite: any,
  signal: AbortSignal,
  idByPath?: Map<string, number>,
): number {
  if (files.length === 0 || signal.aborted) return 0;
  const lookupStmt = idByPath ? null : sqlite.prepare('SELECT id FROM samples WHERE file_path = ?');
  const ids: number[] = [];
  for (const file of files) {
    if (signal.aborted) break;
    const id = idByPath?.get(file.path) ?? (lookupStmt?.get(file.path) as { id: number } | undefined)?.id;
    if (id) ids.push(Number(id));
  }
  if (ids.length === 0) return 0;
  const stats = reclassifySamplesSync(sqlite, { onlyIds: ids, respectLocked: true, rules });
  return stats.updated;
}

// ============ 后台元数据/波形队列（音频走 Rust 流式，MIDI 走轻量 JS） ============

let metadataJobRunning = false;
let metadataJobQueue: FileInfo[] = [];
// Keys of items in the currently executing snapshot (already spliced out of
// metadataJobQueue) so concurrent scans/watchers cannot enqueue them twice.
const inFlightMetadataKeys = new Set<string>();
let metadataJobAbortController: AbortController | null = null;
let metadataJobProgress = { current: 0, total: 0, currentFile: '' };
let metadataJobProcessed = 0;
let lastMetaEmitAt = 0;

export function getMetadataJobProgress(): { running: boolean; current: number; total: number; currentFile: string } {
  return { running: metadataJobRunning, ...metadataJobProgress };
}

export function abortMetadataJob(): void {
  metadataJobAbortController?.abort();
}

export function enqueueMetadataJob(files: FileInfo[], signal?: AbortSignal): number {
  if (!files.length || signal?.aborted) return 0;
  const queuedKeys = new Set(metadataJobQueue.map((f) => libraryPathKey(f.path)));
  let added = 0;
  for (const f of files) {
    const k = libraryPathKey(f.path);
    if (queuedKeys.has(k) || inFlightMetadataKeys.has(k)) continue;
    queuedKeys.add(k);
    metadataJobQueue.push(f);
    added++;
  }
  if (!metadataJobRunning && metadataJobQueue.length > 0) {
    void processMetadataQueue();
  }
  return added;
}

/**
 * Enqueue rows that were imported previously but never got metadata
 * (e.g. legacy rows with duration=0 / sample_rate=0 from the old multi-hour JS
 * pipeline, or transient failures). Only rows that have NEVER been analyzed are
 * selected (`sample_rate = 0` for audio, `midi_track_count IS NULL` for MIDI,
 * `is_corrupted = 0`) so already-analyzed rows and known-corrupt files are skipped.
 * Missing root directories (offline drives) are ignored safely.
 */
export function enqueuePendingMetadata(roots?: string[]): number {
  const PAGE = 4000;
  let enqueued = 0;
  const toInfos = (rows: Array<{ file_path: string; file_name: string; file_size: number | null; modified_at: number | null }>) =>
    rows.map((r) => ({
      path: r.file_path,
      name: r.file_name,
      size: Number(r.file_size) || 0,
      modifiedAt: r.modified_at ? new Date(Number(r.modified_at)) : new Date(),
      hash: '',
    }));

  const sqlite = getSqlite();
  if (!roots || roots.length === 0) {
    // Startup backfill: cover ALL unanalyzed rows currently in the user's library,
    // including rows imported from folders later removed from watched_folders.
    // Offline drives are skipped in O(1) via a drive-root existence cache.
    const driveOk = new Map<string, boolean>();
    const stmt = sqlite.prepare(
      "SELECT file_path, file_name, file_size, modified_at FROM samples " +
      "WHERE file_path > ? AND is_corrupted = 0 " +
      "AND ((file_type = 'audio' AND sample_rate = 0) OR (file_type = 'midi' AND midi_track_count IS NULL)) " +
      "ORDER BY file_path ASC LIMIT ?",
    );
    let lastPath = '';
    while (true) {
      const rows = stmt.all(lastPath, PAGE) as Array<{ file_path: string; file_name: string; file_size: number | null; modified_at: number | null }>;
      if (rows.length === 0) break;
      const onlineRows = rows.filter((r) => {
        const fp = r.file_path;
        const drive = /^[A-Za-z]:[\\/]/.test(fp) ? fp.slice(0, 3) : '';
        if (!drive) return true;
        let ok = driveOk.get(drive);
        if (ok === undefined) {
          try { ok = fs.statSync(drive).isDirectory(); } catch { ok = false; }
          driveOk.set(drive, ok);
        }
        return ok;
      });
      enqueued += enqueueMetadataJob(toInfos(onlineRows));
      lastPath = rows[rows.length - 1].file_path;
      if (rows.length < PAGE) break;
    }
    return enqueued;
  }

  for (const rawRoot of roots) {
    let canonical: string;
    try {
      canonical = canonicalizeLibraryPath(rawRoot);
      if (!fs.statSync(canonical).isDirectory()) continue;
    } catch {
      continue; // offline/unplugged/missing drive — never touch or stall
    }
    const pathRange = getDescendantPathRange(canonical);
    let lastPath = '';
    const stmt = sqlite.prepare(
      "SELECT file_path, file_name, file_size, modified_at FROM samples " +
      "WHERE file_path >= ? AND file_path < ? AND file_path > ? AND is_corrupted = 0 " +
      "AND ((file_type = 'audio' AND sample_rate = 0) OR (file_type = 'midi' AND midi_track_count IS NULL)) " +
      "ORDER BY file_path ASC LIMIT ?",
    );
    while (true) {
      const rows = stmt.all(pathRange.start, pathRange.end, lastPath, PAGE) as Array<{
        file_path: string; file_name: string; file_size: number | null; modified_at: number | null;
      }>;
      if (rows.length === 0) break;
      enqueued += enqueueMetadataJob(toInfos(rows));
      lastPath = rows[rows.length - 1].file_path;
      if (rows.length < PAGE) break;
    }
  }
  return enqueued;
}

function broadcast(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send(channel, payload);
    }
  }
}

function emitMetadataProgress(phase: string, currentFile = '', force = false): void {
  const now = Date.now();
  if (!force && now - lastMetaEmitAt < PROGRESS_THROTTLE_MS) return;
  lastMetaEmitAt = now;
  broadcast('metadata-job:progress', {
    current: metadataJobProgress.current,
    total: metadataJobProgress.total,
    currentFile,
    phase,
  });
}

let embeddingScheduleTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleEmbeddingsInBackground(): void {
  if (process.env.SAMPLERHUB_DISABLE_AUTO_EMBEDDING === '1') return;
  void import('./embeddingModel').then(({ isEmbeddingModelCached }) => {
    if (!isEmbeddingModelCached()) return;
    if (embeddingScheduleTimer) clearTimeout(embeddingScheduleTimer);
    embeddingScheduleTimer = setTimeout(() => {
      embeddingScheduleTimer = null;
      if (metadataJobRunning) return;
      generateEmbeddingsInBackground().catch((err) => {
        logger.error('[MetadataJob] Embedding 生成失败:', err);
      });
    }, 3000);
    embeddingScheduleTimer.unref?.();
  }).catch(() => { /* optional */ });
}

async function generateEmbeddingsInBackground(): Promise<void> {
  try {
    const { getTextEmbeddingSearcher } = await import('./textEmbeddingSearch');
    const searcher = getTextEmbeddingSearcher();
    if (!searcher.ready) await searcher.initialize();
    const count = await searcher.generateForAllSamples((current, total) => {
      emitMetadataProgress('embedding');
      metadataJobProgress.current = current;
      metadataJobProgress.total = total;
      broadcast('metadata-job:progress', { current, total, currentFile: '', phase: 'embedding' });
    });
    if (count > 0) logger.info(`[TextEmbedding] 为 ${count} 个采样生成了 embedding`);
  } catch (err) {
    logger.warn('[TextEmbedding] 后台生成跳过:', (err as Error)?.message ?? err);
  }
}

function yieldEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/**
 * Apply one batch of Rust audio analysis results in a single transaction with
 * pre-prepared statements. Also syncs the FTS `tags` column incrementally and
 * returns the waveform jobs to write asynchronously outside the transaction.
 */
function applyAudioResultsInTransaction(
  results: RustAnalyzeResult[],
  signal: AbortSignal,
): { written: number; waveformJobs: Array<{ id: number; waveform: number[] }> } {
  const sqlite = getSqlite();
  const rowStmt = sqlite.prepare('SELECT id FROM samples WHERE file_path = ?');
  // Deliberately do NOT overwrite `tags` with coarse spectral heuristic strings
  // (e.g. "kick-like" on bass loops, "snare-like" on mid-heavy bells): those
  // polluted FTS search results and drowned out real filename matches. Acoustic
  // descriptors live in `feature_vector`; `tags` stays reserved for real tags.
  // Leaving file_name/tags unchanged also avoids FTS index rewrites per batch.
  const updateStmt = sqlite.prepare(
    'UPDATE samples SET duration = ?, sample_rate = ?, bit_rate = ?, channels = ?, bpm = ?, key = ?, is_corrupted = ?, feature_vector = COALESCE(?, feature_vector) WHERE id = ?',
  );
  const waveformJobs: Array<{ id: number; waveform: number[] }> = [];

  let written = 0;
  runChunkedTransaction(sqlite, results, (analysis) => {
    if (signal.aborted) return;
    const row = rowStmt.get(analysis.path) as { id: number } | undefined;
    if (!row) return;

    if (!analysis.ok) {
      // Only mark is_corrupted when the file is CURRENTLY readable on disk yet
      // undecodable. Offline/unplugged drives, deleted-mid-scan paths, or locked
      // files still being written by a downloader are NEVER marked corrupt.
      let readable = false;
      try {
        fs.accessSync(analysis.path, fs.constants.R_OK);
        readable = true;
      } catch { readable = false; }
      if (readable) {
        updateStmt.run(0, 0, 0, 0, null, null, 1, null, row.id);
        written++;
      }
      return;
    }

    const parsed = extractBPMAndKey(analysis.name);
    const finalBpm = analysis.tagBpm ?? parsed.bpm ?? analysis.bpm ?? null;
    const finalKey = normalizeKeyName(analysis.tagKey) ?? parsed.key ?? analysis.key ?? null;
    const featureVectorJson = analysis.features?.featureVector ? JSON.stringify(analysis.features.featureVector) : null;

    updateStmt.run(
      Number(analysis.duration) || 0,
      Number(analysis.sampleRate) || 0,
      Number(analysis.bitRate) || 0,
      Number(analysis.channels) || 0,
      finalBpm,
      finalKey,
      analysis.corrupted ? 1 : 0,
      featureVectorJson,
      row.id,
    );

    if (analysis.waveform && analysis.waveform.length > 0) {
      waveformJobs.push({ id: row.id, waveform: analysis.waveform });
    }
    written++;
  }, { batchSize: METADATA_DB_BATCH, signal });

  return { written, waveformJobs };
}

async function writeWaveformBatch(jobs: Array<{ id: number; waveform: number[] }>, signal: AbortSignal): Promise<number[]> {
  const writtenIds: number[] = [];
  for (let i = 0; i < jobs.length; i += WAVEFORM_WRITE_CONCURRENCY) {
    if (signal.aborted) break;
    const part = jobs.slice(i, i + WAVEFORM_WRITE_CONCURRENCY);
    const ids = await Promise.all(part.map(async (job) => {
      try {
        await writeWaveformFile(job.id, job.waveform);
        return job.id;
      } catch {
        return null;
      }
    }));
    for (const id of ids) if (id !== null) writtenIds.push(id);
  }
  return writtenIds;
}

/**
 * Stream audio analysis through a single long-lived Rust process. Files are fed
 * continuously via stdin and results arrive as they finish — a corrupt file never
 * blocks or fails the rest of the queue.
 */
async function processAudioWithRust(files: FileInfo[], signal: AbortSignal, baseProcessed: number, totalTarget: number): Promise<boolean> {
  if (files.length === 0) return true;
  const cpuCount = os.cpus()?.length || 4;
  const threads = Math.max(4, Math.min(20, cpuCount - 8)); // leave ~8 logical cores for Electron UI
  let pending: RustAnalyzeResult[] = [];
  let processedInRun = 0;

  const flushPending = async (force: boolean): Promise<void> => {
    while (pending.length >= METADATA_DB_BATCH || (force && pending.length > 0)) {
      if (signal.aborted) { pending = []; return; }
      const batch = pending.splice(0, METADATA_DB_BATCH);
      const { waveformJobs } = applyAudioResultsInTransaction(batch, signal);
      processedInRun += batch.length;
      const wfIds = await writeWaveformBatch(waveformJobs, signal);
      if (wfIds.length > 0 && !signal.aborted) {
        // Notify the UI which rows have fresh waveforms (no full reload needed).
        broadcast('waveforms:updated', { sampleIds: wfIds.slice(0, 500) });
      }
      metadataJobProcessed = baseProcessed + processedInRun;
      metadataJobProgress.current = metadataJobProcessed;
      metadataJobProgress.total = totalTarget;
      emitMetadataProgress('classifying');
      await yieldEventLoop();
    }
  };

  await rustAnalyzeStream(files.map((f) => ({ path: f.path, name: f.name })), {
    signal,
    maxSeconds: 10,
    featureSeconds: 8,
    keyFrames: 120,
    withPeaks: false,
    threads,
    onResult: async (result) => {
      if (signal.aborted) return;
      pending.push(result);
      if (pending.length >= METADATA_DB_BATCH) {
        await flushPending(false);
      } else if (Date.now() - lastMetaEmitAt > 800) {
        metadataJobProcessed = baseProcessed + processedInRun + pending.length;
        metadataJobProgress.current = metadataJobProcessed;
        metadataJobProgress.total = totalTarget;
        emitMetadataProgress('classifying');
      }
    },
  });
  await flushPending(true);
  return true;
}

/**
 * MIDI metadata extraction is cheap and needs neither Rust audio decoding nor
 * waveform files nor essentia. Process MIDI files separately with small timeouts
 * so a single corrupt .mid file never stalls or poisons an audio batch.
 */
async function processMidiBatch(files: FileInfo[], signal: AbortSignal): Promise<number> {
  if (files.length === 0) return 0;
  const sqlite = getSqlite();
  const updateStmt = sqlite.prepare(
    'UPDATE samples SET file_type = ?, duration = ?, sample_rate = 0, bit_rate = 0, channels = 0, bpm = COALESCE(?, bpm), key = COALESCE(?, key), is_corrupted = ?, midi_track_count = ?, midi_note_count = ?, midi_instruments = ?, midi_time_signature = ? WHERE file_path = ?',
  );
  const rows: Array<{ file: FileInfo; bpm: number | null; key: string | null; duration: number; midiMeta: any }> = [];
  const CONCURRENCY = 8;
  for (let i = 0; i < files.length; i += CONCURRENCY) {
    if (signal.aborted) break;
    const part = files.slice(i, i + CONCURRENCY);
    const settled = await Promise.all(part.map(async (file) => {
      try {
        const parsed = await Promise.race([
          parseMidiFile(file.path),
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error('MIDI timeout')), 4000)),
        ]);
        const nameParsed = extractBPMAndKey(file.name);
        return {
          file,
          bpm: parsed.bpm ?? nameParsed.bpm,
          key: normalizeKeyName(parsed.key) ?? nameParsed.key,
          duration: Number(parsed.duration) || 0,
          midiMeta: parsed,
        };
      } catch {
        const nameParsed = extractBPMAndKey(file.name);
        return { file, bpm: nameParsed.bpm, key: nameParsed.key, duration: 0, midiMeta: null };
      }
    }));
    rows.push(...settled);
    await yieldEventLoop();
  }

  if (rows.length > 0) {
    runChunkedTransaction(sqlite, rows, (r) => {
      const m = r.midiMeta;
      const isCorrupted = !m || r.duration === 0;
      updateStmt.run(
        'midi',
        r.duration,
        r.bpm,
        r.key,
        isCorrupted ? 1 : 0,
        m?.trackCount ?? null,
        m?.noteCount ?? null,
        m?.instruments?.length ? JSON.stringify(m.instruments) : null,
        m?.timeSignature ?? null,
        r.file.path,
      );
    }, { batchSize: 200, signal });
  }
  return rows.length;
}

/**
 * Legacy JS fallback — ONLY used when the Rust binary is missing or fails to run.
 * Kept lean and resilient (no essentia WASM per file, short timeouts, per-file
 * error isolation) so even a fallback run completes promptly.
 */
async function processAudioLegacyFallback(files: FileInfo[], signal: AbortSignal): Promise<void> {
  const sqlite = getSqlite();
  const updateStmt = sqlite.prepare(
    'UPDATE samples SET duration = ?, sample_rate = ?, bit_rate = ?, channels = ?, bpm = COALESCE(?, bpm), key = COALESCE(?, key), is_corrupted = ?, feature_vector = COALESCE(?, feature_vector) WHERE file_path = ?',
  );
  const rules = await getDatabase().select().from(classificationRules) as ClassificationRule[];
  const CONCURRENCY = 8;

  for (let i = 0; i < files.length && !signal.aborted; i += 50) {
    const chunk = files.slice(i, i + 50);
    const results = await Promise.all(chunk.map(async (file) => {
      try {
        const meta = await Promise.race([
          parseAudioFile(file.path),
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 4000)),
        ]);
        const nameParsed = extractBPMAndKey(file.name);
        let bpm = meta.bpm ?? nameParsed.bpm;
        let key = normalizeKeyName(meta.key) ?? nameParsed.key;
        // Essentia only used as a tiny capped helper, never blocking more than 2s.
        if (!bpm || !key) {
          try {
            const a = await Promise.race([
              analyzeAudioFile(file.path),
              new Promise<null>((r) => setTimeout(() => r(null), 2000)),
            ]);
            if (a) {
              if (!bpm) bpm = a.bpm;
              if (!key) key = normalizeKeyName(a.key) ?? a.key;
            }
          } catch { /* skip */ }
        }
        let features: any = null;
        try {
          const buf = await getFileIOService().readFile(file.path);
          features = extractAudioFeatures(buf);
        } catch { /* optional */ }
        return { file, meta, bpm, key, featureJson: features ? JSON.stringify(features.featureVector) : null };
      } catch {
        const nameParsed = extractBPMAndKey(file.name);
        return {
          file,
          meta: { duration: 0, sampleRate: 0, bitRate: 0, channels: 0 },
          bpm: nameParsed.bpm,
          key: nameParsed.key,
          featureJson: null,
        };
      }
    }));

    runChunkedTransaction(sqlite, results, (r) => {
      const isCorrupted = r.meta.duration === 0 && r.meta.sampleRate === 0;
      updateStmt.run(r.meta.duration, r.meta.sampleRate, r.meta.bitRate, r.meta.channels, r.bpm, r.key, isCorrupted ? 1 : 0, r.featureJson, r.file.path);
    }, { batchSize: 50, signal });

    classifyFilesInTransactions(chunk, rules, sqlite, signal);
    emitMetadataProgress('classifying', '', true);
    metadataJobProcessed += results.length;
    metadataJobProgress.current = metadataJobProcessed;
    await yieldEventLoop();
  }
}

async function processMetadataQueue(): Promise<void> {
  if (metadataJobRunning) return;
  if (metadataJobQueue.length === 0) return;

  metadataJobRunning = true;
  metadataJobAbortController = new AbortController();
  const signal = metadataJobAbortController.signal;
  metadataJobProcessed = 0;
  metadataJobProgress = { current: 0, total: metadataJobQueue.length, currentFile: '' };
  lastMetaEmitAt = 0;

  try {
    while (!signal.aborted) {
      // Drain a snapshot per iteration so items added mid-flight go in the next pass.
      const snapshot = metadataJobQueue.splice(0);
      if (snapshot.length === 0) break;
      for (const f of snapshot) inFlightMetadataKeys.add(libraryPathKey(f.path));

      try {
        const audio: FileInfo[] = [];
        const midi: FileInfo[] = [];
        for (const f of snapshot) {
          if (isMidiFile(f.path)) midi.push(f);
          else audio.push(f);
        }

        metadataJobProgress = { current: metadataJobProcessed, total: metadataJobProcessed + snapshot.length, currentFile: '' };
        emitMetadataProgress('classifying', '', true);

        // 1. MIDI via lightweight parser (never touches Rust audio or essentia).
        try {
          const n = await processMidiBatch(midi, signal);
          metadataJobProcessed += n;
          metadataJobProgress.current = metadataJobProcessed;
        } catch (err) {
          if (!signal.aborted) logger.warn('[MetadataJob] MIDI batch error (continuing):', (err as Error).message);
        }

        // 2. Audio via streaming Rust analyzer.
        if (audio.length > 0 && !signal.aborted) {
          const baseProcessed = metadataJobProcessed;
          if (process.env.SAMPLERHUB_DISABLE_RUST !== '1') {
            try {
              await processAudioWithRust(audio, signal, baseProcessed, metadataJobProgress.total);
            } catch (err) {
              if (signal.aborted || (err as Error)?.name === 'AbortError') {
                // Aborted: keep DB consistent and stop cleanly.
              } else {
                logger.warn('[MetadataJob] Rust stream failed, running lean JS fallback:', (err as Error).message);
                try {
                  await processAudioLegacyFallback(audio, signal);
                } catch (fallbackErr) {
                  logger.error('[MetadataJob] Fallback error:', (fallbackErr as Error).message);
                }
              }
            }
          } else {
            await processAudioLegacyFallback(audio, signal);
          }
          // Count any remaining unprocessed items toward progress so bar reaches 100%.
          metadataJobProcessed = Math.max(metadataJobProcessed, baseProcessed + audio.length);
          metadataJobProgress.current = metadataJobProcessed;
        }

        // Queue items that arrived while we were working → continue loop with them.
        if (metadataJobQueue.length > 0) {
          metadataJobProgress.total = metadataJobProcessed + metadataJobQueue.length;
        }
      } finally {
        for (const f of snapshot) inFlightMetadataKeys.delete(libraryPathKey(f.path));
      }
      await yieldEventLoop();
    }
  } finally {
    metadataJobRunning = false;
    metadataJobAbortController = null;
    const processed = metadataJobProgress.current;
    metadataJobProgress = { current: 0, total: 0, currentFile: '' };
    metadataJobProcessed = 0;
    // Refine generic/unclassified rows (and any file-watcher rows inserted with category_id NULL)
    // using the freshly analyzed duration/BPM/key. Specific instrument categories are untouched.
    try {
      reclassifySamplesSync(getSqlite(), { onlyUnclassifiedOrGeneric: true, respectLocked: true });
    } catch (err) {
      logger.warn('[MetadataJob] Post-analysis classification pass skipped:', (err as Error).message);
    }
    if (!signal.aborted) {
      broadcast('metadata-job:complete', { processed });
      scheduleEmbeddingsInBackground();
    } else {
      broadcast('metadata-job:complete', { processed, aborted: true });
    }
  }
}

// ============ 扫描器 ============

const activeScans = new Map<string, { controller: AbortController; promise: Promise<{ added: number; updated: number; deleted: number }> }>();
let runningScanCount = 0;
const scanWaiters: Array<() => void> = [];
const MAX_CONCURRENT_SCANS = 2;

function acquireScanSlot(signal: AbortSignal): Promise<void> {
  if (runningScanCount < MAX_CONCURRENT_SCANS) {
    runningScanCount++;
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const entry = () => {
      signal.removeEventListener('abort', onAbort);
      if (signal.aborted) { reject(Object.assign(new Error('Scan aborted'), { name: 'AbortError' })); return; }
      runningScanCount++;
      resolve();
    };
    const onAbort = () => {
      const idx = scanWaiters.indexOf(entry);
      if (idx >= 0) scanWaiters.splice(idx, 1);
      reject(Object.assign(new Error('Scan aborted'), { name: 'AbortError' }));
    };
    scanWaiters.push(entry);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function releaseScanSlot(): void {
  runningScanCount = Math.max(0, runningScanCount - 1);
  const next = scanWaiters.shift();
  if (next) next();
}

export function abortScan(folderPath?: string): void {
  if (folderPath) {
    activeScans.get(libraryPathKey(folderPath))?.controller.abort();
    return;
  }
  for (const entry of activeScans.values()) entry.controller.abort();
}

export function computeFileHash(filePath: string, fileSize: number, mtimeMs: number): string {
  return computeFileFingerprint(filePath, fileSize, mtimeMs);
}

export async function collectAudioFiles(dir: string, signal?: AbortSignal): Promise<FileInfo[]> {
  try {
    return await collectSupportedFiles(dir, ALL_SUPPORTED_EXTENSIONS, {
      directoryConcurrency: 8,
      statConcurrency: 32,
      signal,
    });
  } catch (error) {
    if (signal?.aborted || (error as Error)?.name === 'AbortError') return [];
    logger.error(`[Scan] Failed to collect audio files from "${dir}":`, error);
    throw error;
  }
}

function toFileInfo(f: ScannedFileInfo): FileInfo {
  return f as FileInfo;
}

function toScanned(f: { path: string; name: string; size: number; modifiedAtMs: number; hash: string }): ScannedFileInfo {
  return {
    path: canonicalizeLibraryPath(f.path),
    name: f.name,
    size: f.size,
    modifiedAt: new Date(f.modifiedAtMs),
    hash: f.hash,
  };
}

/** Convert ScannedFileInfo[] to FileInfo[] (identical shape, typed boundary). */
function toFileInfos(files: ScannedFileInfo[]): FileInfo[] {
  return files.map(toFileInfo);
}

async function deleteWaveformFilesBatched(ids: number[]): Promise<void> {
  for (let i = 0; i < ids.length; i += 64) {
    await Promise.all(ids.slice(i, i + 64).map((id) => deleteWaveformFiles(id)));
  }
}

async function doScanFolder(
  folderPath: string,
  signal: AbortSignal,
  onProgress?: (progress: ScanProgress) => void,
): Promise<{ added: number; updated: number; deleted: number }> {
  const db = getDatabase();
  const sqlite = getSqlite();
  sqlite.exec('PRAGMA busy_timeout = 10000');
  const canonicalFolderPath = canonicalizeLibraryPath(folderPath);
  const emitProgress = (p: ScanProgress) => {
    try { onProgress?.(p); } catch { /* listener errors must never break scan */ }
  };

  // Root must exist & be a readable directory — otherwise NEVER touch existing
  // rows (protects unplugged drives, unmounted network shares, renamed folders).
  let rootReadable = false;
  try {
    rootReadable = (await fs.promises.stat(canonicalFolderPath)).isDirectory();
    await fs.promises.access(canonicalFolderPath, fs.constants.R_OK);
  } catch {
    rootReadable = false;
  }
  if (!rootReadable) {
    logger.warn(`[Scan] Root not readable, skipping scan without deleting existing rows: ${canonicalFolderPath}`);
    emitProgress({ current: 0, total: 0, currentFile: '', phase: 'complete' });
    return { added: 0, updated: 0, deleted: 0 };
  }

  emitProgress({ current: 0, total: 0, currentFile: '', phase: 'scanning' });

  // 1. Collect files (streaming Rust walker when available).
  let scannedFiles: ScannedFileInfo[] = [];
  let walkFailedDirs = 0;
  let usedRust = false;
  if (process.env.SAMPLERHUB_DISABLE_RUST !== '1') {
    try {
      let collected: ScannedFileInfo[] = [];
      let lastEmit = 0;
      const summary = await rustScanStream(canonicalFolderPath, Array.from(ALL_SUPPORTED_EXTENSIONS), {
        signal,
        batchSize: 2000,
        onBatch: (batch) => {
          const mapped = batch.map(toScanned);
          for (const m of mapped) collected.push(m);
          const now = Date.now();
          if (now - lastEmit > 150) {
            lastEmit = now;
            emitProgress({ current: collected.length, total: 0, currentFile: '', phase: 'scanning' });
          }
        },
      });
      if (summary) {
        scannedFiles = collected;
        walkFailedDirs = summary.failedDirs;
        usedRust = true;
      }
    } catch (err) {
      if (signal.aborted || (err as Error)?.name === 'AbortError') {
        emitProgress({ current: 0, total: 0, currentFile: '', phase: 'complete' });
        return { added: 0, updated: 0, deleted: 0 };
      }
      logger.warn('[Scan] Rust stream scan failed, falling back to JS pools:', (err as Error).message);
    }
  }
  if (!usedRust && !signal.aborted) {
    try {
      scannedFiles = await collectAudioFiles(canonicalFolderPath, signal);
    } catch (err) {
      logger.warn('[Scan] Directory walk failed, preserving existing library rows:', (err as Error).message);
      emitProgress({ current: 0, total: 0, currentFile: '', phase: 'complete' });
      return { added: 0, updated: 0, deleted: 0 };
    }
  }

  if (signal.aborted) {
    emitProgress({ current: 0, total: 0, currentFile: '', phase: 'complete' });
    return { added: 0, updated: 0, deleted: 0 };
  }

  // 2. Existing rows under this root (range query uses idx_samples_file_path).
  const pathRange = getDescendantPathRange(canonicalFolderPath);
  const existingRows = sqlite.prepare(
    'SELECT id, file_path, file_hash, file_size, modified_at FROM samples WHERE file_path >= ? AND file_path < ?',
  ).all(pathRange.start, pathRange.end) as Array<{
    id: number;
    file_path: string;
    file_hash: string;
    file_size: number;
    modified_at: number | null;
  }>;

  const { toAdd, toUpdate, toDelete } = diffScannedFiles(
    canonicalFolderPath,
    scannedFiles,
    existingRows.map((row) => ({
      id: row.id,
      filePath: row.file_path,
      fileHash: row.file_hash,
      fileSize: row.file_size,
      modifiedAt: row.modified_at,
    })),
  );

  // Dedupe toAdd by canonical case-insensitive path key (defends against case
  // aliases on Windows failing UNIQUE(file_path) mid-transaction).
  const seenAddKeys = new Set<string>();
  const uniqueToAdd = toAdd.filter((f) => {
    const k = libraryPathKey(f.path);
    if (seenAddKeys.has(k)) return false;
    seenAddKeys.add(k);
    return true;
  });

  const total = uniqueToAdd.length + toUpdate.length;
  let current = 0;
  emitProgress({ current, total, currentFile: '', phase: 'parsing' });

  const insertStmt = sqlite.prepare(
    'INSERT INTO samples (file_path, file_name, file_size, file_hash, file_type, created_at, modified_at, duration, sample_rate, bit_rate, channels, bpm, key) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, ?, ?) ON CONFLICT(file_path) DO NOTHING',
  );
  const updateFileStmt = sqlite.prepare('UPDATE samples SET file_size = ?, file_hash = ?, modified_at = ? WHERE file_path = ?');

  // 3. Batch INSERT — file-level yield + immediate filename BPM/Key.
  for (let i = 0; i < uniqueToAdd.length; i += INSERT_BATCH_SIZE) {
    if (signal.aborted) break;
    const batch = uniqueToAdd.slice(i, i + INSERT_BATCH_SIZE);
    try {
      sqlite.exec('BEGIN');
      for (const f of batch) {
        const isMidi = isMidiFile(f.name);
        const parsed = extractBPMAndKey(f.name);
        const keyName = normalizeKeyName(parsed.key) ?? parsed.key ?? null;
        const ts = dateToDatabaseTimestamp(f.modifiedAt);
        const info = insertStmt.run(
          f.path, f.name, f.size, f.hash,
          isMidi ? 'midi' : 'audio',
          ts, ts, parsed.bpm ?? null, keyName,
        );
        if (info.changes > 0) {
          ftsInsertNew(sqlite, Number(info.lastInsertRowid), f.name, null);
        }
      }
      sqlite.exec('COMMIT');
    } catch (err) {
      try { sqlite.exec('ROLLBACK'); } catch { /* ignore */ }
      logger.error('[Scan] Insert batch failed:', (err as Error).message);
      throw err;
    }
    current += batch.length;
    emitProgress({ current, total, currentFile: batch[batch.length - 1].name, phase: 'parsing' });
    await yieldEventLoop();
  }

  // 4. Batch UPDATE of changed files.
  for (let i = 0; i < toUpdate.length; i += INSERT_BATCH_SIZE) {
    if (signal.aborted) break;
    const batch = toUpdate.slice(i, i + INSERT_BATCH_SIZE);
    sqlite.exec('BEGIN');
    try {
      for (const file of batch) {
        updateFileStmt.run(file.size, file.hash, dateToDatabaseTimestamp(file.modifiedAt), file.path);
      }
      sqlite.exec('COMMIT');
    } catch (err) {
      sqlite.exec('ROLLBACK');
      throw err;
    }
    current += batch.length;
    emitProgress({ current, total, currentFile: batch[batch.length - 1].name, phase: 'parsing' });
    await yieldEventLoop();
  }

  // 5. Immediate filename/folder classification so new samples are categorized
  // right after scan (previously stuck in "Uncategorized" until slow metadata ran).
  if (!signal.aborted) {
    try {
      const rules = await db.select().from(classificationRules) as ClassificationRule[];
      if (rules.length > 0) {
        // Build id map for the root once (fast indexed range scan) and classify:
        // - all newly added/updated files
        // - any rows in this root that still have NULL category_id
        const rowsInRoot = sqlite.prepare('SELECT id, file_path, file_name, category_id FROM samples WHERE file_path >= ? AND file_path < ?')
          .all(pathRange.start, pathRange.end) as Array<{ id: number; file_path: string; file_name: string; category_id: number | null }>;
        const idMap = new Map<string, number>();
        for (const r of rowsInRoot) idMap.set(r.file_path, r.id);
        // Only classify newly added files and rows still missing a category —
        // indexed by O(1) maps, no linear `.find()` per row.
        const uniqueInfoByKey = new Map(uniqueToAdd.map((f) => [libraryPathKey(f.path), f]));
        const scannedByPath = new Map(scannedFiles.map((sc) => [sc.path, sc]));
        const targets: FileInfo[] = [];
        for (const r of rowsInRoot) {
          const f = uniqueInfoByKey.get(libraryPathKey(r.file_path));
          if (f) { targets.push(f); continue; }
          if (r.category_id === null) {
            const matching = scannedByPath.get(r.file_path);
            targets.push(matching ? toFileInfo(matching) : { path: r.file_path, name: r.file_name, size: 0, modifiedAt: new Date(), hash: '' });
          }
        }
        emitProgress({ current: total, total, currentFile: '', phase: 'classifying' });
        classifyFilesInTransactions(targets, rules, sqlite, signal, idMap);
      }
    } catch (classifyErr) {
      logger.warn('[Scan] Inline classification failed (metadata will not block on it):', (classifyErr as Error).message);
    }
  }

  // 6. Deletions — ONLY on a complete, non-aborted walk with no failed directories.
  // Skips deletions if a huge share vanished unexpectedly (drive hiccup safety net).
  let deletedCount = 0;
  const suspiciousDrop = existingRows.length >= 100 && scannedFiles.length < existingRows.length * 0.2;
  const canDelete = !signal.aborted && walkFailedDirs === 0 && !suspiciousDrop;
  if (!canDelete && toDelete.length > 0) {
    logger.warn(`[Scan] Skipped ${toDelete.length} deletions (aborted=${signal.aborted}, failedDirs=${walkFailedDirs}, suspiciousDrop=${suspiciousDrop})`);
  }
  if (canDelete && toDelete.length > 0) {
    for (let i = 0; i < toDelete.length; i += 500) {
      if (signal.aborted) break;
      const part = toDelete.slice(i, i + 500);
      sqlite.exec('BEGIN IMMEDIATE');
      try {
        deleteSampleRowsInTransaction(sqlite, part);
        sqlite.exec('COMMIT');
      } catch (err) {
        try { sqlite.exec('ROLLBACK'); } catch { /* ignore */ }
        logger.warn('[Scan] Delete batch failed:', (err as Error).message);
      }
      await deleteWaveformFilesBatched(part);
      deletedCount += part.length;
      await yieldEventLoop();
    }
  }

  // 7. Update scan timestamp on watched_folders rows matching this root.
  try {
    await db.update(watchedFolders)
      .set({ lastScanAt: new Date() })
      .where(inArray(watchedFolders.path, Array.from(new Set([folderPath, canonicalFolderPath]))));
  } catch { /* not a watched folder */ }

  // 8. Enqueue audio/MIDI metadata analysis in the background (independent lifecycle).
  // Also sweep rows already in this root that never got metadata (legacy rows
  // with duration=0/sample_rate=0 are NOT in toAdd/toUpdate when mtime/size unchanged).
  if (!signal.aborted) {
    const newInfoFiles = toFileInfos(uniqueToAdd);
    const updatedInfoFiles = toFileInfos(toUpdate);
    if (newInfoFiles.length > 0 || updatedInfoFiles.length > 0) {
      enqueueMetadataJob([...newInfoFiles, ...updatedInfoFiles]);
    }
    enqueuePendingMetadata([canonicalFolderPath]);
  }

  onProgressSafeComplete(emitProgress, total);
  broadcast('mod:scan:complete', {
    folderPath,
    added: uniqueToAdd.length,
    updated: toUpdate.length,
    deleted: deletedCount,
  });

  return { added: uniqueToAdd.length, updated: toUpdate.length, deleted: deletedCount };
}

function onProgressSafeComplete(emitProgress: (p: ScanProgress) => void, total: number): void {
  emitProgress({ current: total, total, currentFile: '', phase: 'complete' });
}

export async function scanFolder(
  folderPath: string,
  onProgress?: (progress: ScanProgress) => void,
): Promise<{ added: number; updated: number; deleted: number }> {
  const canonical = canonicalizeLibraryPath(folderPath);
  const key = libraryPathKey(canonical);
  const existing = activeScans.get(key);
  if (existing) return existing.promise;

  const controller = new AbortController();
  const scanStart = Date.now();
  const promise = (async () => {
    await acquireScanSlot(controller.signal);
    try {
      if (controller.signal.aborted) return { added: 0, updated: 0, deleted: 0 };
      return await doScanFolder(canonical, controller.signal, onProgress);
    } catch (err) {
      if (controller.signal.aborted || (err as Error)?.name === 'AbortError') {
        return { added: 0, updated: 0, deleted: 0 };
      }
      throw err;
    } finally {
      releaseScanSlot();
      perfMonitor.recordMetric('firstScan', Date.now() - scanStart);
      if (activeScans.get(key)?.controller === controller) activeScans.delete(key);
    }
  })();

  activeScans.set(key, { controller, promise });
  return promise;
}

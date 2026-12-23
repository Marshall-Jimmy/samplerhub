import { ALL_SUPPORTED_EXTENSIONS } from '../../../shared/constants/audioFormats';
import { getDatabase, getSqlite, rebuildFtsIndex } from './database';
import { parseAudioFile } from './audioParser';
import { parseMidiFile, isMidiFile } from './midiParser';
import { classifySample } from './classifier';
import { extractBPMAndKey, normalizeKeyName } from './bpmKeyParser';
import { generateWaveform, writeWaveformFile, writePeakEnvelopeFile, writePeakEnvelopeFlatFile, deleteWaveformFiles } from './waveformGenerator';
import { extractAudioFeatures, inferTagsFromFeatures, hasFfmpeg } from './audioFeatureExtractor';
import { samples, watchedFolders, classificationRules } from '../../../drizzle/schema';
import { eq } from 'drizzle-orm';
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
} from './scanFileSystem';
import { runChunkedTransaction } from './scanTransactions';
import { rustAnalyze, type RustAnalyzeResult } from './rustCore';
import { deleteSampleRows } from './sampleDeletion';

export interface FileInfo {
  path: string;
  name: string;
  size: number;
  modifiedAt: Date;
  hash: string;
}

function classifyFilesInTransactions(
  files: readonly FileInfo[],
  rules: ClassificationRule[],
  sqlite: any,
  signal: AbortSignal,
): number {
  const updateStmt = sqlite.prepare('UPDATE samples SET category_id = ? WHERE file_path = ?');
  const deleteTagsStmt = sqlite.prepare('DELETE FROM sample_categories WHERE sample_id = (SELECT id FROM samples WHERE file_path = ?)');
  const insertTagStmt = sqlite.prepare('INSERT OR IGNORE INTO sample_categories (sample_id, category_id, is_primary) VALUES ((SELECT id FROM samples WHERE file_path = ?), ?, ?)');

  return runChunkedTransaction(sqlite, files, (file) => {
    const result = classifySample(file.name, file.path, rules);
    updateStmt.run(result.primary, file.path);
    deleteTagsStmt.run(file.path);
    insertTagStmt.run(file.path, result.primary, 1);
    for (const categoryId of result.secondary) {
      insertTagStmt.run(file.path, categoryId, 0);
    }
  }, { batchSize: 500, signal });
}

// ============ 后台元数据/波形/分类处理队列 ============

// 后台队列状态
let metadataJobRunning = false;
let metadataJobQueue: FileInfo[] = [];
let metadataJobAbortController: AbortController | null = null;
let metadataJobProgress = { current: 0, total: 0, currentFile: '' };
// 已完成（含波形写入）的文件数；progress.current 始终等于它。
let metadataJobProcessed = 0;

/**
 * 获取后台元数据处理进度（供 UI 查询）
 */
export function getMetadataJobProgress(): { running: boolean; current: number; total: number; currentFile: string } {
  return { running: metadataJobRunning, ...metadataJobProgress };
}

/**
 * 取消后台元数据处理
 */
export function abortMetadataJob(): void {
  metadataJobAbortController?.abort();
}

/**
 * 将文件列表加入后台元数据处理队列
 * 如果当前没有任务在运行，自动启动
 */
export function enqueueMetadataJob(files: FileInfo[], signal?: AbortSignal): void {
  metadataJobQueue.push(...files);
  if (!metadataJobRunning) {
    processMetadataQueue(signal);
  }
}

function emitMetadataProgress(phase: string, currentFile = '', ffmpegMissing?: boolean): void {
  const payload: Record<string, unknown> = {
    current: metadataJobProgress.current,
    total: metadataJobProgress.total,
    currentFile,
    phase,
  };
  if (ffmpegMissing !== undefined) payload.ffmpegMissing = ffmpegMissing;
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send('metadata-job:progress', payload);
    }
  }
}

/**
 * 后台处理元数据队列：解析元数据、生成波形、提取特征、自动分类
 * 与扫描流程解耦，用户感知"导入完成"时文件已入库，分析在后台进行
 */
async function processMetadataQueue(parentSignal?: AbortSignal): Promise<void> {
  if (metadataJobQueue.length === 0) return;

  metadataJobRunning = true;
  metadataJobAbortController = new AbortController();
  const signal = metadataJobAbortController.signal;
  metadataJobProcessed = 0;
  metadataJobProgress = { current: 0, total: 0, currentFile: '' };

  // 合并 parent signal
  if (parentSignal?.aborted) {
    metadataJobRunning = false;
    return;
  }
  const onParentAbort = () => metadataJobAbortController?.abort();
  parentSignal?.addEventListener('abort', onParentAbort);

  try {
    while (metadataJobQueue.length > 0 && !signal.aborted) {
      // 取出一批（最多 100 个）
      const batch = metadataJobQueue.splice(0, 100);
      metadataJobProgress.total += batch.length;
      await processMetadataBatch(batch, signal);
    }

    // 所有任务完成后重建 FTS 索引
    if (!signal.aborted) {
      rebuildFtsIndex();
      scheduleEmbeddingsInBackground();
    }
  } catch (err) {
    console.error('[MetadataJob] 队列处理错误:', err);
  } finally {
    parentSignal?.removeEventListener('abort', onParentAbort);
    metadataJobRunning = false;
    metadataJobAbortController = null;
    metadataJobProgress = { current: 0, total: 0, currentFile: '' };
    metadataJobProcessed = 0;

    // 通知渲染进程后台任务完成
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send('metadata-job:complete', {});
      }
    }
  }
}

let embeddingScheduleTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * 空闲时增量生成文本 Embedding。
 * 只有模型曾经成功加载过（userData/models 下存在 ready 标记）才自动运行，
 * 避免每次导入完成后在后台静默下载 ~50MB 模型并做全量推理。
 * 第一次使用语义搜索时会按需下载模型并写标记，之后的导入才会自动补齐。
 */
function scheduleEmbeddingsInBackground(): void {
  if (process.env.SAMPLERHUB_DISABLE_AUTO_EMBEDDING === '1') return;
  void import('./embeddingModel').then(({ isEmbeddingModelCached }) => {
    if (!isEmbeddingModelCached()) return;
    if (embeddingScheduleTimer) clearTimeout(embeddingScheduleTimer);
    embeddingScheduleTimer = setTimeout(() => {
      embeddingScheduleTimer = null;
      if (metadataJobRunning) return; // 新任务进行中，等它结束时再调度
      generateEmbeddingsInBackground().catch(err => {
        console.error('[MetadataJob] Embedding 生成失败:', err);
      });
    }, 3000);
    embeddingScheduleTimer.unref?.();
  }).catch(() => { /* embedding 模块不可用时静默跳过 */ });
}

/**
 * 后台生成文本 Embedding（fire-and-forget）
 * 在元数据处理完成后自动触发，为所有缺少 embedding 的采样生成向量
 */
async function generateEmbeddingsInBackground(): Promise<void> {
  try {
    const { getTextEmbeddingSearcher } = await import('./textEmbeddingSearch');
    const searcher = getTextEmbeddingSearcher();

    // 如果模型还没加载，先初始化
    if (!searcher.ready) {
      await searcher.initialize();
    }

    const count = await searcher.generateForAllSamples((current, total) => {
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) {
          win.webContents.send('metadata-job:progress', {
            current,
            total,
            currentFile: '',
            phase: 'embedding',
          });
        }
      }
    });

    if (count > 0) {
      console.log(`[TextEmbedding] 为 ${count} 个采样生成了 embedding`);
    }
  } catch (err) {
    // embedding 生成失败不影响主流程
    console.warn('[TextEmbedding] 后台生成跳过:', err);
  }
}

/**
 * 处理一批文件的元数据。
 * 优先走 Rust 原生分析器（一次进程调用并行完成 元数据/波形/特征/BPM/Key），
 * 不可用或批次含 MIDI 时回退到原来的 JS 串行管线。
 */
async function processMetadataBatch(files: FileInfo[], signal: AbortSignal): Promise<void> {
  const baseProcessed = metadataJobProcessed;
  const containsMidi = files.some(f => isMidiFile(f.path));

  if (!containsMidi && process.env.SAMPLERHUB_DISABLE_RUST !== '1') {
    try {
      const results = await rustAnalyze(files.map(f => ({ path: f.path, name: f.name })), signal);
      if (results) {
        await applyRustMetadata(files, results, signal, baseProcessed);
        return;
      }
    } catch (err) {
      if (signal.aborted || (err as Error)?.name === 'AbortError') return;
      console.warn('[MetadataJob] Rust analyzer failed, falling back to JS pipeline:', (err as Error).message);
    }
  }

  await processMetadataBatchLegacy(files, signal, baseProcessed);
}

/**
 * Rust 分析结果落库：单事务批量 UPDATE + 受限并发写入波形文件 + 分类。
 */
async function applyRustMetadata(
  files: FileInfo[],
  results: RustAnalyzeResult[],
  signal: AbortSignal,
  baseProcessed: number,
): Promise<void> {
  const db = getDatabase();
  const sqlite = getSqlite();
  const resultByPath = new Map(results.map(r => [r.path, r]));
  const updateStmt = sqlite.prepare(
    'UPDATE samples SET duration = ?, sample_rate = ?, bit_rate = ?, channels = ?, bpm = ?, key = ?, is_corrupted = ?, tags = ?, feature_vector = ? WHERE file_path = ?'
  );
  const idStmt = sqlite.prepare('SELECT id FROM samples WHERE file_path = ?');
  const waveformJobs: Array<{ id: number; waveform: number[]; peaks?: number[] }> = [];

  const writtenCount = runChunkedTransaction(sqlite, files, (file) => {
    const analysis = resultByPath.get(file.path);
    const parsed = extractBPMAndKey(file.name);
    if (!analysis || !analysis.ok) {
      // 无法解析的文件也要落库状态，否则永远停留在 duration=0 / is_corrupted=0。
      updateStmt.run(0, 0, 0, 0, parsed.bpm, parsed.key, analysis?.corrupted ? 1 : 1, null, null, file.path);
      return;
    }

    const finalBpm = analysis.tagBpm ?? parsed.bpm ?? analysis.bpm ?? null;
    // 标签里的调性写法五花八门（Am / A minor / C），统一归一化成 Amin / Cmaj。
    const finalKey = normalizeKeyName(analysis.tagKey) ?? parsed.key ?? analysis.key ?? null;

    let inferredTags: string | null = null;
    let featureVectorJson: string | null = null;
    if (analysis.features) {
      const tags = inferTagsFromFeatures(analysis.features as any);
      if (tags.length > 0) inferredTags = tags.join(',');
      featureVectorJson = JSON.stringify(analysis.features.featureVector);
    }

    updateStmt.run(
      analysis.duration,
      analysis.sampleRate,
      analysis.bitRate,
      analysis.channels,
      finalBpm,
      finalKey,
      analysis.corrupted ? 1 : 0,
      inferredTags,
      featureVectorJson,
      file.path,
    );

    if (analysis.waveform && analysis.waveform.length > 0) {
      const row = idStmt.get(file.path) as { id: number } | undefined;
      if (row) {
        waveformJobs.push({ id: row.id, waveform: analysis.waveform, peaks: analysis.peaks });
      }
    }
  }, { batchSize: 200, signal });

  // 波形文件写入：16 并发，避免 100 个文件串行 await。
  const WRITE_CONCURRENCY = 16;
  for (let i = 0; i < waveformJobs.length; i += WRITE_CONCURRENCY) {
    if (signal.aborted) break;
    await Promise.all(waveformJobs.slice(i, i + WRITE_CONCURRENCY).map(async (job) => {
      try {
        await writeWaveformFile(job.id, job.waveform);
        if (job.peaks && job.peaks.length > 0) {
          await writePeakEnvelopeFlatFile(job.id, job.peaks);
        }
      } catch (err) {
        console.warn(`[MetadataJob] Failed to write waveform for sample ${job.id}:`, err);
      }
    }));
  }

  metadataJobProcessed = baseProcessed + (signal.aborted ? writtenCount : files.length);
  metadataJobProgress.current = metadataJobProcessed;
  metadataJobProgress.currentFile = '';
  emitMetadataProgress('classifying');

  if (!signal.aborted) {
    const rules = await db.select().from(classificationRules) as ClassificationRule[];
    classifyFilesInTransactions(files, rules, sqlite, signal);
  }
}

/**
 * 旧 JS 管线（回退路径）：预读 → 解析元数据 → essentia/波形/特征 → 逐条更新。
 */
async function processMetadataBatchLegacy(
  files: FileInfo[],
  signal: AbortSignal,
  baseProcessed: number,
): Promise<void> {
  const db = getDatabase();
  const sqlite = getSqlite();
  const fileIO = getFileIOService();

  // 检测 ffmpeg 可用性
  let ffmpegMissing = false;
  try {
    if (!hasFfmpeg()) ffmpegMissing = true;
  } catch {}

  // 1. 批量预读所有文件到缓存（并发 8）
  const filePaths = files.map(f => f.path);
  await fileIO.preloadFiles(filePaths);

  // 2. 并行解析元数据（传入 Buffer）
  const metadataMap = await parseMetadataParallel(files, 8, signal, (cur, _tot, fileName) => {
    metadataJobProgress.current = baseProcessed + cur;
    metadataJobProgress.currentFile = fileName;
    emitMetadataProgress('parsing', fileName, ffmpegMissing);
  });

  // 构建 Map 用于 O(1) 查找
  const fileMap = new Map(files.map(f => [f.path, f]));

  // 逐个处理：更新元数据 + 波形 + 特征 + 分类
  let processedInBatch = 0;
  for (const [filePath, metadata] of metadataMap) {
    if (signal.aborted) break;

    const fileInfo = fileMap.get(filePath);
    const fileNameParsed = fileInfo ? extractBPMAndKey(fileInfo.name) : { bpm: null, key: null };

    let finalBpm = metadata.bpm ?? fileNameParsed.bpm;
    let finalKey = normalizeKeyName(metadata.key) ?? fileNameParsed.key;

    // 从缓存获取 Buffer（已经预读了）
    const buffer = await fileIO.readFile(filePath);

    // essentia fallback（10秒超时）
    if ((!finalBpm || !finalKey) && !metadata.isMidi) {
      try {
        const analysis = await Promise.race([
          analyzeAudioFile(buffer, metadata.sampleRate || undefined),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error('essentia timeout')), 10_000)
          ),
        ]);
        if (!finalBpm && analysis.bpm !== null) finalBpm = analysis.bpm;
        if (!finalKey && analysis.key !== null) finalKey = analysis.key;
      } catch { /* skip */ }
    }

    if (metadata.isMidi) {
      const midiMeta = metadata.midiMeta;
      await db.update(samples)
        .set({
          fileType: 'midi',
          duration: metadata.duration,
          sampleRate: 0,
          bitRate: 0,
          channels: 0,
          bpm: finalBpm,
          key: finalKey,
          isCorrupted: metadata.duration === 0,
          midiTrackCount: midiMeta?.trackCount ?? null,
          midiNoteCount: midiMeta?.noteCount ?? null,
          midiInstruments: midiMeta?.instruments?.length ? JSON.stringify(midiMeta.instruments) : null,
          midiTimeSignature: midiMeta?.timeSignature ?? null,
        })
        .where(eq(samples.filePath, filePath));
    } else {
      const isCorrupted = metadata.duration === 0 && metadata.sampleRate === 0;

      // 波形生成（15秒超时）
      try {
        const result = await Promise.race([
          generateWaveform(buffer),
          new Promise<null>((_, reject) =>
            setTimeout(() => reject(new Error('waveform timeout')), 15_000)
          ),
        ]);
        if (result) {
          const row = sqlite.prepare('SELECT id FROM samples WHERE file_path = ?').get(filePath) as { id: number } | undefined;
          if (row) {
            await writeWaveformFile(row.id, result.waveform);
            if (result.peaks.length > 0) {
              await writePeakEnvelopeFile(row.id, result.peaks);
            }
          }
        }
      } catch { /* skip */ }

      // 频谱特征提取（15秒超时）
      let inferredTags: string | null = null;
      let featureVectorJson: string | null = null;
      try {
        const features = await Promise.race([
          Promise.resolve(extractAudioFeatures(buffer)),
          new Promise<null>((_, reject) =>
            setTimeout(() => reject(new Error('feature extraction timeout')), 15_000)
          ),
        ]);
        if (features) {
          const tags = inferTagsFromFeatures(features);
          if (tags.length > 0) inferredTags = tags.join(',');
          featureVectorJson = JSON.stringify(features.featureVector);
        }
      } catch { /* skip */ }

      await db.update(samples)
        .set({
          duration: metadata.duration,
          sampleRate: metadata.sampleRate,
          bitRate: metadata.bitRate,
          channels: metadata.channels,
          bpm: finalBpm,
          key: finalKey,
          isCorrupted,
          tags: inferredTags,
          featureVector: featureVectorJson,
        })
        .where(eq(samples.filePath, filePath));
    }

    // 通知 UI 单个文件分析完成
    processedInBatch++;
    metadataJobProcessed = baseProcessed + processedInBatch;
    metadataJobProgress.current = metadataJobProcessed;
    emitMetadataProgress('classifying');
  }

  metadataJobProcessed = baseProcessed + files.length;
  metadataJobProgress.current = metadataJobProcessed;
  metadataJobProgress.currentFile = '';

  // 自动分类（支持多标签）
  if (!signal.aborted) {
    const rules = await db.select().from(classificationRules) as ClassificationRule[];
    classifyFilesInTransactions(files, rules, sqlite, signal);
  }
}

// ============ 扫描器 ============

var scanQueue: Promise<void> = Promise.resolve();

// 当前正在扫描的 AbortController
var currentAbortController: AbortController | null = null;

export function abortScan(): void {
  currentAbortController?.abort();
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
    console.error(`[Scan] Failed to collect audio files from "${dir}":`, error);
    throw error;
  }
}

// 并行解析元数据（限制并发数）
async function parseMetadataParallel(
  files: FileInfo[],
  concurrency: number,
  signal: AbortSignal,
  onProgress?: (current: number, total: number, fileName: string) => void
): Promise<Map<string, { duration: number; sampleRate: number; bitRate: number; channels: number; bpm: number | null; key: string | null; isMidi?: boolean; midiMeta?: any }>> {
  const results = new Map<string, { duration: number; sampleRate: number; bitRate: number; channels: number; bpm: number | null; key: string | null; isMidi?: boolean; midiMeta?: any }>();
  const fileIO = getFileIOService();
  let completed = 0;

  // 分批处理
  for (let i = 0; i < files.length; i += concurrency) {
    if (signal.aborted) break;
    const batch = files.slice(i, i + concurrency);
    const parsed = await Promise.all(
      batch.map(async (file) => {
        try {
          // 从缓存获取 Buffer（已预读）
          const buffer = await fileIO.readFile(file.path);

          if (isMidiFile(file.path)) {
            const midiMeta = await Promise.race([
              parseMidiFile(buffer),
              new Promise<never>((_, reject) =>
                setTimeout(() => reject(new Error('Parse timeout')), 15000) // 15秒超时
              )
            ]);
            return {
              path: file.path,
              name: file.name,
              metadata: {
                duration: midiMeta.duration,
                sampleRate: 0,
                bitRate: 0,
                channels: 0,
                bpm: midiMeta.bpm,
                key: midiMeta.key,
              },
              isMidi: true,
              midiMeta,
            };
          }
          const metadata = await Promise.race([
            parseAudioFile(buffer),
            new Promise<never>((_, reject) =>
              setTimeout(() => reject(new Error('Parse timeout')), 15000) // 15秒超时
            )
          ]);
          return { path: file.path, name: file.name, metadata, isMidi: false, midiMeta: null };
        } catch {
          return { path: file.path, name: file.name, metadata: { duration: 0, sampleRate: 0, bitRate: 0, channels: 0, bpm: null, key: null }, isMidi: false, midiMeta: null };
        }
      })
    );

    for (const { path, name, metadata, isMidi, midiMeta } of parsed) {
      // Keep zero-duration entries too: processMetadataBatch needs them to
      // mark corrupt files (is_corrupted = 1). Dropping them silently left
      // unreadable files stuck at duration=0/is_corrupted=0 forever.
      results.set(path, { ...metadata, isMidi, midiMeta });
      completed++;
      onProgress?.(completed, files.length, name);
    }
  }

  return results;
}

async function doScanFolder(
  folderPath: string,
  signal: AbortSignal,
  onProgress?: (progress: ScanProgress) => void
): Promise<{ added: number; updated: number; deleted: number }> {
  const db = getDatabase();
  const sqlite = getSqlite();
  sqlite.exec('PRAGMA busy_timeout = 5000'); // 5秒超时，避免永久阻塞
  const canonicalFolderPath = canonicalizeLibraryPath(folderPath);

  onProgress?.({ current: 0, total: 0, currentFile: '', phase: 'scanning' });

  // 1. Collect files
  const files = await collectAudioFiles(canonicalFolderPath, signal);
  if (signal.aborted) {
    onProgress?.({ current: 0, total: 0, currentFile: '', phase: 'complete' });
    return { added: 0, updated: 0, deleted: 0 };
  }

  // 2. Get existing records for descendants of this exact root. Including
  // the native path separator in the range prevents `Samples-Backup` from
  // being mistaken for a child of `Samples`.
  const pathRange = getDescendantPathRange(canonicalFolderPath);
  const existingRows = sqlite.prepare(
    'SELECT id, file_path, file_hash, file_size, modified_at FROM samples WHERE file_path >= ? AND file_path < ?'
  ).all(pathRange.start, pathRange.end) as Array<{
    id: number;
    file_path: string;
    file_hash: string;
    file_size: number;
    modified_at: number | null;
  }>;

  // 3. Compute diff using canonical, platform-aware comparison keys. The
  // root check inside diffScannedFiles is a second guard against sibling
  // deletion if a future query accidentally widens this result set.
  const { toAdd, toUpdate, toDelete } = diffScannedFiles(
    canonicalFolderPath,
    files,
    existingRows.map((row) => ({
      id: row.id,
      filePath: row.file_path,
      fileHash: row.file_hash,
      fileSize: row.file_size,
      modifiedAt: row.modified_at,
    })),
  );

  const total = toAdd.length + toUpdate.length + toDelete.length;
  let current = 0;

  // 4. 批量插入新文件（使用事务 + 更大批次提升性能）
  onProgress?.({ current, total, currentFile: '', phase: 'parsing' });

  if (toAdd.length > 0) {
    const BATCH_SIZE = 500;
    for (let i = 0; i < toAdd.length; i += BATCH_SIZE) {
      if (signal.aborted) break;
      const batch = toAdd.slice(i, i + BATCH_SIZE);

      sqlite.exec('BEGIN TRANSACTION');
      try {
        const stmt = sqlite.prepare(
          'INSERT INTO samples (file_path, file_name, file_size, file_hash, file_type, created_at, modified_at, duration, sample_rate, bit_rate, channels) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
        );
        for (const f of batch) {
          const isMidi = f.name.toLowerCase().endsWith('.mid') || f.name.toLowerCase().endsWith('.midi');
          stmt.run(
            f.path,
            f.name,
            f.size,
            f.hash,
            isMidi ? 'midi' : 'audio',
            dateToDatabaseTimestamp(f.modifiedAt),
            dateToDatabaseTimestamp(f.modifiedAt),
            0,  // duration
            0,  // sample_rate
            0,  // bit_rate
            0   // channels
          );
        }
        sqlite.exec('COMMIT');
      } catch (err) {
        sqlite.exec('ROLLBACK');
        console.error('[Scan] Insert transaction failed:', err);
        throw err;
      }

      current += batch.length;
      onProgress?.({ current, total, currentFile: batch[batch.length - 1].name, phase: 'parsing' });
    }
  }

  // 5. 批量更新（分批处理，避免单个超大事务）
  if (toUpdate.length > 0) {
    const UPDATE_BATCH_SIZE = 500;
    for (let i = 0; i < toUpdate.length; i += UPDATE_BATCH_SIZE) {
      if (signal.aborted) break;
      const batch = toUpdate.slice(i, i + UPDATE_BATCH_SIZE);

      sqlite.exec('BEGIN TRANSACTION');
      try {
        const stmt = sqlite.prepare(
          'UPDATE samples SET file_size = ?, file_hash = ?, modified_at = ? WHERE file_path = ?'
        );
        for (const file of batch) {
          stmt.run(file.size, file.hash, dateToDatabaseTimestamp(file.modifiedAt), file.path);
        }
        sqlite.exec('COMMIT');
      } catch (err) {
        sqlite.exec('ROLLBACK');
        console.error('[Scan] Update transaction failed:', err);
        throw err;
      }

      current += batch.length;
      // 每100个文件或最后一个批次时发送进度
      if (current % 100 < UPDATE_BATCH_SIZE || i + UPDATE_BATCH_SIZE >= toUpdate.length) {
        onProgress?.({ current, total, currentFile: batch[batch.length - 1].name, phase: 'parsing' });
      }
    }
  }

  // 6. 批量删除（统一删除所有关联表 + 分块避免 SQLite 变量上限，并清理波形缓存文件）
  if (toDelete.length > 0 && !signal.aborted) {
    deleteSampleRows(sqlite, toDelete);
    await Promise.all(toDelete.map((id) => deleteWaveformFiles(id)));
    current += toDelete.length;
  }

  // 7. Update scan time
  await db.update(watchedFolders)
    .set({ lastScanAt: new Date() })
    .where(eq(watchedFolders.path, folderPath));

  // 8. 将新增文件加入后台元数据处理队列（fire-and-forget）
  // 用户感知"导入完成"= 文件已入库，元数据/波形/BPM/分类在后台异步处理
  if ((toAdd.length > 0 || toUpdate.length > 0) && !signal.aborted) {
    // The directory scan is already durable at this point. Metadata has its
    // own cancellation lifecycle and must not be aborted when the scan
    // controller is released or reused. Updated files are re-analysed as well:
    // their content changed (size/mtime), so stale duration/BPM/waveform must
    // not survive an in-place edit.
    enqueueMetadataJob([...toAdd, ...toUpdate]);
  }

  // 8b. 对更新的文件也重新执行分类（支持多标签）
  if (toUpdate.length > 0 && !signal.aborted) {
    try {
      const rules = await db.select().from(classificationRules) as ClassificationRule[];
      classifyFilesInTransactions(toUpdate, rules, sqlite, signal);
    } catch (classifyErr) {
      console.error('[Scan] Re-classify updated files failed:', classifyErr);
    }
  }

  // 删除的文件也需要重建 FTS（如果没有新增文件的话）
  if (toDelete.length > 0 && toAdd.length === 0 && !signal.aborted) {
    rebuildFtsIndex();
  }

  onProgress?.({ current: total, total, currentFile: '', phase: 'complete' });

  // 通知模组系统扫描完成
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send('mod:scan:complete', {
        folderPath,
        added: toAdd.length,
        updated: toUpdate.length,
        deleted: toDelete.length,
      });
    }
  }

  return { added: toAdd.length, updated: toUpdate.length, deleted: toDelete.length };
}

export async function scanFolder(
  folderPath: string,
  onProgress?: (progress: ScanProgress) => void
): Promise<{ added: number; updated: number; deleted: number }> {
  const scanStart = Date.now();
  const currentScan = scanQueue.then(async () => {
    const abortController = new AbortController();
    currentAbortController = abortController;
    try {
      const result = await doScanFolder(folderPath, abortController.signal, onProgress);
      perfMonitor.recordMetric('firstScan', Date.now() - scanStart);
      return result;
    } finally {
      if (currentAbortController === abortController) {
        currentAbortController = null;
      }
    }
  });
  scanQueue = currentScan.then(() => {}).catch(() => {});
  return currentScan;
}

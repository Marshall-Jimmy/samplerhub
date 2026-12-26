import { ipcMain } from 'electron';
import log from 'electron-log';
import { IPC_CHANNELS } from '../../../shared/types/ipc.types';
import { getDatabase, getSqlite, initDatabase } from './database';

import { sql } from 'drizzle-orm';
import { samples } from '../../../drizzle/schema';
import { registerAnalysisIpcHandlers } from './ipcAnalysis';
import { registerPitchAiHandlers } from './ipcPitchAi';
import type { IpcContext } from './ipcTypes';
import { registerSamplesHandlers } from './ipcSamples';
import { registerFoldersHandlers } from './ipcFolders';
import { registerTagsHandlers } from './ipcTags';
import { registerClassificationHandlers } from './ipcClassification';
import { registerPlaylistHandlers } from './ipcPlaylists';
import { registerAudioHandlers } from './ipcAudio';
import { registerImportExportHandlers } from './ipcImportExport';
import { registerBackupConfigHandlers } from './ipcBackupConfig';
import { registerModHostHandlers } from './modHost';
import { registerStacksHandlers } from './ipcStacks';
import { registerSecretsHandlers } from './ipcSecrets';
import { perfMonitor } from './performanceMonitor';

// JSON 子查询解码器：列表接口用一条 SQL 带出用户标签数组与分类对象，
// 避免 N+1 查询，也修复了前后端数据契约错位（前端 Sample.tags 期望 Tag[]，
// 而 samples.tags 列实际是逗号分隔的“频谱推断标签”字符串）。
const parseJsonArray = {
  mapFromDriverValue(value: unknown): any[] {
    if (Array.isArray(value)) return value;
    if (typeof value !== 'string' || value.length === 0) return [];
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  },
};

const parseJsonObjectOrNull = {
  mapFromDriverValue(value: unknown): any | null {
    if (value == null) return null;
    if (typeof value === 'object') return value;
    if (typeof value !== 'string') return null;
    try {
      return JSON.parse(value);
    } catch {
      return null;
    }
  },
};

export async function registerIpcHandlers(): Promise<void> {
  await initDatabase();

  // 文件监控延迟到 index.ts 中启动（避免与初始化同时执行）
  // startWatchingAllFolders() 在 index.ts 的 app.whenReady() 后 15 秒调用

  const db = getDatabase();
  const sqlite = getSqlite();

  // 轻量字段列表（排除 waveformData blob，加速大量数据加载）
  const sampleListFields = {
    id: samples.id,
    filePath: samples.filePath,
    fileName: samples.fileName,
    fileSize: samples.fileSize,
    fileHash: samples.fileHash,
    fileType: samples.fileType,
    createdAt: samples.createdAt,
    modifiedAt: samples.modifiedAt,
    duration: samples.duration,
    sampleRate: samples.sampleRate,
    bitRate: samples.bitRate,
    channels: samples.channels,
    bpm: samples.bpm,
    key: samples.key,
    categoryId: samples.categoryId,
    isFavorite: samples.isFavorite,
    isCorrupted: samples.isCorrupted,
    playCount: samples.playCount,
    lastPlayedAt: samples.lastPlayedAt,
    indexedAt: samples.indexedAt,
    midiTrackCount: samples.midiTrackCount,
    midiNoteCount: samples.midiNoteCount,
    midiInstruments: samples.midiInstruments,
    midiTimeSignature: samples.midiTimeSignature,
    // 频谱推断标签（逗号分隔字符串），对应前端 Sample.inferredTags
    inferredTags: samples.tags,
    // 用户自定义标签（Tag[]），来自 sample_tags 关联表
    tags: sql`COALESCE((SELECT json_group_array(json_object('id', t.id, 'name', t.name, 'color', t.color)) FROM sample_tags st JOIN tags t ON t.id = st.tag_id WHERE st.sample_id = ${samples.id}), '[]')`.mapWith(parseJsonArray),
    // 分类对象（Category | null），避免列表每行再查一次
    category: sql`(SELECT json_object('id', c.id, 'name', c.name, 'parentId', c.parent_id, 'isSystem', c.is_system, 'sortOrder', c.sort_order) FROM categories c WHERE c.id = ${samples.categoryId})`.mapWith(parseJsonObjectOrNull),
  };

  const ctx: IpcContext = { db, sqlite, sampleListFields };

  ipcMain.handle('perf:getMetrics', () => {
    const sampleCount = sqlite.prepare('SELECT COUNT(*) FROM samples').pluck().get() as number;
    return {
      success: true,
      data: {
        startupTime: perfMonitor.getStartupTime(),
        memory: perfMonitor.getMemoryUsage(),
        databaseSize: perfMonitor.getDatabaseSize(),
        sampleCount,
        metrics: perfMonitor.getMetrics(),
      },
    };
  });
  ipcMain.on('perf:metric', (_event, payload: unknown) => {
    if (!payload || typeof payload !== 'object') return;
    const { name, value } = payload as { name?: unknown; value?: unknown };
    if (typeof name !== 'string' || name.length === 0 || name.length > 64) return;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return;
    perfMonitor.recordMetric(`renderer:${name}`, value);
  });

  // 渲染进程全局错误上报（App.tsx / ErrorBoundary）落盘到主日志，避免静默丢失。
  ipcMain.on('error:report', (_event, payload: unknown) => {
    if (!payload || typeof payload !== 'object') return;
    const p = payload as Record<string, unknown>;
    const clip = (value: unknown, max: number): string => (typeof value === 'string' ? value.slice(0, max) : '');
    const line = Number(p.lineno);
    const col = Number(p.colno);
    log.error('[RendererError]', JSON.stringify({
      source: clip(p.source, 60),
      message: clip(p.message, 1000),
      stack: clip(p.stack, 4000),
      filename: clip(p.filename, 300),
      line: Number.isFinite(line) ? line : undefined,
      col: Number.isFinite(col) ? col : undefined,
      timestamp: clip(p.timestamp, 40),
    }));
  });

  // Register all handler modules
  registerSamplesHandlers(ctx);
  registerFoldersHandlers(ctx);
  registerTagsHandlers(ctx);
  registerClassificationHandlers(ctx);
  registerPlaylistHandlers(ctx);
  registerAudioHandlers(ctx);
  registerImportExportHandlers(ctx);
  registerBackupConfigHandlers(ctx);
  registerModHostHandlers(ctx);
  registerAnalysisIpcHandlers();
  registerPitchAiHandlers();
  registerStacksHandlers();
  registerSecretsHandlers();
}

// Re-export window handlers for main entry
export { registerWindowHandlers, setToolWindowsMap, setWindowCreators } from './ipcWindow';

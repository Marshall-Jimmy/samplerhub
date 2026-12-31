import { logger } from './logger';
import { ipcMain, dialog, BrowserWindow, shell, nativeImage } from 'electron';
import { IPC_CHANNELS } from '../../../shared/types/ipc.types';
import type { IpcContext } from './ipcTypes';
import { samples } from '../../../drizzle/schema';
import { inArray } from 'drizzle-orm';
import fs from 'node:fs';
import path from 'node:path';
import { createZipBuffer } from './ipcUtils';
import { generateRenameSuggestions } from './smartRenamer';
import { searchLotsofsounds, searchFreesound, searchSnddev, searchPixabay, isSpliceApiUrl, getSnddevCategories, downloadOnlineSample, cachePreviewAudio } from './onlineSampleApi';
import { searchSpliceDirect, fetchSpliceDirectWaveform, prepareSpliceDirectPreview, exportSpliceDirectSample, fetchSpliceAutocomplete, isSpliceDirectUrl } from './splicerrChannel';
import { prepareOnlineDragFile, resolveDragToken } from './onlineDragExport';
import { acceptChannelAgreement, getChannelAgreementStatus, hasAcceptedChannelAgreement, revokeChannelAgreement } from './onlineChannelAgreements';
import { validateArray, validateString, validatePositiveInt } from './ipcValidation';
import { scanFolder as doScan } from './fileScanner';
import { generateBatchRename } from './namingEngine';
import { exportToEngine } from './engineExporter';
import type { ExportEngine } from './engineExporter';
import { runQACheck, getQASummary, QA_RULES } from './deliveryChecker';
import {
  buildNativeDragFileFields,
  parseDragStartPayload,
  validateDragSampleRows,
  type DragSampleRow,
} from './nativeDrag';
import { runTrackedNativeDrag, setInternalDragBroadcaster } from './internalDragState';
import { findExistingSampleByPathOrName, findDuplicateSampleByHash, applyImportedSampleMetadata } from './onlineImportDedup';
import { deleteSampleRows } from './sampleDeletion';

const FALLBACK_DRAG_ICON_DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAACXBIWXMAAAsTAAALEwEAmpwYAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAACTSURBVHgBpZKBCYAgEEV/TeAIjuIIbdQIuUGt0CS1gW1iZ2jIVaTnhw+Cvs8/OYDJA4Y8kR3ZR2/kmazxJbpUEfQ/Dm/UG7wVwHkjlQdMFfDdJMFaACebnjJGyDWgcnZu1/lrCrl6NCoEHJBrDwEr5NrT6ko/UV8xdLAC2N49mlc5CylpYh8wCwqrvbBGLoKGvz8Bfq0QPWEUo/EAAAAASUVORK5CYII=';
const approvedDownloadDirectories = new Set<string>();
const DOWNLOAD_AUDIO_EXTENSIONS = new Set(['.wav', '.mp3', '.flac', '.aif', '.aiff', '.ogg', '.m4a']);

function comparablePath(value: string): string {
  const resolved = path.resolve(value);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isWithinDirectory(candidate: string, directory: string): boolean {
  const relative = path.relative(comparablePath(directory), comparablePath(candidate));
  return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
}

function createDragIcon(): Electron.NativeImage | null {
  const iconCandidates = [
    process.env.VITE_PUBLIC ? path.join(process.env.VITE_PUBLIC, 'appIcon_256.png') : '',
    path.join(process.resourcesPath, 'icon.png'),
  ].filter(Boolean);

  for (const iconPath of iconCandidates) {
    try {
      const icon = nativeImage.createFromPath(iconPath);
      if (!icon.isEmpty()) return icon.resize({ width: 32, height: 32 });
    } catch {
      // Fall through to the embedded icon.
    }
  }

  try {
    const fallback = nativeImage.createFromDataURL(FALLBACK_DRAG_ICON_DATA_URL);
    return fallback.isEmpty() ? null : fallback;
  } catch {
    return null;
  }
}

export function registerImportExportHandlers(ctx: IpcContext): void {
  const { db, sqlite } = ctx;

  // 将内部原生拖拽的开始/结束广播到所有窗口（库窗口、独立打击垫窗口、音序器窗口等）
  setInternalDragBroadcaster((payload) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        try { win.webContents.send('internal-drag:state', payload); } catch { /* noop */ }
      }
    }
  });

  // 导出 JSON
  ipcMain.handle(IPC_CHANNELS.EXPORT_SAMPLES_JSON, async (_event, data: { ids?: number[] }) => {
    try {
      const query = data.ids && data.ids.length > 0
        ? db.select().from(samples).where(inArray(samples.id, data.ids))
        : db.select().from(samples);
      const result = await query;
      const exportData = result.map((s: typeof result[0]) => ({
        fileName: s.fileName,
        filePath: s.filePath,
        fileSize: s.fileSize,
        duration: s.duration,
        bpm: s.bpm,
        key: s.key,
        sampleRate: s.sampleRate,
        bitRate: s.bitRate,
        channels: s.channels,
        categoryId: s.categoryId,
        isFavorite: s.isFavorite,
      }));
      return { success: true, data: exportData };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // 导出 CSV
  ipcMain.handle(IPC_CHANNELS.EXPORT_SAMPLES_CSV, async (_event, data: { ids?: number[] }) => {
    try {
      const query = data.ids && data.ids.length > 0
        ? db.select().from(samples).where(inArray(samples.id, data.ids))
        : db.select().from(samples);
      const result = await query;
      const headers = ['文件名', '路径', '大小', '时长', 'BPM', 'Key', '采样率', '比特率', '声道', '分类ID', '收藏'];
      const rows = result.map((s: typeof result[0]) => [
        s.fileName, s.filePath, s.fileSize, s.duration,
        s.bpm ?? '', s.key ?? '', s.sampleRate, s.bitRate,
        s.channels, s.categoryId ?? '', s.isFavorite ? '是' : '否'
      ]);
      const csv = [headers.join(','), ...rows.map((r: (string | number | null | boolean)[]) => r.map((v: string | number | null | boolean) => `"${String(v).replace(/"/g, '""')}"`).join(','))].join('\n');
      return { success: true, data: csv };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // DAW 拖拽：renderer 只发送 sample ID，路径始终由主进程从数据库解析。
  // startDrag 必须在 dragstart 对应的 IPC 回调中立即调用，不能延迟到后续任务。
  ipcMain.on('drag:start', (event, payload: unknown) => {
    try {
      const { sampleIds } = parseDragStartPayload(payload);
      const placeholders = sampleIds.map(() => '?').join(',');
      const rows = sqlite.prepare(`
        SELECT id, file_path AS filePath, file_type AS fileType
        FROM samples
        WHERE id IN (${placeholders})
      `).all(...sampleIds) as DragSampleRow[];
      const filePaths = validateDragSampleRows(sampleIds, rows);
      const dragIcon = createDragIcon();
      if (!dragIcon) {
        throw new Error('Unable to create a non-empty native drag icon');
      }
      if (event.sender.isDestroyed()) return;

      runTrackedNativeDrag(filePaths, 'library', () => {
        event.sender.startDrag({
          ...buildNativeDragFileFields(filePaths),
          icon: dragIcon,
        });
      });
      logger.info(`[NativeDrag] startDrag(local): count=${filePaths.length} first=${path.basename(filePaths[0] || '')}`);
    } catch (error) {
      logger.error('Native sample drag failed:', error);
    }
  });

  // 在线采样原生拖入 DAW：渲染层只传主进程签发的 token，路径从不暴露给渲染层校验逻辑。
  // 必须在 dragstart 同一同步回合调用（通过 ipcRenderer.send -> ipcMain.on）。
  ipcMain.on('drag:start-prepared', (event, payload: unknown) => {
    try {
      const p = payload as { token?: unknown; tokens?: unknown } | null;
      const rawTokens: unknown[] = Array.isArray(p?.tokens) ? p!.tokens as unknown[] : [p?.token];
      if (rawTokens.length === 0 || rawTokens.length > 50) {
        logger.warn('[NativeDrag] drag:start-prepared invalid token count');
        return;
      }
      const filePaths: string[] = [];
      for (const t of rawTokens) {
        const resolved = resolveDragToken(t);
        if (!resolved) {
          logger.warn('[NativeDrag] drag:start-prepared invalid or missing file for token');
          return;
        }
        if (!filePaths.includes(resolved)) filePaths.push(resolved);
      }
      const dragIcon = createDragIcon();
      if (!dragIcon) throw new Error('Unable to create native drag icon');
      if (event.sender.isDestroyed()) return;
      const fields = filePaths.length === 1 ? { file: filePaths[0] } : buildNativeDragFileFields(filePaths);
      runTrackedNativeDrag(filePaths, 'prepared', () => {
        event.sender.startDrag({
          ...fields,
          icon: dragIcon,
        });
      });
      logger.info(filePaths.length === 1
        ? `[NativeDrag] startDrag(online-prepared): file=${filePaths[0]}`
        : `[NativeDrag] startDrag(online-prepared): file=${filePaths[0]} count=${filePaths.length}`);
    } catch (error) {
      logger.error('Online prepared drag failed:', error);
    }
  });

  // 在文件管理器中显示文件
  ipcMain.on('show-item-in-folder', (_event, data: { filePath: string }) => {
    if (data.filePath && fs.existsSync(data.filePath)) {
      shell.showItemInFolder(data.filePath);
    }
  });

  // ===== 智能重命名 =====
  ipcMain.handle(IPC_CHANNELS.GET_RENAME_SUGGESTIONS, async (_event, data: { sampleIds: number[] }) => {
    try {
      const placeholders = data.sampleIds.map(() => '?').join(',');
      const rows = sqlite.prepare(`
        SELECT s.id, s.file_name, s.file_path, s.bpm, s.key, c.name as category,
               GROUP_CONCAT(t.name) as tags
        FROM samples s
        LEFT JOIN categories c ON s.category_id = c.id
        LEFT JOIN sample_tags st ON s.id = st.sample_id
        LEFT JOIN tags t ON st.tag_id = t.id
        WHERE s.id IN (${placeholders})
        GROUP BY s.id
      `).all(...data.sampleIds);

      const suggestions = generateRenameSuggestions(rows.map((r: any) => ({
        fileName: r.file_name,
        category: r.category,
        bpm: r.bpm,
        key: r.key,
        tags: r.tags ? r.tags.split(',') : [],
      })));

      return { success: true, data: suggestions };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  ipcMain.handle(IPC_CHANNELS.APPLY_RENAME, async (_event, data: { sampleId: number; newName: string }) => {
    try {
      const sampleId = validatePositiveInt(data?.sampleId, 'sampleId');
      const newName = validateString(data?.newName, 'newName');
      // Prevent path traversal in new filename
      if (
        newName === '.' ||
        newName === '..' ||
        /[\x00-\x1f<>:"/\\|?*]/.test(newName) ||
        newName.endsWith('.') ||
        newName.endsWith(' ')
      ) {
        return { success: false, error: 'Invalid filename: must not contain path separators' };
      }
      const row = sqlite.prepare('SELECT file_path, file_name FROM samples WHERE id = ?').get(sampleId) as { file_path: string; file_name: string } | undefined;
      if (!row) return { success: false, error: 'Sample not found' };

      const dir = path.dirname(row.file_path);
      const newPath = path.join(dir, newName);

      // 检查目标文件是否已存在
      if (fs.existsSync(newPath) && newPath !== row.file_path) {
        return { success: false, error: 'File already exists' };
      }

      // 重命名文件
      fs.renameSync(row.file_path, newPath);

      // 更新数据库；失败时补偿性恢复文件名，避免磁盘和数据库永久脱节。
      try {
        sqlite.prepare('UPDATE samples SET file_path = ?, file_name = ? WHERE id = ?').run(newPath, newName, sampleId);
      } catch (databaseError) {
        try {
          fs.renameSync(newPath, row.file_path);
        } catch (rollbackError) {
          throw new Error(
            `Database rename failed and file rollback also failed: ${(databaseError as Error).message}; ${(rollbackError as Error).message}`,
          );
        }
        throw databaseError;
      }

      return { success: true, data: { newPath } };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // ===== 采样分享 - 打包采样+元数据导出 =====
  ipcMain.handle(IPC_CHANNELS.EXPORT_SAMPLES_PACKAGE, async (_event, data: { sampleIds: number[] }) => {
    try {
      const sampleIds = validateArray<number>(data?.sampleIds, 'sampleIds', (item) => validatePositiveInt(item));
      if (sampleIds.length === 0) {
        return { success: false, error: 'No samples selected' };
      }

      // 查询采样数据
      const placeholders = sampleIds.map(() => '?').join(',');
      const rows = sqlite.prepare(`
        SELECT s.*, c.name as category_name,
               GROUP_CONCAT(t.name) as tag_names
        FROM samples s
        LEFT JOIN categories c ON s.category_id = c.id
        LEFT JOIN sample_tags st ON s.id = st.sample_id
        LEFT JOIN tags t ON st.tag_id = t.id
        WHERE s.id IN (${placeholders})
        GROUP BY s.id
      `).all(...sampleIds) as any[];

      if (rows.length === 0) {
        return { success: false, error: 'No samples found' };
      }

      // 选择保存路径
      const saveResult = await dialog.showSaveDialog(BrowserWindow.getFocusedWindow()!, {
        title: '导出采样包',
        defaultPath: `samplerhub-export-${Date.now()}.zip`,
        filters: [{ name: 'ZIP 压缩包', extensions: ['zip'] }],
      });

      if (!saveResult.filePath) {
        return { success: true, data: null };
      }

      // 构建元数据 JSON
      const metadata = rows.map(r => ({
        fileName: r.file_name,
        category: r.category_name,
        bpm: r.bpm,
        key: r.key,
        duration: r.duration,
        sampleRate: r.sample_rate,
        bitRate: r.bit_rate,
        tags: r.tag_names ? r.tag_names.split(',') : [],
        isFavorite: !!r.is_favorite,
      }));

      // 创建简易 ZIP 文件（使用 Store 方式，不压缩音频文件本身）
      // ZIP 格式：Local File Header + File Data + Central Directory + End of Central Directory
      const entries: { name: string; data: Buffer; compressed: boolean }[] = [];

      // 添加元数据文件
      entries.push({
        name: 'metadata.json',
        data: Buffer.from(JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), samples: metadata }, null, 2)),
        compressed: true,
      });

      // 添加音频文件
      for (const row of rows) {
        if (fs.existsSync(row.file_path)) {
          const fileData = fs.readFileSync(row.file_path);
          entries.push({
            name: `audio/${row.file_name}`,
            data: fileData,
            compressed: false, // 音频文件本身已压缩，不再重复压缩
          });
        }
      }

      // 写入 ZIP 文件
      const zipBuffer = createZipBuffer(entries);
      fs.writeFileSync(saveResult.filePath, zipBuffer);

      return { success: true, data: { path: saveResult.filePath, count: rows.length } };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // ===== 渠道协议（Splice 等需要显式同意的在线渠道）=====
  ipcMain.handle(IPC_CHANNELS.ONLINE_CHANNEL_AGREEMENT_STATUS, async (_event, data?: { channel?: string }) => {
    try {
      const channel = data?.channel === 'splice' ? 'splice' : 'splice';
      return { success: true, data: getChannelAgreementStatus(channel) };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  ipcMain.handle(IPC_CHANNELS.ONLINE_CHANNEL_AGREEMENT_ACCEPT, async (_event, data?: { channel?: string; version?: string }) => {
    try {
      if (data?.channel !== 'splice') {
        return { success: false, error: 'Unknown channel' };
      }
      // 版本校验：渲染层展示的协议版本必须与主进程当前版本一致，
      // 防止旧弹窗的同意被用于新版本协议。
      const current = getChannelAgreementStatus('splice');
      if (data.version && data.version !== current.currentVersion) {
        return { success: false, error: 'AGREEMENT_VERSION_MISMATCH' };
      }
      return { success: true, data: acceptChannelAgreement('splice') };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  ipcMain.handle(IPC_CHANNELS.ONLINE_CHANNEL_AGREEMENT_REVOKE, async (_event, data?: { channel?: string }) => {
    try {
      if (data?.channel !== 'splice') return { success: false, error: 'Unknown channel' };
      return { success: true, data: revokeChannelAgreement('splice') };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // ===== 在线采样搜索 =====
  ipcMain.handle(IPC_CHANNELS.ONLINE_SEARCH, async (_event, data: {
    source: 'lotsofsounds' | 'freesound' | 'snddev' | 'pixabay' | 'splice';
    query: string;
    page?: number;
    pageSize?: number;
    filter?: string;
    sort?: string;
    freesoundApiKey?: string;
    pixabayApiKey?: string;
    // Splice 渠道筛选（Splicerr 直连原生参数）
    type?: '' | 'loop' | 'oneshot';
    tag?: string;
    tagIds?: string[];
    key?: string;
    chordType?: '' | 'major' | 'minor';
    order?: 'ASC' | 'DESC';
    randomSeed?: string;
    minBpm?: number;
    maxBpm?: number;
  }) => {
    try {
      let result;
      switch (data.source) {
        case 'splice':
          // 主进程强制校验协议：即使绕过 UI 直接调用 IPC 也无法在未同意时请求数据
          if (!hasAcceptedChannelAgreement('splice')) {
            return { success: false, error: '需要先同意《Splice 在线采样渠道使用协议》才能使用该渠道', code: 'AGREEMENT_REQUIRED' };
          }
          result = await searchSpliceDirect(data.query || '', {
            page: data.page,
            pageSize: data.pageSize,
            sort: data.sort,
            order: data.order,
            type: data.type,
            tagIds: Array.isArray(data.tagIds) ? data.tagIds : undefined,
            key: data.key,
            chordType: data.chordType,
            randomSeed: data.randomSeed,
            minBpm: data.minBpm,
            maxBpm: data.maxBpm,
          });
          break;
        case 'freesound':
          if (!data.freesoundApiKey) {
            return { success: false, error: 'Freesound API Key 未配置，请在设置中填写' };
          }
          result = await searchFreesound(data.freesoundApiKey, data.query, {
            filter: data.filter,
            sort: data.sort,
            page: data.page,
            pageSize: data.pageSize,
          });
          break;
        case 'pixabay':
          if (!data.pixabayApiKey) {
            return { success: false, error: 'Pixabay API Key 未配置，请在设置中填写' };
          }
          result = await searchPixabay(data.pixabayApiKey, data.query, {
            page: data.page,
            perPage: data.pageSize,
          });
          break;
        case 'snddev':
          result = await searchSnddev(data.filter);
          break;
        case 'lotsofsounds':
        default:
          result = await searchLotsofsounds(data.query, data.page);
          break;
      }
      return { success: true, data: result };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // ===== Splice 波形数据（Splicerr 直连 S3 gzip 波形，主进程解压降采样） =====
  ipcMain.handle(IPC_CHANNELS.ONLINE_SPLICE_WAVEFORM, async (_event, data: { url: string }) => {
    try {
      if (!hasAcceptedChannelAgreement('splice')) {
        return { success: false, error: '需要先同意《Splice 在线采样渠道使用协议》', code: 'AGREEMENT_REQUIRED' };
      }
      const url = validateString(data?.url, 'url');
      const values = await fetchSpliceDirectWaveform(url);
      return { success: true, data: values };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // ===== Splice 搜索自动补全（Splicerr SoundsSearchAutocomplete） =====
  ipcMain.handle(IPC_CHANNELS.ONLINE_SPLICE_AUTOCOMPLETE, async (_event, data?: { term?: string }) => {
    try {
      if (!hasAcceptedChannelAgreement('splice')) {
        return { success: false, error: '需要先同意《Splice 在线采样渠道使用协议》', code: 'AGREEMENT_REQUIRED' };
      }
      const items = await fetchSpliceAutocomplete(typeof data?.term === 'string' ? data.term : '');
      return { success: true, data: items };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // ===== 在线采样下载（支持自动去重 + 分类/标签/收藏一键落盘） =====
  ipcMain.handle(IPC_CHANNELS.ONLINE_DOWNLOAD, async (_event, data: {
    url: string;
    fileName: string;
    headers?: Record<string, string>;
    saveDir?: string;
    source?: string;
    categoryId?: number | null;
    tagIds?: number[];
    tagNames?: string[];
    markFavorite?: boolean;
    dedup?: boolean;
  }) => {
    try {
      const rawUrl = validateString(data?.url, 'url');
      const isDirectSplice = isSpliceDirectUrl(rawUrl);
      const dedupEnabled = data?.dedup !== false;
      const meta = {
        categoryId: typeof data?.categoryId === 'number' && data.categoryId > 0 ? data.categoryId : null,
        tagIds: Array.isArray(data?.tagIds) ? data.tagIds : undefined,
        tagNames: Array.isArray(data?.tagNames) ? data.tagNames : undefined,
        markFavorite: Boolean(data?.markFavorite),
      };
      // Splice 渠道下载同样受协议门禁保护（按 source 或 URL 来源判定，防止绕过）
      if ((data.source === 'splice' || isDirectSplice || (rawUrl.startsWith('http') && isSpliceApiUrl(rawUrl))) && !hasAcceptedChannelAgreement('splice')) {
        return { success: false, error: '需要先同意《Splice 在线采样渠道使用协议》才能下载', code: 'AGREEMENT_REQUIRED' };
      }

      let downloadUrl: URL | null = null;
      if (!isDirectSplice) {
        downloadUrl = new URL(rawUrl);
        if (downloadUrl.protocol !== 'https:' && downloadUrl.protocol !== 'http:') {
          return { success: false, error: 'Only HTTP(S) download URLs are allowed' };
        }
      }

      const fileName = validateString(data?.fileName, 'fileName');
      if (path.basename(fileName) !== fileName || fileName === '.' || fileName === '..') {
        return { success: false, error: 'Invalid download filename' };
      }
      if (!DOWNLOAD_AUDIO_EXTENSIONS.has(path.extname(fileName).toLowerCase())) {
        return { success: false, error: 'Unsupported audio file extension' };
      }

      // 选择保存目录：优先使用用户指定的，否则用第一个监视文件夹
      let saveDir = data.saveDir || '';
      const folders = sqlite.prepare('SELECT path FROM watched_folders').all() as { path: string }[];
      if (!saveDir) {
        saveDir = folders.length > 0 ? folders[0].path : '';
      }

      if (!saveDir) {
        return { success: false, error: '没有可用的保存目录，请先添加文件夹或配置下载路径' };
      }

      const resolvedSaveDir = path.resolve(saveDir);
      const approvedByDialog = approvedDownloadDirectories.has(comparablePath(resolvedSaveDir));
      const insideWatchedFolder = folders.some((folder) => isWithinDirectory(resolvedSaveDir, folder.path));
      if (!approvedByDialog && !insideWatchedFolder) {
        return { success: false, error: 'Download directory has not been approved' };
      }

      // 确保目录存在
      if (!fs.existsSync(saveDir)) {
        fs.mkdirSync(resolvedSaveDir, { recursive: true });
      }
      const realSaveDir = fs.realpathSync(resolvedSaveDir);
      const insideRealWatchedFolder = folders.some((folder) => {
        try {
          return isWithinDirectory(realSaveDir, fs.realpathSync(folder.path));
        } catch {
          return false;
        }
      });
      if (!approvedByDialog && !insideRealWatchedFolder) {
        return { success: false, error: 'Resolved download directory is outside the sample library' };
      }

      // 前置去重：按路径 / 文件名（Splice 兼顾 .wav/.mp3）检查本地曲库
      if (dedupEnabled) {
        const candidatePath = data.source === 'splice' || isDirectSplice ? undefined : path.resolve(realSaveDir, fileName);
        const existing = findExistingSampleByPathOrName(sqlite, {
          targetPath: candidatePath,
          fileName,
          source: data.source,
        });
        if (existing) {
          applyImportedSampleMetadata(sqlite, existing.id, meta);
          return {
            success: true,
            data: {
              path: existing.file_path,
              saveDir: path.dirname(existing.file_path),
              deduplicated: true,
              sampleId: existing.id,
              fileName: existing.file_name,
            },
          };
        }
      }

      const finalizeImportedFile = async (finalPath: string, existedBefore: boolean, extra?: { format?: string; bytes?: number }) => {
        try {
          await doScan(realSaveDir);
        } catch (err) {
          logger.error('[Download] Rescan failed:', err);
        }
        const scannedRow = sqlite
          .prepare('SELECT id, file_path, file_name, file_hash FROM samples WHERE LOWER(file_path) = LOWER(?) LIMIT 1')
          .get(finalPath) as { id: number; file_path: string; file_name: string; file_hash: string } | undefined;

        if (scannedRow && dedupEnabled && scannedRow.file_hash) {
          const hashDup = findDuplicateSampleByHash(sqlite, {
            fileHash: scannedRow.file_hash,
            excludeId: scannedRow.id,
          });
          if (hashDup) {
            if (!existedBefore) {
              try { fs.unlinkSync(finalPath); } catch { /* ignore cleanup failure */ }
              try { deleteSampleRows(sqlite, [scannedRow.id]); } catch { /* ignore cleanup failure */ }
            }
            applyImportedSampleMetadata(sqlite, hashDup.id, meta);
            return {
              success: true,
              data: {
                path: hashDup.file_path,
                saveDir: path.dirname(hashDup.file_path),
                deduplicated: true,
                sampleId: hashDup.id,
                fileName: hashDup.file_name,
                ...extra,
              },
            };
          }
        }

        if (scannedRow) {
          applyImportedSampleMetadata(sqlite, scannedRow.id, meta);
        }

        return {
          success: true,
          data: {
            path: finalPath,
            saveDir: realSaveDir,
            deduplicated: existedBefore,
            sampleId: scannedRow?.id,
            fileName: scannedRow?.file_name || path.basename(finalPath),
            ...extra,
          },
        };
      };

      // Splicerr 原生直连导出：去扰 → Rust 裁延迟/BPM 对齐 → 16-bit WAV（按包名归档）
      if (data.source === 'splice' || isDirectSplice) {
        if (!isDirectSplice) {
          return { success: false, error: '该 Splice 下载地址非直连资源，请重新搜索后再下载' };
        }
        const beforeFiles = new Set<string>();
        const existingBefore = sqlite
          .prepare('SELECT file_path FROM samples WHERE LOWER(file_name) IN (?, ?)')
          .all(fileName.toLowerCase(), fileName.replace(/\.[a-z0-9]+$/i, '.wav').toLowerCase()) as Array<{ file_path: string }>;
        for (const r of existingBefore) beforeFiles.add(comparablePath(r.file_path));

        const exported = await exportSpliceDirectSample(rawUrl, realSaveDir);
        const targetReal = fs.realpathSync(exported.path);
        if (!isWithinDirectory(targetReal, realSaveDir)) {
          return { success: false, error: 'Download path escapes the selected directory' };
        }
        const existedBefore = beforeFiles.has(comparablePath(targetReal));
        return finalizeImportedFile(targetReal, existedBefore, { format: exported.format, bytes: exported.bytes });
      }

      const targetPath = path.resolve(realSaveDir, fileName);
      if (!isWithinDirectory(targetPath, realSaveDir)) {
        return { success: false, error: 'Download path escapes the selected directory' };
      }

      // 检查文件是否已存在
      if (fs.existsSync(targetPath)) {
        if (dedupEnabled) {
          return finalizeImportedFile(targetPath, true);
        }
        return { success: false, error: '文件已存在' };
      }

      await downloadOnlineSample(downloadUrl!.toString(), targetPath, data.headers);
      return finalizeImportedFile(targetPath, false);
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // ===== 准备在线采样拖入 DAW 的本地音频文件（返回不可伪造的 token） =====
  ipcMain.handle(IPC_CHANNELS.ONLINE_PREPARE_DRAG, async (_event, data: {
    url: string;
    previewUrl?: string;
    downloadUrl?: string;
    fileName: string;
    source?: string;
    headers?: Record<string, string>;
  }) => {
    try {
      const url = validateString(data?.url, 'url');
      const isSplice = data?.source === 'splice' || isSpliceDirectUrl(url) ||
        (url.startsWith('http') && isSpliceApiUrl(url)) ||
        isSpliceDirectUrl(String(data?.previewUrl || ''));
      if (isSplice && !hasAcceptedChannelAgreement('splice')) {
        return { success: false, error: '需要先同意《Splice 在线采样渠道使用协议》才能使用该渠道', code: 'AGREEMENT_REQUIRED' };
      }
      const fileName = validateString(data?.fileName || 'sample', 'fileName');
      const headers = data?.headers && typeof data.headers === 'object' ? data.headers : undefined;
      const prepared = await prepareOnlineDragFile({
        url,
        previewUrl: typeof data?.previewUrl === 'string' ? data.previewUrl : undefined,
        downloadUrl: typeof data?.downloadUrl === 'string' ? data.downloadUrl : undefined,
        fileName,
        source: typeof data?.source === 'string' ? data.source : undefined,
        headers,
      });
      return { success: true, data: prepared };
    } catch (error) {
      const err = error as Error & { code?: string };
      return { success: false, error: err.message, code: err.code };
    }
  });

  // ===== 获取 SND.dev 分类 =====
  ipcMain.handle(IPC_CHANNELS.ONLINE_GET_SNDDEV_CATEGORIES, async () => {
    return { success: true, data: getSnddevCategories() };
  });

  // ===== 选择在线采样下载文件夹 =====
  ipcMain.handle(IPC_CHANNELS.SELECT_ONLINE_DOWNLOAD_FOLDER, async () => {
    const result = await dialog.showOpenDialog({
      title: '选择在线采样下载目录',
      properties: ['openDirectory', 'createDirectory'],
      buttonLabel: '选择此文件夹',
    });
    if (result.canceled || result.filePaths.length === 0) {
      return { success: false, error: '用户取消' };
    }
    const selectedDirectory = path.resolve(result.filePaths[0]);
    approvedDownloadDirectories.add(comparablePath(selectedDirectory));
    return { success: true, data: { folder: selectedDirectory } };
  });

  // ===== 在线采样预览缓存 =====
  // 将远程音频下载到主进程缓存，返回 online-preview:// URL 供渲染进程播放
  ipcMain.handle(IPC_CHANNELS.ONLINE_CACHE_PREVIEW, async (_event, data: { url: string; source?: string; assetName?: string }) => {
    try {
      const targetUrl = validateString(data?.url, 'url');
      if ((data?.source === 'splice' || isSpliceDirectUrl(targetUrl) || (targetUrl.startsWith('http') && isSpliceApiUrl(targetUrl))) && !hasAcceptedChannelAgreement('splice')) {
        return { success: false, error: '需要先同意《Splice 在线采样渠道使用协议》才能试听', code: 'AGREEMENT_REQUIRED' };
      }
      const previewUrl = isSpliceDirectUrl(targetUrl)
        ? await prepareSpliceDirectPreview(targetUrl, typeof data?.assetName === 'string' ? data.assetName : undefined)
        : await cachePreviewAudio(targetUrl);
      return { success: true, data: { previewUrl } };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // 导出音序器 MIDI
  ipcMain.handle(IPC_CHANNELS.EXPORT_SEQUENCER_MIDI, async (_event, data: {
    tracks: Array<{
      id: string;
      name: string;
      type?: string;
      stepCount?: number;
      steps: boolean[];
      velocity: number;
    }>;
    bpm: number;
    timeSignature?: string;
  }) => {
    try {
      const { dialog } = await import('electron');
      const result = await dialog.showSaveDialog({
        title: 'Export MIDI',
        defaultPath: 'pattern.mid',
        filters: [{ name: 'MIDI Files', extensions: ['mid'] }],
      });
      if (result.canceled || !result.filePath) {
        return { success: false, error: 'Canceled' };
      }

      const { Midi } = await import('@tonejs/midi');
      const midi = new Midi();
      midi.header.setTempo(data.bpm);

      // 设置拍号
      const timeSignature = data.timeSignature || '4/4';
      const [numerator, denominator] = timeSignature.split('/').map(Number);
      midi.header.timeSignatures = [{ ticks: 0, timeSignature: [numerator, denominator] }];

      // 鼓组名称到 MIDI 键名的映射 (GM 鼓组标准)
      const DRUM_NAME_TO_MIDI: Record<string, number> = {
        'kick': 36, 'bd': 36, 'bass drum': 36, 'bassdrum': 36,
        'snare': 38, 'sd': 38, 'sn': 38,
        'hihat': 42, 'hat': 42, 'hh': 42, 'closed hat': 42, 'open hat': 46,
        'closed hihat': 42, 'open hihat': 46, 'pedal hihat': 44,
        'clap': 39, 'cp': 39,
        'tom': 47, 'low tom': 45, 'mid tom': 47, 'high tom': 50,
        'floor tom': 43, 'rack tom': 47,
        'crash': 49, 'crash cymbal': 49, 'cymbal': 49, 'ride': 51,
        'rim': 37, 'sidestick': 37, 'rimshot': 37,
        'cowbell': 56, 'cb': 56,
        'tambourine': 54, 'tamb': 54,
        'shaker': 82, 'shake': 82,
        'conga': 63, 'congas': 63, 'bongo': 60, 'bongos': 60,
        'timbale': 65, 'timbales': 65,
        'agogo': 67, 'agogos': 67,
        'whistle': 71, 'whistles': 71,
        'guiro': 73, 'guiros': 73,
        'claves': 75, 'clave': 75,
        'woodblock': 76, 'woodblocks': 76,
        'cuica': 78, 'cuicas': 78,
        'triangle': 81, 'triangles': 81,
        'vibraslap': 58,
        'maracas': 70, 'maraca': 70,
        'surdo': 87, 'surdos': 87,
        'cajon': 86, 'cajons': 86,
        'handclap': 39, 'hand clap': 39,
        'snap': 39, 'finger snap': 39,
        'stomp': 36, 'stomp kick': 36,
        'perc': 82, 'percussion': 82,
      };

      function getMidiNoteForTrack(trackName: string): number {
        const normalized = trackName.toLowerCase().trim();
        if (DRUM_NAME_TO_MIDI[normalized] !== undefined) {
          return DRUM_NAME_TO_MIDI[normalized];
        }
        for (const [key, midi] of Object.entries(DRUM_NAME_TO_MIDI)) {
          if (normalized.includes(key)) {
            return midi;
          }
        }
        return 48;
      }

      // 与音序器引擎保持同一套时间网格：以 32 分音符为最小格，每小节 4/4 = 32 格、3/4 与 6/8 = 24 格。
      // 轨道第 k 步在全局第 ceil(k * barTotalSteps / stepCount) 格触发，MIDI 时间必须按此换算，
      // 否则 3/4、6/8 拍号下导出的音符会被错误拉伸成 4/4 的小节长度。
      const barTotalSteps = timeSignature === '3/4' || timeSignature === '6/8' ? 24 : 32;
      const globalStepDuration = 60 / data.bpm / 8; // 32nd note duration in seconds

      data.tracks.forEach((track) => {
        // 跳过 loop 轨道（loop 是音频片段，不是 MIDI 音符）
        if (track.type === 'loop') return;

        const midiTrack = midi.addTrack();
        midiTrack.name = track.name;
        const midiNote = getMidiNoteForTrack(track.name);

        const trackStepCount = track.stepCount || 16;
        const stepStartCol = (k: number) => Math.ceil((k * barTotalSteps) / trackStepCount);

        track.steps.forEach((active, stepIndex) => {
          if (!active) return;
          const startCol = stepStartCol(stepIndex);
          const spanCols = Math.max(1, stepStartCol(stepIndex + 1) - startCol);
          midiTrack.addNote({
            midi: midiNote,
            time: startCol * globalStepDuration,
            duration: spanCols * globalStepDuration * 0.9,
            velocity: track.velocity,
          });
        });
      });

      const fs = await import('fs/promises');
      await fs.writeFile(result.filePath, Buffer.from(midi.toArray()));
      return { success: true, data: { filePath: result.filePath } };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // 音序器 pattern 文件只通过主进程文件对话框读写，避免 renderer 获得任意文件权限。
  ipcMain.handle(IPC_CHANNELS.SAVE_SEQUENCER_PATTERN, async (_event, data: { patternJson?: unknown }) => {
    try {
      const patternJson = validateString(data?.patternJson, 'patternJson');
      if (Buffer.byteLength(patternJson, 'utf8') > 10 * 1024 * 1024) {
        return { success: false, error: 'Pattern file exceeds the 10 MB limit' };
      }
      JSON.parse(patternJson);

      const result = await dialog.showSaveDialog({
        title: 'Save Pattern',
        defaultPath: 'pattern.json',
        filters: [{ name: 'JSON', extensions: ['json'] }],
      });
      if (result.canceled || !result.filePath) {
        return { success: true, data: null };
      }

      await fs.promises.writeFile(result.filePath, patternJson, { encoding: 'utf8', flag: 'w' });
      return { success: true, data: { filePath: result.filePath } };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  ipcMain.handle(IPC_CHANNELS.LOAD_SEQUENCER_PATTERN, async () => {
    try {
      const result = await dialog.showOpenDialog({
        title: 'Load Pattern',
        filters: [{ name: 'JSON', extensions: ['json'] }],
        properties: ['openFile'],
      });
      if (result.canceled || result.filePaths.length === 0) {
        return { success: true, data: null };
      }

      const filePath = result.filePaths[0];
      const stat = await fs.promises.stat(filePath);
      if (!stat.isFile() || stat.size > 10 * 1024 * 1024) {
        return { success: false, error: 'Pattern file is invalid or exceeds the 10 MB limit' };
      }
      const patternJson = await fs.promises.readFile(filePath, 'utf8');
      JSON.parse(patternJson);
      return { success: true, data: { patternJson, filePath } };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // ===== 批量重命名（基于 UCS 分类） =====
  ipcMain.handle(IPC_CHANNELS.GENERATE_BATCH_RENAME, async (_event, data: { sampleIds: number[]; template?: string }) => {
    try {
      const sampleIds = validateArray<number>(data?.sampleIds, 'sampleIds', (item) => validatePositiveInt(item));
      if (sampleIds.length === 0) {
        return { success: false, error: 'No samples selected' };
      }
      const results = await generateBatchRename(sqlite, sampleIds, data.template);
      return { success: true, data: results };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // ===== 引擎导出 =====
  ipcMain.handle(IPC_CHANNELS.EXPORT_TO_ENGINE, async (_event, data: { engine: ExportEngine; sampleIds: number[] }) => {
    try {
      const engine = data?.engine as ExportEngine;
      if (!engine || !['unity', 'unreal', 'godot'].includes(engine)) {
        return { success: false, error: 'Invalid engine type. Must be one of: unity, unreal, godot' };
      }
      const sampleIds = validateArray(data?.sampleIds, 'sampleIds', validatePositiveInt);
      if (sampleIds.length === 0) {
        return { success: false, error: 'No samples selected' };
      }

      // 弹出文件夹选择对话框
      const dialogResult = await dialog.showOpenDialog(BrowserWindow.getFocusedWindow()!, {
        title: `选择 ${engine.toUpperCase()} 项目根目录`,
        properties: ['openDirectory', 'createDirectory'],
        buttonLabel: '导出到此目录',
      });

      if (dialogResult.canceled || dialogResult.filePaths.length === 0) {
        return { success: true, data: null };
      }

      const outputDir = dialogResult.filePaths[0];
      const result = await exportToEngine(sqlite, outputDir, engine, sampleIds);
      return { success: true, data: result };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // ===== 交付质检 =====
  ipcMain.handle(IPC_CHANNELS.RUN_DELIVERY_QA, async (_event, data: { sampleIds?: number[] }) => {
    try {
      const sampleIds: number[] = data?.sampleIds ?? [];

      // If no specific IDs provided, run on all samples
      const ids = sampleIds.length > 0
        ? sampleIds
        : (ctx.sqlite.prepare('SELECT id FROM samples').all() as { id: number }[]).map(r => r.id);

      const issues = runQACheck(ctx.sqlite, ids);
      const summary = getQASummary(issues);

      return { success: true, data: { issues, summary } };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  ipcMain.handle(IPC_CHANNELS.GET_QA_RULES, async () => {
    try {
      return { success: true, data: QA_RULES };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });
}

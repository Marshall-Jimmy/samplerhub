/**
 * Stacks（灵感叠层）专属 IPC：
 * - stacks:saveExport      弹出系统保存对话框，把渲染端离线渲染好的 WAV / ZIP / JSON 安全落盘
 * - stacks:saveRecording   把麦克风录音层编码的 WAV 持久化到 userData/stacks-recordings/
 * - stacks:readRecording   仅从上述目录读取录音 WAV（严格目录沙箱）
 */
import { app, dialog, ipcMain } from 'electron';
import { tr } from '../utils/i18n';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { IPC_CHANNELS } from '../../../shared/types/ipc.types';

const ALLOWED_EXPORT_EXT = new Set(['wav', 'zip', 'json']);
const MAX_EXPORT_BYTES = 512 * 1024 * 1024; // 512 MB
const MAX_RECORDING_BYTES = 100 * 1024 * 1024; // 100 MB
const ALLOWED_LOOP_EXT = new Set(['.wav', '.mp3', '.flac', '.ogg', '.m4a', '.aiff', '.aif']);

function recordingsDir(): string {
  return path.join(app.getPath('userData'), 'stacks-recordings');
}

function toBuffer(data: unknown): Buffer {
  if (data instanceof Uint8Array) {
    return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  }
  if (ArrayBuffer.isView(data)) {
    const view = data as ArrayBufferView;
    return Buffer.from(view.buffer, view.byteOffset, view.byteLength);
  }
  if (data && typeof data === 'object' && Array.isArray((data as { data?: unknown }).data)) {
    return Buffer.from((data as { data: number[] }).data);
  }
  if (Array.isArray(data)) {
    return Buffer.from(data as number[]);
  }
  throw new Error(tr('无效的二进制数据', 'Invalid binary data'));
}

function sanitizeBaseName(raw: string): string {
  const cleaned = path.basename(String(raw || '').trim())
    .replace(/\.(wav|zip|json)$/gi, '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\s+/g, ' ')
    .slice(0, 90)
    .trim();
  return cleaned || 'samplerhub-stack';
}

function isWavBuffer(buf: Buffer): boolean {
  return buf.length > 44 &&
    buf.toString('ascii', 0, 4) === 'RIFF' &&
    buf.toString('ascii', 8, 12) === 'WAVE';
}

export function registerStacksHandlers(): void {
  ipcMain.handle(IPC_CHANNELS.STACKS_SAVE_EXPORT, async (_event, payload: {
    data: unknown;
    fileName: string;
    extension: string;
    filterName?: string;
  }) => {
    try {
      const ext = String(payload?.extension || '').toLowerCase();
      if (!ALLOWED_EXPORT_EXT.has(ext)) {
        return { success: false, error: `不支持的导出扩展名: ${ext}` };
      }
      const buf = toBuffer(payload?.data);
      if (buf.length === 0) return { success: false, error: '导出内容为空' };
      if (buf.length > MAX_EXPORT_BYTES) return { success: false, error: '导出文件超过 512MB 上限' };

      const base = sanitizeBaseName(payload?.fileName || 'samplerhub-stack');
      const filterName = String(payload?.filterName || '').slice(0, 40) || `${ext.toUpperCase()} 文件`;
      const result = await dialog.showSaveDialog({
        title: '保存 Stacks 导出文件',
        defaultPath: path.join(app.getPath('downloads'), `${base}.${ext}`),
        filters: [
          { name: filterName, extensions: [ext] },
          { name: '所有文件', extensions: ['*'] },
        ],
      });
      if (result.canceled || !result.filePath) {
        return { success: true, data: { saved: false } };
      }
      fs.mkdirSync(path.dirname(result.filePath), { recursive: true });
      fs.writeFileSync(result.filePath, buf);
      return { success: true, data: { saved: true, filePath: result.filePath, bytes: buf.length } };
    } catch (err) {
      return { success: false, error: (err as Error).message };
    }
  });

  ipcMain.handle(IPC_CHANNELS.STACKS_SAVE_RECORDING, async (_event, payload: {
    data: unknown;
    recordingId: string;
  }) => {
    try {
      const id = String(payload?.recordingId || '').trim();
      if (!/^[a-zA-Z0-9_-]{4,64}$/.test(id)) {
        return { success: false, error: '录音 ID 格式不合法' };
      }
      const buf = toBuffer(payload?.data);
      if (!isWavBuffer(buf)) {
        return { success: false, error: '录音数据不是有效的 WAV 文件' };
      }
      if (buf.length > MAX_RECORDING_BYTES) {
        return { success: false, error: '录音文件超过 100MB 上限' };
      }
      const dir = recordingsDir();
      fs.mkdirSync(dir, { recursive: true });
      const filePath = path.join(dir, `${id}.wav`);
      fs.writeFileSync(filePath, buf);
      return { success: true, data: { filePath, bytes: buf.length } };
    } catch (err) {
      return { success: false, error: (err as Error).message };
    }
  });

  ipcMain.handle(IPC_CHANNELS.STACKS_READ_RECORDING, async (_event, payload: { filePath: string }) => {
    try {
      const rawPath = String(payload?.filePath || '');
      if (!rawPath) return { success: false, error: '缺少录音文件路径' };
      const dir = path.resolve(recordingsDir());
      const resolved = path.resolve(rawPath);
      if (path.dirname(resolved) !== dir || !ALLOWED_LOOP_EXT.has(path.extname(resolved).toLowerCase())) {
        return { success: false, error: '录音路径不在允许的目录内' };
      }
      if (!fs.existsSync(resolved)) {
        return { success: false, error: '录音文件已不存在' };
      }
      const buf = fs.readFileSync(resolved);
      const view = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
      return { success: true, data: view };
    } catch (err) {
      return { success: false, error: (err as Error).message };
    }
  });

  ipcMain.handle(IPC_CHANNELS.STACKS_IMPORT_LOCAL_AUDIO, async (_event, payload: {
    data: unknown;
    fileName: string;
  }) => {
    try {
      const ext = path.extname(String(payload?.fileName || '')).toLowerCase();
      if (!ALLOWED_LOOP_EXT.has(ext)) {
        return { success: false, error: `不支持的音频格式（支持 WAV / MP3 / FLAC / OGG / M4A / AIFF）` };
      }
      const buf = toBuffer(payload?.data);
      if (!buf.length) return { success: false, error: '音频文件为空' };
      if (buf.length > MAX_RECORDING_BYTES) return { success: false, error: '音频文件超过 100MB 上限' };
      const hash = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16);
      const dir = recordingsDir();
      fs.mkdirSync(dir, { recursive: true });
      const filePath = path.join(dir, `local_${hash}${ext}`);
      if (!fs.existsSync(filePath)) fs.writeFileSync(filePath, buf);
      return { success: true, data: { filePath, bytes: buf.length } };
    } catch (err) {
      return { success: false, error: (err as Error).message };
    }
  });
}

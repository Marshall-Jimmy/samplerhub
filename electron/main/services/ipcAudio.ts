import { logger } from './logger';
import { ipcMain, dialog, BrowserWindow } from 'electron';
import { IPC_CHANNELS } from '../../../shared/types/ipc.types';
import type { IpcContext } from './ipcTypes';
import { samples } from '../../../drizzle/schema';
import { eq } from 'drizzle-orm';
import fs from 'node:fs';
import path from 'node:path';
import { extractWavWaveform, generatePseudoWaveform, createZipBuffer } from './ipcUtils';
import { decodeWaveform, readWaveformFile, readPeakEnvelopeFile, writeWaveformFile } from './waveformGenerator';
import { analyzeAudioFile } from './audioAnalyzer';
import { isMidiFile, parseMidiFile } from './midiParser';
import { validatePath, validateNumber, validatePositiveInt, validateArray } from './ipcValidation';
import { getFileIOService } from './fileIOService';
import { getCachedPreview } from './onlineSampleApi';
import {
  resolveAllowedMediaPath,
  ALLOWED_AUDIO_EXTENSIONS,
  ALLOWED_MIDI_EXTENSIONS,
  ALLOWED_MEDIA_EXTENSIONS,
} from './audioRootWhitelist';

export function registerAudioHandlers(ctx: IpcContext): void {
  const { db, sqlite } = ctx;

  // 导出选区（使用 ffmpeg 裁剪）
  ipcMain.handle(IPC_CHANNELS.EXPORT_SELECTION, async (_event, data: { filePath: string; startTime: number; endTime: number }) => {
    try {
      const rawFilePath = validatePath(data?.filePath, 'filePath');
      const filePath = await resolveAllowedMediaPath(rawFilePath, {
        allowedExts: ALLOWED_AUDIO_EXTENSIONS,
        includeAppAudioDirs: true,
      });
      const startTime = validateNumber(data?.startTime, 'startTime');
      const endTime = validateNumber(data?.endTime, 'endTime');
      if (startTime < 0 || endTime <= startTime) {
        return { success: false, error: 'Invalid time range: startTime must be >= 0 and endTime > startTime' };
      }
      const path = await import('path');
      const fs = await import('fs');
      const { execFile } = await import('child_process');
      const { promisify } = await import('util');
      const execFileAsync = promisify(execFile);

      const ext = path.extname(filePath);
      const baseName = path.basename(filePath, ext);
      const dir = path.dirname(filePath);
      const outputPath = path.join(dir, `${baseName}_clip_${startTime.toFixed(1)}s-${endTime.toFixed(1)}s${ext}`);

      // 尝试使用 ffmpeg（优先查找应用内置路径，其次系统 PATH）
      let ffmpegPath = 'ffmpeg';
      try {
        const { app } = await import('electron');
        const resourcesPath = process.resourcesPath || app.getAppPath();
        // 检查 resources 目录下是否有 ffmpeg
        const possiblePaths = [
          path.join(resourcesPath, 'ffmpeg', 'ffmpeg.exe'),
          path.join(resourcesPath, 'ffmpeg.exe'),
          path.join(path.dirname(process.execPath), 'ffmpeg.exe'),
        ];
        for (const p of possiblePaths) {
          if (fs.existsSync(p)) {
            ffmpegPath = p;
            break;
          }
        }
      } catch (e) {
        logger.warn('[ipc] Failed to locate bundled ffmpeg, falling back to system PATH:', (e as Error)?.message);
      }
      const duration = endTime - startTime;
      try {
        await execFileAsync(ffmpegPath, [
          '-i', filePath,
          '-ss', String(startTime),
          '-t', String(duration),
          '-y',
          '-c', 'copy',
          outputPath,
        ], { timeout: 30000 });
        return { success: true, data: outputPath };
      } catch (ffmpegErr) {
        logger.warn('[ipc] EXPORT_SELECTION ffmpeg failed:', (ffmpegErr as Error)?.message);
        return {
          success: false,
          error: '无法裁剪音频选区：FFmpeg 不可用或执行失败，请安装 FFmpeg 后重试',
        };
      }
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // 获取波形数据：优先从数据库读取，回退到实时生成
  // 获取波形数据：仅读取预计算好的 .wf / DB BLOB（列表虚拟滚动每行都会调用）。
  // 绝不在这里整文件读取音频或生成伪波形——那曾导致每行一次全文件 IO + base64
  // AudioContext 解码风暴。未生成时返回 data:null，由后台 Rust 分析器补齐后推送刷新。
  ipcMain.handle(IPC_CHANNELS.GET_WAVEFORM, async (_event, data: { filePath: string }) => {
    try {
      const filePath = validatePath(data?.filePath, 'filePath');
      const row = sqlite.prepare('SELECT id, waveform_data FROM samples WHERE file_path = ?').get(filePath) as { id: number; waveform_data: Buffer | null } | undefined;
      if (!row) return { success: true, data: null };
      const fileWaveform = readWaveformFile(row.id);
      if (fileWaveform && fileWaveform.length > 0) return { success: true, data: fileWaveform };
      if (row.waveform_data) {
        const wf = decodeWaveform(row.waveform_data);
        if (wf && wf.length > 0) return { success: true, data: wf };
      }
      return { success: true, data: null };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // 保存波形数据到 .wf 文件（用于伪随机波形升级为真实波形）
  ipcMain.handle(IPC_CHANNELS.SAVE_WAVEFORM, async (_event, data: { sampleId: number; waveform: number[] }) => {
    try {
      const sampleId = validatePositiveInt(data?.sampleId, 'sampleId');
      const waveform = validateArray<number>(data?.waveform, 'waveform', (item) => validateNumber(item));
      if (waveform.length === 0) {
        return { success: false, error: 'waveform array is empty' };
      }
      writeWaveformFile(sampleId, waveform);
      return { success: true };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // 获取峰值包络数据（高精度 min/max，支持缩放）
  ipcMain.handle('audio:getPeakEnvelope', async (_event, data: { filePath: string }) => {
    try {
      const filePath = validatePath(data?.filePath, 'filePath');

      const sampleRow = sqlite.prepare('SELECT id FROM samples WHERE file_path = ?').get(filePath) as { id: number } | undefined;
      if (sampleRow) {
        const peaks = readPeakEnvelopeFile(sampleRow.id);
        if (peaks && peaks.length > 0) {
          return { success: true, data: peaks };
        }
      }
      return { success: false, error: 'No peak envelope data' };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // 获取音频文件 Buffer（供渲染进程 Web Audio API 解码获取真实波形）
  ipcMain.handle('audio:getBuffer', async (_event, data: { filePath: string }) => {
    try {
      const rawPath = typeof data?.filePath === 'string' ? data.filePath : '';
      // 在线试听缓存 URL：直接从主进程预览缓存取字节（供播放器与波形解码使用）
      if (rawPath.startsWith('online-preview://')) {
        const u = new URL(rawPath);
        const segs = (u.hostname ? `${u.hostname}${u.pathname}` : u.pathname).split('/').filter(Boolean);
        const key = decodeURIComponent(segs[segs.length - 1] || '');
        const cached = getCachedPreview(key);
        if (!cached) return { success: false, error: 'Preview cache expired' };
        return { success: true, data: cached.buffer.toString('base64') };
      }
      const rawFilePath = validatePath(data?.filePath, 'filePath');
      const filePath = await resolveAllowedMediaPath(rawFilePath, {
        allowedExts: ALLOWED_MEDIA_EXTENSIONS,
        includeAppAudioDirs: true,
      });
      const fileBuffer = await getFileIOService().readFile(filePath);
      // 转为 base64 传输
      const base64 = fileBuffer.toString('base64');
      return { success: true, data: base64 };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // ── MIDI 解析 ──────────────────────────────────
  // 解析 MIDI 文件元数据
  ipcMain.handle(IPC_CHANNELS.PARSE_MIDI, async (_event, data: { filePath: string }) => {
    try {
      const rawFilePath = validatePath(data?.filePath, 'filePath');
      if (!isMidiFile(rawFilePath)) {
        return { success: false, error: 'Not a MIDI file' };
      }
      const filePath = await resolveAllowedMediaPath(rawFilePath, {
        allowedExts: ALLOWED_MIDI_EXTENSIONS,
        includeAppAudioDirs: true,
      });
      const metadata = await parseMidiFile(filePath);
      return { success: true, data: metadata };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // 获取 MIDI 文件预览数据（音符列表，用于钢琴卷帘渲染）
  ipcMain.handle(IPC_CHANNELS.GET_MIDI_PREVIEW, async (_event, data: { filePath: string }) => {
    try {
      const rawFilePath = validatePath(data?.filePath, 'filePath');
      if (!isMidiFile(rawFilePath)) {
        return { success: false, error: 'Not a MIDI file' };
      }
      const filePath = await resolveAllowedMediaPath(rawFilePath, {
        allowedExts: ALLOWED_MIDI_EXTENSIONS,
        includeAppAudioDirs: true,
      });
      const { Midi } = await import('@tonejs/midi');
      const buffer = await fs.promises.readFile(filePath);
      const midi = new Midi(buffer);

      const tracks = midi.tracks.map(track => ({
        name: track.name || `Track ${(track as any).channel + 1}`,
        channel: (track as any).channel,
        notes: track.notes.map(note => ({
          midi: note.midi,
          time: note.time,
          duration: note.duration,
          velocity: note.velocity,
          name: note.name,
        })),
        instrument: track.instrument?.name || null,
      }));

      return {
        success: true,
        data: {
          duration: midi.duration,
          tracks,
          header: {
            tempos: midi.header.tempos.map((t: any) => ({ bpm: t.bpm, time: t.time ?? t.ticks })),
            timeSignatures: midi.header.timeSignatures.map((ts: any) => ({
              timeSignature: ts.timeSignature,
              time: ts.time ?? ts.ticks,
            })),
            keySignatures: midi.header.keySignatures.map((ks: any) => ({
              key: ks.key,
              scale: ks.scale,
              time: ks.time ?? ks.ticks,
            })),
          },
        },
      };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // ─── 音频信号分析（essentia.js） ────────────────────────────────────────

  ipcMain.handle(IPC_CHANNELS.AUDIO_ANALYZE_FILE, async (_event, filePath: string) => {
    try {
      const result = await analyzeAudioFile(filePath);
      // 更新数据库
      if (result.bpm !== null || result.key !== null) {
        await db.update(samples)
          .set({
            ...(result.bpm !== null ? { bpm: result.bpm } : {}),
            ...(result.key !== null ? { key: result.key } : {}),
          })
          .where(eq(samples.filePath, filePath));
      }
      return { success: true, data: result };
    } catch (err) {
      return { success: false, error: (err as Error).message };
    }
  });

  ipcMain.handle(IPC_CHANNELS.AUDIO_ANALYZE_BATCH, async (_event, filePaths: string[]) => {
    try {
      const results: Array<{ filePath: string; bpm: number | null; key: string | null }> = [];
      for (const filePath of filePaths) {
        try {
          const result = await analyzeAudioFile(filePath);
          if (result.bpm !== null || result.key !== null) {
            await db.update(samples)
              .set({
                ...(result.bpm !== null ? { bpm: result.bpm } : {}),
                ...(result.key !== null ? { key: result.key } : {}),
              })
              .where(eq(samples.filePath, filePath));
          }
          results.push({ filePath, bpm: result.bpm, key: result.key });
        } catch (e) {
          logger.warn(`[ipc] Failed to analyze ${filePath}:`, (e as Error)?.message);
          results.push({ filePath, bpm: null, key: null });
        }
      }
      return { success: true, data: results };
    } catch (err) {
      return { success: false, error: (err as Error).message };
    }
  });
}

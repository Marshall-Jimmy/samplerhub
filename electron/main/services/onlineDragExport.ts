/**
 * Online sample drag-to-DAW preparation.
 *
 * Electron's `webContents.startDrag` must be called synchronously inside the `dragstart`
 * user-gesture turn, which means the local file on disk must already exist before the drag
 * begins. This module prepares (and caches) real local audio files in a private staging
 * directory (`userData/online-drag-cache`), issuing opaque tokens so the renderer can start
 * a native OS drag by token without ever passing arbitrary filesystem paths to `startDrag`.
 *
 * - Splice direct items are descrambled and exported as delay-trimmed, BPM-aligned 16-bit WAV
 *   via the Splicerr pipeline (reusing the preview MP3 cache).
 * - Other online sources download their audio (download URL preferred, preview fallback)
 *   into the staging cache.
 *
 * Agreement gate for the Splice channel is enforced here as well as at IPC boundaries.
 */

import { app, net } from 'electron';
import { tr } from '../utils/i18n';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, createHash } from 'node:crypto';
import { hasAcceptedChannelAgreement } from './onlineChannelAgreements';
import { isSpliceDirectUrl, exportSpliceDirectSample } from './splicerrChannel';
import { isSpliceApiUrl } from './onlineSampleApi';

interface TokenEntry {
  filePath: string;
  createdAt: number;
}

const preparedDragTokens = new Map<string, TokenEntry>();
const MAX_TOKENS = 500;

function getStagingRoot(): string {
  const dir = path.join(app.getPath('userData'), 'online-drag-cache');
  fs.mkdirSync(dir, { recursive: true });
  return fs.realpathSync(dir);
}

function isSplicePayload(p: { source?: string; url: string; previewUrl?: string; downloadUrl?: string }): boolean {
  if (p.source === 'splice') return true;
  for (const u of [p.url, p.previewUrl, p.downloadUrl]) {
    if (!u || typeof u !== 'string') continue;
    if (isSpliceDirectUrl(u)) return true;
    if (u.startsWith('http') && isSpliceApiUrl(u)) return true;
  }
  return false;
}

function registerToken(filePath: string): string {
  const token = randomBytes(16).toString('hex');
  preparedDragTokens.set(token, { filePath, createdAt: Date.now() });
  while (preparedDragTokens.size > MAX_TOKENS) {
    const oldest = preparedDragTokens.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    preparedDragTokens.delete(oldest);
  }
  return token;
}

/** Resolve a token to an existing staging file path (keeps token reusable for repeat drags). */
export function resolveDragToken(token: unknown): string | null {
  if (typeof token !== 'string' || !/^[a-f0-9]{32}$/.test(token)) return null;
  const entry = preparedDragTokens.get(token);
  if (!entry) return null;
  try {
    if (!fs.existsSync(entry.filePath) || !fs.statSync(entry.filePath).isFile()) return null;
    const root = getStagingRoot();
    const real = fs.realpathSync(entry.filePath);
    if (!real.toLowerCase().startsWith((root + path.sep).toLowerCase())) return null;
    return real;
  } catch {
    return null;
  }
}

export interface PrepareOnlineDragInput {
  url: string;
  previewUrl?: string;
  downloadUrl?: string;
  fileName: string;
  source?: string;
  headers?: Record<string, string>;
}

export async function prepareOnlineDragFile(params: PrepareOnlineDragInput): Promise<{
  token: string;
  filePath: string;
  fileName: string;
  format: string;
  cached: boolean;
}> {
  const isSplice = isSplicePayload(params);
  if (isSplice && !hasAcceptedChannelAgreement('splice')) {
    const err = new Error(tr('需要先同意《Splice 在线采样渠道使用协议》才能使用该渠道', 'Accept the Splice Online Channel Agreement before using this channel')) as Error & { code?: string };
    err.code = 'AGREEMENT_REQUIRED';
    throw err;
  }

  const root = getStagingRoot();

  // Splice direct -> 16-bit WAV via Splicerr Rust export (reuses cached descrambled MP3)
  if (isSplice) {
    if (!isSpliceDirectUrl(params.url)) {
      throw new Error(tr('该 Splice 条目不是直连资源，请重新搜索后再拖入 DAW', 'This Splice item is not a direct resource — search again before dragging into your DAW'));
    }
    const stagedDir = path.join(root, 'splice');
    fs.mkdirSync(stagedDir, { recursive: true });
    const exported = await exportSpliceDirectSample(params.url, stagedDir);
    const realFile = fs.realpathSync(exported.path);
    if (!realFile.toLowerCase().startsWith((root + path.sep).toLowerCase())) {
      throw new Error('Invalid staging path');
    }
    const token = registerToken(realFile);
    return {
      token,
      filePath: realFile,
      fileName: path.basename(realFile),
      format: exported.format,
      cached: true,
    };
  }

  // Other online sources -> download audio into staging cache
  const candidateUrl = params.downloadUrl || params.previewUrl || params.url;
  if (!candidateUrl || (!candidateUrl.startsWith('https:') && !candidateUrl.startsWith('http:'))) {
    throw new Error('Invalid download URL for online drag');
  }
  const { resolveOnlineMediaUrl } = await import('./onlineSampleApi');
  const resolvedCandidateUrl = await resolveOnlineMediaUrl(candidateUrl, params.headers);
  const parsed = new URL(resolvedCandidateUrl);
  let referer = `${parsed.origin}/`;
  try { if (params.source === 'pixabay') referer = 'https://pixabay.com/'; } catch { /* ignore */ }

  const rawBase = (params.fileName || path.basename(parsed.pathname) || 'sample')
    .replace(/\.(mp3|wav|flac|ogg|m4a)$/i, '')
    .replace(/[^a-zA-Z0-9一-鿿_\- ]/g, '_')
    .trim()
    .slice(0, 80) || 'sample';
  let ext = path.extname(parsed.pathname).toLowerCase();
  if (!['.wav', '.mp3', '.flac', '.ogg', '.m4a'].includes(ext)) {
    ext = params.previewUrl && /\.wav(\?|$)/i.test(params.previewUrl) ? '.wav' : '.mp3';
  }
  const urlHash = createHash('sha256').update(candidateUrl).digest('hex').slice(0, 12);
  const subDir = path.join(root, (params.source || 'online').replace(/[^a-z0-9_-]/gi, '_'));
  fs.mkdirSync(subDir, { recursive: true });
  const targetPath = path.join(subDir, `${rawBase}_${urlHash}${ext}`);

  let cached = true;
  if (!fs.existsSync(targetPath) || fs.statSync(targetPath).size < 1024) {
    cached = false;
    const response = await net.fetch(resolvedCandidateUrl, {
      headers: {
        Referer: referer,
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        ...(params.headers || {}),
      },
      signal: AbortSignal.timeout(60000),
    });
    if (!response.ok) throw new Error(tr(`下载音频失败 (HTTP ${response.status})`, `Audio download failed (HTTP ${response.status})`));
    const buf = Buffer.from(await response.arrayBuffer());
    if (buf.length < 1024) throw new Error(tr('下载的音频文件不完整', 'Downloaded audio file is incomplete'));
    const tmp = `${targetPath}.${process.pid}.${Date.now()}.part`;
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, targetPath);
  }

  const token = registerToken(targetPath);
  return {
    token,
    filePath: targetPath,
    fileName: path.basename(targetPath),
    format: ext.replace('.', ''),
    cached,
  };
}

/**
 * Persist a renderer-rendered 16-bit PCM WAV (already pitch-shifted) into the private staging
 * directory and issue a main-process token so dragstart can synchronously call startDrag.
 * File content is hashed for dedup, while the on-disk basename stays the clean transposed name.
 */
export function registerCustomDragWav(
  wavData: Uint8Array | ArrayBuffer | { type: 'Buffer'; data: number[] },
  fileName: string,
): { token: string; filePath: string; fileName: string } {
  let bytes: Buffer;
  if (wavData instanceof Uint8Array) {
    bytes = Buffer.from(wavData.buffer, wavData.byteOffset, wavData.byteLength);
  } else if (wavData instanceof ArrayBuffer) {
    bytes = Buffer.from(wavData);
  } else if (wavData && typeof wavData === 'object' && Array.isArray((wavData as any).data)) {
    bytes = Buffer.from((wavData as any).data);
  } else {
    throw new Error('Invalid WAV payload');
  }

  if (bytes.length < 44 || bytes.length > 200 * 1024 * 1024) {
    throw new Error('WAV size out of allowed bounds');
  }
  if (bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('Payload is not a valid RIFF/WAVE file');
  }

  const rawName = (typeof fileName === 'string' && fileName.trim() ? fileName.trim() : 'pitched.wav')
    .replace(/[<>:"/\\|?*\u0000-\u001F]/g, '_')
    .replace(/\.wav$/i, '')
    .slice(0, 120)
    .trim() || 'pitched';
  const safeName = rawName + '.wav';

  const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 16);
  const subDir = path.join(getStagingRoot(), 'custom-wav', hash);
  fs.mkdirSync(subDir, { recursive: true });
  const targetPath = path.join(subDir, safeName);

  if (!fs.existsSync(targetPath) || fs.statSync(targetPath).size !== bytes.length) {
    const tmp = targetPath + '.' + process.pid + '.' + Date.now() + '.part';
    fs.writeFileSync(tmp, bytes);
    fs.renameSync(tmp, targetPath);
  }

  const realFile = fs.realpathSync(targetPath);
  const root = getStagingRoot();
  if (!realFile.toLowerCase().startsWith((root + path.sep).toLowerCase())) {
    throw new Error('Invalid staging path');
  }

  return { token: registerToken(realFile), filePath: realFile, fileName: safeName };
}

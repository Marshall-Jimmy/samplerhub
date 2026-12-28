/**
 * 波形数据缓存 - 避免重复解析 Float32Array
 * 支持两种键：sampleId (number) 和 filePath (string)
 */

import { ipcClient } from '../services/ipcClient';
import { logger } from './logger';

// 按 sampleId 缓存（LRU，用于 SampleDetailPanel 等）
const sampleIdCache = new Map<number, number[]>();
const MAX_SAMPLE_ID_CACHE = 4000;

function setSampleIdCache(sampleId: number, data: number[]): void {
  if (sampleIdCache.has(sampleId)) {
    sampleIdCache.delete(sampleId);
  } else if (sampleIdCache.size >= MAX_SAMPLE_ID_CACHE) {
    const oldest = sampleIdCache.keys().next().value;
    if (oldest !== undefined) {
      sampleIdCache.delete(oldest);
      waveDataVersion.delete(oldest);
      offscreenCache.delete(oldest);
    }
  }
  sampleIdCache.set(sampleId, data);
}

// 按 filePath 缓存（LRU，用于 PlayerBar）
const filePathCache = new Map<string, number[]>();
const MAX_FILE_PATH_CACHE = 50;

// 波形升级完成回调（发布-订阅）
const waveformUpgradeCallbacks = new Map<number, Set<() => void>>();

/** 注册波形升级完成回调，返回取消注册函数 */
export function onWaveformUpgraded(sampleId: number, callback: () => void): () => void {
  if (!waveformUpgradeCallbacks.has(sampleId)) {
    waveformUpgradeCallbacks.set(sampleId, new Set());
  }
  waveformUpgradeCallbacks.get(sampleId)!.add(callback);
  return () => {
    const callbacks = waveformUpgradeCallbacks.get(sampleId);
    if (callbacks) {
      callbacks.delete(callback);
      if (callbacks.size === 0) {
        waveformUpgradeCallbacks.delete(sampleId);
      }
    }
  };
}

/** 触发指定 sampleId 的所有升级回调 */
function notifyWaveformUpgraded(sampleId: number): void {
  const callbacks = waveformUpgradeCallbacks.get(sampleId);
  if (!callbacks) return;
  callbacks.forEach(cb => cb());
  // Keep subscription alive for future waveform upgrades; React unmount cleanup removes it.
}

export function getCachedWaveform(sampleId: number, rawData: unknown): number[] | null {
  const cached = sampleIdCache.get(sampleId);
  if (cached && waveDataVersion.get(sampleId)) return cached;
  if (cached && !rawData) return cached;

  if (!rawData) return cached || null;
  try {
    let arr: number[] = [];
    if (Array.isArray(rawData)) {
      arr = rawData as number[];
    } else if (ArrayBuffer.isView(rawData)) {
      // Respect the view's offset/length instead of decoding the whole buffer from byte 0.
      const view = rawData as ArrayBufferView;
      const floatCount = Math.floor(view.byteLength / 4);
      arr = floatCount > 0 ? Array.from(new Float32Array(view.buffer, view.byteOffset, floatCount)) : [];
    } else if (rawData instanceof ArrayBuffer) {
      arr = Array.from(new Float32Array(rawData));
    } else if (typeof rawData === 'object' && Array.isArray((rawData as any).data)) {
      arr = Array.from(new Float32Array(Uint8Array.from((rawData as any).data).buffer));
    }
    if (arr.length > 0) {
      const norm = arr.map(v => Math.abs(v));
      const mx = norm.reduce((m, v) => (v > m ? v : m), 0);
      const finalArr = mx > 1.5 ? norm.map(v => v / mx) : norm;
      setSampleIdCache(sampleId, finalArr);
      bumpVersion(sampleId);
      return finalArr;
    }
  } catch (err) {
    logger.warn('[WaveformCache] failed to decode raw waveform:', err);
  }
  return cached || null;
}

/** 确定性兜底波形（仅用于极短暂加载占位，绝不写入 sampleIdCache，避免污染真实数据） */
export function generatePseudoWaveform(seedKey: string | number, barCount: number = 128): number[] {
  const str = String(seedKey);
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  const arr: number[] = [];
  let env = 0.4;
  for (let i = 0; i < barCount; i++) {
    const x = Math.sin((h >>> 8) * 0.0001 + i * 0.37) * 43758.5453;
    const r = x - Math.floor(x);
    env = env * 0.72 + (0.18 + r * 0.65) * 0.28;
    arr.push(Math.min(1, Math.max(0.08, env * (0.65 + 0.35 * Math.sin(i * 0.05 + 1)))));
  }
  return arr;
}

// --- Immediate real-waveform loader from main process (precomputed .wf / BLOB only) ---
//
// IMPORTANT: rows NEVER decode whole audio files in the renderer or read whole
// files over base64 IPC just to draw a mini waveform. When a precomputed waveform
// is not available yet (e.g. seconds after a large import), the list draws a
// lightweight placeholder and re-fetches ONLY the ids reported by Rust via the
// `waveforms:updated` event. This eliminates the AudioContext-per-row storm.
const pathToSampleIds = new Map<string, Set<number>>();
const filePathBySampleId = new Map<number, string>();
const inflightIds = new Set<number>();
const lastCheckedAt = new Map<number, number>();
const waveQueue: Array<{ sampleId: number; filePath: string; priority: boolean }> = [];
const queuedIds = new Set<number>();
let activeLoads = 0;
const MAX_WAVE_LOADS = 8;
const RETRY_INTERVAL_MS = 4000;
const MAX_TRACKED_IDS = 6000;
const waveDataVersion = new Map<number, number>();
let waveformListenersInstalled = false;

export function getWaveformDataVersion(sampleId: number): number {
  return waveDataVersion.get(sampleId) || 0;
}

function bumpVersion(sampleId: number) {
  waveDataVersion.set(sampleId, (waveDataVersion.get(sampleId) || 0) + 1);
  offscreenCache.delete(sampleId);
}

/** Normalize array of floats / peaks from IPC (handles negative floats, plain arrays, Buffer-like objects) */
function normalizeWaveform(arr: number[]): number[] {
  if (!Array.isArray(arr) || arr.length === 0) return [];
  const out = new Array<number>(arr.length);
  let max = 0;
  for (let i = 0; i < arr.length; i++) {
    const v = Math.abs(Number(arr[i]) || 0);
    out[i] = v;
    if (v > max) max = v;
  }
  if (max > 0) {
    for (let i = 0; i < out.length; i++) out[i] = Math.min(1, out[i] / max);
  }
  return out;
}

async function loadPrecomputedWaveform(sampleId: number, filePath: string): Promise<number[]> {
  try {
    const data = await ipcClient.getWaveform(filePath);
    if (Array.isArray(data) && data.length > 0) return normalizeWaveform(data);
  } catch { /* fall through */ }
  return [];
}

function enqueueWaveLoad(sampleId: number, filePath: string, priority: boolean): void {
  if (inflightIds.has(sampleId) || queuedIds.has(sampleId)) return;
  queuedIds.add(sampleId);
  if (priority) waveQueue.unshift({ sampleId, filePath, priority });
  else waveQueue.push({ sampleId, filePath, priority });
  processWaveQueue();
}

function processWaveQueue(): void {
  while (activeLoads < MAX_WAVE_LOADS && waveQueue.length > 0) {
    const task = waveQueue.shift()!;
    queuedIds.delete(task.sampleId);
    inflightIds.add(task.sampleId);
    activeLoads++;
    loadPrecomputedWaveform(task.sampleId, task.filePath)
      .then((wf) => {
        lastCheckedAt.set(task.sampleId, Date.now());
        if (wf.length > 0) {
          setSampleIdCache(task.sampleId, wf);
          bumpVersion(task.sampleId);
          notifyWaveformUpgraded(task.sampleId);
        }
      })
      .catch(() => { lastCheckedAt.set(task.sampleId, Date.now()); })
      .finally(() => {
        inflightIds.delete(task.sampleId);
        activeLoads--;
        processWaveQueue();
      });
  }
}

function installWaveformListeners(): void {
  if (waveformListenersInstalled || typeof window === 'undefined' || !window.electronAPI?.on) return;
  waveformListenersInstalled = true;

  // Rust writes .wf files in batches and emits their sampleIds -> refresh only
  // rows that are currently on screen and waiting for a waveform.
  window.electronAPI.on('waveforms:updated', (payload: { sampleIds?: number[] }) => {
    const ids = payload?.sampleIds;
    if (!Array.isArray(ids)) return;
    for (const id of ids) {
      const fp = filePathBySampleId.get(id);
      if (!fp) continue; // not currently displayed
      // Only rows that don't already have a real waveform cached (or were just written).
      lastCheckedAt.delete(id);
      enqueueWaveLoad(id, fp, true);
    }
  });

  window.electronAPI.on('metadata-job:complete', () => {
    // Re-check visible rows that still lack waveforms once at completion.
    for (const [id, fp] of filePathBySampleId) {
      if (!sampleIdCache.has(id)) enqueueWaveLoad(id, fp, false);
    }
  });
}

function scheduleRealWaveformLoad(sampleId: number, filePath: string) {
  if (!filePath) return;
  installWaveformListeners();
  filePathBySampleId.set(sampleId, filePath);
  if (filePathBySampleId.size > MAX_TRACKED_IDS) {
    // Bound memory: drop oldest entries (Map preserves insertion order).
    const dropCount = MAX_TRACKED_IDS / 3;
    let i = 0;
    for (const key of filePathBySampleId.keys()) {
      if (i++ >= dropCount) break;
      const oldPath = filePathBySampleId.get(key);
      filePathBySampleId.delete(key);
      lastCheckedAt.delete(key);
      // Also drop the reverse index entry, otherwise pathToSampleIds (and the id
      // sets inside it) grows without bound across long browsing sessions.
      if (oldPath) {
        const ids = pathToSampleIds.get(oldPath);
        if (ids) {
          ids.delete(key);
          if (ids.size === 0) pathToSampleIds.delete(oldPath);
        }
      }
    }
  }

  if (!pathToSampleIds.has(filePath)) pathToSampleIds.set(filePath, new Set());
  pathToSampleIds.get(filePath)!.add(sampleId);

  // Already loaded real data for this id -> nothing to do.
  if (sampleIdCache.has(sampleId) && waveDataVersion.get(sampleId)) return;
  const last = lastCheckedAt.get(sampleId) ?? 0;
  if (Date.now() - last < RETRY_INTERVAL_MS) return;
  enqueueWaveLoad(sampleId, filePath, false);
}

/** 获取真实波形数据：有预计算缓存直接用，没有则立即异步拉取数据库 .wf / BLOB（仅加载瞬间给占位轮廓，绝不缓存假数据） */
export function getWaveformOrFallback(sampleId: number, rawData: unknown, filePath?: string): number[] {
  const cached = getCachedWaveform(sampleId, rawData);
  if (cached && cached.length > 0) {
    if (!waveDataVersion.get(sampleId)) bumpVersion(sampleId);
    return cached;
  }
  if (filePath) {
    // Check if another sample row for the same file already loaded real data
    const ids = pathToSampleIds.get(filePath);
    if (ids) {
      for (const id of ids) {
        const c = sampleIdCache.get(id);
        if (c && waveDataVersion.get(id)) {
          setSampleIdCache(sampleId, c);
          bumpVersion(sampleId);
          return c;
        }
      }
    }
    scheduleRealWaveformLoad(sampleId, filePath);
  }
  return generatePseudoWaveform(sampleId, 128);
}

/** 按 filePath 缓存波形数据（LRU 策略） */
export function getCachedWaveformByPath(filePath: string): number[] | null {
  const data = filePathCache.get(filePath);
  if (data) {
    // LRU: 移到末尾
    filePathCache.delete(filePath);
    filePathCache.set(filePath, data);
    return data;
  }
  return null;
}

/** 按 filePath 存入波形数据（LRU 策略） */
export function setCachedWaveformByPath(filePath: string, data: number[]): void {
  if (filePathCache.size >= MAX_FILE_PATH_CACHE) {
    const firstKey = filePathCache.keys().next().value;
    if (firstKey) filePathCache.delete(firstKey);
  }
  filePathCache.set(filePath, data);
}

export function clearWaveformCache() {
  sampleIdCache.clear();
  filePathCache.clear();
  waveDataVersion.clear();
  offscreenCache.clear();
}

// 离屏 Canvas 缓存：静态波形缓存（key 含数据版本与内容指纹）
const offscreenCache = new Map<number, { canvas: OffscreenCanvas; key: string }>();
const MAX_OFFSCREEN_CACHE = 600;

let cachedIsLight: boolean | null = null;
let cachedIsLightAt = 0;
let cachedIsLightAttr = '';
function isLightThemeNow(): boolean {
  const now = performance.now();
  const attr = document.documentElement.getAttribute('data-theme') || '';
  if (cachedIsLight !== null && cachedIsLightAttr === attr && now - cachedIsLightAt < 2000) return cachedIsLight;
  cachedIsLight = attr === 'glass-light' || (attr.startsWith('custom-')
    && getComputedStyle(document.documentElement).getPropertyValue('--bg-base').trim().length > 0
    && isHexLight(getComputedStyle(document.documentElement).getPropertyValue('--bg-base').trim()));
  if (attr === 'glass-dark') cachedIsLight = false;
  cachedIsLightAt = now;
  cachedIsLightAttr = attr;
  return cachedIsLight;
}

function isHexLight(hex: string): boolean {
  const h = hex.replace('#', '');
  if (h.length < 6) return false;
  const r = parseInt(h.slice(0, 2), 16), g = parseInt(h.slice(2, 4), 16), b = parseInt(h.slice(4, 6), 16);
  return (0.299 * r + 0.587 * g + 0.114 * b) > 140;
}

function withAlpha(color: string, alpha: number): string {
  if (!color) return `rgba(148,163,184,${alpha})`;
  if (color.startsWith('#')) {
    const h = color.slice(1);
    const full = h.length === 3 ? h.split('').map(c => c + c).join('') : h;
    const r = parseInt(full.slice(0, 2), 16), g = parseInt(full.slice(2, 4), 16), b = parseInt(full.slice(4, 6), 16);
    if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) return `rgba(148,163,184,${alpha})`;
    return `rgba(${r},${g},${b},${alpha})`;
  }
  return color;
}

export interface WaveformDrawOptions {
  accentColor?: string;
  isPlaying?: boolean;
  progressX?: number;
  hoverX?: number | null;
  barGap?: number;
  sampleId?: number;
  /** 0..1 progress ratio (alternative to progressX) */
  progressRatio?: number;
  /** Override unplayed color (defaults to theme-aware neutral or tinted accent) */
  unplayedColor?: string;
  /** Playhead brand highlight color */
  playedColor?: string;
  /** Draw faint center guide line */
  showCenterLine?: boolean;
}

export function drawWaveformToCanvas(
  canvas: HTMLCanvasElement,
  waveform: number[],
  options: WaveformDrawOptions = {}
) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) {
    const observer = new ResizeObserver(() => {
      const r = canvas.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        observer.disconnect();
        drawWaveformToCanvas(canvas, waveform, options);
      }
    });
    observer.observe(canvas);
    return;
  }

  const w = Math.round(rect.width);
  const h = Math.round(rect.height);
  const progressX = options.progressX != null ? options.progressX : ((options.progressRatio ?? 0) * w);
  const hoverX = options.hoverX ?? null;
  const isPlaying = !!options.isPlaying;
  const accentColor = options.accentColor || '#FF5A3C';
  const barGap = options.barGap ?? 0.62;
  const sampleId = options.sampleId;

  const isStatic = !isPlaying && progressX === 0 && hoverX === null;
  const themeAttr = typeof document !== 'undefined' ? (document.documentElement.getAttribute('data-theme') || '') : '';
  const cacheKey = `${themeAttr}:${accentColor}:${w}:${h}:${dpr}:${barGap}:${options.unplayedColor || ''}:${options.progressRatio ?? ''}:${waveformVersionStamp(sampleId, waveform)}`;

  if (isStatic && sampleId != null) {
    const cached = offscreenCache.get(sampleId);
    if (cached && cached.key === cacheKey) {
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      ctx.drawImage(cached.canvas, 0, 0, w, h);
      ctx.restore();
      return;
    }

    const offscreen = new OffscreenCanvas(Math.max(1, Math.round(w * dpr)), Math.max(1, Math.round(h * dpr)));
    const offCtx = offscreen.getContext('2d')!;
    offCtx.scale(dpr, dpr);
    drawWaveformInternal(offCtx, waveform, w, h, accentColor, false, 0, null, barGap, options.unplayedColor, options.playedColor, options.showCenterLine);

    if (offscreenCache.size >= MAX_OFFSCREEN_CACHE) {
      const firstKey = offscreenCache.keys().next().value;
      if (firstKey !== undefined) offscreenCache.delete(firstKey);
    }
    offscreenCache.set(sampleId, { canvas: offscreen, key: cacheKey });

    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(offscreen, 0, 0, w, h);
    ctx.restore();
    return;
  }

  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  drawWaveformInternal(ctx, waveform, w, h, accentColor, isPlaying, progressX, hoverX, barGap, options.unplayedColor, options.playedColor, options.showCenterLine);
  ctx.restore();
}

function waveformVersionStamp(sampleId: number | undefined, wf: number[]): string {
  const ver = sampleId != null ? (waveDataVersion.get(sampleId) || 0) : 0;
  if (!wf.length) return `${ver}:0`;
  // Cheap deterministic sample hash across the envelope so data changes invalidate cache
  let h = 0;
  const stride = Math.max(1, Math.floor(wf.length / 32));
  for (let i = 0; i < wf.length; i += stride) h = (Math.imul(h, 31) + Math.round((wf[i] || 0) * 1000)) | 0;
  return `${ver}:${wf.length}:${h}`;
}

function resamplePeaks(waveform: number[], barCount: number): number[] {
  if (!waveform || waveform.length === 0) return [];
  const n = waveform.length;
  const out = new Array<number>(barCount);
  for (let i = 0; i < barCount; i++) {
    const start = Math.floor((i / barCount) * n);
    const end = Math.min(n, Math.max(start + 1, Math.floor(((i + 1) / barCount) * n)));
    let peak = 0, sum = 0, count = 0;
    for (let j = start; j < end; j++) {
      const v = Math.abs(waveform[j]);
      if (v > peak) peak = v;
      sum += v;
      count++;
    }
    const mean = count > 0 ? sum / count : 0;
    out[i] = peak * 0.3 + mean * 0.7;
  }
  const smooth = new Array<number>(barCount);
  for (let i = 0; i < barCount; i++) {
    const l = out[Math.max(0, i - 1)];
    const r = out[Math.min(barCount - 1, i + 1)];
    smooth[i] = out[i] * 0.84 + (l + r) * 0.08;
  }
  const sorted = [...smooth].sort((a, b) => a - b);
  const p92 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.92))] || 0;
  const mx = sorted[sorted.length - 1] || 0;
  const ref = Math.max(p92 * 1.05, mx * 0.55, 0.02);
  return smooth.map(v => Math.max(0.025, Math.min(0.98, Math.pow(v / ref, 1.1))));
}

function drawWaveformInternal(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  waveform: number[],
  w: number,
  h: number,
  accentColor: string,
  isPlaying: boolean,
  progressX: number,
  hoverX: number | null,
  barGap: number,
  unplayedColor?: string,
  playedColor?: string,
  showCenterLine?: boolean,
) {
  ctx.clearRect(0, 0, w, h);

  const midY = h / 2;
  const light = isLightThemeNow();

  // Subtle center line
  const themeForLine = typeof document !== 'undefined' ? (document.documentElement.getAttribute('data-theme') || '') : '';
  if (showCenterLine !== false && !themeForLine.startsWith('glass-')) {
    ctx.fillStyle = light ? 'rgba(15, 23, 42, 0.06)' : 'rgba(255, 255, 255, 0.05)';
    ctx.fillRect(0, midY - 0.5, w, 1);
  }

  if (!waveform || waveform.length === 0) return;

  // Compute optimal bar count & width based on canvas width (true full-length waveform!)
  const maxBars = Math.max(12, Math.floor(w / 2.2));
  const barCount = Math.min(maxBars, Math.max(24, Math.floor(w / 3.4)));
  const step = w / barCount;
  const barW = barWCalc(step, barGap);
  const peaks = resamplePeaks(waveform, barCount);
  const playPos = isPlaying || progressX > 0 ? progressX : -1;

  const themeAttr = typeof document !== 'undefined' ? (document.documentElement.getAttribute('data-theme') || '') : '';
  const isGlassTheme = themeAttr.startsWith('glass-');
  const unplayed = unplayedColor || (isGlassTheme
    ? (light ? 'rgba(60, 60, 67, 0.5)' : 'rgba(235, 235, 245, 0.5)')
    : (light ? withAlpha(accentColor, 0.56) : withAlpha(accentColor, 0.52)));

  const brandVar = typeof window !== 'undefined' ? getComputedStyle(document.documentElement).getPropertyValue('--brand-primary').trim() : '';
  const playedTop = playedColor || brandVar || accentColor;
  const gradPlayed = ctx.createLinearGradient(0, 0, 0, h);
  gradPlayed.addColorStop(0, playedTop);
  gradPlayed.addColorStop(1, withAlpha(playedTop, light ? 0.75 : 0.85));

  for (let i = 0; i < barCount; i++) {
    const x = i * step + (step - barW) / 2;
    const amp = peaks[i];
    const maxBarH = h - 2;
    const barH = Math.max(2, amp * maxBarH);
    const y = (h - barH) / 2;
    const isPlayed = playPos >= 0 && (x + barW / 2) <= playPos;

    ctx.fillStyle = isPlayed ? gradPlayed : unplayed;
    ctx.beginPath();
    ctx.roundRect(x, y, barW, barH, Math.min(barW / 2, 2));
    ctx.fill();
  }

  // Playhead cursor line + top dot
  if (playPos > 0 && playPos < w) {
    ctx.save();
    ctx.fillStyle = playedColor || (light ? (brandVar || accentColor) : (isGlassTheme ? '#FFFFFF' : accentColor));
    ctx.shadowColor = accentColor;
    ctx.shadowBlur = isGlassTheme ? 0 : 8;
    ctx.fillRect(Math.min(w - 2, playPos - 0.75), 1, isGlassTheme ? 1.5 : 1.5, h - 2);
    ctx.restore();
  }

  // Hover position line
  if (hoverX !== null && hoverX >= 0 && hoverX <= w) {
    ctx.fillStyle = light ? 'rgba(15, 23, 42, 0.32)' : 'rgba(255, 255, 255, 0.32)';
    ctx.fillRect(hoverX - 0.5, 0, 1, h);
  }
}

function barWCalc(step: number, gapRatio: number): number {
  // Keep slim capsules with clear separation (gap between 0.8px and 1.8px depending on step)
  const desiredGap = Math.max(0.8, Math.min(1.8, step * (1 - gapRatio) + 0.4));
  return Math.max(1, step - desiredGap);
}

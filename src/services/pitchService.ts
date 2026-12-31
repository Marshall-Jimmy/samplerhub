/**
 * Pitch render & drag-token service.
 *
 * Pipeline:
 *  - Decodes the original audio bytes once (LRU cache of AudioBuffers).
 *  - Renders tempo-preserving pitch-shifted PCM via shared WSOLA (pitchDsp.ts) and encodes 16-bit WAV.
 *  - Registers the rendered WAV with the main process staging directory to obtain an opaque drag token.
 *
 * Because preview playback ALSO plays this exact rendered WAV, what the user hears is byte-for-byte
 * what lands on the DAW timeline. The drag token is pre-rendered in the background so native dragstart
 * can fire synchronously inside the user gesture.
 */
import { logger } from '../utils/logger';
import { tr } from '../i18n/uiLang';
import { ipcClient } from './ipcClient';
import { AudioContextManager } from './audioContextManager';
import { pitchShiftMultiChannel, encodeWavPcm16 } from '@shared/audio/pitchDsp';
import { transposeFileName } from '@shared/audio/keyTheory';

const MAX_DECODED_CACHE = 16;
const MAX_WAV_CACHE = 24;
const MAX_TOKEN_CACHE = 120;

const decodedCache = new Map<string, AudioBuffer>();
const decodedInflight = new Map<string, Promise<AudioBuffer>>();

interface PitchedWavEntry {
  wav: Uint8Array;
  duration: number;
  sampleRate: number;
}

const wavCache = new Map<string, PitchedWavEntry>();
const wavInflight = new Map<string, Promise<PitchedWavEntry>>();
const tokenCache = new Map<string, string>();
const tokenInflight = new Map<string, Promise<string | null>>();

function touchLru<V>(map: Map<string, V>, key: string, value: V, maxSize: number): void {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > maxSize) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

export function getDecodedAudioBuffer(cacheKey: string, fetchBytes: () => Promise<ArrayBuffer>): Promise<AudioBuffer> {
  const cached = decodedCache.get(cacheKey);
  if (cached) {
    touchLru(decodedCache, cacheKey, cached, MAX_DECODED_CACHE);
    return Promise.resolve(cached);
  }
  const running = decodedInflight.get(cacheKey);
  if (running) return running;

  const p = fetchBytes()
    .then(ab => {
      const ctx = AudioContextManager.getContext();
      // Slice to guarantee a non-shared ArrayBuffer for decodeAudioData
      const copy = ab.slice(0);
      return new Promise<AudioBuffer>((resolve, reject) => {
        ctx.decodeAudioData(copy, resolve, (err) => reject(err || new Error(tr('音频解码失败', 'Audio decoding failed'))));
      });
    })
    .then(buf => {
      touchLru(decodedCache, cacheKey, buf, MAX_DECODED_CACHE);
      decodedInflight.delete(cacheKey);
      return buf;
    })
    .catch(err => {
      decodedInflight.delete(cacheKey);
      throw err;
    });

  decodedInflight.set(cacheKey, p);
  return p;
}

export function renderPitchedWav(sourceCacheKey: string, semitones: number, fetchBytes: () => Promise<ArrayBuffer>): Promise<PitchedWavEntry> {
  const semis = Math.round(semitones);
  const key = `${sourceCacheKey}|pitch=${semis}`;
  const cached = wavCache.get(key);
  if (cached) {
    touchLru(wavCache, key, cached, MAX_WAV_CACHE);
    return Promise.resolve(cached);
  }
  const running = wavInflight.get(key);
  if (running) return running;

  const p = getDecodedAudioBuffer(sourceCacheKey, fetchBytes)
    .then((buf) => {
      const chCount = buf.numberOfChannels;
      const srcChannels: Float32Array[] = [];
      for (let c = 0; c < chCount; c++) srcChannels.push(buf.getChannelData(c));
      const pitched = semis === 0 ? srcChannels.map(ch => ch.slice()) : pitchShiftMultiChannel(srcChannels, semis, buf.sampleRate);
      const wav = encodeWavPcm16(pitched, buf.sampleRate);
      const entry: PitchedWavEntry = { wav, duration: buf.duration, sampleRate: buf.sampleRate };
      touchLru(wavCache, key, entry, MAX_WAV_CACHE);
      wavInflight.delete(key);
      return entry;
    })
    .catch(err => {
      wavInflight.delete(key);
      throw err;
    });

  wavInflight.set(key, p);
  return p;
}

export interface PitchDragDescriptor {
  pitchTargetKey: string; // e.g. local:12 or online:uuid — matches pitchStore key
  sourceCacheKey: string; // filePath or preview url used for decoded audio cache
  originalFileName: string;
  sourceKey: string | null; // effective source musical key (custom override or detected)
  fetchBytes: () => Promise<ArrayBuffer>;
}

export function computeTargetFileName(desc: PitchDragDescriptor, semitones: number): string {
  return transposeFileName(desc.originalFileName, semitones, desc.sourceKey).fileName;
}

function tokenCacheKey(pitchTargetKey: string, targetFileName: string, semitones: number): string {
  return `${pitchTargetKey}|${semitones}|${targetFileName}`;
}

/** Synchronously returns an already-prepared drag token for the given pitch setting (null if still rendering). */
export function getPitchedDragToken(desc: PitchDragDescriptor, semitones: number): string | null {
  if (semitones === 0) return null;
  const name = computeTargetFileName(desc, semitones);
  const key = tokenCacheKey(desc.pitchTargetKey, name, semitones);
  return tokenCache.get(key) ?? null;
}

/** Pre-renders the pitched WAV and registers it with main to obtain a drag token. */
export function preparePitchedDragToken(desc: PitchDragDescriptor, semitones: number): Promise<string | null> {
  if (semitones === 0) return Promise.resolve(null);
  const name = computeTargetFileName(desc, semitones);
  const key = tokenCacheKey(desc.pitchTargetKey, name, semitones);
  const existing = tokenCache.get(key);
  if (existing) {
    touchLru(tokenCache, key, existing, MAX_TOKEN_CACHE);
    return Promise.resolve(existing);
  }
  const running = tokenInflight.get(key);
  if (running) return running;

  const p = renderPitchedWav(desc.sourceCacheKey, semitones, desc.fetchBytes)
    .then(entry => ipcClient.pitchRegisterWav({ wavData: entry.wav, fileName: name }))
    .then(res => {
      const token = res?.token || null;
      if (token) touchLru(tokenCache, key, token, MAX_TOKEN_CACHE);
      tokenInflight.delete(key);
      return token;
    })
    .catch((err) => {
      logger.warn('[Pitch] Failed to prepare pitched drag WAV:', err);
      tokenInflight.delete(key);
      return null;
    });

  tokenInflight.set(key, p);
  return p;
}

/** Exports the pitched WAV via a native Save-As dialog. Returns saved path or null if canceled. */
export async function exportPitchedWavWithDialog(desc: PitchDragDescriptor, semitones: number): Promise<string | null> {
  const name = computeTargetFileName(desc, semitones);
  const entry = await renderPitchedWav(desc.sourceCacheKey, semitones, desc.fetchBytes);
  const res = await ipcClient.pitchExportWav({ wavData: entry.wav, fileName: name });
  return res?.saved && res.filePath ? res.filePath : null;
}

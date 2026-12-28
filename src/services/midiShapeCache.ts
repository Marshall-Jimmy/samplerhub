/**
 * MIDI 音符形状数据层
 * 通过主进程 @tonejs/midi 解析结果构建统一的可视化模型，带内存缓存、并发去重与订阅通知。
 */
import { logger } from '../utils/logger';
import { useEffect, useState } from 'react';
import { ipcClient } from './ipcClient';

export interface RawMidiNote {
  midi: number;
  time: number;
  duration: number;
  velocity: number;
  name: string;
}

export interface RawMidiTrack {
  name: string;
  channel: number;
  notes: RawMidiNote[];
  instrument: string | null;
}

export interface ShapeNote {
  midi: number;
  t: number;       // normalized start 0..1
  end: number;     // normalized end 0..1
  time: number;    // seconds
  dur: number;     // seconds
  vel: number;     // 0..1
  drum: boolean;
  tr: number;      // track index
  name: string;
}

export interface MidiShapeModel {
  duration: number;
  tracks: RawMidiTrack[];
  notes: ShapeNote[];
  minPitch: number;
  maxPitch: number;
  noteCount: number;
  trackCount: number;
  activeTrackCount: number;
  isDrumHeavy: boolean;
  /** 是否为节奏型 Pattern（鼓组循环、拍手/踩镲律动等音高窄而音符短促的类型） */
  isRhythmPattern: boolean;
  barSec: number | null;
  beatSec: number | null;
  bpm: number | null;
  timeSig: [number, number];
  instruments: string[];
}

const cache = new Map<string, MidiShapeModel | null>();
const pending = new Map<string, Promise<MidiShapeModel | null>>();
const listeners = new Map<string, Set<() => void>>();
const MAX_CACHE = 240;

function emitChange(key: string) {
  const set = listeners.get(key);
  if (set) set.forEach(fn => fn());
}

export function buildMidiShape(raw: any, fallbackBpm?: number | null): MidiShapeModel | null {
  if (!raw || !Array.isArray(raw.tracks)) return null;
  const tracks: RawMidiTrack[] = raw.tracks;
  const rawNotes: { midi: number; time: number; dur: number; vel: number; drum: boolean; tr: number; name: string }[] = [];

  let drumNotes = 0;
  const trackNoteCounts: number[] = [];
  const instruments: string[] = [];
  let maxEnd = 0;

  tracks.forEach((track, trIdx) => {
    const tNotes = Array.isArray(track.notes) ? track.notes : [];
    trackNoteCounts.push(tNotes.length);
    if (track.instrument && !instruments.includes(track.instrument)) instruments.push(track.instrument);
    const trackIsDrum = track.channel === 9 || /drum|percussion|kit/i.test(track.instrument || '');
    for (const n of tNotes) {
      if (!n || typeof n.midi !== 'number') continue;
      const time = Math.max(0, Number(n.time) || 0);
      const dur = Math.max(0.015, Number(n.duration) || 0.05);
      const end = time + dur;
      if (end > maxEnd) maxEnd = end;
      const isDrum = trackIsDrum || track.channel === 9;
      if (isDrum) drumNotes++;
      rawNotes.push({
        midi: Math.max(0, Math.min(127, Math.round(n.midi))),
        time,
        dur,
        vel: Math.max(0.05, Math.min(1, Number.isFinite(Number(n.velocity)) ? Number(n.velocity) : 0.8)),
        drum: isDrum,
        tr: trIdx,
        name: n.name || '',
      });
    }
  });

  const duration = Math.max(0.1, Number(raw.duration) || 0, maxEnd);
  const isDrumHeavy = rawNotes.length > 0 && drumNotes / rawNotes.length > 0.6;

  // 节奏型识别：GM 打击乐音轨占比高，或音高种类少且短促音符密集（踩镲滚奏、拍手循环等）
  const distinctPitches = new Set(rawNotes.map(n => n.midi)).size;
  let shortCount = 0;
  for (const n of rawNotes) if (n.dur <= 0.2) shortCount++;
  const shortRatio = rawNotes.length > 0 ? shortCount / rawNotes.length : 0;
  const isRhythmPattern = rawNotes.length > 0 && (
    isDrumHeavy ||
    (distinctPitches <= 4 && rawNotes.length >= 8) ||
    (shortRatio > 0.62 && distinctPitches <= 8 && rawNotes.length >= 16)
  );

  // 用 3%–97% 百分位音域避免个别极端离群音符把主体压成细点；超出部分在绘制时钳制在边缘
  const pitches = rawNotes.map(n => n.midi).sort((a, b) => a - b);
  let min = 48, max = 72;
  if (pitches.length > 0) {
    let lo = pitches[0], hi = pitches[pitches.length - 1];
    if (pitches.length >= 16) {
      lo = pitches[Math.floor(pitches.length * 0.03)];
      hi = pitches[Math.min(pitches.length - 1, Math.floor(pitches.length * 0.97))];
    }
    const minSpan = isRhythmPattern ? 10 : 15;
    if (hi - lo < minSpan) {
      const center = Math.round((lo + hi) / 2);
      lo = center - Math.floor(minSpan / 2);
      hi = lo + minSpan;
      if (lo < 0) { lo = 0; hi = Math.min(127, minSpan); }
      if (hi > 127) { hi = 127; lo = Math.max(0, 127 - minSpan); }
    } else {
      lo = Math.max(0, lo - 1);
      hi = Math.min(127, hi + 1);
    }
    min = lo;
    max = hi;
  }

  const notes: ShapeNote[] = rawNotes.map(n => ({
    midi: n.midi,
    t: Math.min(1, Math.max(0, n.time / duration)),
    end: Math.min(1, Math.max(0, (n.time + n.dur) / duration)),
    time: n.time,
    dur: n.dur,
    vel: n.vel,
    drum: n.drum,
    tr: n.tr,
    name: n.name,
  }));

  const tsArr = raw.header?.timeSignatures;
  const rawTs = Array.isArray(tsArr) && tsArr.length > 0 ? tsArr[0]?.timeSignature : null;
  const ts: [number, number] = Array.isArray(rawTs) && rawTs.length >= 2
    ? [Number(rawTs[0]) || 4, Number(rawTs[1]) || 4]
    : [4, 4];
  const tempoArr = raw.header?.tempos;
  const bpmRaw = Array.isArray(tempoArr) && tempoArr.length > 0 ? Number(tempoArr[0]?.bpm) : NaN;
  const bpm = Number.isFinite(bpmRaw) && bpmRaw > 20 && bpmRaw < 400 ? bpmRaw : (fallbackBpm && fallbackBpm > 20 ? fallbackBpm : null);
  const beatSec = bpm ? (60 / bpm) * (4 / (ts[1] || 4)) : null;
  const barSec = beatSec ? beatSec * (ts[0] || 4) : null;

  return {
    duration,
    tracks,
    notes,
    minPitch: min,
    maxPitch: max,
    noteCount: notes.length,
    trackCount: tracks.length,
    activeTrackCount: trackNoteCounts.filter(c => c > 0).length,
    isDrumHeavy,
    isRhythmPattern,
    barSec,
    beatSec,
    bpm,
    timeSig: ts,
    instruments,
  };
}

export function peekMidiShape(filePath: string | null | undefined): MidiShapeModel | null | undefined {
  if (!filePath) return null;
  return cache.get(filePath);
}

export function loadMidiShape(filePath: string, fallbackBpm?: number | null): Promise<MidiShapeModel | null> {
  if (cache.has(filePath)) return Promise.resolve(cache.get(filePath)!);
  const existing = pending.get(filePath);
  if (existing) return existing;

  const p = ipcClient.getMidiPreview(filePath)
    .then(raw => buildMidiShape(raw, fallbackBpm))
    .catch(err => {
      logger.warn('[MidiShape] parse failed:', filePath, err?.message || err);
      return null;
    })
    .then(model => {
      // Simple LRU trim
      if (cache.size >= MAX_CACHE) {
        const firstKey = cache.keys().next().value;
        if (firstKey) cache.delete(firstKey);
      }
      cache.set(filePath, model);
      pending.delete(filePath);
      emitChange(filePath);
      return model;
    });
  pending.set(filePath, p);
  return p;
}

/** React hook：组件挂载即订阅缓存（通常配合可视区域观察器按需启用 enabled） */
export function useMidiShape(filePath: string | undefined, enabled = true, fallbackBpm?: number | null) {
  const [model, setModel] = useState<MidiShapeModel | null>(() => (filePath ? cache.get(filePath) ?? null : null));
  const [loaded, setLoaded] = useState<boolean>(() => (filePath ? cache.has(filePath) : false));

  useEffect(() => {
    if (!filePath || !enabled) return;
    let active = true;
    const sync = () => {
      if (!active) return;
      setModel(cache.get(filePath) ?? null);
      setLoaded(cache.has(filePath));
    };
    sync();
    let set = listeners.get(filePath);
    if (!set) { set = new Set(); listeners.set(filePath, set); }
    set.add(sync);
    if (!cache.has(filePath)) loadMidiShape(filePath, fallbackBpm);
    return () => {
      active = false;
      const s = listeners.get(filePath);
      if (s) { s.delete(sync); if (s.size === 0) listeners.delete(filePath); }
    };
  }, [filePath, enabled, fallbackBpm]);

  return { shape: model, loaded };
}

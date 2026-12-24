/**
 * MIDI 分类型音色决策层（纯函数，零 Web Audio 依赖，可独立单测）
 *
 * 真实采样包 MIDI 往往不写 Program Change（默认显示为钢琴 program 0），
 * 例如拍手 loop 在 ch0 音高恒为 60、踩镲 loop 在音高 58-60。
 * 因此音色决策优先级：
 *   1. 用户在播放器/详情面板选择的强制试听音色（override）
 *   2. MIDI 10 通道（channel = 9）强制鼓组 GM 映射
 *   3. 分类（MIDI Drum / Percussion）或轨道名/文件名乐器线索（Clap / HH / Kick / Snare ...）识别为鼓组
 *   4. 文件中明确写了 Program Change（programExplicit = true）时按 GM 家族映射
 *   5. 分类提示（MIDI Bass / MIDI Chord / MIDI Melodic ...）+ 音高分布推断
 */

import type { ParsedMidiSong, ParsedMidiTrackInfo, RawNoteEvent } from './midiFileParser';

export type TimbreId =
  | 'piano' | 'epiano' | 'bass' | 'strings' | 'lead' | 'pad'
  | 'pluck' | 'mallet' | 'organ' | 'brass' | 'flute' | 'drums' | 'tonalhat';

export type TimbreChoice = 'auto' | TimbreId;

export type DrumVoice =
  | 'kick' | 'snare' | 'clap' | 'rim' | 'chh' | 'ohh'
  | 'tomL' | 'tomM' | 'tomH' | 'crash' | 'ride' | 'perc';

export type DrumHint = 'gm' | DrumVoice;

export const TIMBRE_META: Record<TimbreId, { zh: string; en: string }> = {
  piano: { zh: '三角钢琴', en: 'Grand Piano' },
  epiano: { zh: '电钢琴 Rhodes', en: 'Rhodes Electric Piano' },
  bass: { zh: '合成/电贝斯', en: 'Analog Bass' },
  strings: { zh: '弦乐群', en: 'String Ensemble' },
  lead: { zh: '合成主音', en: 'Synth Lead' },
  pad: { zh: '暖氛围 Pad', en: 'Warm Pad' },
  pluck: { zh: '尼龙拨弦', en: 'Nylon Pluck' },
  mallet: { zh: '马林巴/钟琴', en: 'Mallet & Bell' },
  organ: { zh: '拉杆风琴', en: 'Drawbar Organ' },
  brass: { zh: '铜管组', en: 'Brass Section' },
  flute: { zh: '长笛/木管', en: 'Flute & Woodwind' },
  drums: { zh: '架子鼓组', en: 'Drum Kit' },
  tonalhat: { zh: '音调踩镲', en: 'Tonal Hi-Hat' },
};

export const TIMBRE_OPTIONS: Array<{ value: TimbreChoice; zh: string; en: string }> = [
  { value: 'auto', zh: '智能匹配', en: 'Auto (Smart)' },
  { value: 'piano', zh: '三角钢琴', en: 'Grand Piano' },
  { value: 'epiano', zh: '电钢琴', en: 'Electric Piano' },
  { value: 'bass', zh: '贝斯', en: 'Bass' },
  { value: 'strings', zh: '弦乐', en: 'Strings' },
  { value: 'lead', zh: '合成主音', en: 'Synth Lead' },
  { value: 'pad', zh: '暖 Pad', en: 'Warm Pad' },
  { value: 'pluck', zh: '拨弦吉他', en: 'Pluck Guitar' },
  { value: 'mallet', zh: '马林巴钟琴', en: 'Mallet & Bell' },
  { value: 'organ', zh: '风琴', en: 'Organ' },
  { value: 'brass', zh: '铜管', en: 'Brass' },
  { value: 'flute', zh: '长笛木管', en: 'Flute' },
  { value: 'drums', zh: '鼓组', en: 'Drum Kit' },
  { value: 'tonalhat', zh: '音调踩镲 (带音高)', en: 'Tonal Hi-Hat (Pitched)' },
];

export function gmProgramToTimbre(prog: number): TimbreId {
  const p = Math.max(0, Math.min(127, Math.round(prog)));
  if (p <= 7) return 'piano';
  if (p <= 15) return 'mallet';
  if (p <= 23) return 'organ';
  if (p <= 31) return 'pluck';
  if (p <= 39) return 'bass';
  if (p <= 47) return 'strings';
  if (p <= 51) return 'strings';
  if (p <= 55) return 'pad';
  if (p <= 63) return 'brass';
  if (p <= 79) return 'flute';
  if (p <= 87) return 'lead';
  if (p <= 95) return 'pad';
  if (p <= 103) return 'pad';
  if (p <= 111) return 'pluck';
  if (p <= 119) return 'mallet';
  return 'drums';
}

export function gmDrumVoice(midi: number): DrumVoice {
  const n = Math.round(midi);
  if (n < 35) return n < 31 ? 'kick' : 'snare';
  if (n === 35 || n === 36) return 'kick';
  if (n === 37) return 'rim';
  if (n === 38 || n === 40) return 'snare';
  if (n === 39) return 'clap';
  if (n === 41 || n === 43) return 'tomL';
  if (n === 42 || n === 44) return 'chh';
  if (n === 45 || n === 47) return 'tomM';
  if (n === 46) return 'ohh';
  if (n === 48 || n === 50) return 'tomH';
  if (n === 49 || n === 52 || n === 55 || n === 57) return 'crash';
  if (n === 51 || n === 53 || n === 59) return 'ride';
  if (n <= 81) return 'perc';
  if (n <= 87) return 'tomM';
  return 'chh';
}

export interface TrackTimbreDecision {
  timbre: TimbreId;
  drumHint: DrumHint;
  reason: string;
}

const DRUM_WORD_RES: Array<{ re: RegExp; voice: DrumVoice }> = [
  { re: /clap/i, voice: 'clap' },
  { re: /open[-_ ]?hat|\bohh\b|\boh\b/i, voice: 'ohh' },
  { re: /\bhh\b|hi[-_ ]?hat|hihat|\bhats?\b|closed[-_ ]?hat/i, voice: 'chh' },
  { re: /kick|\b808\b(?!\s*bass)/i, voice: 'kick' },
  { re: /snare|\bsd\b/i, voice: 'snare' },
  { re: /rim/i, voice: 'rim' },
  { re: /ride/i, voice: 'ride' },
  { re: /crash|cymbal/i, voice: 'crash' },
  { re: /tom/i, voice: 'tomM' },
  // 泛称 PERC 放在最后：轨道名里的 Closed Hihat / Rim 等具体鼓件名优先于文件名里的 PERC 文件夹名
  { re: /\bperc\b|percussion/i, voice: 'perc' },
];

/** 轨道主音高（出现频次最高的音高，平局取最接近中位音高者），作为采样变调的基准零点 */
export function computeTrackRefMidi(track: ParsedMidiTrackInfo): number {
  const notes = track.notes || [];
  if (!notes.length) return Math.round(track.meanPitch || 60);
  const counts = new Map<number, number>();
  const pitches: number[] = [];
  for (const n of notes) {
    const p = Math.round(n.midi);
    counts.set(p, (counts.get(p) || 0) + 1);
    pitches.push(p);
  }
  pitches.sort((a, b) => a - b);
  const median = pitches[Math.floor(pitches.length / 2)];
  let best = pitches[0];
  let bestCount = -1;
  for (const [p, c] of counts) {
    if (c > bestCount || (c === bestCount && Math.abs(p - median) < Math.abs(best - median))) {
      best = p;
      bestCount = c;
    }
  }
  return best;
}

const TONAL_HAT_NAME_RE = /melodic[-_ ]?(hat|hh)|tonal[-_ ]?(hat|hh)|pitched[-_ ]?(hat|hh)|旋律镲|音调镲|旋律踩镲|音调踩镲/;

/** 判断踩镲轨道是否带有明显的音高/旋律变化（区别于单音高普通踩镲循环） */
export function isPitchedHatTrack(track: ParsedMidiTrackInfo, drumHint: DrumVoice, textLower: string): boolean {
  if (drumHint !== 'chh' && drumHint !== 'ohh') return false;
  if (TONAL_HAT_NAME_RE.test(textLower)) return true;
  if (track.noteCount < 4) return false;
  const span = track.maxPitch - track.minPitch;
  if (span >= 5) return true;
  if (span >= 4) {
    const distinct = new Set(track.notes.map(n => Math.round(n.midi))).size;
    if (distinct >= 4) return true;
  }
  return false;
}

export function resolveTrackTimbre(opts: {
  track: ParsedMidiTrackInfo;
  fileName: string;
  categoryName?: string;
  override: TimbreChoice;
}): TrackTimbreDecision {
  const { track, fileName, categoryName, override } = opts;
  const cat = (categoryName || '').toLowerCase();
  const fn = (fileName || '').toLowerCase();
  const tn = (track.name || '').toLowerCase();
  const text = `${cat} ${tn} ${fn}`;

  // 1. 用户强制指定音色（auto 除外）
  if (override !== 'auto') {
    if (override === 'drums') return { timbre: 'drums', drumHint: 'gm', reason: '用户指定鼓组' };
    if (override === 'tonalhat') {
      const hatMatch = DRUM_WORD_RES.find(d => d.voice === 'ohh' && d.re.test(text));
      return { timbre: 'tonalhat', drumHint: hatMatch ? 'ohh' : 'chh', reason: '用户指定音调踩镲' };
    }
    return { timbre: override, drumHint: 'gm', reason: `用户指定音色` };
  }

  // 2. 10 通道（GM 鼓通道）
  if (track.channels.length > 0 && track.channels.every(ch => ch === 9)) {
    return { timbre: 'drums', drumHint: 'gm', reason: 'MIDI 鼓通道' };
  }

  // 3. 鼓组分类或鼓件关键词
  const isDrumCat = /drum|percussion|打击|鼓/.test(cat) || track.program === 128;
  const matchedDrumWord = DRUM_WORD_RES.find(d => d.re.test(text));

  if (isDrumCat || matchedDrumWord) {
    if (matchedDrumWord) {
      // 带音高/旋律变化的踩镲（变调滚镲、Melodic Hat）自动交给音调踩镲合成器，完整还原音高曲线
      if (isPitchedHatTrack(track, matchedDrumWord.voice, text)) {
        return {
          timbre: 'tonalhat',
          drumHint: matchedDrumWord.voice,
          reason: `音高踩镲识别（${track.minPitch}-${track.maxPitch} 音区变调）`,
        };
      }
      // 明确写了“Clap / HH / Kick”等鼓件的 MIDI（往往音高恒为 60）-> 映射到对应鼓声！
      return { timbre: 'drums', drumHint: matchedDrumWord.voice, reason: `鼓件识别（${matchedDrumWord.voice}）` };
    }
    // 无具体鼓件词，但属于鼓分类/鼓轨 -> GM 鼓映射（单音高且音高偏离常规鼓区时映射到基础鼓）
    const distinct = track.maxPitch - track.minPitch;
    if (distinct <= 2 && (track.meanPitch < 35 || track.meanPitch > 81)) {
      return { timbre: 'drums', drumHint: track.meanPitch < 48 ? 'kick' : 'snare', reason: '鼓循环音区映射' };
    }
    return { timbre: 'drums', drumHint: 'gm', reason: '鼓组分类' };
  }

  // 4. 文件显式声明了 GM Program Change -> 按 GM 乐器族发声
  if (track.programExplicit && track.program != null) {
    return { timbre: gmProgramToTimbre(track.program), drumHint: 'gm', reason: `GM 音色 #${track.program}` };
  }

  // 5. 按分类与轨道/文件名语义分配
  if (/bass|贝斯|sub[-_ ]/.test(cat) || /\bbass\b/.test(tn) || /\bbass\b/.test(fn)) {
    return { timbre: 'bass', drumHint: 'gm', reason: '贝斯分类' };
  }
  if (/chord|和弦|keys?\b/.test(cat)) {
    return { timbre: 'epiano', drumHint: 'gm', reason: '和弦/键盘分类 → 电钢琴' };
  }
  if (/string|弦乐/.test(cat) || /strings?/.test(tn)) {
    return { timbre: 'strings', drumHint: 'gm', reason: '弦乐分类' };
  }
  if (/\bpad\b|氛围/.test(cat) || /\bpad\b/.test(tn)) {
    return { timbre: 'pad', drumHint: 'gm', reason: 'Pad 分类' };
  }
  if (/lead|主音|arp|琶音/.test(cat) || /lead/.test(tn)) {
    return { timbre: 'lead', drumHint: 'gm', reason: '旋律 Lead/琶音分类' };
  }
  if (/pluck|guitar|harp/.test(cat) || /pluck|guitar/.test(tn)) {
    return { timbre: 'pluck', drumHint: 'gm', reason: '拨弦分类' };
  }
  if (/bell|mallet|marimba|kalimba/.test(cat) || /bell|marimba/.test(tn)) {
    return { timbre: 'mallet', drumHint: 'gm', reason: '钟琴/打击旋律' };
  }

  // 6. 音高与节奏密度推断（音域很低 -> 贝斯；高音区密集短音 -> 马林巴；其余 -> 三角钢琴）
  if (track.meanPitch < 45 && track.maxPitch <= 55) {
    return { timbre: 'bass', drumHint: 'gm', reason: '低音区旋律 → 贝斯' };
  }
  let shortCount = 0;
  for (const n of track.notes) if (n.duration < 0.28) shortCount++;
  const shortRatio = track.noteCount > 0 ? shortCount / track.noteCount : 0;
  if (track.meanPitch >= 74 && shortRatio > 0.7) {
    return { timbre: 'mallet', drumHint: 'gm', reason: '高音短音 → 马林巴钟琴' };
  }

  return { timbre: 'piano', drumHint: 'gm', reason: '默认三角钢琴' };
}

export interface PlayNoteEvent {
  time: number;         // 秒
  dur: number;          // 秒
  midi: number;
  vel: number;          // 0..1（含 CC7 音量系数）
  timbre: TimbreId;
  drumVoice: DrumVoice; // timbre === 'drums'（或 tonalhat 的开闭镲标记）时使用的鼓声
  pan: number;          // -1..1
  /** 踩镲/开镲变调参考基准音高：采样变速变调比例 = 2^((midi - hatRefMidi)/12) */
  hatRefMidi?: number;
}

export interface PlaybackPlan {
  duration: number;
  tempoBpm: number | null;
  events: PlayNoteEvent[];          // 按 time 升序
  timbresUsed: TimbreId[];
  timbreReasons: string[];
}

/** 把解析后的整首 MIDI 预先展开成一张按时间排序的统一演奏事件表（运行时调度只需移动整数游标） */
export function buildPlaybackPlan(
  song: ParsedMidiSong,
  opts: { fileName: string; categoryName?: string; override?: TimbreChoice } = { fileName: '' },
): PlaybackPlan {
  const override = opts.override || 'auto';
  const decisionByTrack = new Map<number, TrackTimbreDecision>();
  const refMidiByTrack = new Map<number, number>();
  const openThresholdByTrack = new Map<number, number>();
  for (const tr of song.tracks) {
    const dec = resolveTrackTimbre({
      track: tr,
      fileName: opts.fileName,
      categoryName: opts.categoryName,
      override,
    });
    decisionByTrack.set(tr.trackIndex, dec);
    refMidiByTrack.set(tr.trackIndex, computeTrackRefMidi(tr));
    const avgDur = tr.notes.length ? tr.notes.reduce((s, n) => s + n.duration, 0) / tr.notes.length : 0.05;
    // 开镲轨道默认开镲，只有极短顿音才收紧；闭镲轨道默认闭镲，明显拉长的音符给开镲尾音
    openThresholdByTrack.set(
      tr.trackIndex,
      dec.drumHint === 'ohh'
        ? Math.min(avgDur * 0.5, 0.045)
        : Math.max(0.07, Math.min(0.24, avgDur * 1.75)),
    );
  }

  const events: PlayNoteEvent[] = [];
  const timbresSet = new Set<TimbreId>();
  const reasonsSet = new Set<string>();

  for (const n of song.notes) {
    const dec = decisionByTrack.get(n.trackIndex) || { timbre: 'piano' as TimbreId, drumHint: 'gm' as DrumHint, reason: '' };
    let timbre: TimbreId = dec.timbre;
    let drumVoice: DrumVoice = 'kick';
    let hatRefMidi: number | undefined;

    if (override === 'auto' && n.channel === 9) {
      // 音符位于 10 通道 -> 永远按 GM 鼓组演奏（多音高 GM 鼓轨不受音调镲影响）
      timbre = 'drums';
      drumVoice = gmDrumVoice(n.midi);
      if (drumVoice === 'chh' || drumVoice === 'ohh') {
        hatRefMidi = drumVoice === 'chh' ? 42 : 46;
      }
    } else if (timbre === 'tonalhat') {
      // 音调/变调踩镲：长音符给开镲尾音，短促音符给紧闭镲，闭镲自动闷开镲
      const th = openThresholdByTrack.get(n.trackIndex) ?? 0.1;
      drumVoice = n.duration >= th || (n.duration >= 0.045 && dec.drumHint === 'ohh') ? 'ohh' : 'chh';
      hatRefMidi = refMidiByTrack.get(n.trackIndex) ?? 60;
    } else if (timbre === 'drums') {
      drumVoice = dec.drumHint === 'gm' ? gmDrumVoice(n.midi) : dec.drumHint;
      if (override === 'auto' && dec.drumHint === 'chh' && n.duration > 0.24) drumVoice = 'ohh';
      if (drumVoice === 'chh' || drumVoice === 'ohh') {
        const fallbackRef = drumVoice === 'chh' ? 42 : 46;
        hatRefMidi = dec.drumHint === 'chh' || dec.drumHint === 'ohh'
          ? (refMidiByTrack.get(n.trackIndex) ?? fallbackRef)
          : fallbackRef;
      }
    } else if (override === 'auto' && n.programExplicit && n.program !== (song.tracks.find(t => t.trackIndex === n.trackIndex)?.program ?? null)) {
      // 曲目中途发生 Program Change 时跟随新音色（明确非鼓的情况下）
      timbre = gmProgramToTimbre(n.program);
    }

    let pan = n.pan;
    if (timbre === 'bass') pan *= 0.2; // 低频保持居中
    else if (timbre === 'piano' && pan === 0) pan = Math.max(-0.3, Math.min(0.3, ((n.midi - 64) / 64) * 0.28));

    timbresSet.add(timbre);
    if (dec.reason) reasonsSet.add(dec.reason);

    events.push({
      time: n.time,
      dur: n.duration,
      midi: n.midi,
      vel: Math.max(0.04, Math.min(1, n.velocity * n.volumeScale)),
      timbre,
      drumVoice,
      pan,
      ...(hatRefMidi !== undefined ? { hatRefMidi } : {}),
    });
  }

  events.sort((a, b) => a.time - b.time);
  return {
    duration: song.duration,
    tempoBpm: song.tempoBpm,
    events,
    timbresUsed: Array.from(timbresSet),
    timbreReasons: Array.from(reasonsSet),
  };
}

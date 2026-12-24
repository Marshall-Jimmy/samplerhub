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
  | 'pluck' | 'mallet' | 'organ' | 'brass' | 'flute' | 'drums';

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
  { re: /open[-_ ]?hat|\bohh\b/i, voice: 'ohh' },
  { re: /\bhh\b|hi[-_ ]?hat|hihat|\bhats?\b|closed[-_ ]?hat/i, voice: 'chh' },
  { re: /kick|\b808\b(?!\s*bass)/i, voice: 'kick' },
  { re: /snare|\bsd\b/i, voice: 'snare' },
  { re: /rim/i, voice: 'rim' },
  { re: /ride/i, voice: 'ride' },
  { re: /crash|cymbal/i, voice: 'crash' },
  { re: /tom/i, voice: 'tomM' },
];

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
  drumVoice: DrumVoice; // timbre === 'drums' 时使用的具体鼓声
  pan: number;          // -1..1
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
  for (const tr of song.tracks) {
    decisionByTrack.set(tr.trackIndex, resolveTrackTimbre({
      track: tr,
      fileName: opts.fileName,
      categoryName: opts.categoryName,
      override,
    }));
  }

  const events: PlayNoteEvent[] = [];
  const timbresSet = new Set<TimbreId>();
  const reasonsSet = new Set<string>();

  for (const n of song.notes) {
    const dec = decisionByTrack.get(n.trackIndex) || { timbre: 'piano' as TimbreId, drumHint: 'gm' as DrumHint, reason: '' };
    let timbre: TimbreId = dec.timbre;
    let drumVoice: DrumVoice = 'kick';

    if (override === 'auto') {
      // 音符位于 10 通道 -> 永远按鼓组演奏
      if (n.channel === 9) {
        timbre = 'drums';
        drumVoice = gmDrumVoice(n.midi);
      } else if (timbre === 'drums') {
        drumVoice = dec.drumHint === 'gm' ? gmDrumVoice(n.midi) : dec.drumHint;
        // 闭镲轨道中特别长的音符自然变成开镲
        if (dec.drumHint === 'chh' && n.duration > 0.24) drumVoice = 'ohh';
      } else if (n.programExplicit && n.program !== (song.tracks.find(t => t.trackIndex === n.trackIndex)?.program ?? null)) {
        // 曲目中途发生 Program Change 时跟随新音色（明确非鼓的情况下）
        timbre = gmProgramToTimbre(n.program);
      }
    } else if (timbre === 'drums') {
      drumVoice = dec.drumHint === 'gm' ? gmDrumVoice(n.midi) : dec.drumHint;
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

/**
 * Stacks 纯函数层：元数据解析、调性/速度兼容打分、Loop 拍数推断、简易 BPM 检测与槽位组合。
 * 不依赖浏览器 / AudioContext，可直接在 Vitest 中测试。
 */
import { keyCompatibility, type AiMusicPlan, type GroupRole } from '../aiMusicAdvisor';
import { tr } from '../../i18n/uiLang';
import { computeSemitonesForTarget, parseMusicalKey, toCompactKey } from '@shared/audio/keyTheory';
import {
  MAX_STACK_LAYERS,
  stackRoleLabel,
  type OnlineSampleItem,
  type StackCandidate,
  type StackLayer,
} from './stackTypes';

export interface OnlineScore {
  score: number;
  kwScore: number;
  keyKind: import('../aiMusicAdvisor').KeyAffinityKind;
  bpmScore: number;
  sourceBpm: number | null;
  sourceKey: string | null;
}

const normalizeText = (s: string) => s.toLowerCase().replace(/[_.\-()[\]{}]/g, ' ').replace(/\s+/g, ' ');

/** 解析在线采样的 BPM（优先 Splice extras.bpm，其次文件名/标签中的 140bpm 文本） */
export function parseSampleBpm(sample: Pick<OnlineSampleItem, 'name' | 'extras' | 'tags' | 'description'>): number | null {
  const rawExtra = sample.extras?.bpm;
  if (rawExtra) {
    const n = Number(String(rawExtra).replace(/[^\d.]/g, ''));
    if (Number.isFinite(n) && n >= 40 && n <= 260) return Math.round(n * 10) / 10;
  }
  const text = `${sample.name || ''} ${(sample.tags || []).join(' ')} ${sample.description || ''}`;
  const m = text.match(/(?:^|[^0-9])(\d{2,3})(?:\.\d+)?\s*bpm/i);
  if (m) {
    const n = Number(m[1]);
    if (n >= 50 && n <= 240) return n;
  }
  return null;
}

/** 解析在线采样的调性并规范化为紧凑写法（如 "C min" -> "Cmin"，"C#maj" -> "C#"） */
export function parseSampleKey(sample: Pick<OnlineSampleItem, 'name' | 'extras' | 'tags' | 'description'>): string | null {
  const raw = sample.extras?.key;
  if (raw && String(raw).trim() && String(raw).trim().toLowerCase() !== 'unknown' && String(raw).trim() !== '无') {
    const p = parseMusicalKey(String(raw));
    if (p) return toCompactKey(String(raw));
  }
  // 文件名分隔符内的调名（避免匹配普通英文单词）
  const name = sample.name || '';
  const re = /(?:^|[\s_\-([])([A-G](?:#|b|♯|♭)?)(min|minor|maj|major|m|M)?(?=$|[\s_\-)\].,])/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(name)) !== null) {
    const token = `${match[1]}${match[2] || ''}`;
    const p = parseMusicalKey(token);
    if (p) return toCompactKey(token);
  }
  for (const tag of sample.tags || []) {
    const p = parseMusicalKey(tag);
    if (p && tag.trim().length <= 7) return toCompactKey(tag);
  }
  return null;
}

/** 根据名称、标签与分类推断分层角色 */
export function inferRoleFromSample(sample: Pick<OnlineSampleItem, 'name' | 'tags' | 'description' | 'extras'>): GroupRole {
  const text = normalizeText(`${sample.name} ${(sample.tags || []).join(' ')} ${sample.description || ''} ${sample.extras?.category || ''}`);
  const has = (re: RegExp) => re.test(text);
  if (has(/\b(kick|bd|bassdrum)\b/)) return 'kick';
  if (has(/\b(snare|clap|sd|rimshot|rim|snap)\b/)) return 'snare';
  if (has(/\b(hi ?hat|hihat|hh|openhat|closedhat|ride|cymbal)\b/)) return 'hat';
  if (has(/\b(808|bass|sub|reese|log ?drum|bassline|low end)\b/)) return 'bass';
  if (has(/\b(pad|drone|ambient|atmosphere)\b/)) return 'pad';
  if (has(/\b(vocal|vox|voice|choir|chant|acapella|vocal chop)\b/)) return 'vocal';
  if (has(/\b(perc|percussion|conga|bongo|shaker|tom|tambourine|cowbell|woodblock)\b/)) return 'perc';
  if (has(/\b(fx|sfx|riser|impact|sweep|texture|noise|vinyl|crackle|foley|effect)\b/)) return 'fx';
  if (has(/\b(piano|keys|rhodes|keyboard|guitar|melody|synth|lead|pluck|chord|bell|marimba|flute|brass|string|arp)\b/)) return 'melody';
  return sample.extras?.category === 'loop' ? 'melody' : 'perc';
}

/** 鼓组类不自动转调（保留打击原音色），贝斯/旋律/Pad/人声按调性自动转调 */
export function isDefaultAutoPitchRole(role: GroupRole): boolean {
  return role === 'bass' || role === 'melody' || role === 'pad' || role === 'vocal';
}

export function makeStackLayer(sample: OnlineSampleItem, role?: GroupRole): StackLayer {
  const r = role || inferRoleFromSample(sample);
  return {
    uid: `layer-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    role: r,
    sample,
    volume: 0.5,
    pan: 0,
    muted: false,
    solo: false,
    autoPitch: isDefaultAutoPitchRole(r),
    pitchOffset: 0,
    numBars: estimateNumBars(sample),
  };
}

/** 计算一个 Loop 在小节网格上占据的拍数（已知 BPM 时按真实整数拍四舍五入，支持 1–64 拍含 12/24/32 拍） */
export function estimateNumBars(sample: Pick<OnlineSampleItem, 'duration' | 'extras' | 'tags' | 'name' | 'description'>): number {
  const beats = estimateLoopBeats(sample.duration, parseSampleBpm(sample));
  return Math.max(1, Math.min(16, Math.round(beats / 4)));
}

export function getProjectCycleBeats(project: { layers: Array<{ numBars?: number }>; bars?: number }): number {
  if (!project.layers.length) return (project.bars || 4) * 4;
  const maxBars = Math.max(1, ...project.layers.map(l => (l.numBars && l.numBars > 0 ? Math.min(16, l.numBars) : 4)));
  return maxBars * 4;
}

export function estimateLoopBeats(durationSec: number, bpm: number | null | undefined): number {
  if (!Number.isFinite(durationSec) || durationSec <= 0) return 8;
  if (bpm && Number.isFinite(bpm) && bpm > 0) {
    const rawBeats = (durationSec * bpm) / 60;
    // 源时长扣除 MP3 编码器约 25ms 头尾零头后四舍五入到最近整数拍（不再局限于 1/2/4/8/16，32 拍等长 Loop 不再被腰斩）
    const adjusted = Math.max(0.8, rawBeats - (durationSec > 3 ? 0.08 : 0));
    return Math.max(1, Math.min(64, Math.round(adjusted)));
  }
  const rawBeats = (durationSec * 120) / 60;
  const candidates = [1, 2, 3, 4, 6, 8, 12, 16, 24, 32];
  let best = 8;
  let bestCost = Infinity;
  for (const c of candidates) {
    const cost = Math.abs(c - rawBeats) / c;
    if (cost < bestCost) { bestCost = cost; best = c; }
  }
  return best;
}

export function isOneShotLayer(layer: StackLayer): boolean {
  if (layer.stepBeats && layer.stepBeats.length > 0) return true;
  if (layer.sample.extras?.category === 'loop') return false;
  if (layer.sample.extras?.category === 'oneshot') {
    return layer.sample.duration < 6;
  }
  if (layer.role === 'kick' || layer.role === 'snare' || layer.role === 'hat') {
    return layer.sample.duration > 0 && layer.sample.duration < 3.5 && !parseSampleBpm(layer.sample);
  }
  return false;
}

/** 短 One-shot 在一个 4/4 小节内的触发拍位（0 起算） */
export function oneShotStepPattern(role: GroupRole): number[] {
  switch (role) {
    case 'kick': return [0, 2];
    case 'snare': return [2];
    case 'hat': return [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5];
    case 'perc': return [0.75, 1.5, 2.75, 3.5];
    default: return [0];
  }
}

/** 层实际使用的触发拍位：优先自定义 stepBeats（音序器/鼓垫自编节奏），回退角色内置节奏 */
export function getLayerOneShotPattern(layer: Pick<StackLayer, 'stepBeats' | 'role'>): number[] {
  if (layer.stepBeats && layer.stepBeats.length > 0) return layer.stepBeats;
  return oneShotStepPattern(layer.role);
}

/** 当前 Layer 循环占多少拍（用于无缝循环偏移） */
export function getLayerLoopBeats(layer: StackLayer): number {
  const extraBeats = Number(layer.sample.extras?.beats || 0);
  if (Number.isFinite(extraBeats) && extraBeats >= 1 && extraBeats <= 64) {
    return Math.round(extraBeats);
  }
  const bpm = parseSampleBpm(layer.sample);
  if (bpm) return estimateLoopBeats(layer.sample.duration, bpm);
  if (layer.numBars && layer.numBars > 0) {
    return Math.min(64, Math.max(1, layer.numBars) * 4);
  }
  return estimateLoopBeats(layer.sample.duration, bpm);
}

/** 计算当前 Layer 相对 Stack 目标调需要的半音偏移（自动调性匹配 + 手动偏移） */
export function computeLayerSemitones(layer: StackLayer, targetKey: string): number {
  let auto = 0;
  if (layer.autoPitch && isDefaultAutoPitchRole(layer.role)) {
    const srcKey = parseSampleKey(layer.sample);
    const t = parseMusicalKey(targetKey);
    if (srcKey && t) {
      auto = computeSemitonesForTarget(srcKey, t.rootPc);
      auto = Math.max(-7, Math.min(7, Math.round(auto)));
    }
  }
  return Math.max(-24, Math.min(24, auto + (layer.pitchOffset || 0)));
}

/**
 * 在线采样对某一分层的兼容打分（0~95 分）：
 * 关键词匹配（0..40）+ BPM 接近度含半速/倍速容差（0..28）+ 调性亲和度（0..26，鼓组给中性 14）。
 */
export function scoreOnlineCandidate(
  sample: OnlineSampleItem,
  group: { role: GroupRole; type: 'loop' | 'oneshot' | 'any'; keywords: string[]; pitchMatched: boolean },
  plan: Pick<AiMusicPlan, 'bpm' | 'bpmMin' | 'bpmMax' | 'keys'>,
  opts: { detectedBpm?: number | null } = {},
): OnlineScore {
  const fileText = normalizeText(sample.name || '');
  const tagText = (sample.tags || []).map(t => String(t || '').toLowerCase()).join(' ');
  const extraText = normalizeText(`${sample.description || ''} ${sample.extras?.pack || ''} ${sample.extras?.category || ''}`);
  const allText = `${fileText} ${tagText} ${extraText}`;

  let kwScore = 0;
  group.keywords.forEach((kw, idx) => {
    const cleanKw = normalizeText(kw).trim();
    if (!cleanKw) return;
    const subTokens = cleanKw.split(' ').filter(t => t.length >= 2);
    if (fileText.includes(cleanKw)) kwScore += idx === 0 ? 24 : 11;
    else if (subTokens.length > 1 && subTokens.every(t => allText.includes(t))) kwScore += idx === 0 ? 20 : 9;
    else if (allText.includes(cleanKw)) kwScore += idx === 0 ? 16 : 8;
    else if (subTokens.some(t => t.length >= 4 && fileText.includes(t))) kwScore += idx === 0 ? 12 : 4;
  });
  // 角色基础词的命中补偿（避免纯 Loop 命名如 "Melodic" 没有精确长词而零分）
  const roleHintRe: Record<GroupRole, RegExp> = {
    kick: /kick|drum/, snare: /snare|clap/, hat: /hat/, perc: /perc|drum|conga|shaker/,
    bass: /bass|808|sub/, melody: /loop|synth|piano|keys|guitar|bell|lead|pluck/,
    vocal: /vocal|vox|voice|choir/, fx: /fx|sfx|texture|riser|impact|ambient|pad/, pad: /pad|ambient|chord|keys|atmos/,
  };
  if (roleHintRe[group.role]?.test(allText)) kwScore = Math.max(kwScore, 10);
  kwScore = Math.min(40, kwScore);

  const sourceBpm = parseSampleBpm(sample) || (opts.detectedBpm && opts.detectedBpm > 0 ? Math.round(opts.detectedBpm) : null);
  const sourceKey = parseSampleKey(sample);
  const oneShot = group.type === 'oneshot' || group.role === 'kick' || group.role === 'snare' || group.role === 'hat';

  let bpmScore = 14;
  if (!oneShot && sourceBpm) {
    const dMain = Math.abs(sourceBpm - plan.bpm);
    // 官方 MCP BPM 指导：避免极端时间伸缩，半/倍速只作次选，优先原速接近
    const dHalf = Math.abs(sourceBpm / 2 - plan.bpm) * 1.75;
    const dDouble = Math.abs(sourceBpm * 2 - plan.bpm) * 1.75;
    const d = Math.min(dMain, dHalf, dDouble);
    const halfRange = Math.max(6, (plan.bpmMax - plan.bpmMin) / 2);
    bpmScore = d <= halfRange
      ? Math.round(28 - (d / halfRange) * 8)
      : Math.max(0, Math.round(16 - (d - halfRange) * 1.2));
  } else if (oneShot) {
    bpmScore = 20;
  }

  const kc = group.pitchMatched && sourceKey
    ? keyCompatibility(sourceKey, plan.keys)
    : { score: group.pitchMatched ? 4 : 14, kind: 'none' as const };

  let quality = 0;
  const cat = sample.extras?.category || '';
  if (group.type === 'loop') {
    if (cat === 'loop') quality += 8;
    else if (sample.duration >= 2 && sample.duration <= 45) quality += 5;
    if (sample.duration < 1.2 && cat !== 'oneshot') quality -= 8;
  } else if (group.type === 'oneshot') {
    if (cat === 'oneshot') quality += 6;
    if (sample.duration >= 0.03 && sample.duration <= 3) quality += 6;
    else if (sample.duration > 5) quality -= 8;
  } else {
    if (sample.duration >= 0.5 && sample.duration <= 40) quality += 4;
  }
  if (sourceBpm) quality += 3;
  // 官方鼓组 grooves 规则：鼓组律动槽优先完整 groove，而不是零散单击音色
  if (group.role === 'perc' && group.type === 'loop' && /groove|grooves|beat loop|drum loop/.test(allText)) quality += 7;
  if (group.pitchMatched && sourceKey) quality += 3;
  // 非循环短音效用于旋律/贝斯槽位时降权
  if (cat === 'oneshot' && (group.role === 'melody' || group.role === 'bass' || group.role === 'pad') && group.type === 'loop') {
    quality -= 20;
  }

  return {
    score: Math.max(0, Math.round(kwScore + bpmScore + kc.score + quality)),
    kwScore,
    keyKind: kc.kind,
    bpmScore,
    sourceBpm,
    sourceKey,
  };
}

// ── Stacks 槽位规划与组合 ─────────────────────────────────────────────────────

export interface StackSlotPlan {
  key: string;
  title: string;
  role: GroupRole;
  type: 'loop' | 'oneshot' | 'any';
  pitchMatched: boolean;
  keywords: string[];
}

/** 把 AI 编曲计划（可能偏 one-shot）映射为 Splice Stacks 风格的「全 Loop 叠层」8 槽位方案 */
export function buildStackSlotPlan(plan: AiMusicPlan, count = 6): StackSlotPlan[] {
  const genreWord = (plan.genre || plan.genreZh || '').toLowerCase().trim();
  const byRole = (roles: GroupRole[]) => plan.groups.filter(g => roles.includes(g.role)).flatMap(g => g.keywords).slice(0, 5);
  const kw = (...parts: string[]) => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const p of parts) {
      const s = p.trim();
      if (!s) continue;
      const k = s.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(s);
      if (out.length >= 6) break;
    }
    return out;
  };

  const slots: StackSlotPlan[] = [
    { key: 'drums', title: tr('鼓组 Loop', 'Drum Loop'), role: 'perc', type: 'loop', pitchMatched: false,
      keywords: kw(`${genreWord} drum loop`, 'drum loop', 'drum groove') },
    { key: 'hat', title: tr('踩镲 / Perc Loop', 'Hi-Hat / Perc Loop'), role: 'hat', type: 'loop', pitchMatched: false,
      keywords: kw('hi hat loop', 'hihat loop', 'perc loop') },
    { key: 'bass', title: tr('贝斯 Loop', 'Bass Loop'), role: 'bass', type: 'loop', pitchMatched: true,
      keywords: kw(`${genreWord} bass loop`, 'bass loop', ...byRole(['bass']).slice(0, 1)) },
    { key: 'melody', title: tr('旋律 Loop', 'Melody Loop'), role: 'melody', type: 'loop', pitchMatched: true,
      keywords: kw(`${genreWord} melody loop`, 'melody loop', ...byRole(['melody']).slice(0, 1)) },
    { key: 'keys', title: tr('和弦 / 键盘 Loop', 'Chord / Keys Loop'), role: 'pad', type: 'loop', pitchMatched: true,
      keywords: kw('rhodes loop', 'electric piano loop', 'keys loop') },
    { key: 'pad', title: tr('铺底 / 氛围 Loop', 'Pad / Ambient Loop'), role: 'pad', type: 'loop', pitchMatched: true,
      keywords: kw('pad loop', 'ambient pad loop') },
    { key: 'vocal', title: tr('人声 Chop Loop', 'Vocal Chop Loop'), role: 'vocal', type: 'loop', pitchMatched: false,
      keywords: kw('vocal chop loop', 'vocal loop') },
    { key: 'fx', title: tr('纹理 FX Loop', 'Texture / FX Loop'), role: 'fx', type: 'loop', pitchMatched: false,
      keywords: kw('vinyl texture loop', 'texture loop') },
  ];
  return slots.slice(0, Math.max(1, Math.min(MAX_STACK_LAYERS, count))).map(s => ({
    key: s.key,
    title: s.title || stackRoleLabel(s.role),
    role: s.role,
    type: s.type,
    pitchMatched: s.pitchMatched,
    keywords: s.keywords.length ? s.keywords : [s.title],
  }));
}

/**
 * 从各槽位的候选池挑出一整套 Layer：
 * - 去重（同一采样不重复叠）
 * - 包名多样性（软惩罚同一 pack 连续出现）
 * - 旋律类若知道调，优先挑与目标调根音接近者（可在选择后自动转调，所以同五度/关系调优先）
 */
export function selectStackComposition(
  slotPools: Array<{ slot: StackSlotPlan; pool: StackCandidate[] }>,
  opts: { targetKey: string; maxLayers?: number } = { targetKey: 'Cmin' },
): Array<{ slot: StackSlotPlan; candidate: StackCandidate }> {
  const usedSampleIds = new Set<string>();
  const usedPacks: Record<string, number> = {};
  const out: Array<{ slot: StackSlotPlan; candidate: StackCandidate }> = [];
  const max = opts.maxLayers ?? MAX_STACK_LAYERS;

  for (const { slot, pool } of slotPools) {
    if (out.length >= max) break;
    let best: { c: StackCandidate; rank: number } | null = null;
    for (const c of pool.slice(0, 40)) {
      if (usedSampleIds.has(c.sample.id)) continue;
      const pack = (c.sample.extras?.pack || '').toLowerCase();
      let rank = c.score;
      if (pack) rank -= (usedPacks[pack] || 0) * 12;
      if (!best || rank > best.rank) best = { c, rank };
    }
    if (!best) continue;
    usedSampleIds.add(best.c.sample.id);
    const pack = (best.c.sample.extras?.pack || '').toLowerCase();
    if (pack) usedPacks[pack] = (usedPacks[pack] || 0) + 1;
    out.push({ slot, candidate: best.c });
  }
  return out;
}

// ── 轻量 BPM 检测（用于没有 BPM 元数据的在线渠道）────────────────────────────

/**
 * 基于能量包络通量自相关的 BPM 估计（离线分析前 ~20 秒即可）。
 * 返回归一化到 [80, 170] 区间的 BPM 与置信度 [0,1]；信号无明显节拍时返回 null。
 */
export function detectSimpleBpm(mono: Float32Array, sampleRate: number, maxSeconds = 20): { bpm: number; confidence: number } | null {
  if (!mono.length || sampleRate <= 0) return null;
  const len = Math.min(mono.length, Math.floor(sampleRate * maxSeconds));
  const hop = Math.max(1, Math.round(sampleRate / 200)); // 200 Hz envelope
  const frames = Math.floor(len / hop);
  if (frames < 60) return null;

  const energy = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    let sum = 0;
    const base = f * hop;
    for (let j = 0; j < hop; j++) {
      const v = mono[base + j] || 0;
      sum += v * v;
    }
    energy[f] = Math.sqrt(sum / hop);
  }
  // 正半波差分通量
  const flux = new Float32Array(frames);
  let meanFlux = 0;
  for (let f = 1; f < frames; f++) {
    const d = energy[f] - energy[f - 1];
    flux[f] = d > 0 ? d : 0;
    meanFlux += flux[f];
  }
  meanFlux /= frames;
  if (meanFlux < 1e-5) return null;
  for (let f = 0; f < frames; f++) flux[f] = Math.max(0, flux[f] - meanFlux * 0.5);

  const envSr = 200;
  const minLag = Math.floor((envSr * 60) / 190); // 190 BPM
  const maxLag = Math.ceil((envSr * 60) / 60); // 60 BPM
  let bestLag = minLag;
  let bestCorr = 0;
  let corrSum = 0;
  const scores: Array<{ lag: number; corr: number }> = [];
  for (let lag = minLag; lag <= maxLag; lag++) {
    let c = 0;
    let count = 0;
    for (let i = lag; i < frames; i += 2) {
      c += flux[i] * flux[i - lag];
      count++;
    }
    c = count > 0 ? c / count : 0;
    scores.push({ lag, corr: c });
    corrSum += c;
    if (c > bestCorr) {
      bestCorr = c;
      bestLag = lag;
    }
  }
  const avgCorr = corrSum / Math.max(1, scores.length);
  const confidence = bestCorr > 0 ? Math.min(1, (bestCorr - avgCorr) / (bestCorr + 1e-9)) : 0;
  if (confidence < 0.2) return null;

  // 抛物线插值提高精度
  let refined = bestLag;
  for (let i = 0; i < scores.length; i++) {
    if (scores[i].lag === bestLag && i > 0 && i < scores.length - 1) {
      const y0 = scores[i - 1].corr, y1 = scores[i].corr, y2 = scores[i + 1].corr;
      const denom = y0 - 2 * y1 + y2;
      if (Math.abs(denom) > 1e-12) refined = bestLag + 0.5 * (y0 - y2) / denom;
      break;
    }
  }
  let bpm = (envSr * 60) / refined;
  // 折叠到 [80, 170] 常用区间
  while (bpm < 80) bpm *= 2;
  while (bpm >= 170) bpm /= 2;
  return { bpm: Math.round(bpm * 10) / 10, confidence: Math.round(confidence * 100) / 100 };
}

// ── 官方规则对齐：兼容 Loop 判定、自然语言改栈（update_stack）────────────────────

export type StackTargetKind = 'drums' | 'hat' | 'bass' | 'melody' | 'keys' | 'pad' | 'vocal' | 'fx';

/** 判断是否为可作为 Stack 种子的 Loop（官方：种子必须是 loop，1/2/4/8 小节且 <30s） */
export function isValidSeedLoop(sample: OnlineSampleItem): boolean {
  if (sample.extras?.category === 'oneshot') return false;
  if (sample.duration > 30.5) return false;
  if (sample.extras?.category === 'loop') return sample.duration >= 0.8;
  return sample.duration >= 1.6;
}

/**
 * 边放边逛时的兼容加号规则（官方 FAQ：Stack 播放时，+ 只对兼容的 Loop 出现）。
 * Loop 原速在目标 BPM ±20% 内（或半/倍速后落在 ±20% 内）视为节拍兼容；调性由引擎平滑转调。
 */
export function isCompatibleLoopForStack(
  sample: OnlineSampleItem,
  stackBpm: number,
): { ok: boolean; reason?: string } {
  if (sample.source === 'recording') return { ok: true };
  if (sample.extras?.category === 'oneshot') return { ok: false, reason: tr('Stacks 叠加的是 Loop；One-shot 单发音请用作鼓组触发或下载使用', 'Stacks layers loops; use one-shots as drum triggers or download them') };
  const bpm = parseSampleBpm(sample);
  if (bpm && stackBpm > 0) {
    const candidates = [bpm, bpm * 2, bpm / 2];
    const best = Math.min(...candidates.map(c => Math.abs(c - stackBpm)));
    if (best / stackBpm > 0.2) {
      return { ok: false, reason: tr('Loop 原速 {{bpm}} BPM 超出当前 {{target}} BPM 的 ±20% 兼容区间', 'Loop tempo {{bpm}} BPM is outside the ±20% compatible range of {{target}} BPM').replace('{{bpm}}', String(bpm)).replace('{{target}}', String(Math.round(stackBpm))) };
    }
  }
  if (!isValidSeedLoop(sample) && (sample.duration || 0) > 30.5) return { ok: false, reason: tr('采样超过 30 秒，不适合作为 Loop 叠层', 'Sample is longer than 30 seconds and not suitable as a loop layer') };
  return { ok: true };
}

export function stackTargetLabel(kind: StackTargetKind): string {
  const m: Record<StackTargetKind, string> = {
    drums: '鼓组 Loop', hat: '踩镲 / Perc Loop', bass: '贝斯 Loop', melody: '旋律 Loop',
    keys: '和弦 / 键盘 Loop', pad: '铺底 / 氛围 Loop', vocal: '人声 Loop', fx: '纹理 FX Loop',
  };
  return m[kind];
}

export function kindToRole(kind: StackTargetKind): GroupRole {
  const m: Record<StackTargetKind, GroupRole> = {
    drums: 'perc', hat: 'hat', bass: 'bass', melody: 'melody',
    keys: 'pad', pad: 'pad', vocal: 'vocal', fx: 'fx',
  };
  return m[kind];
}

/** 在现有层里找到某乐器槽位对应的层下标（区分和弦 Keys 与铺底 Pad） */
export function findLayerIndexForTarget(layers: StackLayer[], kind: StackTargetKind): number {
  const lbl = (l: StackLayer) => l.slotLabel || '';
  if (kind === 'keys') {
    const i = layers.findIndex(l => /和弦|键盘|Keys|keys/i.test(lbl(l)));
    if (i >= 0) return i;
    return layers.findIndex(l => l.role === 'pad');
  }
  if (kind === 'pad') {
    const i = layers.findIndex(l => /铺底|氛围|Pad/i.test(lbl(l)));
    if (i >= 0) return i;
    return layers.findIndex(l => l.role === 'pad');
  }
  if (kind === 'drums') {
    const i = layers.findIndex(l => l.role === 'perc' || /鼓组/i.test(lbl(l)));
    if (i >= 0) return i;
    return layers.findIndex(l => l.role === 'kick');
  }
  const role = kindToRole(kind);
  return layers.findIndex(l => l.role === role);
}

export interface ParsedStackInstruction {
  bpm?: number;
  swapTargets: StackTargetKind[];
  removeTargets: StackTargetKind[];
  keywords: string[];
}

/** 把自然语言改栈指令解析为结构化操作（对标 Splice MCP update_stack 示例） */
export function parseStackInstruction(text: string): ParsedStackInstruction {
  const t = text.toLowerCase();
  const out: ParsedStackInstruction = { swapTargets: [], removeTargets: [], keywords: [] };

  const bpmMatch = text.match(/(\d{2,3}(?:\.\d+)?)\s*bpm/i) || text.match(/bpm\D{0,6}(\d{2,3})/i);
  if (bpmMatch) {
    const n = Number(bpmMatch[1]);
    if (n >= 40 && n <= 240) out.bpm = Math.round(n);
  }

  const pairs: Array<[StackTargetKind, RegExp]> = [
    ['drums', /(鼓组|鼓|drums?|groove)(?!.*踩镲)|底鼓|kick/],
    ['hat', /(踩镲|hats?|hi[\s-]?hat|hh)/],
    ['bass', /(贝斯|bass|808|sub)/],
    ['melody', /(旋律|主奏|lead|melody)/],
    ['keys', /(键盘|和弦|钢琴|keys?|piano|chords?|rhodes)/],
    ['pad', /(铺底|氛围|pads?|ambient)/],
    ['vocal', /(人声|vocal|vox|歌声)/],
    ['fx', /(\bfx\b|音效|纹理|texture)/],
  ];
  const isRemoveIntent = /(删|去掉|移除|拿掉|remove|delete)/.test(t);
  const isSwapIntent = /(换|替换|改成|swap|replace|change|换点|来点)/.test(t);
  // 若含 BPM 修改且没有其他换/删动词，纯调速不改层
  const hasVerb = isRemoveIntent || isSwapIntent || /(punchy|dark|warm|soft|bright|冲击力|暗|暖|亮|柔和)/.test(t);

  for (const [kind, re] of pairs) {
    if (!re.test(t)) continue;
    if (isRemoveIntent && !isSwapIntent) out.removeTargets.push(kind);
    else if (hasVerb || !out.bpm) out.swapTargets.push(kind);
  }
  // 去重保持顺序
  out.swapTargets = Array.from(new Set(out.swapTargets));
  out.removeTargets = Array.from(new Set(out.removeTargets));

  const kwMap: Array<[RegExp, string[]]> = [
    [/punchy|冲击|更有力|更重|heavy|hard/, ['punchy', 'hard']],
    [/dark|更暗|暗黑|阴暗/, ['dark', 'moody']],
    [/warm|更暖|温暖|暖一点/, ['warm', 'analog']],
    [/soft|柔和|更柔|温柔|smooth/, ['soft', 'smooth']],
    [/jazz|爵士/, ['jazz', 'jazzy']],
    [/bright|更亮|明亮/, ['bright', 'sparkling']],
  ];
  for (const [re, kws] of kwMap) {
    if (re.test(t)) out.keywords.push(...kws);
  }
  return out;
}

export function keywordsForTargetKind(kind: StackTargetKind): string[] {
  const map: Record<StackTargetKind, string[]> = {
    drums: ['drum groove loop', 'full drum loop grooves', 'drum loop'],
    hat: ['hi hat loop', 'grooves hats', 'perc loop'],
    bass: ['bass loop', 'bassline loop grooves'],
    melody: ['melodic loop', 'synth melody loop'],
    keys: ['keys loop', 'electric piano chords loop', 'rhodes loop'],
    pad: ['pad loop', 'ambient synth pad loop'],
    vocal: ['vocal chop loop', 'vocal loop'],
    fx: ['fx loop', 'ambient texture loop'],
  };
  return map[kind];
}

/** 官方 seedLocked：锁定状态下的种子层禁止换层/删除 */
export function isStackLayerLocked(project: { seedId?: string; seedLocked?: boolean }, layer: StackLayer): boolean {
  if (layer.locked) return true;
  return Boolean(project.seedLocked && project.seedId && layer.sample.id === project.seedId);
}

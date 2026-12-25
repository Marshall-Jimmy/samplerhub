/**
 * Stacks 纯函数层：元数据解析、调性/速度兼容打分、Loop 拍数推断、简易 BPM 检测与槽位组合。
 * 不依赖浏览器 / AudioContext，可直接在 Vitest 中测试。
 */
import { keyCompatibility, type AiMusicPlan, type GroupRole } from '../aiMusicAdvisor';
import { computeSemitonesForTarget, parseMusicalKey, toCompactKey } from '@shared/audio/keyTheory';
import {
  MAX_STACK_LAYERS,
  STACK_ROLE_LABELS,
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
    volume: 0.85,
    pan: 0,
    muted: false,
    solo: false,
    autoPitch: isDefaultAutoPitchRole(r),
    pitchOffset: 0,
  };
}

/** 计算一个 Loop 在小节网格上占据的拍数（优先 1/2/4/8/16/32 拍等自然长度） */
export function estimateLoopBeats(durationSec: number, bpm: number | null | undefined): number {
  if (!Number.isFinite(durationSec) || durationSec <= 0) return 8;
  const tempo = bpm && bpm > 0 ? bpm : 120;
  const rawBeats = (durationSec * tempo) / 60;
  if (rawBeats < 0.75) return 1;
  const candidates = [1, 2, 3, 4, 6, 8, 12, 16, 24, 32, 64];
  let best = 4;
  let bestCost = Infinity;
  for (const c of candidates) {
    const relErr = Math.abs(c - rawBeats) / c;
    const cost = relErr + (c % 4 !== 0 && c % 2 !== 0 ? 0.05 : 0);
    if (cost < bestCost) {
      bestCost = cost;
      best = c;
    }
  }
  return best;
}

/** 是否为短 One-shot（在 Stacks 里按角色编入节拍触发而非长 Loop 循环） */
export function isOneShotLayer(layer: StackLayer): boolean {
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

/** 当前 Layer 循环占多少拍（用于无缝循环偏移） */
export function getLayerLoopBeats(layer: StackLayer): number {
  const extraBeats = Number(layer.sample.extras?.beats || 0);
  if (Number.isFinite(extraBeats) && extraBeats >= 1 && extraBeats <= 64) {
    return extraBeats;
  }
  const bpm = parseSampleBpm(layer.sample);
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
    const dHalf = Math.abs(sourceBpm / 2 - plan.bpm) * 1.15;
    const dDouble = Math.abs(sourceBpm * 2 - plan.bpm) * 1.15;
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
    { key: 'drums', title: '鼓组 Loop', role: 'perc', type: 'loop', pitchMatched: false,
      keywords: kw(`${genreWord} drum loop`, ...byRole(['kick', 'perc']).map(k => `${k} loop`), 'drum loop') },
    { key: 'hat', title: '踩镲 / Perc Loop', role: 'hat', type: 'loop', pitchMatched: false,
      keywords: kw('hi hat loop', ...byRole(['hat', 'perc']).map(k => `${k} loop`), 'shaker loop') },
    { key: 'bass', title: '贝斯 Loop', role: 'bass', type: 'loop', pitchMatched: true,
      keywords: kw(...byRole(['bass']).map(k => `${k} loop`), `${genreWord} bass loop`, 'bass loop') },
    { key: 'melody', title: '旋律 Loop', role: 'melody', type: 'loop', pitchMatched: true,
      keywords: kw(...byRole(['melody']).map(k => `${k} loop`), `${genreWord} melody loop`, 'melodic loop') },
    { key: 'keys', title: '和弦 / 键盘 Loop', role: 'pad', type: 'loop', pitchMatched: true,
      keywords: kw(`${genreWord} keys loop`, 'piano chord loop', 'rhodes loop', 'guitar loop') },
    { key: 'pad', title: '铺底 / 氛围 Loop', role: 'pad', type: 'loop', pitchMatched: true,
      keywords: kw('pad loop', `${genreWord} pad loop`, 'ambient chord loop') },
    { key: 'vocal', title: '人声 Chop Loop', role: 'vocal', type: 'loop', pitchMatched: false,
      keywords: kw(...byRole(['vocal']).map(k => `${k} loop`), `${genreWord} vocal chop`, 'vocal loop') },
    { key: 'fx', title: '纹理 FX Loop', role: 'fx', type: 'loop', pitchMatched: false,
      keywords: kw('fx loop', 'vinyl texture loop', ...byRole(['fx']).slice(0, 2)) },
  ];
  return slots.slice(0, Math.max(1, Math.min(MAX_STACK_LAYERS, count))).map(s => ({
    key: s.key,
    title: s.title || STACK_ROLE_LABELS[s.role],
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

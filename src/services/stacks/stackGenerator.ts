/**
 * Stacks 生成编排（纯业务逻辑，UI 只负责展示进度与结果）：
 *  - 按曲风/自然语言生成整套（复用 aiMusicAdvisor 的 LLM / 内置 22 曲风方案）
 *  - 从单个 Loop 起步：锁定种子 Loop 的 BPM 与调性，围绕它找兼容鼓组/贝斯/旋律/铺底
 *  - 换一层（同类型新 loop，排除当前整套已用采样）与补满到指定层数
 */
import { logger } from '../../utils/logger';
import { toCompactKey } from '@shared/audio/keyTheory';
import { resolvePlan, type GroupRole } from '../aiMusicAdvisor';
import { useSettingsStore } from '../../stores/settingsStore';
import { getOnlineChannelAvailability, sanitizeChannelsForRun, searchCompatibleLayersForSeed, searchOnlineGroup } from './onlineStacksSource';
import { buildStackSlotPlan, inferRoleFromSample, isStackLayerLocked, isValidSeedLoop, keywordsForTargetKind, kindToRole, makeStackLayer, parseSampleBpm, parseSampleKey, selectStackComposition, stackTargetLabel, detectSimpleBpm, type StackSlotPlan, type StackTargetKind } from './stackTheory';
import { fetchOnlineAudioBuffer } from './onlineStacksSource';
import { MAX_STACK_LAYERS, type OnlineChannelId, type OnlineGroupMatch, type OnlineSampleItem, type StackCandidate, type StackLayer, type StackProject } from './stackTypes';
import { getUiLang, isNonZhUi } from '../../i18n/uiLang';

/** 服务层提示语的轻量双语：中文界面用中文，其他语言界面用英文 */
const msg = (zh: string, en: string): string => (isNonZhUi(getUiLang()) ? en : zh);

/** 各分层的默认起始音量，让刚生成的 Stack 不用手动压 pad / fx */
export function defaultVolumeForRole(role: GroupRole): number {
  // 对齐官方非种子层默认线性音量 ×0.5 的克制混音平衡：叠 8 层也不糊、不靠母线猛压
  const m: Partial<Record<GroupRole, number>> = {
    kick: 0.5, snare: 0.42, hat: 0.3, perc: 0.46, bass: 0.46,
    melody: 0.38, pad: 0.3, vocal: 0.34, fx: 0.24,
  };
  return m[role] ?? 0.4;
}

export interface StackChannelPref {
  mode: OnlineChannelId[] | 'auto';
}

async function resolveRunChannels(mode: OnlineChannelId[] | 'auto') {
  const avail = await getOnlineChannelAvailability();
  return { avail, ...sanitizeChannelsForRun(mode, avail) };
}

async function searchSlotsParallel(
  slots: StackSlotPlan[],
  planParams: Parameters<typeof searchOnlineGroup>[1],
  channels: OnlineChannelId[],
  randomSeed: string,
  harmonicMode = true,
): Promise<OnlineGroupMatch[]> {
  // 每槽位最多 2 槽并发，槽内渠道并发 <=3，控制上游 QPS
  const out: OnlineGroupMatch[] = new Array(slots.length);
  let idx = 0;
  const worker = async () => {
    while (idx < slots.length) {
      const i = idx++;
      const slot = slots[i];
      out[i] = await searchOnlineGroup({
        title: slot.title,
        role: slot.role,
        type: slot.type,
        keywords: slot.keywords,
        pitchMatched: harmonicMode ? slot.pitchMatched : false,
      }, planParams, {
        channels,
        strictKeys: harmonicMode,
        randomSeed: `${randomSeed}-${slot.key}`,
        maxCandidates: 40,
      });
    }
  };
  await Promise.all([worker(), worker()]);
  return out;
}

export interface GeneratedStackResult {
  seedId?: string;
  name: string;
  prompt: string;
  bpm: number;
  targetKey: string;
  layers: StackLayer[];
  genreLabel: string;
  sourceLabel: string;
  warnings: string[];
  sourcesUsed: string[];
}

/** 开局一：选风格 / 描述 → 自动挑一整套兼容 Loop（默认 6 层，最多 8 层） */
export async function generateStackFromPrompt(
  promptText: string,
  opts: { channels?: OnlineChannelId[] | 'auto'; layerCount?: number; harmonicMode?: boolean } = {},
): Promise<GeneratedStackResult> {
  const prompt = promptText.trim() || 'House';
  const resolved = await resolvePlan(prompt, useSettingsStore.getState().aiConfig);
  const plan = resolved.plan;
  const targetKey = toCompactKey(plan.keys[0] || 'Cmin') || 'Cmin';
  const count = Math.max(2, Math.min(MAX_STACK_LAYERS, opts.layerCount || 6));
  const { channels, spliceBlocked } = await resolveRunChannels(opts.channels || 'auto');

  const slots = buildStackSlotPlan(plan, count);
  const randomSeed = String(Math.floor(Math.random() * Number.MAX_SAFE_INTEGER));
  const matches = await searchSlotsParallel(slots, plan, channels, randomSeed, opts.harmonicMode !== false);

  const slotPools = slots.map((slot, i) => ({ slot, pool: matches[i]?.pool || [] }));
  const picked = selectStackComposition(slotPools, { targetKey, maxLayers: MAX_STACK_LAYERS });
  const layers = picked.map(({ slot, candidate }) => {
    const l = makeStackLayer(candidate.sample, slot.role);
    l.slotLabel = slot.title;
    l.volume = defaultVolumeForRole(slot.role);
    return l;
  });

  const warnings: string[] = [];
  if (resolved.warning) warnings.push(resolved.warning);
  if (spliceBlocked) warnings.push(msg('Splice 渠道尚未同意使用协议，本次已自动改用其它在线渠道；同意协议后可解锁带精确 BPM/调性的 Splice Loop。', 'Splice agreement has not been accepted — other online channels were used instead; accept it to unlock Splice loops with exact BPM/key metadata.'));
  if (layers.length === 0) {
    warnings.push(msg('当前所选在线渠道未返回结果，请检查网络，或勾选更多渠道 / 换更宽泛的关键词重试。', 'The selected online channels returned no results — check your connection, pick more channels or try broader keywords.'));
  }

  return {
    name: `${plan.genreZh || plan.genre} Stack`,
    prompt,
    bpm: plan.bpm || 120,
    targetKey,
    layers,
    genreLabel: plan.genreZh ? `${plan.genre} · ${plan.genreZh}` : plan.genre,
    sourceLabel: resolved.source === 'ai'
      ? `${msg('AI 定制', 'AI custom')}${resolved.model ? ` (${resolved.model})` : ''}`
      : resolved.source === 'builtin' ? msg('曲风知识库', 'Genre knowledge') : msg('关键词方案', 'Keyword plan'),
    warnings,
    sourcesUsed: Array.from(new Set(matches.flatMap(m => m.sourcesUsed))),
  };
}

/** 开局二：从单个在线 Loop 起步，围绕它的 BPM 与调性补全其它层 */
export async function generateStackFromSeed(
  seed: OnlineSampleItem,
  opts: { channels?: OnlineChannelId[] | 'auto' } = {},
): Promise<GeneratedStackResult> {
  if (!isValidSeedLoop(seed)) {
    throw new Error(`ONE_SHOT_SEED: ${msg('Stacks 只能以可循环的 Loop 作为种子，One-shot 单发音无法作为叠层种子', 'Stacks can only use a loopable Loop as the seed — a single one-shot cannot seed a stack')}`);
  }
  const { channels, spliceBlocked } = await resolveRunChannels(opts.channels || 'auto');
  let bpm = parseSampleBpm(seed);
  let key = parseSampleKey(seed);
  const warnings: string[] = [];

  // 若元数据缺 BPM/调，拉一次音频做轻量节拍检测
  if (!bpm || bpm < 60) {
    try {
      const buf = await fetchOnlineAudioBuffer(seed);
      const mono = new Float32Array(buf.length);
      for (let c = 0; c < buf.numberOfChannels; c++) {
        const d = buf.getChannelData(c);
        for (let i = 0; i < buf.length; i++) mono[i] += d[i] / buf.numberOfChannels;
      }
      const detected = detectSimpleBpm(mono, buf.sampleRate);
      if (detected) bpm = Math.round(detected.bpm);
    } catch (err) {
      logger.warn('[Stacks] seed BPM detect skipped:', err);
    }
  }
  if (!bpm) {
    bpm = 120;
    warnings.push(msg('未能识别这个种子的 BPM，先按 120 BPM 起步；所有 Loop 仍会统一变速到当前 BPM。', 'Could not detect the seed BPM — starting at 120 BPM; all loops will still be matched to the current BPM.'));
  }
  if (!key) {
    key = 'Cmin';
    warnings.push(msg('这个种子没有调性标签，目标调先设为 Cmin，旋律层会自动向它靠调。', 'This seed has no key tag — target key defaults to Cmin and melodic layers will auto-pitch to it.'));
  }
  key = toCompactKey(key) || 'Cmin';

  const compat = await searchCompatibleLayersForSeed(seed, {
    bpm,
    key,
    channels,
  });

  const seedRole: GroupRole = inferRoleFromSample(seed);
  const seedLayer = makeStackLayer(seed, seedRole);
  seedLayer.slotLabel = '种子 Loop';
  seedLayer.volume = 0.8;
  seedLayer.autoPitch = false;
  seedLayer.volume = defaultVolumeForRole(seedRole);

  // 把种子插到对应角色附近，其余按角色生成并默认音量
  const otherLayers = compat.map(s => {
    const l = makeStackLayer(s, undefined);
    l.volume = defaultVolumeForRole(l.role);
    return l;
  });
  const layers = [seedLayer, ...otherLayers].slice(0, MAX_STACK_LAYERS);
  if (spliceBlocked) warnings.push(msg('Splice 渠道未同意协议，本次仅使用其它在线渠道补层。', 'Splice agreement not accepted — other online channels were used to fill layers.'));

  return {
    name: `${seed.name.replace(/\.[a-z0-9]+$/i, '').slice(0, 20)} Stack`,
    prompt: msg(`围绕种子 Loop：${seed.name}`, `Around seed loop: ${seed.name}`),
    bpm,
    targetKey: key,
    layers,
    genreLabel: msg('种子 Loop 扩展', 'Seed Loop Expansion'),
    sourceLabel: msg('种子对齐', 'Seed-aligned'),
    warnings,
    sourcesUsed: Array.from(new Set([seed.source, ...layers.map(l => l.sample.source)])),
  
    seedId: seed.id,
  };
}

/** 换一层：同角色、避开整套已用采样；优先挑新结果 */
function hashStr(s: string): string {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(36);
}

const swapPoolCache = new Map<string, { sig: string; pool: StackCandidate[] }>();
const swapCursorByUid = new Map<string, number>();

/**
 * 换一层：对齐官方 swapStackLayerV2(stack, swapLayerIndex, topHitOffset)。
 * 首次拉取该层的候选排名池并缓存；后续连点沿 topHitOffset 游标往下走（零网络延迟、不重复当前层与其它层）。
 */
export async function swapOneLayerCandidate(
  currentProjectLayers: StackLayer[],
  uid: string,
  opts: { channels?: OnlineChannelId[] | 'auto'; bpm: number; targetKey: string; extraKeywords?: string[]; kindHint?: StackTargetKind; harmonicMode?: boolean; topHitOffset?: number } = { channels: 'auto', bpm: 120, targetKey: 'Cmin' },
): Promise<OnlineSampleItem | null> {
  const layer = currentProjectLayers.find(l => l.uid === uid);
  if (!layer) return null;
  const used = new Set(currentProjectLayers.filter(l => l.uid !== uid).map(l => l.sample.id));
  const harmonic = opts.harmonicMode !== false;
  const extra = opts.extraKeywords || [];
  const kindKey = opts.kindHint || '';
  const baseKws = opts.kindHint ? keywordsForTargetKind(opts.kindHint) : roleKeywordsForSwap(layer.role);
  const sig = JSON.stringify({ k: kindKey || layer.role, bpm: opts.bpm, key: harmonic ? opts.targetKey : '', extra });

  let pool: StackCandidate[] = [];
  const cached = extra.length === 0 ? swapPoolCache.get(uid) : undefined;
  if (cached && cached.sig === sig && cached.pool.length > 0) {
    pool = cached.pool;
  } else {
    const { channels } = await resolveRunChannels(opts.channels || 'auto');
    const searchRole = opts.kindHint ? kindToRole(opts.kindHint) : layer.role;
    const kws = [...baseKws, ...extra].slice(0, 5);
    const match = await searchOnlineGroup({
      title: layer.sample.name,
      role: searchRole,
      type: layer.sample.extras?.category === 'oneshot' && !opts.kindHint ? 'oneshot' : 'loop',
      keywords: kws,
      pitchMatched: harmonic ? layer.autoPitch : false,
    }, {
      genre: '', genreZh: '', summary: '', grooveTips: [],
      bpm: opts.bpm, bpmMin: Math.round(opts.bpm * 0.85), bpmMax: Math.round(opts.bpm * 1.15), keys: [opts.targetKey], groups: [],
    }, {
      channels,
      strictKeys: harmonic,
      // 稳定随机种子：同一层的排名顺序在换层会话内固定，方便按 topHitOffset 遍历
      randomSeed: hashStr(sig + uid.slice(0, 4)),
      enforceType: true,
      maxCandidates: 40,
    });
    pool = match.pool;
    if (extra.length === 0 && pool.length > 0) swapPoolCache.set(uid, { sig, pool });
  }
  if (!pool.length) return null;

  const startOffset = opts.topHitOffset ?? (swapCursorByUid.get(uid) ?? 0);
  for (let step = 0; step < pool.length; step++) {
    const idx = (startOffset + step) % pool.length;
    const cand = pool[idx];
    if (used.has(cand.sample.id) || cand.sample.id === layer.sample.id) continue;
    swapCursorByUid.set(uid, idx + 1);
    return cand.sample;
  }
  // 池内都已经在栈里：绕回当前层在池中的下一位
  const curIdx = pool.findIndex(c => c.sample.id === layer.sample.id);
  const next = pool[(curIdx + 1) % pool.length];
  swapCursorByUid.set(uid, (curIdx + 2) % pool.length);
  return next?.sample || null;
}

function roleKeywordsForSwap(role: GroupRole): string[] {
  const map: Record<GroupRole, string[]> = {
    kick: ['kick drum loop', 'drum loop'],
    snare: ['snare clap loop', 'perc loop'],
    hat: ['hi hat loop', 'hihat loop'],
    perc: ['percussion loop', 'perc loop'],
    bass: ['bass loop', 'bassline loop'],
    melody: ['melodic loop', 'synth melody loop'],
    pad: ['pad loop', 'keys chord loop'],
    vocal: ['vocal loop', 'vocal chop'],
    fx: ['fx loop', 'ambient texture loop'],
  };
  return map[role] || ['loop'];
}

/** 智能补一层（自动挑当前整套缺少的分层角色） */
export async function suggestCompatibleLayerForStack(
  currentLayers: StackLayer[],
  opts: { bpm: number; targetKey: string; prompt?: string; channels?: OnlineChannelId[] | 'auto' },
): Promise<OnlineSampleItem | null> {
  const { channels } = await resolveRunChannels(opts.channels || 'auto');
  const presentRoles = new Set(currentLayers.map(l => l.role));
  const priorityRoles: GroupRole[] = (['perc', 'bass', 'melody', 'hat', 'pad', 'vocal', 'fx'] as GroupRole[]).filter(r => !presentRoles.has(r));
  const role = priorityRoles[0] || 'melody';
  const used = new Set(currentLayers.map(l => l.sample.id));
  const bpm = opts.bpm || 120;
  const kws = roleKeywordsForSwap(role);

  // 若主提示词里提到了乐器词，拼进去增加相关性
  if (opts.prompt) {
    const words = opts.prompt.split(/[\s,，、]+/).filter(w => w.length >= 2 && w.length <= 16).slice(0, 1);
    if (words[0]) kws.unshift(`${words[0]} ${kws[0]}`);
  }

  const match = await searchOnlineGroup({
    title: role,
    role,
    type: 'loop',
    keywords: kws,
    pitchMatched: role === 'bass' || role === 'melody' || role === 'pad',
  }, {
    genre: '', genreZh: '', summary: '', grooveTips: [], bpm, bpmMin: Math.max(60, bpm - 10), bpmMax: bpm + 10, keys: [opts.targetKey], groups: [],
  }, {
    channels,
    strictKeys: true,
    randomSeed: String(Math.floor(Math.random() * Number.MAX_SAFE_INTEGER)),
    maxCandidates: 30,
  });
  return match.pool.find(c => !used.has(c.sample.id))?.sample || match.pool[0]?.sample || null;
}

/** 把外部搜索到的一个候选包进指定角色的 Layer（供手动加层使用） */
export function buildManualLayerFromSample(sample: OnlineSampleItem, role?: GroupRole): StackLayer {
  const l = makeStackLayer(sample, role);
  l.volume = defaultVolumeForRole(l.role);
  return l;
}

/** 官方规则：用户给的是 One-shot 时，不静默换种子，而是帮找风格/乐器相似的 Loop 供用户选择 */
export async function findSimilarLoopSeeds(
  oneShot: OnlineSampleItem,
  channels: OnlineChannelId[] | 'auto' = 'auto',
): Promise<OnlineSampleItem[]> {
  const { channels: chs } = await resolveRunChannels(channels);
  const role = inferRoleFromSample(oneShot);
  const kindMap: Record<GroupRole, string[]> = {
    kick: ['kick drum loop', 'kick groove loop'], snare: ['snare drum loop', 'snare groove loop'],
    hat: ['hihat groove loop', 'hi hat loop'], perc: ['percussion groove loop', 'drum groove loop'],
    bass: ['bass loop', 'bassline loop'], melody: ['melodic loop', 'synth melody loop'],
    pad: ['pad loop', 'chord pad loop'], vocal: ['vocal loop', 'vocal chop loop'], fx: ['fx loop', 'ambient loop'],
  };
  const styleWord = (oneShot.tags || []).find(t => t.length >= 3 && !/loop|wav|mp3/i.test(t));
  const kws = [...(kindMap[role] || ['loop']), ...(styleWord ? [`${styleWord} loop`] : [])].slice(0, 5);
  const match = await searchOnlineGroup({
    title: msg('相似 Loop', 'Similar Loop'), role, type: 'loop', keywords: kws, pitchMatched: false,
  }, {
    genre: '', genreZh: '', summary: '', grooveTips: [], bpm: parseSampleBpm(oneShot) || 120,
    bpmMin: 70, bpmMax: 170, keys: [parseSampleKey(oneShot) || 'Cmin'], groups: [],
  }, {
    channels: chs,
    strictKeys: false,
    randomSeed: String(Math.floor(Math.random() * Number.MAX_SAFE_INTEGER)),
    maxCandidates: 16,
  });
  return match.pool.map(c => c.sample).filter(isValidSeedLoop).slice(0, 8);
}

/** 按指定乐器槽位智能补一层（官方：空层选乐器 → AI 根据栈内现有 Loop 补兼容层） */
export async function suggestLayerForKind(
  currentLayers: StackLayer[],
  kind: StackTargetKind,
  opts: { bpm: number; targetKey: string; channels?: OnlineChannelId[] | 'auto' },
): Promise<OnlineSampleItem | null> {
  const { channels } = await resolveRunChannels(opts.channels || 'auto');
  const used = new Set(currentLayers.map(l => l.sample.id));
  const role = kindToRole(kind);
  const match = await searchOnlineGroup({
    title: stackTargetLabel(kind),
    role,
    type: 'loop',
    keywords: keywordsForTargetKind(kind),
    pitchMatched: role === 'bass' || role === 'melody' || role === 'pad',
  }, {
    genre: '', genreZh: '', summary: '', grooveTips: [],
    bpm: opts.bpm, bpmMin: Math.round(opts.bpm * 0.85), bpmMax: Math.round(opts.bpm * 1.15), keys: [opts.targetKey], groups: [],
  }, {
    channels,
    strictKeys: true,
    randomSeed: String(Math.floor(Math.random() * Number.MAX_SAFE_INTEGER)),
    maxCandidates: 30,
  });
  return match.pool.find(c => !used.has(c.sample.id))?.sample || null;
}

/** 官方 Flip Stack 概念：保留种子层，把整套翻成另一个曲风并重新围绕当前 BPM/调性搭配 */
export async function flipStackStyle(
  currentProject: { layers: StackLayer[]; bpm: number; targetKey: string; channels?: OnlineChannelId[] | 'auto' },
  stylePrompt: string,
): Promise<GeneratedStackResult> {
  const seedLayer = currentProject.layers.find(l => l.slotLabel === '种子 Loop');
  const gen = await generateStackFromPrompt(stylePrompt, {
    channels: currentProject.channels || 'auto',
    layerCount: seedLayer ? 5 : 6,
  });
  if (seedLayer) {
    gen.seedId = seedLayer.sample.id;
    const rest = gen.layers.filter(l => l.sample.id !== seedLayer.sample.id).slice(0, 7);
    gen.layers = [seedLayer, ...rest];
    gen.bpm = currentProject.bpm;
    gen.targetKey = currentProject.targetKey;
  }
  gen.name = `${stylePrompt.slice(0, 18)} ${seedLayer ? 'Flip' : 'Stack'}`;
  return gen;
}

/**
 * 重抽所有未锁定层 (Spin / Shuffle Unlocked)：
 * 保留所有已锁定层（含种子锁与单层锁），并行拉取每个未锁定层的新候选并确保整套无重复采样。
 */
export async function spinUnlockedLayers(
  project: StackProject,
  opts: { channels?: OnlineChannelId[] | 'auto'; harmonicMode?: boolean } = {},
): Promise<Array<{ uid: string; sample: OnlineSampleItem }>> {
  const unlocked = project.layers.filter(l => !isStackLayerLocked(project, l));
  if (!unlocked.length) return [];

  const { channels } = await resolveRunChannels(opts.channels || 'auto');
  const harmonic = opts.harmonicMode !== false;
  const seedBase = Math.floor(Math.random() * Number.MAX_SAFE_INTEGER);

  const poolResults = await Promise.all(unlocked.map(async (layer, idx) => {
    try {
      const kws = roleKeywordsForSwap(layer.role);
      const match = await searchOnlineGroup({
        title: layer.sample.name,
        role: layer.role,
        type: layer.sample.extras?.category === 'oneshot' ? 'oneshot' : 'loop',
        keywords: kws,
        pitchMatched: harmonic ? layer.autoPitch : false,
      }, {
        genre: '', genreZh: '', summary: '', grooveTips: [],
        bpm: project.bpm,
        bpmMin: Math.round(project.bpm * 0.85),
        bpmMax: Math.round(project.bpm * 1.15),
        keys: [project.targetKey],
        groups: [],
      }, {
        channels,
        strictKeys: harmonic && (layer.role === 'bass' || layer.role === 'melody' || layer.role === 'pad' || layer.role === 'vocal'),
        randomSeed: String(seedBase + idx * 97),
        enforceType: true,
        maxCandidates: 24,
      });
      return { layer, pool: match.pool };
    } catch {
      return { layer, pool: [] as StackCandidate[] };
    }
  }));

  const used = new Set(project.layers.map(l => l.sample.id));
  const replacements: Array<{ uid: string; sample: OnlineSampleItem }> = [];
  for (const { layer, pool } of poolResults) {
    const picked = pool.find(c => !used.has(c.sample.id));
    if (picked) {
      used.add(picked.sample.id);
      replacements.push({ uid: layer.uid, sample: picked.sample });
    }
  }
  return replacements;
}

/**
 * 右侧「实时叠听挑层抽屉」专用搜索：Splice 优先，支持按角色、类型、关键词及是否贴合当前 Stack 的 BPM/调性过滤。
 */
export async function searchStackDrawerSamples(opts: {
  query: string;
  role: GroupRole | 'all';
  type: 'loop' | 'oneshot' | 'all';
  bpm: number;
  targetKey: string;
  matchStack: boolean;
  channels?: OnlineChannelId[] | 'auto';
}): Promise<OnlineSampleItem[]> {
  const { channels } = await resolveRunChannels(opts.channels || 'auto');
  const q = opts.query.trim();
  const baseKws = opts.role === 'all'
    ? (q ? [q] : ['loop', 'drum loop', 'synth loop'])
    : roleKeywordsForSwap(opts.role);
  const kws = q
    ? [q, ...baseKws.filter(k => !q.toLowerCase().includes(k.toLowerCase()))].slice(0, 4)
    : baseKws.slice(0, 3);
  const effRole: GroupRole = opts.role === 'all' ? 'melody' : opts.role;
  const effType = opts.type === 'all' ? 'loop' : opts.type;
  const melodicRole = opts.role === 'bass' || opts.role === 'melody' || opts.role === 'pad' || opts.role === 'vocal';

  const match = await searchOnlineGroup({
    title: q || effRole,
    role: effRole,
    type: effType,
    keywords: kws,
    pitchMatched: opts.matchStack && melodicRole,
  }, {
    genre: '', genreZh: '', summary: '', grooveTips: [],
    bpm: opts.bpm || 120,
    bpmMin: opts.matchStack ? Math.round((opts.bpm || 120) * 0.85) : 60,
    bpmMax: opts.matchStack ? Math.round((opts.bpm || 120) * 1.15) : 200,
    keys: opts.matchStack ? [opts.targetKey] : [],
    groups: [],
  }, {
    channels,
    strictKeys: opts.matchStack && melodicRole,
    enforceType: opts.type !== 'all',
    randomSeed: String(Math.floor(Math.random() * Number.MAX_SAFE_INTEGER)),
    maxCandidates: 36,
  });

  const seen = new Set<string>();
  const out: OnlineSampleItem[] = [];
  for (const c of match.pool) {
    const key = `${c.sample.source}:${c.sample.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(c.sample);
    if (out.length >= 32) break;
  }
  return out;
}

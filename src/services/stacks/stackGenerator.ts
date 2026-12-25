/**
 * Stacks 生成编排（纯业务逻辑，UI 只负责展示进度与结果）：
 *  - 按曲风/自然语言生成整套（复用 aiMusicAdvisor 的 LLM / 内置 22 曲风方案）
 *  - 从单个 Loop 起步：锁定种子 Loop 的 BPM 与调性，围绕它找兼容鼓组/贝斯/旋律/铺底
 *  - 换一层（同类型新 loop，排除当前整套已用采样）与补满到指定层数
 */
import { toCompactKey } from '@shared/audio/keyTheory';
import { resolvePlan, type GroupRole } from '../aiMusicAdvisor';
import { useSettingsStore } from '../../stores/settingsStore';
import { getOnlineChannelAvailability, sanitizeChannelsForRun, searchCompatibleLayersForSeed, searchOnlineGroup } from './onlineStacksSource';
import { buildStackSlotPlan, inferRoleFromSample, makeStackLayer, parseSampleBpm, parseSampleKey, selectStackComposition, detectSimpleBpm, type StackSlotPlan } from './stackTheory';
import { fetchOnlineAudioBuffer } from './onlineStacksSource';
import { MAX_STACK_LAYERS, type OnlineChannelId, type OnlineGroupMatch, type OnlineSampleItem, type StackLayer } from './stackTypes';

/** 各分层的默认起始音量，让刚生成的 Stack 不用手动压 pad / fx */
export function defaultVolumeForRole(role: GroupRole): number {
  switch (role) {
    case 'bass': return 0.8;
    case 'kick': return 0.85;
    case 'snare': return 0.7;
    case 'hat': return 0.62;
    case 'perc': return 0.75;
    case 'melody': return 0.78;
    case 'pad': return 0.58;
    case 'vocal': return 0.62;
    case 'fx': return 0.45;
    default: return 0.75;
  }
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
        pitchMatched: slot.pitchMatched,
      }, planParams, {
        channels,
        strictKeys: true,
        randomSeed: `${randomSeed}-${slot.key}`,
        maxCandidates: 40,
      });
    }
  };
  await Promise.all([worker(), worker()]);
  return out;
}

export interface GeneratedStackResult {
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
  opts: { channels?: OnlineChannelId[] | 'auto'; layerCount?: number } = {},
): Promise<GeneratedStackResult> {
  const prompt = promptText.trim() || 'House';
  const resolved = await resolvePlan(prompt, useSettingsStore.getState().aiConfig);
  const plan = resolved.plan;
  const targetKey = toCompactKey(plan.keys[0] || 'Cmin') || 'Cmin';
  const count = Math.max(2, Math.min(MAX_STACK_LAYERS, opts.layerCount || 6));
  const { channels, spliceBlocked } = await resolveRunChannels(opts.channels || 'auto');

  const slots = buildStackSlotPlan(plan, count);
  const randomSeed = String(Math.floor(Math.random() * Number.MAX_SAFE_INTEGER));
  const matches = await searchSlotsParallel(slots, plan, channels, randomSeed);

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
  if (spliceBlocked) warnings.push('Splice 渠道尚未同意使用协议，本次已自动改用其它在线渠道；同意协议后可解锁带精确 BPM/调性的 Splice Loop。');
  if (layers.length === 0) {
    warnings.push('当前所选在线渠道未返回结果，请检查网络，或勾选更多渠道 / 换更宽泛的关键词重试。');
  }

  return {
    name: `${plan.genreZh || plan.genre} Stack`,
    prompt,
    bpm: plan.bpm || 120,
    targetKey,
    layers,
    genreLabel: plan.genreZh ? `${plan.genre} · ${plan.genreZh}` : plan.genre,
    sourceLabel: resolved.source === 'ai' ? `AI 定制${resolved.model ? ` (${resolved.model})` : ''}` : resolved.source === 'builtin' ? '曲风知识库' : '关键词方案',
    warnings,
    sourcesUsed: Array.from(new Set(matches.flatMap(m => m.sourcesUsed))),
  };
}

/** 开局二：从单个在线 Loop 起步，围绕它的 BPM 与调性补全其它层 */
export async function generateStackFromSeed(
  seed: OnlineSampleItem,
  opts: { channels?: OnlineChannelId[] | 'auto' } = {},
): Promise<GeneratedStackResult> {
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
      console.warn('[Stacks] seed BPM detect skipped:', err);
    }
  }
  if (!bpm) {
    bpm = 120;
    warnings.push('未能识别这个种子的 BPM，先按 120 BPM 起步；所有 Loop 仍会统一变速到当前 BPM。');
  }
  if (!key) {
    key = 'Cmin';
    warnings.push('这个种子没有调性标签，目标调先设为 Cmin，旋律层会自动向它靠调。');
  }
  key = toCompactKey(key) || 'Cmin';

  const compat = await searchCompatibleLayersForSeed(seed, {
    bpm,
    key,
    channels,
  });

  const seedRole: GroupRole = inferRoleFromSample(seed);
  const seedLayer = makeStackLayer(seed, seedRole);
  seedLayer.autoPitch = false;
  seedLayer.volume = defaultVolumeForRole(seedRole);

  // 把种子插到对应角色附近，其余按角色生成并默认音量
  const otherLayers = compat.map(s => {
    const l = makeStackLayer(s, undefined);
    l.volume = defaultVolumeForRole(l.role);
    return l;
  });
  const layers = [seedLayer, ...otherLayers].slice(0, MAX_STACK_LAYERS);
  if (spliceBlocked) warnings.push('Splice 渠道未同意协议，本次仅使用其它在线渠道补层。');

  return {
    name: `${seed.name.replace(/\.[a-z0-9]+$/i, '').slice(0, 20)} Stack`,
    prompt: `围绕种子 Loop：${seed.name}`,
    bpm,
    targetKey: key,
    layers,
    genreLabel: '种子 Loop 扩展',
    sourceLabel: '种子对齐',
    warnings,
    sourcesUsed: Array.from(new Set([seed.source, ...layers.map(l => l.sample.source)])),
  };
}

/** 换一层：同角色、避开整套已用采样；优先挑新结果 */
export async function swapOneLayerCandidate(
  currentProjectLayers: StackLayer[],
  uid: string,
  opts: { channels?: OnlineChannelId[] | 'auto'; bpm: number; targetKey: string } = { channels: 'auto', bpm: 120, targetKey: 'Cmin' },
): Promise<OnlineSampleItem | null> {
  const layer = currentProjectLayers.find(l => l.uid === uid);
  if (!layer) return null;
  const { channels } = await resolveRunChannels(opts.channels || 'auto');
  const used = new Set(currentProjectLayers.filter(l => l.uid !== uid).map(l => l.sample.id));
  used.add(layer.sample.id);

  const planParams = {
    bpm: opts.bpm,
    bpmMin: Math.max(60, opts.bpm - 10),
    bpmMax: opts.bpm + 10,
    keys: [opts.targetKey],
  };
  const slot: StackSlotPlan = {
    key: layer.uid,
    title: layer.sample.name,
    role: layer.role,
    type: layer.sample.extras?.category === 'oneshot' ? 'oneshot' : 'loop',
    pitchMatched: layer.autoPitch,
    keywords: roleKeywordsForSwap(layer.role),
  };
  const match = await searchOnlineGroup({
    title: slot.title,
    role: slot.role,
    type: slot.type,
    keywords: slot.keywords,
    pitchMatched: slot.pitchMatched,
  }, {
    genre: '', genreZh: '', summary: '', grooveTips: [], bpmMin: planParams.bpmMin, bpmMax: planParams.bpmMax, bpm: planParams.bpm, keys: planParams.keys, groups: [],
  }, {
    channels,
    strictKeys: true,
    randomSeed: String(Math.floor(Math.random() * Number.MAX_SAFE_INTEGER)),
    enforceType: slot.type !== 'loop' ? false : true,
    maxCandidates: 40,
  });

  const fresh = match.pool.find(c => !used.has(c.sample.id));
  if (fresh) return fresh.sample;
  // 兜底：从全局池再拿一个不同于当前层的
  const any = match.pool.find(c => c.sample.id !== layer.sample.id);
  return any?.sample || null;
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

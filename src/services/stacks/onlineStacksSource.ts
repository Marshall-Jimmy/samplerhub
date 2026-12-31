/**
 * 在线采样渠道的统一检索与音频解码缓存（供 Stacks 与 AI 选样的在线模式共用）。
 * 所有 Splice 请求均通过主进程 IPC（强制校验渠道使用协议），不绕过 agreement gate。
 */
import { ipcClient } from '../ipcClient';
import { tr } from '../../i18n/uiLang';
import { useSettingsStore } from '../../stores/settingsStore';
import { getSharedAudioContext, resumeSharedAudio } from '../audio/masterRack';
import type { AiPlanGroup, AiMusicPlan } from '../aiMusicAdvisor';
import {
  STACK_CHANNEL_META,
  type OnlineChannelId,
  type OnlineGroupMatch,
  type OnlineSampleItem,
  type StackCandidate,
} from './stackTypes';
import { scoreOnlineCandidate } from './stackTheory';

export interface OnlineChannelAvailability {
  spliceAccepted: boolean;
  /** 用户是否在设置中开启了实验性 Splice 直连（默认关闭） */
  spliceDirectEnabled: boolean;
  spliceVersion: string;
  freesoundConfigured: boolean;
  pixabayConfigured: boolean;
  /** 开箱即用无需 key/协议的渠道 */
  availableChannels: OnlineChannelId[];
}

export async function getOnlineChannelAvailability(): Promise<OnlineChannelAvailability> {
  const st = useSettingsStore.getState();
  const spliceDirectEnabled = Boolean(st.spliceDirectEnabled);
  let spliceAccepted = false;
  let spliceVersion = '1.0';
  try {
    const status = await ipcClient.onlineChannelAgreementStatus('splice');
    // 实验性渠道默认关闭：未在设置中开启时，即使历史上同意过协议也视为不可用
    spliceAccepted = Boolean(status?.accepted) && spliceDirectEnabled;
    spliceVersion = status?.currentVersion || spliceVersion;
  } catch {
    spliceAccepted = false;
  }
  const freesoundConfigured = Boolean(st.freesoundApiKey && st.freesoundApiKey.trim());
  const pixabayConfigured = Boolean(st.pixabayApiKey && st.pixabayApiKey.trim());

  const available: OnlineChannelId[] = [
    ...(spliceAccepted ? (['splice'] as const) : []),
    'lotsofsounds',
    ...(freesoundConfigured ? (['freesound'] as const) : []),
    ...(pixabayConfigured ? (['pixabay'] as const) : []),
  ];
  return {
    spliceAccepted,
    spliceDirectEnabled,
    spliceVersion,
    freesoundConfigured,
    pixabayConfigured,
    availableChannels: available,
  };
}

export function sanitizeChannelsForRun(
  preferred: OnlineChannelId[] | 'auto',
  avail: OnlineChannelAvailability,
): { channels: OnlineChannelId[]; spliceBlocked: boolean } {
  if (preferred !== 'auto') {
    const filtered = preferred.filter((ch) => {
      if (ch === 'freesound') return avail.freesoundConfigured;
      if (ch === 'pixabay') return avail.pixabayConfigured;
      return true;
    });
    const spliceBlocked = filtered.includes('splice') && !avail.spliceAccepted;
    const withoutBlocked = spliceBlocked ? filtered.filter(c => c !== 'splice') : filtered;
    return { channels: withoutBlocked.length ? withoutBlocked : ['lotsofsounds'], spliceBlocked };
  }
  return {
    channels: avail.availableChannels.length ? [...avail.availableChannels] : ['lotsofsounds'],
    spliceBlocked: false,
  };
}

function queryForChannel(group: AiPlanGroup, channel: OnlineChannelId, fallbackQuery?: string): string {
  const firstKw = group.keywords.find(k => k && k.trim())?.trim() || '';
  if (channel === 'lotsofsounds' || channel === 'freesound' || channel === 'pixabay') {
    // 非 Splice 渠道短关键词命中率更高（去掉 genre 修饰，保留乐器核心词）
    const simplified = firstKw
      .replace(/\b(loop|l o o p)\b/gi, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (channel === 'lotsofsounds') return (simplified || firstKw || fallbackQuery || 'loop').slice(0, 60);
    return (simplified || firstKw || fallbackQuery || 'drum').slice(0, 60);
  }
  return (firstKw || fallbackQuery || 'loop').slice(0, 80);
}

async function searchSingleChannel(
  channel: OnlineChannelId,
  group: AiPlanGroup,
  plan: AiMusicPlan,
  opts: { page?: number; randomSeed?: string; pageSize?: number; fallbackQuery?: string; includeLoopType?: boolean },
): Promise<{ items: OnlineSampleItem[]; error?: string }> {
  const pageSize = opts.pageSize || (channel === 'splice' ? 30 : 20);
  const includeLoopType = opts.includeLoopType !== false;
  try {
    const res = await ipcClient.onlineSearch({
      source: channel,
      query: queryForChannel(group, channel, opts.fallbackQuery),
      page: opts.page || 1,
      pageSize,
      ...(channel === 'freesound' ? { freesoundApiKey: useSettingsStore.getState().freesoundApiKey || undefined } : {}),
      ...(channel === 'pixabay' ? { pixabayApiKey: useSettingsStore.getState().pixabayApiKey || undefined } : {}),
      ...(channel === 'snddev' ? { filter: group.keywords[0] || opts.fallbackQuery } : {}),
      ...(channel === 'splice' ? {
        ...(includeLoopType ? { type: group.type === 'any' ? '' : group.type } : {}),
        sort: 'relevance',
        order: 'DESC',
        randomSeed: opts.randomSeed,
        ...(group.type !== 'oneshot' && group.role !== 'kick' && group.role !== 'snare' && group.role !== 'hat'
          ? { minBpm: Math.max(40, Math.round(plan.bpm * 0.85)), maxBpm: Math.min(240, Math.round(plan.bpm * 1.15)) }
          : {}),
      } : {}),
    });
    return { items: (res?.samples || []) as OnlineSampleItem[] };
  } catch (err) {
    return { items: [], error: `${STACK_CHANNEL_META[channel]?.shortLabel || channel}: ${(err as Error)?.message || tr('搜索失败', 'Search failed')}` };
  }
}

async function mapPoolWithConcurrency<T, R>(items: T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const idx = next++;
      out[idx] = await fn(items[idx], idx);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, Math.max(1, items.length)) }, worker));
  return out;
}

export interface OnlineSearchGroupOptions {
  channels: OnlineChannelId[];
  strictKeys?: boolean;
  page?: number;
  randomSeed?: string;
  fallbackQuery?: string;
  /** 默认 true：按 group.type 过滤 Loop / One-shot；若池子太小会自动放宽一次 */
  enforceType?: boolean;
  maxCandidates?: number;
}

/** 搜索单个分组的在线候选并打分排序 */
export async function searchOnlineGroup(
  group: AiPlanGroup,
  plan: AiMusicPlan,
  opts: OnlineSearchGroupOptions,
): Promise<OnlineGroupMatch> {
  const enforceType = opts.enforceType !== false;
  const randomSeed = opts.randomSeed || String(Math.floor(Math.random() * Number.MAX_SAFE_INTEGER));

  let channelsResults = await mapPoolWithConcurrency(opts.channels, 3, ch =>
    searchSingleChannel(ch, group, plan, { page: opts.page, randomSeed, includeLoopType: enforceType, fallbackQuery: opts.fallbackQuery }),
  );

  // 若结果太少，放宽关键词（第二关键词）与类型限制补一次
  const rawCount = channelsResults.reduce((acc, r) => acc + r.items.length, 0);
  if (rawCount < 6) {
    const relaxedGroup: AiPlanGroup = { ...group, type: 'any' };
    const altKws = group.keywords.slice(1, 3).filter(Boolean);
    const extraRuns = await Promise.all([
      ...opts.channels.map(ch => searchSingleChannel(ch, relaxedGroup, plan, {
        page: opts.page,
        randomSeed: `${randomSeed}x`,
        includeLoopType: false,
        pageSize: 20,
        fallbackQuery: group.keywords[1] || opts.fallbackQuery,
      })),
      ...altKws.map(kw => {
        const altGroup: AiPlanGroup = { ...group, keywords: [kw], type: 'any' };
        const ch0 = opts.channels[0];
        return searchSingleChannel(ch0, altGroup, plan, { page: 1, randomSeed, includeLoopType: false, pageSize: 20 });
      }),
    ]);
    channelsResults = [...channelsResults, ...extraRuns];
  }

  const byId = new Map<string, OnlineSampleItem>();
  const sourcesUsed = new Set<string>();
  const errors: string[] = [];
  for (const r of channelsResults) {
    for (const s of r.items) {
      if (!s || !s.id) continue;
      const key = `${s.source}:${s.id}`;
      if (!byId.has(key)) {
        byId.set(key, s);
        sourcesUsed.add(s.source);
      }
    }
    if (r.error && errors.length < 3) errors.push(r.error);
  }

  const scored: StackCandidate[] = Array.from(byId.values()).map(sample => ({
    sample,
    ...scoreOnlineCandidate(sample, group, plan),
  }));
  scored.sort((a, b) => (b.score - a.score) || (b.kwScore - a.kwScore));

  let filtered = scored;
  let relaxedKeywords = false;
  if (opts.strictKeys && group.pitchMatched) {
    // CoSo 思路：同调/关系调/五度优先加分，但不把跨调候选直接砍光（后续由引擎转调到目标调收敛）
    const keyBoost = (k: string) => (k === 'exact' ? 18 : k === 'relative' ? 13 : k === 'fifth' ? 7 : 0);
    filtered = [...filtered].sort((a, b) => (b.score + keyBoost(b.keyKind)) - (a.score + keyBoost(a.keyKind)) || b.kwScore - a.kwScore);
  }
  const strongKw = filtered.filter(c => c.kwScore >= 8);
  if (strongKw.length >= 4) filtered = strongKw;
  else relaxedKeywords = true;

  const maxCandidates = opts.maxCandidates || 60;
  return {
    group,
    pool: filtered.slice(0, maxCandidates),
    totalMatched: filtered.length,
    relaxedKeywords,
    sourcesUsed: Array.from(sourcesUsed),
    ...(errors.length ? { errors } : {}),
  };
}

/** 并发受限地搜索多个分组 */
export async function searchOnlineGroupsForPlan(
  plan: AiMusicPlan,
  opts: Omit<OnlineSearchGroupOptions, 'maxCandidates'> & { maxCandidates?: number },
): Promise<OnlineGroupMatch[]> {
  return mapPoolWithConcurrency(plan.groups, 3, group => searchOnlineGroup(group, plan, opts));
}

/** 给定种子 Loop，搜索与其同调/同速的兼容层（围绕 loop 补全整套） */
export async function searchCompatibleLayersForSeed(
  seed: OnlineSampleItem,
  opts: { bpm: number; key: string; channels: OnlineChannelId[]; excludeIds?: string[] },
): Promise<OnlineSampleItem[]> {
  const exclude = new Set([seed.id, ...(opts.excludeIds || [])]);
  const vibeTokens = new Set(
    (seed.tags || []).map(t => t.toLowerCase()).filter(t => t.length >= 4).slice(0, 6),
  );
  const targetBpm = Math.round(opts.bpm) || 120;
  const plan: Pick<AiMusicPlan, 'bpm' | 'bpmMin' | 'bpmMax' | 'keys'> = {
    bpm: targetBpm,
    bpmMin: targetBpm - 8,
    bpmMax: targetBpm + 8,
    keys: [opts.key],
  };
  const roles: Array<{ role: 'perc' | 'hat' | 'bass' | 'melody' | 'pad' | 'vocal'; keywords: string[]; pitchMatched: boolean }> = [
    { role: 'perc', keywords: ['drum loop', 'drum beat loop', 'percussion loop'], pitchMatched: false },
    { role: 'hat', keywords: ['hi hat loop', 'perc loop', 'shaker loop'], pitchMatched: false },
    { role: 'bass', keywords: ['bass loop', 'bassline loop'], pitchMatched: true },
    { role: 'melody', keywords: ['melodic loop', 'melody loop', 'synth loop'], pitchMatched: true },
    { role: 'pad', keywords: ['pad loop', 'keys loop', 'chord loop'], pitchMatched: true },
    { role: 'vocal', keywords: ['vocal chop loop', 'vocal loop'], pitchMatched: false },
  ];
  const groups: AiPlanGroup[] = roles.map(r => ({
    title: r.role,
    role: r.role,
    type: 'loop',
    keywords: r.keywords,
    pitchMatched: r.pitchMatched,
  }));

  const searched = await mapPoolWithConcurrency(groups, 2, g =>
    searchOnlineGroup(g, { ...plan, genre: '', genreZh: '', summary: '', grooveTips: [], groups } as AiMusicPlan, {
      channels: opts.channels,
      strictKeys: true,
      maxCandidates: 16,
    }),
  );
  const usedPicked = new Set<string>();
  return searched
    .map((m) => {
      const sorted = [...m.pool].sort((a, b) => {
        const va = (a.sample.tags || []).some(t => vibeTokens.has(t.toLowerCase())) ? 10 : 0;
        const vb = (b.sample.tags || []).some(t => vibeTokens.has(t.toLowerCase())) ? 10 : 0;
        return (b.score + vb) - (a.score + va);
      });
      const pick = sorted.find(c => !exclude.has(c.sample.id) && !usedPicked.has(c.sample.id));
      if (!pick) return undefined;
      usedPicked.add(pick.sample.id);
      return pick.sample;
    })
    .filter((s): s is OnlineSampleItem => Boolean(s))
    .slice(0, 6);
}

// ── 音频解码与缓存 ────────────────────────────────────────────────────────────

const MAX_AUDIO_BUFFER_CACHE = 48;
const audioBufferCache = new Map<string, AudioBuffer>();
const audioBufferInflight = new Map<string, Promise<AudioBuffer>>();

function touchAudioCache(key: string, buf: AudioBuffer): void {
  if (audioBufferCache.has(key)) audioBufferCache.delete(key);
  audioBufferCache.set(key, buf);
  while (audioBufferCache.size > MAX_AUDIO_BUFFER_CACHE) {
    const oldest = audioBufferCache.keys().next().value;
    if (oldest === undefined) break;
    audioBufferCache.delete(oldest);
  }
}

function audioCacheKeyFor(sample: OnlineSampleItem): string {
  if (sample.source === 'recording') {
    return `recording:${sample.extras?.filePath || sample.id}`;
  }
  return `${sample.source}:${sample.id}:${sample.previewUrl || sample.downloadUrl || ''}`;
}

export function decodeAudioArrayBuffer(arrayBuffer: ArrayBuffer): Promise<AudioBuffer> {
  const ctx = getSharedAudioContext();
  const copy = arrayBuffer.slice(0);
  return new Promise<AudioBuffer>((resolve, reject) => {
    try {
      ctx.decodeAudioData(
        copy,
        decoded => resolve(decoded),
        err => reject(err || new Error(tr('音频解码失败', 'Audio decoding failed'))),
      );
    } catch (err) {
      reject(err instanceof Error ? err : new Error(tr('音频解码异常', 'Audio decoding error')));
    }
  });
}

export function clearOnlineAudioBufferCache(): void {
  audioBufferCache.clear();
}

/** 拉取在线采样音频（预览源 / 去扰 MP3 / 录音 WAV）并解码为 AudioBuffer，带 LRU 与并发去重 */
export function fetchOnlineAudioBuffer(sample: OnlineSampleItem): Promise<AudioBuffer> {
  const key = audioCacheKeyFor(sample);
  const cached = audioBufferCache.get(key);
  if (cached) {
    touchAudioCache(key, cached);
    return Promise.resolve(cached);
  }
  const running = audioBufferInflight.get(key);
  if (running) return running;

  const loadOnce = async (): Promise<ArrayBuffer> => {
    if (sample.source === 'recording') {
      const fp = sample.extras?.filePath;
      if (!fp) throw new Error(tr('本地音频文件路径丢失', 'Local audio file path is missing'));
      return ipcClient.stacksReadRecording(fp);
    }
    const sourceUrl = sample.previewUrl || sample.downloadUrl || '';
    if (!sourceUrl) throw new Error(tr('该采样没有可播放的预览地址', 'This sample has no playable preview URL'));
    const { previewUrl } = await ipcClient.onlineCachePreview(sourceUrl, sample.source, sample.name);
    return ipcClient.getAudioBuffer(previewUrl);
  };

  const p = (async () => {
    let lastErr: unknown = null;
    // 最多尝试 3 次（首次 + 退避重试 2 次），网络抖动/超时/缓存过期自动恢复
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const bytes = await loadOnce();
        return await decodeAudioArrayBuffer(bytes);
      } catch (err) {
        lastErr = err;
        if (sample.source === 'recording') throw err;
        const msg = String((err as Error)?.message || '');
        if (/AGREEMENT|协议|API Key|未配置/i.test(msg)) throw err;
        if (attempt < 2) {
          await new Promise(r => setTimeout(r, attempt === 0 ? 500 : 1500));
        }
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error(tr('在线音源拉取失败', 'Failed to fetch online audio source'));
  })()
    .then((buf) => {
      resumeSharedAudio();
      touchAudioCache(key, buf);
      audioBufferInflight.delete(key);
      return buf;
    })
    .catch((err) => {
      audioBufferInflight.delete(key);
      throw err;
    });

  audioBufferInflight.set(key, p);
  return p;
}

export function audioBufferToChannels(buf: AudioBuffer): Float32Array[] {
  const channels: Float32Array[] = [];
  for (let c = 0; c < buf.numberOfChannels; c++) {
    channels.push(new Float32Array(buf.getChannelData(c)));
  }
  return channels;
}

export function channelsToAudioBuffer(channels: Float32Array[], sampleRate: number): AudioBuffer {
  const ctx = getSharedAudioContext();
  const numCh = Math.max(1, channels.length);
  const len = Math.max(1, channels[0]?.length || 1);
  const out = ctx.createBuffer(numCh, len, sampleRate);
  for (let c = 0; c < numCh; c++) {
    const src = channels[Math.min(c, channels.length - 1)];
    out.getChannelData(c).set(src.subarray(0, len));
  }
  return out;
}

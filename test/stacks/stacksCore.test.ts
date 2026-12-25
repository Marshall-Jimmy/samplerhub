import { beforeEach, describe, expect, it, vi } from 'vitest';

// localStorage polyfill for zustand persist in Node
const mem = new Map<string, string>();
(globalThis as unknown as { localStorage: Storage }).localStorage = {
  getItem: (k: string) => (mem.has(k) ? mem.get(k)! : null),
  setItem: (k: string, v: string) => { mem.set(k, String(v)); },
  removeItem: (k: string) => { mem.delete(k); },
  clear: () => { mem.clear(); },
  key: (i: number) => Array.from(mem.keys())[i] ?? null,
  get length() { return mem.size; },
} as Storage;

vi.mock('../../src/services/ipcClient', () => ({
  ipcClient: {
    onlineSearch: vi.fn(),
    onlineCachePreview: vi.fn(),
    onlineChannelAgreementStatus: vi.fn(async () => ({ accepted: false })),
    getAudioBuffer: vi.fn(),
  },
}));

import { timeStretchToLengthMultiChannel } from '../../shared/audio/pitchDsp';
import { computeWarpedLoopChannels } from '../../src/services/stacks/warpDsp';
import {
  computeLayerSemitones,
  detectSimpleBpm,
  estimateLoopBeats,
  inferRoleFromSample,
  isOneShotLayer,
  makeStackLayer,
  oneShotStepPattern,
  parseSampleBpm,
  parseSampleKey,
  scoreOnlineCandidate,
  selectStackComposition,
  buildStackSlotPlan,
} from '../../src/services/stacks/stackTheory';
import { useStacksStore, parseStackRecipeJson, serializeStackRecipeJson, createEmptyProject } from '../../src/services/stacks/stacksStore';
import { defaultVolumeForRole } from '../../src/services/stacks/stackGenerator';
import type { OnlineSampleItem } from '../../src/services/stacks/stackTypes';
import type { AiMusicPlan } from '../../src/services/aiMusicAdvisor';

function sineBuffer(freq: number, seconds: number, sr: number, ch = 1): Float32Array[] {
  const n = Math.round(seconds * sr);
  const out: Float32Array[] = [];
  for (let c = 0; c < ch; c++) {
    const arr = new Float32Array(n);
    for (let i = 0; i < n; i++) arr[i] = Math.sin((2 * Math.PI * freq * i) / sr) * (c === 0 ? 0.8 : 0.7);
    out.push(arr);
  }
  return out;
}

function goertzelPower(x: Float32Array, start: number, len: number, freq: number, sr: number): number {
  const k = Math.round((len * freq) / sr);
  const w = (2 * Math.PI * k) / len;
  const cw = Math.cos(w);
  let s1 = 0, s2 = 0;
  for (let i = 0; i < len; i++) {
    const s0 = (x[start + i] || 0) + 2 * cw * s1 - s2;
    s2 = s1; s1 = s0;
  }
  return s1 * s1 + s2 * s2 - 2 * cw * s1 * s2;
}

function estimateFreq(x: Float32Array, sr: number, minF: number, maxF: number): number {
  const start = Math.floor(x.length * 0.2);
  const len = Math.min(Math.floor(x.length - start), Math.floor(sr * 0.4));
  let bf = minF, bp = -1;
  for (let f = minF; f <= maxF; f += 1) {
    const p = goertzelPower(x, start, len, f, sr);
    if (p > bp) { bp = p; bf = f; }
  }
  return bf;
}

const mkSample = (over: Partial<OnlineSampleItem> = {}): OnlineSampleItem => ({
  id: over.id || 'sp-1',
  name: over.name || 'Dark_Bell_Loop_Cmin_128bpm.wav',
  tags: over.tags || ['loop', 'bell'],
  duration: over.duration ?? 7.5,
  previewUrl: over.previewUrl || 'splice-direct://asset/abc12345',
  source: over.source || 'splice',
  extras: over.extras || { bpm: '128', key: 'C min', category: 'loop', pack: 'Pack A' },
  ...over,
});

describe('Stacks DSP: time-stretch & loop warp', () => {
  it('timeStretchToLengthMultiChannel 保持音高并精确改变长度', () => {
    const sr = 16000;
    const ch = sineBuffer(440, 2, sr, 2);
    const stretched = timeStretchToLengthMultiChannel(ch, sr * 3, sr);
    expect(stretched.length).toBe(2);
    expect(stretched[0].length).toBe(sr * 3);
    expect(stretched[1].length).toBe(sr * 3);
    const freq = estimateFreq(stretched[0], sr, 200, 1000);
    expect(freq).toBeGreaterThan(430);
    expect(freq).toBeLessThan(450);
  });

  it('computeWarpedLoopChannels 同时锁定 BPM 拍长与目标调（升八度长度仍精确）', () => {
    const sr = 12000;
    // 原 2 拍 120 BPM = 1s, 220Hz
    const ch = sineBuffer(220, 1, sr, 1);
    const out = computeWarpedLoopChannels(ch, sr, { semitones: 12, targetBeats: 8, targetBpm: 150 });
    // 8 拍 @150BPM = 3.2s
    const expected = Math.round((8 * 60 / 150) * sr);
    expect(out[0].length).toBe(expected);
    const freq = estimateFreq(out[0], sr, 300, 600);
    expect(freq).toBeGreaterThan(430);
    expect(freq).toBeLessThan(450);
  });
});

describe('Stacks theory: metadata & scoring', () => {
  it('解析 BPM / 调性（优先 extras，回退文件名）', () => {
    const s = mkSample({ name: 'Warm_Rhodes_Bbm_96BPM.wav', extras: {} });
    expect(parseSampleBpm(s)).toBe(96);
    expect(parseSampleKey(s)).toBe('A#m'); // toCompactKey 使用升号紧凑写法

    const s2 = mkSample({ name: 'loop1', extras: { bpm: '140', key: 'F# min' } });
    expect(parseSampleBpm(s2)).toBe(140);
    expect(parseSampleKey(s2)).toBe('F#m');
    expect(parseSampleKey(mkSample({ extras: { key: 'unknown' }, name: 'drum_loop', tags: [] }))).toBeNull();
  });

  it('推断 Loop 拍数与 One-shot 属性', () => {
    expect(estimateLoopBeats(4.0, 120)).toBe(8); // 2 小节
    expect(estimateLoopBeats(2.0, 120)).toBe(4); // 1 小节
    expect(estimateLoopBeats(7.9, 120)).toBe(16); // 4 小节
    expect(estimateLoopBeats(0.2, 120)).toBe(1);

    const drumOneShot = makeStackLayer(mkSample({ extras: { category: 'oneshot' }, duration: 0.4, name: 'Kick', tags: ['kick'] }), 'kick');
    expect(isOneShotLayer(drumOneShot)).toBe(true);
    expect(oneShotStepPattern('kick')).toEqual([0, 2]);
    expect(oneShotStepPattern('hat').length).toBe(8);
  });

  it('自动转调只对旋律类生效，手动半音偏移叠加', () => {
    const bass = makeStackLayer(mkSample({ extras: { bpm: '120', key: 'Fmin', category: 'loop' } }), 'bass');
    // F(5) -> C(0): 向下 5 半音到 C
    expect(computeLayerSemitones(bass, 'Cmin')).toBe(-5);
    bass.pitchOffset = 2;
    expect(computeLayerSemitones(bass, 'Cmin')).toBe(-3);

    const kick = makeStackLayer(mkSample({ extras: { category: 'oneshot' }, name: 'Kick' }), 'kick');
    expect(kick.autoPitch).toBe(false);
    expect(computeLayerSemitones(kick, 'Cmin')).toBe(0);
  });

  it('在线打分：同调且速度接近的 Loop 明显优于半音冲突且错速的 Loop', () => {
    const group = { role: 'melody' as const, type: 'loop' as const, keywords: ['dark bell loop', 'bell'], pitchMatched: true };
    const plan = { bpm: 120, bpmMin: 115, bpmMax: 125, keys: ['Cmin'] };
    const good = mkSample({ name: 'dark bell loop', tags: ['dark bell loop'], extras: { bpm: '120', key: 'C min', category: 'loop', pack: 'P' } });
    const bad = mkSample({ id: 'sp-bad', name: 'guitar', tags: ['guitar'], extras: { bpm: '75', key: 'F# min', category: 'oneshot', pack: 'P2' } });
    const sGood = scoreOnlineCandidate(good, group, plan);
    const sBad = scoreOnlineCandidate(bad, group, plan);
    expect(sGood.score).toBeGreaterThan(sBad.score + 30);
    expect(sGood.keyKind).toBe('exact');
  });

  it('整套组合去重、避开同 pack 扎堆并尊重最大层数', () => {
    const plan: AiMusicPlan = {
      genre: 'House', genreZh: '浩室', summary: '', bpm: 124, bpmMin: 120, bpmMax: 128, keys: ['Amin'], grooveTips: [],
      groups: [{ title: '贝斯', role: 'bass', type: 'loop', keywords: ['bass'], pitchMatched: true }],
    };
    const slots = buildStackSlotPlan(plan, 8);
    expect(slots.length).toBe(8);
    const shared = mkSample({ id: 'dup', extras: { bpm: '124', key: 'Amin', pack: 'SamePack', category: 'loop' } });
    const slotPools = slots.map((slot, i) => ({
      slot,
      pool: [
        { sample: shared, score: 95 - i, kwScore: 30, bpmScore: 28, keyKind: 'exact', sourceBpm: 124, sourceKey: 'Amin' },
        { sample: mkSample({ id: `u-${i}`, extras: { pack: `Pack${i}`, category: 'loop' } }), score: 70, kwScore: 20, bpmScore: 20, keyKind: 'exact', sourceBpm: 124, sourceKey: 'Amin' },
      ],
    }));
    const picked = selectStackComposition(slotPools, { targetKey: 'Amin', maxLayers: 8 });
    expect(picked.length).toBe(8);
    const ids = new Set(picked.map(p => p.candidate.sample.id));
    expect(ids.size).toBe(8);
  });

  it('简易 BPM 检测能识别合成 120 BPM 鼓点', () => {
    const sr = 8000;
    const seconds = 16;
    const mono = new Float32Array(sr * seconds);
    const beatSamples = Math.round((60 / 120) * sr);
    for (let b = 0; b * beatSamples < mono.length; b++) {
      const start = b * beatSamples;
      for (let j = 0; j < 240 && start + j < mono.length; j++) {
        mono[start + j] += Math.sin((2 * Math.PI * 100 * j) / sr) * Math.exp(-j / 40);
      }
    }
    const det = detectSimpleBpm(mono, sr);
    expect(det).not.toBeNull();
    expect(Math.abs(det!.bpm - 120)).toBeLessThanOrEqual(2);
  });

  it('默认分层音量 & 角色推断合理', () => {
    expect(defaultVolumeForRole('pad')).toBeLessThan(defaultVolumeForRole('bass'));
    expect(inferRoleFromSample({ name: 'Deep_808_Bass_loop.wav', tags: [] })).toBe('bass');
    expect(inferRoleFromSample({ name: 'Piano_Chords_Cmin.wav', tags: [] })).toBe('melody');
  });
});

describe('Stacks store & recipe', () => {
  beforeEach(() => {
    useStacksStore.setState({
      activeProject: createEmptyProject('测试 Stack'),
      savedProjects: [],
      past: [],
      future: [],
      dirty: false,
    });
  });

  it('最多 8 层、防重复，undo/redo 恢复结构与参数', () => {
    const st = useStacksStore.getState();
    for (let i = 0; i < 10; i++) {
      const r = st.addSampleLayer(mkSample({ id: `s-${i}` }), 'melody');
      if (i < 8) expect(r.ok).toBe(true);
      else expect(r.reason).toBe('full');
    }
    expect(useStacksStore.getState().activeProject.layers.length).toBe(8);
    expect(useStacksStore.getState().addSampleLayer(mkSample({ id: 's-1' })).reason).toBe('duplicate');

    const firstUid = useStacksStore.getState().activeProject.layers[0].uid;
    useStacksStore.getState().removeLayer(firstUid);
    expect(useStacksStore.getState().activeProject.layers.length).toBe(7);
    useStacksStore.getState().undo();
    expect(useStacksStore.getState().activeProject.layers.length).toBe(8);
    useStacksStore.getState().redo();
    expect(useStacksStore.getState().activeProject.layers.length).toBe(7);
  });

  it('保存 / 载入 / 复制 / 删除 本地库流程', () => {
    const st = useStacksStore.getState();
    st.addSampleLayer(mkSample({ id: 'keep' }));
    st.setBpm(128);
    const id = useStacksStore.getState().saveCurrent('House 骨架');
    expect(useStacksStore.getState().savedProjects.length).toBe(1);
    expect(useStacksStore.getState().dirty).toBe(false);

    useStacksStore.getState().setBpm(140);
    expect(useStacksStore.getState().dirty).toBe(true);
    expect(useStacksStore.getState().loadSaved(id)).toBe(true);
    expect(useStacksStore.getState().activeProject.bpm).toBe(128);

    const copyId = useStacksStore.getState().duplicateSaved(id);
    expect(copyId).not.toBe(id);
    expect(useStacksStore.getState().savedProjects.length).toBe(2);

    useStacksStore.getState().deleteSaved(copyId!);
    expect(useStacksStore.getState().savedProjects.length).toBe(1);
  });

  it('分享配方 JSON 往返保留参数，并跳过仅本机有效的录音层', () => {
    const proj = createEmptyProject('分享测试');
    proj.bpm = 134;
    proj.targetKey = 'F#min';
    proj.layers = [
      makeStackLayer(mkSample({ id: 'a' }), 'melody'),
      makeStackLayer(mkSample({ id: 'rec1', source: 'recording', name: '录音.wav' }), 'vocal'),
    ];
    proj.layers[0].volume = 0.42;
    const json = serializeStackRecipeJson(proj);
    const parsed = parseStackRecipeJson(json);
    expect(parsed).not.toBeNull();
    expect(parsed!.project.bpm).toBe(134);
    expect(parsed!.project.targetKey).toBe('F#m');
    expect(parsed!.project.layers.length).toBe(1);
    expect(parsed!.project.layers[0].volume).toBe(0.42);
    expect(parsed!.skippedRecordings).toBe(1);
    expect(parseStackRecipeJson('{"foo":1}')).toBeNull();
  });
});

describe('Stacks warp 超长源窗口保护', () => {
  it('60 秒超长源被裁剪到合理源拍窗口并在 2 秒内完成 warp', () => {
    const sr = 16000;
    const ch = sineBuffer(220, 60, sr, 2);
    const t0 = performance.now();
    const out = computeWarpedLoopChannels(ch, sr, { semitones: 0, targetBeats: 8, targetBpm: 120, sourceBpm: 120 });
    const elapsed = performance.now() - t0;
    // 8 拍 @120 BPM = 4 秒
    expect(out[0].length).toBe(Math.round(4 * sr));
    expect(elapsed).toBeLessThan(2000);
  });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mem } = vi.hoisted(() => {
  const store = new Map<string, string>();
  (globalThis as unknown as { localStorage: Storage }).localStorage = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => { store.set(k, String(v)); },
    removeItem: (k: string) => { store.delete(k); },
    clear: () => { store.clear(); },
    key: (i: number) => Array.from(store.keys())[i] ?? null,
    get length() { return store.size; },
  } as Storage;
  return { mem: store };
});

import {
  stepsToStepBeats,
  detectAudioExtFromBytes,
  inferGroupRoleFromLabel,
  stripAudioExt,
  getPersistedPadSlots,
} from '../../src/services/musicBridge';
import {
  getLayerOneShotPattern,
  isOneShotLayer,
  makeStackLayer,
  oneShotStepPattern,
} from '../../src/services/stacks/stackTheory';
import { useStacksStore, createEmptyProject } from '../../src/services/stacks/stacksStore';
import { usePadStore } from '../../src/stores/padStore';
import { useSequencerStore, totalStepsForTimeSignature } from '../../src/stores/sequencerStore';
import type { StackLayer, OnlineSampleItem } from '../../src/services/stacks/stackTypes';

function makeLocalSample(idSuffix: string): OnlineSampleItem {
  return {
    id: `local-${idSuffix}`,
    name: `Kick_${idSuffix}.wav`,
    tags: ['kick'],
    duration: 0.4,
    previewUrl: '',
    source: 'recording',
    extras: { filePath: `C:/stacks-recordings/local_${idSuffix}.wav`, localFile: '1', category: 'oneshot' },
  };
}

describe('musicBridge 纯函数与跨模块格式转换', () => {
  beforeEach(() => { mem.clear(); });

  it('stepsToStepBeats 正确将 8/16/32 步网格映射到一小节 0~4 拍', () => {
    expect(stepsToStepBeats([true, false, true, false, true, false, true, false], 8)).toEqual([0, 1, 2, 3]);
    expect(stepsToStepBeats([true, false, false, false, true, false, false, false], 8)).toEqual([0, 2]);
    const hat16 = Array.from({ length: 16 }, (_, i) => i % 2 === 0);
    expect(stepsToStepBeats(hat16, 16)).toEqual([0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5]);
    expect(stepsToStepBeats([false, true], 32)).toEqual([0.125]);
    expect(stepsToStepBeats([], 16)).toEqual([]);
  });

  it('detectAudioExtFromBytes 按魔数识别真实音频格式并回退合法扩展名', () => {
    const wav = new TextEncoder().encode('RIFF\x00\x00\x00\x00WAVEfmt ');
    expect(detectAudioExtFromBytes(wav)).toBe('.wav');
    expect(detectAudioExtFromBytes(new TextEncoder().encode('fLaCxxxx'))).toBe('.flac');
    expect(detectAudioExtFromBytes(new TextEncoder().encode('OggSxxxx'))).toBe('.ogg');
    expect(detectAudioExtFromBytes(new TextEncoder().encode('ID3\x03xxxx'))).toBe('.mp3');
    expect(detectAudioExtFromBytes(new Uint8Array([0xff, 0xfb, 0x90, 0x00]))).toBe('.mp3');
    expect(detectAudioExtFromBytes(new Uint8Array([0x00, 0x01, 0x02]), 'sample.OGG')).toBe('.ogg');
    expect(detectAudioExtFromBytes(new Uint8Array([0x00, 0x01, 0x02]), 'weird.bin')).toBe('.mp3');
  });

  it('inferGroupRoleFromLabel 与 stripAudioExt 行为稳定', () => {
    expect(inferGroupRoleFromLabel('Kick')).toBe('kick');
    expect(inferGroupRoleFromLabel('Clap / Snare')).toBe('snare');
    expect(inferGroupRoleFromLabel('Hi-Hat O')).toBe('hat');
    expect(inferGroupRoleFromLabel('808 Sub')).toBe('bass');
    expect(stripAudioExt('Pack_Kick_01.WAV')).toBe('Pack_Kick_01');
    expect(stripAudioExt('')).toBe('Sample');
  });

  it('getPersistedPadSlots 从 persist JSON 结构读取鼓垫标签并安全回退', () => {
    const defaults = getPersistedPadSlots();
    expect(defaults).toHaveLength(9);
    expect(defaults[0].label).toContain('Kick');

    mem.set('samplerhub-pad-state-v1', JSON.stringify({
      state: { pads: Array.from({ length: 9 }, (_, i) => ({ key: 'Q', name: 'Pad', sampleName: i === 0 ? 'Punchy Kick' : undefined })) },
      version: 0,
    }));
    const slots = getPersistedPadSlots();
    expect(slots[0].label).toContain('Punchy Kick');
  });
});

describe('Stacks 自定义节奏层（stepBeats）引擎语义与 Store 导入', () => {
  beforeEach(() => {
    mem.clear();
    useStacksStore.setState({
      activeProject: createEmptyProject('初始工程'),
      savedProjects: [],
      past: [],
      future: [],
      dirty: false,
      revision: 0,
    });
  });

  it('带 stepBeats 的层强制按 One-shot 触发并优先使用自定义拍位', () => {
    const base = makeStackLayer({ ...makeLocalSample('a'), duration: 8.0, extras: { ...makeLocalSample('a').extras, bpm: '128' } }, 'kick');
    expect(isOneShotLayer(base)).toBe(false);
    const custom: StackLayer = { ...base, stepBeats: [0, 0.75, 2.25] };
    expect(isOneShotLayer(custom)).toBe(true);
    expect(getLayerOneShotPattern(custom)).toEqual([0, 0.75, 2.25]);
    expect(getLayerOneShotPattern(base)).toEqual(oneShotStepPattern('kick'));
  });

  it('importRhythmLayers mode=new 同步 BPM、清洗排序拍位、递增 revision 且支持撤销', () => {
    const layer: StackLayer = {
      ...makeStackLayer(makeLocalSample('a'), 'kick'),
      stepBeats: [2, 0, 0, -1, 5, 1.5],
    };
    const res = useStacksStore.getState().importRhythmLayers({
      name: '音序器节奏',
      bpm: 142,
      layers: [layer],
      mode: 'new',
    });
    expect(res.added).toBe(1);
    const st = useStacksStore.getState();
    expect(st.activeProject.name).toBe('音序器节奏');
    expect(st.activeProject.bpm).toBe(142);
    expect(st.activeProject.layers[0].stepBeats).toEqual([0, 1.5, 2]);
    expect(st.activeProject.layers[0].autoPitch).toBe(false);
    expect(st.revision).toBe(1);

    // 深拷贝隔离：外部修改原数组不影响 store 内层数据
    expect(layer.stepBeats).toEqual([2, 0, 0, -1, 5, 1.5]);

    st.undo();
    // Stacks undo 回退音乐参数与层内容（工程名不在快照字段内，保持 Stacks 原生语义）
    expect(useStacksStore.getState().activeProject.layers).toHaveLength(0);
    expect(useStacksStore.getState().activeProject.bpm).toBe(120);
  });

  it('importRhythmLayers mode=merge 保留当前 Stacks BPM、只填空位且不覆盖已有层', () => {
    useStacksStore.getState().setBpm(168);
    const beforeUid = useStacksStore.getState().activeProject.id;
    const mk = (n: number): StackLayer => ({
      ...makeStackLayer(makeLocalSample(`m${n}`), 'snare'),
      stepBeats: [0, 2],
    });
    // 先放 7 层占位，剩余 1 个空位
    const pre: StackLayer[] = Array.from({ length: 7 }, (_, i) => ({ ...mk(i), uid: `pre-${i}` }));
    useStacksStore.setState({ activeProject: { ...useStacksStore.getState().activeProject, layers: pre } });

    const res = useStacksStore.getState().importRhythmLayers({
      name: '合并',
      bpm: 99,
      layers: [mk(8), mk(9)],
      mode: 'merge',
    });
    expect(res.added).toBe(1);
    expect(res.dropped).toBe(1);
    const st = useStacksStore.getState();
    expect(st.activeProject.layers).toHaveLength(8);
    expect(st.activeProject.layers[0].uid).toBe('pre-0');
    expect(st.activeProject.bpm).toBe(168);
    expect(st.activeProject.id).toBe(beforeUid);

    // 已满时再 merge 返回 0 不改动工程
    const res2 = useStacksStore.getState().importRhythmLayers({ name: '满员', bpm: 120, layers: [mk(10)], mode: 'merge' });
    expect(res2.added).toBe(0);
    expect(useStacksStore.getState().activeProject.layers).toHaveLength(8);
  });
});

describe('Pad / Sequencer 持久化 merge 清洗与运行时字段隔离', () => {
  it('padStore 脏数据清洗后保留默认 9 垫、钳制数值且不覆盖 activeKeys 等运行时状态', () => {
    const current = usePadStore.getState();
    const merged = usePadStore.persist.getOptions().merge?.({
      pads: [{ id: 'pad-1', filePath: '/a/kick.wav', volume: 99, pitch: -99 }],
      patterns: [{ id: 'p1', steps: 999, bpm: 9999, tracks: { 'pad-1': [{ active: true, velocity: 5 }] } }],
      currentPatternIndex: 99,
      isPlaying: true,
      activeKeys: ['HACK'],
    }, current);
    expect(merged?.pads).toHaveLength(9);
    expect(merged?.pads[0].filePath).toBe('/a/kick.wav');
    expect(merged?.pads[0].volume).toBe(1);
    expect(merged?.pads[0].pitch).toBe(-12);
    expect(merged?.patterns[0].steps).toBe(16);
    expect(merged?.patterns[0].bpm).toBe(250);
    expect(merged?.patterns[0].tracks['pad-1']).toHaveLength(16);
    expect(merged?.isPlaying).toBe(false);
    expect(merged?.activeKeys).toBeInstanceOf(Set);

    // 实际 set 后验证 partialize 不把运行时状态写入 localStorage
    usePadStore.getState().triggerPad('Q');
    const raw = mem.get('samplerhub-pad-state-v1');
    expect(raw).toBeTruthy();
    const persisted = JSON.parse(raw!).state;
    expect(persisted.activeKeys).toBeUndefined();
    expect(persisted.isPlaying).toBeUndefined();
    expect(Array.isArray(persisted.pads)).toBe(true);
  });

  it('sequencerStore 脏数据清洗限制轨道数、步数与 BPM 范围', () => {
    const merged = useSequencerStore.persist.getOptions().merge?.({
      tracks: Array.from({ length: 20 }, (_, i) => ({ id: `t${i}`, name: `T${i}`, stepCount: 999, steps: [true, false, 'bad'], velocity: -5, bpm: -1 })),
      bpm: 9999,
      timeSignature: '9/8',
    }, useSequencerStore.getState());
    expect(merged?.tracks).toHaveLength(10);
    expect(merged?.tracks[0].stepCount).toBe(16);
    expect(merged?.tracks[0].steps).toEqual([true, false, false, ...Array(13).fill(false)]);
    expect(merged?.tracks[0].velocity).toBe(0);
    expect(merged?.bpm).toBe(300);
    expect(merged?.timeSignature).toBe('4/4');
    expect(merged?.isPlaying).toBe(false);
  });
});

describe('步进音序器本地「我的步进」库（savedPatterns）', () => {
  const resetSeq = () => {
    useSequencerStore.setState((st) => ({
      bpm: 120,
      swing: 0,
      timeSignature: '4/4',
      savedPatterns: [],
      tracks: st.tracks.map((t) => ({ ...t, stepCount: 16, steps: Array(16).fill(false) })),
    }));
  };

  beforeEach(() => {
    mem.clear();
    resetSeq();
  });

  it('保存当前步进到本地库：记录摘要、最新在前并写入 localStorage', () => {
    const st = () => useSequencerStore.getState();
    st().setBpm(128);
    st().setStep('kick', 0, true);
    st().setStep('kick', 4, true);
    st().setStep('snare', 2, true);

    const res = st().savePatternToLibrary('  House 128  ');
    expect(res).toMatchObject({ name: 'House 128', updated: false });
    expect(st().savePatternToLibrary('   ')).toBeNull();

    const list = st().savedPatterns;
    expect(list).toHaveLength(1);
    expect(list[0].bpm).toBe(128);
    expect(list[0].timeSignature).toBe('4/4');
    expect(list[0].trackCount).toBe(6);
    expect(list[0].activeSteps).toBe(3);
    expect(JSON.parse(list[0].data).tracks.find((t: { id: string }) => t.id === 'kick').steps[0]).toBe(true);

    const persisted = JSON.parse(mem.get('samplerhub-sequencer-state-v1')!).state;
    expect(persisted.savedPatterns[0].name).toBe('House 128');
    expect(persisted.savedPatterns[0].activeSteps).toBe(3);
  });

  it('同名保存覆盖旧条目并置顶，不产生重复', () => {
    const st = () => useSequencerStore.getState();
    const first = st().savePatternToLibrary('Groove')!;
    st().setBpm(140);
    st().setStep('hihat', 1, true);
    st().savePatternToLibrary('Second');
    const again = st().savePatternToLibrary('Groove')!;

    expect(again.updated).toBe(true);
    expect(again.id).toBe(first.id);
    const list = st().savedPatterns;
    expect(list.map((p) => p.name)).toEqual(['Groove', 'Second']);
    expect(list[0].bpm).toBe(140);
    expect(list[0].activeSteps).toBe(1);
  });

  it('载入已保存步进恢复 BPM / 拍号 / 轨道步进与音色绑定，未知 id 返回 false', () => {
    const st = () => useSequencerStore.getState();
    st().setBpm(132);
    st().setTimeSignature('3/4');
    st().setStep('kick', 0, true);
    st().setStep('kick', 8, true);
    st().setTrackSample('kick', 42, 'C:/samples/kick.wav', 'Kick_808');
    const saved = st().savePatternToLibrary('ThreeFour')!;

    // 改动当前工程后再载入
    st().setBpm(90);
    st().setTimeSignature('4/4');
    st().resetPattern();
    st().removeTrack('snare');
    expect(st().tracks.find((t) => t.id === 'kick')?.steps[0]).toBe(false);
    expect(st().tracks.find((t) => t.id === 'snare')).toBeUndefined();

    expect(st().loadSavedPattern(saved.id)).toBe(true);
    const after = st();
    expect(after.bpm).toBe(132);
    expect(after.timeSignature).toBe('3/4');
    expect(after.isPlaying).toBe(false);
    const kick = after.tracks.find((t) => t.id === 'kick');
    expect(kick?.steps[0]).toBe(true);
    expect(kick?.steps[8]).toBe(true);
    expect(kick?.filePath).toBe('C:/samples/kick.wav');
    expect(kick?.sampleName).toBe('Kick_808');
    expect(after.tracks.find((t) => t.id === 'snare')).toBeTruthy();

    expect(st().loadSavedPattern('missing-id')).toBe(false);
  });

  it('删除条目后列表移除；merge 清洗丢弃损坏快照、重复 id / 重名并限制上限 50 条', () => {
    const st = () => useSequencerStore.getState();
    const a = st().savePatternToLibrary('A')!;
    const b = st().savePatternToLibrary('B')!;
    expect(st().savedPatterns.map((p) => p.name)).toEqual(['B', 'A']);
    st().deleteSavedPattern(b.id);
    expect(st().savedPatterns.map((p) => p.name)).toEqual(['A']);

    const validData = st().exportPattern();
    const rawList: unknown[] = [
      { id: 'ok-1', name: 'Good', savedAt: 1000, data: validData },
      { id: 'ok-1', name: 'DupId', savedAt: 2000, data: validData },
      { id: 'ok-2', name: 'Good', savedAt: 3000, data: validData },
      { id: 'bad-1', name: 'BrokenJson', savedAt: 4000, data: '{not json' },
      { id: '', name: 'NoId', data: validData },
      { id: 'bad-2', name: 'EmptyTracks', data: JSON.stringify({ tracks: [] }) },
      { id: 'bad-3', name: 'Oversize', data: 'x'.repeat(2 * 1024 * 1024 + 1) },
      null,
    ];
    for (let i = 0; i < 60; i++) rawList.push({ id: `bulk-${i}`, name: `Bulk ${i}`, savedAt: 5000 + i, data: validData });
    const merged = useSequencerStore.persist.getOptions().merge?.({
      savedPatterns: rawList,
      tracks: st().tracks,
      bpm: 120,
    }, st());
    const cleaned = merged?.savedPatterns ?? [];
    expect(cleaned).toHaveLength(50);
    expect(cleaned[0]).toMatchObject({ id: 'ok-1', name: 'Good', bpm: 120, trackCount: 6 });
    expect(cleaned.some((p) => p.name === 'DupId' || p.name === 'BrokenJson' || p.name === 'NoId' || p.name === 'EmptyTracks' || p.name === 'Oversize')).toBe(false);
    expect(cleaned.every((p) => typeof p.data === 'string' && p.data.length > 0)).toBe(true);
  });
});

describe('拍号动态网格（3/4 / 6/8 = 24 格，4/4 = 32 格）', () => {
  const resetSeqForTs = () => {
    useSequencerStore.setState((st) => ({
      timeSignature: '4/4',
      bpm: 120,
      savedPatterns: [],
      tracks: st.tracks.slice(0, 6).map((t) => ({ ...t, stepCount: 16, steps: Array(16).fill(false) })),
    }));
  };

  beforeEach(() => {
    mem.clear();
    resetSeqForTs();
  });

  it('totalStepsForTimeSignature 与引擎总步数一致', () => {
    expect(totalStepsForTimeSignature('4/4')).toBe(32);
    expect(totalStepsForTimeSignature('3/4')).toBe(24);
    expect(totalStepsForTimeSignature('6/8')).toBe(24);
  });

  it('切到 3/4 / 6/8 时 32 步轨道自动回落 16 步并截断超出的步进；切回 4/4 可再选 32 步', () => {
    const st = () => useSequencerStore.getState();
    st().setTrackStepCount('kick', 32);
    // 点亮第 1 格与第 20 格（第 20 格位于 16 步之后）
    st().setStep('kick', 0, true);
    st().setStep('kick', 19, true);
    expect(st().tracks.find((t) => t.id === 'kick')?.stepCount).toBe(32);

    st().setTimeSignature('3/4');
    const kick34 = st().tracks.find((t) => t.id === 'kick')!;
    expect(kick34.stepCount).toBe(16);
    expect(kick34.steps).toHaveLength(16);
    expect(kick34.steps[0]).toBe(true);
    expect(kick34.steps[19]).toBeUndefined();

    // 3/4 下不允许再设回 32 步
    st().setTrackStepCount('kick', 32);
    expect(st().tracks.find((t) => t.id === 'kick')?.stepCount).toBe(16);

    // 6/8 同样限制
    st().setTimeSignature('6/8');
    st().setTrackStepCount('kick', 32);
    expect(st().tracks.find((t) => t.id === 'kick')?.stepCount).toBe(16);

    // 切回 4/4 后 32 步重新可选
    st().setTimeSignature('4/4');
    st().setTrackStepCount('kick', 32);
    expect(st().tracks.find((t) => t.id === 'kick')?.stepCount).toBe(32);
    expect(st().tracks.find((t) => t.id === 'kick')?.steps).toHaveLength(32);
  });

  it('importPattern / merge 持久化数据在 3/4 下把非法 32 步轨道收敛为 16 步', () => {
    const st = () => useSequencerStore.getState();
    const json = JSON.stringify({
      version: 2,
      bpm: 100,
      timeSignature: '3/4',
      tracks: [
        { id: 'kick', name: 'Kick', type: 'drum', stepCount: 32, steps: [...Array(32).fill(false).map((_, i) => i === 0 || i === 18)] },
        { id: 'hat', name: 'Hat', type: 'drum', stepCount: 8, steps: [true, false, true, false, true, false, true, false] },
      ],
    });
    expect(st().importPattern(json)).toBe(true);
    const tracks = st().tracks;
    expect(tracks[0].stepCount).toBe(16);
    expect(tracks[0].steps).toHaveLength(16);
    expect(tracks[0].steps[0]).toBe(true);
    expect(tracks[1].stepCount).toBe(8);
    expect(tracks[1].steps).toHaveLength(8);

    const merged = useSequencerStore.persist.getOptions().merge?.({
      timeSignature: '6/8',
      bpm: 120,
      tracks: [{ id: 'kick', name: 'Kick', type: 'drum', stepCount: 32, steps: Array(32).fill(true) }],
    }, st());
    expect(merged?.timeSignature).toBe('6/8');
    expect(merged?.tracks[0].stepCount).toBe(16);
    expect(merged?.tracks[0].steps).toHaveLength(16);
  });
});

describe('我的步进：重命名与创建副本', () => {
  beforeEach(() => {
    mem.clear();
    useSequencerStore.setState((st) => ({
      bpm: 120, swing: 0, timeSignature: '4/4', savedPatterns: [],
      tracks: st.tracks.map((t) => ({ ...t, stepCount: 16, steps: Array(16).fill(false) })),
    }));
  });

  it('renameSavedPattern 校验空名 / 未知 id / 重名冲突，成功时保留 id 与内容', () => {
    const st = () => useSequencerStore.getState();
    const a = st().savePatternToLibrary('Groove')!;
    const b = st().savePatternToLibrary('Fill')!;

    expect(st().renameSavedPattern(a.id, '   ')).toBe(false);
    expect(st().renameSavedPattern('missing', 'X')).toBe(false);
    expect(st().renameSavedPattern(a.id, 'Fill')).toBe(false);
    expect(st().savedPatterns.find((p) => p.id === a.id)?.name).toBe('Groove');
    // 改成自身同名视为成功且不变
    expect(st().renameSavedPattern(a.id, ' Groove ')).toBe(true);

    const before = st().savedPatterns.find((p) => p.id === a.id)!;
    expect(st().renameSavedPattern(a.id, '  House Groove  ')).toBe(true);
    const renamed = st().savedPatterns.find((p) => p.id === a.id)!;
    expect(renamed.name).toBe('House Groove');
    // 改名只动名字，不改动保存的快照与时间戳
    expect(renamed.data).toBe(before.data);
    expect(renamed.savedAt).toBe(before.savedAt);
    expect(st().savedPatterns.find((p) => p.id === b.id)?.name).toBe('Fill');
    expect(st().savedPatterns).toHaveLength(2);
    // 改名后名字可被其它条目复用
    expect(st().renameSavedPattern(b.id, 'Groove')).toBe(true);
  });

  it('duplicateSavedPattern 插在原条目之后并自动去重名称，达到 50 条上限返回 null', () => {
    const st = () => useSequencerStore.getState();
    const a = st().savePatternToLibrary('Groove')!;
    st().setStep('kick', 0, true);
    const b = st().savePatternToLibrary('Fill')!;

    const c1 = st().duplicateSavedPattern(a.id, 'Groove copy')!;
    expect(c1.name).toBe('Groove copy');
    expect(st().savedPatterns.map((p) => p.name)).toEqual(['Fill', 'Groove', 'Groove copy']);
    expect(st().savedPatterns[2].id).toBe(c1.id);
    expect(st().savedPatterns[2].activeSteps).toBe(0);

    // 同名冲突时自动追加序号
    const c2 = st().duplicateSavedPattern(a.id, 'Groove copy')!;
    expect(c2.name).toBe('Groove copy 2');
    expect(st().duplicateSavedPattern('missing')).toBeNull();

    // 副本可独立重命名并载入
    expect(st().renameSavedPattern(c1.id, 'Groove A')).toBe(true);
    expect(st().loadSavedPattern(c1.id)).toBe(true);

    // 填满上限后拒绝再复制
    for (let i = 0; i < 60; i++) st().savePatternToLibrary(`Bulk ${i}`);
    expect(st().savedPatterns).toHaveLength(50);
    expect(st().duplicateSavedPattern(st().savedPatterns[0].id)).toBeNull();
  });
});

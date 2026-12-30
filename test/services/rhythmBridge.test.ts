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
import { useSequencerStore } from '../../src/stores/sequencerStore';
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

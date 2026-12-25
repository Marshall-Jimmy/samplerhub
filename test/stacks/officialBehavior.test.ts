import { beforeEach, describe, expect, it } from 'vitest';
import { useStacksStore, createEmptyProject } from '../../src/services/stacks/stacksStore';
import { makeStackLayer } from '../../src/services/stacks/stackTheory';
import type { OnlineSampleItem } from '../../src/services/stacks/stackTypes';

const smp = (id: string): OnlineSampleItem => ({
  id, name: `${id}.wav`, tags: [], duration: 8, previewUrl: `https://example.com/${id}.mp3`,
  source: 'splice', extras: { bpm: '120', category: 'loop' },
});

describe('Stacks 官方手感规则（借鉴 Splice Store）', () => {
  beforeEach(() => {
    useStacksStore.setState({ activeProject: createEmptyProject('T'), savedProjects: [], past: [], future: [], dirty: false });
  });

  it('Solo 排他：同一时间只 Solo 一层；Solo 激活时禁止 Mute', () => {
    const st = useStacksStore.getState();
    st.addSampleLayer(smp('a'));
    st.addSampleLayer(smp('b'));
    st.addSampleLayer(smp('c'));
    const [a, b, c] = useStacksStore.getState().activeProject.layers.map(l => l.uid);

    useStacksStore.getState().toggleSolo(a);
    expect(useStacksStore.getState().activeProject.layers.map(l => l.solo)).toEqual([true, false, false]);

    // 有 Solo 时尝试 Mute b 应被忽略
    useStacksStore.getState().setLayerMuted(b, true);
    expect(useStacksStore.getState().activeProject.layers.find(l => l.uid === b)?.muted).toBe(false);

    // 点 b 的 Solo 自动取消 a 的 Solo
    useStacksStore.getState().toggleSolo(b);
    expect(useStacksStore.getState().activeProject.layers.map(l => l.solo)).toEqual([false, true, false]);
    void c;

    // 再点 b 取消 Solo
    useStacksStore.getState().toggleSolo(b);
    expect(useStacksStore.getState().activeProject.layers.every(l => !l.solo)).toBe(true);
  });

  it('音量归零自动 Mute，取消静音时恢复默认音量 0.5', () => {
    useStacksStore.getState().addSampleLayer(smp('a'));
    const uid = useStacksStore.getState().activeProject.layers[0].uid;
    useStacksStore.getState().setLayerVolume(uid, 0);
    expect(useStacksStore.getState().activeProject.layers[0].muted).toBe(true);
    expect(useStacksStore.getState().activeProject.layers[0].volume).toBe(0);

    useStacksStore.getState().setLayerMuted(uid, false);
    expect(useStacksStore.getState().activeProject.layers[0].muted).toBe(false);
    expect(useStacksStore.getState().activeProject.layers[0].volume).toBeCloseTo(0.5);
  });

  it('种子锁定禁止换/删，解锁后可操作并清除 seedId', () => {
    const layers = [makeStackLayer(smp('seed')), makeStackLayer(smp('other'))];
    useStacksStore.getState().replaceGeneratedLayers({
      name: 'SeedStack', prompt: '', bpm: 124, targetKey: 'Am', layers, seedId: 'seed',
    });
    const st = useStacksStore.getState();
    expect(st.activeProject.seedLocked).toBe(true);
    const seedUid = st.activeProject.layers[0].uid;

    st.removeLayer(seedUid);
    expect(useStacksStore.getState().activeProject.layers.length).toBe(2);
    st.swapLayerSample(seedUid, smp('new'));
    expect(useStacksStore.getState().activeProject.layers[0].sample.id).toBe('seed');

    useStacksStore.getState().setSeedLocked(false);
    useStacksStore.getState().removeLayer(seedUid);
    expect(useStacksStore.getState().activeProject.layers.length).toBe(1);
    expect(useStacksStore.getState().activeProject.seedId).toBeUndefined();
  });

  it('BPM 拖动会话只记一次撤销；单次 setBpm 也可撤销', () => {
    const st = useStacksStore.getState();
    st.setBpm(120);
    // 重置 past 干净基线
    useStacksStore.setState({ past: [] });
    const s = useStacksStore.getState();
    s.beginBpmAdjust();
    s.setBpm(122);
    s.setBpm(125);
    s.setBpm(130);
    s.endBpmAdjust();

    expect(useStacksStore.getState().activeProject.bpm).toBe(130);
    useStacksStore.getState().undo();
    expect(useStacksStore.getState().activeProject.bpm).toBe(120);

    // 单次键盘式改 BPM 也记一次 user 快照
    useStacksStore.getState().setBpm(90);
    expect(useStacksStore.getState().activeProject.bpm).toBe(90);
    useStacksStore.getState().undo();
    expect(useStacksStore.getState().activeProject.bpm).toBe(120);
  });
});

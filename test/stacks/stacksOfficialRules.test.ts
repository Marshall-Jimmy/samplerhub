import { describe, expect, it } from 'vitest';
import {
  getProjectCycleBeats,
  isCompatibleLoopForStack,
  isValidSeedLoop,
  makeStackLayer,
  parseStackInstruction,
} from '../../src/services/stacks/stackTheory';
import { useStacksStore } from '../../src/services/stacks/stacksStore';
import type { OnlineSampleItem } from '../../src/services/stacks/stackTypes';

const s = (over: Partial<OnlineSampleItem>): OnlineSampleItem => ({
  id: 'x', name: 'loop.wav', tags: [], duration: 8, previewUrl: 'https://x', source: 'splice', extras: { category: 'loop' }, ...over,
});

describe('Splice 官方规则对齐', () => {
  it('种子必须是 Loop，One-shot 和超 30 秒拒绝', () => {
    expect(isValidSeedLoop(s({ extras: { category: 'loop' }, duration: 7.5 }))).toBe(true);
    expect(isValidSeedLoop(s({ extras: { category: 'oneshot' }, duration: 0.4 }))).toBe(false);
    expect(isValidSeedLoop(s({ extras: {}, duration: 0.8 }))).toBe(false);
    expect(isValidSeedLoop(s({ extras: { category: 'loop' }, duration: 40 }))).toBe(false);
  });

  it('兼容加号规则：±20%（含半倍速折算）外的 Loop 不允许一键加入', () => {
    expect(isCompatibleLoopForStack(s({ extras: { category: 'oneshot' }, duration: 0.4 }), 120).ok).toBe(false);
    expect(isCompatibleLoopForStack(s({ extras: { bpm: '130' } }), 120).ok).toBe(true); // 130 vs 120 ≈ +8%
    expect(isCompatibleLoopForStack(s({ extras: { bpm: '180' } }), 120).ok).toBe(false); // 180 或 90 都超出 ±20%
    expect(isCompatibleLoopForStack(s({ extras: { bpm: '60' } }), 130).ok).toBe(true); // 半倍速折算 120 接近 130
  });

  it('numBars 决定 Stack 循环周期 maxBeat = max(numBars)*4', () => {
    const l1 = makeStackLayer(s({ extras: { category: 'loop', bpm: '120' }, duration: 4 })); // 8 拍 = 2 小节
    const l2 = makeStackLayer(s({ extras: { category: 'loop', bpm: '120' }, duration: 8 })); // 16 拍 = 4 小节
    expect(l1.numBars).toBe(2);
    expect(l2.numBars).toBe(4);
    expect(getProjectCycleBeats({ layers: [l1, l2] })).toBe(16);
    expect(getProjectCycleBeats({ layers: [{ numBars: 4 }, { numBars: 8 }] })).toBe(32);
  });

  it('整栈半音移调 ±24 限制且不改变 BPM，可 Reset to Original', () => {
    useStacksStore.setState({ activeProject: { ...useStacksStore.getState().activeProject, targetKey: 'Cmin', baseTargetKey: 'Cmin', keyTranspose: 0, bpm: 124 } });
    useStacksStore.getState().transposeKey(3);
    expect(useStacksStore.getState().activeProject.bpm).toBe(124);
    expect(useStacksStore.getState().activeProject.keyTranspose).toBe(3);
    useStacksStore.getState().transposeKey(30);
    expect(useStacksStore.getState().activeProject.keyTranspose).toBe(24);
    useStacksStore.getState().resetKey();
    expect(useStacksStore.getState().activeProject.targetKey).toBe('Cmin');
    expect(useStacksStore.getState().activeProject.keyTranspose).toBe(0);
    expect(useStacksStore.getState().activeProject.bpm).toBe(124);
  });

  it('自然语言改栈解析：BPM、换鼓冲击力、删人声', () => {
    const p1 = parseStackInstruction('Change the BPM to 90');
    expect(p1.bpm).toBe(90);
    const p2 = parseStackInstruction('把鼓换得更有冲击力');
    expect(p2.swapTargets).toContain('drums');
    expect(p2.keywords).toContain('punchy');
    const p3 = parseStackInstruction('删了人声');
    expect(p3.removeTargets).toContain('vocal');
    const p4 = parseStackInstruction('换个暖一点的贝斯，BPM 调到 95');
    expect(p4.bpm).toBe(95);
    expect(p4.swapTargets).toContain('bass');
    expect(p4.keywords).toContain('warm');
  });
});

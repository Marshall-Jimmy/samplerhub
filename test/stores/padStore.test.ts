import { beforeEach, describe, expect, it } from 'vitest';
import { usePadStore } from '../../src/stores/padStore';

describe('padStore pattern safety & sample naming', () => {
  beforeEach(() => {
    usePadStore.getState().resetPads();
    const s = usePadStore.getState();
    usePadStore.setState({
      patterns: [
        { id: 'p0', name: 'P1', steps: 16, swing: 0, bpm: 120, tracks: {} },
        { id: 'p1', name: 'P2', steps: 16, swing: 0, bpm: 120, tracks: {} },
      ],
      currentPatternIndex: 0,
      isPlaying: false,
    });
  });

  it('setPadSample preserves pad instrument name for picker filtering', () => {
    usePadStore.getState().setPadSample('pad-1', 10, 'D:/Samples/fat_kick.wav', 'fat_kick');
    const pad = usePadStore.getState().pads.find((p) => p.id === 'pad-1')!;
    expect(pad.name).toBe('Kick');
    expect(pad.sampleName).toBe('fat_kick');
  });

  it('setCurrentPattern clamps out-of-range indices (next button overflow)', () => {
    usePadStore.getState().setCurrentPattern(99);
    expect(usePadStore.getState().currentPatternIndex).toBe(1);
    usePadStore.getState().setCurrentPattern(-5);
    expect(usePadStore.getState().currentPatternIndex).toBe(0);
  });

  it('deletePattern never leaves patterns array empty', () => {
    usePadStore.getState().deletePattern(1);
    usePadStore.getState().deletePattern(0);
    usePadStore.getState().deletePattern(0);
    const s = usePadStore.getState();
    expect(s.patterns.length).toBeGreaterThanOrEqual(1);
    expect(s.currentPatternIndex).toBeGreaterThanOrEqual(0);
    expect(s.patterns[s.currentPatternIndex]).toBeDefined();
  });

  it('resizing steps 16 -> 32 resizes track arrays and allows toggling step 20', () => {
    const s = usePadStore.getState();
    s.toggleStep(0, 'pad-1', 0);
    s.updatePattern(0, { steps: 32 });
    const p = usePadStore.getState().patterns[0];
    expect(p.tracks['pad-1']).toHaveLength(32);
    expect(p.tracks['pad-1'][0].active).toBe(true);
    expect(p.tracks['pad-1'][20].active).toBe(false);
    usePadStore.getState().toggleStep(0, 'pad-1', 20);
    const after = usePadStore.getState().patterns[0].tracks['pad-1'][20];
    expect(after.active).toBe(true);
    expect(after.velocity).toBe(0.8);
  });

  it('setStepActive is idempotent for drag painting', () => {
    const s = usePadStore.getState();
    s.setStepActive(0, 'pad-1', 2, true);
    s.setStepActive(0, 'pad-1', 2, true);
    expect(usePadStore.getState().patterns[0].tracks['pad-1'][2].active).toBe(true);
  });
});

import { beforeEach, describe, expect, it } from 'vitest';
import { createEmptyProject, useStacksStore } from '../../src/services/stacks/stacksStore';
import { isStackLayerLocked } from '../../src/services/stacks/stackTheory';
import type { OnlineSampleItem } from '../../src/services/stacks/stackTypes';

function makeLoop(id: string, name: string, bpm = 128): OnlineSampleItem {
  return {
    id,
    name,
    tags: ['loop'],
    duration: 4,
    previewUrl: `https://example.com/${id}.mp3`,
    source: 'splice',
    extras: { category: 'loop', bpm: String(bpm), key: 'Amin' },
  };
}

describe('Stacks pro features (per-layer lock, bars snapping, spin unlocked)', () => {
  beforeEach(() => {
    if (typeof localStorage !== 'undefined') localStorage.clear();
    useStacksStore.setState({
      activeProject: createEmptyProject('Test Stack'),
      savedProjects: [],
      dirty: false,
      past: [],
      future: [],
      revision: 0,
    });
  });

  it('recognizes both per-layer lock and legacy seedLocked', () => {
    const store = useStacksStore.getState();
    store.addSampleLayer(makeLoop('seed-1', 'Drum Seed'));
    store.addSampleLayer(makeLoop('layer-2', 'Bass Line'));

    const proj1 = useStacksStore.getState().activeProject;
    const [l1, l2] = proj1.layers;
    expect(isStackLayerLocked(proj1, l1)).toBe(false);
    expect(isStackLayerLocked(proj1, l2)).toBe(false);

    useStacksStore.setState({
      activeProject: { ...proj1, seedId: 'seed-1', seedLocked: true },
    });
    const proj2 = useStacksStore.getState().activeProject;
    expect(isStackLayerLocked(proj2, proj2.layers[0])).toBe(true);
    expect(isStackLayerLocked(proj2, proj2.layers[1])).toBe(false);

    useStacksStore.getState().toggleLayerLock(proj2.layers[1].uid);
    const proj3 = useStacksStore.getState().activeProject;
    expect(isStackLayerLocked(proj3, proj3.layers[1])).toBe(true);
  });

  it('prevents removeLayer and swapLayerSample on locked non-seed layers', () => {
    const store = useStacksStore.getState();
    store.addSampleLayer(makeLoop('a', 'Kick Loop'));
    store.addSampleLayer(makeLoop('b', 'Pad Loop'));
    const uidB = useStacksStore.getState().activeProject.layers[1].uid;

    useStacksStore.getState().toggleLayerLock(uidB);
    useStacksStore.getState().removeLayer(uidB);
    expect(useStacksStore.getState().activeProject.layers).toHaveLength(2);

    useStacksStore.getState().swapLayerSample(uidB, makeLoop('b-new', 'New Pad Loop'));
    expect(useStacksStore.getState().activeProject.layers[1].sample.id).toBe('b');

    useStacksStore.getState().toggleLayerLock(uidB);
    useStacksStore.getState().swapLayerSample(uidB, makeLoop('b-new', 'New Pad Loop'));
    expect(useStacksStore.getState().activeProject.layers[1].sample.id).toBe('b-new');
    useStacksStore.getState().removeLayer(uidB);
    expect(useStacksStore.getState().activeProject.layers).toHaveLength(1);
  });

  it('snaps layer bar counts to 1, 2, 4, or 8', () => {
    const store = useStacksStore.getState();
    store.addSampleLayer(makeLoop('a', 'Synth Loop'));
    const uid = useStacksStore.getState().activeProject.layers[0].uid;

    useStacksStore.getState().setLayerBars(uid, 0.5);
    expect(useStacksStore.getState().activeProject.layers[0].numBars).toBe(1);

    useStacksStore.getState().setLayerBars(uid, 2.2);
    expect(useStacksStore.getState().activeProject.layers[0].numBars).toBe(2);

    useStacksStore.getState().setLayerBars(uid, 5);
    expect(useStacksStore.getState().activeProject.layers[0].numBars).toBe(4);

    useStacksStore.getState().setLayerBars(uid, 16);
    expect(useStacksStore.getState().activeProject.layers[0].numBars).toBe(8);
  });

  it('replaces unlocked layers in a single undo step while preserving locked layers', () => {
    const store = useStacksStore.getState();
    store.addSampleLayer(makeLoop('a', 'Locked Drum'));
    store.addSampleLayer(makeLoop('b', 'Open Bass'));
    store.addSampleLayer(makeLoop('c', 'Open Melody'));
    const [la, lb, lc] = useStacksStore.getState().activeProject.layers;

    useStacksStore.getState().toggleLayerLock(la.uid);
    useStacksStore.getState().adjustPitchOffset(lb.uid, 3);
    const pastBefore = useStacksStore.getState().past.length;

    useStacksStore.getState().replaceUnlockedLayers([
      { uid: la.uid, sample: makeLoop('a-should-skip', 'Skipped') },
      { uid: lb.uid, sample: makeLoop('b-next', 'Next Bass') },
      { uid: lc.uid, sample: makeLoop('c-next', 'Next Melody') },
    ]);

    const after = useStacksStore.getState().activeProject.layers;
    expect(useStacksStore.getState().past.length).toBe(pastBefore + 1);
    expect(after[0].sample.id).toBe('a');
    expect(after[1].sample.id).toBe('b-next');
    expect(after[1].pitchOffset).toBe(0);
    expect(after[2].sample.id).toBe('c-next');

    useStacksStore.getState().undo();
    const undone = useStacksStore.getState().activeProject.layers;
    expect(undone[0].sample.id).toBe('a');
    expect(undone[1].sample.id).toBe('b');
    expect(undone[2].sample.id).toBe('c');
  });
});

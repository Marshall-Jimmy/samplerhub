import { beforeEach, describe, expect, it } from 'vitest';
import { useSequencerStore } from '../../src/stores/sequencerStore';

describe('sequencerStore track/sample & pattern logic', () => {
  beforeEach(() => {
    useSequencerStore.setState(useSequencerStore.getState(), true);
    useSequencerStore.getState().setTracks([
      { id: 'kick', name: 'Kick', type: 'drum', stepCount: 16, steps: Array(16).fill(false), velocity: 0.9, pan: 0, pitch: 0, delaySend: 0, reverbSend: 0 },
    ]);
    useSequencerStore.getState().setIsPlaying(false);
  });

  it('setTrackSample keeps instrument track name and stores sampleName separately', () => {
    const s = useSequencerStore.getState();
    s.setTrackSample('kick', 42, 'D:/Samples/Kick_140.wav', 'Kick_140');
    const t = useSequencerStore.getState().tracks[0];
    expect(t.name).toBe('Kick'); // must NOT become "Kick_140"
    expect(t.sampleName).toBe('Kick_140');
    expect(t.filePath).toBe('D:/Samples/Kick_140.wav');
    expect(t.sampleId).toBe(42);
  });

  it('setStep is idempotent for drag-painting (unlike toggleStep)', () => {
    const s = useSequencerStore.getState();
    s.setStep('kick', 3, true);
    s.setStep('kick', 3, true);
    expect(useSequencerStore.getState().tracks[0].steps[3]).toBe(true);
    s.setStep('kick', 3, false);
    s.setStep('kick', 3, false);
    expect(useSequencerStore.getState().tracks[0].steps[3]).toBe(false);
  });

  it('export/import roundtrip preserves sample bindings, mute/solo and migrates legacy swing ratio', () => {
    const s = useSequencerStore.getState();
    s.setTrackSample('kick', 7, 'D:/Samples/k.wav', 'k');
    s.setTrackMuted('kick', true);
    s.setBpm(128);
    s.setSwing(35);
    const json = s.exportPattern();

    s.resetPattern();
    s.setTrackSample('kick', 99, 'D:/other.wav', 'other');
    expect(useSequencerStore.getState().importPattern(json)).toBe(true);
    const st = useSequencerStore.getState();
    expect(st.bpm).toBe(128);
    expect(st.swing).toBe(35);
    expect(st.tracks[0].filePath).toBe('D:/Samples/k.wav');
    expect(st.tracks[0].sampleName).toBe('k');
    expect(st.tracks[0].muted).toBe(true);
    expect(st.tracks[0].name).toBe('Kick');

    // Legacy pattern with swing ratio 0..1 migrates to percentage
    expect(st.importPattern(JSON.stringify({ bpm: 0, swing: 0.5, tracks: [{ name: 'T', steps: [true] }] }))).toBe(true);
    const st2 = useSequencerStore.getState();
    expect(st2.swing).toBe(50);
    expect(st2.bpm).toBeGreaterThanOrEqual(20);
    expect(st2.tracks[0].steps).toHaveLength(16);
  });

  it('setBpm guards against 0/NaN producing infinite step duration', () => {
    const s = useSequencerStore.getState();
    s.setBpm(0);
    expect(useSequencerStore.getState().bpm).toBe(120);
    s.setBpm(Number.NaN);
    expect(Number.isFinite(useSequencerStore.getState().bpm)).toBe(true);
  });
});

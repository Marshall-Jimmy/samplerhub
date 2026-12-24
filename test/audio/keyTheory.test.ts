import { describe, it, expect } from 'vitest';
import {
  parseMusicalKey,
  transposeMusicalKey,
  toCompactKey,
  computeSemitonesForTarget,
  transposeFileName,
} from '../../shared/audio/keyTheory';

describe('musical key parsing & transposition', () => {
  it('parses common suffix styles and normalizes them on transpose', () => {
    expect(transposeMusicalKey('Amin', 3)).toBe('Cmin');
    expect(transposeMusicalKey('Am', 3)).toBe('Cm');
    expect(transposeMusicalKey('A minor', 3)).toBe('C minor');
    expect(transposeMusicalKey('A', 3)).toBe('C');
    expect(transposeMusicalKey('Cmaj', 5)).toBe('Fmaj');
    expect(transposeMusicalKey('Cmaj', -7)).toBe('Fmaj');
    expect(transposeMusicalKey('Cmaj', -5)).toBe('Gmaj');
    expect(transposeMusicalKey('Cmaj', -2)).toBe('A#maj'); // sharps convention matches Splice filter keys
    expect(transposeMusicalKey('F#m', 6)).toBe('Cm');
    expect(transposeMusicalKey('F#m', 1)).toBe('Gm');
    expect(transposeMusicalKey('Bbmin', 2)).toBe('Cmin');
    expect(parseMusicalKey('not-a-key')).toBeNull();
    expect(parseMusicalKey('Bass')).toBeNull();
  });

  it('formats compact labels for UI badges', () => {
    expect(toCompactKey('Amin')).toBe('Am');
    expect(toCompactKey('Cmaj')).toBe('C');
    expect(toCompactKey('F#min')).toBe('F#m');
  });

  it('computes smart shortest-natural semitone offsets', () => {
    expect(computeSemitonesForTarget('Amin', 0)).toBe(3); // A -> C = +3
    expect(computeSemitonesForTarget('Amin', 7)).toBe(-2); // A -> G = -2
    expect(computeSemitonesForTarget('Fmin', 0)).toBe(-5); // F -> C = -5
    expect(computeSemitonesForTarget('Cmaj', 5)).toBe(5); // C -> F = +5
  });
});

describe('transposeFileName — filename key sync for DAW export', () => {
  it('replaces key tokens in place while preserving suffix style and BPM/name', () => {
    expect(transposeFileName('Afro_Perc_Loop_105bpm_Amin.wav', 3, 'Amin').fileName)
      .toBe('Afro_Perc_Loop_105bpm_Cmin.wav');
    expect(transposeFileName('Vocal_Loop (Am) 120bpm.wav', 3, 'Am').fileName)
      .toBe('Vocal_Loop (Cm) 120bpm.wav');
    expect(transposeFileName('Synth - A minor - 90bpm.wav', -2, 'Amin').fileName)
      .toBe('Synth - G minor - 90bpm.wav');
    expect(transposeFileName('Deep_House_F#m_124BPM.wav', 1, 'F#m').fileName)
      .toBe('Deep_House_Gm_124BPM.wav');
    expect(transposeFileName('Melody_140bpm_C.wav', 4, 'C').fileName)
      .toBe('Melody_140bpm_E.wav');
  });

  it('does NOT corrupt non-key words that start with A-G (Bass, Beat, Lead, Kick)', () => {
    const r = transposeFileName('Bass_Kick_Lead_Synth.wav', 3, null);
    expect(r.replacedInName).toBe(false);
    expect(r.fileName).toBe('Bass_Kick_Lead_Synth_pitch+3st.wav');
  });

  it('appends transposed source key when filename lacks a key token', () => {
    const r = transposeFileName('WarmPad_100bpm.wav', 3, 'Amin');
    expect(r.replacedInName).toBe(false);
    expect(r.fileName).toBe('WarmPad_100bpm_Cmin.wav');
  });

  it('appends pitch offset marker when no key info exists at all', () => {
    const r = transposeFileName('Kick_Punchy_01.mp3', -2, null);
    expect(r.fileName).toBe('Kick_Punchy_01_pitch-2st.wav');
  });

  it('returns unchanged filename for zero semitones', () => {
    const r = transposeFileName('Vocal_Amin_120bpm.wav', 0, 'Amin');
    expect(r.fileName).toBe('Vocal_Amin_120bpm.wav');
  });
});

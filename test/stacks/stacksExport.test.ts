import { describe, expect, it } from 'vitest';
import { resampleAudioChannels } from '../../src/services/stacks/stacksExport';

describe('resampleAudioChannels', () => {
  it('returns input unchanged when source and target sample rates match', () => {
    const ch = new Float32Array([0.1, 0.5, -0.3, 0.0]);
    const out = resampleAudioChannels([ch], 44100, 44100);
    expect(out).toHaveLength(1);
    expect(out[0]).toBe(ch);
  });

  it('resamples 48kHz to 44.1kHz with expected length and preserves DC/sine signal', () => {
    const srcRate = 48000;
    const dstRate = 44100;
    const srcLen = srcRate; // 1 second
    const dc = new Float32Array(srcLen).fill(0.42);
    const sine = new Float32Array(srcLen);
    for (let i = 0; i < srcLen; i++) {
      sine[i] = Math.sin((2 * Math.PI * 440 * i) / srcRate);
    }

    const [outDc, outSine] = resampleAudioChannels([dc, sine], srcRate, dstRate);
    expect(outDc.length).toBe(dstRate);
    expect(outSine.length).toBe(dstRate);

    // Check DC preservation
    expect(outDc[1000]).toBeCloseTo(0.42, 4);
    expect(outDc[dstRate - 1]).toBeCloseTo(0.42, 4);

    // Check sine preservation at t = 0.25s (index 11025)
    const idx = Math.floor(dstRate * 0.25);
    const expected = Math.sin((2 * Math.PI * 440 * idx) / dstRate);
    expect(outSine[idx]).toBeCloseTo(expected, 2);
  });
});

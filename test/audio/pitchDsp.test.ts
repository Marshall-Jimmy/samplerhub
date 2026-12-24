import { describe, it, expect } from 'vitest';
import { pitchShiftMultiChannel, encodeWavPcm16 } from '../../shared/audio/pitchDsp';

function makeSine(freq: number, durationSec: number, sampleRate: number, amp = 0.5): Float32Array {
  const n = Math.round(durationSec * sampleRate);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = amp * Math.sin((2 * Math.PI * freq * i) / sampleRate);
  return out;
}

/** Estimate dominant frequency via rising zero-crossings in steady region. */
function estimateFreq(sig: Float32Array, sampleRate: number): number {
  const start = Math.floor(sig.length * 0.25);
  const end = Math.min(sig.length - 1, start + Math.floor(sampleRate * 0.5));
  let prev = sig[start];
  const crossings: number[] = [];
  for (let i = start + 1; i < end; i++) {
    const cur = sig[i];
    if (prev <= 0 && cur > 0) {
      // Linear interpolation for fractional crossing position
      crossings.push(i - 1 + (-prev) / (cur - prev));
    }
    prev = cur;
  }
  if (crossings.length < 3) return 0;
  const span = crossings[crossings.length - 1] - crossings[0];
  return ((crossings.length - 1) * sampleRate) / span;
}

describe('pitchShiftMultiChannel (WSOLA tempo-preserving)', () => {
  it('returns identical-length copy when pitch is 0', () => {
    const src = makeSine(440, 1, 44100);
    const out = pitchShiftMultiChannel([src], 0, 44100);
    expect(out[0].length).toBe(src.length);
    expect(Array.from(out[0].slice(100, 110))).toEqual(Array.from(src.slice(100, 110)));
  });

  it('shifts 440Hz up +3 semitones to ~523.25Hz without changing duration', () => {
    const sr = 44100;
    const src = makeSine(440, 2.0, sr);
    const target = 440 * Math.pow(2, 3 / 12); // C5 = 523.251
    const out = pitchShiftMultiChannel([src], 3, sr);
    expect(out[0].length).toBe(src.length);
    const freq = estimateFreq(out[0], sr);
    expect(Math.abs(freq - target) / target).toBeLessThan(0.015);
  });

  it('shifts 220Hz down -5 semitones to ~164.81Hz and -12 semitones to 110Hz', () => {
    const sr = 48000;
    const src = makeSine(220, 1.5, sr);
    const down5 = pitchShiftMultiChannel([src], -5, sr)[0];
    expect(down5.length).toBe(src.length);
    const f5 = estimateFreq(down5, sr);
    expect(Math.abs(f5 - 164.81) / 164.81).toBeLessThan(0.02);

    const down12 = pitchShiftMultiChannel([src], -12, sr)[0];
    const f12 = estimateFreq(down12, sr);
    expect(Math.abs(f12 - 110)).toBeLessThan(2);
  });

  it('keeps stereo channels phase-coherent (same waveform shape on L and R)', () => {
    const sr = 44100;
    const left = makeSine(330, 1.5, sr, 0.6);
    const right = makeSine(330, 1.5, sr, 0.3); // same phase, half amplitude
    const [outL, outR] = pitchShiftMultiChannel([left, right], 7, sr);
    expect(outL.length).toBe(left.length);
    expect(outR.length).toBe(right.length);
    // Inner product correlation between L and R in the steady region should be near +1 (no decorrelation)
    const s = Math.floor(sr * 0.4);
    const e = Math.floor(sr * 0.8);
    let xy = 0, xx = 0, yy = 0;
    for (let i = s; i < e; i++) {
      xy += outL[i] * outR[i];
      xx += outL[i] * outL[i];
      yy += outR[i] * outR[i];
    }
    const corr = xy / (Math.sqrt(xx * yy) + 1e-12);
    expect(corr).toBeGreaterThan(0.98);
  });

  it('handles short buffers without throwing', () => {
    const tiny = new Float32Array(64).fill(0.1);
    const out = pitchShiftMultiChannel([tiny], 5, 44100);
    expect(out[0].length).toBe(64);
  });
});

describe('encodeWavPcm16', () => {
  it('writes a valid 44-byte RIFF/WAVE PCM16 header and interleaved samples', () => {
    const l = new Float32Array([0, 0.5, -0.5, 1]);
    const r = new Float32Array([0, -1, 0.5, -1]);
    const wav = encodeWavPcm16([l, r], 48000);
    expect(wav.length).toBe(44 + 4 * 4);
    const ascii = (start: number, len: number) => String.fromCharCode(...wav.slice(start, start + len));
    expect(ascii(0, 4)).toBe('RIFF');
    expect(ascii(8, 4)).toBe('WAVE');
    expect(ascii(12, 4)).toBe('fmt ');
    expect(ascii(36, 4)).toBe('data');
    const view = new DataView(wav.buffer);
    expect(view.getUint16(22, true)).toBe(2); // stereo
    expect(view.getUint32(24, true)).toBe(48000); // sample rate
    expect(view.getUint16(34, true)).toBe(16); // bits
    expect(view.getUint32(40, true)).toBe(16); // data bytes
    expect(view.getInt16(44, true)).toBe(0);
    expect(view.getInt16(46, true)).toBe(0);
    expect(view.getInt16(48, true)).toBe(Math.round(0.5 * 0x7fff));
    expect(view.getInt16(50, true)).toBe(-0x8000);
  });
});

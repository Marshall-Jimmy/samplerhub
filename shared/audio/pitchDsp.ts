/**
 * Pure DSP helpers for pitch shifting (tempo-preserving) and 16-bit WAV encoding.
 *
 * Signal flow (classic time-stretch + resample):
 *   1. WSOLA time-stretch x by stretch = ratio = 2^(semitones/12):
 *      output length M = round(N * ratio), pitch unchanged (still f0).
 *      Synthesis hop Hs fixed, analysis hop Ha = Hs / ratio, fixed window size winSize,
 *      overlap cross-correlation alignment keeps frames phase-coherent.
 *      Reads use boundary reflection so positions never clamp/hard-stop.
 *   2. Resample stretched signal back to exact length N via y[n] = S[n * ratio]:
 *      pitch becomes ratio * f0, duration in samples returns to exact N (BPM preserved).
 *   3. Frame positions are computed once on a mono mix and shared across all channels,
 *      keeping stereo image and inter-channel phase intact.
 */

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Mirror-reflect index into [0, n-1] so boundary reads never clamp or jump to DC. */
function reflectIndex(idx: number, n: number): number {
  if (n <= 1) return 0;
  let i = idx;
  // Handle arbitrarily large excursions via period 2*(n-1)
  const period = 2 * (n - 1);
  i = ((i % period) + period) % period;
  return i < n ? i : period - i;
}

export function pitchShiftMultiChannel(
  channels: Float32Array[],
  semitones: number,
  sampleRate: number,
): Float32Array[] {
  if (!channels.length || !Number.isFinite(sampleRate) || sampleRate <= 0) {
    return channels.map(c => c.slice());
  }
  if (!Number.isFinite(semitones) || Math.abs(semitones) < 1e-4) {
    return channels.map(c => c.slice());
  }

  const n = channels[0].length;
  if (n < 1024) return channels.map(c => c.slice());

  const ratio = Math.pow(2, clamp(semitones, -36, 36) / 12);

  // ── Step 1: WSOLA time-stretch to length M = round(N * ratio), preserving pitch ──
  const mLen = Math.max(256, Math.round(n * ratio));
  const winSize = Math.max(512, Math.round(sampleRate * 0.045)); // 45 ms window
  const hopOut = Math.max(64, Math.round(winSize / 5)); // ~9 ms synthesis hop
  const hopIn = hopOut / ratio; // analysis hop Ha = Hs / stretch
  const overlap = winSize - hopOut;
  const corrLen = Math.min(overlap - 16, Math.max(128, Math.round(sampleRate * 0.018)));
  const searchRadius = Math.round(sampleRate * 0.01); // +/- 10 ms local alignment

  const numFrames = Math.max(1, Math.ceil(mLen / hopOut));
  const positions = new Int32Array(numFrames);

  const hann = new Float32Array(winSize);
  for (let i = 0; i < winSize; i++) {
    hann[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / Math.max(1, winSize - 1));
  }

  // Mono reference for phase alignment search
  const mono = new Float32Array(n);
  for (const src of channels) {
    for (let i = 0; i < n; i++) mono[i] += src[i];
  }
  const invC = 1 / channels.length;
  for (let i = 0; i < n; i++) mono[i] *= invC;

  const stretchedMono = new Float32Array(mLen);
  const wRef = new Float32Array(mLen);

  // Pre-pad channels with mirrored extension for zero-overhead inner-loop indexing
  const padLeft = winSize + searchRadius + 64;
  const padRight = winSize + searchRadius + Math.ceil(Math.abs(n - mLen)) + 64;
  const totalPad = padLeft + n + padRight;
  const padChannel = (src: Float32Array) => {
    const padded = new Float32Array(totalPad);
    for (let i = 0; i < totalPad; i++) padded[i] = src[reflectIndex(i - padLeft, n)];
    return padded;
  };
  const monoPad = padChannel(mono);
  const readMono = (idx: number) => monoPad[idx + padLeft];

  const scoreCandidate = (cand: number, outStart: number): number => {
    let sumXY = 0, sumXX = 0, sumYY = 0;
    for (let j = 0; j < corrLen; j++) {
      const xv = monoPad[cand + j + padLeft];
      const yv = stretchedMono[outStart + j];
      sumXY += xv * yv;
      sumXX += xv * xv;
      sumYY += yv * yv;
    }
    if (sumYY < 1e-11) return 0;
    return sumXY / (Math.sqrt(sumXX * sumYY) + 1e-12);
  };

  for (let k = 0; k < numFrames; k++) {
    const outStart = k * hopOut;
    const center = Math.round(k * hopIn);

    if (k === 0 || outStart + corrLen > mLen) {
      positions[k] = center;
    } else {
      let bestPos = center;
      let bestScore = -Infinity;
      const lo = center - searchRadius;
      const hi = center + searchRadius;
      for (let c = lo; c <= hi; c += 4) {
        const s = scoreCandidate(c, outStart);
        if (s > bestScore) {
          bestScore = s;
          bestPos = c;
        }
      }
      const fLo = bestPos - 6;
      const fHi = bestPos + 6;
      for (let c = fLo; c <= fHi; c++) {
        const s = scoreCandidate(c, outStart);
        if (s >= bestScore) {
          bestScore = s;
          bestPos = c;
        }
      }
      positions[k] = bestPos;
    }

    // Accumulate mono reference with exact window-weight normalization
    const cand = positions[k];
    for (let j = 0; j < winSize && outStart + j < mLen; j++) {
      const w = hann[j];
      stretchedMono[outStart + j] += monoPad[cand + padLeft + j] * w;
      wRef[outStart + j] += w * w;
    }
    // Normalize written prefix so subsequent correlation compares raw signal amplitudes
    const normEnd = Math.min(mLen, outStart + hopOut);
    for (let i = outStart; i < normEnd; i++) {
      // Divide out the accumulated window weights so far (approximately constant ~2.5)
      if (wRef[i] > 1e-6) stretchedMono[i] /= wRef[i];
    }
  }

  // build padded channels once per channel for clean loops
  const perChPadded = channels.map(padChannel);
  const rawStretched = perChPadded.map((srcPad) => {
    const out = new Float32Array(mLen);
    const wSum = new Float32Array(mLen);
    for (let k = 0; k < numFrames; k++) {
      const outStart = k * hopOut;
      const cand = positions[k] + padLeft;
      for (let j = 0; j < winSize && outStart + j < mLen; j++) {
        const w = hann[j];
        out[outStart + j] += srcPad[cand + j] * w;
        wSum[outStart + j] += w * w;
      }
    }
    for (let i = 0; i < mLen; i++) out[i] = wSum[i] > 1e-6 ? out[i] / wSum[i] : 0;
    return out;
  });

  return rawStretched.map((s) => {
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const pos = i * (mLen / n); // maps [0, N) -> [0, M)
      const idx = Math.floor(pos);
      const frac = pos - idx;
      const a = s[Math.min(mLen - 1, idx)] || 0;
      const b = s[Math.min(mLen - 1, idx + 1)] || 0;
      out[i] = a + (b - a) * frac;
    }
    // Click-free 2ms micro-fades at file boundaries
    const edge = Math.max(1, Math.round(sampleRate * 0.002));
    for (let i = 0; i < edge && i < n; i++) {
      out[i] *= i / edge;
      out[n - 1 - i] *= i / edge;
    }
    return out;
  });
}

/**
 * WSOLA time-stretch to an exact output sample count without changing pitch.
 * Used by Stacks to lock online loops to the project's BPM and bar length.
 *
 * Unlike pitchShiftMultiChannel (which stretches then resamples back to N to change pitch),
 * this function keeps spectral pitch unchanged and only adjusts frame spacing.
 */
export function timeStretchToLengthMultiChannel(
  channels: Float32Array[],
  targetLength: number,
  sampleRate: number,
  options?: { loopCrossfade?: boolean; loopCrossfadeMs?: number },
): Float32Array[] {
  if (!channels.length || !Number.isFinite(sampleRate) || sampleRate <= 0) {
    return channels.map(c => c.slice());
  }
  const n = channels[0].length;
  const mLen = Math.max(16, Math.round(targetLength));
  if (n === 0) return channels.map(() => new Float32Array(mLen));
  if (n === mLen) return channels.map(c => c.slice());
  // Tiny difference (<0.15%) — linear interpolation is cheaper and artifact-free
  if (Math.abs(mLen - n) / n < 0.0015) {
    return channels.map((src) => {
      const out = new Float32Array(mLen);
      const scale = (n - 1) / Math.max(1, mLen - 1);
      for (let i = 0; i < mLen; i++) {
        const p = i * scale;
        const idx = Math.min(n - 1, Math.floor(p));
        const frac = p - idx;
        const a = src[idx] || 0;
        const b = src[Math.min(n - 1, idx + 1)] || 0;
        out[i] = a + (b - a) * frac;
      }
      return out;
    });
  }

  const ratio = mLen / n; // output / input duration ratio
  const winSize = Math.max(512, Math.round(sampleRate * 0.045)); // 45 ms window
  const hopOut = Math.max(64, Math.round(winSize / 5)); // ~9 ms synthesis hop
  const hopIn = hopOut / ratio; // analysis hop Ha = Hs / stretch
  const overlap = winSize - hopOut;
  const corrLen = Math.max(64, Math.min(overlap - 16, Math.round(sampleRate * 0.012)));
  const searchRadius = Math.max(32, Math.round(sampleRate * 0.006));

  const xfMsEarly = options?.loopCrossfadeMs && options.loopCrossfadeMs > 0 ? options.loopCrossfadeMs : 10;
  const xfSamplesEarly = options?.loopCrossfade ? Math.min(Math.floor(mLen / 4), Math.max(32, Math.round((sampleRate * xfMsEarly) / 1000))) : 0;
  const loopRenderLen = mLen + xfSamplesEarly;
  const numFrames = Math.max(1, Math.ceil(loopRenderLen / hopOut));
  const positions = new Int32Array(numFrames);

  const hann = new Float32Array(winSize);
  for (let i = 0; i < winSize; i++) {
    hann[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / Math.max(1, winSize - 1));
  }

  const mono = new Float32Array(n);
  for (const src of channels) {
    for (let i = 0; i < n; i++) mono[i] += src[i];
  }
  const invC = 1 / channels.length;
  for (let i = 0; i < n; i++) mono[i] *= invC;

  const padLeft = winSize + searchRadius + 64;
  const padRight = winSize + searchRadius + Math.ceil(Math.abs(n - mLen)) + 64;
  const totalPad = padLeft + n + padRight;
  const padChannel = (src: Float32Array) => {
    const padded = new Float32Array(totalPad);
    for (let i = 0; i < totalPad; i++) padded[i] = src[reflectIndex(i - padLeft, n)];
    return padded;
  };
  const monoPad = padChannel(mono);
  const readMono = (idx: number) => monoPad[idx + padLeft];

  // Phase-align candidate input frames against the ALREADY SYNTHESIZED output overlap
  // (identical principle to pitchShiftMultiChannel so pitch is preserved exactly).
  const stretchedMono = new Float32Array(loopRenderLen);
  const wRef = new Float32Array(loopRenderLen);
  const scoreCandidate = (cand: number, outStart: number): number => {
    let sumXY = 0, sumXX = 0, sumYY = 0;
    const base = cand + padLeft;
    for (let j = 0; j < corrLen; j++) {
      const xv = monoPad[base + j];
      const yv = stretchedMono[outStart + j];
      sumXY += xv * yv;
      sumXX += xv * xv;
      sumYY += yv * yv;
    }
    if (sumYY < 1e-11) return 0;
    return sumXY / (Math.sqrt(sumXX * sumYY) + 1e-12);
  };

  for (let k = 0; k < numFrames; k++) {
    const outStart = k * hopOut;
    const center = Math.round(k * hopIn);

    if (k === 0 || outStart + corrLen > loopRenderLen) {
      positions[k] = center;
    } else {
      let bestPos = center;
      let bestScore = -Infinity;
      const lo = center - searchRadius;
      const hi = center + searchRadius;
      for (let c = lo; c <= hi; c += 6) {
        const s = scoreCandidate(c, outStart);
        if (s > bestScore) { bestScore = s; bestPos = c; }
      }
      const fLo = bestPos - 6;
      const fHi = bestPos + 6;
      for (let c = fLo; c <= fHi; c++) {
        const s = scoreCandidate(c, outStart);
        if (s > bestScore) { bestScore = s; bestPos = c; }
      }
      positions[k] = bestPos;
    }

    const cand = positions[k];
    for (let j = 0; j < winSize && outStart + j < loopRenderLen; j++) {
      const w = hann[j];
      stretchedMono[outStart + j] += monoPad[cand + padLeft + j] * w;
      wRef[outStart + j] += w * w;
    }
    const normEnd = Math.min(loopRenderLen, outStart + hopOut);
    for (let i = outStart; i < normEnd; i++) {
      if (wRef[i] > 1e-6) stretchedMono[i] /= wRef[i];
    }
  }

  const loopMode = Boolean(options?.loopCrossfade);
  // In loop mode, render C extra tail samples so we can fold them back over the head (overlap-add),
  // keeping the exact target length while making sample N-1 flow seamlessly into sample 0.
  const xfMs = options?.loopCrossfadeMs && options.loopCrossfadeMs > 0 ? options.loopCrossfadeMs : 10;
  const xfSamples = loopMode ? Math.min(Math.floor(mLen / 4), Math.max(32, Math.round((sampleRate * xfMs) / 1000))) : 0;
  const renderLen = mLen + xfSamples;

  const perChPadded = channels.map(padChannel);
  return perChPadded.map((srcPad) => {
    const full = new Float32Array(renderLen);
    const wSum = new Float32Array(renderLen);
    for (let k = 0; k < numFrames; k++) {
      const outStart = k * hopOut;
      if (outStart >= renderLen) break;
      const cand = positions[k] + padLeft;
      for (let j = 0; j < winSize && outStart + j < renderLen; j++) {
        const w = hann[j];
        full[outStart + j] += srcPad[cand + j] * w;
        wSum[outStart + j] += w * w;
      }
    }
    for (let i = 0; i < renderLen; i++) full[i] = wSum[i] > 1e-6 ? full[i] / wSum[i] : 0;

    if (loopMode) {
      const out = new Float32Array(mLen);
      out.set(full.subarray(0, mLen));
      // Fold extra tail [mLen .. mLen+xf) onto head [0 .. xf): out[mLen-1] (= full[mLen-1]) flows into out[0] (≈ full[mLen])
      for (let i = 0; i < xfSamples; i++) {
        const w = (i + 1) / (xfSamples + 1); // 0 -> 1 smoothstep-ish linear ramp
        const ws = w * w * (3 - 2 * w);
        out[i] = full[mLen + i] * (1 - ws) + full[i] * ws;
      }
      return out;
    }

    const edge = Math.max(1, Math.round(sampleRate * 0.002));
    for (let i = 0; i < edge && i < mLen; i++) {
      full[i] *= i / edge;
      full[mLen - 1 - i] *= i / edge;
    }
    return full.slice(0, mLen);
  });
}

/**
 * Encode float32 channels (range -1..1, clipped) into a standard 16-bit PCM WAV file.
 */
export function encodeWavPcm16(channels: Float32Array[], sampleRate: number): Uint8Array {
  const numChannels = Math.max(1, channels.length);
  const numFrames = channels[0]?.length ?? 0;
  const bytesPerSample = 2;
  const blockAlign = numChannels * bytesPerSample;
  const byteRate = sampleRate * blockAlign;
  const dataSize = numFrames * blockAlign;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < numFrames; i++) {
    for (let ch = 0; ch < numChannels; ch++) {
      const src = channels[Math.min(ch, channels.length - 1)];
      const v = clamp(src[i] || 0, -1, 1);
      view.setInt16(offset, v < 0 ? Math.round(v * 0x8000) : Math.round(v * 0x7fff), true);
      offset += 2;
    }
  }

  return new Uint8Array(buffer);
}

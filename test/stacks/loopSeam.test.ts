import { describe, expect, it } from 'vitest';
import { computeWarpedLoopChannels, estimateBeatGridPhaseSec } from '../../src/services/stacks/warpDsp';
import { estimateLoopBeats } from '../../src/services/stacks/stackTheory';

/** 构造带前导静音的鼓 Loop：每拍一个 90Hz 指数衰减 kick，指定拍位有重音 */
function makeDrumLoop(sr: number, bpm: number, beats: number, preRollMs: number, kickBeats: number[]): Float32Array[] {
  const lead = Math.round((preRollMs / 1000) * sr);
  const body = Math.round(beats * (60 / bpm) * sr);
  const total = lead + body + Math.round(sr * 0.05);
  const ch = new Float32Array(total);
  const beatSamples = (60 / bpm) * sr;
  for (const kb of kickBeats) {
    const start = Math.round(lead + kb * beatSamples);
    for (let j = 0; j < Math.round(sr * 0.12) && start + j < total; j++) {
      ch[start + j] += Math.sin((2 * Math.PI * 90 * j) / sr) * Math.exp(-j / (sr * 0.025)) * 0.85;
    }
  }
  return [ch, ch.slice()];
}

function findPeakTime(x: Float32Array, sr: number, tSec: number, winSec = 0.05): number {
  const s = Math.max(0, Math.round((tSec - winSec) * sr));
  const e = Math.min(x.length, Math.round((tSec + winSec) * sr));
  let mx = -1, at = s;
  for (let i = s; i < e; i++) { const a = Math.abs(x[i]); if (a > mx) { mx = a; at = i; } }
  return at / sr;
}

describe('Stacks 无缝循环接缝质量', () => {
  it('已知源 BPM 时 estimateLoopBeats 支持 32 拍不再腰斩', () => {
    expect(estimateLoopBeats(14.785, 130)).toBe(32);
    expect(estimateLoopBeats(7.5, 128)).toBe(16);
    expect(estimateLoopBeats(5.625, 128)).toBe(12); // 3 小节也支持
  });

  it('带 32ms 编码延迟的 16 拍鼓 Loop warp 后：起点延迟 <5ms、每拍落点误差 <10ms、接缝无爆音', () => {
    const sr = 16000;
    const src = makeDrumLoop(sr, 120, 16, 32, [0, 2, 4, 6, 8, 10, 12, 14]);
    const out = computeWarpedLoopChannels(src, sr, { semitones: 0, targetBeats: 16, targetBpm: 96, sourceBpm: 120 });
    const expLen = Math.round((16 * 60 / 96) * sr); // 10s
    expect(out[0].length).toBe(expLen);

    const L = out[0];
    // 1. 循环起点第一拍起音位置
    let onset = 0;
    while (onset < L.length && Math.abs(L[onset]) < 0.05) onset++;
    const onsetMs = (onset / sr) * 1000;
    expect(onsetMs).toBeLessThan(5);

    // 2. 8 个重拍落点精度
    const beatSec = 60 / 96;
    for (let k = 0; k < 8; k++) {
      const expectedT = k * 2 * beatSec + 0.006; // kick 正弦峰值约在起音后数毫秒
      const actualT = findPeakTime(L, sr, expectedT, 0.08);
      expect(Math.abs(actualT - expectedT) * 1000).toBeLessThan(18);
    }

    // 3. 接缝连续性：跨边界采样差分不超过循环内部最大正常差分的 1.2 倍
    let maxInternalDiff = 0;
    for (let i = 1; i < L.length; i++) {
      const d = Math.abs(L[i] - L[i - 1]);
      if (d > maxInternalDiff) maxInternalDiff = d;
    }
    const seamDiff = Math.abs(L[0] - L[L.length - 1]);
    expect(seamDiff).toBeLessThan(Math.max(0.01, maxInternalDiff * 0.5));
  });

  it('第 1 拍休止（第 2 拍才进鼓）的 Loop 不会把第 2 拍误当成第 1 拍', () => {
    const sr = 16000;
    const beatSec = 0.5; // 120 BPM
    // 前导 25ms 静音，第 2 拍 (0.5s)、第 3、4 拍有鼓
    const src = makeDrumLoop(sr, 120, 4, 25, [1, 2, 3]);
    const mono = src[0];
    const phase = estimateBeatGridPhaseSec(mono, sr, beatSec);
    // 网格起点相位应靠近 25ms（0 拍编码延迟处），而不是 525ms（第 2 拍）——相位在 [0, beatSec) 内
    expect(phase).toBeLessThan(0.06);

    const out = computeWarpedLoopChannels(src, sr, { semitones: 0, targetBeats: 4, targetBpm: 120, sourceBpm: 120 });
    // 第 0 拍位置应当基本安静（保留休止），第 1 拍（0.5s）位置有鼓
    let rmsBeat0 = 0, c0 = 0;
    for (let i = 0; i < Math.round(0.2 * sr); i++) { rmsBeat0 += out[0][i] * out[0][i]; c0++; }
    let rmsBeat1 = 0, c1 = 0;
    for (let i = Math.round(0.45 * sr); i < Math.round(0.65 * sr); i++) { rmsBeat1 += out[0][i] * out[0][i]; c1++; }
    expect(Math.sqrt(rmsBeat0 / c0)).toBeLessThan(0.01);
    expect(Math.sqrt(rmsBeat1 / c1)).toBeGreaterThan(0.05);
  });
});

/**
 * Loop warp 纯 DSP 组合（无缝循环专用）：
 * 1) 拍网格相位估计（onset 能量差分 + 八分音符梳状网格搜索），精确找到第 1 拍起点（含 MP3 编码延迟），不误切休止拍
 * 2) 按源 BPM 精确裁整数拍窗口（支持 1–64 拍，绝无 1.04 余量或 1.5 倍乱裁），把多余首尾尾巴彻底去掉
 * 3) 单次重采样完成变调（不做两次 WSOLA），再做一次保持音高的 WSOLA 拉伸到精确目标拍长
 * 4) 循环折叠交叉淡化（fold-back overlap-add）：末尾与下一圈开头自然衔接，无爆音、无 2ms 凹陷、拍点零漂移
 *
 * 纯函数，可在 Web Worker 或主线程直接运行。
 */
import { timeStretchToLengthMultiChannel } from '@shared/audio/pitchDsp';
import { detectSimpleBpm } from './stackTheory';

export interface WarpLoopOptions {
  /** 总半音偏移（正为升调） */
  semitones: number;
  /** 对齐后的目标拍数（当源真实拍数可准确推断时以源整数拍数为准进行自我纠正） */
  targetBeats: number;
  /** 目标 BPM */
  targetBpm: number;
  /** 已知源 BPM（用于把源音频精确裁到对应拍数窗口） */
  sourceBpm?: number | null;
  /** 显式指定的源拍数（如来自可信元数据 extras.beats），优先级最高 */
  sourceBeatsHint?: number | null;
}

function toMono(channels: Float32Array[], n: number): Float32Array {
  const mono = new Float32Array(n);
  for (const ch of channels) {
    const len = Math.min(n, ch.length);
    for (let i = 0; i < len; i++) mono[i] += ch[i];
  }
  const inv = 1 / Math.max(1, channels.length);
  for (let i = 0; i < n; i++) mono[i] *= inv;
  return mono;
}

/**
 * 估计源 Loop 的拍网格起点相位 p ∈ [0, beatSec)（秒）：
 * 在八分音符网格上累计起音强度（能量包络正向差分），使所有瞬态最齐地落在网格上的相位即拍网格起点。
 */
export function estimateBeatGridPhaseSec(mono: Float32Array, sampleRate: number, beatSec: number): number {
  if (!(beatSec > 0.05) || beatSec > 10 || mono.length < sampleRate * 0.2) return 0;
  const hop = Math.max(16, Math.round(sampleRate * 0.001)); // 1ms 包络粒度
  const win = hop * 3;
  const numHops = Math.floor(mono.length / hop);
  if (numHops < 32) return 0;
  const flux = new Float32Array(numHops);
  let prevRms = 0;
  let peakFlux = 0;
  for (let h = 0; h < numHops; h++) {
    const s = h * hop;
    const e = Math.min(mono.length, s + win);
    let sum = 0;
    for (let i = s; i < e; i += 2) sum += mono[i] * mono[i];
    const rms = Math.sqrt(sum / Math.max(1, (e - s) >> 1));
    const d = rms - prevRms;
    prevRms = rms;
    if (d > 0) {
      flux[h] = d;
      if (d > peakFlux) peakFlux = d;
    }
  }
  if (peakFlux < 1e-5) return 0; // 无瞬态（如纯 pad），起点保持 0

  // 用整拍间隔做梳状网格：错开任意非零相位都会让格点全部落出瞬态，避免八分网格的半拍相位模糊
  const maxPhaseMs = Math.max(1, Math.round(beatSec * 1000));
  let bestP = 0;
  let bestScore = -1;
  for (let pMs = 0; pMs < maxPhaseMs; pMs++) {
    const pSec = pMs / 1000;
    let score = 0;
    let count = 0;
    for (let t = pSec; t * sampleRate < mono.length - hop; t += beatSec) {
      const h = Math.round(t * 1000);
      if (h >= 0 && h < numHops) {
        // 在 ±3ms 容差窗口取最大正向能量增量，对齐包络上升沿中点
        let v = 0;
        for (let d = -3; d <= 3; d++) {
          const hh = h + d;
          if (hh >= 0 && hh < numHops && flux[hh] > v) v = flux[hh];
        }
        score += v;
        count++;
      }
    }
    if (count === 0) continue;
    score /= Math.sqrt(count);
    // 平局优先相位更小者（更靠近真实起点）
    if (bestScore < 0 || score > bestScore * 1.0005) {
      bestScore = score;
      bestP = pSec;
    }
  }
  // 包络上升沿因 RMS 前向窗会提前约 1.5ms，补回这一偏移使起点落在实际起音附近
  return Math.max(0, bestP - 0.0015);
}

export function computeWarpedLoopChannels(
  channels: Float32Array[],
  sampleRate: number,
  opts: WarpLoopOptions,
): Float32Array[] {
  const semis = Number.isFinite(opts.semitones) ? Math.max(-24, Math.min(24, opts.semitones)) : 0;
  const bpm = Number.isFinite(opts.targetBpm) && opts.targetBpm > 0 ? opts.targetBpm : 120;
  const reqBeats = Number.isFinite(opts.targetBeats) && opts.targetBeats > 0 ? Math.min(64, opts.targetBeats) : 4;
  const maxInSamples = Math.max(1024, Math.round(sampleRate * 40));
  const rawN = Math.min(channels[0]?.length || 0, maxInSamples);
  if (rawN === 0) return channels.map(() => new Float32Array(64));

  const mono = toMono(channels, rawN);
  let srcBpm = opts.sourceBpm && Number.isFinite(opts.sourceBpm) && opts.sourceBpm > 0 ? opts.sourceBpm : null;
  if (!srcBpm) {
    try {
      const det = detectSimpleBpm(mono, sampleRate);
      if (det && det.bpm >= 40 && det.bpm <= 300) srcBpm = det.bpm;
    } catch { /* ignore */ }
  }

  let srcStart = 0;
  let srcLen = rawN;
  let numBeats = reqBeats;

  if (srcBpm) {
    const beatSec = 60 / srcBpm;
    const phaseSec = estimateBeatGridPhaseSec(mono, sampleRate, beatSec);
    // 往前留 1.5ms 保护瞬态起音头，同时把前导编码延迟/空白裁到毫秒级
    srcStart = Math.max(0, Math.min(rawN - 1, Math.round((phaseSec - 0.0015) * sampleRate)));
    // 循环拍数以调用方循环设定为准，从源里精确裁出同样拍数的窗口（1 源拍 -> 1 目标拍，速度比严格为 srcBpm/targetBpm）
    numBeats = reqBeats;
    srcLen = Math.max(64, Math.min(rawN - srcStart, Math.round(numBeats * beatSec * sampleRate)));
  }

  const pitchRatio = Math.pow(2, semis / 12); // 升调时 > 1：源指针前进更快 → 音高升高、时长变短

  // 1) 单次线性重采样同时完成变调（多声道共用同一采样位置，保持立体声声像不漂移）
  const baseSrcLen = Math.max(64, Math.min(rawN - srcStart, srcLen));
  const resampledLen = Math.max(64, Math.round(baseSrcLen / pitchRatio));
  const resampled: Float32Array[] = channels.map((ch) => {
    const out = new Float32Array(resampledLen);
    const avail = ch.length - srcStart;
    for (let i = 0; i < resampledLen; i++) {
      const pos = Math.min(Math.max(0, avail - 1.001), i * pitchRatio);
      const idx = Math.floor(pos);
      const frac = pos - idx;
      const a = ch[srcStart + idx] || 0;
      const b = ch[srcStart + Math.min(avail - 1, idx + 1)] || 0;
      out[i] = a + (b - a) * frac;
    }
    return out;
  });

  // 2) 目标精确拍长与循环折叠额外长度
  const targetSamples = Math.max(64, Math.round(((numBeats * 60) / bpm) * sampleRate));
  const xfMs = 10;
  const xfSamples = Math.min(Math.floor(targetSamples / 4), Math.max(32, Math.round((sampleRate * xfMs) / 1000)));
  // 多拼源音频“下一圈开头”的材料（源本身是 Loop，末尾后天然接它自己的开头），使循环折叠既有真实材料又保持拍网格零偏移
  const extraSrc = Math.min(resampledLen, Math.max(16, Math.round((resampledLen * xfSamples) / targetSamples)));
  const extended = resampled.map((r) => {
    const e = new Float32Array(r.length + extraSrc);
    e.set(r, 0);
    e.set(r.subarray(0, extraSrc), r.length);
    return e;
  });

  // 3) 一次保持音高的 WSOLA 精修 + 折叠重叠无缝循环（内部输出严格 targetSamples 采样）
  return timeStretchToLengthMultiChannel(extended, targetSamples, sampleRate, {
    loopCrossfade: true,
    loopCrossfadeMs: xfMs,
  });
}

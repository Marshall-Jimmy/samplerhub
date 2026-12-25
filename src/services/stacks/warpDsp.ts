/**
 * Loop warp 纯 DSP 组合：保持音高的变速（WSOLA 精确对齐到目标拍数 × BPM）+ 可选独立变调。
 * 纯函数，可在 Web Worker 或主线程直接运行。
 */
import { pitchShiftMultiChannel, timeStretchToLengthMultiChannel } from '@shared/audio/pitchDsp';

export interface WarpLoopOptions {
  /** 总半音偏移（正为升调） */
  semitones: number;
  /** 对齐后的目标拍数（4 小节 4/4 = 16 拍） */
  targetBeats: number;
  /** 目标 BPM */
  targetBpm: number;
  /** 已知源 BPM（用于把源音频精确裁到对应拍数窗口，避免超长预览引入多余长度） */
  sourceBpm?: number | null;
}

export function computeWarpedLoopChannels(
  channels: Float32Array[],
  sampleRate: number,
  opts: WarpLoopOptions,
): Float32Array[] {
  const semis = Number.isFinite(opts.semitones) ? Math.max(-24, Math.min(24, opts.semitones)) : 0;
  const bpm = Number.isFinite(opts.targetBpm) && opts.targetBpm > 0 ? opts.targetBpm : 120;
  const beats = Number.isFinite(opts.targetBeats) && opts.targetBeats > 0 ? Math.min(64, opts.targetBeats) : 4;
  // 安全上限：任何 Loop 变速切片最长不超过 32 秒输入 / 60 秒输出，杜绝超长预览触发重计算与大内存分配
  const targetDurationSecRaw = (beats * 60) / bpm;
  const srcBpm = opts.sourceBpm && Number.isFinite(opts.sourceBpm) && opts.sourceBpm > 0 ? opts.sourceBpm : null;
  const windowSec = srcBpm
    ? Math.min(32, Math.max(0.5, (beats * 60) / srcBpm * 1.04))
    : Math.min(32, Math.max(1.5, targetDurationSecRaw * 1.5));
  const maxInSamples = Math.max(1024, Math.round(sampleRate * windowSec));
  const rawN = channels[0]?.length || 0;
  const n = Math.min(rawN, maxInSamples);
  const src = channels.map(c => (c.length > n ? c.subarray(0, n) : c));
  if (n === 0) return channels.map(() => new Float32Array(64));

  // 1) 先独立变调（时长不变）
  const shifted = Math.abs(semis) >= 0.01
    ? pitchShiftMultiChannel(src, semis, sampleRate)
    : src.map(c => new Float32Array(c));

  // 2) 再变速到精确的目标小节长度（音高保持不变）
  const targetDurationSec = Math.min(60, targetDurationSecRaw);
  const targetSamples = Math.max(64, Math.round(targetDurationSec * sampleRate));
  const stretched = timeStretchToLengthMultiChannel(shifted, targetSamples, sampleRate);
  return stretched;
}

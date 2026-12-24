/**
 * MIDI 预览与播放控制
 * 基于 webaudio-tinysynth 实现点击即播的 MIDI 预览，提供完整的播放时钟：
 * 播放 / 暂停 / 继续 / 跳转 / 循环 / 音量 / 实时进度查询。
 */
import { useRef, useCallback, useEffect } from 'react';
import WebAudioTinySynth from 'webaudio-tinysynth';

interface MidiPreviewOptions {
  /** 合成质量: 0 = 8-bit chip-tune, 1 = FM (推荐) */
  quality?: number;
  /** 是否启用混响 */
  reverb?: boolean;
  /** 最大复音数 */
  voices?: number;
}

// 模块级单例，所有 MIDI 预览共享同一个 synth 实例
let synthInstance: InstanceType<typeof WebAudioTinySynth> | null = null;
let synthCurrentUrl: string | null = null;
let currentVolume = 0.75;

interface MidiClock {
  filePath: string | null;
  playing: boolean;
  baseSec: number;
  startCtxTime: number;
  duration: number;
  secPerTick: number;
}

const midiClock: MidiClock = {
  filePath: null,
  playing: false,
  baseSec: 0,
  startCtxTime: 0,
  duration: 0,
  secPerTick: 0,
};

function getAudioCtxTime(synth: InstanceType<typeof WebAudioTinySynth>): number {
  const ctx = (synth as any).actx || (synth as any).audioContext || (synth as any).context;
  return ctx && typeof ctx.currentTime === 'number' ? ctx.currentTime : performance.now() / 1000;
}

function computeTiming(synth: any) {
  const song = synth?.song;
  let secPerTick = Number(synth?.tick2Time) || 0;
  if (song?.tempo && song?.timebase) {
    secPerTick = (4 * 60) / song.tempo / song.timebase;
  }
  const maxTick = Number(synth?.maxTick) || 0;
  const duration = secPerTick > 0 && maxTick > 0 ? maxTick * secPerTick : 0;
  return { secPerTick, duration };
}

function syncSynthVolume(synth: any) {
  try {
    if (typeof synth.setMasterVol === 'function') synth.setMasterVol(currentVolume);
  } catch {
    // ignore volume errors on older builds
  }
}

function getSynth(options?: MidiPreviewOptions): InstanceType<typeof WebAudioTinySynth> {
  if (!synthInstance) {
    synthInstance = new WebAudioTinySynth({
      quality: options?.quality ?? 1,
      useReverb: options?.reverb ? 1 : 0,
      voices: options?.voices ?? 24,
    });
  }
  // 解锁 AudioContext（必须在用户手势中调用）
  const ctx = (synthInstance as any).actx || (synthInstance as any).audioContext || (synthInstance as any).context;
  if (ctx && ctx.state === 'suspended') {
    ctx.resume();
  }
  syncSynthVolume(synthInstance);
  return synthInstance;
}

export function useMidiPreview(options?: MidiPreviewOptions) {
  const currentUrlRef = useRef<string | null>(null);

  const play = useCallback(async (filePath: string) => {
    await midiPlay(filePath, options);
  }, [options]);

  const stop = useCallback(() => {
    midiStop();
  }, []);

  const isPlaying = useCallback((filePath: string): boolean => {
    return synthCurrentUrl === filePath && midiClock.playing;
  }, []);

  useEffect(() => {
    return () => {
      currentUrlRef.current = null;
    };
  }, []);

  return { play, stop, isPlaying };
}

/**
 * 播放指定 MIDI 文件（从头或指定秒数开始）。
 * 若同一文件已在播放则切换为暂停（保持原有 toggle 语义）。
 */
export async function midiPlay(filePath: string, options?: MidiPreviewOptions, startSec = 0): Promise<void> {
  if (synthCurrentUrl === filePath && midiClock.playing) {
    midiPause();
    return;
  }

  const synth = getSynth(options) as any;
  synth.stopMIDI();
  synthCurrentUrl = null;
  midiClock.playing = false;
  midiClock.filePath = filePath;
  midiClock.baseSec = 0;
  midiClock.duration = 0;

  try {
    const { ipcClient } = await import('../services/ipcClient');
    const arrayBuffer = await ipcClient.getAudioBuffer(filePath);
    synth.loadMIDI(arrayBuffer);
    synthCurrentUrl = filePath;

    const timing = computeTiming(synth);
    midiClock.secPerTick = timing.secPerTick;
    midiClock.duration = timing.duration;

    if (startSec > 0 && timing.secPerTick > 0) {
      const tick = Math.max(0, startSec / timing.secPerTick);
      synth.locateMIDI(tick);
    }
    syncSynthVolume(synth);
    synth.playMIDI();

    const afterTiming = computeTiming(synth);
    midiClock.secPerTick = afterTiming.secPerTick || timing.secPerTick;
    midiClock.duration = afterTiming.duration || timing.duration;
    midiClock.baseSec = startSec;
    midiClock.startCtxTime = getAudioCtxTime(synth);
    midiClock.playing = true;
  } catch (err) {
    console.error('[MIDI Preview] Failed to load:', err);
    synthCurrentUrl = null;
    midiClock.filePath = null;
    midiClock.playing = false;
  }
}

export function midiStop(): void {
  if (synthInstance) {
    try { (synthInstance as any).stopMIDI(); } catch { /* noop */ }
  }
  synthCurrentUrl = null;
  midiClock.filePath = null;
  midiClock.playing = false;
  midiClock.baseSec = 0;
}

export function midiPause(): void {
  if (!synthInstance || !midiClock.playing) return;
  const nowPos = midiGetClock().position;
  try { (synthInstance as any).stopMIDI(); } catch { /* noop */ }
  midiClock.baseSec = nowPos;
  midiClock.playing = false;
}

export function midiResume(): void {
  if (!synthInstance || !midiClock.filePath || midiClock.playing) return;
  const synth = synthInstance as any;
  if (!synth.song) return;
  const ctx = (synth as any).actx || (synth as any).audioContext || (synth as any).context;
  if (ctx && ctx.state === 'suspended') ctx.resume();
  if (midiClock.duration > 0 && midiClock.baseSec >= midiClock.duration) midiClock.baseSec = 0;
  if (midiClock.secPerTick > 0) {
    try { synth.locateMIDI(midiClock.baseSec / midiClock.secPerTick); } catch { /* noop */ }
  }
  syncSynthVolume(synth);
  synth.playMIDI();
  synthCurrentUrl = midiClock.filePath;
  midiClock.startCtxTime = getAudioCtxTime(synth);
  midiClock.playing = true;
}

export function midiSeek(sec: number): void {
  if (!synthInstance || !midiClock.filePath || !midiClock.secPerTick) return;
  const synth = synthInstance as any;
  if (!synth.song) return;
  const maxSec = midiClock.duration > 0 ? midiClock.duration : Number.MAX_SAFE_INTEGER;
  const clamped = Math.max(0, Math.min(maxSec, sec));
  midiClock.baseSec = clamped;
  try {
    synth.locateMIDI(clamped / midiClock.secPerTick);
    if (midiClock.playing) {
      synth.playMIDI();
    }
  } catch { /* noop */ }
  midiClock.startCtxTime = getAudioCtxTime(synth);
}

export function midiSetVolume(volume: number): void {
  const clamped = Number.isFinite(volume) ? Math.max(0, Math.min(1, volume)) : 0.75;
  currentVolume = clamped;
  if (synthInstance) syncSynthVolume(synthInstance);
}

export function midiGetClock(): { position: number; duration: number; playing: boolean; filePath: string | null } {
  if (!midiClock.filePath || !synthInstance) {
    return { position: 0, duration: 0, playing: false, filePath: null };
  }
  const synth = synthInstance as any;
  const clockPos = midiClock.playing
    ? midiClock.baseSec + (getAudioCtxTime(synth) - midiClock.startCtxTime)
    : midiClock.baseSec;
  // 若 AudioContext 时间漂移（例如系统休眠恢复），以 tinysynth 内部 playTick 为准校正
  const tickSec = Number(synth.playTick) * midiClock.secPerTick;
  let position = Math.max(0, clockPos);
  if (midiClock.playing && midiClock.secPerTick > 0 && Number.isFinite(tickSec) && Math.abs(tickSec - position) > 0.5) {
    position = Math.max(0, tickSec);
    midiClock.baseSec = position;
    midiClock.startCtxTime = getAudioCtxTime(synth);
  }
  return {
    position,
    duration: midiClock.duration,
    playing: midiClock.playing,
    filePath: midiClock.filePath,
  };
}

export function midiIsPlaying(filePath: string): boolean {
  return synthCurrentUrl === filePath && midiClock.playing;
}

export function midiIsLoaded(filePath: string): boolean {
  return midiClock.filePath === filePath && !!synthInstance && !!(synthInstance as any).song;
}

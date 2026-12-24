/**
 * MIDI 预览与播放控制（兼容层）
 *
 * 底层已替换为自研高精度引擎 midiEngine（Web Audio 硬件时钟前瞻调度 + 分类型音色库），
 * 这里保留原有导出函数签名以兼容 playerStore 与 ModAPI，同时导出扩展控制方法。
 */
import { useRef, useCallback, useEffect } from 'react';
import { midiEngine, type MidiLoadOptions } from '../services/midi/midiEngine';
import type { TimbreChoice } from '../services/midi/midiTimbres';
import { useSettingsStore } from '../stores/settingsStore';

export interface MidiPreviewOptions extends MidiLoadOptions {
  quality?: number;
  reverb?: boolean;
  voices?: number;
  instrument?: TimbreChoice;
}

// 同步持久化的音色偏好到引擎（模块加载时同步一次，后续变更通过 setMidiInstrumentOverride 写入）
try {
  const saved = useSettingsStore.getState().midiInstrument;
  if (saved) midiEngine.setInstrumentOverride(saved);
} catch {
  // ignore（测试环境无 persist）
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
    return midiIsPlaying(filePath);
  }, []);

  useEffect(() => {
    return () => { currentUrlRef.current = null; };
  }, []);

  return { play, stop, isPlaying };
}

/**
 * 播放指定 MIDI 文件。
 * 同一文件正在播放时切换为暂停；否则加载并以精确时钟起播（默认从 startSec 开始）。
 */
export async function midiPlay(filePath: string, options?: MidiPreviewOptions, startSec?: number): Promise<void> {
  await midiEngine.play(filePath, {
    categoryName: options?.categoryName,
    sampleId: options?.sampleId,
    startSec: startSec ?? options?.startSec ?? 0,
    autoplay: true,
  });
}

export function midiStop(): void {
  midiEngine.stop();
}

export function midiPause(): void {
  midiEngine.pause();
}

export function midiResume(): void {
  midiEngine.resume();
}

export function midiSeek(sec: number): number {
  return midiEngine.seek(sec);
}

export function midiSetVolume(volume: number): void {
  midiEngine.setVolume(volume);
}

export function midiSetLoop(loop: boolean): void {
  midiEngine.setLoop(loop);
}

export function midiSetABLoop(start: number | null, end: number | null, active: boolean): void {
  midiEngine.setABLoop(start, end, active);
}

export function midiSetPlaybackRate(rate: number): void {
  midiEngine.setPlaybackRate(rate);
}

export function midiSetInstrumentOverride(choice: TimbreChoice): void {
  midiEngine.setInstrumentOverride(choice);
  try {
    if (useSettingsStore.getState().midiInstrument !== choice) {
      useSettingsStore.getState().setMidiInstrument(choice);
    }
  } catch { /* ignore */ }
}

export function getMidiInstrumentOverride(): TimbreChoice {
  return midiEngine.getInstrumentOverride();
}

export function midiGetClock() {
  return midiEngine.getClock();
}

export function midiIsPlaying(filePath?: string): boolean {
  return midiEngine.isPlaying(filePath);
}

export function midiIsLoaded(filePath: string): boolean {
  return midiEngine.isLoaded(filePath);
}

export function onMidiEnded(cb: () => void): () => void {
  return midiEngine.onEnded(cb);
}

export function onMidiStateChange(cb: () => void): () => void {
  return midiEngine.onStateChange(cb);
}

export function getMidiCurrentTimbres() {
  return midiEngine.getCurrentTimbres();
}

export function preloadMidi(filePath: string, options?: MidiPreviewOptions): Promise<void> {
  return midiEngine.preload(filePath, options);
}

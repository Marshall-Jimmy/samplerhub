import { useCallback, useEffect, useRef } from 'react';
import { usePlayerStore, PLAYBACK_RATES } from '../stores/playerStore';
import { useShallow } from 'zustand/react/shallow';
import { formatDuration } from '../utils/format';

export function useAudioPlayer() {
  const {
    currentSampleId,
    currentSampleName,
    currentSamplePath,
    currentOnlineKey,
    currentOnlineSource,
    isPlaying,
    duration,
    currentTime,
    progress,
    volume,
    isLooping,
    playbackRate,
    loopStart,
    loopEnd,
    isABLooping,
    play,
    playExternal,
    pause,
    resume,
    stop,
    seek,
    setVolume,
    toggleLoop,
    setPlaybackRate,
    tick,
    playNext,
    playPrev,
    setLoopA,
    setLoopB,
    clearABLoop,
  } = usePlayerStore(useShallow(s => ({
    currentSampleId: s.currentSampleId,
    currentSampleName: s.currentSampleName,
    currentSamplePath: s.currentSamplePath,
    currentOnlineKey: s.currentOnlineKey,
    currentOnlineSource: s.currentOnlineSource,
    isPlaying: s.isPlaying,
    duration: s.duration,
    currentTime: s.currentTime,
    progress: s.progress,
    volume: s.volume,
    isLooping: s.isLooping,
    playbackRate: s.playbackRate,
    loopStart: s.loopStart,
    loopEnd: s.loopEnd,
    isABLooping: s.isABLooping,
    play: s.play,
    playExternal: s.playExternal,
    pause: s.pause,
    resume: s.resume,
    stop: s.stop,
    seek: s.seek,
    setVolume: s.setVolume,
    toggleLoop: s.toggleLoop,
    setPlaybackRate: s.setPlaybackRate,
    tick: s.tick,
    playNext: s.playNext,
    playPrev: s.playPrev,
    setLoopA: s.setLoopA,
    setLoopB: s.setLoopB,
    clearABLoop: s.clearABLoop,
  })));

  const rafRef = useRef<number | null>(null);
  const isVisibleRef = useRef(typeof document !== 'undefined' ? document.visibilityState === 'visible' : true);

  // 监听页面可见性
  useEffect(() => {
    const handleVisibility = () => {
      isVisibleRef.current = document.visibilityState === 'visible';
    };
    handleVisibility();
    document.addEventListener('visibilitychange', handleVisibility);
    return () => document.removeEventListener('visibilitychange', handleVisibility);
  }, []);

  // 使用 requestAnimationFrame 循环更新进度
  useEffect(() => {
    const updateProgress = () => {
      // 页面不可见时暂停 rAF 循环，可见时恢复
      if (!isVisibleRef.current) {
        rafRef.current = requestAnimationFrame(updateProgress);
        return;
      }
      tick();
      rafRef.current = requestAnimationFrame(updateProgress);
    };

    if (isPlaying) {
      rafRef.current = requestAnimationFrame(updateProgress);
    }

    return () => {
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current);
      }
    };
  }, [isPlaying, tick]);

  const formatTime = useCallback((seconds: number): string => {
    return formatDuration(seconds);
  }, []);

  return {
    currentSampleId,
    currentSampleName,
    currentSamplePath,
    currentOnlineKey,
    currentOnlineSource,
    isPlaying,
    duration,
    currentTime,
    progress,
    volume,
    isLooping,
    playbackRate,
    loopStart,
    loopEnd,
    isABLooping,
    play,
    playExternal,
    pause,
    resume,
    stop,
    seek,
    setVolume,
    toggleLoop,
    setPlaybackRate,
    playNext,
    playPrev,
    setLoopA,
    setLoopB,
    clearABLoop,
    formatTime,
    PLAYBACK_RATES,
  };
}

import { logger } from '../utils/logger';
import { create } from 'zustand';
import Howl from 'howler';
import { ipcClient } from '../services/ipcClient';
import {
  midiPlay,
  midiStop,
  midiPause,
  midiResume,
  midiSeek,
  midiSetVolume,
  midiGetClock,
  midiIsLoaded,
  midiIsPlaying,
  midiSetLoop,
  midiSetABLoop,
  midiSetPlaybackRate,
  onMidiEnded,
} from '../hooks/useMidiPreview';
import { usePitchStore } from './pitchStore';
import { renderPitchedWav } from '../services/pitchService';
import { useSettingsStore } from './settingsStore';

interface PlayableItem {
  id: number;
  filePath: string;
  fileName: string;
}

// 变速播放预设
export const PLAYBACK_RATES = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;
export type PlaybackRate = typeof PLAYBACK_RATES[number];

// Howl 实例存于模块级变量，不进入 Zustand state
let activeEngine: 'howl' | 'midi' | null = null;

// MIDI 专用 50ms 状态同步时钟（独立于 PlayerBar 的 rAF，后台/隐藏播放栏时依然准确）
let midiUiTimer: ReturnType<typeof setInterval> | null = null;
function stopMidiUiClock(): void {
  if (midiUiTimer != null) {
    clearInterval(midiUiTimer);
    midiUiTimer = null;
  }
}
function syncMidiClockToStore(set: (p: any) => void, get: () => any): void {
  const clk = midiGetClock();
  if (clk.filePath !== get().currentSamplePath) return;
  // 职责单一：轮询只在引擎播放中同步进度；加载中或暂停中绝不动 isPlaying。
  // 自然播放结束统一由底部 onMidiEnded 事件回调精确处理（消除加载期误判结束的竞态）。
  if (!clk.playing) return;
  const dur = clk.duration || get().duration;
  set({
    currentTime: clk.position,
    progress: dur > 0 ? clk.position / dur : 0,
    ...(dur !== get().duration && dur > 0 ? { duration: dur } : {}),
  });
}
function startMidiUiClock(set: (p: any) => void, get: () => any): void {
  stopMidiUiClock();
  syncMidiClockToStore(set, get);
  midiUiTimer = setInterval(() => syncMidiClockToStore(set, get), 50);
}
let currentHowl: Howl.Howl | null = null;
let currentBlobUrl: string | null = null;
let preloadedHowl: Howl.Howl | null = null;
let preloadedBlobUrl: string | null = null;
let preloadedId: number | null = null;
let preloadGeneration = 0;
// 播放代数，用于防止旧 Howl 的异步回调覆盖新播放状态
let playGeneration = 0;
// tick 节流：进度 state 最多每 50ms 更新一次
let lastTickStateUpdate = 0;
const nowMs = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/** 清理 Howl 实例和对应的 Blob URL */
function cleanupHowl(howl: Howl.Howl | null, blobUrl: string | null): void {
  if (howl) {
    howl.unload();
  }
  if (blobUrl) {
    URL.revokeObjectURL(blobUrl);
  }
}

function clearPreload(): void {
  preloadGeneration++;
  cleanupHowl(preloadedHowl, preloadedBlobUrl);
  preloadedHowl = null;
  preloadedBlobUrl = null;
  preloadedId = null;
}

function preloadItem(item: PlayableItem, volume: number, playbackRate: number): void {
  clearPreload();
  const generation = preloadGeneration;
  preloadedId = item.id;

  void ipcClient.getAudioBuffer(item.filePath).then((arrayBuffer) => {
    if (generation !== preloadGeneration || preloadedId !== item.id) return;
    const blob = new Blob([arrayBuffer], { type: 'audio/wav' });
    const blobUrl = URL.createObjectURL(blob);
    const howl = new Howl.Howl({
      src: [blobUrl],
      format: ['wav', 'mp3', 'flac'],
      volume,
      rate: playbackRate,
      html5: true,
      preload: true,
    });

    if (generation !== preloadGeneration || preloadedId !== item.id) {
      cleanupHowl(howl, blobUrl);
      return;
    }
    preloadedHowl = howl;
    preloadedBlobUrl = blobUrl;
  }).catch(() => {
    if (generation === preloadGeneration && preloadedId === item.id) {
      preloadedId = null;
    }
  });
}

interface PlayerState {
  currentSampleId: number | null;
  currentSampleName: string;
  currentSamplePath: string;
  currentOnlineKey: string | null;
  currentOnlineSource: string | null;
  isPlaying: boolean;
  duration: number;
  currentTime: number;
  progress: number;
  volume: number;
  isLooping: boolean;
  playbackRate: PlaybackRate;
  playQueue: PlayableItem[];
  queueIndex: number;

  // A-B 循环
  loopStart: number | null;
  loopEnd: number | null;
  isABLooping: boolean;

  // 最近播放（最多 50 条）
  recentSamples: PlayableItem[];
  addToRecent: (item: PlayableItem) => void;
  clearRecent: () => void;

  play: (sampleId: number, filePath: string, fileName: string) => void;
  playExternal: (opts: { key: string; url: string; fileName: string; source: string }) => void;
  pause: () => void;
  resume: () => void;
  stop: () => void;
  seek: (time: number) => void;
  setVolume: (volume: number) => void;
  toggleLoop: () => void;
  setPlaybackRate: (rate: PlaybackRate) => void;
  reapplyPitchForCurrent: () => void;
  tick: () => void;
  setQueue: (items: PlayableItem[], startIndex?: number) => void;
  playNext: () => void;
  playPrev: () => void;

  // A-B 循环控制
  setLoopA: () => void;
  setLoopB: () => void;
  clearABLoop: () => void;
}

export const usePlayerStore = create<PlayerState>((set, get) => ({
  currentSampleId: null,
  currentSampleName: '',
  currentSamplePath: '',
  currentOnlineKey: null,
  currentOnlineSource: null,
  isPlaying: false,
  duration: 0,
  currentTime: 0,
  progress: 0,
  volume: Math.min(1, Math.max(0, useSettingsStore.getState().volume ?? 0.75)),
  isLooping: false,
  playbackRate: 1,
  playQueue: [],
  queueIndex: -1,
  loopStart: null,
  loopEnd: null,
  isABLooping: false,
  recentSamples: [],

  addToRecent: (item) => {
    set(s => {
      const filtered = s.recentSamples.filter(r => r.id !== item.id);
      return { recentSamples: [item, ...filtered].slice(0, 50) };
    });
  },
  clearRecent: () => set({ recentSamples: [] }),

  play: (sampleId, filePath, fileName) => {
    if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('samplerhub:pause-stacks'));
    const { playQueue, playbackRate, isPlaying, currentSampleId } = get();
    stopMidiUiClock();

    // --- MIDI 文件走高精度 Web Audio 合成引擎 ---
    const isMidi = fileName.toLowerCase().endsWith('.mid') || fileName.toLowerCase().endsWith('.midi');
    if (isMidi) {
      // 同一首 MIDI（含加载中）：播放中 -> 暂停；暂停中 -> 继续
      if (currentSampleId === sampleId && activeEngine === 'midi') {
        if (isPlaying) {
          midiPause();
          set({ isPlaying: false });
          if (typeof window !== 'undefined') {
            (window as any).__modEventBus?.emit('player:stop', { sampleId, filePath });
          }
          return;
        }
        midiSetVolume(get().volume);
        if (midiIsLoaded(filePath)) {
          midiResume();
          set({ isPlaying: true });
          startMidiUiClock(set, get);
        } else {
          set({ isPlaying: true, currentTime: 0, progress: 0 });
          startMidiUiClock(set, get);
          const genResume = playGeneration;
          midiPlay(filePath, { sampleId }).then(() => {
            if (playGeneration === genResume && activeEngine === 'midi' && get().isPlaying && midiIsPlaying(filePath)) {
              set({ duration: midiGetClock().duration || get().duration });
            }
          }).catch(() => { if (playGeneration === genResume) set({ isPlaying: false }); });
        }
        if (typeof window !== 'undefined') {
          (window as any).__modEventBus?.emit('player:play', { sampleId, filePath, fileName });
        }
        return;
      }

      // 递增播放代数：使切换前的旧 Howl onstop/onend 异步回调失效（修复 MIDI 被旧回调立刻改成停止的 bug）
      const gen = ++playGeneration;
      lastTickStateUpdate = 0;

      // 停止当前播放（音频或 MIDI）
      cleanupHowl(currentHowl, currentBlobUrl);
      currentHowl = null;
      currentBlobUrl = null;
      clearPreload();
      midiStop();
      activeEngine = 'midi';

      // 清除 A-B 循环
      set({ loopStart: null, loopEnd: null, isABLooping: false });

      // 更新队列索引
      const idx = playQueue.findIndex(item => item.id === sampleId);
      if (idx >= 0) {
        set({ queueIndex: idx });
      }

      // 记录播放统计
      ipcClient.recordPlay(sampleId).catch(() => {});
      get().addToRecent({ id: sampleId, filePath, fileName });

      if (typeof window !== 'undefined') {
        (window as any).__modEventBus?.emit('player:beforePlay', { sampleId, filePath, fileName });
      }

      // 设置播放状态与引擎参数
      set({
        currentSampleId: sampleId,
        currentSampleName: fileName,
        currentSamplePath: filePath,
        currentOnlineKey: null,
        currentOnlineSource: null,
        isPlaying: true,
        currentTime: 0,
        progress: 0,
        duration: 0,
      });
      midiSetVolume(get().volume);
      midiSetPlaybackRate(playbackRate);
      midiSetLoop(get().isLooping);
      startMidiUiClock(set, get);

      if (typeof window !== 'undefined') {
        (window as any).__modEventBus?.emit('player:play', { sampleId, filePath, fileName });
      }

      // 异步加载并播放 MIDI（加载期间被暂停时 token 失效不会自动发声）
      midiPlay(filePath, { sampleId }).then(() => {
        if (playGeneration === gen && activeEngine === 'midi' && get().currentSampleId === sampleId) {
          if (midiIsPlaying(filePath)) {
            set({ duration: midiGetClock().duration || get().duration });
          }
        }
      }).catch((err) => {
        if (playGeneration !== gen) return;
        logger.error('[Player] MIDI play failed:', err);
        stopMidiUiClock();
        set({ isPlaying: false, currentTime: 0, progress: 0 });
      });
      return;
    }
    // --- MIDI 路径结束 ---
    // 从 MIDI 切换到音频时确保合成器停止
    midiStop();
    activeEngine = 'howl';

    // 如果是同一个文件，切换播放/暂停
    if (currentHowl && get().currentSampleId === sampleId) {
      if (get().isPlaying) {
        currentHowl.pause();
        set({ isPlaying: false });
      } else {
        currentHowl.play();
        set({ isPlaying: true });
      }
      return;
    }

    // 递增代数，使旧 Howl 的异步回调失效
    const gen = ++playGeneration;
    lastTickStateUpdate = 0;

    // 停止当前播放：先 stop 再 unload，确保 HTML5 Audio 立即停止
    cleanupHowl(currentHowl, currentBlobUrl);
    currentHowl = null;
    currentBlobUrl = null;

    // 清除 A-B 循环
    set({ loopStart: null, loopEnd: null, isABLooping: false });

    // 更新队列索引
    const idx = playQueue.findIndex(item => item.id === sampleId);
    if (idx >= 0) {
      set({ queueIndex: idx });
    }

    // 记录播放统计
    ipcClient.recordPlay(sampleId).catch(() => {});

    // 添加到最近播放
    get().addToRecent({ id: sampleId, filePath, fileName });

    // 通过 IPC 读取音频文件并创建 Blob URL，绕过 file:// URL 特殊字符问题
    ipcClient.getAudioBuffer(filePath).then(async (arrayBuffer) => {
      if (playGeneration !== gen) return;
      const semis = usePitchStore.getState().pitches["local:" + sampleId] || 0;
      let playBytes: BlobPart = arrayBuffer;
      if (semis !== 0) {
        try {
          const rendered = await renderPitchedWav(filePath, semis, () => Promise.resolve(arrayBuffer));
          if (playGeneration !== gen) return;
          playBytes = rendered.wav;
        } catch (err) {
          logger.warn('[Player] pitch shift failed, playing original:', err);
        }
      }
      const blob = new Blob([playBytes], { type: 'audio/wav' });
      const blobUrl = URL.createObjectURL(blob);

      const newHowl = new Howl.Howl({
        src: [blobUrl],
        format: ['wav', 'mp3', 'flac'],
        volume: get().volume,
        rate: playbackRate,
        loop: get().isLooping,
        html5: true,
        onload: () => {
          if (playGeneration !== gen) return;
          set({ duration: newHowl.duration() });
        },
        onloaderror: (_id, err) => {
          if (playGeneration !== gen) return;
          logger.error('[Player] load error:', err);
          URL.revokeObjectURL(blobUrl);
          set({ isPlaying: false, currentTime: 0, progress: 0 });
        },
        onplay: () => {
          if (playGeneration !== gen) return;
          set({ isPlaying: true });
        },
        onplayerror: (_id, err) => {
          if (playGeneration !== gen) return;
          logger.error('[Player] play error:', err);
          newHowl.once('unlock', () => {
            if (playGeneration === gen) newHowl.play();
          });
        },
        onpause: () => {
          if (playGeneration !== gen) return;
          set({ isPlaying: false });
        },
        onstop: () => {
          if (playGeneration !== gen) return;
          set({ isPlaying: false, currentTime: 0, progress: 0 });
        },
        onend: () => {
          if (playGeneration !== gen) return;
          if (get().isLooping) return;
          // 播放自然结束后释放 Howl/Blob 并清空 currentHowl：
          // 旧实现只 revoke 了 Blob URL，却把 currentHowl 留在“已结束”状态，
          // 再次点击同一采样会走 toggle 分支对已释放的 URL 调 play()，静默无声。
          setTimeout(() => {
            if (currentHowl === newHowl) {
              cleanupHowl(newHowl, blobUrl);
              currentHowl = null;
              currentBlobUrl = null;
              lastTickStateUpdate = 0;
            } else {
              URL.revokeObjectURL(blobUrl);
            }
          }, 0);
          set({ isPlaying: false, currentTime: 0, progress: 0 });
        },
      });

      currentHowl = newHowl;
      currentBlobUrl = blobUrl;
      newHowl.play();
    }).catch((err) => {
      if (playGeneration !== gen) return;
      logger.error('[Player] Failed to load audio buffer:', err);
      set({ isPlaying: false, currentTime: 0, progress: 0 });
    });

    set({
      currentSampleId: sampleId,
      currentSampleName: fileName,
      currentSamplePath: filePath,
      currentOnlineKey: null,
      currentOnlineSource: null,
      isPlaying: true,
      currentTime: 0,
      progress: 0,
    });

    if (typeof window !== 'undefined') {
      (window as any).__modEventBus?.emit('player:play', { sampleId, filePath, fileName });
    }

    // 预加载队列中下一个采样
    const currentIdx = idx >= 0 ? idx : playQueue.findIndex(item => item.id === sampleId);
    if (currentIdx >= 0 && currentIdx + 1 < playQueue.length) {
      const nextItem = playQueue[currentIdx + 1];
      if (preloadedId !== nextItem.id) {
        preloadItem(nextItem, get().volume, playbackRate);
      }
    }
  },

  // 播放在线采样（通过统一 Howl 管线：底部播放栏显示与全部控件直接生效）
  playExternal: ({ key, url, fileName, source }) => {
    const { playbackRate } = get();

    // 同一个在线样本再次点击 -> 切换播放/暂停
    if (get().currentOnlineKey === key && currentHowl) {
      if (get().isPlaying) {
        currentHowl.pause();
        set({ isPlaying: false });
      } else {
        currentHowl.play();
        set({ isPlaying: true });
      }
      return;
    }

    const gen = ++playGeneration;
    lastTickStateUpdate = 0;
    midiStop();
    stopMidiUiClock();
    activeEngine = 'howl';
    cleanupHowl(currentHowl, currentBlobUrl);
    currentHowl = null;
    currentBlobUrl = null;
    clearPreload();

    set({
      currentSampleId: null,
      currentSampleName: fileName,
      currentSamplePath: url,
      currentOnlineKey: key,
      currentOnlineSource: source,
      isPlaying: true,
      currentTime: 0,
      progress: 0,
      duration: 0,
      loopStart: null,
      loopEnd: null,
      isABLooping: false,
    });

    // 从主进程预览缓存取字节生成 Blob URL，交给 Howler HTML5 Audio 播放（复用全部播放器状态机）
    ipcClient.getAudioBuffer(url).then(async (arrayBuffer) => {
      if (playGeneration !== gen) return;
      const semis = usePitchStore.getState().pitches["online:" + key] || 0;
      let playBytes: BlobPart = arrayBuffer;
      if (semis !== 0) {
        try {
          const rendered = await renderPitchedWav(url, semis, () => Promise.resolve(arrayBuffer));
          if (playGeneration !== gen) return;
          playBytes = rendered.wav;
        } catch (err) {
          logger.warn('[Player] online pitch shift failed, playing original:', err);
        }
      }
      const isWav = semis !== 0 || fileName.toLowerCase().endsWith('.wav');
      const blob = new Blob([playBytes], { type: isWav ? 'audio/wav' : 'audio/mpeg' });
      const blobUrl = URL.createObjectURL(blob);

      const newHowl = new Howl.Howl({
        src: [blobUrl],
        format: isWav ? ['wav'] : ['mp3', 'wav'],
        volume: get().volume,
        rate: playbackRate,
        loop: get().isLooping,
        html5: true,
        onload: () => {
          if (playGeneration !== gen) return;
          set({ duration: newHowl.duration() });
        },
        onloaderror: (_id, err) => {
          cleanupHowl(newHowl, blobUrl);
          if (currentHowl === newHowl) { currentHowl = null; currentBlobUrl = null; }
          if (playGeneration !== gen) return;
          logger.error('[Player] online preview load error:', err);
          set({ isPlaying: false, currentTime: 0, progress: 0 });
        },
        onplay: () => {
          if (playGeneration !== gen) return;
          set({ isPlaying: true });
        },
        onplayerror: (_id, err) => {
          if (playGeneration !== gen) return;
          logger.error('[Player] online preview play error:', err);
          set({ isPlaying: false });
        },
        onpause: () => {
          if (playGeneration !== gen) return;
          set({ isPlaying: false });
        },
        onstop: () => {
          if (playGeneration !== gen) return;
          set({ isPlaying: false, currentTime: 0, progress: 0 });
        },
        onend: () => {
          if (playGeneration !== gen) return;
          if (get().isLooping) return;
          setTimeout(() => {
            if (currentHowl === newHowl) {
              cleanupHowl(newHowl, blobUrl);
              currentHowl = null;
              currentBlobUrl = null;
              lastTickStateUpdate = 0;
            } else {
              URL.revokeObjectURL(blobUrl);
            }
          }, 0);
          set({ isPlaying: false, currentTime: 0, progress: 0 });
        },
      });

      currentHowl = newHowl;
      currentBlobUrl = blobUrl;
      newHowl.play();
    }).catch((err) => {
      if (playGeneration !== gen) return;
      logger.error('[Player] failed to load online preview buffer:', err);
      set({ isPlaying: false, currentTime: 0, progress: 0 });
    });

    if (typeof window !== 'undefined') {
      (window as any).__modEventBus?.emit('player:play', { sampleId: null, filePath: url, fileName });
    }
  },

  reapplyPitchForCurrent: () => {
    const st = get();
    const isOnline = st.currentOnlineKey != null && st.currentOnlineSource != null;
    const srcKey = isOnline ? st.currentOnlineKey! : (st.currentSampleId != null ? st.currentSamplePath : '');
    const cacheKey = isOnline ? st.currentOnlineKey! : (st.currentSampleId != null ? 'local:' + st.currentSampleId : '');
    if (!srcKey) return;
    const semis = usePitchStore.getState().pitches[cacheKey] || 0;
    const wasPlaying = st.isPlaying;
    const prevPos = currentHowl && wasPlaying ? Number(currentHowl.seek() || st.currentTime) : st.currentTime;
    const gen = ++playGeneration;
    lastTickStateUpdate = 0;
    cleanupHowl(currentHowl, currentBlobUrl);
    currentHowl = null;
    currentBlobUrl = null;
    ipcClient.getAudioBuffer(srcKey).then(async (arrayBuffer) => {
      if (playGeneration !== gen) return;
      let playBytes: BlobPart = arrayBuffer;
      if (semis !== 0) {
        try {
          const rendered = await renderPitchedWav(srcKey, semis, () => Promise.resolve(arrayBuffer));
          if (playGeneration !== gen) return;
          playBytes = rendered.wav;
        } catch (err) {
          logger.warn('[Player] reapply pitch failed:', err);
        }
      }
      const blob = new Blob([playBytes], { type: 'audio/wav' });
      const blobUrl = URL.createObjectURL(blob);
      const newHowl = new Howl.Howl({
        src: [blobUrl],
        format: ['wav'],
        volume: get().volume,
        rate: get().playbackRate,
        loop: get().isLooping,
        html5: true,
        onload: () => {
          if (playGeneration !== gen) return;
          const dur = newHowl.duration() || st.duration;
          set({ duration: dur });
          const target = Number.isFinite(prevPos) ? Math.max(0, Math.min(prevPos, Math.max(0, dur - 0.08))) : 0;
          try { newHowl.seek(target); } catch { /* ignore */ }
          if (wasPlaying) {
            newHowl.play();
          } else {
            set({ isPlaying: false, currentTime: target, progress: dur > 0 ? (target / dur) * 100 : 0 });
          }
        },
        onloaderror: (_id, err) => {
          cleanupHowl(newHowl, blobUrl);
          if (currentHowl === newHowl) { currentHowl = null; currentBlobUrl = null; }
          if (playGeneration !== gen) return;
          logger.error('[Player] pitch reload audio error:', err);
          set({ isPlaying: false });
        },
        onplay: () => { if (playGeneration === gen) set({ isPlaying: true }); },
        onpause: () => { if (playGeneration === gen) set({ isPlaying: false }); },
        onstop: () => { if (playGeneration === gen) set({ isPlaying: false, currentTime: 0, progress: 0 }); },
        onend: () => {
          if (playGeneration !== gen || get().isLooping) return;
          setTimeout(() => {
            if (currentHowl === newHowl) {
              cleanupHowl(newHowl, blobUrl);
              currentHowl = null;
              currentBlobUrl = null;
            } else {
              URL.revokeObjectURL(blobUrl);
            }
          }, 0);
          set({ isPlaying: false, currentTime: 0, progress: 0 });
        },
      });
      currentHowl = newHowl;
      currentBlobUrl = blobUrl;
      if (!wasPlaying) newHowl.load();
    }).catch((err) => {
      if (playGeneration !== gen) return;
      logger.error('[Player] pitch reload failed:', err);
      set({ isPlaying: false });
    });
  },

  pause: () => {
    if (activeEngine === 'midi') {
      midiPause();
      stopMidiUiClock();
      set({ isPlaying: false });
      return;
    }
    if (currentHowl) {
      currentHowl.pause();
      set({ isPlaying: false });
    }
  },

  resume: () => {
    if (activeEngine === 'midi' || (!currentHowl && midiIsLoaded(get().currentSamplePath))) {
      activeEngine = 'midi';
      midiSetVolume(get().volume);
      midiResume();
      const clk = midiGetClock();
      set({ isPlaying: true, duration: clk.duration || get().duration });
      startMidiUiClock(set, get);
      return;
    }
    if (currentHowl) {
      currentHowl.play();
      set({ isPlaying: true });
    }
  },

  stop: () => {
    stopMidiUiClock();
    // 停止 MIDI
    midiStop();
    activeEngine = null;
    // 停止普通音频
    cleanupHowl(currentHowl, currentBlobUrl);
    currentHowl = null;
    currentBlobUrl = null;
    clearPreload();
    set({ isPlaying: false, currentTime: 0, progress: 0, loopStart: null, loopEnd: null, isABLooping: false, currentOnlineKey: null, currentOnlineSource: null });
    if (typeof window !== 'undefined') {
      (window as any).__modEventBus?.emit('player:stop', {});
    }
  },

  seek: (time: number) => {
    const { duration } = get();
    if (activeEngine === 'midi') {
      const pos = midiSeek(time);
      const eff = Number.isFinite(pos) ? pos : time;
      set({
        currentTime: eff,
        progress: duration > 0 ? eff / duration : 0,
      });
      return;
    }
    if (currentHowl) {
      currentHowl.seek(time);
      set({
        currentTime: time,
        progress: duration > 0 ? time / duration : 0,
      });
    }
  },

  setVolume: (volume: number) => {
    const clamped = Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : 0;
    if (currentHowl) {
      currentHowl.volume(clamped);
    }
    midiSetVolume(clamped);
    set({ volume: clamped });
    // 同步并持久化到 settingsStore，保证底部音量条、设置页与重启后音量一致
    if (useSettingsStore.getState().volume !== clamped) {
      useSettingsStore.getState().setVolume(clamped);
    }
  },

  toggleLoop: () => {
    const { isLooping } = get();
    const newLooping = !isLooping;
    if (currentHowl) {
      currentHowl.loop(newLooping);
    }
    midiSetLoop(newLooping);
    set({ isLooping: newLooping });
  },

  setPlaybackRate: (rate: PlaybackRate) => {
    if (currentHowl) {
      currentHowl.rate(rate);
    }
    midiSetPlaybackRate(rate);
    set({ playbackRate: rate });
  },

  tick: () => {
    const { duration, isABLooping, loopStart, loopEnd } = get();
    if (activeEngine === 'midi') {
      if (!get().isPlaying) return;
      const now = nowMs();
      if (now - lastTickStateUpdate < 50) return;
      lastTickStateUpdate = now;
      syncMidiClockToStore(set, get);
      return;
    }
    if (currentHowl && get().isPlaying) {
      const currentTime = currentHowl.seek() as number;

      // A-B 循环检测：每一帧都检查，保证回跳及时
      if (isABLooping && loopStart !== null && loopEnd !== null && currentTime >= loopEnd) {
        currentHowl.seek(loopStart);
        lastTickStateUpdate = nowMs();
        set({
          currentTime: loopStart,
          progress: duration > 0 ? loopStart / duration : 0,
        });
        return;
      }

      // 进度 state 最多 20fps 更新：useAudioPlayer 每帧调用 tick，
      // 旧实现每帧 set() 会让所有订阅播放进度的组件 60fps 重渲染。
      const now = nowMs();
      if (now - lastTickStateUpdate < 50) return;
      lastTickStateUpdate = now;

      set({
        currentTime,
        progress: duration > 0 ? currentTime / duration : 0,
      });
    }
  },

  setQueue: (items: PlayableItem[], startIndex: number = 0) => {
    set({ playQueue: items, queueIndex: startIndex });
  },

  playNext: () => {
    const { playQueue, queueIndex } = get();
    const nextIndex = queueIndex + 1;
    if (nextIndex < playQueue.length) {
      const next = playQueue[nextIndex];
      // 如果已预加载，直接使用预加载实例实现无缝切换
      const cached = preloadedHowl;
      const cachedBlobUrl = preloadedBlobUrl;
      if (cached && preloadedId === next.id) {
        cleanupHowl(currentHowl, currentBlobUrl);
        currentHowl = cached;
        currentBlobUrl = cachedBlobUrl;
        preloadGeneration++;
        preloadedHowl = null;
        preloadedBlobUrl = null;
        preloadedId = null;

        const promoted = currentHowl;
        const promotedBlobUrl = cachedBlobUrl;
        const promotedGen = playGeneration;
        currentHowl.volume(get().volume);
        currentHowl.rate(get().playbackRate);
        currentHowl.loop(get().isLooping);

        // 预加载 Howl 创建时没有绑定任何回调（play() 里创建的才有）。
        // 旧实现直接提升后，播放到尾不会重置 isPlaying/进度，也不会释放 Blob URL。
        promoted.once('load', () => {
          if (currentHowl === promoted && playGeneration === promotedGen) {
            set({ duration: promoted.duration() || 0 });
          }
        });
        promoted.on('end', () => {
          if (currentHowl !== promoted || playGeneration !== promotedGen) return;
          if (get().isLooping) return;
          setTimeout(() => {
            if (currentHowl === promoted) {
              cleanupHowl(promoted, promotedBlobUrl);
              currentHowl = null;
              currentBlobUrl = null;
              lastTickStateUpdate = 0;
            } else if (promotedBlobUrl) {
              URL.revokeObjectURL(promotedBlobUrl);
            }
          }, 0);
          if (playGeneration === promotedGen) {
            set({ isPlaying: false, currentTime: 0, progress: 0 });
          }
        });
        promoted.play();

        set({
          currentSampleId: next.id,
          currentSampleName: next.fileName,
          currentSamplePath: next.filePath,
          currentOnlineKey: null,
          currentOnlineSource: null,
          isPlaying: true,
          currentTime: 0,
          progress: 0,
          queueIndex: nextIndex,
          loopStart: null,
          loopEnd: null,
          isABLooping: false,
          duration: currentHowl.duration() || 0,
        });

        // 预加载下下个
        if (nextIndex + 1 < playQueue.length) {
          const nextNextItem = playQueue[nextIndex + 1];
          preloadItem(nextNextItem, get().volume, get().playbackRate);
        }
      } else {
        get().play(next.id, next.filePath, next.fileName);
      }
    }
  },

  playPrev: () => {
    const { playQueue, queueIndex, currentTime } = get();
    if (currentTime > 3) {
      get().seek(0);
      return;
    }
    const prevIndex = queueIndex - 1;
    if (prevIndex >= 0) {
      const prev = playQueue[prevIndex];
      get().play(prev.id, prev.filePath, prev.fileName);
    }
  },

  setLoopA: () => {
    const { currentTime } = get();
    set({ loopStart: currentTime, isABLooping: false });
    const { loopEnd } = get();
    if (loopEnd !== null && loopEnd > currentTime) {
      set({ isABLooping: true });
    }
    const st = get();
    midiSetABLoop(st.loopStart, st.loopEnd, st.isABLooping);
  },

  setLoopB: () => {
    const { currentTime, loopStart } = get();
    set({ loopEnd: currentTime });
    if (loopStart !== null && currentTime > loopStart) {
      set({ isABLooping: true });
    }
    const st = get();
    midiSetABLoop(st.loopStart, st.loopEnd, st.isABLooping);
  },

  clearABLoop: () => {
    set({ loopStart: null, loopEnd: null, isABLooping: false });
    midiSetABLoop(null, null, false);
  },
}));

// MIDI 自然播放结束：仅在当前仍是 MIDI 播放会话时复位播放状态（代际安全）
onMidiEnded(() => {
  if (activeEngine !== 'midi') return;
  const st = usePlayerStore.getState();
  stopMidiUiClock();
  const clk = midiGetClock();
  usePlayerStore.setState({
    isPlaying: false,
    currentTime: 0,
    progress: 0,
    ...(clk.duration > 0 ? { duration: clk.duration } : { duration: st.duration }),
  });
});


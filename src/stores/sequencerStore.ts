/**
 * SequencerStore - 步进音序器状态管理 (Zustand)
 */
import { logger } from '../utils/logger';
import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { randomizePattern as generateRandomPattern } from '../utils/drumRandomizer';

export type TrackType = 'drum' | 'loop';
export type TimeSignature = '3/4' | '4/4' | '6/8';
export type StepCount = 8 | 16 | 32;

export interface Track {
  id: string;
  /** 轨道名称（Kick / Snare / 自定义轨道名），不随所选音色文件名被覆盖 */
  name: string;
  /** 已绑定音色的显示名（不含扩展名） */
  sampleName?: string;
  type: TrackType;
  stepCount: StepCount;
  steps: boolean[];
  velocity: number;
  sampleId?: number;
  filePath?: string;
  pan: number;
  pitch: number;
  delaySend: number;
  reverbSend: number;
  muted?: boolean;
  solo?: boolean;
}

interface SequencerState {
  tracks: Track[];
  bpm: number;
  /** Swing 百分比 0~100（0 为直拍，100 为经典三连音摆幅） */
  swing: number;
  masterVolume: number;
  isPlaying: boolean;
  currentStep: number;
  timeSignature: TimeSignature;
  // Mixer
  mixerVisible: boolean;
  delayTime: number;
  delayFeedback: number;
  delayMix: number;
  reverbMix: number;

  // Actions
  setTracks: (tracks: Track[]) => void;
  toggleStep: (trackId: string, stepIndex: number) => void;
  /** Idempotent step setter for drag-painting (unlike toggleStep). */
  setStep: (trackId: string, stepIndex: number, active: boolean) => void;
  setTrackVelocity: (trackId: string, velocity: number) => void;
  setTrackSample: (trackId: string, sampleId: number, filePath: string, sampleName: string) => void;
  setTrackPan: (trackId: string, pan: number) => void;
  setTrackPitch: (trackId: string, pitch: number) => void;
  setTrackDelaySend: (trackId: string, send: number) => void;
  setTrackReverbSend: (trackId: string, send: number) => void;
  setTrackMuted: (trackId: string, muted: boolean) => void;
  setTrackSolo: (trackId: string, solo: boolean) => void;
  setTrackType: (trackId: string, type: TrackType) => void;
  setTrackStepCount: (trackId: string, stepCount: StepCount) => void;
  setTimeSignature: (timeSignature: TimeSignature) => void;
  addTrack: (name: string, type: TrackType) => void;
  removeTrack: (trackId: string) => void;
  setBpm: (bpm: number) => void;
  setSwing: (swing: number) => void;
  setMasterVolume: (volume: number) => void;
  setIsPlaying: (playing: boolean) => void;
  setCurrentStep: (step: number) => void;
  resetPattern: () => void;
  randomizePattern: () => void;
  exportPattern: () => string;
  importPattern: (json: string) => boolean;
  // Mixer actions
  setMixerVisible: (visible: boolean) => void;
  setDelayTime: (time: number) => void;
  setDelayFeedback: (feedback: number) => void;
  setDelayMix: (mix: number) => void;
  setReverbMix: (mix: number) => void;
}

const DEFAULT_TRACKS: Track[] = [
  { id: 'kick', name: 'Kick', type: 'drum', stepCount: 16, steps: Array(16).fill(false), velocity: 0.9, pan: 0, pitch: 0, delaySend: 0, reverbSend: 0 },
  { id: 'snare', name: 'Snare', type: 'drum', stepCount: 16, steps: Array(16).fill(false), velocity: 0.8, pan: 0, pitch: 0, delaySend: 0, reverbSend: 0 },
  { id: 'hihat', name: 'Hi-Hat', type: 'drum', stepCount: 16, steps: Array(16).fill(false), velocity: 0.7, pan: 0, pitch: 0, delaySend: 0, reverbSend: 0 },
  { id: 'clap', name: 'Clap', type: 'drum', stepCount: 16, steps: Array(16).fill(false), velocity: 0.8, pan: 0, pitch: 0, delaySend: 0, reverbSend: 0 },
  { id: 'tom', name: 'Tom', type: 'drum', stepCount: 16, steps: Array(16).fill(false), velocity: 0.7, pan: 0, pitch: 0, delaySend: 0, reverbSend: 0 },
  { id: 'crash', name: 'Crash', type: 'drum', stepCount: 16, steps: Array(16).fill(false), velocity: 0.8, pan: 0, pitch: 0, delaySend: 0, reverbSend: 0.3 },
];

let nextTrackIndex = 1;

function resizeSteps(steps: boolean[], length: number): boolean[] {
  const out = Array(length).fill(false) as boolean[];
  const minLen = Math.min(steps.length, length);
  // 严格判定亮格：兼容旧版 0/1 数字 pattern，但避免字符串 "false" 被 Boolean() 误判为 true
  for (let i = 0; i < minLen; i++) out[i] = (steps[i] as unknown) === true || (steps[i] as unknown) === 1;
  return out;
}

function mergePersistedSequencer(persisted: unknown, current: SequencerState): SequencerState {
  const p = (persisted && typeof persisted === 'object' ? persisted : {}) as Partial<SequencerState>;
  const num = (v: unknown, fallback: number, min: number, max: number) =>
    typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;

  const rawTracks = Array.isArray(p.tracks) && p.tracks.length > 0 ? p.tracks : DEFAULT_TRACKS;
  const tracks: Track[] = rawTracks.slice(0, 10).map((rt, idx) => {
    const stepCount: StepCount = rt && (rt.stepCount === 8 || rt.stepCount === 32) ? rt.stepCount : 16;
    const fallback = DEFAULT_TRACKS[idx] || DEFAULT_TRACKS[0];
    if (!rt || typeof rt !== 'object') return { ...fallback, steps: Array(stepCount).fill(false), stepCount };
    return {
      id: typeof rt.id === 'string' && rt.id ? rt.id : `track-restored-${idx}`,
      name: typeof rt.name === 'string' && rt.name ? rt.name : `Track ${idx + 1}`,
      sampleName: typeof rt.sampleName === 'string' && rt.sampleName ? rt.sampleName : undefined,
      type: rt.type === 'loop' ? 'loop' : 'drum',
      stepCount,
      steps: resizeSteps(Array.isArray(rt.steps) ? rt.steps : [], stepCount),
      velocity: num(rt.velocity, 0.8, 0, 1),
      pan: num(rt.pan, 0, -1, 1),
      pitch: num(rt.pitch, 0, -12, 12),
      delaySend: num(rt.delaySend, 0, 0, 1),
      reverbSend: num(rt.reverbSend, 0, 0, 1),
      muted: Boolean(rt.muted),
      solo: Boolean(rt.solo),
      sampleId: typeof rt.sampleId === 'number' ? rt.sampleId : undefined,
      filePath: typeof rt.filePath === 'string' && rt.filePath ? rt.filePath : undefined,
    };
  });

  return {
    ...current,
    tracks,
    bpm: num(p.bpm, current.bpm, 20, 300),
    swing: num(p.swing, current.swing, 0, 100),
    masterVolume: num(p.masterVolume, current.masterVolume, 0, 1),
    timeSignature: p.timeSignature === '3/4' || p.timeSignature === '6/8' ? p.timeSignature : '4/4',
    delayTime: num(p.delayTime, current.delayTime, 0, 1),
    delayFeedback: num(p.delayFeedback, current.delayFeedback, 0, 0.95),
    delayMix: num(p.delayMix, current.delayMix, 0, 1),
    reverbMix: num(p.reverbMix, current.reverbMix, 0, 1),
  };
}

export const useSequencerStore = create<SequencerState>()(persist((set, get) => ({
  tracks: DEFAULT_TRACKS.map((t) => ({ ...t, steps: [...t.steps] })),
  bpm: 120,
  swing: 0,
  masterVolume: 1,
  isPlaying: false,
  currentStep: -1,
  timeSignature: '4/4',
  // Mixer
  mixerVisible: false,
  delayTime: 0.3,
  delayFeedback: 0.3,
  delayMix: 0.2,
  reverbMix: 0.2,

  setTracks: (tracks) => set({ tracks }),
  setTrackMuted: (trackId, muted) =>
    set((state) => ({ tracks: state.tracks.map((t) => (t.id === trackId ? { ...t, muted } : t)) })),
  setTrackSolo: (trackId, solo) =>
    set((state) => ({ tracks: state.tracks.map((t) => (t.id === trackId ? { ...t, solo } : t)) })),

  toggleStep: (trackId, stepIndex) =>
    set((state) => ({
      tracks: state.tracks.map((t) =>
        t.id === trackId && stepIndex >= 0 && stepIndex < t.steps.length
          ? { ...t, steps: t.steps.map((s, i) => (i === stepIndex ? !s : s)) }
          : t
      ),
    })),

  setStep: (trackId, stepIndex, active) =>
    set((state) => ({
      tracks: state.tracks.map((t) =>
        t.id === trackId && stepIndex >= 0 && stepIndex < t.steps.length && t.steps[stepIndex] !== active
          ? { ...t, steps: t.steps.map((s, i) => (i === stepIndex ? active : s)) }
          : t
      ),
    })),

  setTrackVelocity: (trackId, velocity) =>
    set((state) => ({
      tracks: state.tracks.map((t) =>
        t.id === trackId ? { ...t, velocity } : t
      ),
    })),

  setTrackSample: (trackId, sampleId, filePath, sampleName) =>
    set((state) => ({
      tracks: state.tracks.map((t) =>
        // 保留轨道名 t.name（Kick/Snare...），这样下次打开选音色仍按乐器类型筛选；
        // 音色文件名单独放在 sampleName 展示。
        t.id === trackId ? { ...t, sampleId, filePath, sampleName: sampleName || t.sampleName } : t
      ),
    })),

  setTrackPan: (trackId, pan) =>
    set((state) => ({
      tracks: state.tracks.map((t) =>
        t.id === trackId ? { ...t, pan } : t
      ),
    })),

  setTrackPitch: (trackId, pitch) =>
    set((state) => ({
      tracks: state.tracks.map((t) =>
        t.id === trackId ? { ...t, pitch } : t
      ),
    })),

  setTrackDelaySend: (trackId, delaySend) =>
    set((state) => ({
      tracks: state.tracks.map((t) =>
        t.id === trackId ? { ...t, delaySend } : t
      ),
    })),

  setTrackReverbSend: (trackId, reverbSend) =>
    set((state) => ({
      tracks: state.tracks.map((t) =>
        t.id === trackId ? { ...t, reverbSend } : t
      ),
    })),

  setTrackType: (trackId, type) =>
    set((state) => ({
      tracks: state.tracks.map((t) =>
        t.id === trackId ? { ...t, type } : t
      ),
    })),

  setTrackStepCount: (trackId, stepCount) =>
    set((state) => ({
      tracks: state.tracks.map((t) => {
        if (t.id !== trackId || t.stepCount === stepCount) return t;
        return { ...t, stepCount, steps: resizeSteps(t.steps, stepCount) };
      }),
    })),

  setTimeSignature: (timeSignature) => set({ timeSignature }),

  addTrack: (name, type) =>
    set((state) => {
      if (state.tracks.length >= 10) return state; // 最多10个轨道
      const id = `track-${Date.now()}-${nextTrackIndex++}`;
      const newTrack: Track = {
        id,
        name,
        type,
        stepCount: 16,
        steps: Array(16).fill(false),
        velocity: 0.8,
        pan: 0,
        pitch: 0,
        delaySend: 0,
        reverbSend: 0,
      };
      return { tracks: [...state.tracks, newTrack] };
    }),

  removeTrack: (trackId) =>
    set((state) => ({
      tracks: state.tracks.filter((t) => t.id !== trackId),
    })),

  setBpm: (bpm) => set({ bpm: Number.isFinite(bpm) && bpm >= 20 ? Math.min(300, bpm) : 120 }),
  setSwing: (swing) => set({ swing: Number.isFinite(swing) ? Math.min(100, Math.max(0, swing)) : 0 }),
  setMasterVolume: (masterVolume) => set({ masterVolume }),
  setIsPlaying: (isPlaying) => set({ isPlaying }),
  setCurrentStep: (currentStep) => set({ currentStep }),

  resetPattern: () =>
    set((state) => ({
      tracks: state.tracks.map((t) => ({
        ...t,
        steps: Array(t.stepCount).fill(false),
      })),
      currentStep: -1,
    })),

  randomizePattern: () =>
    set((state) => {
      const randomSteps = generateRandomPattern(
        state.tracks.map((t) => ({ id: t.id, type: t.type, stepCount: t.stepCount }))
      );
      return {
        tracks: state.tracks.map((t) => ({
          ...t,
          steps: randomSteps[t.id] || t.steps,
        })),
        currentStep: -1,
      };
    }),

  // Pattern save/load — includes sample bindings so loading a pattern restores audio.
  exportPattern: () => {
    const state = get();
    return JSON.stringify({
      version: 2,
      bpm: state.bpm,
      swing: state.swing,
      timeSignature: state.timeSignature,
      tracks: state.tracks.map((t) => ({
        id: t.id,
        name: t.name,
        sampleName: t.sampleName,
        type: t.type,
        stepCount: t.stepCount,
        steps: t.steps,
        velocity: t.velocity,
        pan: t.pan,
        pitch: t.pitch,
        delaySend: t.delaySend,
        reverbSend: t.reverbSend,
        muted: Boolean(t.muted),
        solo: Boolean(t.solo),
        sampleId: t.sampleId ?? null,
        filePath: t.filePath ?? null,
      })),
    });
  },

  importPattern: (json: string) => {
    try {
      const data = JSON.parse(json);
      if (!data || !Array.isArray(data.tracks) || data.tracks.length === 0) {
        throw new Error('Invalid pattern data');
      }
      const validTs = (ts: string): TimeSignature => (ts === '3/4' || ts === '4/4' || ts === '6/8' ? ts : '4/4');
      const validStepCount = (n: unknown): StepCount => (n === 8 || n === 32 ? n : 16);
      const rawSwing = Number(data.swing) || 0;
      const importedTracks: Track[] = data.tracks.slice(0, 10).map((t: any, idx: number) => {
        const stepCount = validStepCount(t.stepCount);
        return {
          id: String(t.id || `track-${Date.now()}-${idx}`),
          name: String(t.name || `Track ${idx + 1}`),
          sampleName: t.sampleName ? String(t.sampleName) : undefined,
          type: (t.type === 'loop' ? 'loop' : 'drum') as TrackType,
          stepCount,
          steps: resizeSteps(Array.isArray(t.steps) ? t.steps : [], stepCount),
          velocity: typeof t.velocity === 'number' ? Math.min(1, Math.max(0, t.velocity)) : 0.8,
          pan: typeof t.pan === 'number' ? t.pan : 0,
          pitch: typeof t.pitch === 'number' ? t.pitch : 0,
          delaySend: typeof t.delaySend === 'number' ? t.delaySend : 0,
          reverbSend: typeof t.reverbSend === 'number' ? t.reverbSend : 0,
          muted: Boolean(t.muted),
          solo: Boolean(t.solo),
          sampleId: typeof t.sampleId === 'number' ? t.sampleId : undefined,
          filePath: typeof t.filePath === 'string' && t.filePath ? t.filePath : undefined,
        };
      });
      set({
        bpm: Number.isFinite(Number(data.bpm)) ? Math.min(300, Math.max(20, Number(data.bpm))) : 120,
        // Migrate legacy swing ratio (0..1) to percentage 0..100.
        swing: rawSwing > 0 && rawSwing <= 1 ? Math.round(rawSwing * 100) : Math.min(100, Math.max(0, rawSwing)),
        timeSignature: validTs(String(data.timeSignature || '4/4')),
        tracks: importedTracks,
        currentStep: -1,
        isPlaying: false,
      });
      return true;
    } catch (err) {
      logger.error('[SequencerStore] Failed to import pattern:', err);
      return false;
    }
  },

  // Mixer actions
  setMixerVisible: (mixerVisible) => set({ mixerVisible }),
  setDelayTime: (delayTime) => set({ delayTime }),
  setDelayFeedback: (delayFeedback) => set({ delayFeedback }),
  setDelayMix: (delayMix) => set({ delayMix }),
  setReverbMix: (reverbMix) => set({ reverbMix }),
}), {
  name: 'samplerhub-sequencer-state-v1',
  storage: createJSONStorage(() => localStorage),
  partialize: (state) => ({
    tracks: state.tracks,
    bpm: state.bpm,
    swing: state.swing,
    masterVolume: state.masterVolume,
    timeSignature: state.timeSignature,
    delayTime: state.delayTime,
    delayFeedback: state.delayFeedback,
    delayMix: state.delayMix,
    reverbMix: state.reverbMix,
  }),
  merge: (persisted, current) => mergePersistedSequencer(persisted, current),
}));

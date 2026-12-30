/**
 * PadStore - 打击垫状态管理 (Zustand)
 */
import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';

export interface PadConfig {
  id: string;
  key: string;
  name: string;
  filePath?: string;
  sampleId?: number;
  volume: number;
  pan: number;
  pitch: number; // -12 ~ +12 semitones
  mode: 'oneshot' | 'loop';
  searchKeywords?: string[];
  /** 已加载音色文件名（不含扩展名），不覆盖打击垫自身的乐器名 name */
  sampleName?: string;
  // Effect sends
  delaySend: number; // 0~1
  reverbSend: number; // 0~1
  muted?: boolean;
  solo?: boolean;
}

export interface SequencerStep {
  active: boolean;
  velocity: number; // 0~1
}

export interface SequencerPattern {
  id: string;
  name: string;
  steps: number; // 8, 16, 32
  swing: number; // 0~1 (50%~75% typical)
  bpm: number;
  tracks: Record<string, SequencerStep[]>; // padId -> steps
}

interface PadState {
  pads: PadConfig[];
  activeKeys: Set<string>;
  masterVolume: number;
  isInitialized: boolean;
  // Sequencer
  patterns: SequencerPattern[];
  currentPatternIndex: number;
  isPlaying: boolean;
  currentStep: number;
  // Effects
  delayTime: number; // 0~1 (mapped to ms)
  delayFeedback: number; // 0~0.95
  delayMix: number; // 0~1
  reverbMix: number; // 0~1
  // Mixer
  mixerVisible: boolean;
  sequencerVisible: boolean;

  // Actions
  setPads: (pads: PadConfig[]) => void;
  updatePad: (id: string, updates: Partial<PadConfig>) => void;
  setPadVolume: (id: string, volume: number) => void;
  setPadPan: (id: string, pan: number) => void;
  setPadPitch: (id: string, pitch: number) => void;
  setPadSample: (id: string, sampleId: number, filePath: string, name: string) => void;
  setPadMode: (id: string, mode: 'oneshot' | 'loop') => void;
  setPadDelaySend: (id: string, send: number) => void;
  setPadReverbSend: (id: string, send: number) => void;
  setPadMuted: (id: string, muted: boolean) => void;
  setPadSolo: (id: string, solo: boolean) => void;
  triggerPad: (key: string) => void;
  releasePad: (key: string) => void;
  setMasterVolume: (volume: number) => void;
  setInitialized: (initialized: boolean) => void;
  resetPads: () => void;
  // Sequencer actions
  setPatterns: (patterns: SequencerPattern[]) => void;
  setCurrentPattern: (index: number) => void;
  updatePattern: (index: number, updates: Partial<SequencerPattern>) => void;
  toggleStep: (patternIndex: number, padId: string, stepIndex: number) => void;
  setStepActive: (patternIndex: number, padId: string, stepIndex: number, active: boolean) => void;
  setStepVelocity: (patternIndex: number, padId: string, stepIndex: number, velocity: number) => void;
  setIsPlaying: (playing: boolean) => void;
  setCurrentStep: (step: number) => void;
  addPattern: (pattern: SequencerPattern) => void;
  deletePattern: (index: number) => void;
  // Effect actions
  setDelayTime: (time: number) => void;
  setDelayFeedback: (feedback: number) => void;
  setDelayMix: (mix: number) => void;
  setReverbMix: (mix: number) => void;
  // Mixer
  setMixerVisible: (mixerVisible: boolean) => void;
  setSequencerVisible: (sequencerVisible: boolean) => void;
}

const DEFAULT_PADS: PadConfig[] = [
  { id: 'pad-1', key: 'Q', name: 'Kick', volume: 0.8, pan: 0, pitch: 0, mode: 'oneshot', searchKeywords: ['kick', 'bass drum', 'bd'], delaySend: 0, reverbSend: 0 },
  { id: 'pad-2', key: 'W', name: 'Snare', volume: 0.8, pan: 0, pitch: 0, mode: 'oneshot', searchKeywords: ['snare', 'sd', 'rim'], delaySend: 0, reverbSend: 0 },
  { id: 'pad-3', key: 'E', name: 'Hi-Hat C', volume: 0.8, pan: 0, pitch: 0, mode: 'oneshot', searchKeywords: ['hihat', 'hi-hat', 'hat', 'closed'], delaySend: 0, reverbSend: 0 },
  { id: 'pad-4', key: 'A', name: 'Hi-Hat O', volume: 0.8, pan: 0, pitch: 0, mode: 'oneshot', searchKeywords: ['hihat', 'hi-hat', 'hat', 'open'], delaySend: 0, reverbSend: 0 },
  { id: 'pad-5', key: 'S', name: 'Crash', volume: 0.8, pan: 0, pitch: 0, mode: 'oneshot', searchKeywords: ['crash', 'cymbal'], delaySend: 0, reverbSend: 0.3 },
  { id: 'pad-6', key: 'D', name: 'Ride', volume: 0.8, pan: 0, pitch: 0, mode: 'oneshot', searchKeywords: ['ride', 'cymbal'], delaySend: 0, reverbSend: 0.3 },
  { id: 'pad-7', key: 'Z', name: 'Tom Hi', volume: 0.8, pan: 0, pitch: 0, mode: 'oneshot', searchKeywords: ['tom', 'high tom'], delaySend: 0, reverbSend: 0.2 },
  { id: 'pad-8', key: 'X', name: 'Tom Mid', volume: 0.8, pan: 0, pitch: 0, mode: 'oneshot', searchKeywords: ['tom', 'mid tom'], delaySend: 0, reverbSend: 0.2 },
  { id: 'pad-9', key: 'C', name: 'Tom Lo', volume: 0.8, pan: 0, pitch: 0, mode: 'oneshot', searchKeywords: ['tom', 'low tom', 'floor tom'], delaySend: 0, reverbSend: 0.2 },
];

const createEmptyPattern = (index: number): SequencerPattern => ({
  id: `pattern-${index}`,
  name: `Pattern ${index + 1}`,
  steps: 16,
  swing: 0,
  bpm: 120,
  tracks: {},
});

const DEFAULT_PATTERNS: SequencerPattern[] = Array.from({ length: 8 }, (_, i) => createEmptyPattern(i));

function mergePersistedPads(persisted: unknown, current: PadState): PadState {
  const p = (persisted && typeof persisted === 'object' ? persisted : {}) as Partial<PadState>;
  const num = (v: unknown, fallback: number, min: number, max: number) =>
    typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;

  const persistedPads = Array.isArray(p.pads) ? p.pads : [];
  const pads: PadConfig[] = DEFAULT_PADS.map((base, idx) => {
    const raw = persistedPads.find((item) => item && typeof item.id === 'string' && item.id === base.id) ?? persistedPads[idx];
    if (!raw || typeof raw !== 'object') return { ...base };
    return {
      ...base,
      filePath: typeof raw.filePath === 'string' && raw.filePath ? raw.filePath : undefined,
      sampleId: typeof raw.sampleId === 'number' ? raw.sampleId : undefined,
      sampleName: typeof raw.sampleName === 'string' && raw.sampleName ? raw.sampleName : undefined,
      volume: num(raw.volume, base.volume, 0, 1),
      pan: num(raw.pan, base.pan, -1, 1),
      pitch: num(raw.pitch, base.pitch, -12, 12),
      mode: raw.mode === 'loop' ? 'loop' : 'oneshot',
      delaySend: num(raw.delaySend, base.delaySend, 0, 1),
      reverbSend: num(raw.reverbSend, base.reverbSend, 0, 1),
      muted: Boolean(raw.muted),
      solo: Boolean(raw.solo),
    };
  });

  const rawPatterns = Array.isArray(p.patterns) ? p.patterns : [];
  const patterns: SequencerPattern[] = (rawPatterns.length > 0 ? rawPatterns : DEFAULT_PATTERNS).slice(0, 64).map((rp, i) => {
    const steps = rp && (rp.steps === 8 || rp.steps === 16 || rp.steps === 32) ? rp.steps : 16;
    const tracks: SequencerPattern['tracks'] = {};
    if (rp && rp.tracks && typeof rp.tracks === 'object') {
      for (const pad of pads) {
        const arr = (rp.tracks as Record<string, unknown>)[pad.id];
        if (!Array.isArray(arr)) continue;
        tracks[pad.id] = Array.from({ length: steps }, (_, j) => {
          const cell = arr[j] as Partial<SequencerStep> | undefined;
          return {
            active: Boolean(cell && typeof cell === 'object' && cell.active),
            velocity: num(cell && typeof cell === 'object' ? cell.velocity : undefined, 0.8, 0.05, 1),
          };
        });
      }
    }
    return {
      id: rp && typeof rp.id === 'string' ? rp.id : `pattern-${i}`,
      name: rp && typeof rp.name === 'string' && rp.name ? rp.name : `Pattern ${i + 1}`,
      steps,
      swing: num(rp?.swing, 0, 0, 100),
      bpm: num(rp?.bpm, 120, 40, 250),
      tracks,
    };
  });

  const currentPatternIndex = Math.max(0, Math.min(patterns.length - 1, Math.trunc(Number(p.currentPatternIndex)) || 0));
  return {
    ...current,
    pads,
    patterns,
    currentPatternIndex,
    masterVolume: num(p.masterVolume, current.masterVolume, 0, 1),
    delayTime: num(p.delayTime, current.delayTime, 0, 1),
    delayFeedback: num(p.delayFeedback, current.delayFeedback, 0, 0.95),
    delayMix: num(p.delayMix, current.delayMix, 0, 1),
    reverbMix: num(p.reverbMix, current.reverbMix, 0, 1),
    mixerVisible: Boolean(p.mixerVisible),
    sequencerVisible: Boolean(p.sequencerVisible),
  };
}

export const usePadStore = create<PadState>()(persist((set) => ({
  pads: [...DEFAULT_PADS],
  activeKeys: new Set(),
  masterVolume: 1,
  isInitialized: false,
  // Sequencer
  patterns: [...DEFAULT_PATTERNS],
  currentPatternIndex: 0,
  isPlaying: false,
  currentStep: -1,
  // Effects
  delayTime: 0.3,
  delayFeedback: 0.3,
  delayMix: 0.2,
  reverbMix: 0.2,
  // Mixer
  mixerVisible: false,
  sequencerVisible: false,

  setPads: (pads) => set({ pads }),

  updatePad: (id, updates) =>
    set((state) => ({
      pads: state.pads.map((p) => (p.id === id ? { ...p, ...updates } : p)),
    })),

  setPadVolume: (id, volume) =>
    set((state) => ({
      pads: state.pads.map((p) => (p.id === id ? { ...p, volume } : p)),
    })),

  setPadPan: (id, pan) =>
    set((state) => ({
      pads: state.pads.map((p) => (p.id === id ? { ...p, pan } : p)),
    })),

  setPadPitch: (id, pitch) =>
    set((state) => ({
      pads: state.pads.map((p) => (p.id === id ? { ...p, pitch } : p)),
    })),

  setPadSample: (id, sampleId, filePath, name) =>
    set((state) => ({
      // Keep p.name as the pad's instrument label (Kick, Snare...) so sample picker
      // filtering still works on subsequent opens; store sample name separately.
      pads: state.pads.map((p) =>
        p.id === id ? { ...p, sampleId, filePath, sampleName: name || p.sampleName } : p
      ),
    })),

  setPadMode: (id, mode) =>
    set((state) => ({
      pads: state.pads.map((p) => (p.id === id ? { ...p, mode } : p)),
    })),

  setPadDelaySend: (id, delaySend) =>
    set((state) => ({
      pads: state.pads.map((p) => (p.id === id ? { ...p, delaySend } : p)),
    })),

  setPadReverbSend: (id, reverbSend) =>
    set((state) => ({
      pads: state.pads.map((p) => (p.id === id ? { ...p, reverbSend } : p)),
    })),

  setPadMuted: (id, muted) =>
    set((state) => ({ pads: state.pads.map((p) => (p.id === id ? { ...p, muted } : p)) })),

  setPadSolo: (id, solo) =>
    set((state) => ({ pads: state.pads.map((p) => (p.id === id ? { ...p, solo } : p)) })),

  triggerPad: (key) =>
    set((state) => ({
      activeKeys: new Set([...state.activeKeys, key]),
    })),

  releasePad: (key) =>
    set((state) => {
      const newSet = new Set(state.activeKeys);
      newSet.delete(key);
      return { activeKeys: newSet };
    }),

  setMasterVolume: (masterVolume) => set({ masterVolume }),

  setInitialized: (isInitialized) => set({ isInitialized }),

  resetPads: () => set({ pads: [...DEFAULT_PADS], activeKeys: new Set() }),

  // Sequencer actions
  setPatterns: (patterns) => set({ patterns }),

  setCurrentPattern: (currentPatternIndex) =>
    set((state) => ({
      currentPatternIndex: Math.max(0, Math.min(Math.max(0, state.patterns.length - 1), Math.trunc(currentPatternIndex) || 0)),
    })),

  updatePattern: (index, updates) =>
    set((state) => ({
      patterns: state.patterns.map((p, i) => {
        if (i !== index) return p;
        const next = { ...p, ...updates };
        if (updates.steps && updates.steps !== p.steps) {
          // Resizing step count must resize every track's step array to match.
          next.tracks = Object.fromEntries(Object.entries(p.tracks).map(([padId, track]) => {
            const resized = Array.from({ length: next.steps }, (_, j) => track[j] ? { ...track[j] } : { active: false, velocity: 0.8 });
            return [padId, resized];
          }));
        }
        return next;
      }),
    })),

  toggleStep: (patternIndex, padId, stepIndex) =>
    set((state) => {
      const current = state.patterns[patternIndex];
      if (!current || stepIndex < 0 || stepIndex >= current.steps) return state;
      const patterns = [...state.patterns];
      const tracks = { ...current.tracks };
      const base = tracks[padId] || [];
      const track = Array.from({ length: current.steps }, (_, j) => ({ ...(base[j] || { active: false, velocity: 0.8 }) }));
      track[stepIndex] = { ...track[stepIndex], active: !track[stepIndex].active };
      tracks[padId] = track;
      patterns[patternIndex] = { ...current, tracks };
      return { patterns };
    }),

  setStepActive: (patternIndex, padId, stepIndex, active) =>
    set((state) => {
      const current = state.patterns[patternIndex];
      if (!current || stepIndex < 0 || stepIndex >= current.steps) return state;
      const base = current.tracks[padId] || [];
      if (base[stepIndex]?.active === active) return state;
      const patterns = [...state.patterns];
      const track = Array.from({ length: current.steps }, (_, j) => ({ ...(base[j] || { active: false, velocity: 0.8 }) }));
      track[stepIndex] = { ...track[stepIndex], active };
      patterns[patternIndex] = { ...current, tracks: { ...current.tracks, [padId]: track } };
      return { patterns };
    }),

  setStepVelocity: (patternIndex, padId, stepIndex, velocity) =>
    set((state) => {
      const current = state.patterns[patternIndex];
      if (!current || stepIndex < 0 || stepIndex >= current.steps) return state;
      const patterns = [...state.patterns];
      const base = current.tracks[padId] || [];
      const track = Array.from({ length: current.steps }, (_, j) => ({ ...(base[j] || { active: false, velocity: 0.8 }) }));
      track[stepIndex] = { ...track[stepIndex], velocity: Math.min(1, Math.max(0.05, velocity)) };
      patterns[patternIndex] = { ...current, tracks: { ...current.tracks, [padId]: track } };
      return { patterns };
    }),

  setIsPlaying: (isPlaying) => set({ isPlaying }),

  setCurrentStep: (currentStep) => set({ currentStep }),

  addPattern: (pattern) =>
    set((state) => ({ patterns: [...state.patterns, pattern] })),

  deletePattern: (index) =>
    set((state) => {
      // Never leave zero patterns (index 0 would point at undefined and crash playback).
      if (state.patterns.length <= 1) {
        return { patterns: [createEmptyPattern(0)], currentPatternIndex: 0, isPlaying: false };
      }
      const patterns = state.patterns.filter((_, i) => i !== index);
      return {
        patterns,
        currentPatternIndex: Math.max(0, Math.min(state.currentPatternIndex, patterns.length - 1)),
      };
    }),

  // Effect actions
  setDelayTime: (delayTime) => set({ delayTime }),

  setDelayFeedback: (delayFeedback) => set({ delayFeedback }),

  setDelayMix: (delayMix) => set({ delayMix }),

  setReverbMix: (reverbMix) => set({ reverbMix }),

  // Mixer
  setMixerVisible: (mixerVisible) => set({ mixerVisible }),
  setSequencerVisible: (sequencerVisible) => set({ sequencerVisible }),
}), {
  name: 'samplerhub-pad-state-v1',
  storage: createJSONStorage(() => localStorage),
  partialize: (state) => ({
    pads: state.pads,
    patterns: state.patterns,
    currentPatternIndex: state.currentPatternIndex,
    masterVolume: state.masterVolume,
    delayTime: state.delayTime,
    delayFeedback: state.delayFeedback,
    delayMix: state.delayMix,
    reverbMix: state.reverbMix,
    mixerVisible: state.mixerVisible,
    sequencerVisible: state.sequencerVisible,
  }),
  merge: (persisted, current) => mergePersistedPads(persisted, current),
}));

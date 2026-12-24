import { create } from 'zustand';
import { persist } from 'zustand/middleware';

/**
 * Per-source pitch shift settings (semitones, -12..+12) and user-corrected source musical keys.
 * Key convention: `local:<sampleId>` for library items, `online:<sampleId>` for online items.
 */
interface PitchState {
  pitches: Record<string, number>;
  customSourceKeys: Record<string, string>;
  setPitch: (key: string, semitones: number) => void;
  resetPitch: (key: string) => void;
  setCustomSourceKey: (key: string, sourceKey: string | null) => void;
}

export const usePitchStore = create<PitchState>()(
  persist(
    (set) => ({
      pitches: {},
      customSourceKeys: {},

      setPitch: (key, semitones) =>
        set((s) => {
          const clamped = Math.max(-12, Math.min(12, Math.round(semitones)));
          const next = { ...s.pitches };
          if (clamped === 0) delete next[key];
          else next[key] = clamped;
          return { pitches: next };
        }),

      resetPitch: (key) =>
        set((s) => {
          if (!(key in s.pitches)) return s;
          const next = { ...s.pitches };
          delete next[key];
          return { pitches: next };
        }),

      setCustomSourceKey: (key, sourceKey) =>
        set((s) => {
          const next = { ...s.customSourceKeys };
          if (sourceKey && sourceKey.trim()) next[key] = sourceKey.trim();
          else delete next[key];
          return { customSourceKeys: next };
        }),
    }),
    {
      name: 'samplerhub-pitches',
      version: 1,
    },
  ),
);

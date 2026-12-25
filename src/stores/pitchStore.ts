import { create } from 'zustand';
import { persist } from 'zustand/middleware';

/**
 * Per-source pitch shift settings (semitones, -12..+12) and user-corrected source musical keys.
 * Key convention: `local:<sampleId>` for library items, `online:<sampleId>` for online items.
 */
export interface PitchState {
  pitches: Record<string, number>;
  customSourceKeys: Record<string, string>;
  setPitch: (key: string, semitones: number) => void;
  resetPitch: (key: string) => void;
  setCustomSourceKey: (key: string, sourceKey: string | null) => void;
}

function sanitizePitchMap(raw: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const n = Number(value);
    if (!Number.isFinite(n)) continue;
    const rounded = Math.round(n);
    if (rounded === 0 || rounded < -12 || rounded > 12) continue;
    out[key] = rounded;
  }
  return out;
}

function sanitizeKeyMap(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === 'string' && value.trim()) out[key] = value.trim();
  }
  return out;
}

/** 合并持久化的音高配置：非法/越界条目丢弃，缺失字段回退空对象，绝不把半损坏数据带进运行时。 */
export function mergePersistedPitchState(persisted: unknown, current: PitchState): PitchState {
  const p = persisted && typeof persisted === 'object' && !Array.isArray(persisted)
    ? (persisted as { pitches?: unknown; customSourceKeys?: unknown })
    : {};
  return {
    ...current,
    pitches: sanitizePitchMap(p.pitches),
    customSourceKeys: sanitizeKeyMap(p.customSourceKeys),
  };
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
      merge: mergePersistedPitchState,
    },
  ),
);

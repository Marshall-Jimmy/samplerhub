/**
 * Online Sample Library Store (persisted in localStorage).
 * Manages cross-source favorites, search history, saved filter presets,
 * default import target (category/tags), and local import status cache.
 */
import { create } from 'zustand';
import { tr } from '../i18n/uiLang';
import { persist, createJSONStorage } from 'zustand/middleware';
import type { OnlineSampleItem } from '../services/stacks/stackTypes';

export type OnlineSourceId = 'splice' | 'lotsofsounds' | 'freesound' | 'snddev' | 'pixabay';
export type OnlineSpliceType = '' | 'loop' | 'oneshot';
export type OnlineSpliceOrder = 'ASC' | 'DESC';
export type OnlineSpliceChord = '' | 'major' | 'minor';

export interface OnlineFilterSnapshot {
  source: OnlineSourceId;
  query: string;
  spliceType: OnlineSpliceType;
  spliceSort: string;
  spliceOrder: OnlineSpliceOrder;
  spliceKey: string;
  spliceChord: OnlineSpliceChord;
  bpmMin: string;
  bpmMax: string;
  tagIds: string[];
}

export interface OnlineFavoriteItem {
  key: string;
  sample: OnlineSampleItem;
  savedAt: number;
}

export interface OnlineFilterPreset {
  id: string;
  name: string;
  builtIn?: boolean;
  filters: OnlineFilterSnapshot;
  createdAt: number;
}

export interface OnlineSearchHistoryItem {
  id: string;
  label: string;
  filters: OnlineFilterSnapshot;
  searchedAt: number;
}

export interface OnlineImportDefaults {
  categoryId: number | null;
  tagNames: string[];
  markFavorite: boolean;
}

export interface OnlineImportedRecord {
  path: string;
  sampleId?: number;
  deduplicated?: boolean;
  importedAt: number;
}

const MAX_FAVORITES = 500;
const MAX_HISTORY = 24;
const MAX_PRESETS = 40;

export function onlineSampleKey(source: string, id: string): string {
  return `${source}:${id}`;
}

export function normalizeFilterSnapshot(filters: Partial<OnlineFilterSnapshot>): OnlineFilterSnapshot {
  return {
    source: filters.source || 'splice',
    query: (filters.query || '').trim(),
    spliceType: filters.spliceType || '',
    spliceSort: filters.spliceSort || 'relevance',
    spliceOrder: filters.spliceOrder === 'ASC' ? 'ASC' : 'DESC',
    spliceKey: filters.spliceKey || '',
    spliceChord: filters.spliceKey ? (filters.spliceChord || '') : '',
    bpmMin: (filters.bpmMin || '').replace(/[^\d]/g, '').slice(0, 3),
    bpmMax: (filters.bpmMax || '').replace(/[^\d]/g, '').slice(0, 3),
    tagIds: Array.isArray(filters.tagIds) ? [...filters.tagIds].sort() : [],
  };
}

export function filterSignature(filters: OnlineFilterSnapshot): string {
  const n = normalizeFilterSnapshot(filters);
  return JSON.stringify([
    n.source,
    n.query.toLowerCase(),
    n.spliceType,
    n.spliceSort,
    n.spliceOrder,
    n.spliceKey,
    n.spliceChord,
    n.bpmMin,
    n.bpmMax,
    n.tagIds,
  ]);
}

export function hasMeaningfulFilter(filters: OnlineFilterSnapshot): boolean {
  const n = normalizeFilterSnapshot(filters);
  return Boolean(
    n.query ||
    n.spliceType ||
    n.spliceKey ||
    n.bpmMin ||
    n.bpmMax ||
    n.tagIds.length > 0,
  );
}

export function buildFilterSummaryLabel(filters: OnlineFilterSnapshot): string {
  const n = normalizeFilterSnapshot(filters);
  const parts: string[] = [];
  if (n.bpmMin && n.bpmMax) {
    parts.push(n.bpmMin === n.bpmMax ? `${n.bpmMin} BPM` : `${n.bpmMin}-${n.bpmMax} BPM`);
  } else if (n.bpmMin) {
    parts.push(`≥${n.bpmMin} BPM`);
  } else if (n.bpmMax) {
    parts.push(`≤${n.bpmMax} BPM`);
  }
  if (n.spliceKey) {
    const chord = n.spliceChord === 'minor' ? ' min' : n.spliceChord === 'major' ? ' maj' : '';
    parts.push(`${n.spliceKey}${chord}`);
  }
  if (n.spliceType === 'loop') parts.push('Loop');
  if (n.spliceType === 'oneshot') parts.push('One-shot');
  if (n.query) parts.push(n.query);
  if (n.tagIds.length > 0) parts.push(`${n.tagIds.length} ${tr('标签', 'tags')}`);
  if (parts.length === 0) {
    return n.source.toUpperCase();
  }
  return parts.join(' · ').slice(0, 64);
}

export const DEFAULT_ONLINE_FILTER_PRESETS: OnlineFilterPreset[] = [
  {
    id: 'builtin-tech-house-128-amin',
    name: '128 BPM · A min · Tech House',
    builtIn: true,
    createdAt: 0,
    filters: {
      source: 'splice',
      query: 'tech house',
      spliceType: 'loop',
      spliceSort: 'popularity',
      spliceOrder: 'DESC',
      spliceKey: 'A',
      spliceChord: 'minor',
      bpmMin: '124',
      bpmMax: '132',
      tagIds: [],
    },
  },
  {
    id: 'builtin-trap-140-fsmin',
    name: '140 BPM · F# min · Trap',
    builtIn: true,
    createdAt: 0,
    filters: {
      source: 'splice',
      query: 'trap',
      spliceType: 'loop',
      spliceSort: 'popularity',
      spliceOrder: 'DESC',
      spliceKey: 'F#',
      spliceChord: 'minor',
      bpmMin: '136',
      bpmMax: '145',
      tagIds: [],
    },
  },
  {
    id: 'builtin-lofi-85-cmin',
    name: '85 BPM · C min · Lofi',
    builtIn: true,
    createdAt: 0,
    filters: {
      source: 'splice',
      query: 'lofi',
      spliceType: 'loop',
      spliceSort: 'popularity',
      spliceOrder: 'DESC',
      spliceKey: 'C',
      spliceChord: 'minor',
      bpmMin: '80',
      bpmMax: '92',
      tagIds: [],
    },
  },
  {
    id: 'builtin-dnb-174-dmin',
    name: '174 BPM · D min · DnB',
    builtIn: true,
    createdAt: 0,
    filters: {
      source: 'splice',
      query: 'drum and bass',
      spliceType: 'loop',
      spliceSort: 'popularity',
      spliceOrder: 'DESC',
      spliceKey: 'D',
      spliceChord: 'minor',
      bpmMin: '170',
      bpmMax: '178',
      tagIds: [],
    },
  },
];

export interface OnlineLibraryState {
  favorites: OnlineFavoriteItem[];
  searchHistory: OnlineSearchHistoryItem[];
  filterPresets: OnlineFilterPreset[];
  importDefaults: OnlineImportDefaults;
  importedMap: Record<string, OnlineImportedRecord>;

  toggleFavorite: (sample: OnlineSampleItem) => boolean;
  isFavorite: (source: string, id: string) => boolean;
  removeFavorite: (key: string) => void;

  recordSearchHistory: (filters: OnlineFilterSnapshot) => void;
  removeSearchHistory: (id: string) => void;
  clearSearchHistory: () => void;

  saveFilterPreset: (name: string, filters: OnlineFilterSnapshot) => OnlineFilterPreset;
  deleteFilterPreset: (id: string) => void;
  resetDefaultPresets: () => void;

  setImportDefaults: (partial: Partial<OnlineImportDefaults>) => void;
  markImported: (source: string, id: string, record: Omit<OnlineImportedRecord, 'importedAt'>) => void;
  isImported: (source: string, id: string) => boolean;
}

const DEFAULT_IMPORT_DEFAULTS: OnlineImportDefaults = {
  categoryId: null,
  tagNames: [],
  markFavorite: false,
};

function makeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export const useOnlineLibraryStore = create<OnlineLibraryState>()(
  persist(
    (set, get) => ({
      favorites: [],
      searchHistory: [],
      filterPresets: DEFAULT_ONLINE_FILTER_PRESETS.map(p => ({ ...p, filters: { ...p.filters, tagIds: [...p.filters.tagIds] } })),
      importDefaults: { ...DEFAULT_IMPORT_DEFAULTS },
      importedMap: {},

      toggleFavorite: (sample) => {
        const key = onlineSampleKey(sample.source, sample.id);
        const existing = get().favorites.some(f => f.key === key);
        if (existing) {
          set(s => ({ favorites: s.favorites.filter(f => f.key !== key) }));
          return false;
        }
        const entry: OnlineFavoriteItem = {
          key,
          sample: { ...sample, tags: [...(sample.tags || [])], extras: sample.extras ? { ...sample.extras } : undefined },
          savedAt: Date.now(),
        };
        set(s => ({
          favorites: [entry, ...s.favorites.filter(f => f.key !== key)].slice(0, MAX_FAVORITES),
        }));
        return true;
      },

      isFavorite: (source, id) => {
        const key = onlineSampleKey(source, id);
        return get().favorites.some(f => f.key === key);
      },

      removeFavorite: (key) => {
        set(s => ({ favorites: s.favorites.filter(f => f.key !== key) }));
      },

      recordSearchHistory: (filters) => {
        const normalized = normalizeFilterSnapshot(filters);
        if (!hasMeaningfulFilter(normalized)) return;
        const sig = filterSignature(normalized);
        const label = buildFilterSummaryLabel(normalized);
        const entry: OnlineSearchHistoryItem = {
          id: makeId('hist'),
          label,
          filters: normalized,
          searchedAt: Date.now(),
        };
        set(s => ({
          searchHistory: [
            entry,
            ...s.searchHistory.filter(h => filterSignature(h.filters) !== sig),
          ].slice(0, MAX_HISTORY),
        }));
      },

      removeSearchHistory: (id) => {
        set(s => ({ searchHistory: s.searchHistory.filter(h => h.id !== id) }));
      },

      clearSearchHistory: () => {
        set({ searchHistory: [] });
      },

      saveFilterPreset: (name, filters) => {
        const normalized = normalizeFilterSnapshot(filters);
        const cleanName = name.trim().slice(0, 60) || buildFilterSummaryLabel(normalized);
        const preset: OnlineFilterPreset = {
          id: makeId('preset'),
          name: cleanName,
          builtIn: false,
          filters: normalized,
          createdAt: Date.now(),
        };
        set(s => ({
          filterPresets: [preset, ...s.filterPresets.filter(p => p.name !== cleanName || p.builtIn)].slice(0, MAX_PRESETS),
        }));
        return preset;
      },

      deleteFilterPreset: (id) => {
        set(s => ({ filterPresets: s.filterPresets.filter(p => p.id !== id) }));
      },

      resetDefaultPresets: () => {
        set(s => {
          const existingIds = new Set(s.filterPresets.map(p => p.id));
          const missing = DEFAULT_ONLINE_FILTER_PRESETS
            .filter(p => !existingIds.has(p.id))
            .map(p => ({ ...p, filters: { ...p.filters, tagIds: [...p.filters.tagIds] } }));
          return { filterPresets: [...s.filterPresets, ...missing].slice(0, MAX_PRESETS) };
        });
      },

      setImportDefaults: (partial) => {
        set(s => ({
          importDefaults: {
            ...s.importDefaults,
            ...partial,
            tagNames: partial.tagNames !== undefined
              ? Array.from(new Set(partial.tagNames.map(t => t.trim()).filter(Boolean))).slice(0, 12)
              : s.importDefaults.tagNames,
          },
        }));
      },

      markImported: (source, id, record) => {
        const key = onlineSampleKey(source, id);
        set(s => ({
          importedMap: {
            ...s.importedMap,
            [key]: { ...record, importedAt: Date.now() },
          },
        }));
      },

      isImported: (source, id) => Boolean(get().importedMap[onlineSampleKey(source, id)]),
    }),
    {
      name: 'samplerhub-online-library-v1',
      version: 1,
      storage: createJSONStorage(() => localStorage),
    },
  ),
);

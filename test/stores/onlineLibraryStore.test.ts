import { beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_ONLINE_FILTER_PRESETS,
  buildFilterSummaryLabel,
  filterSignature,
  hasMeaningfulFilter,
  onlineSampleKey,
  useOnlineLibraryStore,
  type OnlineFilterSnapshot,
} from '../../src/stores/onlineLibraryStore';
import type { OnlineSampleItem } from '../../src/services/stacks/stackTypes';

function makeSample(id: string, source = 'splice'): OnlineSampleItem {
  return {
    id,
    name: `Sample ${id}`,
    tags: ['loop'],
    duration: 4,
    previewUrl: `https://example.com/${id}.mp3`,
    source,
  };
}

function makeFilter(overrides: Partial<OnlineFilterSnapshot> = {}): OnlineFilterSnapshot {
  return {
    source: 'splice',
    query: '',
    spliceType: '',
    spliceSort: 'relevance',
    spliceOrder: 'DESC',
    spliceKey: '',
    spliceChord: '',
    bpmMin: '',
    bpmMax: '',
    tagIds: [],
    ...overrides,
  };
}

describe('onlineLibraryStore', () => {
  beforeEach(() => {
    if (typeof localStorage !== 'undefined') localStorage.clear();
    useOnlineLibraryStore.setState({
      favorites: [],
      searchHistory: [],
      filterPresets: DEFAULT_ONLINE_FILTER_PRESETS.map(p => ({ ...p, filters: { ...p.filters, tagIds: [...p.filters.tagIds] } })),
      importDefaults: { categoryId: null, tagNames: [], markFavorite: false },
      importedMap: {},
    });
  });

  it('builds stable cross-source sample keys and toggles favorites', () => {
    const store = useOnlineLibraryStore.getState();
    const s1 = makeSample('abc', 'splice');
    const s2 = makeSample('abc', 'freesound');

    expect(onlineSampleKey('splice', 'abc')).toBe('splice:abc');
    expect(store.toggleFavorite(s1)).toBe(true);
    expect(store.toggleFavorite(s2)).toBe(true);
    expect(useOnlineLibraryStore.getState().favorites).toHaveLength(2);
    expect(useOnlineLibraryStore.getState().isFavorite('splice', 'abc')).toBe(true);
    expect(useOnlineLibraryStore.getState().isFavorite('freesound', 'abc')).toBe(true);

    expect(useOnlineLibraryStore.getState().toggleFavorite(s1)).toBe(false);
    expect(useOnlineLibraryStore.getState().isFavorite('splice', 'abc')).toBe(false);
    useOnlineLibraryStore.getState().removeFavorite(onlineSampleKey('freesound', 'abc'));
    expect(useOnlineLibraryStore.getState().favorites).toHaveLength(0);
  });

  it('deduplicates and caps search history while ignoring empty filters', () => {
    const store = useOnlineLibraryStore.getState();
    expect(hasMeaningfulFilter(makeFilter())).toBe(false);
    store.recordSearchHistory(makeFilter());
    expect(useOnlineLibraryStore.getState().searchHistory).toHaveLength(0);

    const f1 = makeFilter({ query: 'Tech House', bpmMin: '126', bpmMax: '130', spliceKey: 'A', spliceChord: 'minor' });
    const f1Dup = makeFilter({ query: '  tech house ', bpmMin: '126', bpmMax: '130', spliceKey: 'A', spliceChord: 'minor' });
    expect(filterSignature(f1)).toBe(filterSignature(f1Dup));
    expect(buildFilterSummaryLabel(f1)).toContain('126-130 BPM');
    expect(buildFilterSummaryLabel(f1)).toContain('A min');

    store.recordSearchHistory(f1);
    store.recordSearchHistory(makeFilter({ query: 'snare', spliceType: 'oneshot' }));
    store.recordSearchHistory(f1Dup);
    const history = useOnlineLibraryStore.getState().searchHistory;
    expect(history).toHaveLength(2);
    expect(history[0].filters.query).toBe('tech house');

    for (let i = 0; i < 30; i++) {
      useOnlineLibraryStore.getState().recordSearchHistory(makeFilter({ query: `q-${i}` }));
    }
    expect(useOnlineLibraryStore.getState().searchHistory).toHaveLength(24);

    const firstId = useOnlineLibraryStore.getState().searchHistory[0].id;
    useOnlineLibraryStore.getState().removeSearchHistory(firstId);
    expect(useOnlineLibraryStore.getState().searchHistory).toHaveLength(23);

    useOnlineLibraryStore.getState().clearSearchHistory();
    expect(useOnlineLibraryStore.getState().searchHistory).toHaveLength(0);
  });

  it('supports default Splice presets, saving, deleting, and resetting defaults', () => {
    const store = useOnlineLibraryStore.getState();
    expect(store.filterPresets.length).toBeGreaterThanOrEqual(4);
    expect(store.filterPresets.some(p => p.name.includes('128 BPM') && p.name.includes('Tech House'))).toBe(true);

    const custom = store.saveFilterPreset('我的深邃 House', makeFilter({ query: 'deep house', bpmMin: '120', bpmMax: '124' }));
    expect(useOnlineLibraryStore.getState().filterPresets[0].id).toBe(custom.id);

    const builtInId = DEFAULT_ONLINE_FILTER_PRESETS[0].id;
    useOnlineLibraryStore.getState().deleteFilterPreset(builtInId);
    expect(useOnlineLibraryStore.getState().filterPresets.some(p => p.id === builtInId)).toBe(false);

    useOnlineLibraryStore.getState().resetDefaultPresets();
    expect(useOnlineLibraryStore.getState().filterPresets.some(p => p.id === builtInId)).toBe(true);
    expect(useOnlineLibraryStore.getState().filterPresets.some(p => p.id === custom.id)).toBe(true);
  });

  it('normalizes import defaults and records imported sample map', () => {
    const store = useOnlineLibraryStore.getState();
    store.setImportDefaults({ categoryId: 7, tagNames: [' Tech ', 'Tech', '', 'Splice'], markFavorite: true });
    expect(useOnlineLibraryStore.getState().importDefaults).toEqual({
      categoryId: 7,
      tagNames: ['Tech', 'Splice'],
      markFavorite: true,
    });

    store.markImported('splice', 'xyz', { path: 'D:/Samples/xyz.wav', sampleId: 42, deduplicated: true });
    expect(useOnlineLibraryStore.getState().isImported('splice', 'xyz')).toBe(true);
    expect(useOnlineLibraryStore.getState().importedMap['splice:xyz'].sampleId).toBe(42);
    expect(useOnlineLibraryStore.getState().importedMap['splice:xyz'].deduplicated).toBe(true);
  });
});

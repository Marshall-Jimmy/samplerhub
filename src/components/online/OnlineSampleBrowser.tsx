import { errMessage } from '@shared/utils/errorMessage';
import { uiClassTokens } from '../../utils/uiClassTokens'
import React, { useState, useCallback, useRef, useEffect, useLayoutEffect, useMemo } from 'react';
import { Input, Tag, Empty, Tooltip, Popover, Switch, Dropdown, type MenuProps } from 'antd';
import { useTranslation } from 'react-i18next';
import { NiceSelect } from '../common/NiceSelect';
import { feedback } from '../../utils/feedback';
import InlineLoader from '../common/InlineLoader';
import {
  SearchOutlined,
  PlayCircleOutlined,
  PauseCircleOutlined,
  DownloadOutlined,
  SoundOutlined,
  LoadingOutlined,
  EyeOutlined,
  DownloadOutlined as DownloadCountIcon,
  FolderOpenOutlined,
  SafetyCertificateOutlined,
  ArrowDownOutlined,
  ArrowUpOutlined,
  ReloadOutlined,
  HolderOutlined,
  HeartOutlined,
  HeartFilled,
  CheckOutlined,
  ClockCircleOutlined,
  CloseOutlined,
  PlusOutlined,
  TagsOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons';
import { ipcClient } from '../../services/ipcClient';
import { usePlayerStore } from '../../stores/playerStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { useQueryClient } from '@tanstack/react-query';
import {
  useOnlineLibraryStore,
  onlineSampleKey,
  buildFilterSummaryLabel,
  type OnlineFilterSnapshot,
} from '../../stores/onlineLibraryStore';
import ChannelAgreementModal from './ChannelAgreementModal';
import {
  persistOnlineSampleAudio,
  sendMusicBridge,
  stripAudioExt,
  getPersistedPadSlots,
  type AssignSamplePayload,
} from '../../services/musicBridge';
import { SPLICE_AGREEMENT } from '@shared/constants/onlineChannels';
import { gsap, motionEnabled, MOTION_EASE } from '../../utils/motion';
import { prepareOnlineDrag, getOnlineDragToken } from '../../utils/onlineDrag';
import s from '../../styles/components/online-sample-browser.module.css';
import { LineIcon } from '../common/LineIcon';
import { drawWaveformToCanvas } from '../../utils/waveformCache';
import PitchTransposer from '../pitch/PitchTransposer';
import { usePitchStore } from '../../stores/pitchStore';
import { startSmartOnlineDrag, getOnlineSamplePitch, buildOnlinePitchDescriptor } from '../../utils/pitchedDrag';
import { preparePitchedDragToken } from '../../services/pitchService';
import { transposeMusicalKey, toCompactKey } from '@shared/audio/keyTheory';
import { stacksEngine } from '../../services/stacks/stacksEngine';
import { useStacksEngineState } from '../../hooks/useStacksEngine';
import { useStacksStore } from '../../services/stacks/stacksStore';
import { generateStackFromSeed } from '../../services/stacks/stackGenerator';
import { addOnlineSampleToStacks, getStacksSyncedPreviewEnabled, requestOpenStacksPage } from '../../services/stacks/onlinePreviewBridge';
import { isCompatibleLoopForStack, isValidSeedLoop } from '../../services/stacks/stackTheory';
import type { Category } from '@shared/types/sample.types';
import sInline from './OnlineSampleBrowser.module.css';

type SampleSource = 'splice' | 'lotsofsounds' | 'freesound' | 'snddev' | 'pixabay';
type SpliceType = '' | 'loop' | 'oneshot';
type SpliceSort = 'relevance' | 'popularity' | 'random' | 'recency' | 'name' | 'duration' | 'key' | 'bpm';
type SpliceOrder = 'DESC' | 'ASC';
type SpliceChord = '' | 'major' | 'minor';

const SPLICE_PITCH_KEYS = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const SPLICE_ORDERED_SORTS = new Set<SpliceSort>(['name', 'duration', 'key', 'bpm']);
const makeRandomSeed = () => String(Math.floor(Math.random() * Number.MAX_SAFE_INTEGER));

interface TagSummaryItem {
  label: string;
  uuid: string;
  count: number;
}

interface OnlineSampleItem {
  id: string;
  name: string;
  tags: string[];
  duration: number;
  previewUrl: string;
  downloadUrl?: string;
  source: string;
  license?: string;
  description?: string;
  extras?: Record<string, string>;
}

const SvgIcon: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>
);

const CHANNEL_ICONS: Record<string, React.ReactNode> = {
  splice: (
    <SvgIcon>
      <path d="M3 10v4M7 6v12M11 9v6M15 4v16M19 8v8M22 11v2" />
    </SvgIcon>
  ),
  pixabay: (
    <SvgIcon>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 3l5 8.7M20.8 7.5H11.8M20.8 16.5l-4.5-7.8M12 21l-5-8.7M3.2 16.5h9M3.2 7.5l4.5 7.8" />
    </SvgIcon>
  ),
  freesound: (
    <SvgIcon>
      <path d="M11 5L6 9H2v6h4l5 4V5z" />
      <path d="M15.5 8.5a5 5 0 010 7M18.5 5.5a9 9 0 010 13" />
    </SvgIcon>
  ),
  lotsofsounds: (
    <SvgIcon>
      <circle cx="12" cy="12" r="9" />
      <circle cx="12" cy="12" r="2.5" />
      <path d="M5.6 5.6a9 9 0 010 12.8M18.4 5.6a9 9 0 010 12.8" opacity="0.65" />
    </SvgIcon>
  ),
  snddev: (
    <SvgIcon>
      <path d="M18 8a6 6 0 00-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
      <path d="M13.7 21a2 2 0 01-3.4 0" />
    </SvgIcon>
  ),
};

const SOURCE_CONFIG: { key: SampleSource; label: string; icon: React.ReactNode; color: string; needKey: boolean; keyName?: string }[] = [
  { key: 'splice', label: 'Splice', icon: CHANNEL_ICONS.splice, color: '#fa4c8c', needKey: false },
  { key: 'pixabay', label: 'Pixabay', icon: CHANNEL_ICONS.pixabay, color: '#22d3ee', needKey: true, keyName: 'pixabay' },
  { key: 'freesound', label: 'Freesound', icon: CHANNEL_ICONS.freesound, color: '#34d399', needKey: true, keyName: 'freesound' },
  { key: 'lotsofsounds', label: 'Lotsofsounds', icon: CHANNEL_ICONS.lotsofsounds, color: '#a78bfa', needKey: false },
  { key: 'snddev', label: 'SND.dev', icon: CHANNEL_ICONS.snddev, color: '#fbbf24', needKey: false },
];

const useDebounce = <T,>(value: T, delay: number): T => {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return debounced;
};

const WAVE_PLACEHOLDER = Array.from({ length: 256 }, (_, i) => {
  const u = i / 256;
  const env = Math.pow(Math.sin(Math.PI * u), 0.8) * 0.65 + 0.2;
  return env * (0.45 + 0.35 * Math.abs(Math.sin(u * 28)) * Math.cos(u * 11));
});

/** Fine hairline canvas waveform — shares the exact renderer with the main library */
const MiniWaveform = React.memo<{ values?: number[]; active?: boolean; progressPct?: number }>(({ values, active, progressPct = 0 }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const currentTheme = useSettingsStore(s => s.theme);
  const hasData = !!(values && values.length > 0);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const renderFrame = () => {
      drawWaveformToCanvas(canvas, hasData ? (values as number[]) : WAVE_PLACEHOLDER, {
        accentColor: '#007AFF',
        isPlaying: !!active,
        progressRatio: active ? Math.max(0, Math.min(1, progressPct / 100)) : 0,
        barGap: 0.62,
        unplayedColor: hasData ? undefined : 'rgba(120, 120, 128, 0.14)',
        showCenterLine: false,
      });
    };
    renderFrame();
    const ro = new ResizeObserver(() => renderFrame());
    ro.observe(canvas);
    return () => ro.disconnect();
  }, [values, hasData, active, progressPct, currentTheme]);

  return (
    <canvas
      ref={canvasRef}
      className={`${s.waveformSvg} ${hasData ? '' : s.waveformPlaceholder}`}
      aria-hidden="true"
     data-ui={uiClassTokens([s, sInline], (`${s.waveformSvg} ${hasData ? '' : s.waveformPlaceholder}`))}/>
  );
});
MiniWaveform.displayName = 'MiniWaveform';

const OnlineSampleBrowser: React.FC = () => {
  const { t } = useTranslation();
  const freesoundApiKey = useSettingsStore(st => st.freesoundApiKey);
  const pixabayApiKey = useSettingsStore(st => st.pixabayApiKey);
  const onlineDownloadFolder = useSettingsStore(st => st.onlineDownloadFolder);
  const setOnlineDownloadFolder = useSettingsStore(st => st.setOnlineDownloadFolder);

  const spliceDirectEnabled = useSettingsStore(st => st.spliceDirectEnabled);
  const [activeSource, setActiveSource] = useState<SampleSource>(() => (useSettingsStore.getState().spliceDirectEnabled ? 'splice' : 'lotsofsounds'));
  const queryClient = useQueryClient();
  const [viewMode, setViewMode] = useState<'browse' | 'favorites'>('browse');
  const [favSourceFilter, setFavSourceFilter] = useState<'all' | SampleSource>('all');
  const [query, setQuery] = useState('');
  const [samples, setSamples] = useState<OnlineSampleItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadingPreviewId, setLoadingPreviewId] = useState<string | null>(null);
  const [downloadingIds, setDownloadingIds] = useState<Set<string>>(new Set());
  const [seedingId, setSeedingId] = useState<string | null>(null);
  const [batchImporting, setBatchImporting] = useState(false);

  // Local categories for one-click import target
  const [localCategories, setLocalCategories] = useState<Category[]>([]);
  const [importTargetOpen, setImportTargetOpen] = useState(false);
  const [customTagsInput, setCustomTagsInput] = useState('');

  // Preset saving state
  const [savingPreset, setSavingPreset] = useState(false);
  const [presetNameInput, setPresetNameInput] = useState('');
  const [historyOpen, setHistoryOpen] = useState(false);

  // Persisted cross-source favorites, presets, history, import defaults & imported map
  const favorites = useOnlineLibraryStore(st => st.favorites);
  const searchHistory = useOnlineLibraryStore(st => st.searchHistory);
  const filterPresets = useOnlineLibraryStore(st => st.filterPresets);
  const importDefaults = useOnlineLibraryStore(st => st.importDefaults);
  const importedMap = useOnlineLibraryStore(st => st.importedMap);
  const toggleFavorite = useOnlineLibraryStore(st => st.toggleFavorite);
  const removeFavorite = useOnlineLibraryStore(st => st.removeFavorite);
  const recordSearchHistory = useOnlineLibraryStore(st => st.recordSearchHistory);
  const removeSearchHistory = useOnlineLibraryStore(st => st.removeSearchHistory);
  const clearSearchHistory = useOnlineLibraryStore(st => st.clearSearchHistory);
  const saveFilterPreset = useOnlineLibraryStore(st => st.saveFilterPreset);
  const deleteFilterPreset = useOnlineLibraryStore(st => st.deleteFilterPreset);
  const setImportDefaults = useOnlineLibraryStore(st => st.setImportDefaults);
  const markImported = useOnlineLibraryStore(st => st.markImported);

  const stackLayers = useStacksStore(st => st.activeProject.layers);
  const stackTargetKey = useStacksStore(st => st.activeProject.targetKey);
  const stackLayerKeySet = useMemo(
    () => new Set(stackLayers.map(l => onlineSampleKey(l.sample.source, l.sample.id))),
    [stackLayers],
  );
  const favoriteKeySet = useMemo(
    () => new Set(favorites.map(f => f.key)),
    [favorites],
  );


  // Splice-specific state
  const [spliceStatus, setSpliceStatus] = useState<{ accepted: boolean; currentVersion: string; acceptedVersion: string | null } | null>(null);
  const [agreementOpen, setAgreementOpen] = useState(false);
  const [agreementBusy, setAgreementBusy] = useState(false);
  const [spliceType, setSpliceType] = useState<SpliceType>('');
  const [spliceSort, setSpliceSort] = useState<SpliceSort>('relevance');
  const [spliceOrder, setSpliceOrder] = useState<SpliceOrder>('DESC');
  const [spliceKey, setSpliceKey] = useState('');
  const [spliceChord, setSpliceChord] = useState<SpliceChord>('');
  const [selectedTagIds, setSelectedTagIds] = useState<string[]>([]);
  const [tagSummary, setTagSummary] = useState<TagSummaryItem[]>([]);
  const [randomSeed, setRandomSeed] = useState<string>(() => makeRandomSeed());
  const [suggestions, setSuggestions] = useState<Array<{ term: string; autocompleteUuid: string }>>([]);
  const [suggestOpen, setSuggestOpen] = useState(false);
  const [suggestIndex, setSuggestIndex] = useState(-1);
  const [bpmMinInput, setBpmMinInput] = useState('');
  const [bpmMaxInput, setBpmMaxInput] = useState('');
  const [waveforms, setWaveforms] = useState<Record<string, number[]>>({});
  const waveformsRef = useRef<Record<string, number[]>>({});
  // Online playback runs through the global PlayerBar (playerStore / Howl) — persists across view changes
  const currentOnlineKey = usePlayerStore(st => st.currentOnlineKey);
  const globalIsPlaying = usePlayerStore(st => st.isPlaying);
  const globalCurrentTime = usePlayerStore(st => st.currentTime);
  const globalDuration = usePlayerStore(st => st.duration);
  const isSplice = activeSource === 'splice';
  const isSpliceReady = spliceDirectEnabled && Boolean(spliceStatus?.accepted);

  const debouncedQuery = useDebounce(query, 420);
  const debouncedBpmMin = useDebounce(bpmMinInput, 480);
  const debouncedBpmMax = useDebounce(bpmMaxInput, 480);
  const bpmMin = /^\d{2,3}$/.test(debouncedBpmMin) ? Number(debouncedBpmMin) : undefined;
  const bpmMax = /^\d{2,3}$/.test(debouncedBpmMax) ? Number(debouncedBpmMax) : undefined;

  const hoverTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const requestSeqRef = useRef(0);
  const lastKeyRef = useRef('');
  const loadingRef = useRef(false);
  const loadingMoreRef = useRef(false);
  const resultsRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const prevCountRef = useRef(0);
  const requestedWavesRef = useRef<Set<string>>(new Set());
  const rootRef = useRef<HTMLDivElement>(null);
  const searchWrapRef = useRef<HTMLDivElement>(null);
  const suggestSeqRef = useRef(0);
  const doSearchRef = useRef<(q: string, pageNum?: number, sourceArg?: SampleSource, force?: boolean, seedOverride?: string, overrideFilters?: Partial<OnlineFilterSnapshot>) => Promise<void>>(async () => {});
  const handleLoadMoreRef = useRef<() => void>(() => {});
  const buildCurrentFilterSnapshot = useCallback((): OnlineFilterSnapshot => ({
    source: activeSource,
    query,
    spliceType,
    spliceSort,
    spliceOrder,
    spliceKey,
    spliceChord,
    bpmMin: bpmMinInput,
    bpmMax: bpmMaxInput,
    tagIds: selectedTagIds,
  }), [activeSource, query, spliceType, spliceSort, spliceOrder, spliceKey, spliceChord, bpmMinInput, bpmMaxInput, selectedTagIds]);

  // ===== Entrance choreography =====
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root || !motionEnabled()) return;
    const ctx = gsap.context(() => {
      gsap.fromTo('[data-online-enter]', { y: 14, opacity: 0 }, { y: 0, opacity: 1, duration: 0.45, stagger: 0.06, ease: MOTION_EASE.out, clearProps: 'transform,opacity' });
    }, root);
    return () => ctx.revert();
  }, []);

  // Agreement status + local categories on mount
  useEffect(() => {
    let cancelled = false;
    ipcClient.onlineChannelAgreementStatus('splice')
      .then((st) => { if (!cancelled) setSpliceStatus({ accepted: st.accepted, currentVersion: st.currentVersion, acceptedVersion: st.acceptedVersion }); })
      .catch(() => { if (!cancelled) setSpliceStatus({ accepted: false, currentVersion: SPLICE_AGREEMENT.version, acceptedVersion: null }); });
    ipcClient.getCategories()
      .then((cats) => { if (!cancelled && Array.isArray(cats)) setLocalCategories(cats); })
      .catch(() => { /* optional in non-electron previews */ });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    setCustomTagsInput(importDefaults.tagNames.join(', '));
  }, [importDefaults.tagNames]);

  // Unmount cleanup: clear hover timers only; online audio continues in bottom PlayerBar
  useEffect(() => {
    const timers = hoverTimersRef.current;
    return () => {
      timers.forEach(t => clearTimeout(t));
      timers.clear();
    };
  }, []);

  // ===== Search =====
  const runSearch = useCallback(async (
    searchQuery: string,
    pageNum: number = 1,
    sourceArg?: SampleSource,
    force: boolean = false,
    seedOverride?: string,
    overrideFilters?: Partial<OnlineFilterSnapshot>,
  ) => {
    const source = overrideFilters?.source ?? sourceArg ?? activeSource;
    if (source === 'splice' && !isSpliceReady) return;

    const effType = overrideFilters?.spliceType ?? spliceType;
    const effSort = (overrideFilters?.spliceSort as SpliceSort | undefined) ?? spliceSort;
    const effOrder = overrideFilters?.spliceOrder ?? spliceOrder;
    const effKey = overrideFilters?.spliceKey ?? spliceKey;
    const effChord = effKey ? (overrideFilters?.spliceChord ?? spliceChord) : '';
    const effTags = overrideFilters?.tagIds ?? selectedTagIds;
    const effBpmMinStr = overrideFilters?.bpmMin !== undefined ? overrideFilters.bpmMin : debouncedBpmMin;
    const effBpmMaxStr = overrideFilters?.bpmMax !== undefined ? overrideFilters.bpmMax : debouncedBpmMax;
    const effBpmMin = /^\d{2,3}$/.test(effBpmMinStr) ? Number(effBpmMinStr) : undefined;
    const effBpmMax = /^\d{2,3}$/.test(effBpmMaxStr) ? Number(effBpmMaxStr) : undefined;
    const effSeed = seedOverride ?? randomSeed;
    const key = source === 'splice'
      ? `${source}|${searchQuery}|${pageNum}|${effType}|${effSort}|${effOrder}|${effBpmMin ?? ''}|${effBpmMax ?? ''}|${effKey}|${effChord}|${effTags.join(',')}|${effSeed}`
      : `${source}|${searchQuery}|${pageNum}`;
    if (pageNum === 1 && !force && key === lastKeyRef.current) return;
    if (pageNum > 1 && loadingMoreRef.current) return;
    lastKeyRef.current = key;

    // 代次号仅由第 1 页搜索递增：翻页响应只跟随当前代次，绝不把正在进行的第 1 页搜索误判为过期
    const seq = pageNum === 1 ? ++requestSeqRef.current : requestSeqRef.current;
    if (pageNum === 1) {
      setLoading(true);
      prevCountRef.current = 0;
      loadingRef.current = true;
    } else {
      loadingMoreRef.current = true;
      setLoadingMore(true);
    }

    try {
      const result = await ipcClient.onlineSearch({
        source,
        query: searchQuery,
        page: pageNum,
        pageSize: source === 'splice' ? 30 : 20,
        freesoundApiKey: source === 'freesound' ? freesoundApiKey : undefined,
        pixabayApiKey: source === 'pixabay' ? pixabayApiKey : undefined,
        filter: source === 'snddev' ? searchQuery : undefined,
        ...(source === 'splice' ? {
          type: effType,
          sort: effSort || 'relevance',
          order: effOrder,
          tagIds: effTags,
          key: effKey || undefined,
          chordType: effKey ? effChord : undefined,
          randomSeed: effSeed,
          minBpm: effBpmMin,
          maxBpm: effBpmMax,
        } : {}),
      });
      // Stale response (user switched source / typed a new query) → drop
      if (seq !== requestSeqRef.current) return;

      if (pageNum === 1) {
        setSamples(result.samples);
        setTagSummary(prev => {
          const nextTags: TagSummaryItem[] = result.tagSummary ? [...result.tagSummary] : prev;
          const present = new Set(nextTags.map(t => t.uuid));
          for (const item of prev) {
            if (effTags.includes(item.uuid) && !present.has(item.uuid)) nextTags.push(item);
          }
          return nextTags;
        });
      } else {
        prevCountRef.current = samples.length;
        setSamples(prev => {
          const seen = new Set(prev.map(p => p.id));
          const appended = result.samples.filter(item => !seen.has(item.id));
          return [...prev, ...appended];
        });
      }
      setTotal(result.total);
      setPage(result.page);
      setHasMore(result.hasMore);
    } catch (err: unknown) {
      if (seq !== requestSeqRef.current) return;
      const message = String(errMessage(err) || t('onlineSample.searchFailed'));
      if (source === 'splice' && /协议/.test(message)) {
        setSpliceStatus(prev => ({ accepted: false, currentVersion: SPLICE_AGREEMENT.version, acceptedVersion: prev?.acceptedVersion ?? null }));
        setAgreementOpen(true);
      }
      feedback.toast.error(message);
      if (pageNum === 1) {
        setSamples([]);
        setTotal(0);
        setHasMore(false);
      }
    } finally {
      if (pageNum === 1) {
        loadingRef.current = false;
        if (seq === requestSeqRef.current) setLoading(false);
      } else {
        loadingMoreRef.current = false;
        setLoadingMore(false);
      }
    }
  }, [activeSource, isSpliceReady, spliceType, spliceSort, spliceOrder, spliceKey, spliceChord, selectedTagIds, randomSeed, debouncedBpmMin, debouncedBpmMax, freesoundApiKey, pixabayApiKey, samples.length, t]);

  doSearchRef.current = runSearch;

  const activateSource = useCallback((source: SampleSource) => {
    setViewMode('browse');
    requestSeqRef.current++;
    lastKeyRef.current = '';
    prevCountRef.current = 0;
    setActiveSource(source);
    setSamples([]);
    setTotal(0);
    setPage(1);
    setHasMore(false);
    setLoading(false);
    setLoadingMore(false);
    if (source === 'snddev') {
      // SND.dev has no search box — load categories immediately
      void runSearch('', 1, 'snddev', true);
    }
  }, [runSearch]);

  const handleSelectSource = useCallback((src: SampleSource) => {
    if (src === 'splice' && !spliceDirectEnabled) {
      // 实验性渠道默认关闭：允许切到 Splice 标签展示说明面板，但不弹协议
      if (viewMode === 'favorites') setViewMode('browse');
      if (src !== activeSource) activateSource(src);
      return;
    }
    // Agreement gate first: clicking the Splice tab while locked opens the terms
    if (src === 'splice' && !isSpliceReady) {
      setAgreementOpen(true);
      return;
    }
    if (viewMode === 'favorites') {
      setViewMode('browse');
      if (src === activeSource) return;
    }
    if (src === activeSource) return;
    activateSource(src);
  }, [activeSource, viewMode, spliceDirectEnabled, isSpliceReady, activateSource]);

  const applyFilterSnapshot = useCallback((snap: OnlineFilterSnapshot) => {
    if (snap.source === 'splice' && !spliceDirectEnabled) return;
    if (snap.source === 'splice' && !isSpliceReady) {
      setAgreementOpen(true);
      return;
    }
    const nextSeed = snap.spliceSort === 'random' ? makeRandomSeed() : randomSeed;
    setViewMode('browse');
    setSuggestOpen(false);
    setHistoryOpen(false);
    setActiveSource(snap.source);
    setQuery(snap.query);
    setSpliceType(snap.spliceType);
    setSpliceSort((snap.spliceSort as SpliceSort) || 'relevance');
    setSpliceOrder(snap.spliceOrder);
    setSpliceKey(snap.spliceKey);
    setSpliceChord(snap.spliceChord);
    setBpmMinInput(snap.bpmMin);
    setBpmMaxInput(snap.bpmMax);
    setSelectedTagIds(snap.tagIds);
    if (snap.spliceSort === 'random') setRandomSeed(nextSeed);
    recordSearchHistory(snap);
    void runSearch(snap.query, 1, snap.source, true, nextSeed, snap);
  }, [spliceDirectEnabled, isSpliceReady, randomSeed, recordSearchHistory, runSearch]);

  // Splice auto-search (debounced query + filters + initial load once accepted)
  useEffect(() => {
    if (activeSource !== 'splice' || !isSpliceReady) return;
    const timer = setTimeout(() => {
      void doSearchRef.current(debouncedQuery, 1, 'splice');
    }, 60);
    return () => clearTimeout(timer);
  }, [activeSource, isSpliceReady, debouncedQuery, spliceType, spliceSort, spliceOrder, spliceKey, spliceChord, selectedTagIds, randomSeed, bpmMin, bpmMax]);

  // Splice autocomplete suggestions (SoundsSearchAutocomplete, 220ms debounce, request sequence guard)
  useEffect(() => {
    if (!isSplice || !isSpliceReady || !suggestOpen) return;
    const term = query.trim();
    if (!term) { setSuggestions([]); return; }
    const seq = ++suggestSeqRef.current;
    const timer = setTimeout(() => {
      ipcClient.onlineSpliceAutocomplete(term)
        .then(items => {
          if (seq !== suggestSeqRef.current) return;
          setSuggestions(items || []);
          setSuggestIndex(-1);
        })
        .catch(() => { /* suggestions are optional, never block search */ });
    }, 220);
    return () => clearTimeout(timer);
  }, [query, isSplice, isSpliceReady, suggestOpen]);

  // Close suggestion/history popup on outside click
  useEffect(() => {
    if (!suggestOpen && !historyOpen) return;
    const onDocDown = (e: MouseEvent) => {
      if (searchWrapRef.current && !searchWrapRef.current.contains(e.target as Node)) {
        setSuggestOpen(false);
        setHistoryOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocDown);
    return () => document.removeEventListener('mousedown', onDocDown);
  }, [suggestOpen, historyOpen]);

  const applySuggestion = useCallback((term: string) => {
    setQuery(term);
    setSuggestOpen(false);
    setHistoryOpen(false);
    setSuggestions([]);
    setSuggestIndex(-1);
    recordSearchHistory({ ...buildCurrentFilterSnapshot(), query: term });
    void runSearch(term, 1, 'splice', true);
  }, [runSearch, recordSearchHistory, buildCurrentFilterSnapshot]);

  const handleSearch = useCallback(() => {
    setSuggestOpen(false);
    setHistoryOpen(false);
    const nextSeed = isSplice && spliceSort === 'random' ? makeRandomSeed() : undefined;
    if (nextSeed) setRandomSeed(nextSeed);
    recordSearchHistory(buildCurrentFilterSnapshot());
    void runSearch(query, 1, activeSource, true, nextSeed);
  }, [query, activeSource, runSearch, isSplice, spliceSort, recordSearchHistory, buildCurrentFilterSnapshot]);

  const handleSearchKeyDown = useCallback((e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!isSplice || !suggestOpen || suggestions.length === 0) {
      if (e.key === 'Enter') { e.preventDefault(); handleSearch(); }
      if (e.key === 'Escape') setSuggestOpen(false);
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      const next = Math.min(suggestIndex + 1, suggestions.length - 1);
      setSuggestIndex(next);
      setQuery(suggestions[next].term);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      const next = suggestIndex <= 0 ? -1 : suggestIndex - 1;
      setSuggestIndex(next);
      if (next >= 0) setQuery(suggestions[next].term);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (suggestIndex >= 0 && suggestions[suggestIndex]) applySuggestion(suggestions[suggestIndex].term);
      else handleSearch();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setSuggestOpen(false);
    }
  }, [isSplice, suggestOpen, suggestions, suggestIndex, applySuggestion, handleSearch]);

  const toggleTagFilter = useCallback((uuid: string) => {
    setSelectedTagIds(prev => (prev.includes(uuid) ? prev.filter(id => id !== uuid) : [...prev, uuid]));
  }, []);

  const handleLoadMore = useCallback(() => {
    if (!hasMore || loadingRef.current || loadingMoreRef.current) return;
    void runSearch(query, page + 1, activeSource, true);
  }, [hasMore, loading, query, page, activeSource, runSearch]);
  handleLoadMoreRef.current = handleLoadMore;

  // Infinite scroll sentinel
  useEffect(() => {
    const node = sentinelRef.current;
    if (!node || !hasMore || loading || loadingMore) return;
    if (typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some(e => e.isIntersecting)) handleLoadMoreRef.current();
    }, { root: resultsRef.current, rootMargin: '320px 0px' });
    observer.observe(node);
    return () => observer.disconnect();
  }, [hasMore, loading, loadingMore, samples.length]);

  // Stagger new cards in with GSAP
  useEffect(() => {
    const root = listRef.current;
    if (!root || !motionEnabled()) return;
    const cards = Array.from(root.querySelectorAll('[data-sample-card]'));
    const start = Math.min(prevCountRef.current, cards.length);
    const targets = cards.slice(start === cards.length && samples.length > 0 && prevCountRef.current === 0 ? 0 : start);
    if (targets.length > 0) {
      gsap.fromTo(
        targets,
        { y: 18, opacity: 0, scale: 0.985 },
        { y: 0, opacity: 1, scale: 1, duration: 0.42, stagger: 0.022, ease: MOTION_EASE.out, clearProps: 'transform,opacity', overwrite: 'auto' },
      );
    }
  }, [samples]);

  // Concurrent Splice waveform loading (8 parallel workers, deduped via ref, never cancelled by sibling completions)
  useEffect(() => {
    if (activeSource !== 'splice' || !isSpliceReady) return;
    const pending = samples
      .filter(item => item.source === 'splice' && item.extras?.waveformUrl && !waveformsRef.current[item.id] && !requestedWavesRef.current.has(item.id))
      .slice(0, 40);
    if (pending.length === 0) return;
    pending.forEach(item => requestedWavesRef.current.add(item.id));

    let cursor = 0;
    const worker = async () => {
      while (cursor < pending.length) {
        const item = pending[cursor++];
        const url = item.extras?.waveformUrl;
        if (!url) continue;
        try {
          const data = await ipcClient.onlineSpliceWaveform(url);
          if (Array.isArray(data) && data.length > 0) {
            waveformsRef.current[item.id] = data;
            setWaveforms(prev => ({ ...prev, [item.id]: data }));
          } else {
            requestedWavesRef.current.delete(item.id);
          }
        } catch {
          requestedWavesRef.current.delete(item.id);
        }
      }
    };
    const workers = Array.from({ length: Math.min(8, pending.length) }, () => worker());
    void Promise.all(workers);
  }, [samples, activeSource, isSpliceReady]);
  // ===== Preview playback via global PlayerBar =====
  const getHeadersForSample = useCallback((sample: OnlineSampleItem): Record<string, string> | undefined => {
    if (sample.source === 'freesound' && freesoundApiKey) return { Authorization: `Token ${freesoundApiKey}` };
    return undefined;
  }, [freesoundApiKey]);

  const stacksEngineState = useStacksEngineState();

  const handlePreview = useCallback(async (sample: OnlineSampleItem) => {
    if (loadingPreviewId === sample.id) return;
    // Stack 正在播放且开启同步试听：外部 Loop 自动对齐当前 BPM / 拍点 / 调性叠进来听
    if (stacksEngine.isPlaying() && getStacksSyncedPreviewEnabled()) {
      if (stacksEngine.getSnapshot().syncedPreview?.id === sample.id) {
        stacksEngine.stopSyncedPreview();
        return;
      }
      setLoadingPreviewId(sample.id);
      try {
        const ok = await stacksEngine.playSyncedPreview(sample);
        if (ok) return;
      } catch (err: unknown) {
        feedback.toast.warning(t('onlineBrowser.syncPreviewFallback', { message: errMessage(err) || t('onlineBrowser.syncPreviewFailed') }));
      } finally {
        setLoadingPreviewId(null);
      }
    }
    stacksEngine.stopSyncedPreview();
    window.dispatchEvent(new CustomEvent('samplerhub:pause-stacks'));
    const store = usePlayerStore.getState();
    if (currentOnlineKey === sample.id) {
      if (store.isPlaying) store.pause(); else store.resume();
      return;
    }
    if (!sample.previewUrl) {
      feedback.toast.warning(t('onlineSample.noPreview', '该采样暂无试听'));
      return;
    }
    setLoadingPreviewId(sample.id);
    try {
      const { previewUrl } = await ipcClient.onlineCachePreview(sample.previewUrl, sample.source, sample.name);
      usePlayerStore.getState().playExternal({
        key: sample.id,
        url: previewUrl,
        fileName: sample.name,
        source: sample.source,
      });
      // Pre-stage local audio file for instant drag-to-DAW right after play
      void prepareOnlineDrag({
        id: sample.id,
        name: sample.name,
        previewUrl: sample.previewUrl,
        downloadUrl: sample.downloadUrl,
        source: sample.source,
      }, getHeadersForSample(sample));
    } catch (err: unknown) {
      feedback.toast.error(errMessage(err) || t('onlineSample.previewFailed'));
    } finally {
      setLoadingPreviewId(null);
    }
  }, [currentOnlineKey, loadingPreviewId, getHeadersForSample, t]);

  const handleSeek = useCallback((sampleId: string, e: React.MouseEvent<HTMLElement>) => {
    if (currentOnlineKey !== sampleId) return;
    const dur = usePlayerStore.getState().duration;
    if (!dur || dur <= 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    usePlayerStore.getState().seek(ratio * dur);
  }, [currentOnlineKey]);

  // Start native OS file drag of prepared local audio into DAW
  const handleOnlineCardDragStart = useCallback((e: React.DragEvent, sample: OnlineSampleItem) => {
    e.preventDefault();
    e.stopPropagation();
    if ((e.target as HTMLElement).closest('button')) return;
    if (getOnlineSamplePitch(sample.id) !== 0) {
      startSmartOnlineDrag(sample, () => getOnlineDragToken(sample.id));
      return;
    }
    const token = getOnlineDragToken(sample.id);
    if (token) {
      ipcClient.startPreparedDrag(token);
      return;
    }
    void prepareOnlineDrag({
      id: sample.id,
      name: sample.name,
      previewUrl: sample.previewUrl,
      downloadUrl: sample.downloadUrl,
      source: sample.source,
    }, getHeadersForSample(sample));
    feedback.toast.info(t('onlineSample.dragPreparing', '正在准备可拖入 DAW 的音频文件，请 1 秒后再次拖动'));
  }, [getHeadersForSample, t]);

  const handleCardPointerDown = useCallback((e: React.PointerEvent, sample: OnlineSampleItem) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest('button')) return;
    const semis = getOnlineSamplePitch(sample.id);
    if (semis !== 0) {
      void preparePitchedDragToken(buildOnlinePitchDescriptor(sample), semis);
      return;
    }
    void prepareOnlineDrag({
      id: sample.id,
      name: sample.name,
      previewUrl: sample.previewUrl,
      downloadUrl: sample.downloadUrl,
      source: sample.source,
    }, getHeadersForSample(sample));
  }, [getHeadersForSample]);

  const handleCardMouseEnter = useCallback((sample: OnlineSampleItem) => {
    if (isSplice && !isSpliceReady) return;
    const prev = hoverTimersRef.current.get(sample.id);
    if (prev) clearTimeout(prev);
    const timer = setTimeout(() => {
      void prepareOnlineDrag({
        id: sample.id,
        name: sample.name,
        previewUrl: sample.previewUrl,
        downloadUrl: sample.downloadUrl,
        source: sample.source,
      }, getHeadersForSample(sample));
    }, 200);
    hoverTimersRef.current.set(sample.id, timer);
  }, [getHeadersForSample, isSplice, isSpliceReady]);

  const handleCardMouseLeave = useCallback((sampleId: string) => {
    const timer = hoverTimersRef.current.get(sampleId);
    if (timer) { clearTimeout(timer); hoverTimersRef.current.delete(sampleId); }
  }, []);

  // Background prefetch of drag-ready files for top visible cards so first drag works immediately
  useEffect(() => {
    if (isSplice && !isSpliceReady) return;
    const topItems = samples.slice(0, 8);
    if (topItems.length === 0) return;
    let cancelled = false;
    const worker = async (items: OnlineSampleItem[]) => {
      for (const item of items) {
        if (cancelled) return;
        await prepareOnlineDrag({
          id: item.id,
          name: item.name,
          previewUrl: item.previewUrl,
          downloadUrl: item.downloadUrl,
          source: item.source,
        }, getHeadersForSample(item));
      }
    };
    const chunk = 3;
    void Promise.all(Array.from({ length: chunk }, (_, k) => worker(topItems.filter((_, i) => i % chunk === k))));
    return () => { cancelled = true; };
  }, [samples, activeSource, isSplice, isSpliceReady, getHeadersForSample]);

  const handleDownload = useCallback(async (sample: OnlineSampleItem, silent = false) => {
    if (!sample.downloadUrl) {
      if (!silent) feedback.toast.warning(t('onlineSample.noDownload'));
      return false;
    }
    setDownloadingIds(prev => new Set(prev).add(sample.id));
    try {
      const rawName = (sample.extras?.filename || sample.name || 'sample').replace(/\.(mp3|wav|flac|ogg|m4a)$/i, '');
      const ext = sample.source === 'splice' ? '.wav'
        : sample.previewUrl.includes('.wav') ? '.wav'
          : sample.previewUrl.includes('.ogg') ? '.ogg' : '.mp3';
      const safeBase = rawName.replace(/[^a-zA-Z0-9\u4e00-\u9fff_-]/g, '_').slice(0, 80) || 'sample';
      const fileName = `${safeBase}${ext}`;

      const headers: Record<string, string> = {};
      if (sample.source === 'freesound' && freesoundApiKey) {
        headers['Authorization'] = `Token ${freesoundApiKey}`;
      }

      const result = await ipcClient.onlineDownload(
        sample.downloadUrl,
        fileName,
        Object.keys(headers).length > 0 ? headers : undefined,
        onlineDownloadFolder || undefined,
        sample.source,
        {
          categoryId: importDefaults.categoryId,
          tagNames: importDefaults.tagNames,
          markFavorite: importDefaults.markFavorite,
          dedup: true,
        },
      );

      markImported(sample.source, sample.id, {
        path: result.path,
        sampleId: result.sampleId,
        deduplicated: result.deduplicated,
      });

      void queryClient.invalidateQueries({ queryKey: ['samples'] });
      void queryClient.invalidateQueries({ queryKey: ['categories'] });
      void queryClient.invalidateQueries({ queryKey: ['tags'] });
      void queryClient.invalidateQueries({ queryKey: ['folderTree'] });

      if (!silent) {
        const savedName = (result.path || fileName).split(/[\\/]/).pop() || fileName;
        const catLabel = importDefaults.categoryId
          ? localCategories.find(c => c.id === importDefaults.categoryId)?.name
          : undefined;
        const formatLabel = result.format === 'wav16' ? ' · 16-bit WAV' : '';
        if (result.deduplicated) {
          feedback.toast.info(
            <div>
              <div>{t('onlineBrowser.dupInLibrary')}{catLabel ? t('onlineBrowser.dupSyncedCat', { name: catLabel }) : ''}</div>
              <div className={sInline.c1} data-ui={uiClassTokens([s, sInline], (sInline.c1))}>{savedName}</div>
            </div>,
          );
        } else {
          feedback.toast.success(
            <div>
              <div>{t('onlineSample.downloadSuccess', { file: savedName })}{formatLabel}{catLabel ? ` → ${catLabel}` : ''}</div>
              <div className={sInline.c1} data-ui={uiClassTokens([s, sInline], (sInline.c1))}>{t('onlineBrowser.savedTo', { dir: result.saveDir })}</div>
            </div>,
          );
        }
      }
      return true;
    } catch (err: unknown) {
      if (!silent) feedback.toast.error(errMessage(err) || t('onlineSample.downloadFailed'));
      return false;
    } finally {
      setDownloadingIds(prev => {
        const next = new Set(prev);
        next.delete(sample.id);
        return next;
      });
    }
  }, [freesoundApiKey, onlineDownloadFolder, importDefaults, localCategories, markImported, queryClient, t]);

  const handleSeedStackFromSample = useCallback(async (sample: OnlineSampleItem) => {
    if (seedingId) return;
    if (!isValidSeedLoop(sample as never)) {
      feedback.toast.info(t('onlineBrowser.seedNeedsLoop'));
      return;
    }
    setSeedingId(sample.id);
    const toastId = feedback.toast.loading(t('onlineBrowser.seedingToast', { name: sample.name }));
    try {
      const gen = await generateStackFromSeed(sample as never, { channels: 'auto' });
      useStacksStore.getState().replaceGeneratedLayers(gen);
      stacksEngine.stop();
      stacksEngine.play();
      feedback.toast.success(t('onlineBrowser.seededToast', { count: gen.layers.length, bpm: gen.bpm, key: gen.targetKey }), {
        id: toastId,
        action: { label: t('onlineBrowser.openStacks'), onClick: () => requestOpenStacksPage() },
      });
      requestOpenStacksPage();
    } catch (err: unknown) {
      feedback.toast.error(errMessage(err) || t('onlineBrowser.seedFailed'), { id: toastId });
    } finally {
      setSeedingId(null);
    }
  }, [seedingId]);

  const handleAddSampleToStacks = useCallback((sample: OnlineSampleItem) => {
    const res = addOnlineSampleToStacks(sample as never);
    if (res.ok) {
      feedback.toast.success(
        stacksEngineState.playing ? t('onlineBrowser.stackedNow') : t('onlineBrowser.stackedAdded', { name: sample.name }),
        { action: { label: t('onlineBrowser.viewStacks'), onClick: () => requestOpenStacksPage() } },
      );
    }
  }, [stacksEngineState.playing]);

  const [sendingToDeviceId, setSendingToDeviceId] = useState<string | null>(null);

  const handleSendSampleToDevice = useCallback(async (sample: OnlineSampleItem, menuKey: string) => {
    if (sendingToDeviceId) return;
    const isPad = menuKey.startsWith('pad:');
    const targetLabel = isPad ? t('onlineBrowser.pad') : t('onlineBrowser.sequencer');
    setSendingToDeviceId(sample.id);
    const toastId = feedback.toast.loading(t('onlineBrowser.preparingTarget', { target: targetLabel }), { description: sample.name });
    try {
      // 预览音频持久化到本地应用音频目录（不依赖 20 分钟内存预览缓存）
      const filePath = await persistOnlineSampleAudio(sample);
      const payload: AssignSamplePayload = {
        filePath,
        sampleName: stripAudioExt(sample.name),
        roleHint: sample.tags?.[0] || sample.name,
      };
      if (isPad && menuKey !== 'pad:auto') {
        const idx = Number(menuKey.slice('pad:'.length));
        if (Number.isInteger(idx) && idx >= 0) payload.padIndex = idx;
      }
      if (!isPad && menuKey.startsWith('seq:role:')) {
        payload.roleHint = menuKey.slice('seq:role:'.length);
      }
      const ok = await sendMusicBridge(isPad ? 'pad' : 'sequencer', 'assignSample', payload);
      if (ok) {
        feedback.toast.success(t('onlineBrowser.sentTarget', { target: targetLabel }), { id: toastId, description: t('onlineBrowser.sentTargetDesc', { name: payload.sampleName }) });
      } else {
        feedback.toast.error(t('onlineBrowser.sendTargetFailed', { target: targetLabel }), { id: toastId });
      }
    } catch (err) {
      feedback.toast.error(t('onlineBrowser.prepSampleFailed'), { id: toastId, description: (err as Error)?.message?.slice(0, 100) || t('onlineBrowser.netOrChannelError') });
    } finally {
      setSendingToDeviceId(null);
    }
  }, [sendingToDeviceId]);

  const buildSendDeviceMenu = useCallback((): MenuProps['items'] => {
    const padSlots = getPersistedPadSlots();
    return [
      { key: 'grp-pad', label: t('onlineBrowser.sendPadGroup'), type: 'group' },
      { key: 'pad:auto', label: t('onlineBrowser.padAuto') },
      ...padSlots.map((slot, idx) => ({ key: `pad:${idx}`, label: slot.label })),
      { type: 'divider' },
      { key: 'grp-seq', label: t('onlineBrowser.sendSeqGroup'), type: 'group' },
      { key: 'seq:auto', label: t('onlineBrowser.seqAuto') },
      { key: 'seq:role:kick', label: t('onlineBrowser.seqKick') },
      { key: 'seq:role:snare', label: t('onlineBrowser.seqSnare') },
      { key: 'seq:role:hat', label: t('onlineBrowser.seqHat') },
      { key: 'seq:role:perc', label: t('onlineBrowser.seqPerc') },
    ];
  }, [t]);

  const visibleFavorites = useMemo(() => {
    if (favSourceFilter === 'all') return favorites;
    return favorites.filter(f => f.sample.source === favSourceFilter);
  }, [favorites, favSourceFilter]);

  const handleBatchImportFavorites = useCallback(async () => {
    const targets = visibleFavorites.filter(f => f.sample.downloadUrl && !importedMap[f.key]);
    if (targets.length === 0) {
      feedback.toast.info(t('onlineBrowser.favsAllImported'));
      return;
    }
    setBatchImporting(true);
    let okCount = 0;
    for (const item of targets) {
      const ok = await handleDownload(item.sample, true);
      if (ok) okCount++;
    }
    setBatchImporting(false);
    feedback.toast.success(t('onlineBrowser.batchImportDone', { ok: okCount, total: targets.length }));
  }, [visibleFavorites, importedMap, handleDownload]);

  const handleSaveCurrentPreset = useCallback(() => {
    const snap = buildCurrentFilterSnapshot();
    const preset = saveFilterPreset(presetNameInput || buildFilterSummaryLabel(snap), snap);
    setSavingPreset(false);
    setPresetNameInput('');
    feedback.toast.success(t('onlineBrowser.presetSaved', { name: preset.name }));
  }, [buildCurrentFilterSnapshot, presetNameInput, saveFilterPreset]);

  const displaySamples = viewMode === 'favorites' ? visibleFavorites.map(f => f.sample) : samples;
  const activeImportCatName = importDefaults.categoryId
    ? localCategories.find(c => c.id === importDefaults.categoryId)?.name
    : undefined;

  // ===== Agreement handlers =====
  const handleAgreementAccept = useCallback(async () => {
    setAgreementBusy(true);
    try {
      const st = await ipcClient.onlineAcceptChannelAgreement('splice', SPLICE_AGREEMENT.version);
      setSpliceStatus({ accepted: st.accepted, currentVersion: st.currentVersion, acceptedVersion: st.acceptedVersion });
      setAgreementOpen(false);
      feedback.toast.success(t('onlineSample.agreementAccepted', '已同意协议，Splice 渠道已启用'));
      activateSource('splice');
    } catch (err: unknown) {
      feedback.toast.error(errMessage(err) || t('onlineBrowser.enableFailed'));
    } finally {
      setAgreementBusy(false);
    }
  }, [activateSource, t]);

  const handleAgreementDecline = useCallback(() => {
    if (agreementBusy) return;
    setAgreementOpen(false);
    feedback.toast.message(t('onlineSample.agreementDeclined', '未同意协议，无法使用 Splice 渠道'));
  }, [agreementBusy, t]);

  const formatDuration = (d: number) => {
    if (!d || d <= 0) return '--';
    if (d < 60) return `${d.toFixed(1)}s`;
    const m = Math.floor(d / 60);
    const sec = Math.floor(d % 60);
    return `${m}:${sec.toString().padStart(2, '0')}`;
  };

  const formatCount = (count?: string) => {
    if (!count) return '';
    const n = parseInt(count, 10);
    if (!Number.isFinite(n)) return '';
    if (n >= 1000000) return `${(n / 1000000).toFixed(1)}M`;
    if (n >= 1000) return `${(n / 1000).toFixed(1)}K`;
    return String(n);
  };

  const getSourceBadge = (source: string): React.ReactNode => SOURCE_CONFIG.find(cfg => cfg.key === source)?.icon || CHANNEL_ICONS.lotsofsounds;

  const getProgressPercent = (sampleId: string, fallbackDuration = 0) => {
    if (currentOnlineKey !== sampleId) return 0;
    const dur = globalDuration > 0 ? globalDuration : fallbackDuration;
    return dur > 0 ? Math.min(100, (globalCurrentTime / dur) * 100) : 0;
  };


  return (
    <div className={`${s.container} ui-online`} ref={rootRef} data-ui={uiClassTokens([s, sInline], (`${s.container} ui-online`))}>
      {/* Header */}
      <div className={s.header} data-online-enter data-ui={uiClassTokens([s, sInline], (s.header))}>
        <div className={s.headerLeft} data-ui={uiClassTokens([s, sInline], (s.headerLeft))}>
          <span className={s.headerTitle} data-ui={uiClassTokens([s, sInline], (s.headerTitle))}>{t('onlineSample.title', '在线采样')}</span>
        </div>
        <div className={s.headerRight} data-ui={uiClassTokens([s, sInline], (s.headerRight))}>
          {(!isSplice || isSpliceReady) && (
            <Popover
              open={importTargetOpen}
              onOpenChange={setImportTargetOpen}
              trigger="click"
              placement="bottomRight"
              content={
                <div className={s.importPopover}>
                  <div className={s.importPopoverField}>
                    <span>{t('onlineBrowser.importCategoryLabel')}</span>
                    <NiceSelect
                      size="md"
                      value={importDefaults.categoryId ? String(importDefaults.categoryId) : ''}
                      onChange={(val) => setImportDefaults({ categoryId: val ? Number(val) : null })}
                      options={[
                        { value: '', label: t('onlineBrowser.importCatAuto') },
                        ...localCategories.map(c => ({ value: String(c.id), label: c.name })),
                      ]}
                      aria-label="default import category"
                      menuWidth={240}
                    />
                  </div>
                  <div className={s.importPopoverField}>
                    <span>{t('onlineBrowser.importTagsLabel')}</span>
                    <Input
                      size="small"
                      value={customTagsInput}
                      onChange={(e) => setCustomTagsInput(e.target.value)}
                      onBlur={() => setImportDefaults({ tagNames: customTagsInput.split(/[,，]+/).map(x => x.trim()).filter(Boolean) })}
                      onPressEnter={() => {
                        setImportDefaults({ tagNames: customTagsInput.split(/[,，]+/).map(x => x.trim()).filter(Boolean) });
                        feedback.toast.success(t('onlineBrowser.importTagsUpdated'));
                      }}
                      placeholder={t('onlineBrowser.importTagsPlaceholder')}
                    />
                  </div>
                  <div className={s.importPopoverRow}>
                    <span>{t('onlineBrowser.importFavLabel')}</span>
                    <Switch
                      size="small"
                      checked={importDefaults.markFavorite}
                      onChange={(checked) => setImportDefaults({ markFavorite: checked })}
                    />
                  </div>
                  <div className={s.importPopoverHint} data-ui={uiClassTokens([s, sInline], (s.importPopoverHint))}>
                    {t('onlineBrowser.importHint')}
                  </div>
                </div>
              }
            >
              <button
                type="button"
                className={`${s.importTargetBtn} ${(activeImportCatName || importDefaults.tagNames.length > 0 || importDefaults.markFavorite) ? s.importTargetBtnActive : ''}`}
                title={t('onlineBrowser.importBtnTitle')}
                data-testid="online-import-target-btn"
                data-ui={uiClassTokens([s, sInline], (`${s.importTargetBtn} ${(activeImportCatName || importDefaults.tagNames.length > 0 || importDefaults.markFavorite) ? s.importTargetBtnActive : ''}`))}
              >
                <TagsOutlined />
                <span>
                  {activeImportCatName ? t('onlineBrowser.importWithCat', { name: activeImportCatName }) : t('onlineBrowser.importTarget')}
                  {importDefaults.tagNames.length > 0 ? ` +${importDefaults.tagNames.length}` : ''}
                </span>
              </button>
            </Popover>
          )}
          {(!isSplice || isSpliceReady) && (
            <div className={s.downloadPathBar} data-ui={uiClassTokens([s, sInline], (s.downloadPathBar))}>
              <span className={s.downloadPathLabel} data-ui={uiClassTokens([s, sInline], (s.downloadPathLabel))}><FolderOpenOutlined /> {t('onlineBrowser.downloadDir')}</span>
              <span className={s.downloadPathValue} title={onlineDownloadFolder || t('onlineBrowser.defaultWatchTitle')} data-ui={uiClassTokens([s, sInline], (s.downloadPathValue))}>
                {onlineDownloadFolder || t('onlineBrowser.defaultWatchFolder')}
              </span>
              <button
                type="button"
                className={s.downloadPathBtn}
                onClick={async () => {
                  try {
                    const result = await ipcClient.selectOnlineDownloadFolder();
                    setOnlineDownloadFolder(result.folder);
                    feedback.toast.success(t('onlineBrowser.downloadDirSet', { folder: result.folder }));
                  } catch { /* user cancelled */ }
                }}
               data-ui={uiClassTokens([s, sInline], (s.downloadPathBtn))}>
                {t('onlineBrowser.change')}
              </button>
              {onlineDownloadFolder && (
                <button type="button" className={s.downloadPathBtn} onClick={() => { setOnlineDownloadFolder(''); feedback.toast.success(t('onlineBrowser.downloadDirReset')); }} title={t('onlineBrowser.restoreDefault')} data-ui={uiClassTokens([s, sInline], (s.downloadPathBtn))}>
                  {t('onlineBrowser.default')}
                </button>
              )}
            </div>
          )}
          {isSplice && (
            <button type="button" className={s.agreementLink} onClick={() => setAgreementOpen(true)} data-ui={uiClassTokens([s, sInline], (s.agreementLink))}>
              <SafetyCertificateOutlined /> {t('onlineSample.viewAgreement', '查看协议')}
            </button>
          )}
        </div>
      </div>

      {/* Source Tabs + Cross-source Favorites */}
      <div className={s.sourceTabsRow} data-online-enter data-ui={uiClassTokens([s, sInline], (s.sourceTabsRow))}>
        <div className={`${s.sourceTabs} ui-tabs`} role="tablist" aria-label={t('onlineSample.title', '在线采样')} data-ui={uiClassTokens([s, sInline], (`${s.sourceTabs} ui-tabs`))}>
          {SOURCE_CONFIG.map(src => {
            const isActive = viewMode === 'browse' && activeSource === src.key;
            return (
              <button
                key={src.key}
                role="tab"
                aria-selected={isActive}
                onClick={() => handleSelectSource(src.key)}
                className={`${s.sourceTab} ui-tabs__item ${src.key === 'splice' ? s.sourceTabSplice : ''} ${isActive ? `${s.sourceTabActive} ui-tabs__item--active` : ''}`}
                data-source-tab={src.key}
               data-ui={uiClassTokens([s, sInline], (`${s.sourceTab} ui-tabs__item ${src.key === 'splice' ? s.sourceTabSplice : ''} ${isActive ? `${s.sourceTabActive} ui-tabs__item--active` : ''}`))}>
                <span className={s.channelTabIcon} style={{ color: src.color }} data-ui={uiClassTokens([s, sInline], (s.channelTabIcon))}>{src.icon}</span>
                <span>{src.label}</span>
                {src.key === 'splice' && !spliceDirectEnabled && (
                  <span className={s.lockBadge} data-ui={uiClassTokens([s, sInline], (s.lockBadge))}>{t('onlineSample.experimentalBadge', '实验性')}</span>
                )}
                {src.key === 'splice' && spliceDirectEnabled && !isSpliceReady && spliceStatus !== null && (
                  <span className={s.lockBadge} data-ui={uiClassTokens([s, sInline], (s.lockBadge))}>{t('onlineSample.agreementLocked', '需同意协议')}</span>
                )}
                {src.key === 'splice' && isSpliceReady && <span className={s.spliceBadge} data-ui={uiClassTokens([s, sInline], (s.spliceBadge))}>PRO</span>}
                {src.needKey && src.keyName === 'freesound' && !freesoundApiKey && <span className={s.keyBadge} data-ui={uiClassTokens([s, sInline], (s.keyBadge))}>KEY</span>}
                {src.needKey && src.keyName === 'pixabay' && !pixabayApiKey && <span className={s.keyBadge} data-ui={uiClassTokens([s, sInline], (s.keyBadge))}>KEY</span>}
              </button>
            );
          })}
        </div>
        <button
          type="button"
          className={`${s.favoritesTabBtn} ${viewMode === 'favorites' ? s.favoritesTabBtnActive : ''}`}
          onClick={() => setViewMode(prev => prev === 'favorites' ? 'browse' : 'favorites')}
          data-testid="online-favorites-tab"
          data-ui={uiClassTokens([s, sInline], (`${s.favoritesTabBtn} ${viewMode === 'favorites' ? s.favoritesTabBtnActive : ''}`))}
        >
          {viewMode === 'favorites' ? <HeartFilled /> : <HeartOutlined />}
          <span>{t('onlineBrowser.favorites')}</span>
          <span className={s.favCountBadge}>{favorites.length}</span>
        </button>
      </div>

      {/* Favorites Filter & Batch Import Bar */}
      {viewMode === 'favorites' && (
        <div className={s.favoritesBar} data-online-enter data-ui={uiClassTokens([s, sInline], (s.favoritesBar))}>
          <div className={s.favoritesBarLeft} data-ui={uiClassTokens([s, sInline], (s.favoritesBarLeft))}>
            <div className={s.chipGroup} role="group" data-ui={uiClassTokens([s, sInline], (s.chipGroup))}>
              <button
                type="button"
                className={`${s.chip} ${favSourceFilter === 'all' ? s.chipActive : ''}`}
                onClick={() => setFavSourceFilter('all')}
                data-ui={uiClassTokens([s, sInline], (`${s.chip} ${favSourceFilter === 'all' ? s.chipActive : ''}`))}
              >
                {t('onlineBrowser.allCount', { count: favorites.length })}
              </button>
              {SOURCE_CONFIG.map(src => {
                const count = favorites.filter(f => f.sample.source === src.key).length;
                if (count === 0) return null;
                return (
                  <button
                    key={src.key}
                    type="button"
                    className={`${s.chip} ${favSourceFilter === src.key ? s.chipActive : ''}`}
                    onClick={() => setFavSourceFilter(src.key)}
                    data-ui={uiClassTokens([s, sInline], (`${s.chip} ${favSourceFilter === src.key ? s.chipActive : ''}`))}
                  >
                    {src.label} ({count})
                  </button>
                );
              })}
            </div>
          </div>
          <button
            type="button"
            className={s.favoritesBatchBtn}
            disabled={batchImporting || visibleFavorites.filter(f => f.sample.downloadUrl && !importedMap[f.key]).length === 0}
            onClick={() => void handleBatchImportFavorites()}
            data-testid="online-batch-import-btn"
            data-ui={uiClassTokens([s, sInline], (s.favoritesBatchBtn))}
          >
            {batchImporting ? <InlineLoader size="small" /> : <DownloadOutlined />}
            <span>{t('onlineBrowser.batchImportBtn')}</span>
          </button>
        </div>
      )}

      {/* Saved Filter Presets Strip */}
      {viewMode === 'browse' && (
        <div className={s.presetStrip} data-online-enter data-testid="online-preset-strip" data-ui={uiClassTokens([s, sInline], (s.presetStrip))}>
          <span className={s.presetLabel} data-ui={uiClassTokens([s, sInline], (s.presetLabel))}>{t('onlineBrowser.commonPresets')}</span>
          {filterPresets.map(preset => (
            <span key={preset.id} className={s.presetChip} onClick={() => applyFilterSnapshot(preset.filters)} role="button" tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter') applyFilterSnapshot(preset.filters); }} data-ui={uiClassTokens([s, sInline], (s.presetChip))}>
              <span>{preset.name}</span>
              <button
                type="button"
                className={s.presetChipDelete}
                aria-label={t('onlineBrowser.deletePresetAria', { name: preset.name })}
                onClick={(e) => {
                  e.stopPropagation();
                  deleteFilterPreset(preset.id);
                }}
              >
                <CloseOutlined />
              </button>
            </span>
          ))}
          {savingPreset ? (
            <div className={s.presetSaveBox}>
              <input
                className={s.presetSaveInput}
                value={presetNameInput}
                onChange={(e) => setPresetNameInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleSaveCurrentPreset();
                  if (e.key === 'Escape') { setSavingPreset(false); setPresetNameInput(''); }
                }}
                placeholder={buildFilterSummaryLabel(buildCurrentFilterSnapshot())}
                autoFocus
              />
              <button type="button" className={s.presetAddBtn} onClick={handleSaveCurrentPreset} data-ui={uiClassTokens([s, sInline], (s.presetAddBtn))}>{t('onlineBrowser.save')}</button>
              <button type="button" className={s.presetAddBtn} onClick={() => { setSavingPreset(false); setPresetNameInput(''); }} data-ui={uiClassTokens([s, sInline], (s.presetAddBtn))}>{t('onlineBrowser.cancel')}</button>
            </div>
          ) : (
            <button
              type="button"
              className={s.presetAddBtn}
              onClick={() => {
                setPresetNameInput(buildFilterSummaryLabel(buildCurrentFilterSnapshot()));
                setSavingPreset(true);
              }}
              data-testid="online-save-preset-btn"
              data-ui={uiClassTokens([s, sInline], (s.presetAddBtn))}
            >
              <PlusOutlined /> {t('onlineBrowser.saveFilter')}
            </button>
          )}
        </div>
      )}

      {/* API Key hints */}
      {viewMode === 'browse' && activeSource === 'freesound' && !freesoundApiKey && (
        <div className={s.keyHint} data-ui={uiClassTokens([s, sInline], (s.keyHint))}><span>{t('onlineSample.freesoundKeyHint')}</span></div>
      )}
      {viewMode === 'browse' && activeSource === 'pixabay' && !pixabayApiKey && (
        <div className={s.keyHint} data-ui={uiClassTokens([s, sInline], (s.keyHint))}><span>{t('onlineSample.pixabayKeyHint')}</span></div>
      )}

      {/* Search Bar + Search History + Splicerr autocomplete */}
      {viewMode === 'browse' && activeSource !== 'snddev' && (
        <div className={s.searchBarWrap} ref={searchWrapRef} data-online-enter data-ui={uiClassTokens([s, sInline], (s.searchBarWrap))}>
          <div className={s.searchBar} data-ui={uiClassTokens([s, sInline], (s.searchBar))}>
            <Input
              value={query}
              onChange={e => {
                const v = e.target.value;
                setQuery(v);
                if (isSplice && v.trim()) { setSuggestOpen(true); setHistoryOpen(false); }
                else { setSuggestOpen(false); setHistoryOpen(searchHistory.length > 0); }
                setSuggestIndex(-1);
              }}
              onFocus={() => {
                if (isSplice && query.trim()) { setSuggestOpen(true); setHistoryOpen(false); }
                else if (searchHistory.length > 0) setHistoryOpen(true);
              }}
              onKeyDown={handleSearchKeyDown}
              placeholder={isSplice
                ? t('onlineSample.splicePlaceholder', '搜索 Splice 采样，例如 lofi drum / amen break…')
                : t('onlineSample.searchPlaceholder', '搜索在线采样...')}
              prefix={<LineIcon name="search" size={14} className={sInline.c2} />}
              allowClear
              className={`${s.searchInput} ui-search-field`}
              data-online-search
            />
            <button onClick={handleSearch} className={s.searchBtn} disabled={loading || (isSplice && !isSpliceReady)} data-ui={uiClassTokens([s, sInline], (s.searchBtn))}>
              {(loading && samples.length === 0) ? <LoadingOutlined /> : t('onlineSample.search', '搜索')}
            </button>
          </div>
          {historyOpen && !query.trim() && searchHistory.length > 0 && (
            <div className={s.suggestDropdown} role="listbox" aria-label="search history" data-testid="online-search-history">
              <div className={s.suggestSectionHeader}>
                <span>{t('onlineBrowser.recentSearch')}</span>
                <button type="button" className={s.suggestClearBtn} onMouseDown={(e) => { e.preventDefault(); clearSearchHistory(); setHistoryOpen(false); }}>
                  {t('onlineBrowser.clear')}
                </button>
              </div>
              {searchHistory.slice(0, 8).map(item => (
                <div key={item.id} className={s.suggestItemRow}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={false}
                    className={s.suggestItem}
                    onMouseDown={(e) => { e.preventDefault(); applyFilterSnapshot(item.filters); }}
                  >
                    <ClockCircleOutlined className={sInline.c3} />
                    <span>{item.label}</span>
                    <span className={s.suggestItemMeta}>{item.filters.source.toUpperCase()}</span>
                  </button>
                  <button
                    type="button"
                    className={s.suggestDelBtn}
                    aria-label={t('onlineBrowser.deleteHistoryAria')}
                    onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); removeSearchHistory(item.id); }}
                  >
                    <CloseOutlined />
                  </button>
                </div>
              ))}
            </div>
          )}
          {isSplice && suggestOpen && query.trim() && suggestions.length > 0 && (
            <div className={s.suggestDropdown} role="listbox" aria-label="search suggestions" data-ui={uiClassTokens([s, sInline], (s.suggestDropdown))}>
              {suggestions.map((item, idx) => (
                <button
                  key={`${item.term}-${idx}`}
                  type="button"
                  role="option"
                  aria-selected={idx === suggestIndex}
                  className={`${s.suggestItem} ${idx === suggestIndex ? s.suggestItemActive : ''}`}
                  onMouseDown={(e) => { e.preventDefault(); applySuggestion(item.term); }}
                  onMouseEnter={() => setSuggestIndex(idx)}
                 data-ui={uiClassTokens([s, sInline], (`${s.suggestItem} ${idx === suggestIndex ? s.suggestItemActive : ''}`))}>
                  <SearchOutlined className={sInline.c3} />
                  <span>{item.term}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Splice filters (Splicerr native parameters) */}
      {viewMode === 'browse' && isSplice && isSpliceReady && (
        <div className={s.filtersColumn} data-online-enter data-ui={uiClassTokens([s, sInline], (s.filtersColumn))}>
          <div className={s.filterBar} data-ui={uiClassTokens([s, sInline], (s.filterBar))}>
            <div className={s.chipGroup} role="group" data-ui={uiClassTokens([s, sInline], (s.chipGroup))}>
              {([
                ['', t('onlineSample.filterAll', '全部')],
                ['loop', t('onlineSample.filterLoop', 'Loop')],
                ['oneshot', t('onlineSample.filterOneshot', 'One-shot')],
              ] as [SpliceType, string][]).map(([value, label]) => (
                <button
                  key={value || 'all'}
                  type="button"
                  className={`${s.chip} ${spliceType === value ? s.chipActive : ''}`}
                  onClick={() => setSpliceType(value)}
                 data-ui={uiClassTokens([s, sInline], (`${s.chip} ${spliceType === value ? s.chipActive : ''}`))}>{label}</button>
              ))}
            </div>
            <NiceSelect
              size="md"
              value={spliceSort}
              onChange={next => {
                setSpliceSort(next as SpliceSort);
                if (next === 'random') setRandomSeed(makeRandomSeed());
              }}
              options={[
                { value: 'relevance', label: t('onlineSample.sortRelevance', '相关度') },
                { value: 'popularity', label: t('onlineSample.sortPopularity', '热度') },
                { value: 'random', label: t('onlineSample.sortRandom', '随机') },
                { value: 'recency', label: t('onlineSample.sortRecent', '最新') },
                { value: 'name', label: t('onlineSample.sortName', '文件名') },
                { value: 'duration', label: t('onlineSample.sortDuration', '时长') },
                { value: 'key', label: t('onlineSample.sortKey', '调性') },
                { value: 'bpm', label: t('onlineSample.sortBpm', 'BPM') },
              ]}
              aria-label="sort"
              menuWidth={140}
            />
            {SPLICE_ORDERED_SORTS.has(spliceSort) && (
              <button
                type="button"
                className={s.iconChipBtn}
                title={spliceOrder === 'DESC' ? t('onlineSample.orderDesc', '降序（点击切换升序）') : t('onlineSample.orderAsc', '升序（点击切换降序）')}
                onClick={() => setSpliceOrder(prev => (prev === 'DESC' ? 'ASC' : 'DESC'))}
                data-sort-order-btn
               data-ui={uiClassTokens([s, sInline], (s.iconChipBtn))}>
                {spliceOrder === 'DESC' ? <ArrowDownOutlined /> : <ArrowUpOutlined />}
              </button>
            )}
            {spliceSort === 'random' && (
              <button
                type="button"
                className={s.iconChipBtn}
                title={t('onlineSample.shuffleNow', '换一批随机采样')}
                onClick={() => setRandomSeed(makeRandomSeed())}
                data-shuffle-btn
               data-ui={uiClassTokens([s, sInline], (s.iconChipBtn))}>
                <ReloadOutlined />
              </button>
            )}
            <NiceSelect
              size="md"
              value={`${spliceKey}|${spliceKey ? spliceChord : ''}`}
              onChange={val => {
                const [k, chord] = val.split('|');
                setSpliceKey(k || '');
                setSpliceChord((chord || '') as SpliceChord);
              }}
              options={[
                { value: '|', label: t('onlineSample.keyAll', '全部调性') },
                ...SPLICE_PITCH_KEYS.map(k => ({ value: `${k}|`, label: k, group: t('onlineSample.keyAnyChord', '根音（不限大小调）') })),
                ...SPLICE_PITCH_KEYS.map(k => ({ value: `${k}|major`, label: `${k} maj`, group: 'Major' })),
                ...SPLICE_PITCH_KEYS.map(k => ({ value: `${k}|minor`, label: `${k} min`, group: 'Minor' })),
              ]}
              aria-label="key filter"
              data-testid="online-key-select"
              menuWidth={196}
            />
            <input
              className={s.bpmInput}
              value={bpmMinInput}
              onChange={e => setBpmMinInput(e.target.value.replace(/[^\d]/g, '').slice(0, 3))}
              placeholder={t('onlineSample.bpmMin', 'BPM 最小')}
              inputMode="numeric"
              aria-label="min bpm"
             data-ui={uiClassTokens([s, sInline], (s.bpmInput))}/>
            <span>—</span>
            <input
              className={s.bpmInput}
              value={bpmMaxInput}
              onChange={e => setBpmMaxInput(e.target.value.replace(/[^\d]/g, '').slice(0, 3))}
              placeholder={t('onlineSample.bpmMax', 'BPM 最大')}
              inputMode="numeric"
              aria-label="max bpm"
             data-ui={uiClassTokens([s, sInline], (s.bpmInput))}/>
            <div className={s.resultInfo} data-ui={uiClassTokens([s, sInline], (s.resultInfo))}>
              <span>{t('onlineSample.resultCountText', { count: total.toLocaleString() })}</span>
            </div>
          </div>
          {tagSummary.length > 0 && (
            <div className={s.tagFilterRow} data-tag-filter-row data-ui={uiClassTokens([s, sInline], (s.tagFilterRow))}>
              {tagSummary.map(tag => {
                const active = selectedTagIds.includes(tag.uuid);
                return (
                  <button
                    key={tag.uuid}
                    type="button"
                    className={`${s.tagFilterChip} ${active ? s.tagFilterChipActive : ''}`}
                    title={`${tag.label} · ${tag.count.toLocaleString()}`}
                    onClick={() => toggleTagFilter(tag.uuid)}
                    data-tag-chip={tag.label}
                   data-ui={uiClassTokens([s, sInline], (`${s.tagFilterChip} ${active ? s.tagFilterChipActive : ''}`))}>
                    {tag.label}
                  </button>
                );
              })}
              {selectedTagIds.length > 0 && (
                <button
                  type="button"
                  className={s.tagClearBtn}
                  onClick={() => setSelectedTagIds([])}
                 data-ui={uiClassTokens([s, sInline], (s.tagClearBtn))}>
                  {t('onlineSample.clearTags', '清除标签')} ({selectedTagIds.length})
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {viewMode === 'browse' && activeSource === 'snddev' && (
        <div className={s.snddevHint} data-ui={uiClassTokens([s, sInline], (s.snddevHint))}>
          <SoundOutlined className={sInline.c4} />
          {t('onlineSample.snddevHint')}
        </div>
      )}

      {/* Results */}
      <div className={s.results} ref={resultsRef} data-ui={uiClassTokens([s, sInline], (s.results))}>
        {(stacksEngineState.playing || stacksEngineState.syncedPreview) && (
          <div className={s.stacksLiveBanner} data-testid="online-stacks-live-banner" data-ui={uiClassTokens([s, sInline], (s.stacksLiveBanner))}>
            <div className={s.stacksLiveLeft} data-ui={uiClassTokens([s, sInline], (s.stacksLiveLeft))}>
              <span className={s.stacksLiveDot} aria-hidden="true" data-ui={uiClassTokens([s, sInline], (s.stacksLiveDot))} />
              <span className={s.stacksLiveText} data-ui={uiClassTokens([s, sInline], (s.stacksLiveText))}>
                {stacksEngineState.syncedPreview
                  ? t('onlineBrowser.liveSynced', { bpm: Math.round(stacksEngineState.bpm), key: stackTargetKey, name: stacksEngineState.syncedPreview.name })
                  : t('onlineBrowser.livePlaying', { bpm: Math.round(stacksEngineState.bpm), key: stackTargetKey })}
              </span>
            </div>
            <div className={s.stacksLiveActions} data-ui={uiClassTokens([s, sInline], (s.stacksLiveActions))}>
              {stacksEngineState.syncedPreview && (
                <button
                  type="button"
                  className={`${s.stacksLiveBtn} ${s.stacksLiveBtnPrimary}`}
                  onClick={() => handleAddSampleToStacks(stacksEngineState.syncedPreview!.sample as OnlineSampleItem)}
                  data-ui={uiClassTokens([s, sInline], (`${s.stacksLiveBtn} ${s.stacksLiveBtnPrimary}`))}
                >
                  + {t('onlineBrowser.keepInStack')}
                </button>
              )}
              <button type="button" className={s.stacksLiveBtn} onClick={() => requestOpenStacksPage()} data-ui={uiClassTokens([s, sInline], (s.stacksLiveBtn))}>
                {t('onlineBrowser.openStacksArrow')}
              </button>
            </div>
          </div>
        )}

        {viewMode === 'browse' && isSplice && !spliceDirectEnabled ? (
          <div className={s.lockPanel} data-splice-experimental data-ui={uiClassTokens([s, sInline], (s.lockPanel))}>
            <div className={s.lockGlow} aria-hidden="true"  data-ui={uiClassTokens([s, sInline], (s.lockGlow))}/>
            <div className={s.lockIcon} aria-hidden="true" data-ui={uiClassTokens([s, sInline], (s.lockIcon))}><svg width="1em" height="1em" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><rect x="4" y="10.5" width="16" height="10.5" rx="2.5"/><path d="M8 10.5V7a4 4 0 018 0v3.5"/><circle cx="12" cy="15.5" r="1.3" fill="currentColor" stroke="none"/></svg></div>
            <div className={s.lockTitle} data-ui={uiClassTokens([s, sInline], (s.lockTitle))}>{t('onlineSample.spliceExperimentalTitle', 'Splice 直连为实验性功能（默认关闭）')}</div>
            <p className={s.lockDesc} data-ui={uiClassTokens([s, sInline], (s.lockDesc))}>{t('onlineSample.spliceExperimentalDesc', '此渠道非 Splice 官方，默认关闭，仅限个人学习与试听评估；可能违反 Splice 服务条款并带来账号风险。如需使用，请前往 设置 → 通用 开启“实验性功能：Splice 直连”，再阅读并同意使用协议。')}</p>
            <div className={s.lockFoot} data-ui={uiClassTokens([s, sInline], (s.lockFoot))}>{t('onlineSample.spliceHint', 'Splicerr 直连 Splice 检索 · 去扰即时试听 · 导出 16-bit WAV · 仅限个人试听评估')}</div>
          </div>
        ) : viewMode === 'browse' && isSplice && spliceStatus !== null && !isSpliceReady ? (
          <div className={s.lockPanel} data-splice-lock data-ui={uiClassTokens([s, sInline], (s.lockPanel))}>
            <div className={s.lockGlow} aria-hidden="true"  data-ui={uiClassTokens([s, sInline], (s.lockGlow))}/>
            <div className={s.lockIcon} aria-hidden="true" data-ui={uiClassTokens([s, sInline], (s.lockIcon))}><svg width="1em" height="1em" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><rect x="4" y="10.5" width="16" height="10.5" rx="2.5"/><path d="M8 10.5V7a4 4 0 018 0v3.5"/><circle cx="12" cy="15.5" r="1.3" fill="currentColor" stroke="none"/></svg></div>
            <div className={s.lockTitle} data-ui={uiClassTokens([s, sInline], (s.lockTitle))}>{t('onlineSample.spliceLockTitle', 'Splice 渠道已锁定')}</div>
            <p className={s.lockDesc} data-ui={uiClassTokens([s, sInline], (s.lockDesc))}>{t('onlineSample.agreementRequired', '需先同意协议才能使用 Splice 渠道')}</p>
            <button type="button" className={s.lockCta} onClick={() => setAgreementOpen(true)} data-ui={uiClassTokens([s, sInline], (s.lockCta))}>
              <LineIcon name="lock" size={15} /> {t('onlineSample.readAgree', '阅读并同意协议')}
            </button>
            <div className={s.lockFoot} data-ui={uiClassTokens([s, sInline], (s.lockFoot))}>{t('onlineSample.spliceHint', 'Splicerr 直连 Splice 检索 · 去扰即时试听 · 导出 16-bit WAV · 仅限个人试听评估')}</div>
          </div>
        ) : viewMode === 'browse' && loading && samples.length === 0 ? (
          <div className={s.skeletonList} aria-hidden="true" data-ui={uiClassTokens([s, sInline], (s.skeletonList))}>
            {Array.from({ length: 6 }).map((_, i) => (
              <div className={s.skeletonCard} key={i} data-ui={uiClassTokens([s, sInline], (s.skeletonCard))}>
                <div className={s.skeletonThumb}  data-ui={uiClassTokens([s, sInline], (s.skeletonThumb))}/>
                <div className={s.skeletonLines} data-ui={uiClassTokens([s, sInline], (s.skeletonLines))}>
                  <div className={s.skeletonLine} style={{ width: `${54 + (i % 3) * 12}%` }}  data-ui={uiClassTokens([s, sInline], (s.skeletonLine))}/>
                  <div className={`${s.skeletonLine} ${sInline.p1}`} style={{ width: `${30 + (i % 4) * 9}%` }}  data-ui={uiClassTokens([s, sInline], (`${s.skeletonLine} ${sInline.p1}`))}/>
                </div>
              </div>
            ))}
          </div>
        ) : displaySamples.length === 0 ? (
          <Empty
            description={viewMode === 'favorites'
              ? t('onlineBrowser.favoritesEmpty')
              : isSplice && !isSpliceReady
                ? t('onlineSample.agreementRequired', '需先同意协议才能使用 Splice 渠道')
                : t('onlineSample.noResults', '暂无结果，试试搜索')}
            image={Empty.PRESENTED_IMAGE_SIMPLE}
          />
        ) : (
          <>
            <div className={s.sampleList} ref={listRef} data-ui={uiClassTokens([s, sInline], (s.sampleList))}>
              {displaySamples.map(sample => {
                const isCurrentOnlineTrack = currentOnlineKey === sample.id;
                const playing = (isCurrentOnlineTrack && globalIsPlaying) || stacksEngineState.syncedPreview?.id === sample.id;
                const loadingPreview = loadingPreviewId === sample.id;
                const progressPct = getProgressPercent(sample.id, sample.duration);
                const cover = sample.extras?.cover || sample.extras?.thumbnailUrl || '';
                const isSpliceItem = sample.source === 'splice';
                const bpm = sample.extras?.bpm;
                const key = sample.extras?.key;
                const category = sample.extras?.category;
                const pack = sample.extras?.pack;
                const sampleKey = onlineSampleKey(sample.source, sample.id);
                const isFav = favoriteKeySet.has(sampleKey);
                const isInStack = stackLayerKeySet.has(sampleKey);
                const isImported = Boolean(importedMap[sampleKey]);
                const canSeed = isValidSeedLoop(sample as never);

                return (
                  <div
                    key={sampleKey}
                    data-sample-card
                    data-playing={playing ? 'true' : 'false'}
                    data-online-id={sample.id}
                    data-drag-ready={getOnlineDragToken(sample.id) ? 'true' : 'false'}
                    draggable={!isSpliceItem || isSpliceReady}
                    onDragStart={(e) => handleOnlineCardDragStart(e, sample)}
                    onPointerDown={(e) => handleCardPointerDown(e, sample)}
                    onMouseEnter={() => handleCardMouseEnter(sample)}
                    onMouseLeave={() => handleCardMouseLeave(sample.id)}
                    title={t('onlineSample.cardDragTitle', '点击播放按钮试听 · 按住卡片拖到 DAW 直接导入')}
                    className={`${`${s.sampleItem} ${playing || isCurrentOnlineTrack ? s.sampleItemPlaying : ''}`} ${sInline.c5}`}
                   data-ui={uiClassTokens([s, sInline], (`${`${s.sampleItem} ${playing || isCurrentOnlineTrack ? s.sampleItemPlaying : ''}`} ${sInline.c5}`))}>
                    {/* Thumbnail */}
                    <div className={s.thumbnail} data-ui={uiClassTokens([s, sInline], (s.thumbnail))}>
                      {cover ? (
                        <img
                          src={cover}
                          alt=""
                          loading="lazy"
                          onError={(e) => {
                            (e.target as HTMLImageElement).style.display = 'none';
                            (e.target as HTMLImageElement).nextElementSibling?.classList.remove(s.thumbnailFallbackHidden);
                          }}
                        />
                      ) : null}
                      <div className={`${s.thumbnailFallback} ${cover ? s.thumbnailFallbackHidden : ''}`} data-ui={uiClassTokens([s, sInline], (`${s.thumbnailFallback} ${cover ? s.thumbnailFallbackHidden : ''}`))}>
                        <SoundOutlined />
                      </div>
                      <button
                        onClick={() => handlePreview(sample)}
                        className={s.playOverlay}
                        title={playing ? t('onlineSample.stop') : t('onlineSample.preview')}
                        aria-label={playing ? t('onlineSample.stop') : t('onlineSample.preview')}
                        data-preview-btn={sample.id}
                       data-ui={uiClassTokens([s, sInline], (s.playOverlay))}>
                        {loadingPreview ? <LoadingOutlined spin /> : playing ? <PauseCircleOutlined /> : <PlayCircleOutlined />}
                      </button>
                    </div>

                    {/* Info */}
                    <div className={s.sampleInfo} data-ui={uiClassTokens([s, sInline], (s.sampleInfo))}>
                      <div className={s.sampleTitleRow} data-ui={uiClassTokens([s, sInline], (s.sampleTitleRow))}>
                        <span className={s.sampleName} title={sample.name} data-ui={uiClassTokens([s, sInline], (s.sampleName))}>{sample.name}</span>
                        {isSpliceItem && category && (
                          <span className={`${s.pill} ${category === 'loop' ? s.pillLoop : s.pillOneshot}`} data-ui={uiClassTokens([s, sInline], (`${s.pill} ${category === 'loop' ? s.pillLoop : s.pillOneshot}`))}>
                            {category === 'loop' ? 'LOOP' : 'ONE-SHOT'}
                          </span>
                        )}
                        {isSpliceItem && bpm && <span className={`${s.pill} ${s.pillBpm}`} data-ui={uiClassTokens([s, sInline], (`${s.pill} ${s.pillBpm}`))}>{bpm} BPM</span>}
                        {isSpliceItem && key && (
                          <OnlineKeyPitchTrigger sample={sample} hasKeyBadge label={key} isCurrentOnlineTrack={isCurrentOnlineTrack} />
                        )}
                        {isImported && (
                          <span className={`${s.pill} ${s.pillImported}`} title={t('onlineBrowser.importedPillTitle')} data-ui={uiClassTokens([s, sInline], (`${s.pill} ${s.pillImported}`))}>{t('onlineBrowser.importedPill')}</span>
                        )}
                        {isInStack && (
                          <span className={`${s.pill} ${s.pillInStack}`} title={t('onlineBrowser.inStackPillTitle')} data-ui={uiClassTokens([s, sInline], (`${s.pill} ${s.pillInStack}`))}>{t('onlineBrowser.inStackPill')}</span>
                        )}
                      </div>

                      {isSpliceItem && sample.extras?.waveformUrl ? (
                        <div onClick={(e) => { if (isCurrentOnlineTrack) handleSeek(sample.id, e); else handlePreview(sample); }} className={sInline.c6} title={isCurrentOnlineTrack ? t('onlineBrowser.seekWaveformTitle') : t('onlineBrowser.previewTitle')} data-ui={uiClassTokens([s, sInline], (sInline.c6))}>
                          <MiniWaveform values={waveforms[sample.id]} active={playing || isCurrentOnlineTrack} progressPct={progressPct} />
                        </div>
                      ) : null}

                      <div className={s.sampleMeta} data-ui={uiClassTokens([s, sInline], (s.sampleMeta))}>
                        <span className={s.sourceBadge} data-ui={uiClassTokens([s, sInline], (s.sourceBadge))}>{getSourceBadge(sample.source)}</span>
                        {isSpliceItem && pack && <span className={s.packName} title={pack} data-ui={uiClassTokens([s, sInline], (s.packName))}>{pack}</span>}
                        <span className={s.sampleDuration} style={isCurrentOnlineTrack ? { color: 'var(--brand-primary)', fontWeight: 600 } : undefined} data-ui={uiClassTokens([s, sInline], (s.sampleDuration))}>
                          {isCurrentOnlineTrack ? `${formatDuration(globalCurrentTime)} / ` : ''}{formatDuration(sample.duration)}
                        </span>
                        {sample.extras?.viewCount && (
                          <span className={s.statBadge} data-ui={uiClassTokens([s, sInline], (s.statBadge))}><EyeOutlined /> {formatCount(sample.extras.viewCount)}</span>
                        )}
                        {sample.extras?.downloadCount && (
                          <span className={s.statBadge} data-ui={uiClassTokens([s, sInline], (s.statBadge))}><DownloadCountIcon /> {formatCount(sample.extras.downloadCount)}</span>
                        )}
                        {(!isSpliceItem || !key) && (
                          <OnlineKeyPitchTrigger sample={sample} hasKeyBadge={false} label={null} isCurrentOnlineTrack={isCurrentOnlineTrack} />
                        )}
                        {sample.license && (
                          <Tooltip title={sample.license}>
                            <span className={s.licenseTag} data-ui={uiClassTokens([s, sInline], (s.licenseTag))}>CC</span>
                          </Tooltip>
                        )}
                      </div>
                    </div>

                    {/* Tags */}
                    <div className={s.sampleTags} data-ui={uiClassTokens([s, sInline], (s.sampleTags))}>
                      {sample.tags.slice(0, 3).map(tag => (
                        <Tag key={tag} className={s.tag}>{tag}</Tag>
                      ))}
                      {sample.tags.length > 3 && <span className={s.moreTags} data-ui={uiClassTokens([s, sInline], (s.moreTags))}>+{sample.tags.length - 3}</span>}
                    </div>

                    {/* Drag-to-DAW grip handle (SVG, no emoji) */}
                    <Tooltip title={t('onlineSample.dragToDawTip', '按住拖到 DAW 直接导入音频文件')}>
                      <span className={s.dragGrip} data-drag-grip aria-hidden="true" data-ui={uiClassTokens([s, sInline], (s.dragGrip))}>
                        <HolderOutlined />
                      </span>
                    </Tooltip>

                    {/* Cross-source Favorite */}
                    <Tooltip title={isFav ? t('onlineBrowser.unfavTip') : t('onlineBrowser.favTip')}>
                      <button
                        type="button"
                        onClick={() => {
                          if (viewMode === 'favorites') {
                            removeFavorite(sampleKey);
                            feedback.toast.info(t('onlineBrowser.removedFromFav'));
                          } else {
                            const added = toggleFavorite(sample as never);
                            feedback.toast.success(added ? t('onlineBrowser.addedToFav') : t('onlineBrowser.removedFromFav'));
                          }
                        }}
                        className={`${s.rowActionBtn} ${isFav ? s.rowActionBtnFav : ''}`}
                        data-favorite-btn={sample.id}
                        aria-label={isFav ? t('onlineBrowser.unfavAria') : t('onlineBrowser.favAria')}
                        data-ui={uiClassTokens([s, sInline], (`${s.rowActionBtn} ${isFav ? s.rowActionBtnFav : ''}`))}
                      >
                        {isFav ? <HeartFilled /> : <HeartOutlined />}
                      </button>
                    </Tooltip>

                    {/* Seed Stack */}
                    {canSeed && (
                      <Tooltip title={t('onlineBrowser.seedStackTip')}>
                        <button
                          type="button"
                          onClick={() => void handleSeedStackFromSample(sample)}
                          disabled={Boolean(seedingId)}
                          className={s.rowActionBtn}
                          data-seed-stacks-btn={sample.id}
                          aria-label={t('onlineBrowser.seedStackAria')}
                          data-ui={uiClassTokens([s, sInline], (s.rowActionBtn))}
                        >
                          {seedingId === sample.id ? <LoadingOutlined spin /> : <ThunderboltOutlined />}
                        </button>
                      </Tooltip>
                    )}

                    {/* Add to Stacks（官方规则：Stack 播放时只对兼容 Loop 开放 +） */}
                    {(() => {
                      const compat = isCompatibleLoopForStack(sample as never, stacksEngineState.bpm);
                      const blockedByCompat = stacksEngineState.playing && !compat.ok && !isInStack;
                      const tip = isInStack
                        ? t('onlineBrowser.alreadyInStacksTip')
                        : blockedByCompat
                          ? (compat.reason || t('onlineBrowser.incompatibleStack'))
                          : stacksEngineState.playing
                            ? t('onlineBrowser.stackOverlayTip')
                            : t('onlineBrowser.stackAddTip');
                      return (
                        <Tooltip title={tip}>
                          <button
                            type="button"
                            onClick={() => handleAddSampleToStacks(sample)}
                            disabled={blockedByCompat || isInStack}
                            className={`${s.rowActionBtn} ${isInStack ? s.rowActionBtnActive : ''}`}
                            data-add-stacks-btn={sample.id}
                            data-stacks-compat={compat.ok ? 'true' : 'false'}
                            aria-label={isInStack ? t('onlineBrowser.inStacksAria') : t('onlineBrowser.addToStacksAria')}
                            data-ui={uiClassTokens([s, sInline], (`${s.rowActionBtn} ${isInStack ? s.rowActionBtnActive : ''}`))}
                          >
                            {isInStack ? <CheckOutlined /> : <LineIcon name="plus" size={14} />}
                          </button>
                        </Tooltip>
                      );
                    })()}

                    {/* Send to Drum Pad / Step Sequencer（跨窗口联动，自动落盘持久音色并唤起目标窗口） */}
                    <Dropdown
                      trigger={['click']}
                      placement="bottomRight"
                      menu={{ items: buildSendDeviceMenu(), onClick: ({ key }) => void handleSendSampleToDevice(sample, String(key)) }}
                    >
                      <button
                        type="button"
                        className={s.rowActionBtn}
                        disabled={sendingToDeviceId === sample.id}
                        data-send-target-btn={sample.id}
                        title={t('onlineBrowser.sendToDeviceTitle')}
                        aria-label={t('onlineBrowser.sendToDeviceAria')}
                        data-ui={uiClassTokens([s, sInline], (s.rowActionBtn))}
                      >
                        {sendingToDeviceId === sample.id ? <LoadingOutlined spin /> : <LineIcon name="swap" size={14} />}
                      </button>
                    </Dropdown>

                    {/* One-click Import / Download (auto-dedup + target category/tags) */}
                    <Tooltip title={isImported
                      ? t('onlineBrowser.importedRetryTip')
                      : t('onlineBrowser.importOneClickTip', { cat: activeImportCatName ? ` → ${activeImportCatName}` : '' })}>
                      <button
                        onClick={() => void handleDownload(sample)}
                        data-download-btn={sample.id}
                        className={`${s.rowActionBtn} ${isImported ? s.rowActionBtnDone : ''}`}
                        disabled={!sample.downloadUrl || downloadingIds.has(sample.id)}
                        aria-label={isImported ? t('onlineBrowser.importedPill') : t('onlineSample.download')}
                        data-ui={uiClassTokens([s, sInline], (`${s.rowActionBtn} ${isImported ? s.rowActionBtnDone : ''}`))}
                      >
                        {downloadingIds.has(sample.id)
                          ? <InlineLoader size="small" />
                          : isImported
                            ? <CheckOutlined />
                            : <DownloadOutlined />}
                      </button>
                    </Tooltip>
                  </div>
                );
              })}
            </div>

            {viewMode === 'browse' && hasMore && (
              <>
                <div ref={sentinelRef} className={s.sentinel} aria-hidden="true"  data-ui={uiClassTokens([s, sInline], (s.sentinel))}/>
                <button onClick={handleLoadMore} className={s.loadMoreBtn} disabled={loading || loadingMore} data-ui={uiClassTokens([s, sInline], (s.loadMoreBtn))}>
                  {loadingMore ? <InlineLoader size="small" /> : t('onlineSample.loadMore', '加载更多')}
                </button>
              </>
            )}
          </>
        )}
      </div>

      {/* Agreement modal */}
      <ChannelAgreementModal
        open={agreementOpen}
        agreement={SPLICE_AGREEMENT}
        busy={agreementBusy}
        onAccept={handleAgreementAccept}
        onDecline={handleAgreementDecline}
      />
    </div>
  );
};

export default OnlineSampleBrowser;

const OnlineKeyPitchTrigger: React.FC<{
  sample: OnlineSampleItem;
  hasKeyBadge: boolean;
  label: string | null;
  isCurrentOnlineTrack: boolean;
}> = ({ sample, hasKeyBadge, label, isCurrentOnlineTrack }) => {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const pitchSemis = usePitchStore(st => st.pitches['online:' + sample.id] || 0);
  const customKey = usePitchStore(st => st.customSourceKeys['online:' + sample.id]);
  const effSourceKey = customKey || label || sample.extras?.key || null;
  const transposedKey = pitchSemis !== 0 && effSourceKey ? transposeMusicalKey(effSourceKey, pitchSemis) : null;

  const fetchBytes = useCallback(async () => {
    const { previewUrl: cachedPath } = await ipcClient.onlineCachePreview(sample.previewUrl, sample.source, sample.name);
    return ipcClient.getAudioBuffer(cachedPath);
  }, [sample.previewUrl, sample.source]);

  const handlePlayPreview = useCallback(() => {
    const btn = document.querySelector('[data-preview-btn="' + sample.id + '"]') as HTMLButtonElement | null;
    if (btn) btn.click();
  }, [sample.id]);

  const displayBadge = transposedKey ? toCompactKey(transposedKey) : (hasKeyBadge && label ? label : t('onlineBrowser.transposeFallback'));

  const content = (
    <div className={sInline.c7} data-ui={uiClassTokens([s, sInline], (sInline.c7))}>
      <PitchTransposer
        pitchTargetKey={'online:' + sample.id}
        originalKey={sample.extras?.key || null}
        originalFileName={sample.name}
        sourceCacheKey={'online-preview:' + sample.previewUrl}
        fetchBytes={fetchBytes}
        onPlayPreview={handlePlayPreview}
        isCurrentTrack={isCurrentOnlineTrack}
        onOriginalDragStart={(e) => {
          e.preventDefault();
          e.stopPropagation();
          const t = getOnlineDragToken(sample.id);
          if (t) ipcClient.startPreparedDrag(t);
        }}
        compact
      />
    </div>
  );

  return (
    <Popover
      content={content}
      trigger="click"
      open={open}
      onOpenChange={(next) => setOpen(next)}
      placement="bottomLeft"
      autoAdjustOverflow={false}
      align={{ offset: [0, 6] }}
      overlayClassName="pitch-transposer-popover"
      arrow={false}
    >
      <span
        role="button"
        tabIndex={0}
        data-pitch-trigger={sample.id}
        className={`${hasKeyBadge ? s.pill + ' ' + s.pillKey : s.licenseTag} ${sInline.p2}`}
        style={{ fontWeight: pitchSemis !== 0 ? 600 : 500, ...(pitchSemis !== 0 ? { color: 'var(--brand-primary)', background: 'var(--brand-soft)', boxShadow: 'inset 0 0 0 0.5px rgba(0,122,255,0.28)' } : {}) }}
        title={t('onlineBrowser.pitchTriggerTitle')}
        onClick={(e) => { e.stopPropagation(); }}
       data-ui={uiClassTokens([s, sInline], (`${hasKeyBadge ? s.pill + ' ' + s.pillKey : s.licenseTag} ${sInline.p2}`))}>
        {displayBadge}
      </span>
    </Popover>
  );
};

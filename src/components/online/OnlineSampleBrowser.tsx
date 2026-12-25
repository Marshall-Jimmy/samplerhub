import { uiClassTokens } from '../../utils/uiClassTokens'
import React, { useState, useCallback, useRef, useEffect, useMemo, useLayoutEffect } from 'react';
import { Input, Tag, Empty, Tooltip, Popover } from 'antd';
import { useTranslation } from 'react-i18next';
import { NiceSelect } from '../common/NiceSelect';
import { toast } from 'sonner';
import InlineLoader from '../common/InlineLoader';
import {
  SearchOutlined,
  PlayCircleOutlined,
  PauseCircleOutlined,
  DownloadOutlined,
  SoundOutlined,
  LoadingOutlined,
  HeartOutlined,
  EyeOutlined,
  DownloadOutlined as DownloadCountIcon,
  FolderOpenOutlined,
  SafetyCertificateOutlined,
  ArrowDownOutlined,
  ArrowUpOutlined,
  ReloadOutlined,
  HolderOutlined,
} from '@ant-design/icons';
import { ipcClient } from '../../services/ipcClient';
import { usePlayerStore } from '../../stores/playerStore';
import { useSettingsStore } from '../../stores/settingsStore';
import ChannelAgreementModal from './ChannelAgreementModal';
import { SPLICE_AGREEMENT } from '@shared/constants/onlineChannels';
import { gsap, motionEnabled, MOTION_EASE } from '../../utils/motion';
import { prepareOnlineDrag, getOnlineDragToken, getOnlineDragMeta } from '../../utils/onlineDrag';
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
import { addOnlineSampleToStacks, getStacksSyncedPreviewEnabled } from '../../services/stacks/onlinePreviewBridge';
import { isCompatibleLoopForStack } from '../../services/stacks/stackTheory';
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

  const [activeSource, setActiveSource] = useState<SampleSource>('splice');
  const [query, setQuery] = useState('');
  const [samples, setSamples] = useState<OnlineSampleItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadingPreviewId, setLoadingPreviewId] = useState<string | null>(null);
  const [downloadingIds, setDownloadingIds] = useState<Set<string>>(new Set());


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
  const isSpliceReady = Boolean(spliceStatus?.accepted);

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
  const doSearchRef = useRef<(q: string, pageNum?: number, sourceArg?: SampleSource, force?: boolean) => Promise<void>>(async () => {});
  const handleLoadMoreRef = useRef<() => void>(() => {});

  // ===== Entrance choreography =====
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root || !motionEnabled()) return;
    const ctx = gsap.context(() => {
      gsap.fromTo('[data-online-enter]', { y: 14, opacity: 0 }, { y: 0, opacity: 1, duration: 0.45, stagger: 0.06, ease: MOTION_EASE.out, clearProps: 'transform,opacity' });
    }, root);
    return () => ctx.revert();
  }, []);

  // Agreement status on mount
  useEffect(() => {
    let cancelled = false;
    ipcClient.onlineChannelAgreementStatus('splice')
      .then((st) => { if (!cancelled) setSpliceStatus({ accepted: st.accepted, currentVersion: st.currentVersion, acceptedVersion: st.acceptedVersion }); })
      .catch(() => { if (!cancelled) setSpliceStatus({ accepted: false, currentVersion: SPLICE_AGREEMENT.version, acceptedVersion: null }); });
    return () => { cancelled = true; };
  }, []);

  // Unmount cleanup: clear hover timers only; online audio continues in bottom PlayerBar
  useEffect(() => {
    const timers = hoverTimersRef.current;
    return () => {
      timers.forEach(t => clearTimeout(t));
      timers.clear();
    };
  }, []);

  // ===== Search =====
  const runSearch = useCallback(async (searchQuery: string, pageNum: number = 1, sourceArg?: SampleSource, force: boolean = false, seedOverride?: string) => {
    const source = sourceArg ?? activeSource;
    if (source === 'splice' && !spliceStatus?.accepted) return;

    const effSeed = seedOverride ?? randomSeed;
    const key = source === 'splice'
      ? `${source}|${searchQuery}|${pageNum}|${spliceType}|${spliceSort}|${spliceOrder}|${bpmMin ?? ''}|${bpmMax ?? ''}|${spliceKey}|${spliceChord}|${selectedTagIds.join(',')}|${effSeed}`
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
          type: spliceType,
          sort: spliceSort || 'relevance',
          order: spliceOrder,
          tagIds: selectedTagIds,
          key: spliceKey || undefined,
          chordType: spliceKey ? spliceChord : undefined,
          randomSeed: effSeed,
          minBpm: bpmMin,
          maxBpm: bpmMax,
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
            if (selectedTagIds.includes(item.uuid) && !present.has(item.uuid)) nextTags.push(item);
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
    } catch (err: any) {
      if (seq !== requestSeqRef.current) return;
      const message = String(err?.message || t('onlineSample.searchFailed'));
      if (source === 'splice' && /协议/.test(message)) {
        setSpliceStatus(prev => ({ accepted: false, currentVersion: SPLICE_AGREEMENT.version, acceptedVersion: prev?.acceptedVersion ?? null }));
        setAgreementOpen(true);
      }
      toast.error(message);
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
  }, [activeSource, spliceStatus?.accepted, spliceType, spliceSort, spliceOrder, spliceKey, spliceChord, selectedTagIds, randomSeed, bpmMin, bpmMax, freesoundApiKey, pixabayApiKey, samples.length, t]);

  doSearchRef.current = runSearch;

  const activateSource = useCallback((source: SampleSource) => {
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
    // Agreement gate first: clicking the Splice tab while locked opens the terms
    if (src === 'splice' && !spliceStatus?.accepted) {
      setAgreementOpen(true);
      return;
    }
    if (src === activeSource) return;
    activateSource(src);
  }, [activeSource, spliceStatus?.accepted, activateSource]);

  // Splice auto-search (debounced query + filters + initial load once accepted)
  useEffect(() => {
    if (activeSource !== 'splice' || !spliceStatus?.accepted) return;
    const timer = setTimeout(() => {
      void doSearchRef.current(debouncedQuery, 1, 'splice');
    }, 60);
    return () => clearTimeout(timer);
  }, [activeSource, spliceStatus?.accepted, debouncedQuery, spliceType, spliceSort, spliceOrder, spliceKey, spliceChord, selectedTagIds, randomSeed, bpmMin, bpmMax]);

  // Splice autocomplete suggestions (SoundsSearchAutocomplete, 220ms debounce, request sequence guard)
  useEffect(() => {
    if (!isSplice || !spliceStatus?.accepted || !suggestOpen) return;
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
  }, [query, isSplice, spliceStatus?.accepted, suggestOpen]);

  // Close suggestion popup on outside click
  useEffect(() => {
    if (!suggestOpen) return;
    const onDocDown = (e: MouseEvent) => {
      if (searchWrapRef.current && !searchWrapRef.current.contains(e.target as Node)) {
        setSuggestOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocDown);
    return () => document.removeEventListener('mousedown', onDocDown);
  }, [suggestOpen]);

  const applySuggestion = useCallback((term: string) => {
    setQuery(term);
    setSuggestOpen(false);
    setSuggestions([]);
    setSuggestIndex(-1);
    void runSearch(term, 1, 'splice', true);
  }, [runSearch]);

  const handleSearch = useCallback(() => {
    setSuggestOpen(false);
    const nextSeed = isSplice && spliceSort === 'random' ? makeRandomSeed() : undefined;
    if (nextSeed) setRandomSeed(nextSeed);
    void runSearch(query, 1, activeSource, true, nextSeed);
  }, [query, activeSource, runSearch, isSplice, spliceSort]);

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
    if (activeSource !== 'splice' || !spliceStatus?.accepted) return;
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
  }, [samples, activeSource, spliceStatus?.accepted]);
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
      } catch (err: any) {
        toast.warning(`${err?.message || '同步试听失败'}，已改用普通试听`);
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
      toast.warning(t('onlineSample.noPreview', '该采样暂无试听'));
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
    } catch (err: any) {
      toast.error(err?.message || t('onlineSample.previewFailed'));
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
    toast.info(t('onlineSample.dragPreparing', '正在准备可拖入 DAW 的音频文件，请 1 秒后再次拖动'));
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
    if (isSplice && !spliceStatus?.accepted) return;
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
  }, [getHeadersForSample, isSplice, spliceStatus?.accepted]);

  const handleCardMouseLeave = useCallback((sampleId: string) => {
    const timer = hoverTimersRef.current.get(sampleId);
    if (timer) { clearTimeout(timer); hoverTimersRef.current.delete(sampleId); }
  }, []);

  // Background prefetch of drag-ready files for top visible cards so first drag works immediately
  useEffect(() => {
    if (isSplice && !spliceStatus?.accepted) return;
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
  }, [samples, activeSource, isSplice, spliceStatus?.accepted, getHeadersForSample]);

  const handleDownload = useCallback(async (sample: OnlineSampleItem) => {
    if (!sample.downloadUrl) {
      toast.warning(t('onlineSample.noDownload'));
      return;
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
      );

      const savedName = (result.path || fileName).split(/[\\/]/).pop() || fileName;
      const formatLabel = result.format === 'wav16' ? ' · 16-bit WAV' : '';
      toast.success(
        <div>
          <div>{t('onlineSample.downloadSuccess', { file: savedName })}{formatLabel}</div>
          <div className={sInline.c1} data-ui={uiClassTokens([s, sInline], (sInline.c1))}>保存到: {result.saveDir}</div>
        </div>,
      );
    } catch (err: any) {
      toast.error(err?.message || t('onlineSample.downloadFailed'));
    } finally {
      setDownloadingIds(prev => {
        const next = new Set(prev);
        next.delete(sample.id);
        return next;
      });
    }
  }, [freesoundApiKey, onlineDownloadFolder, t]);

  // ===== Agreement handlers =====
  const handleAgreementAccept = useCallback(async () => {
    setAgreementBusy(true);
    try {
      const st = await ipcClient.onlineAcceptChannelAgreement('splice', SPLICE_AGREEMENT.version);
      setSpliceStatus({ accepted: st.accepted, currentVersion: st.currentVersion, acceptedVersion: st.acceptedVersion });
      setAgreementOpen(false);
      toast.success(t('onlineSample.agreementAccepted', '已同意协议，Splice 渠道已启用'));
      activateSource('splice');
    } catch (err: any) {
      toast.error(err?.message || '启用失败');
    } finally {
      setAgreementBusy(false);
    }
  }, [activateSource, t]);

  const handleAgreementDecline = useCallback(() => {
    if (agreementBusy) return;
    setAgreementOpen(false);
    toast.message(t('onlineSample.agreementDeclined', '未同意协议，无法使用 Splice 渠道'));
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

  const activeLabel = SOURCE_CONFIG.find(cfg => cfg.key === activeSource)?.label || '';

  return (
    <div className={`${s.container} ui-online`} ref={rootRef} data-ui={uiClassTokens([s, sInline], (`${s.container} ui-online`))}>
      {/* Header */}
      <div className={s.header} data-online-enter data-ui={uiClassTokens([s, sInline], (s.header))}>
        <div className={s.headerLeft} data-ui={uiClassTokens([s, sInline], (s.headerLeft))}>
          <span className={s.headerTitle} data-ui={uiClassTokens([s, sInline], (s.headerTitle))}>{t('onlineSample.title', '在线采样')}</span>
        </div>
        <div className={s.headerRight} data-ui={uiClassTokens([s, sInline], (s.headerRight))}>
          {(!isSplice || isSpliceReady) && (
            <div className={s.downloadPathBar} data-ui={uiClassTokens([s, sInline], (s.downloadPathBar))}>
              <span className={s.downloadPathLabel} data-ui={uiClassTokens([s, sInline], (s.downloadPathLabel))}><FolderOpenOutlined /> 下载目录</span>
              <span className={s.downloadPathValue} title={onlineDownloadFolder || '默认（第一个监视文件夹）'} data-ui={uiClassTokens([s, sInline], (s.downloadPathValue))}>
                {onlineDownloadFolder || '默认监视文件夹'}
              </span>
              <button
                type="button"
                className={s.downloadPathBtn}
                onClick={async () => {
                  try {
                    const result = await ipcClient.selectOnlineDownloadFolder();
                    setOnlineDownloadFolder(result.folder);
                    toast.success('下载目录已设置: ' + result.folder);
                  } catch { /* user cancelled */ }
                }}
               data-ui={uiClassTokens([s, sInline], (s.downloadPathBtn))}>
                更改
              </button>
              {onlineDownloadFolder && (
                <button type="button" className={s.downloadPathBtn} onClick={() => { setOnlineDownloadFolder(''); toast.success('已恢复默认下载目录'); }} title="恢复默认" data-ui={uiClassTokens([s, sInline], (s.downloadPathBtn))}>
                  默认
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

      {/* Source Tabs */}
      <div className={`${s.sourceTabs} ui-tabs`} role="tablist" aria-label={t('onlineSample.title', '在线采样')} data-online-enter data-ui={uiClassTokens([s, sInline], (`${s.sourceTabs} ui-tabs`))}>
        {SOURCE_CONFIG.map(src => {
          const isActive = activeSource === src.key;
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
              {src.key === 'splice' && !isSpliceReady && spliceStatus !== null && (
                <span className={s.lockBadge} data-ui={uiClassTokens([s, sInline], (s.lockBadge))}>{t('onlineSample.agreementLocked', '需同意协议')}</span>
              )}
              {src.key === 'splice' && isSpliceReady && <span className={s.spliceBadge} data-ui={uiClassTokens([s, sInline], (s.spliceBadge))}>PRO</span>}
              {src.needKey && src.keyName === 'freesound' && !freesoundApiKey && <span className={s.keyBadge} data-ui={uiClassTokens([s, sInline], (s.keyBadge))}>KEY</span>}
              {src.needKey && src.keyName === 'pixabay' && !pixabayApiKey && <span className={s.keyBadge} data-ui={uiClassTokens([s, sInline], (s.keyBadge))}>KEY</span>}
            </button>
          );
        })}
      </div>

      {/* API Key hints */}
      {activeSource === 'freesound' && !freesoundApiKey && (
        <div className={s.keyHint} data-ui={uiClassTokens([s, sInline], (s.keyHint))}><span>{t('onlineSample.freesoundKeyHint')}</span></div>
      )}
      {activeSource === 'pixabay' && !pixabayApiKey && (
        <div className={s.keyHint} data-ui={uiClassTokens([s, sInline], (s.keyHint))}><span>{t('onlineSample.pixabayKeyHint')}</span></div>
      )}

      {/* Search Bar + Splicerr autocomplete */}
      {activeSource !== 'snddev' && (
        <div className={s.searchBarWrap} ref={searchWrapRef} data-online-enter data-ui={uiClassTokens([s, sInline], (s.searchBarWrap))}>
          <div className={s.searchBar} data-ui={uiClassTokens([s, sInline], (s.searchBar))}>
            <Input
              value={query}
              onChange={e => { setQuery(e.target.value); if (isSplice) setSuggestOpen(true); setSuggestIndex(-1); }}
              onFocus={() => { if (isSplice && query.trim()) setSuggestOpen(true); }}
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
      {isSplice && isSpliceReady && (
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

      {activeSource === 'snddev' && (
        <div className={s.snddevHint} data-ui={uiClassTokens([s, sInline], (s.snddevHint))}>
          <SoundOutlined className={sInline.c4} />
          {t('onlineSample.snddevHint')}
        </div>
      )}

      {/* Results */}
      <div className={s.results} ref={resultsRef} data-ui={uiClassTokens([s, sInline], (s.results))}>
        {isSplice && spliceStatus !== null && !isSpliceReady ? (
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
        ) : loading && samples.length === 0 ? (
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
        ) : samples.length === 0 ? (
          <Empty
            description={isSplice && !isSpliceReady
              ? t('onlineSample.agreementRequired', '需先同意协议才能使用 Splice 渠道')
              : t('onlineSample.noResults', '暂无结果，试试搜索')}
            image={Empty.PRESENTED_IMAGE_SIMPLE}
          />
        ) : (
          <>
            

            <div className={s.sampleList} ref={listRef} data-ui={uiClassTokens([s, sInline], (s.sampleList))}>
              {samples.map(sample => {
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

                return (
                  <div
                    key={sample.id}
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
                      </div>

                      {isSpliceItem && sample.extras?.waveformUrl ? (
                        <div onClick={(e) => { if (isCurrentOnlineTrack) handleSeek(sample.id, e); else handlePreview(sample); }} className={sInline.c6} title={isCurrentOnlineTrack ? '点击波形跳转进度' : '点击试听'} data-ui={uiClassTokens([s, sInline], (sInline.c6))}>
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

                    {/* Add to Stacks（官方规则：Stack 播放时只对兼容 Loop 开放 +） */}
                    {(() => {
                      const compat = isCompatibleLoopForStack(sample as never, stacksEngineState.bpm);
                      const blockedByCompat = stacksEngineState.playing && !compat.ok;
                      const tip = blockedByCompat
                        ? (compat.reason || '不兼容当前 Stack')
                        : stacksEngineState.playing
                          ? '加入当前 Stacks（已自动对齐速度与调性）'
                          : '加入 Stacks（点击播放 Stack 时只显示兼容 Loop）';
                      return (
                        <Tooltip title={tip}>
                          <button
                            type="button"
                            onClick={() => addOnlineSampleToStacks(sample as never)}
                            disabled={blockedByCompat}
                            className={s.downloadBtn}
                            style={blockedByCompat ? { opacity: 0.32, cursor: 'not-allowed' } : undefined}
                            data-add-stacks-btn={sample.id}
                            data-stacks-compat={compat.ok ? 'true' : 'false'}
                            aria-label="加入 Stacks"
                            data-ui={uiClassTokens([s, sInline], (s.downloadBtn))}
                          >
                            <LineIcon name="plus" size={14} />
                          </button>
                        </Tooltip>
                      );
                    })()}

                    {/* Download */}
                    <button
                      onClick={() => handleDownload(sample)}
                      data-download-btn={sample.id}
                      className={s.downloadBtn}
                      disabled={!sample.downloadUrl || downloadingIds.has(sample.id)}
                      title={t('onlineSample.download')}
                      aria-label={t('onlineSample.download')}
                     data-ui={uiClassTokens([s, sInline], (s.downloadBtn))}>
                      {downloadingIds.has(sample.id) ? <InlineLoader size="small" /> : <DownloadOutlined />}
                    </button>
                  </div>
                );
              })}
            </div>

            {hasMore && (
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

  const displayBadge = transposedKey ? toCompactKey(transposedKey) : (hasKeyBadge && label ? label : '变调');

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
        title="点击变调（支持拖到 DAW 并自动改文件名调性）"
        onClick={(e) => { e.stopPropagation(); }}
       data-ui={uiClassTokens([s, sInline], (`${hasKeyBadge ? s.pill + ' ' + s.pillKey : s.licenseTag} ${sInline.p2}`))}>
        {displayBadge}
      </span>
    </Popover>
  );
};

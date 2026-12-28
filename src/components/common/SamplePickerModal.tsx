/**
 * SamplePickerModal — shared, searchable, previewable sample picker used by both
 * the Step Sequencer tracks and the Drum Pad grid.
 *
 * Improvements over the old inline `<button>` lists:
 *  - Server-side search (FTS) + server-side category filtering — never loads 40k rows.
 *  - Virtualized list with infinite paging — smooth with thousands of samples.
 *  - Tabs: 推荐音色 (filtered by instrument category/keywords) / 全部采样 / 我的收藏.
 *  - Single click (or ▶ button) auditions the sample through ONE shared AudioContext;
 *    double-click or “选用” commits it.
 *  - Explicit loading / error states; never silently swallows decode failures.
 */
import { uiClassTokens } from '../../utils/uiClassTokens'
import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { FixedSizeList as List } from 'react-window';
import AutoSizer from 'react-virtualized-auto-sizer';
import { CaretRightOutlined, PauseOutlined } from '@ant-design/icons';
import { useModalPresence } from '../../hooks/useModalPresence';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { useInfiniteQuery, useQuery, keepPreviousData } from '@tanstack/react-query';
import { feedback } from '../../utils/feedback';
import { ipcClient } from '../../services/ipcClient';
import { AudioContextManager } from '../../services/audioContextManager';
import { getSampleSearchHints, type SampleSearchHints } from '../../utils/sampleFilter';
import type { Category, Sample } from '@shared/types/sample.types';
import s from './SamplePickerModal.module.css';

export interface PickedSample {
  id: number;
  filePath: string;
  fileName: string;
}

interface SamplePickerModalProps {
  open: boolean;
  title?: string;
  /** Instrument / track label, e.g. "Kick" or "Hi-Hat". */
  targetLabel: string;
  /** Optional explicit hints; derived from targetLabel when omitted. */
  hints?: SampleSearchHints;
  trackType?: 'drum' | 'loop';
  currentFilePath?: string;
  onClose: () => void;
  /** Commit handler. Returning `false` (or throwing) keeps the modal open so the user can retry. */
  onSelect: (sample: PickedSample) => Promise<boolean | void> | boolean | void;
}

type PickerTab = 'recommended' | 'all' | 'favorites';

const PAGE_SIZE = 80;
const MAX_PREVIEW_SECONDS = 5;

export const SamplePickerModal: React.FC<SamplePickerModalProps> = ({
  open,
  title,
  targetLabel,
  hints,
  trackType,
  currentFilePath,
  onClose,
  onSelect,
}) => {
  const resolvedHints = useMemo(
    () => hints ?? getSampleSearchHints(targetLabel, trackType),
    [hints, targetLabel, trackType],
  );

  const { mounted, leaving } = useModalPresence(open);
  const cardRef = useRef<HTMLDivElement>(null);
  const [tab, setTab] = useState<PickerTab>('recommended');
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [previewingId, setPreviewingId] = useState<number | null>(null);
  const [assigning, setAssigning] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  useFocusTrap({ active: mounted, containerRef: cardRef, initialFocusRef: searchInputRef });

  // Preview audio resources (shared AudioContext, dedicated gain node so master volume is respected independently)
  const previewGainRef = useRef<GainNode | null>(null);
  const previewSourceRef = useRef<AudioBufferSourceNode | null>(null);
  const previewBufferCacheRef = useRef<Map<string, AudioBuffer>>(new Map());
  const previewTokenRef = useRef(0);

  const stopPreview = useCallback(() => {
    previewTokenRef.current++;
    const src = previewSourceRef.current;
    previewSourceRef.current = null;
    if (src) {
      try { src.onended = null; src.stop(); } catch { /* already stopped */ }
      try { src.disconnect(); } catch { /* ignore */ }
    }
    setPreviewingId(null);
  }, []);

  useEffect(() => {
    if (!open) return;
    // Reset state each time the modal opens for a (potentially different) track.
    setTab('recommended');
    setQuery('');
    setDebouncedQuery('');
    setSelectedId(null);
    setAssigning(false);
  }, [open, targetLabel]);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedQuery(query.trim()), 200);
    return () => clearTimeout(t);
  }, [query]);

  // Clean up audio on close/unmount
  useEffect(() => {
    if (!open) {
      stopPreview();
      if (previewGainRef.current) {
        try { previewGainRef.current.disconnect(); } catch { /* ignore */ }
        previewGainRef.current = null;
      }
    }
    return () => {
      stopPreview();
      if (previewGainRef.current) {
        try { previewGainRef.current.disconnect(); } catch { /* ignore */ }
        previewGainRef.current = null;
      }
    };
  }, [open, stopPreview]);

  const { data: categories = [] } = useQuery<Category[]>({
    queryKey: ['categories', 'v2'],
    queryFn: () => ipcClient.getCategories(),
    enabled: open,
    staleTime: 60_000,
  });

  const recommendedCategoryIds = useMemo(() => {
    if (resolvedHints.categoryNames.length === 0) return [];
    const names = new Set(resolvedHints.categoryNames.map((n) => n.toLowerCase()));
    const ids: number[] = [];
    for (const c of categories) {
      if (names.has(c.name.toLowerCase())) ids.push(c.id);
    }
    return ids;
  }, [categories, resolvedHints]);

  const { data: searchData, isLoading, isError, fetchNextPage, hasNextPage, isFetchingNextPage } = useInfiniteQuery({
    queryKey: ['samplePicker', tab, debouncedQuery, recommendedCategoryIds.join(',')],
    enabled: open,
    initialPageParam: 0,
    placeholderData: keepPreviousData,
    queryFn: async ({ pageParam }: { pageParam: number }) => {
      if (tab === 'favorites') {
        if (pageParam > 0) return { items: [] as Sample[], total: 0, fallbackUsed: false };
        const all = await ipcClient.getFavorites();
        const items = debouncedQuery
          ? all.filter((f) => f.fileName.toLowerCase().includes(debouncedQuery.toLowerCase()))
          : all;
        return { items, total: items.length, fallbackUsed: false };
      }
      if (tab === 'recommended') {
        const categoryIds = recommendedCategoryIds.length > 0 ? recommendedCategoryIds : undefined;
        if (categoryIds || resolvedHints.categoryNames.length > 0) {
          const res = await ipcClient.searchSamples({
            query: debouncedQuery || undefined,
            categoryIds,
            fileType: 'audio',
            limit: PAGE_SIZE,
            offset: pageParam,
            sortField: 'fileName',
            sortDirection: 'asc',
          });
          // If category filter yields nothing on page 1 (e.g. library wasn't classified), fall back to filename keywords.
          if (res.items.length === 0 && pageParam === 0 && !debouncedQuery) {
            for (const kw of resolvedHints.keywords) {
              const kwRes = await ipcClient.searchSamples({
                query: kw,
                fileType: 'audio',
                limit: PAGE_SIZE,
                offset: 0,
                sortField: 'fileName',
                sortDirection: 'asc',
              });
              if (kwRes.items.length > 0) return { ...kwRes, fallbackUsed: true };
            }
            const allRes = await ipcClient.searchSamples({ fileType: 'audio', limit: PAGE_SIZE, offset: 0, sortField: 'fileName', sortDirection: 'asc' });
            return { ...allRes, fallbackUsed: true };
          }
          return { ...res, fallbackUsed: false };
        }
        // No category hint (custom track name) → search filename by hint keywords + user query
        const kw = debouncedQuery || resolvedHints.keywords[0] || '';
        return { ...(await ipcClient.searchSamples({
          query: kw || undefined,
          fileType: 'audio',
          limit: PAGE_SIZE,
          offset: pageParam,
          sortField: 'fileName',
          sortDirection: 'asc',
        })), fallbackUsed: !debouncedQuery };
      }
      return { ...(await ipcClient.searchSamples({
        query: debouncedQuery || undefined,
        fileType: 'audio',
        limit: PAGE_SIZE,
        offset: pageParam,
        sortField: 'fileName',
        sortDirection: 'asc',
      })), fallbackUsed: false };
    },
    getNextPageParam: (lastPage, allPages) => {
      if (tab === 'favorites') return undefined;
      const loaded = allPages.reduce((n, p) => n + (p?.items?.length ?? 0), 0);
      return loaded < (lastPage?.total ?? 0) && (lastPage?.items?.length ?? 0) > 0 ? loaded : undefined;
    },
  });

  const items = useMemo(() => searchData?.pages.flatMap((p) => p.items) ?? [], [searchData]);
  const totalCount = searchData?.pages?.[0]?.total ?? 0;
  const fallbackUsed = Boolean(searchData?.pages?.[0]?.fallbackUsed);

  // Default highlight the currently assigned sample (or first row) for Enter-to-apply.
  useEffect(() => {
    if (!open || items.length === 0) return;
    if (selectedId !== null && items.some((i) => i.id === selectedId)) return;
    const current = currentFilePath ? items.find((i) => i.filePath === currentFilePath) : undefined;
    setSelectedId(current ? current.id : items[0].id);
    // Auto-select first item only; don't auto-preview (user clicks to audition).
  }, [items, selectedId, currentFilePath, open]);

  const selectedSample = useMemo(() => items.find((i) => i.id === selectedId) ?? null, [items, selectedId]);

  const previewSample = useCallback(async (sample: Sample) => {
    const ctx = AudioContextManager.getContext();
    if (ctx.state === 'suspended') await ctx.resume();
    if (!previewGainRef.current) {
      const gain = ctx.createGain();
      gain.gain.value = 0.9;
      gain.connect(ctx.destination);
      previewGainRef.current = gain;
    }

    // Toggle off if clicking the sample that is already playing.
    if (previewingId === sample.id && previewSourceRef.current) {
      stopPreview();
      return;
    }
    stopPreview();

    const myToken = previewTokenRef.current;
    try {
      let buffer = previewBufferCacheRef.current.get(sample.filePath);
      if (!buffer) {
        const arr = await ipcClient.getAudioBuffer(sample.filePath);
        const copy = arr instanceof ArrayBuffer ? arr.slice(0) : new Uint8Array(arr).slice().buffer;
        buffer = await ctx.decodeAudioData(copy as ArrayBuffer);
        const cache = previewBufferCacheRef.current;
        cache.set(sample.filePath, buffer);
        if (cache.size > 24) {
          const oldestKey = cache.keys().next().value;
          if (oldestKey) cache.delete(oldestKey);
        }
      }
      if (myToken !== previewTokenRef.current) return; // another preview started meanwhile

      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.connect(previewGainRef.current!);
      src.onended = () => {
        if (previewSourceRef.current === src) {
          previewSourceRef.current = null;
          setPreviewingId(null);
        }
        try { src.disconnect(); } catch { /* ignore */ }
      };
      previewSourceRef.current = src;
      setPreviewingId(sample.id);
      src.start(0, 0, Math.min(MAX_PREVIEW_SECONDS, buffer.duration || MAX_PREVIEW_SECONDS));
    } catch (err) {
      setPreviewingId(null);
      feedback.toast.error(`试听失败：${sample.fileName}`, { description: (err as Error)?.message?.slice(0, 120) });
    }
  }, [previewingId, stopPreview]);

  const commitSelection = useCallback(async (sample: PickedSample | Sample | null) => {
    if (!sample || assigning) return;
    setAssigning(true);
    stopPreview();
    try {
      const result = await onSelect({
        id: sample.id,
        filePath: sample.filePath,
        fileName: sample.fileName,
      });
      if (result !== false) {
        onClose();
      }
    } catch (err) {
      feedback.toast.error('加载音色失败', { description: (err as Error)?.message?.slice(0, 140) });
    } finally {
      setAssigning(false);
    }
  }, [assigning, onSelect, onClose, stopPreview]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      } else if (e.key === 'Enter' && document.activeElement !== searchInputRef.current && selectedSample) {
        // Enter from list context applies selected sample
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        if (items.length === 0) return;
        const idx = items.findIndex((i) => i.id === selectedId);
        const next = e.key === 'ArrowDown' ? Math.min(items.length - 1, idx + 1) : Math.max(0, idx - 1);
        if (next >= 0 && items[next]) {
          setSelectedId(items[next].id);
          void previewSample(items[next]);
          if (next >= items.length - 15 && hasNextPage && !isFetchingNextPage) void fetchNextPage();
        }
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, onClose, items, selectedId, selectedSample, previewSample, hasNextPage, isFetchingNextPage, fetchNextPage]);

  if (!mounted) return null;

  const hintText = tab === 'recommended'
    ? (fallbackUsed
        ? `推荐分类暂无匹配采样，已回退为关键词「${resolvedHints.keywords[0] || resolvedHints.label}」或全部音频`
        : `按「${resolvedHints.label}」分类筛选 · 可输入关键词缩小范围`)
    : tab === 'favorites' ? '仅显示收藏的音频采样' : '全库音频采样 · 支持文件名搜索';

  const rowRenderer = ({ index, style }: { index: number; style: React.CSSProperties }) => {
    const sample = items[index];
    if (!sample) return null;
    const isSelected = selectedId === sample.id;
    const isCurrent = Boolean(currentFilePath && sample.filePath === currentFilePath);
    const isPlayingPreview = previewingId === sample.id;
    return (
      <div
        role="option"
        aria-selected={isSelected}
        tabIndex={0}
        style={{ ...style, marginLeft: 6, marginRight: 6, width: 'calc(100% - 12px)' }}
        className={`${s.row} ${isSelected ? s.rowSelected : ''}`}
        onClick={() => {
          setSelectedId(sample.id);
          void previewSample(sample);
        }}
        onDoubleClick={() => { void commitSelection(sample); }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && e.target === e.currentTarget) {
            e.preventDefault();
            e.stopPropagation();
            void commitSelection(sample);
          }
        }}
        title={`${sample.fileName}\n单击试听，双击直接选用`}
       data-ui={uiClassTokens([s], (`${s.row} ${isSelected ? s.rowSelected : ''}`))}>
        <button
          type="button"
          tabIndex={-1}
          className={`${s.playBtn} ${isPlayingPreview ? s.playBtnPlaying : ''}`}
          onClick={(e) => { e.stopPropagation(); setSelectedId(sample.id); void previewSample(sample); }}
          aria-label="试听"
         data-ui={uiClassTokens([s], (`${s.playBtn} ${isPlayingPreview ? s.playBtnPlaying : ''}`))}>
          {isPlayingPreview ? <PauseOutlined /> : <CaretRightOutlined />}
        </button>
        <span className={s.info} data-ui={uiClassTokens([s], (s.info))}>
          <span className={s.fileName} data-ui={uiClassTokens([s], (s.fileName))}>{sample.fileName}</span>
          <span className={s.meta} data-ui={uiClassTokens([s], (s.meta))}>
            {[sample.duration > 0 ? `${sample.duration.toFixed(2)}s` : '', sample.bpm ? `${Math.round(sample.bpm)} BPM` : '', sample.key || ''].filter(Boolean).join(' · ') || '音频采样'}
          </span>
        </span>
        {isCurrent && <span className={s.badge} data-ui={uiClassTokens([s], (s.badge))}>当前</span>}
        <button
          type="button"
          disabled={assigning}
          className={s.assignBtn}
          onClick={(e) => { e.stopPropagation(); setSelectedId(sample.id); void commitSelection(sample); }}
         data-ui={uiClassTokens([s], (s.assignBtn))}>
          选用
        </button>
      </div>
    );
  };

  return createPortal(
    <div className={`${s.overlay} sh-modal-backdrop`} data-modal-state={leaving ? 'leaving' : 'open'} onMouseDown={(e) => { if (!leaving && e.target === e.currentTarget) onClose(); }} data-ui={uiClassTokens([s], (`${s.overlay} sh-modal-backdrop`))}>
      <div ref={cardRef} tabIndex={-1} className={`${s.card} sh-modal-card`} data-modal-state={leaving ? 'leaving' : 'open'} role="dialog" aria-modal="true" aria-label={title || '选择音色'} data-ui={uiClassTokens([s], (`${s.card} sh-modal-card`))}>
        <div className={s.header} data-ui={uiClassTokens([s], (s.header))}>
          <h3 className={s.title} data-ui={uiClassTokens([s], (s.title))}>
            {title || '选择音色'}
            <span className={s.subtitle} data-ui={uiClassTokens([s], (s.subtitle))}>目标轨道 / 打击垫：{targetLabel}</span>
          </h3>
          <button type="button" className={s.closeBtn} onClick={onClose} aria-label="关闭" data-ui={uiClassTokens([s], (s.closeBtn))}>×</button>
        </div>

        <div className={s.toolbar} data-ui={uiClassTokens([s], (s.toolbar))}>
          <input
            ref={searchInputRef}
            className={s.searchInput}
            placeholder="输入文件名关键词搜索（如 kick 140、trap hat）…"
            value={query}
            onChange={(e) => {
              const next = e.target.value;
              setQuery(next);
              // Typing a keyword always searches the whole library ("全部采样")
              // instead of silently intersecting with the track's category.
              if (next.trim().length > 0 && tab === 'recommended') setTab('all');
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                if (selectedSample) void commitSelection(selectedSample);
              }
            }}
           data-ui={uiClassTokens([s], (s.searchInput))}/>
          <div className={s.tabs} data-ui={uiClassTokens([s], (s.tabs))}>
            <button type="button" className={`${s.tab} ${tab === 'recommended' ? s.tabActive : ''}`} onClick={() => setTab('recommended')} data-ui={uiClassTokens([s], (`${s.tab} ${tab === 'recommended' ? s.tabActive : ''}`))}>
              推荐 · {resolvedHints.label}
            </button>
            <button type="button" className={`${s.tab} ${tab === 'all' ? s.tabActive : ''}`} onClick={() => setTab('all')} data-ui={uiClassTokens([s], (`${s.tab} ${tab === 'all' ? s.tabActive : ''}`))}>
              全部采样
            </button>
            <button type="button" className={`${s.tab} ${tab === 'favorites' ? s.tabActive : ''}`} onClick={() => setTab('favorites')} data-ui={uiClassTokens([s], (`${s.tab} ${tab === 'favorites' ? s.tabActive : ''}`))}>
              收藏
            </button>
          </div>
        </div>

        <div className={s.hintLine} data-ui={uiClassTokens([s], (s.hintLine))}>
          <span>{hintText}</span>
          <span>{totalCount > 0 ? `${totalCount.toLocaleString()} 个匹配` : ''}</span>
        </div>

        <div className={s.body} data-ui={uiClassTokens([s], (s.body))}>
          {isLoading ? (
            <div className={s.loading} data-ui={uiClassTokens([s], (s.loading))}>正在搜索采样…</div>
          ) : isError ? (
            <div className={s.empty} data-ui={uiClassTokens([s], (s.empty))}>加载列表失败，请检查曲库数据库后重试。</div>
          ) : items.length === 0 ? (
            <div className={s.empty} data-ui={uiClassTokens([s], (s.empty))}>
              <span>{tab === 'recommended' && debouncedQuery ? '推荐分类内没有匹配这个关键词的采样' : '没有找到匹配的音频采样'}</span>
              {tab === 'recommended' && debouncedQuery && (
                <button type="button" className={s.btn} onClick={() => setTab('all')} data-ui={uiClassTokens([s], (s.btn))}>去「全部采样」搜索</button>
              )}
            </div>
          ) : (
            <AutoSizer disableWidth>
              {({ height }) => (
                <List
                  height={height}
                  itemCount={items.length}
                  itemSize={52}
                  width="100%"
                  overscanCount={8}
                  onItemsRendered={({ visibleStopIndex }) => {
                    if (hasNextPage && !isFetchingNextPage && visibleStopIndex >= items.length - 20) {
                      void fetchNextPage();
                    }
                  }}
                >
                  {rowRenderer}
                </List>
              )}
            </AutoSizer>
          )}
        </div>

        <div className={s.footer} data-ui={uiClassTokens([s], (s.footer))}>
          <span className={s.statusText} title={selectedSample?.fileName} data-ui={uiClassTokens([s], (s.statusText))}>
            {selectedSample ? `已选：${selectedSample.fileName}` : '单击任意行可试听，双击直接选用'}
          </span>
          <div className={s.actions} data-ui={uiClassTokens([s], (s.actions))}>
            <button type="button" className={s.btn} onClick={onClose} disabled={assigning} data-ui={uiClassTokens([s], (s.btn))}>取消</button>
            <button
              type="button"
              className={`${s.btn} ${s.btnPrimary}`}
              disabled={!selectedSample || assigning}
              onClick={() => { void commitSelection(selectedSample); }}
             data-ui={uiClassTokens([s], (`${s.btn} ${s.btnPrimary}`))}>
              {assigning ? '加载中…' : '使用此音色'}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
};

export default SamplePickerModal;

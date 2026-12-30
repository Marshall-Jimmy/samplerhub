/**
 * SamplePickerModal — shared, searchable, previewable sample picker used by both
 * the Step Sequencer tracks and the Drum Pad grid.
 *
 * 性能与体验设计：
 *  - 本地搜索走服务端 FTS/分类分页 + react-window 虚拟列表；收藏也走服务端分页（不再拉全表前端 filter）。
 *  - 试听与选用共用全局共享解码缓存（sampleAudioCache，LRU + in-flight 并发去重），
 *    试听过的音色点「选用」零额外解码瞬间完成；按住方向键扫列表时微防抖，不堆积解码任务。
 *  - 第 4 个标签页「在线」可直接搜索 Splice（实验性门禁）或免登录 LotsOfSounds 并一键绑定到轨道/鼓垫。
 *  - 所有播放挂在共享 AudioContext 下，且每次使用前校验 GainNode 所属 context 未过期。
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
import { loadSampleAudioBuffer } from '../../services/audio/sampleAudioCache';
import { getSampleSearchHints, type SampleSearchHints } from '../../utils/sampleFilter';
import { persistOnlineSampleAudio, stripAudioExt } from '../../services/musicBridge';
import { sendMusicBridge } from '../../services/musicBridge';
import type { OnlineSampleItem } from '../../services/stacks/stackTypes';
import type { Category, Sample } from '@shared/types/sample.types';
import { OnlinePickerPanel } from './OnlinePickerPanel';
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

type PickerTab = 'recommended' | 'all' | 'favorites' | 'online';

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
  const [selectedOnlineKey, setSelectedOnlineKey] = useState<string | null>(null);
  const [selectedOnline, setSelectedOnline] = useState<OnlineSampleItem | null>(null);
  const [previewingKey, setPreviewingKey] = useState<string | null>(null);
  const [assigning, setAssigning] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  useFocusTrap({ active: mounted, containerRef: cardRef, initialFocusRef: searchInputRef });

  // Preview audio resources (共享 AudioContext，但用独立的 GainNode，关闭弹窗只断开自己的 Gain)
  const previewGainRef = useRef<GainNode | null>(null);
  const previewSourceRef = useRef<AudioBufferSourceNode | null>(null);
  const previewTokenRef = useRef(0);
  const keyboardPreviewTimerRef = useRef<number | null>(null);

  const stopPreview = useCallback(() => {
    previewTokenRef.current++;
    if (keyboardPreviewTimerRef.current !== null) {
      window.clearTimeout(keyboardPreviewTimerRef.current);
      keyboardPreviewTimerRef.current = null;
    }
    const src = previewSourceRef.current;
    previewSourceRef.current = null;
    if (src) {
      try { src.onended = null; src.stop(); } catch { /* already stopped */ }
      try { src.disconnect(); } catch { /* ignore */ }
    }
    setPreviewingKey(null);
  }, []);

  useEffect(() => {
    if (!open) return;
    setTab('recommended');
    setQuery('');
    setDebouncedQuery('');
    setSelectedId(null);
    setSelectedOnlineKey(null);
    setSelectedOnline(null);
    setAssigning(false);
  }, [open, targetLabel]);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedQuery(query.trim()), 200);
    return () => clearTimeout(t);
  }, [query]);

  // Clean up audio on close/unmount
  useEffect(() => {
    const cleanupAudio = () => {
      stopPreview();
      if (previewGainRef.current) {
        try { previewGainRef.current.disconnect(); } catch { /* ignore */ }
        previewGainRef.current = null;
      }
    };
    if (!open) cleanupAudio();
    return () => cleanupAudio();
  }, [open, stopPreview]);

  const switchTab = useCallback((next: PickerTab) => {
    setTab(next);
    stopPreview();
    setSelectedOnlineKey(null);
    setSelectedOnline(null);
  }, [stopPreview]);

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

  const recCatKey = recommendedCategoryIds.join(',');

  const { data: searchData, isLoading, isError, fetchNextPage, hasNextPage, isFetchingNextPage } = useInfiniteQuery({
    queryKey: ['samplePicker', tab, debouncedQuery, recCatKey],
    enabled: open && tab !== 'online',
    initialPageParam: 0,
    placeholderData: keepPreviousData,
    queryFn: async ({ pageParam }: { pageParam: number }) => {
      if (tab === 'favorites') {
        // 收藏同样走服务端分页（支持关键词搜索），不再一次拉全量收藏到前端 filter
        return { ...(await ipcClient.searchSamples({
          isFavorite: true,
          query: debouncedQuery || undefined,
          fileType: 'audio',
          limit: PAGE_SIZE,
          offset: pageParam,
          sortField: 'fileName',
          sortDirection: 'asc',
        })), fallbackUsed: false };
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
          // 仅首页未命中分类时才回退关键词/全库（查询关键词时也触发回退以便搜到跨分类音色）
          if (res.items.length === 0 && pageParam === 0) {
            for (const kw of (debouncedQuery ? [debouncedQuery] : resolvedHints.keywords)) {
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
            const allRes = await ipcClient.searchSamples({ query: debouncedQuery || undefined, fileType: 'audio', limit: PAGE_SIZE, offset: 0, sortField: 'fileName', sortDirection: 'asc' });
            return { ...allRes, fallbackUsed: true };
          }
          return { ...res, fallbackUsed: false };
        }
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
  }, [items, selectedId, currentFilePath, open]);

  const selectedSample = useMemo(() => items.find((i) => i.id === selectedId) ?? null, [items, selectedId]);

  const ensurePreviewGain = useCallback((ctx: AudioContext): GainNode => {
    if (!previewGainRef.current || previewGainRef.current.context !== ctx) {
      if (previewGainRef.current) {
        try { previewGainRef.current.disconnect(); } catch { /* ignore */ }
      }
      const gain = ctx.createGain();
      gain.gain.value = 0.9;
      gain.connect(ctx.destination);
      previewGainRef.current = gain;
    }
    return previewGainRef.current;
  }, []);

  const playBufferWithToken = useCallback(async (buffer: AudioBuffer, key: string, myToken: number) => {
    if (myToken !== previewTokenRef.current) return;
    const ctx = AudioContextManager.getContext();
    if (ctx.state === 'suspended') await ctx.resume();
    if (myToken !== previewTokenRef.current) return;
    const gain = ensurePreviewGain(ctx);
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(gain);
    src.onended = () => {
      if (previewSourceRef.current === src) {
        previewSourceRef.current = null;
        setPreviewingKey(null);
      }
      try { src.disconnect(); } catch { /* ignore */ }
    };
    previewSourceRef.current = src;
    setPreviewingKey(key);
    src.start(0, 0, Math.min(MAX_PREVIEW_SECONDS, buffer.duration || MAX_PREVIEW_SECONDS));
  }, [ensurePreviewGain]);

  const previewSample = useCallback(async (sample: Sample) => {
    const key = `file:${sample.filePath}`;
    if (previewingKey === key && previewSourceRef.current) {
      stopPreview();
      return;
    }
    stopPreview();
    const myToken = previewTokenRef.current;
    try {
      const buffer = await loadSampleAudioBuffer(sample.filePath);
      await playBufferWithToken(buffer, key, myToken);
    } catch (err) {
      if (myToken !== previewTokenRef.current) return;
      setPreviewingKey(null);
      feedback.toast.error(`试听失败：${sample.fileName}`, { description: (err as Error)?.message?.slice(0, 120) });
    }
  }, [previewingKey, stopPreview, playBufferWithToken]);

  const previewOnline = useCallback((item: OnlineSampleItem) => {
    const key = `online:${item.source}:${item.id}`;
    if (previewingKey === key && previewSourceRef.current) {
      stopPreview();
      return;
    }
    stopPreview();
    const myToken = previewTokenRef.current;
    void (async () => {
      try {
        const rawUrl = item.previewUrl || item.downloadUrl || '';
        if (!rawUrl) throw new Error('该采样暂无可试听地址');
        const { previewUrl } = rawUrl.startsWith('online-preview://')
          ? { previewUrl: rawUrl }
          : await ipcClient.onlineCachePreview(rawUrl, item.source, item.name);
        if (myToken !== previewTokenRef.current) return;
        const buffer = await loadSampleAudioBuffer(previewUrl);
        await playBufferWithToken(buffer, key, myToken);
      } catch (err) {
        if (myToken !== previewTokenRef.current) return;
        setPreviewingKey(null);
        feedback.toast.error(`试听失败：${item.name}`, { description: (err as Error)?.message?.slice(0, 120) });
      }
    })();
  }, [previewingKey, stopPreview, playBufferWithToken]);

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

  const commitOnlineSelection = useCallback(async (item: OnlineSampleItem | null) => {
    if (!item || assigning) return;
    setAssigning(true);
    stopPreview();
    const toastId = feedback.toast.loading(`正在准备音色：${item.name}`);
    try {
      // 持久化到本地应用音频目录（内容哈希去重），避免 20 分钟预览缓存过期后轨道/Pad 变哑巴
      const localPath = await persistOnlineSampleAudio(item);
      const result = await onSelect({
        id: 0,
        filePath: localPath,
        fileName: stripAudioExt(item.name),
      });
      if (result !== false) {
        feedback.toast.success(`已选用音色：${stripAudioExt(item.name)}`, { id: toastId });
        onClose();
      } else {
        feedback.toast.info('已取消选用', { id: toastId });
      }
    } catch (err) {
      const msg = (err as Error)?.message?.slice(0, 140) || '请稍后重试';
      feedback.toast.error(`在线音色加载失败：${msg}`, { id: toastId });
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
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        if (tab === 'online') return;
        if (items.length === 0) return;
        e.preventDefault();
        const idx = items.findIndex((i) => i.id === selectedId);
        const next = e.key === 'ArrowDown' ? Math.min(items.length - 1, Math.max(0, idx + 1)) : Math.max(0, idx - 1);
        if (next >= 0 && items[next]) {
          const nextSample = items[next];
          setSelectedId(nextSample.id);
          // 按住方向键连续移动时微防抖：只在按键停顿后试听最终停留的音色，避免堆积解码任务
          if (keyboardPreviewTimerRef.current !== null) window.clearTimeout(keyboardPreviewTimerRef.current);
          keyboardPreviewTimerRef.current = window.setTimeout(() => {
            keyboardPreviewTimerRef.current = null;
            void previewSample(nextSample);
          }, 90);
          if (next >= items.length - 15 && hasNextPage && !isFetchingNextPage) void fetchNextPage();
        }
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, onClose, items, selectedId, tab, previewSample, hasNextPage, isFetchingNextPage, fetchNextPage]);

  if (!mounted) return null;

  const hintText = tab === 'recommended'
    ? (fallbackUsed
        ? `推荐分类暂无匹配采样，已回退为关键词「${resolvedHints.keywords[0] || resolvedHints.label}」或全部音频`
        : `按「${resolvedHints.label}」分类筛选 · 可输入关键词缩小范围`)
    : tab === 'favorites' ? '仅显示收藏的音频采样' : tab === 'online' ? '在线预览试听后一键下载绑定到目标' : '全库音频采样 · 支持文件名搜索';

  const activeFooterName = tab === 'online'
    ? (selectedOnline ? selectedOnline.name : '')
    : (selectedSample ? selectedSample.fileName : '');

  const rowRenderer = ({ index, style }: { index: number; style: React.CSSProperties }) => {
    const sample = items[index];
    if (!sample) return null;
    const isSelected = selectedId === sample.id;
    const isCurrent = Boolean(currentFilePath && sample.filePath === currentFilePath);
    const isPlayingPreview = previewingKey === `file:${sample.filePath}`;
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
            placeholder={tab === 'online' ? '搜索在线音色（如 kick 808 / clap 90s）…' : '输入文件名关键词搜索（如 kick 140、trap hat）…'}
            value={query}
            onChange={(e) => {
              const next = e.target.value;
              setQuery(next);
              // 本地模式下输入关键词默认切到全库搜（在线模式保留当前在线渠道搜）
              if (tab !== 'online' && next.trim().length > 0 && tab === 'recommended') setTab('all');
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                if (tab === 'online') void commitOnlineSelection(selectedOnline);
                else if (selectedSample) void commitSelection(selectedSample);
              }
            }}
           data-ui={uiClassTokens([s], (s.searchInput))}/>
          <div className={s.tabs} data-ui={uiClassTokens([s], (s.tabs))}>
            <button type="button" className={`${s.tab} ${tab === 'recommended' ? s.tabActive : ''}`} onClick={() => switchTab('recommended')} data-ui={uiClassTokens([s], (`${s.tab} ${tab === 'recommended' ? s.tabActive : ''}`))}>
              推荐 · {resolvedHints.label}
            </button>
            <button type="button" className={`${s.tab} ${tab === 'all' ? s.tabActive : ''}`} onClick={() => switchTab('all')} data-ui={uiClassTokens([s], (`${s.tab} ${tab === 'all' ? s.tabActive : ''}`))}>
              全部采样
            </button>
            <button type="button" className={`${s.tab} ${tab === 'favorites' ? s.tabActive : ''}`} onClick={() => switchTab('favorites')} data-ui={uiClassTokens([s], (`${s.tab} ${tab === 'favorites' ? s.tabActive : ''}`))}>
              收藏
            </button>
            <button type="button" className={`${s.tab} ${tab === 'online' ? s.tabActive : ''}`} onClick={() => switchTab('online')} data-testid="picker-online-tab" data-ui={uiClassTokens([s], (`${s.tab} ${tab === 'online' ? s.tabActive : ''}`))}>
              在线
            </button>
          </div>
        </div>

        {tab !== 'online' && (
          <div className={s.hintLine} data-ui={uiClassTokens([s], (s.hintLine))}>
            <span>{hintText}</span>
            <span>{totalCount > 0 ? `${totalCount.toLocaleString()} 个匹配` : ''}</span>
          </div>
        )}

        {tab === 'online' ? (
          <OnlinePickerPanel
            query={debouncedQuery}
            targetLabel={targetLabel}
            trackType={trackType}
            selectedOnlineKey={selectedOnlineKey}
            previewingKey={previewingKey ? previewingKey.replace(/^online:/, '') : null}
            onSelectOnlineKey={(key, item) => { setSelectedOnlineKey(key); setSelectedOnline(item || null); }}
            onPreviewOnline={previewOnline}
            onAssignOnline={(item) => void commitOnlineSelection(item)}
            onOpenSettings={() => {
              void sendMusicBridge('main', 'openSettings', { tab: 'general' });
            }}
          />
        ) : (
          <div className={s.body} data-ui={uiClassTokens([s], (s.body))}>
            {isLoading ? (
              <div className={s.loading} data-ui={uiClassTokens([s], (s.loading))}>正在搜索采样…</div>
            ) : isError ? (
              <div className={s.empty} data-ui={uiClassTokens([s], (s.empty))}>加载列表失败，请检查曲库数据库后重试。</div>
            ) : items.length === 0 ? (
              <div className={s.empty} data-ui={uiClassTokens([s], (s.empty))}>
                <span>{tab === 'recommended' && debouncedQuery ? '推荐分类内没有匹配这个关键词的采样' : '没有找到匹配的音频采样'}</span>
                {tab === 'recommended' && debouncedQuery && (
                  <button type="button" className={s.btn} onClick={() => switchTab('all')} data-ui={uiClassTokens([s], (s.btn))}>去「全部采样」搜索</button>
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
        )}

        <div className={s.footer} data-ui={uiClassTokens([s], (s.footer))}>
          <span className={s.statusText} title={activeFooterName} data-ui={uiClassTokens([s], (s.statusText))}>
            {activeFooterName ? `已选：${activeFooterName}` : '单击任意行可试听，双击直接选用'}
          </span>
          <div className={s.actions} data-ui={uiClassTokens([s], (s.actions))}>
            <button type="button" className={s.btn} onClick={onClose} disabled={assigning} data-ui={uiClassTokens([s], (s.btn))}>取消</button>
            <button
              type="button"
              className={`${s.btn} ${s.btnPrimary}`}
              disabled={tab === 'online' ? (!selectedOnline || assigning) : (!selectedSample || assigning)}
              onClick={() => { if (tab === 'online') void commitOnlineSelection(selectedOnline); else void commitSelection(selectedSample); }}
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

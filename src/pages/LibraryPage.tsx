import { uiClassTokens } from '../utils/uiClassTokens'
import React, { useState, useCallback, useEffect, useRef, useMemo } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Input, Button, Dropdown } from 'antd';
import { useTranslation } from 'react-i18next';
import { handleIpcError } from '../utils/ipcError';
import { tr } from '../i18n/uiLang';
import { feedback } from '../utils/feedback';
import { useKeyboardShortcuts } from '../hooks/useKeyboardShortcuts';
import {
  UnorderedListOutlined,
  SoundOutlined,
  DeleteOutlined,
  TagOutlined,
  FolderOutlined,
  CopyOutlined,
  SelectOutlined,
  PlayCircleOutlined,
  HeartOutlined,
  HeartFilled,
  FolderOpenOutlined,
  InfoCircleOutlined,
  DesktopOutlined,
  ClockCircleOutlined,
  CloseCircleOutlined,
  FileZipOutlined,
  CheckOutlined,
  DownOutlined,
} from '@ant-design/icons';
import { useQuery, useInfiniteQuery, useQueryClient, keepPreviousData } from '@tanstack/react-query';
import { useShallow } from 'zustand/react/shallow';
import { FixedSizeList as List, FixedSizeGrid as Grid } from 'react-window';
import AutoSizer from 'react-virtualized-auto-sizer';
import { ipcClient } from '../services/ipcClient';
import { normalizeSampleTags, getSampleCategoryName } from '../utils/sampleFields';
import { gsap, motionEnabled, MOTION_EASE } from '../utils/motion';
import { useLibraryStore } from '../stores/libraryStore';
import { usePlayerStore } from '../stores/playerStore';
import { useSearchHistoryStore } from '../stores/searchHistoryStore';
import { usePlaylistStore } from '../stores/playlistStore';
import { useSettingsStore } from '../stores/settingsStore';
import type { Sample, SearchFilters, Category, Tag } from '@shared/types/sample.types';
import SampleCard from '../components/samples/SampleCard';
import GridSampleCard from '../components/samples/GridSampleCard';
import WaveformSampleRow from '../components/samples/WaveformSampleRow';
const SampleDetailPanel = React.lazy(() => import('../components/samples/SampleDetailPanel'));
const SearchPanel = React.lazy(() => import('../components/search/SearchPanel'));
import SimilarSoundModal from '../components/samples/SimilarSoundModal';
import { useContextMenu, type ContextMenuItem } from '../components/common/ContextMenu';
import EmptyState from '../components/common/EmptyState';
import SampleListSkeleton from '../components/common/SampleListSkeleton';
import { getNativeDragSampleIds } from '../utils/nativeDrag';
import { isInternalDragActive, subscribeInternalDrag } from '../utils/internalDragState';
import { LineIcon } from '../components/common/LineIcon';
import { startSmartLocalDrag } from '../utils/pitchedDrag';
import { persistLocalFileToStacksAudio, sendMusicBridge } from '../services/musicBridge';
import s from '../styles/components/library-page.module.css';
import sInline from './LibraryPage.module.css';

function useDebounce<T>(value: T, delay: number): T {
  const [debouncedValue, setDebouncedValue] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedValue(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return debouncedValue;
}

const ROW_HEIGHT = 50;
// 后台元数据分析在进度列表中的虚拟 key（不对应真实文件夹）
const METADATA_PROGRESS_KEY = '__metadata__';

const LibraryPage: React.FC = () => {
  const listRowHeight = useSettingsStore(s => s.listRowHeight) || ROW_HEIGHT;
  const { t } = useTranslation();
  const {
    searchQuery,
    isScanning,
    activeCategoryId,
    activeFolderPath,
    activeSection,
    activeSmartFolderId,
    viewMode,
    sortField,
    sortDirection,
    selectedIds,
    isMultiSelectMode,
    lastClickedIndex,
    setSearchQuery,
    setScanning,
    setScanProgress,
    removeScanProgress,
    setViewMode,
    setSortField,
    toggleSelect,
    selectAll,
    clearSelection,
    selectRange,
    setLastClickedIndex,
    setActiveCategory,
    setActiveFolder,
    setActiveSection,
  } = useLibraryStore(useShallow((st) => ({
    searchQuery: st.searchQuery,
    isScanning: st.isScanning,
    activeCategoryId: st.activeCategoryId,
    activeFolderPath: st.activeFolderPath,
    activeSection: st.activeSection,
    activeSmartFolderId: st.activeSmartFolderId,
    viewMode: st.viewMode,
    sortField: st.sortField,
    sortDirection: st.sortDirection,
    selectedIds: st.selectedIds,
    isMultiSelectMode: st.isMultiSelectMode,
    lastClickedIndex: st.lastClickedIndex,
    setSearchQuery: st.setSearchQuery,
    setScanning: st.setScanning,
    setScanProgress: st.setScanProgress,
    removeScanProgress: st.removeScanProgress,
    setViewMode: st.setViewMode,
    setSortField: st.setSortField,
    toggleSelect: st.toggleSelect,
    selectAll: st.selectAll,
    clearSelection: st.clearSelection,
    selectRange: st.selectRange,
    setLastClickedIndex: st.setLastClickedIndex,
    setActiveCategory: st.setActiveCategory,
    setActiveFolder: st.setActiveFolder,
    setActiveSection: st.setActiveSection,
  })));

  const queryClient = useQueryClient();

  const [showSearchPanel, setShowSearchPanel] = useState(false);
  const [detailSample, setDetailSample] = useState<Sample | null>(null);
  const [showSearchHistory, setShowSearchHistory] = useState(false);
  const [advancedFilters, setAdvancedFilters] = useState<SearchFilters>({});
  const [focusedIndex, setFocusedIndex] = useState(-1);
  const [isDragOver, setIsDragOver] = useState(false);
  const [isSemanticSearch, setIsSemanticSearch] = useState(false);
  const [similarModalOpen, setSimilarModalOpen] = useState(false);
  const [similarSeedId, setSimilarSeedId] = useState<number | null>(null);
  const listRef = useRef<List>(null);
  const searchInputRef = useRef<any>(null);
  const { showMenu, MenuComponent } = useContextMenu();
  const { history: searchHistory, addQuery: addSearchQuery, removeQuery: removeSearchQuery, clearHistory } = useSearchHistoryStore(useShallow(s => ({ history: s.history, addQuery: s.addQuery, removeQuery: s.removeQuery, clearHistory: s.clearHistory })));
  const { activePlaylistId, playlistItems, playlists } = usePlaylistStore(useShallow(s => ({ activePlaylistId: s.activePlaylistId, playlistItems: s.playlistItems, playlists: s.playlists })));

  const debouncedQuery = useDebounce(searchQuery, 300);

  const isPlaylistView = activePlaylistId !== null;

  const mergedFilters: SearchFilters = {
    ...advancedFilters,
    query: debouncedQuery || undefined,
    categoryId: activeSection === 'category' ? (activeCategoryId ?? undefined) : advancedFilters.categoryId,
    folderPath: activeSection === 'folder' ? (activeFolderPath ?? undefined) : undefined,
    isFavorite: activeSection === 'favorites' ? true : advancedFilters.isFavorite,
    fileType: activeSection === 'midi' ? 'midi' : undefined,
    sortField: sortField,
    sortDirection: sortDirection === 'none' ? undefined : sortDirection,
  };

  const cleanFilters = Object.fromEntries(
    Object.entries(mergedFilters).filter(([_, v]) => v !== undefined && v !== '')
  ) as SearchFilters;

  const hasActiveFilters = !!(advancedFilters.categoryId || advancedFilters.bpmMin !== undefined
    || advancedFilters.durationMin !== undefined || advancedFilters.key || advancedFilters.isFavorite
    || (advancedFilters.tagIds && advancedFilters.tagIds.length > 0));

  const PAGE_SIZE = 100;

  const { data: searchData, isLoading, fetchNextPage, hasNextPage, isFetchingNextPage } = useInfiniteQuery({
    queryKey: ['samples', cleanFilters, activeSection, activeSmartFolderId, isSemanticSearch],
    queryFn: async ({ pageParam }: { pageParam: number }) => {
      // Non-paginated sections only load on first page.
      if (pageParam > 0 && activeSection !== 'all' && activeSection !== 'category' && activeSection !== 'folder' && activeSection !== 'midi') {
        return { items: [], total: 0 };
      }
      if (activeSection === 'favorites') {
        if (pageParam > 0) return { items: [], total: 0 };
        const items = await ipcClient.getFavorites();
        return { items, total: items.length };
      }
      if (activeSection === 'recent') {
        if (pageParam > 0) return { items: [], total: 0 };
        const items = await ipcClient.getRecent();
        return { items, total: items.length };
      }
      if (activeSection === 'smartFolder') {
        const smartFolderId = useLibraryStore.getState().activeSmartFolderId;
        if (smartFolderId && pageParam === 0) {
          const result = await ipcClient.querySmartFolder(smartFolderId);
          return { items: result.samples, total: result.total };
        }
        return { items: [], total: 0 };
      }
      // 语义搜索模式
      if (isSemanticSearch && cleanFilters.query) {
        if (pageParam > 0) return { items: [], total: 0 };
        const keywords = cleanFilters.query.split(/\s+/).filter(Boolean);
        const items = await ipcClient.semanticSearch(keywords, 200);
        return { items, total: items.length };
      }
      // Standard library / search: paginated SQL queries — only fetch one page per chunk,
      // never pull 12k+ full rows into the renderer just to display 40 virtual rows.
      return ipcClient.searchSamples({ ...cleanFilters, limit: PAGE_SIZE, offset: pageParam });
    },
    initialPageParam: 0,
    getNextPageParam: (lastPage, allPages) => {
      const isSpecial = activeSection === 'favorites' || activeSection === 'recent' || activeSection === 'smartFolder' || (isSemanticSearch && cleanFilters.query);
      if (isSpecial) return undefined;
      const loaded = allPages.reduce((sum, p) => sum + (p?.items?.length ?? 0), 0);
      return loaded < (lastPage?.total ?? 0) && (lastPage?.items?.length ?? 0) > 0 ? loaded : undefined;
    },
    // Keep showing the previous list while switching folders/categories (no skeleton flash).
    placeholderData: keepPreviousData,
  });

  const { data: categories } = useQuery({
    queryKey: ['categories', 'v2'],
    queryFn: () => ipcClient.getCategories(),
  });

  const { data: tags } = useQuery({
    queryKey: ['tags'],
    queryFn: () => ipcClient.getTags(),
  });

  // 搜索建议：基于当前输入匹配分类/标签/BPM/Key
  const searchSuggestions = useMemo(() => {
    if (!searchQuery || searchQuery.length < 1) return [];
    const q = searchQuery.toLowerCase();
    const suggestions: { type: 'category' | 'tag' | 'bpm' | 'key'; label: string; value: string }[] = [];

    // 匹配分类
    categories?.forEach((c: Category) => {
      if (c.name.toLowerCase().includes(q)) {
        suggestions.push({ type: 'category', label: c.name, value: c.name });
      }
    });

    // 匹配标签
    tags?.forEach((t: Tag) => {
      if (t.name.toLowerCase().includes(q)) {
        suggestions.push({ type: 'tag', label: t.name, value: t.name });
      }
    });

    // BPM 建议
    const bpmMatch = q.match(/^(\d{2,3})/);
    if (bpmMatch) {
      const bpm = parseInt(bpmMatch[1]);
      if (bpm >= 60 && bpm <= 200) {
        suggestions.push({ type: 'bpm', label: `BPM ${bpm}`, value: `bpm:${bpm}` });
      }
    }

    // Key 建议
    const keyMatch = q.match(/^([a-gA-G]#?)/);
    if (keyMatch) {
      const key = keyMatch[1].charAt(0).toUpperCase() + keyMatch[1].slice(1);
      suggestions.push({ type: 'key', label: `Key ${key}`, value: `key:${key}` });
    }

    return suggestions.slice(0, 8);
  }, [searchQuery, categories, tags]);

  const samples = useMemo(() => {
    return searchData?.pages.flatMap((p) => p.items) ?? [];
  }, [searchData]);

  const totalSamples = searchData?.pages?.[0]?.total ?? 0;

  const playlistSamples = useMemo(() => {
    if (!isPlaylistView) return [];
    return playlistItems.map(item => item.sample).filter(Boolean) as Sample[];
  }, [isPlaylistView, playlistItems]);

  const displaySamples = isPlaylistView ? playlistSamples : samples;
  const visibleSampleIds = useMemo(() => displaySamples.map((sample) => sample.id), [displaySamples]);
  const contentRef = useRef<HTMLDivElement>(null);

  // View / filter / section change → visible rows lift in with a tight cascade.
  // Uses data attributes so it works for the virtualized list, grid and waveform views.
  const motionKey = `${activeSection}|${activeCategoryId ?? ''}|${activeFolderPath ?? ''}|${activeSmartFolderId ?? ''}|${isPlaylistView ? (activePlaylistId ?? '') : ''}|${viewMode}|${debouncedQuery}`;
  const hasListData = displaySamples.length > 0;
  useEffect(() => {
    const root = contentRef.current;
    if (!root || !motionEnabled()) return;
    const ctx = gsap.context(() => {
      const rows = root.querySelectorAll<HTMLElement>('[data-motion-row]');
      if (rows.length > 0) {
        gsap.fromTo(
          rows,
          { y: 16, opacity: 0, scale: 0.992 },
          { y: 0, opacity: 1, scale: 1, duration: 0.42, stagger: 0.016, ease: MOTION_EASE.out, clearProps: 'transform,opacity', overwrite: 'auto' },
        );
      }
      const heads = root.querySelectorAll<HTMLElement>('[data-motion-head]');
      if (heads.length > 0) {
        gsap.fromTo(
          heads,
          { y: 10, opacity: 0 },
          { y: 0, opacity: 1, duration: 0.38, stagger: 0.05, ease: MOTION_EASE.out, clearProps: 'transform,opacity', overwrite: 'auto' },
        );
      }
    }, root);
    return () => ctx.revert();
  }, [motionKey, hasListData, viewMode]);

  useEffect(() => {
    const onOpenDetail = (e: Event) => {
      const id = (e as CustomEvent<{ sampleId?: number }>).detail?.sampleId;
      if (!id) { if (displaySamples[0]) setDetailSample(displaySamples[0]); return; }
      const found = displaySamples.find(s => s.id === id);
      if (found) { setDetailSample(found); return; }
      if (!id && displaySamples[0]) { setDetailSample(displaySamples[0]); return; }
      ipcClient.getSampleById(id).then((foundRow) => {
        if (foundRow) setDetailSample(foundRow);
      }).catch(() => {});
    };
    window.addEventListener('samplerhub:open-sample-detail', onOpenDetail);
    return () => window.removeEventListener('samplerhub:open-sample-detail', onOpenDetail);
  }, [displaySamples]);

  useEffect(() => {
    const handler = () => { queryClient.invalidateQueries({ queryKey: ['samples'] }); };
    window.addEventListener('samplerhub:sample-key-updated', handler);
    return () => window.removeEventListener('samplerhub:sample-key-updated', handler);
  }, [queryClient]);

  const handleNativeDragStart = useCallback((sampleId: number) => {
    const ids = getNativeDragSampleIds(sampleId, selectedIds, visibleSampleIds);
    const map = new Map(displaySamples.map(s => [s.id, s] as const));
    const items = ids.map(id => map.get(id)).filter((s): s is NonNullable<typeof s> => !!s);
    if (items.length === ids.length && items.length > 0) startSmartLocalDrag(items);
    else ipcClient.startSampleDrag(ids);
  }, [selectedIds, visibleSampleIds, displaySamples]);

  // 相似音弹窗打开期间：库内采样拖拽走窗口内 HTML5 dataTransfer，可直接拖进弹窗检索（弹窗关闭立即恢复原生 DAW 拖拽）
  const displaySamplesRef = useRef(displaySamples);
  displaySamplesRef.current = displaySamples;
  const handleInternalSampleDrag = useCallback((e: React.DragEvent, sampleId: number) => {
    e.stopPropagation();
    e.dataTransfer.effectAllowed = 'copy';
    const smp = displaySamplesRef.current.find(s => s.id === sampleId);
    const info = { id: sampleId, filePath: smp?.filePath || '', fileName: smp?.fileName || '' };
    e.dataTransfer.setData('application/x-samplerhub-sample', JSON.stringify(info));
    if (info.filePath) {
      e.dataTransfer.setData('text/x-file-path', info.filePath);
      e.dataTransfer.setData('text/plain', info.filePath);
    }
  }, []);
  const internalSampleDragHandler = similarModalOpen ? handleInternalSampleDrag : undefined;

  const handleSelectedNativeDragStart = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const selectedSampleIds = visibleSampleIds.filter((id) => selectedIds.has(id));
    if (selectedSampleIds.length === 0) return;
    const map = new Map(displaySamples.map(s => [s.id, s] as const));
    const items = selectedSampleIds.map(id => map.get(id)).filter((s): s is NonNullable<typeof s> => !!s);
    if (items.length === selectedSampleIds.length) startSmartLocalDrag(items);
    else ipcClient.startSampleDrag(selectedSampleIds);
  }, [selectedIds, visibleSampleIds, displaySamples]);

  // 构建面包屑路径
  const breadcrumbItems = useMemo<{ label: string; onClick: () => void }[]>(() => {
    const items: { label: string; onClick: () => void }[] = [];

    // 首页（始终显示，除"全部"视图外）
    if (activeSection !== 'all' || isPlaylistView) {
      items.push({
        label: t('breadcrumb.home'),
        onClick: () => {
          setActiveSection('all');
          setActiveCategory(null);
          setActiveFolder(null);
          usePlaylistStore.getState().setActivePlaylist(null);
        },
      });
    }

    // 播放列表视图
    if (isPlaylistView) {
      const playlist = playlists.find(p => p.id === activePlaylistId);
      items.push({
        label: playlist?.name || t('sidebar.playlists'),
        onClick: () => {},
      });
      return items;
    }

    // 收藏夹
    if (activeSection === 'favorites') {
      items.push({ label: t('sidebar.favorites'), onClick: () => {} });
      return items;
    }

    // 最近使用
    if (activeSection === 'recent') {
      items.push({ label: t('sidebar.recent'), onClick: () => {} });
      return items;
    }

    // MIDI
    if (activeSection === 'midi') {
      items.push({ label: t('sidebar.midi'), onClick: () => {} });
      return items;
    }

    // 分类视图：构建分类层级路径
    if (activeSection === 'category' && activeCategoryId !== null && categories) {
      // 查找分类及其所有祖先
      const categoryMap = new Map<number, Category>();
      const parentMap = new Map<number, number | null>();
      (categories as Category[]).forEach((cat: Category) => {
        categoryMap.set(cat.id, cat);
        parentMap.set(cat.id, cat.parentId);
      });

      const path: Category[] = [];
      let currentId: number | null = activeCategoryId;
      while (currentId !== null) {
        const cat = categoryMap.get(currentId);
        if (!cat) break;
        path.unshift(cat);
        currentId = cat.parentId;
      }

      path.forEach((cat, index) => {
        const isLast = index === path.length - 1;
        items.push({
          label: cat.name,
          onClick: isLast
            ? () => {}
            : () => setActiveCategory(cat.id),
        });
      });
      return items;
    }

    // 文件夹视图：构建文件夹路径
    if (activeSection === 'folder' && activeFolderPath) {
      const parts = activeFolderPath.split(/[/\\]/).filter(Boolean);
      parts.forEach((part, index) => {
        const isLast = index === parts.length - 1;
        const folderPath = parts.slice(0, index + 1).join('/');
        items.push({
          label: part,
          onClick: isLast
            ? () => {}
            : () => setActiveFolder(folderPath),
        });
      });
      return items;
    }

    return items;
  }, [activeSection, activeCategoryId, activeFolderPath, isPlaylistView, activePlaylistId, categories, playlists, t, setActiveCategory, setActiveFolder, setActiveSection]);

  useEffect(() => {
    let invalidTimer: ReturnType<typeof setTimeout> | null = null;
    let lastSamplesRefreshAt = 0;
    const scheduleInvalidate = (extraKeys: string[] = []) => {
      if (invalidTimer) clearTimeout(invalidTimer);
      invalidTimer = setTimeout(() => {
        invalidTimer = null;
        void queryClient.invalidateQueries({ queryKey: ['samples'] });
        void queryClient.invalidateQueries({ queryKey: ['folderTree'] });
        for (const key of extraKeys) void queryClient.invalidateQueries({ queryKey: [key] });
      }, 300);
    };
    const hasFolderScanActive = () =>
      Array.from(useLibraryStore.getState().scanProgresses.keys()).some((k) => k !== METADATA_PROGRESS_KEY);

    const unsubProgress = ipcClient.onScanProgress((progress) => {
      const folderPath = (progress as any).folderPath || 'default';
      if (progress.phase === 'complete') {
        removeScanProgress(folderPath);
        scheduleInvalidate();
      } else {
        setScanProgress(folderPath, progress);
      }
      setScanning(hasFolderScanActive());
    });

    // 后台分析：只更新独立进度条组件的 store，不触发整页列表重渲染，也不占住“添加文件夹”按钮。
    const unsubMetaProgress = ipcClient.onMetadataJobProgress((progress) => {
      if (!progress || typeof progress.total !== 'number' || progress.total <= 0) return;
      setScanProgress(METADATA_PROGRESS_KEY, {
        current: progress.current,
        total: progress.total,
        currentFile: progress.currentFile || '',
        phase: progress.phase || 'classifying',
        ffmpegMissing: progress.ffmpegMissing,
      });
      // Throttled incremental refresh so BPM/duration appear live as Rust finishes files.
      const now = Date.now();
      if (now - lastSamplesRefreshAt > 2500) {
        lastSamplesRefreshAt = now;
        void queryClient.invalidateQueries({ queryKey: ['samples'] });
      }
    });

    const unsubMetaComplete = ipcClient.onMetadataJobComplete(() => {
      removeScanProgress(METADATA_PROGRESS_KEY);
      setScanning(hasFolderScanActive());
      void queryClient.invalidateQueries({ queryKey: ['samples'] });
      void queryClient.invalidateQueries({ queryKey: ['folderTree'] });
      void queryClient.invalidateQueries({ queryKey: ['categories'] });
      void queryClient.invalidateQueries({ queryKey: ['tags'] });
    });

    const unsubChanged = ipcClient.onLibraryChanged(() => {
      scheduleInvalidate();
    });
    return () => {
      unsubProgress();
      unsubMetaProgress();
      unsubMetaComplete();
      unsubChanged();
      if (invalidTimer) clearTimeout(invalidTimer);
    };
  }, [setScanProgress, removeScanProgress, setScanning, queryClient]);

  // Infinite scroll: fetch next page when approaching bottom or keyboard focus.
  const onItemsRendered = useCallback(({ visibleStopIndex }: { visibleStopIndex: number }) => {
    if (hasNextPage && !isFetchingNextPage && visibleStopIndex >= displaySamples.length - 25) {
      void fetchNextPage();
    }
  }, [hasNextPage, isFetchingNextPage, displaySamples.length, fetchNextPage]);

  useEffect(() => {
    if (focusedIndex >= 0 && hasNextPage && !isFetchingNextPage && focusedIndex >= displaySamples.length - 20) {
      void fetchNextPage();
    }
  }, [focusedIndex, hasNextPage, isFetchingNextPage, displaySamples.length, fetchNextPage]);

  const handlePlay = useCallback((id: number) => {
    // 必须从 displaySamples 查找/建队列：播放列表视图里的样本不一定在当前
    // 搜索结果（samples）中，旧实现会直接 return，导致播放列表里点播放无反应，
    // 且“下一首”队列也会错成当前搜索结果。
    const sample = displaySamples?.find(s => s.id === id);
    if (!sample) return;
    if (displaySamples && displaySamples.length > 0) {
      const queue = displaySamples.map(s => ({ id: s.id, filePath: s.filePath, fileName: s.fileName }));
      const idx = queue.findIndex(q => q.id === id);
      usePlayerStore.getState().setQueue(queue, idx >= 0 ? idx : 0);
    }
    usePlayerStore.getState().play(id, sample.filePath, sample.fileName);
    ipcClient.addRecent(id).catch(() => {});
  }, [displaySamples]);

  const favoriteLockRef = useRef<Set<number>>(new Set());

  const handleFavorite = useCallback(async (id: number) => {
    if (favoriteLockRef.current.has(id)) return; // 防止重复
    favoriteLockRef.current.add(id);
    try {
      await ipcClient.toggleFavorite(id);
      queryClient.invalidateQueries({ queryKey: ['samples'] });
    } catch (err) {
      handleIpcError(err);
    } finally {
      // 延迟清除锁，确保查询刷新完成
      setTimeout(() => favoriteLockRef.current.delete(id), 500);
    }
  }, [queryClient]);

  // 统一的选择处理：支持 Ctrl/Cmd+Click 切换，Shift+Click 范围选
  const handleSelect = useCallback((id: number, index: number, e: React.MouseEvent) => {
    if (e.shiftKey && lastClickedIndex >= 0) {
      // Shift+Click: 范围选
      const start = Math.min(lastClickedIndex, index);
      const end = Math.max(lastClickedIndex, index);
      const rangeIds = displaySamples?.slice(start, end + 1).map(s => s.id) || [];
      selectRange(rangeIds);
    } else if (e.ctrlKey || e.metaKey) {
      // Ctrl/Cmd+Click: 切换选中
      toggleSelect(id);
    } else {
      // 普通点击在多选模式下：切换选中
      toggleSelect(id);
    }
    setLastClickedIndex(index);
  }, [lastClickedIndex, displaySamples, selectRange, toggleSelect, setLastClickedIndex]);

  const handleSeek = useCallback((id: number, time: number) => {
    const sample = displaySamples?.find(s => s.id === id);
    if (!sample) return;
    const playerState = usePlayerStore.getState();
    if (playerState.currentSampleId !== id) {
      playerState.play(id, sample.filePath, sample.fileName);
    }
    playerState.seek(time);
  }, [displaySamples]);

  const handleAddFolder = async () => {
    try {
      setScanning(true);
      const result = await ipcClient.startScan(null);
      if (!result) {
        setScanning(false);
        return;
      }
      // 导入成功，显示提示并刷新列表
      feedback.toast.success(t('library.scanComplete', { added: result.added, updated: result.updated }));
      if (typeof window !== 'undefined') {
        (window as any).__modEventBus?.emit('scan:complete', result);
        (window as any).__modEventBus?.emit('library:afterScan', result);
      }
      queryClient.invalidateQueries({ queryKey: ['samples'] });
      queryClient.invalidateQueries({ queryKey: ['folderTree'] });
    } catch (err) {
      handleIpcError(err);
      setScanning(false);
    }
  };

  const handleFiltersChange = useCallback((newFilters: SearchFilters) => {
    setAdvancedFilters(newFilters);
  }, []);

  // 全局键盘快捷键
  useKeyboardShortcuts({
    onFocusSearch: useCallback(() => {
      searchInputRef.current?.focus();
    }, []),
    onToggleSearchPanel: useCallback(() => {
      setShowSearchPanel(prev => !prev);
    }, []),
    onNavigateUp: useCallback(() => {
      if (!displaySamples || displaySamples.length === 0) return;
      setFocusedIndex(prev => {
        const next = Math.max(prev - 1, 0);
        listRef.current?.scrollToItem(next, 'auto');
        return next;
      });
    }, [displaySamples]),
    onNavigateDown: useCallback(() => {
      if (!displaySamples || displaySamples.length === 0) return;
      setFocusedIndex(prev => {
        const next = Math.min(prev + 1, displaySamples.length - 1);
        listRef.current?.scrollToItem(next, 'auto');
        return next;
      });
    }, [displaySamples]),
    onPlaySelected: useCallback(() => {
      if (focusedIndex >= 0 && focusedIndex < (displaySamples?.length ?? 0)) {
        handlePlay(displaySamples[focusedIndex].id);
      }
    }, [focusedIndex, displaySamples, handlePlay]),
    onToggleFavorite: useCallback(() => {
      if (focusedIndex >= 0 && focusedIndex < (displaySamples?.length ?? 0)) {
        handleFavorite(displaySamples[focusedIndex].id);
      }
    }, [focusedIndex, displaySamples, handleFavorite]),
    onEscape: useCallback(() => {
      setFocusedIndex(-1);
      setDetailSample(null);
    }, []),
    onSelectAll: useCallback(() => {
      selectAll(displaySamples.map(s => s.id));
    }, [displaySamples, selectAll]),
    onUndo: useCallback(async () => {
      const { useHistoryStore } = await import('../stores/historyStore');
      const history = useHistoryStore.getState();
      if (history.canUndo()) {
        await history.undo();
        feedback.toast.success(t('library.history.undoSuccess'));
      }
    }, [t]),
    onRedo: useCallback(async () => {
      const { useHistoryStore } = await import('../stores/historyStore');
      const history = useHistoryStore.getState();
      if (history.canRedo()) {
        await history.redo();
        feedback.toast.success(t('library.history.redoSuccess'));
      }
    }, [t]),
  });

  const handleBatchDelete = useCallback(async (idsOverride?: number[]) => {
    // 总是从 store 读取最新选择：旧实现闭包捕获 selectedIds，
    // 键盘删除时“先 toggleSelect 再 setTimeout 调本函数”拿到的是旧值（空），
    // 导致确认框数量为 0 或直接不弹窗。
    const ids = idsOverride ?? Array.from(useLibraryStore.getState().selectedIds);
    if (ids.length === 0) return;

    feedback.dialog.confirm({
      title: t('library.batchDeleteConfirmTitle', { count: ids.length }),
      content: t('library.batchDeleteConfirmContent'),
      okText: t('library.batchDeleteConfirmOk'),
      okButtonProps: { danger: true },
      cancelText: t('library.batchDeleteConfirmCancel'),
      onOk: async () => {
        try {
          const deleted = await ipcClient.deleteSamples(ids);
          // invoke() 已解包 { success, data }，成功返回即表示已删除
          const { useHistoryStore } = await import('../stores/historyStore');
          useHistoryStore.getState().execute({
            id: `delete-${Date.now()}`,
            type: 'deleteSamples',
            label: t('library.history.deleteSamples', { count: ids.length }),
            timestamp: Date.now(),
            do: async () => { /* 已执行 */ },
            undo: async () => {
              await ipcClient.restoreSamples({
                samples: deleted.deletedSamples,
                tags: deleted.deletedTags,
                categories: deleted.deletedCategories,
              });
              queryClient.invalidateQueries({ queryKey: ['samples'] });
              queryClient.invalidateQueries({ queryKey: ['folderTree'] });
            },
          });
          feedback.toast.success(t('library.batchDeleteSuccess', { count: ids.length }));
          clearSelection();
          queryClient.invalidateQueries({ queryKey: ['samples'] });
          queryClient.invalidateQueries({ queryKey: ['folderTree'] });
          queryClient.invalidateQueries({ queryKey: ['categories'] });
          queryClient.invalidateQueries({ queryKey: ['tags'] });
        } catch (err) {
          handleIpcError(err);
        }
      },
    });
  }, [t, clearSelection, queryClient]);

  // Keyboard navigation for sample list
  const handleListKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (!displaySamples || displaySamples.length === 0) return;
    // 列表内已处理的按键不再冒泡到 window 的全局快捷键：
    // 旧实现里 ArrowUp/Down 会被本地处理 + 全局 onNavigateUp/Down 各移动一次
    // （按一下跳两行），Enter 会把同一采样播放两次。
    const handled = (): void => {
      e.preventDefault();
      e.stopPropagation();
    };

    // Ctrl/Cmd+A: 全选
    if ((e.ctrlKey || e.metaKey) && e.key === 'a') {
      handled();
      selectAll(displaySamples.map(s => s.id));
      return;
    }

    // Escape: 取消选择
    if (e.key === 'Escape') {
      handled();
      if (isMultiSelectMode) {
        clearSelection();
      }
      setFocusedIndex(-1);
      return;
    }

    switch (e.key) {
      case 'ArrowDown':
        handled();
        setFocusedIndex(prev => {
          const next = Math.min(prev + 1, displaySamples.length - 1);
          listRef.current?.scrollToItem(next, 'auto');
          return next;
        });
        break;
      case 'ArrowUp':
        handled();
        setFocusedIndex(prev => {
          const next = Math.max(prev - 1, 0);
          listRef.current?.scrollToItem(next, 'auto');
          return next;
        });
        break;
      case 'Enter':
        handled();
        if (focusedIndex >= 0 && focusedIndex < displaySamples.length) {
          handlePlay(displaySamples[focusedIndex].id);
        }
        break;
      case 'Delete':
      case 'Backspace':
        if (focusedIndex >= 0 && focusedIndex < displaySamples.length && !e.metaKey && !e.ctrlKey) {
          handled();
          // 如果已有多选，执行批量删除；否则删除当前焦点样本
          const selected = useLibraryStore.getState().selectedIds;
          if (selected.size > 0) {
            handleBatchDelete();
          } else {
            handleBatchDelete([displaySamples[focusedIndex].id]);
          }
        }
        break;
    }
  }, [displaySamples, focusedIndex, handlePlay, toggleSelect, isMultiSelectMode, clearSelection, selectAll, handleBatchDelete]);

  // 曲库采样 → 直接发送到 Stacks 叠层（音频先落盘到 Stacks 沙箱，跨窗口联动在主窗口接收）
  const handleSendToStacks = useCallback(async (sample: Sample) => {
    if (sample.fileType !== 'audio') return;
    const displayName = sample.fileName.replace(/\.[^.]+$/, '');
    const toastId = feedback.toast.loading(tr('正在把「{{name}}」发送到 Stacks…', 'Sending “{{name}}” to Stacks…').replace('{{name}}', displayName));
    try {
      const savedFilePath = await persistLocalFileToStacksAudio(sample.filePath, sample.fileName);
      const ok = await sendMusicBridge('main', 'addSampleToStacks', {
        savedFilePath,
        displayName,
        duration: sample.duration || undefined,
        originLabel: tr('曲库', 'Library'),
      });
      feedback.toast.dismiss(toastId);
      if (!ok) feedback.toast.error(tr('发送到 Stacks 失败', 'Failed to send to Stacks'));
    } catch (err) {
      feedback.toast.dismiss(toastId);
      feedback.toast.error(tr('发送到 Stacks 失败', 'Failed to send to Stacks'), { description: (err as Error)?.message?.slice(0, 120) });
    }
  }, []);

  const handleSampleContextMenu = useCallback((e: React.MouseEvent, sample: Sample) => {
    const items: ContextMenuItem[] = [
      { key: 'play', label: t('contextMenu.play'), icon: <PlayCircleOutlined />, shortcut: 'Enter', onClick: () => handlePlay(sample.id) },
      { key: 'favorite', label: sample.isFavorite ? t('contextMenu.unfavorite') : t('contextMenu.favorite'), icon: sample.isFavorite ? <HeartFilled className={sInline.c1} /> : <HeartOutlined />, shortcut: 'Ctrl+Shift+F', onClick: () => handleFavorite(sample.id) },
      { key: 'divider1', label: '', divider: true, onClick: () => {} },
      { key: 'open-folder', label: t('contextMenu.openInExplorer'), icon: <FolderOpenOutlined />, onClick: () => { ipcClient.showItemInFolder(sample.filePath); } },
      { key: 'copy-path', label: t('contextMenu.copyPath'), icon: <CopyOutlined />, shortcut: 'Ctrl+Shift+C', onClick: () => { navigator.clipboard.writeText(sample.filePath); } },
      { key: 'divider2', label: '', divider: true, onClick: () => {} },
      { key: 'add-to-playlist', label: t('contextMenu.addToPlaylist'), icon: <UnorderedListOutlined />, onClick: () => {
        const playlists = usePlaylistStore.getState().playlists;
        if (playlists.length === 0) {
          usePlaylistStore.getState().createPlaylist(t('sidebar.defaultPlaylist')).then(p => { usePlaylistStore.getState().addToPlaylist(p.id, [sample.id]); });
        } else { usePlaylistStore.getState().addToPlaylist(playlists[0].id, [sample.id]); }
      }},
      { key: 'send-stacks', label: tr('发送到 Stacks', 'Send to Stacks'), icon: <LineIcon name="stack" size={14} />, onClick: () => { void handleSendToStacks(sample); } },
      { key: 'select', label: selectedIds.has(sample.id) ? t('contextMenu.deselect') : t('contextMenu.select'), icon: <SelectOutlined />, onClick: () => toggleSelect(sample.id) },
      { key: 'info', label: t('contextMenu.viewDetail'), icon: <InfoCircleOutlined />, onClick: () => { setDetailSample(sample); } },
      { key: 'divider3', label: '', divider: true, onClick: () => {} },
      { key: 'delete', label: t('contextMenu.delete'), icon: <DeleteOutlined />, danger: true, onClick: () => { handleBatchDelete([sample.id]); } },
    ];
    showMenu(e, items);
  }, [handlePlay, handleFavorite, handleBatchDelete, handleSendToStacks, selectedIds, toggleSelect, showMenu]);

  const handleBatchExport = useCallback(async () => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    try {
      const data = await ipcClient.exportSamplesJson(ids);
      const json = JSON.stringify(data, null, 2);
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `samples-export-${Date.now()}.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      handleIpcError(err);
    }
  }, [selectedIds]);

  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);

  const handlePlaylistDragStart = useCallback((index: number) => {
    setDragIndex(index);
  }, []);

  const handlePlaylistDragOver = useCallback((e: React.DragEvent, index: number) => {
    e.preventDefault();
    setDragOverIndex(index);
  }, []);

  const handlePlaylistDrop = useCallback(async (dropIndex: number) => {
    if (dragIndex === null || dragIndex === dropIndex || !activePlaylistId) {
      setDragIndex(null);
      setDragOverIndex(null);
      return;
    }
    const items = [...displaySamples];
    const [moved] = items.splice(dragIndex, 1);
    items.splice(dropIndex, 0, moved);
    const sampleIds = items.map(s => s.id);
    await usePlaylistStore.getState().reorderPlaylistItems(activePlaylistId, sampleIds);
    setDragIndex(null);
    setDragOverIndex(null);
  }, [dragIndex, displaySamples, activePlaylistId]);

  const handlePlaylistDragEnd = useCallback(() => {
    setDragIndex(null);
    setDragOverIndex(null);
  }, []);

  const Row = useCallback(({ index, style }: { index: number; style: React.CSSProperties }) => {
    const sample = displaySamples?.[index];
    if (!sample) return null;
    const isDragTarget = dragOverIndex === index && dragIndex !== null && dragIndex !== index;
    return (
      <div
        role="listitem"
        data-motion-row
        aria-label={t('a11y.sampleItem') + ' ' + sample.fileName}
        style={{
          ...style,
          display: 'flex',
          alignItems: 'center',
          ...(isDragTarget ? { borderTop: '2px solid var(--brand-primary)' } : {}),
        }}
        onDragOver={(e) => isPlaylistView && handlePlaylistDragOver(e, index)}
        onDrop={() => isPlaylistView && handlePlaylistDrop(index)}
      >
        {isPlaylistView && (
          <div
            draggable
            role="button"
            tabIndex={0}
            aria-label={t('library.dragToReorder', 'Drag to reorder')}
            title={t('library.dragToReorder', 'Drag to reorder')}
            onDragStart={(e) => {
              e.stopPropagation();
              e.dataTransfer.effectAllowed = 'move';
              e.dataTransfer.setData('application/x-samplerhub-playlist-index', String(index));
              handlePlaylistDragStart(index);
            }}
            onDragEnd={handlePlaylistDragEnd}
            className={sInline.c2}
           data-ui={uiClassTokens([s, sInline], (sInline.c2))}>
            ⋮⋮
          </div>
        )}
        <div className={sInline.c3} data-ui={uiClassTokens([s, sInline], (sInline.c3))}>
          <SampleCard
            id={sample.id}
            name={sample.fileName}
            filePath={sample.filePath}
            waveformData={sample.waveformData}
            category={getSampleCategoryName(sample.category, 'unknown')}
            bpm={sample.bpm}
            musicalKey={sample.key}
            bitDepth={sample.bitRate ? `${sample.bitRate}-bit` : undefined}
            sampleRate={sample.sampleRate ? `${(sample.sampleRate / 1000).toFixed(1)} kHz` : undefined}
            fileSize={sample.fileSize ? `${(sample.fileSize / 1024 / 1024).toFixed(1)} MB` : undefined}
            duration={sample.duration}
            fileType={sample.fileType}
            isFavorite={sample.isFavorite}
            isFocused={focusedIndex === index}
            isSelected={selectedIds.has(sample.id)}
            isMultiSelectMode={isMultiSelectMode}
            index={index}
            isCorrupted={sample.isCorrupted}
            tagIds={normalizeSampleTags(sample.tags).map((t) => t.id)}
            onPlay={handlePlay}
            onFavorite={handleFavorite}
            onSelect={handleSelect}
            onContextMenu={(e, _id) => handleSampleContextMenu(e, sample)}
            onNativeDragStart={handleNativeDragStart}
            onInternalSampleDrag={internalSampleDragHandler}
            searchQuery={debouncedQuery}
          />
        </div>
      </div>
    );
  }, [displaySamples, focusedIndex, selectedIds, isMultiSelectMode, handlePlay, handleFavorite, handleSelect, handleSampleContextMenu, handleNativeDragStart, internalSampleDragHandler, debouncedQuery, isPlaylistView, dragIndex, dragOverIndex, handlePlaylistDragStart, handlePlaylistDragOver, handlePlaylistDrop, handlePlaylistDragEnd, t]);

  useEffect(() => {
    listRef.current?.scrollTo(0);
  }, [activeSection, activeCategoryId, activeFolderPath, activePlaylistId, debouncedQuery, sortField, sortDirection, advancedFilters]);

  // 拖放导入：监听全局拖放事件
  useEffect(() => {
    const AUDIO_EXTENSIONS = new Set(['.wav', '.mp3', '.flac', '.ogg', '.aiff', '.aif', '.m4a', '.aac', '.wma', '.mid', '.midi']);

    const handleDragOver = (e: DragEvent) => {
      // 库内拖出的原生 OS 拖拽：不显示“释放以导入”蓝罩，也不拦截事件，让打击垫/分类等正常内部目标正常响应
      if (isInternalDragActive()) {
        setIsDragOver(false);
        return;
      }
      if (e.dataTransfer?.types.includes('Files')) {
        e.preventDefault();
        e.stopPropagation();
        setIsDragOver(true);
        e.dataTransfer.dropEffect = 'copy';
      }
    };

    const handleDragLeave = (e: DragEvent) => {
      // 只在离开窗口时取消
      if (e.relatedTarget === null) {
        setIsDragOver(false);
      }
    };

    const handleDrop = async (e: DragEvent) => {
      const files = Array.from(e.dataTransfer?.files || []);
      if (isInternalDragActive()) {
        // 必须 preventDefault 阻止 Chromium 默认把窗口导航到 file:// 文件；不 stopPropagation 以免妨碍内部投放目标
        e.preventDefault();
        setIsDragOver(false);
        return; // 内部拖拽：不导入、不提示
      }

      e.preventDefault();
      e.stopPropagation();
      setIsDragOver(false);

      const audioFiles = files.filter(f => {
        const ext = '.' + f.name.split('.').pop()?.toLowerCase();
        return AUDIO_EXTENSIONS.has(ext);
      });

      if (audioFiles.length === 0) return;

      try {
        const paths = audioFiles.map(file => window.electronAPI.getPathForFile(file)).filter(Boolean);
        if (!paths.length) return;
        const result = await ipcClient.importFiles(paths) as { imported: number; skipped: number; internalIgnored?: boolean };
        if (result.internalIgnored) return;
        if (result.imported > 0) {
          feedback.toast.success(t('library.importSuccess', { imported: result.imported, skipped: result.skipped }));
          queryClient.invalidateQueries({ queryKey: ['samples'] });
        } else {
          feedback.toast.info(t('library.importAllSkipped', { skipped: result.skipped }));
        }
      } catch (err) {
        handleIpcError(err);
      }
    };

    const unsubInternalDrag = subscribeInternalDrag(() => {
      if (isInternalDragActive()) setIsDragOver(false);
    });

    document.addEventListener('dragover', handleDragOver);
    document.addEventListener('dragleave', handleDragLeave);
    document.addEventListener('drop', handleDrop);
    return () => {
      unsubInternalDrag();
      document.removeEventListener('dragover', handleDragOver);
      document.removeEventListener('dragleave', handleDragLeave);
      document.removeEventListener('drop', handleDrop);
    };
  }, [queryClient, t]);

  const SortHeader: React.FC<{ field: string; label: string; width?: number }> = ({ field, label, width }) => {
    const isActive = sortField === field && sortDirection !== 'none';
    return (
      <span
        onClick={() => setSortField(field as any)}
        className={`${s.sortHeader} ${isActive ? s.sortHeaderActive : ''}`}
        style={width ? { width } : undefined}
       data-ui={uiClassTokens([s, sInline], (`${s.sortHeader} ${isActive ? s.sortHeaderActive : ''}`))}>
        {label}
        <span className={`${s.sortArrow} ${isActive ? s.sortArrowVisible : ''} ${isActive && sortDirection === 'desc' ? s.sortArrowDesc : ''}`} data-ui={uiClassTokens([s, sInline], (`${s.sortArrow} ${isActive ? s.sortArrowVisible : ''} ${isActive && sortDirection === 'desc' ? s.sortArrowDesc : ''}`))}>
          ↑
        </span>
      </span>
    );
  };

  const viewButtons = [
    { mode: 'list' as const, icon: <LineIcon name="list" size={15} />, label: t('library.view.list') },
    { mode: 'grid' as const, icon: <LineIcon name="grid" size={15} />, label: t('library.view.grid') },
    { mode: 'waveform' as const, icon: <LineIcon name="waveform" size={16} />, label: t('library.view.waveform') },
  ];

  return (
    <div className={`${s.container} ui-library`} data-ui={uiClassTokens([s, sInline], (`${s.container} ui-library`))}>
      {/* 拖放覆盖层 */}
      <AnimatePresence>
        {isDragOver && (
          <motion.div
            className={s.dropOverlay}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
          >
            <div className={s.dropOverlayContent} data-ui={uiClassTokens([s, sInline], (s.dropOverlayContent))}>
              <span className={sInline.c4} data-ui={uiClassTokens([s, sInline], (sInline.c4))}><svg width="1em" height="1em" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg></span>
              <span>{t('library.dropToImport')}</span>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
      <div className={s.mainColumn} data-ui={uiClassTokens([s, sInline], (s.mainColumn))}>
      {/* Header section */}
      <div className={s.header} data-ui={uiClassTokens([s, sInline], (s.header))}>
        <div className={s.headerRow} data-ui={uiClassTokens([s, sInline], (s.headerRow))}>
          <div>
            <h1 className={s.title} data-motion-head data-ui={uiClassTokens([s, sInline], (s.title))}>
              {isPlaylistView ? playlists.find(p => p.id === activePlaylistId)?.name || t('sidebar.playlists') : activeSection === 'favorites' ? t('sidebar.favorites') : activeSection === 'recent' ? t('sidebar.recent') : activeSection === 'midi' ? t('sidebar.midi') : activeSection === 'smartFolder' ? t('sidebar.smartFolders') : activeSection === 'folder' ? (activeFolderPath?.split(/[/\\]/).pop() || t('sidebar.files')) : t('sidebar.library')}
            </h1>
            {displaySamples && displaySamples.length > 0 && (
              <p className={s.subtitle} data-motion-head data-ui={uiClassTokens([s, sInline], (s.subtitle))}>{t('library.sampleCount', { count: (isPlaylistView ? displaySamples.length : totalSamples).toLocaleString() })}</p>
            )}
          </div>

          <div className={s.headerActions} data-ui={uiClassTokens([s, sInline], (s.headerActions))}>
            {/* View switcher */}
            <div className={`${s.viewSwitcher} ui-segment ui-segment--flush`} role="group" aria-label={t('library.viewMode', '视图模式')} data-ui={uiClassTokens([s, sInline], (`${s.viewSwitcher} ui-segment ui-segment--flush`))}>
              {viewButtons.map(btn => (
                <button
                  key={btn.mode}
                  onClick={() => setViewMode(btn.mode)}
                  title={btn.label}
                  className={`${s.viewBtn} ui-segment__item ui-segment__item--icon ${viewMode === btn.mode ? `${s.viewBtnActive} ui-segment__item--active` : ''}`}
                  aria-label={btn.label}
                  aria-pressed={viewMode === btn.mode}
                  role="button"
                 data-ui={uiClassTokens([s, sInline], (`${s.viewBtn} ui-segment__item ui-segment__item--icon ${viewMode === btn.mode ? `${s.viewBtnActive} ui-segment__item--active` : ''}`))}>
                  {btn.icon}
                </button>
              ))}
            </div>

            <Button
              type="primary"
              icon={<LineIcon name="folderPlus" size={15} />}
              onClick={handleAddFolder}
              loading={isScanning}
              size="middle"
              style={{ paddingLeft: 16, paddingRight: 16 }}
            >
              {isScanning ? t('library.scanning') : t('library.addFolder')}
            </Button>
          </div>
        </div>

        {/* Scan Progress — isolated so progress ticks never re-render list rows */}
        <LibraryScanProgress />

        {/* Breadcrumb */}
        {breadcrumbItems.length > 0 && (
          <nav className={s.breadcrumb} aria-label={t('breadcrumb.ariaLabel')} data-ui={uiClassTokens([s, sInline], (s.breadcrumb))}>
            {breadcrumbItems.map((item, index) => {
              const isLast = index === breadcrumbItems.length - 1;
              return (
                <React.Fragment key={index}>
                  {index > 0 && (
                    <span className={s.breadcrumbSeparator} data-ui={uiClassTokens([s, sInline], (s.breadcrumbSeparator))}>/</span>
                  )}
                  <span
                    className={`${s.breadcrumbItem} ${isLast ? s.breadcrumbActive : ''}`}
                    onClick={isLast ? undefined : item.onClick}
                    role={isLast ? 'none' : 'button'}
                    tabIndex={isLast ? -1 : 0}
                    onKeyDown={(e) => {
                      if (!isLast && (e.key === 'Enter' || e.key === ' ')) {
                        e.preventDefault();
                        item.onClick();
                      }
                    }}
                   data-ui={uiClassTokens([s, sInline], (`${s.breadcrumbItem} ${isLast ? s.breadcrumbActive : ''}`))}>
                    {item.label}
                  </span>
                </React.Fragment>
              );
            })}
          </nav>
        )}

        {/* Search Bar */}
        <div className={s.searchBar} data-ui={uiClassTokens([s, sInline], (s.searchBar))}>
          <div className={s.searchField} data-ui={uiClassTokens([s, sInline], (s.searchField))}>
            <Input
              ref={searchInputRef}
              prefix={<LineIcon name="search" size={14} className={sInline.c5} />}
              placeholder={t('library.search')}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onFocus={() => { if (!searchQuery && searchHistory.length > 0) setShowSearchHistory(true); }}
              onPressEnter={() => {
                if (searchQuery.trim()) { addSearchQuery(searchQuery.trim()); setShowSearchHistory(false); }
              }}
              allowClear
              aria-label={t('a11y.searchSamples')}
              className={`ui-search-field ${showSearchPanel ? 'ui-search-field--panel-open' : ''}`}
              style={{ width: '100%' }}
            />
          </div>
          <button
            type="button"
            onClick={() => setIsSemanticSearch(!isSemanticSearch)}
            className={`${s.toolToggleBtn} ${isSemanticSearch ? s.filterToggleActive : ''}`}
            title={t('library.semanticSearch') || '语义搜索'}
            aria-label={t('library.semanticSearch') || '语义搜索'}
            aria-pressed={isSemanticSearch}
           data-ui={uiClassTokens([s, sInline], (`${s.toolToggleBtn} ${isSemanticSearch ? s.filterToggleActive : ''}`))}>
            <LineIcon name="sparkles" size={15} />
          </button>
          <button
            type="button"
            onClick={() => { setSimilarSeedId(null); setSimilarModalOpen(true); }}
            className={s.toolToggleBtn}
            title={t('similar.title', '相似音检索')}
            aria-label={t('similar.title', '相似音检索')}
            data-testid="open-similar-search"
           data-ui={uiClassTokens([s, sInline], (s.toolToggleBtn))}>
            <LineIcon name="waveform" size={15} /> <span>{t('similar.title', '相似音检索')}</span>
          </button>
          <button
            type="button"
            onClick={() => setShowSearchPanel(!showSearchPanel)}
            className={`${s.toolToggleBtn} ${showSearchPanel ? s.filterToggleActive : ''}`}
            aria-label={t('library.filter')}
            aria-pressed={showSearchPanel}
           data-ui={uiClassTokens([s, sInline], (`${s.toolToggleBtn} ${showSearchPanel ? s.filterToggleActive : ''}`))}>
            <LineIcon name="sliders" size={14} /> <span>{t('library.filter')}</span>
          </button>

          {/* Search suggestions */}
          {searchSuggestions.length > 0 && searchQuery && !showSearchHistory && (
            <div className={s.searchHistory} data-ui={uiClassTokens([s, sInline], (s.searchHistory))}>
              <div className={s.searchHistoryHeader} data-ui={uiClassTokens([s, sInline], (s.searchHistoryHeader))}>
                <span className={s.searchHistoryTitle} data-ui={uiClassTokens([s, sInline], (s.searchHistoryTitle))}>{t('library.suggestions', 'Suggestions')}</span>
              </div>
              {searchSuggestions.map((sug) => (
                <div
                  key={`${sug.type}:${sug.value}`}
                  onClick={() => { setSearchQuery(sug.value); addSearchQuery(sug.value); }}
                  className={s.searchHistoryItem}
                 data-ui={uiClassTokens([s, sInline], (s.searchHistoryItem))}>
                  {sug.type === 'category' && <FolderOutlined className={sInline.c6} />}
                  {sug.type === 'tag' && <TagOutlined className={sInline.c6} />}
                  {sug.type === 'bpm' && <SoundOutlined className={sInline.c6} />}
                  {sug.type === 'key' && <PlayCircleOutlined className={sInline.c6} />}
                  <span className={sInline.c7} data-ui={uiClassTokens([s, sInline], (sInline.c7))}>{sug.label}</span>
                  <span className={sInline.c8} data-ui={uiClassTokens([s, sInline], (sInline.c8))}>{sug.type}</span>
                </div>
              ))}
            </div>
          )}

          {/* Search history dropdown */}
          {showSearchHistory && searchHistory.length > 0 && !searchQuery && (
            <div className={s.searchHistory} data-ui={uiClassTokens([s, sInline], (s.searchHistory))}>
              <div className={s.searchHistoryHeader} data-ui={uiClassTokens([s, sInline], (s.searchHistoryHeader))}>
                <span className={s.searchHistoryTitle} data-ui={uiClassTokens([s, sInline], (s.searchHistoryTitle))}>{t('library.searchHistory')}</span>
                <button onClick={() => { clearHistory(); setShowSearchHistory(false); }} className={s.searchHistoryClear} data-ui={uiClassTokens([s, sInline], (s.searchHistoryClear))}>{t('library.clearHistory')}</button>
              </div>
              {searchHistory.map((q) => (
                <div
                  key={q}
                  onClick={() => { setSearchQuery(q); setShowSearchHistory(false); addSearchQuery(q); }}
                  className={s.searchHistoryItem}
                 data-ui={uiClassTokens([s, sInline], (s.searchHistoryItem))}>
                  <ClockCircleOutlined className={sInline.c6} />
                  <span className={sInline.c7} data-ui={uiClassTokens([s, sInline], (sInline.c7))}>{q}</span>
                  <button onClick={(e) => { e.stopPropagation(); removeSearchQuery(q); }} className={sInline.c9} data-ui={uiClassTokens([s, sInline], (sInline.c9))}>
                    <CloseCircleOutlined className={sInline.c10} />
                  </button>
                </div>
              ))}
            </div>
          )}

          <AnimatePresence>
            {showSearchPanel && (
              <div className={sInline.c11} data-ui={uiClassTokens([s, sInline], (sInline.c11))}>
                <React.Suspense fallback={null}>
                <SearchPanel
                  isOpen={showSearchPanel}
                  onClose={() => setShowSearchPanel(false)}
                  filters={advancedFilters}
                  onFiltersChange={handleFiltersChange}
                  resultCount={displaySamples?.length || 0}
                />
                </React.Suspense>
              </div>
            )}
          </AnimatePresence>
        </div>

        {/* Active filter tags */}
        {hasActiveFilters && (
          <div className={s.filterTags} data-ui={uiClassTokens([s, sInline], (s.filterTags))}>
            {advancedFilters.categoryId && (
              <span className={s.filterTag} data-ui={uiClassTokens([s, sInline], (s.filterTag))}>
                {t('library.category')}: {categories?.find((c: Category) => c.id === advancedFilters.categoryId)?.name || advancedFilters.categoryId}
                <button className={s.filterTagClose} onClick={() => setAdvancedFilters(prev => { const { categoryId, ...rest } = prev; return rest; })} data-ui={uiClassTokens([s, sInline], (s.filterTagClose))}>×</button>
              </span>
            )}
            {advancedFilters.bpmMin !== undefined && (
              <span className={s.filterTag} data-ui={uiClassTokens([s, sInline], (s.filterTag))}>
                BPM: {advancedFilters.bpmMin}{advancedFilters.bpmMax ? `-${advancedFilters.bpmMax}` : '+'}
                <button className={s.filterTagClose} onClick={() => setAdvancedFilters(prev => { const { bpmMin, bpmMax, ...rest } = prev; return rest; })} data-ui={uiClassTokens([s, sInline], (s.filterTagClose))}>×</button>
              </span>
            )}
            {advancedFilters.durationMin !== undefined && (
              <span className={s.filterTag} data-ui={uiClassTokens([s, sInline], (s.filterTag))}>
                {t('library.duration')}: {advancedFilters.durationMin}s{advancedFilters.durationMax ? `-${advancedFilters.durationMax}s` : '+'}
                <button className={s.filterTagClose} onClick={() => setAdvancedFilters(prev => { const { durationMin, durationMax, ...rest } = prev; return rest; })} data-ui={uiClassTokens([s, sInline], (s.filterTagClose))}>×</button>
              </span>
            )}
            {advancedFilters.key && (
              <span className={s.filterTag} data-ui={uiClassTokens([s, sInline], (s.filterTag))}>
                {t('library.keyLabel')}: {advancedFilters.key}
                <button className={s.filterTagClose} onClick={() => setAdvancedFilters(prev => { const { key, ...rest } = prev; return rest; })} data-ui={uiClassTokens([s, sInline], (s.filterTagClose))}>×</button>
              </span>
            )}
            {advancedFilters.isFavorite && (
              <span className={s.filterTag} data-ui={uiClassTokens([s, sInline], (s.filterTag))}>
                {t('library.favoritesOnly')}
                <button className={s.filterTagClose} onClick={() => setAdvancedFilters(prev => { const { isFavorite, ...rest } = prev; return rest; })} data-ui={uiClassTokens([s, sInline], (s.filterTagClose))}>×</button>
              </span>
            )}
            {advancedFilters.tagIds && advancedFilters.tagIds.length > 0 && (
              <span className={s.filterTag} data-ui={uiClassTokens([s, sInline], (s.filterTag))}>
                {t('library.tags')}: {t('library.tagsCount', { count: advancedFilters.tagIds.length })}
                <button className={s.filterTagClose} onClick={() => setAdvancedFilters(prev => { const { tagIds, ...rest } = prev; return rest; })} data-ui={uiClassTokens([s, sInline], (s.filterTagClose))}>×</button>
              </span>
            )}
            <button className={s.filterTagClear} onClick={() => setAdvancedFilters({})} data-ui={uiClassTokens([s, sInline], (s.filterTagClear))}>
              {t('library.clearAll')}
            </button>
          </div>
        )}
      </div>

      {/* Content */}
      <div ref={contentRef}  tabIndex={0} onKeyDown={handleListKeyDown} className={`${s.contentArea} ${sInline.c12}`} data-ui={uiClassTokens([s, sInline], (`${s.contentArea} ${sInline.c12}`))}>
        {isLoading ? (
          <SampleListSkeleton count={12} viewMode={viewMode} />
        ) : displaySamples && displaySamples.length > 0 ? (
          <>
            {/* List view */}
            {viewMode === 'list' && (
              <div className={sInline.c13} data-ui={uiClassTokens([s, sInline], (sInline.c13))}>
                <div className={s.listHeader} data-ui={uiClassTokens([s, sInline], (s.listHeader))}>
                  <div className={s.colPlay}  data-ui={uiClassTokens([s, sInline], (s.colPlay))}/>
                  <div className={s.colName} data-ui={uiClassTokens([s, sInline], (s.colName))}><SortHeader field="fileName" label={t('library.sort.name')} /></div>
                  <div className={s.colWave} data-ui={uiClassTokens([s, sInline], (s.colWave))}>{t('library.waveformLabel', '波形')}</div>
                  <div className={s.colCat}  data-ui={uiClassTokens([s, sInline], (s.colCat))}/>
                  <div className={s.colBpm} data-ui={uiClassTokens([s, sInline], (s.colBpm))}><SortHeader field="bpm" label="BPM" /></div>
                  <div className={s.colKey} data-ui={uiClassTokens([s, sInline], (s.colKey))}><SortHeader field="key" label="KEY" /></div>
                  <div className={s.colDur} data-ui={uiClassTokens([s, sInline], (s.colDur))}><SortHeader field="duration" label={t('library.sort.time')} /></div>
                  <div className={s.colActions}  data-ui={uiClassTokens([s, sInline], (s.colActions))}/>
                </div>

                <div className={sInline.c7} role="list" aria-label={t('a11y.sampleList')} data-ui={uiClassTokens([s, sInline], (sInline.c7))}>
                  <AutoSizer disableWidth>
                    {({ height }) => (
                      <List ref={listRef} height={height} itemCount={displaySamples.length} itemSize={listRowHeight} width="100%" overscanCount={10} onItemsRendered={onItemsRendered} className={sInline.c14} data-ui="c14">
                        {Row}
                      </List>
                    )}
                  </AutoSizer>
                </div>
              </div>
            )}

            {/* Grid view */}
            {viewMode === 'grid' && (
              <AutoSizer>
                {({ width, height }) => {
                  const COLUMN_WIDTH = 236;
                  const ROW_HEIGHT_GRID = 216;
                  const columnCount = Math.max(1, Math.floor(width / COLUMN_WIDTH));
                  const rowCount = Math.ceil(displaySamples.length / columnCount);

                  const GridCell = ({ columnIndex, rowIndex, style }: { columnIndex: number; rowIndex: number; style: React.CSSProperties }) => {
                    const idx = rowIndex * columnCount + columnIndex;
                    if (idx >= displaySamples.length) return <div style={style} />;
                    const sample = displaySamples[idx];
                    return (
                      <div style={{ ...style, padding: '6px 7px' }} data-motion-row>
                        <GridSampleCard sample={sample} isSelected={selectedIds.has(sample.id)} isMultiSelectMode={isMultiSelectMode} index={idx} onPlay={handlePlay} onFavorite={handleFavorite} onSelect={handleSelect} onContextMenu={handleSampleContextMenu} onNativeDragStart={handleNativeDragStart} onInternalSampleDrag={internalSampleDragHandler} />
                      </div>
                    );
                  };

                  return (
                    <Grid
                      columnCount={columnCount}
                      columnWidth={COLUMN_WIDTH}
                      height={height}
                      rowCount={rowCount}
                      rowHeight={ROW_HEIGHT_GRID}
                      width={width}
                      overscanRowCount={5}
                      className={sInline.c14} data-ui="c14"
                      onItemsRendered={({ visibleRowStopIndex }) => {
                        if (hasNextPage && !isFetchingNextPage && (visibleRowStopIndex + 1) * columnCount >= displaySamples.length - 20) {
                          void fetchNextPage();
                        }
                      }}
                    >
                      {GridCell}
                    </Grid>
                  );
                }}
              </AutoSizer>
            )}

            {/* Waveform view */}
            {viewMode === 'waveform' && (
              <AutoSizer disableWidth>
                {({ height }) => (
                  <List height={height} itemCount={displaySamples.length} itemSize={Math.round(listRowHeight * 1.28)} width="100%" overscanCount={15} onItemsRendered={onItemsRendered} className={sInline.c14} data-ui="c14">
                    {({ index, style }) => {
                      const sample = displaySamples[index];
                      if (!sample) return null;
                      return (
                        <div style={style} data-motion-row>
                          <WaveformRowView sample={sample} index={index} onPlay={handlePlay} onFavorite={handleFavorite} onSelect={handleSelect} onSeek={handleSeek} onContextMenu={handleSampleContextMenu} onNativeDragStart={handleNativeDragStart} onInternalSampleDrag={internalSampleDragHandler} />
                        </div>
                      );
                    }}
                  </List>
                )}
              </AutoSizer>
            )}
          </>
        ) : (
          <div className={s.emptyState} data-ui={uiClassTokens([s, sInline], (s.emptyState))}>
            <EmptyState
              type="no-samples"
              action={
                <Button type="primary" icon={<LineIcon name="folderPlus" size={15} />} onClick={handleAddFolder} size="middle">
                  {t('library.addSampleFolder')}
                </Button>
              }
            />
          </div>
        )}
      </div>

      {/* Batch action bar */}
      <AnimatePresence>
        {isMultiSelectMode && selectedIds.size > 0 && (
          <motion.div
            initial={{ y: 80, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: 80, opacity: 0 }}
            transition={{ type: 'spring', stiffness: 400, damping: 30 }}
            className={s.batchBar}
          >
            <span className={s.batchInfo} data-ui={uiClassTokens([s, sInline], (s.batchInfo))}>
              {t('library.batch.selected')} <span className={s.batchCount} data-ui={uiClassTokens([s, sInline], (s.batchCount))}>{selectedIds.size}</span> {t('library.batch.items')}
            </span>
            <div className={sInline.c15}  data-ui={uiClassTokens([s, sInline], (sInline.c15))}/>
            <div className={s.batchActions} data-ui={uiClassTokens([s, sInline], (s.batchActions))}>
              {/* 全选 */}
              <Button size="small" icon={<CheckOutlined />} onClick={() => selectAll(displaySamples?.map(s => s.id) || [])}>{t('library.batch.selectAll', '全选')}</Button>

              {/* 标签 - 下拉选择 */}
              <Dropdown menu={{
                items: (tags || []).map(tag => ({
                  key: String(tag.id),
                  label: (
                    <span className={sInline.c16} data-ui={uiClassTokens([s, sInline], (sInline.c16))}>
                      <span className={sInline.p1} style={{ background: tag.color || 'var(--brand-primary)' }}  data-ui={uiClassTokens([s, sInline], (sInline.p1))}/>
                      {tag.name}
                    </span>
                  ),
                  onClick: async () => {
                    try {
                      await ipcClient.batchAddTag(Array.from(selectedIds), tag.id);
                      queryClient.invalidateQueries({ queryKey: ['samples'] });
                      feedback.toast.success(t('library.batch.tagAdded'));
                    } catch (err) { handleIpcError(err); }
                  },
                })),
              }} trigger={['click']}>
                <Button size="small" icon={<TagOutlined />}>{t('library.batch.addTag')} <DownOutlined className={sInline.c17} /></Button>
              </Dropdown>

              {/* 分类 - 下拉选择 */}
              <Dropdown menu={{
                items: (categories || []).map(cat => ({
                  key: String(cat.id),
                  label: cat.name,
                  onClick: async () => {
                    try {
                      await ipcClient.updateSamplesCategory(Array.from(selectedIds), cat.id);
                      queryClient.invalidateQueries({ queryKey: ['samples'] });
                      feedback.toast.success(t('library.batch.categoryMoved'));
                    } catch (err) { handleIpcError(err); }
                  },
                })),
              }} trigger={['click']}>
                <Button size="small" icon={<FolderOutlined />}>{t('library.batch.moveCategory')} <DownOutlined className={sInline.c17} /></Button>
              </Dropdown>

              {/* 播放列表 - 下拉选择 */}
              <Dropdown menu={{
                items: [
                  ...(usePlaylistStore.getState().playlists || []).map(pl => ({
                    key: String(pl.id),
                    label: pl.name,
                    onClick: () => { usePlaylistStore.getState().addToPlaylist(pl.id, Array.from(selectedIds)); feedback.toast.success(t('library.batch.addedToList', '已添加到播放列表')); },
                  })),
                  { key: 'new', label: `+ ${t('library.batch.newPlaylist', '新建播放列表')}`, onClick: () => {
                    usePlaylistStore.getState().createPlaylist(t('sidebar.defaultPlaylist')).then(p => { usePlaylistStore.getState().addToPlaylist(p.id, Array.from(selectedIds)); feedback.toast.success(t('library.batch.addedToList', '已添加到播放列表')); });
                  }},
                ],
              }} trigger={['click']}>
                <Button size="small" icon={<UnorderedListOutlined />}>{t('library.batch.addToList')} <DownOutlined className={sInline.c17} /></Button>
              </Dropdown>

              {/* 导出 ZIP */}
              <Button size="small" icon={<FileZipOutlined />} onClick={async () => {
                try {
                  const result = await ipcClient.exportSamplesPackage(Array.from(selectedIds));
                  if (result) feedback.toast.success(t('library.batch.exported', '已导出 {{count}} 个采样', { count: result.count }));
                } catch (err) { handleIpcError(err); }
              }}>{t('library.batch.exportZip', '导出ZIP')}</Button>

              {/* 导出 JSON */}
              <Button size="small" icon={<CopyOutlined />} onClick={handleBatchExport}>{t('library.export')}</Button>

              {/* 拖拽到 DAW */}
              <Button size="small" icon={<DesktopOutlined />} draggable onDragStart={handleSelectedNativeDragStart}>
                {t('library.batch.dragToDAW')}
              </Button>

              {/* 删除 */}
              <Button size="small" danger icon={<DeleteOutlined />} onClick={() => { handleBatchDelete(); }}>{t('library.delete')}</Button>

              <div className={sInline.c15}  data-ui={uiClassTokens([s, sInline], (sInline.c15))}/>
              <Button size="small" type="text" onClick={clearSelection}>{t('library.batch.deselect')}</Button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
      <MenuComponent />
      </div>
      {/* Detail panel */}
      {detailSample && (
        <React.Suspense fallback={null}>
          <SampleDetailPanel sample={detailSample} onClose={() => setDetailSample(null)} onFavorite={handleFavorite} onFindSimilar={(smp) => { setSimilarSeedId(smp.id); setSimilarModalOpen(true); }} onSendToStacks={(smp) => { void handleSendToStacks(smp); }} onInternalSampleDrag={internalSampleDragHandler} />
        </React.Suspense>
      )}
      <SimilarSoundModal
        open={similarModalOpen}
        onClose={() => { setSimilarModalOpen(false); setSimilarSeedId(null); }}
        seedSampleId={similarSeedId}
        onLocateSample={(id) => {
          useLibraryStore.getState().setSelectedSample(id);
          window.dispatchEvent(new CustomEvent('samplerhub:open-sample-detail', { detail: { sampleId: id } }));
        }}
      />
    </div>
  );
};

// Isolated waveform row: subscribes to playback currentTime ONLY when this sample is active.
const WaveformRowView: React.FC<any> = React.memo(({ sample, index, onPlay, onFavorite, onSelect, onSeek, onContextMenu, onNativeDragStart, onInternalSampleDrag }) => {
  const currentTime = usePlayerStore((s) => (s.currentSampleId === sample.id ? s.currentTime : 0));
  const isSelected = useLibraryStore((s) => s.selectedIds.has(sample.id));
  const isMultiSelectMode = useLibraryStore((s) => s.isMultiSelectMode);
  return (
    <WaveformSampleRow
      sample={sample}
      currentTime={currentTime}
      isSelected={isSelected}
      isMultiSelectMode={isMultiSelectMode}
      index={index}
      onPlay={onPlay}
      onFavorite={onFavorite}
      onSelect={onSelect}
      onSeek={onSeek}
      onContextMenu={onContextMenu}
      onNativeDragStart={onNativeDragStart}
      onInternalSampleDrag={onInternalSampleDrag}
    />
  );
});
WaveformRowView.displayName = 'WaveformRowView';

// Isolated progress banner: subscribes only to scanProgresses map.
const LibraryScanProgress: React.FC = React.memo(() => {
  const { t } = useTranslation();
  const isScanning = useLibraryStore((s) => s.isScanning);
  const scanProgresses = useLibraryStore((s) => s.scanProgresses);
  if (!isScanning && scanProgresses.size === 0) return null;
  if (scanProgresses.size === 0) return null;
  return (
    <div className={s.scanProgressList} data-ui={uiClassTokens([s, sInline], (s.scanProgressList))}>
      {Array.from(scanProgresses.values()).map((progress) => (
        <div key={progress.folderPath} className={s.scanProgressItem} data-ui={uiClassTokens([s, sInline], (s.scanProgressItem))}>
          <span className={s.scanProgressFolder} title={progress.folderPath} data-ui={uiClassTokens([s, sInline], (s.scanProgressFolder))}>
            {progress.folderPath === METADATA_PROGRESS_KEY
              ? t('library.analyzingLibrary')
              : progress.folderPath === 'default'
                ? t('library.scanning')
                : progress.folderPath.split(/[/\\]/).pop() || progress.folderPath}
          </span>
          <div className={s.scanProgressBar} data-ui={uiClassTokens([s, sInline], (s.scanProgressBar))}>
            <div
              className={s.scanProgressFill}
              style={{ width: `${progress.total > 0 ? Math.min(100, Math.max(0, (progress.current / progress.total) * 100)) : 0}%` }}
             data-ui={uiClassTokens([s, sInline], (s.scanProgressFill))}/>
          </div>
          <span className={s.scanProgressText} data-ui={uiClassTokens([s, sInline], (s.scanProgressText))}>
            {progress.phase === 'scanning' && t('library.scanningFiles')}
            {(progress.phase === 'parsing' || progress.phase === 'classifying') && t('library.classifyingFile', { file: progress.currentFile, current: progress.current, total: progress.total })}
            {progress.phase === 'embedding' && t('library.generatingEmbeddings', { current: progress.current, total: progress.total })}
          </span>
        </div>
      ))}
      {Array.from(scanProgresses.values()).some((p) => p.ffmpegMissing) && (
        <div className={s.ffmpegWarning} data-ui={uiClassTokens([s, sInline], (s.ffmpegWarning))}>
          <span>{t('library.ffmpegMissing')}</span>
          <a href="https://ffmpeg.org/download.html" target="_blank" rel="noopener noreferrer">{t('library.ffmpegDownload')}</a>
        </div>
      )}
    </div>
  );
});
LibraryScanProgress.displayName = 'LibraryScanProgress';

export default LibraryPage;

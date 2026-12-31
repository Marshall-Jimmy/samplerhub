import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import i18n from '../i18n';
import { Button, Checkbox, Dropdown, Input, Modal, Progress, Slider, Switch, Tag } from 'antd';
import type { MenuProps } from 'antd';
import { useQueryClient } from '@tanstack/react-query';
import { feedback } from '../utils/feedback';
import { uiClassTokens } from '../utils/uiClassTokens';
import { LineIcon } from '../components/common/LineIcon';
import { NiceSelect } from '../components/common/NiceSelect';
import StackRow from '../components/stacks/StackRow';
import StacksBrowseDrawer from '../components/stacks/StacksBrowseDrawer';
import ChannelAgreementModal from '../components/online/ChannelAgreementModal';
import { SamplePickerModal, type PickedSample } from '../components/common/SamplePickerModal';
import { SPLICE_AGREEMENT } from '@shared/constants/onlineChannels';
import { encodeWavPcm16 } from '@shared/audio/pitchDsp';
import { ipcClient } from '../services/ipcClient';
import { stacksEngine } from '../services/stacks/stacksEngine';
import { useStacksEngineState } from '../hooks/useStacksEngine';
import { getSharedAudioContext, resumeSharedAudio } from '../services/audio/masterRack';
import { useStacksStore, serializeStackRecipeJson } from '../services/stacks/stacksStore';
import { addOnlineSampleToStacks, getStacksSyncedPreviewEnabled, setStacksSyncedPreviewEnabled } from '../services/stacks/onlinePreviewBridge';
import { onlineSampleKey, useOnlineLibraryStore } from '../stores/onlineLibraryStore';
import { getOnlineDragToken, prepareOnlineDrag } from '../utils/onlineDrag';
import {
  MAX_STACK_LAYERS,
  getStackLayerColor,
  sourceBadgeLabel,
  type OnlineChannelId,
  type OnlineSampleItem,
  type StackLayer,
} from '../services/stacks/stackTypes';
import {
  getProjectCycleBeats,
  isStackLayerLocked,
  isValidSeedLoop,
  kindToRole,
  parseSampleBpm,
  parseSampleKey,
  parseStackInstruction,
  stackTargetLabel,
  type StackTargetKind,
} from '../services/stacks/stackTheory';
import {
  defaultVolumeForRole,
  findSimilarLoopSeeds,
  flipStackStyle,
  generateStackFromPrompt,
  generateStackFromSeed,
  spinUnlockedLayers,
  suggestCompatibleLayerForStack,
  suggestLayerForKind,
  swapOneLayerCandidate,
  type GeneratedStackResult,
} from '../services/stacks/stackGenerator';
import {
  getOnlineChannelAvailability,
  searchOnlineGroup,
  type OnlineChannelAvailability,
} from '../services/stacks/onlineStacksSource';
import s from '../styles/pages/stacks-page.module.css';

const u = (...cls: Array<string | false | undefined>) => uiClassTokens([s], cls.filter(Boolean).join(' '));

const GENRES = ['House', 'Lofi', 'Trap', 'Techno', 'Drill', 'Drum & Bass'];
const STACK_KINDS: StackTargetKind[] = ['drums', 'hat', 'bass', 'melody', 'keys', 'pad', 'vocal', 'fx'];
const KEY_ROOTS = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const STARTER_CARDS = [
  { title: 'Tech House', meta: '128 BPM · A min', prompt: 'Tech House 128 BPM A minor punchy groove' },
  { title: 'Dark Trap', meta: '140 BPM · F# min', prompt: 'Dark Trap 140 BPM F# minor 808 hi-hat' },
  { title: 'Chill Lofi', meta: '86 BPM · D min', prompt: 'Chill Lofi 86 BPM D minor warm rhodes vinyl' },
  { title: 'Liquid DnB', meta: '174 BPM · G min', prompt: 'Liquid Drum and Bass 174 BPM G minor atmospheric' },
  { title: 'Deep House', meta: '122 BPM · C min', prompt: 'Deep House 122 BPM C minor lush chords bass' },
  { title: 'Synthwave', meta: '116 BPM · F min', prompt: 'Synthwave 116 BPM F minor retro analog arp' },
];

interface StacksPageProps {
  onOpenOnline?: () => void;
  onOpenGeneralSettings?: () => void;
  onOpenAiSettings?: () => void;
}

function modeToChannelPref(mode: 'auto' | OnlineChannelId): OnlineChannelId[] | 'auto' {
  return mode === 'auto' ? 'auto' : [mode];
}

function cleanAudioTitle(name: string): string {
  return name.replace(/\.[a-z0-9]+$/i, '').replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
}

async function prepareLocalAudioBytes(raw: ArrayBuffer, fileName: string): Promise<OnlineSampleItem> {
  const ext = fileName.split('.').pop()?.toLowerCase() || '';
  if (!['wav', 'mp3', 'flac', 'ogg', 'm4a', 'aiff', 'aif'].includes(ext)) {
    throw new Error(i18n.t('stacksPage.unsupportedFileType'));
  }
  const saved = await ipcClient.stacksImportLocalAudio({ data: new Uint8Array(raw), fileName });
  const ctx = getSharedAudioContext();
  const decoded = await new Promise<AudioBuffer>((resolve, reject) => {
    ctx.decodeAudioData(raw.slice(0), resolve, () => reject(new Error(i18n.t('stacksPage.decodeFailed'))));
  });
  if (decoded.duration > 30.5) {
    throw new Error(i18n.t('stacksPage.tooLong', { sec: decoded.duration.toFixed(1) }));
  }
  if (decoded.duration < 0.35) {
    throw new Error(i18n.t('stacksPage.tooShort'));
  }
  const { detectSimpleBpm } = await import('../services/stacks/stackTheory');
  const det = detectSimpleBpm(decoded.getChannelData(0), decoded.sampleRate, 24);
  const bpm = det && det.bpm >= 40 && det.bpm <= 300 ? Math.round(det.bpm) : null;
  return {
    id: `local-${saved.filePath}`,
    name: cleanAudioTitle(fileName),
    tags: ['loop'],
    duration: decoded.duration,
    previewUrl: '',
    source: 'recording',
    extras: {
      filePath: saved.filePath,
      localFile: '1',
      category: 'loop',
      ...(bpm ? { bpm: String(bpm) } : {}),
    },
  };
}

export const StacksPage: React.FC<StacksPageProps> = ({ onOpenOnline }) => {
  const { t } = useTranslation();
  const project = useStacksStore(st => st.activeProject);
  const dirty = useStacksStore(st => st.dirty);
  const savedProjects = useStacksStore(st => st.savedProjects);
  const canUndo = useStacksStore(st => st.past.length > 0);
  const canRedo = useStacksStore(st => st.future.length > 0);
  const engine = useStacksEngineState();
  const queryClient = useQueryClient();

  const favorites = useOnlineLibraryStore(st => st.favorites);
  const importedMap = useOnlineLibraryStore(st => st.importedMap);
  const importDefaults = useOnlineLibraryStore(st => st.importDefaults);
  const toggleFavorite = useOnlineLibraryStore(st => st.toggleFavorite);
  const markImported = useOnlineLibraryStore(st => st.markImported);

  const [selectedGenre, setSelectedGenre] = useState('House');
  const [prompt, setPrompt] = useState('');
  const [advOpen, setAdvOpen] = useState(false);
  const [channelMode, setChannelMode] = useState<'auto' | OnlineChannelId>('auto');
  const [layerCount, setLayerCount] = useState('6');
  const [harmonicMode, setHarmonicMode] = useState(false);

  const [openPop, setOpenPop] = useState<'bpm' | 'key' | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [swapTargetUid, setSwapTargetUid] = useState<string | null>(null);
  const [spinning, setSpinning] = useState(false);

  const [addOpen, setAddOpen] = useState(false);
  const [addTab, setAddTab] = useState<'recommend' | 'search' | 'local'>('recommend');
  const [addBusy, setAddBusy] = useState(false);
  const [kindBusy, setKindBusy] = useState<string | null>(null);

  const [exportOpen, setExportOpen] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);
  const [exportProgress, setExportProgress] = useState(0);
  const [exportLabel, setExportLabel] = useState('');
  const [lastExportPath, setLastExportPath] = useState<string | null>(null);

  const [libraryOpen, setLibraryOpen] = useState(false);
  const [saveName, setSaveName] = useState('');
  const [nlOpen, setNlOpen] = useState(false);
  const [nlCmd, setNlCmd] = useState('');
  const [nlBusy, setNlBusy] = useState(false);
  const [flipStyle, setFlipStyle] = useState('House');
  const [flipBusy, setFlipBusy] = useState(false);

  const [searchQ, setSearchQ] = useState('loop');
  const [searchCh, setSearchCh] = useState<'auto' | OnlineChannelId>('auto');
  const [searching, setSearching] = useState(false);
  const [searchResults, setSearchResults] = useState<OnlineSampleItem[]>([]);

  const [recording, setRecording] = useState(false);
  const [recBars, setRecBars] = useState('1');
  const [recRemain, setRecRemain] = useState(0);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recChunksRef = useRef<Blob[]>([]);
  const recTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const fileIntentRef = useRef<'seed' | 'layer'>('seed');
  const [libPickerOpen, setLibPickerOpen] = useState(false);
  const libIntentRef = useRef<'seed' | 'layer'>('seed');
  const openLibraryPicker = (intent: 'seed' | 'layer') => {
    libIntentRef.current = intent;
    setLibPickerOpen(true);
  };
  const recipeInputRef = useRef<HTMLInputElement | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const dragTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [agreementOpen, setAgreementOpen] = useState(false);
  const [agreementBusy, setAgreementBusy] = useState(false);
  const [avail, setAvail] = useState<OnlineChannelAvailability | null>(null);
  const [swappingUid, setSwappingUid] = useState<string | null>(null);
  const [hoveredUid, setHoveredUid] = useState<string | null>(null);
  const [autoPitchAll, setAutoPitchAll] = useState(true);

  useEffect(() => {
    void getOnlineChannelAvailability().then(setAvail).catch(() => {});
  }, [addOpen, advOpen]);

  useEffect(() => {
    const handler = (ev: Event) => {
      const q = (ev as CustomEvent<{ prompt?: string }>).detail?.prompt?.trim();
      if (q) void handleGenerateStyleRef.current(q);
    };
    window.addEventListener('samplerhub:stacks-generate', handler);
    return () => window.removeEventListener('samplerhub:stacks-generate', handler);
  }, []);

  const cycleBeats = getProjectCycleBeats(project);
  const totalBars = Math.max(2, Math.round(cycleBeats / 4));
  const bpmMin = Math.max(40, Math.min(300, Math.ceil(project.baseBpm * 0.8)));
  const bpmMax = Math.max(40, Math.min(300, Math.ceil(project.baseBpm * 1.2)));
  const wrappedBeats = ((engine.positionBeats % cycleBeats) + cycleBeats) % cycleBeats;
  const activeBarIdx = engine.playing ? Math.floor(wrappedBeats / 4) % totalBars : -1;
  const barBeatFrac = engine.playing ? (wrappedBeats % 4) / 4 : 0;
  const readoutBar = Math.floor(wrappedBeats / 4) + 1;
  const readoutBeat = Math.floor(wrappedBeats % 4) + 1;
  const masterVolume = engine.masterVolume ?? stacksEngine.getMasterVolume();
  const swapTargetLayer = swapTargetUid ? project.layers.find(l => l.uid === swapTargetUid) ?? null : null;
  const anySolo = project.layers.some(l => l.solo);
  const maxLevel = Object.values(engine.levels).reduce((m, v) => (v > m ? v : m), 0);
  const favoriteKeys = new Set(favorites.map(f => f.key));

  const applyGenerated = async (res: GeneratedStackResult, toastText?: string) => {
    useStacksStore.getState().replaceGeneratedLayers({
      name: res.name,
      prompt: res.prompt,
      bpm: res.bpm,
      targetKey: res.targetKey,
      layers: res.layers,
      seedId: res.seedId,
    });
    stacksEngine.stop();
    stacksEngine.play();
    feedback.toast.success(toastText || t('stacksPage.configuredToast', { count: res.layers.length, bpm: res.bpm, key: res.targetKey }));
  };

  const handleGenerateStyle = async (override?: string) => {
    if (addBusy) return;
    const q = (override ?? (prompt.trim() || selectedGenre)).trim();
    setAddBusy(true);
    try {
      const res = await generateStackFromPrompt(q, {
        channels: modeToChannelPref(channelMode),
        layerCount: Number(layerCount) || 6,
        harmonicMode,
      });
      await applyGenerated(res);
      setPrompt('');
    } catch (err) {
      feedback.toast.error(t('stacksPage.generationFailed', { message: (err as Error).message }));
    } finally {
      setAddBusy(false);
    }
  };
  const handleGenerateStyleRef = useRef(handleGenerateStyle);
  handleGenerateStyleRef.current = handleGenerateStyle;

  const handleSeedFromOnline = async (sample: OnlineSampleItem) => {
    if (addBusy) return;
    if (!isValidSeedLoop(sample)) {
      feedback.toast.warning(t('stacksPage.seedNeedsLoop'), { description: t('stacksPage.seedFindingSimilar') });
      setAddBusy(true);
      try {
        const similar = await findSimilarLoopSeeds(sample, modeToChannelPref(channelMode));
        if (similar.length) {
          setSearchResults(similar);
          setAddTab('search');
          setAddOpen(true);
        } else {
          feedback.toast.info(t('stacksPage.noSimilarLoop'));
        }
      } catch (err) {
        feedback.toast.error((err as Error).message);
      } finally {
        setAddBusy(false);
      }
      return;
    }
    setAddBusy(true);
    setAddOpen(false);
    try {
      const res = await generateStackFromSeed(sample, { channels: modeToChannelPref(channelMode) });
      await applyGenerated(res, t('stacksPage.seedConfigured', { count: res.layers.length }));
    } catch (err) {
      feedback.toast.error(t('stacksPage.seedGenerationFailed', { message: (err as Error).message }));
    } finally {
      setAddBusy(false);
    }
  };

  /** 把已解析好的本地/曲库音频按意图应用：seed 当种子生成整套，layer 直接加一层 */
  const applyLocalAudioItem = async (item: OnlineSampleItem, intent: 'seed' | 'layer') => {
    if (intent === 'seed') {
      setAddOpen(false);
      const res = await generateStackFromSeed(item, { channels: modeToChannelPref(channelMode) });
      await applyGenerated(res, t('stacksPage.loopConfigured', { count: res.layers.length }));
    } else {
      const r = addOnlineSampleToStacks(item);
      if (r.ok) {
        feedback.toast.success(t('stacksPage.layerAdded'));
        setAddOpen(false);
      } else if (r.reason === 'full') feedback.toast.info(t('stacksPage.fullLayers'));
      else if (r.reason === 'duplicate') feedback.toast.info(t('stacksPage.duplicateLayer'));
    }
  };

  const handleLocalFiles = async (files: FileList | File[], intent: 'seed' | 'layer') => {
    const list = Array.from(files || []);
    if (!list.length) return;
    const f = list[0];
    setAddBusy(true);
    try {
      const item = await prepareLocalAudioBytes(await f.arrayBuffer(), f.name);
      await applyLocalAudioItem(item, intent);
    } catch (err) {
      feedback.toast.error((err as Error).message || t('stacksPage.importAudioFailed'));
    } finally {
      setAddBusy(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  /** 从本地曲库直接挑选一个音频当种子 / 加一层（无需先在资源管理器里找文件） */
  const handlePickFromLibrary = async (sample: PickedSample) => {
    const intent = libIntentRef.current;
    setLibPickerOpen(false);
    setAddOpen(false);
    setAddBusy(true);
    try {
      const raw = await ipcClient.getAudioBuffer(sample.filePath);
      if (!raw) throw new Error(t('stacksPage.cannotReadLibraryFile'));
      const bytes = raw instanceof ArrayBuffer
        ? raw
        : new Uint8Array(raw).buffer.slice(0);
      const fileName = sample.fileName || sample.filePath.split(/[\\/]/).pop() || 'loop.wav';
      const item = await prepareLocalAudioBytes(bytes, fileName);
      await applyLocalAudioItem(item, intent);
    } catch (err) {
      feedback.toast.error((err as Error).message || t('stacksPage.importAudioFailed'));
    } finally {
      setAddBusy(false);
    }
  };

  const handleQuickAddAuto = async (closeAfter = false) => {
    if (addBusy || kindBusy || project.layers.length >= MAX_STACK_LAYERS) return;
    setKindBusy('auto');
    try {
      const sample = await suggestCompatibleLayerForStack(project.layers, {
        bpm: project.bpm,
        targetKey: project.targetKey,
        prompt: project.prompt,
        channels: modeToChannelPref(channelMode),
      });
      if (!sample) feedback.toast.info(t('stacksPage.noNewLoopHint'));
      else {
        const r = addOnlineSampleToStacks(sample);
        if (r.ok) {
          feedback.toast.success(t('stacksPage.addedNamed', { name: cleanAudioTitle(sample.name).slice(0, 28) }));
          if (closeAfter) setAddOpen(false);
        } else if (r.reason === 'full') feedback.toast.info(t('stacksPage.maxLayers'));
        else if (r.reason === 'duplicate') feedback.toast.info(t('stacksPage.duplicateDrawn'));
      }
    } catch (err) {
      feedback.toast.error(t('stacksPage.addLayerFailed', { message: (err as Error).message }));
    } finally {
      setKindBusy(null);
    }
  };

  const handleAddKind = async (kind: StackTargetKind, closeAfter = false) => {
    if (addBusy || kindBusy || project.layers.length >= MAX_STACK_LAYERS) return;
    setKindBusy(kind);
    try {
      const sample = await suggestLayerForKind(project.layers, kind, {
        bpm: project.bpm,
        targetKey: project.targetKey,
        channels: modeToChannelPref(channelMode),
      });
      if (!sample) feedback.toast.info(t('stacksPage.noKindFound', { kind: stackTargetLabel(kind) }));
      else {
        const r = addOnlineSampleToStacks(sample);
        if (r.ok) {
          feedback.toast.success(t('stacksPage.addedKind', { kind: stackTargetLabel(kind) }));
          if (closeAfter) setAddOpen(false);
        } else if (r.reason === 'full') feedback.toast.info(t('stacksPage.maxLayers'));
        else if (r.reason === 'duplicate') feedback.toast.info(t('stacksPage.duplicateDrawnRetry'));
      }
    } catch (err) {
      feedback.toast.error(t('stacksPage.addLayerFailed', { message: (err as Error).message }));
    } finally {
      setKindBusy(null);
    }
  };

  const handleSwapLayer = async (uid: string) => {
    if (swappingUid) return;
    const layer = project.layers.find(l => l.uid === uid);
    if (!layer) return;
    if (isStackLayerLocked(project, layer)) {
      feedback.toast.info(t('stacksPage.layerLocked'));
      return;
    }
    setSwappingUid(uid);
    try {
      const next = await swapOneLayerCandidate(project.layers, uid, {
        channels: modeToChannelPref(channelMode),
        bpm: project.bpm,
        targetKey: project.targetKey,
        harmonicMode: true,
      });
      if (next) useStacksStore.getState().swapLayerSample(uid, next);
      else feedback.toast.info(t('stacksPage.noSameKindLoop'));
    } catch (err) {
      feedback.toast.error(t('stacksPage.swapFailed', { message: (err as Error).message }));
    } finally {
      setSwappingUid(null);
    }
  };

  const handleSpinUnlocked = async () => {
    if (spinning || !project.layers.length) return;
    const unlockedCount = project.layers.filter(l => !isStackLayerLocked(project, l)).length;
    if (unlockedCount === 0) {
      feedback.toast.info(t('stacksPage.allLocked'));
      return;
    }
    setSpinning(true);
    try {
      const replacements = await spinUnlockedLayers(project, {
        channels: modeToChannelPref(channelMode),
        harmonicMode,
      });
      if (replacements.length > 0) {
        useStacksStore.getState().replaceUnlockedLayers(replacements);
        feedback.toast.success(t('stacksPage.spunToast', { count: replacements.length }));
      } else {
        feedback.toast.info(t('stacksPage.noReplaceLoop'));
      }
    } catch (err) {
      feedback.toast.error(t('stacksPage.spinFailed', { message: (err as Error).message }));
    } finally {
      setSpinning(false);
    }
  };

  const handleImportLayerToLibrary = async (sample: OnlineSampleItem) => {
    if (sample.source === 'recording' || sample.extras?.localFile === '1') {
      feedback.toast.info(t('stacksPage.sampleOnDisk'));
      return;
    }
    const url = sample.downloadUrl || sample.previewUrl;
    if (!url) {
      feedback.toast.error(t('stacksPage.missingDownloadUrl'));
      return;
    }
    try {
      const res = await ipcClient.onlineDownload(
        url,
        `${cleanAudioTitle(sample.name) || sample.id}.wav`,
        undefined,
        undefined,
        sample.source,
        {
          categoryId: importDefaults.categoryId,
          tagNames: importDefaults.tagNames,
          markFavorite: importDefaults.markFavorite,
          dedup: true,
        },
      );
      markImported(sample.source, sample.id, {
        path: res.path,
        sampleId: res.sampleId,
        deduplicated: res.deduplicated,
      });
      void queryClient.invalidateQueries({ queryKey: ['samples'] });
      void queryClient.invalidateQueries({ queryKey: ['categories'] });
      void queryClient.invalidateQueries({ queryKey: ['tags'] });
      void queryClient.invalidateQueries({ queryKey: ['folderTree'] });
      if (res.deduplicated) feedback.toast.info(t('stacksPage.alreadyInLibrary'));
      else feedback.toast.success(t('stacksPage.importedToLibrary'));
    } catch (err) {
      feedback.toast.error(t('stacksPage.importFailed', { message: (err as Error).message }));
    }
  };

  const handlePrepareLayerDrag = (layer: StackLayer) => {
    if (layer.sample.source === 'recording' || layer.sample.extras?.filePath) return;
    void prepareOnlineDrag({
      id: layer.sample.id,
      name: layer.sample.name,
      previewUrl: layer.sample.previewUrl,
      downloadUrl: layer.sample.downloadUrl,
      source: layer.sample.source,
    });
  };

  const handleDragLayerToDaw = (e: React.DragEvent, layer: StackLayer) => {
    const importedRecord = importedMap[onlineSampleKey(layer.sample.source, layer.sample.id)];
    if (importedRecord?.sampleId) {
      e.preventDefault();
      ipcClient.startSampleDrag([importedRecord.sampleId]);
      return;
    }
    const token = getOnlineDragToken(layer.sample.id);
    if (token) {
      e.preventDefault();
      ipcClient.startPreparedDrag(token);
      return;
    }
    if (layer.sample.source === 'recording' || layer.sample.extras?.localFile === '1') {
      e.preventDefault();
      feedback.toast.info(t('stacksPage.localLayerDragged'));
      return;
    }
    e.preventDefault();
    void prepareOnlineDrag({
      id: layer.sample.id,
      name: layer.sample.name,
      previewUrl: layer.sample.previewUrl,
      downloadUrl: layer.sample.downloadUrl,
      source: layer.sample.source,
    }).then((readyToken) => {
      if (readyToken) feedback.toast.info(t('stacksPage.audioReadyDragAgain'));
    });
  };

  const runOnlineSearch = useCallback(async (q?: string) => {
    const query = (q ?? searchQ).trim() || 'loop';
    setSearching(true);
    try {
      const a = await getOnlineChannelAvailability();
      setAvail(a);
      let chans: OnlineChannelId[] = searchCh !== 'auto' ? [searchCh] : (a.availableChannels.length ? a.availableChannels : ['lotsofsounds']);
      if (chans.includes('splice') && !a.spliceAccepted) {
        chans = chans.filter(c => c !== 'splice');
        if (!chans.length) {
          setAgreementOpen(true);
          chans = ['lotsofsounds'];
        }
      }
      const bpm = project.bpm || 120;
      const match = await searchOnlineGroup(
        { title: query, role: 'melody', type: 'loop', keywords: query.split(/\s+/).filter(Boolean).slice(0, 4), pitchMatched: false },
        { genre: query, genreZh: query, summary: '', grooveTips: [], bpm, bpmMin: Math.round(bpm * 0.8), bpmMax: Math.round(bpm * 1.2), keys: [project.targetKey], groups: [] },
        { channels: chans.length ? chans : ['lotsofsounds'], strictKeys: false, randomSeed: String(Date.now()), maxCandidates: 40 },
      );
      setSearchResults(match.pool.map(c => c.sample).slice(0, 30));
    } catch (err) {
      feedback.toast.error(t('stacksPage.onlineSearchFailed', { message: (err as Error).message }));
    } finally {
      setSearching(false);
    }
  }, [searchQ, searchCh, project.bpm, project.targetKey]);

  useEffect(() => {
    if (addOpen && addTab === 'search' && searchResults.length === 0 && !searching) {
      void runOnlineSearch('drum loop');
    }
    // Intentionally trigger only when opening the search tab
  }, [addOpen, addTab]);

  const handlePreviewSample = async (sample: OnlineSampleItem) => {
    try {
      if (stacksEngine.isPlaying()) {
        const ok = await stacksEngine.playSyncedPreview(sample);
        if (ok) return;
      }
      const { fetchOnlineAudioBuffer } = await import('../services/stacks/onlineStacksSource');
      const buf = await fetchOnlineAudioBuffer(sample);
      stacksEngine.stopSyncedPreview();
      const ctx = getSharedAudioContext();
      resumeSharedAudio();
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(ctx.destination);
      src.start();
      setTimeout(() => { try { src.stop(); } catch { /* noop */ } }, 6000);
      feedback.toast.success(t('stacksPage.previewToast', { name: cleanAudioTitle(sample.name).slice(0, 24) }));
    } catch (err) {
      feedback.toast.error(t('stacksPage.previewFailed', { message: (err as Error).message }));
    }
  };

  const stopRecTimer = () => {
    if (recTimerRef.current) { clearInterval(recTimerRef.current); recTimerRef.current = null; }
  };

  const handleToggleRecording = async () => {
    if (recording) {
      try { mediaRecorderRef.current?.stop(); } catch { /* noop */ }
      setRecording(false);
      stopRecTimer();
      return;
    }
    if (project.layers.length >= MAX_STACK_LAYERS) {
      feedback.toast.info(t('stacksPage.fullBeforeRecord'));
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const rec = new MediaRecorder(stream);
      recChunksRef.current = [];
      rec.ondataavailable = e => { if (e.data && e.data.size > 0) recChunksRef.current.push(e.data); };
      const bars = Number(recBars) || 1;
      const durSec = (bars * 4 * 60) / (project.bpm || 120);
      rec.onstop = async () => {
        stream.getTracks().forEach(t => t.stop());
        try {
          const blob = new Blob(recChunksRef.current, { type: rec.mimeType || 'audio/webm' });
          const arr = await blob.arrayBuffer();
          const ctx = getSharedAudioContext();
          const audioBuf = await new Promise<AudioBuffer>((resolve, reject) => {
            ctx.decodeAudioData(arr, resolve, () => reject(new Error(t('stacksPage.recordDecodeFailed'))));
          });
          const chs: Float32Array[] = [];
          for (let c = 0; c < Math.min(2, audioBuf.numberOfChannels); c++) chs.push(new Float32Array(audioBuf.getChannelData(c)));
          if (!chs.length) chs.push(new Float32Array(audioBuf.getChannelData(0)));
          const wav = encodeWavPcm16(chs, audioBuf.sampleRate);
          const id = `rec_${Date.now().toString(36)}`;
          const saved = await ipcClient.stacksSaveRecording({ data: wav, recordingId: id });
          const item: OnlineSampleItem = {
            id, name: t('stacksPage.recordingName', { bars }), tags: ['loop', 'recording'], duration: audioBuf.duration,
            previewUrl: '', source: 'recording',
            extras: { filePath: saved.filePath, category: 'loop', bpm: String(project.bpm) },
          };
          const r = useStacksStore.getState().addSampleLayer(item);
          if (r.ok) {
            const st = useStacksStore.getState();
            const last = st.activeProject.layers[st.activeProject.layers.length - 1];
            useStacksStore.setState({
              activeProject: {
                ...st.activeProject,
                layers: st.activeProject.layers.map(l => l.uid === last.uid
                  ? { ...l, numBars: bars, volume: defaultVolumeForRole(l.role), autoPitch: false, pitchOffset: 0 }
                  : l),
              },
            });
            feedback.toast.success(t('stacksPage.recordingAdded'));
            setAddOpen(false);
          }
        } catch (err) {
          feedback.toast.error(t('stacksPage.recordingSaveFailed', { message: (err as Error).message }));
        }
      };
      mediaRecorderRef.current = rec;
      rec.start(100);
      setRecording(true);
      setRecRemain(Math.ceil(durSec));
      const startedAt = Date.now();
      recTimerRef.current = setInterval(() => {
        const left = durSec - (Date.now() - startedAt) / 1000;
        if (left <= 0) {
          stopRecTimer();
          try { rec.stop(); } catch { /* noop */ }
          setRecording(false);
          setRecRemain(0);
        } else setRecRemain(Math.ceil(left));
      }, 150);
    } catch (err) {
      feedback.toast.error(t('stacksPage.micAccessFailed', { message: (err as Error).message }));
    }
  };

  useEffect(() => () => {
    stopRecTimer();
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      try { mediaRecorderRef.current.stop(); } catch { /* noop */ }
    }
  }, []);

  const handleNlCommand = async (textOverride?: string) => {
    const text = (textOverride ?? nlCmd).trim();
    if (!text || nlBusy) return;
    const parsed = parseStackInstruction(text);
    setNlBusy(true);
    const done: string[] = [];
    try {
      if (parsed.bpm) { useStacksStore.getState().setBpm(parsed.bpm); done.push(`BPM → ${parsed.bpm}`); }
      for (const kind of parsed.removeTargets) {
        const st = useStacksStore.getState();
        const layersNow = st.activeProject.layers;
        const role = kindToRole(kind);
        const idx = layersNow.findIndex(l => kind === 'keys' ? (l.slotLabel || '').includes('和弦') || l.role === 'pad' : kind === 'drums' ? (l.role === 'perc' || l.role === 'kick') : l.role === role);
        if (idx >= 0) {
          const before = layersNow.length;
          st.removeLayer(layersNow[idx].uid);
          if (useStacksStore.getState().activeProject.layers.length < before) done.push(t('stacksPage.removedKind', { kind: stackTargetLabel(kind) }));
        }
      }
      for (const kind of parsed.swapTargets) {
        const st = useStacksStore.getState();
        const layersNow = st.activeProject.layers;
        const role = kindToRole(kind);
        const idx = kind === 'keys'
          ? layersNow.findIndex(l => (l.slotLabel || '').includes('和弦') || l.role === 'pad')
          : kind === 'drums'
            ? layersNow.findIndex(l => l.role === 'perc' || l.role === 'kick')
            : layersNow.findIndex(l => l.role === role);
        if (idx < 0) {
          if (layersNow.length < MAX_STACK_LAYERS) {
            const sample = await suggestLayerForKind(layersNow, kind, { bpm: project.bpm, targetKey: project.targetKey, channels: modeToChannelPref(channelMode) });
            if (sample) { st.addSampleLayer(sample); done.push(t('stacksPage.addedBackKind', { kind: stackTargetLabel(kind) })); }
          }
          continue;
        }
        const target = layersNow[idx];
        const next = await swapOneLayerCandidate(layersNow, target.uid, {
          channels: modeToChannelPref(channelMode), bpm: project.bpm, targetKey: project.targetKey,
          extraKeywords: parsed.keywords, kindHint: kind, harmonicMode: true,
        });
        if (next) {
          st.swapLayerSample(target.uid, next);
          done.push(t('stacksPage.swappedKind', { kind: stackTargetLabel(kind) }));
        }
      }
      if (done.length) { setNlCmd(''); setNlOpen(false); feedback.toast.success(done.join(' · ')); }
      else feedback.toast.info(t('stacksPage.noChangeIntent'));
    } catch (err) {
      feedback.toast.error(t('stacksPage.modifyFailed', { message: (err as Error).message }));
    } finally { setNlBusy(false); }
  };

  const handleFlipStyle = async () => {
    if (flipBusy) return;
    setFlipBusy(true);
    try {
      const res = await flipStackStyle({ layers: project.layers, bpm: project.bpm, targetKey: project.targetKey, channels: modeToChannelPref(channelMode) }, flipStyle);
      setNlOpen(false);
      await applyGenerated(res, t('stacksPage.flipped', { style: flipStyle }));
    } catch (err) {
      feedback.toast.error(t('stacksPage.flipFailed', { message: (err as Error).message }));
    } finally { setFlipBusy(false); }
  };

  const handleSave = (nameOverride?: string) => {
    useStacksStore.getState().saveCurrent(nameOverride || saveName || undefined);
    setSaveName('');
    feedback.toast.success(t('stacksPage.savedToast'));
  };

  const handleExportRecipe = async () => {
    try {
      const text = serializeStackRecipeJson(useStacksStore.getState().activeProject);
      const res = await ipcClient.stacksSaveExport({
        data: new TextEncoder().encode(text),
        fileName: t('stacksPage.recipeFileName', { name: project.name }),
        extension: 'json',
        filterName: t('stacksPage.recipeDialogTitle'),
      });
      if (res.saved) feedback.toast.success(t('stacksPage.recipeExported'));
    } catch (err) { feedback.toast.error(t('stacksPage.recipeExportFailed', { message: (err as Error).message })); }
  };

  const handleImportRecipeFile = async (file: File) => {
    try {
      const text = await file.text();
      const res = useStacksStore.getState().importRecipeJson(text);
      if (res.ok) {
        stacksEngine.stop();
        feedback.toast.success(res.skippedRecordings
          ? t('stacksPage.recipeImportedSkipped', { count: res.skippedRecordings })
          : t('stacksPage.recipeImported'));
      } else feedback.toast.error(res.error || t('stacksPage.recipeInvalid'));
    } catch (err) { feedback.toast.error(t('stacksPage.recipeImportFailed', { message: (err as Error).message })); }
    finally { if (recipeInputRef.current) recipeInputRef.current.value = ''; }
  };

  const runExport = async (kind: 'stems' | 'original' | 'mix') => {
    if (exportBusy) return;
    if ((kind === 'stems' || kind === 'mix') && project.bpm < 60) {
      feedback.toast.warning(t('stacksPage.lowBpmExport'));
      return;
    }
    setExportBusy(true);
    setExportProgress(0);
    setLastExportPath(null);
    try {
      const { exportStack } = await import('../services/stacks/stacksExport');
      const res = await exportStack(kind, (p, label) => { setExportProgress(p); setExportLabel(label); });
      if (res.saved && res.filePath) {
        setLastExportPath(res.filePath);
        feedback.toast.success(t('stacksPage.exportSuccess'), { description: res.filePath });
      } else setExportLabel(t('stacksPage.saveCanceled'));
    } catch (err) {
      setExportLabel(t('stacksPage.exportFailed', { message: (err as Error).message }));
      feedback.toast.error(t('stacksPage.exportFailed', { message: (err as Error).message }));
    } finally { setExportBusy(false); }
  };

  const handleClearAll = () => {
    const st = useStacksStore.getState();
    st.snapshotForUndo('user');
    stacksEngine.stop();
    useStacksStore.setState({ activeProject: { ...st.activeProject, layers: [], seedId: undefined, seedLocked: false }, dirty: true });
    feedback.toast.info(t('stacksPage.cleared'));
  };

  const handleToggleAllPitch = (next: boolean) => {
    setAutoPitchAll(next);
    useStacksStore.setState(st => ({
      activeProject: {
        ...st.activeProject,
        layers: st.activeProject.layers.map(l => (l.role === 'bass' || l.role === 'melody' || l.role === 'pad' ? { ...l, autoPitch: next } : l)),
      },
    }));
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      const mod = e.ctrlKey || e.metaKey;
      if (e.code === 'Space' && !mod && !e.altKey) {
        e.preventDefault(); e.stopPropagation();
        if (project.layers.length) stacksEngine.toggle();
        return;
      }
      if (mod && e.key.toLowerCase() === 'z' && !e.shiftKey) {
        e.preventDefault(); e.stopPropagation(); useStacksStore.getState().undo(); return;
      }
      if (mod && (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey))) {
        e.preventDefault(); e.stopPropagation(); useStacksStore.getState().redo(); return;
      }
      if (!mod && !e.altKey && hoveredUid) {
        if (e.key.toLowerCase() === 'm') { e.stopPropagation(); useStacksStore.getState().toggleMute(hoveredUid); }
        if (e.key.toLowerCase() === 's') { e.stopPropagation(); useStacksStore.getState().toggleSolo(hoveredUid); }
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [project.layers.length, hoveredUid]);

  const isFileDrag = (e: React.DragEvent) => Array.from(e.dataTransfer?.types || []).includes('Files');

  const hiddenInputs = (
    <>
      <input ref={fileInputRef} type="file" accept=".wav,.mp3,.flac,.ogg,.m4a,.aiff,.aif,audio/*" className={s.hiddenInput}
        onChange={(e) => { if (e.target.files?.length) void handleLocalFiles(e.target.files, fileIntentRef.current); }} />
      <input ref={recipeInputRef} type="file" accept=".json,application/json" className={s.hiddenInput}
        onChange={(e) => { if (e.target.files?.[0]) void handleImportRecipeFile(e.target.files[0]); }} />
      <SamplePickerModal
        open={libPickerOpen}
        title={t('stacksPage.pickerTitle')}
        targetLabel="Loop"
        trackType="loop"
        onClose={() => setLibPickerOpen(false)}
        onSelect={handlePickFromLibrary}
      />
      <ChannelAgreementModal
        open={agreementOpen}
        agreement={SPLICE_AGREEMENT}
        busy={agreementBusy}
        onAccept={async () => {
          setAgreementBusy(true);
          try {
            await ipcClient.onlineAcceptChannelAgreement('splice', SPLICE_AGREEMENT.version);
            setAvail(await getOnlineChannelAvailability());
            setAgreementOpen(false);
            feedback.toast.success(t('stacksPage.spliceEnabled'));
          } catch (err) { feedback.toast.error((err as Error).message); }
          finally { setAgreementBusy(false); }
        }}
        onDecline={() => setAgreementOpen(false)}
      />
    </>
  );

  // ══════════════ 空状态 ══════════════
  if (project.layers.length === 0) {
    return (
      <div className={s.page} data-testid="stacks-page" data-layers-count="0" data-ui={u(s.page)}>
        <div className={s.workspaceSplit} data-ui={u(s.workspaceSplit)}>
          <div className={s.emptyWrap} data-ui={u(s.emptyWrap)}>
            <div
              className={s.emptyInner}
              data-testid="stacks-empty-state"
              onDragOver={(e) => { if (isFileDrag(e)) { e.preventDefault(); setDragActive(true); } }}
              onDragLeave={() => setDragActive(false)}
              onDrop={(e) => {
                if (!isFileDrag(e)) return;
                e.preventDefault(); setDragActive(false);
                if (e.dataTransfer.files?.length) void handleLocalFiles(e.dataTransfer.files, 'seed');
              }}
              data-ui={u(s.emptyInner)}
            >
              <h1 className={s.emptyTitle} data-ui={u(s.emptyTitle)}>{t('stacksPage.heroTitle')}</h1>
              <p className={s.emptySub} data-ui={u(s.emptySub)}>
                {t('stacksPage.heroSub')}
              </p>

              <div className={`${s.genreTabs} ui-tabs`} role="tablist" aria-label={t('stacksPage.genreAria')} data-ui={uiClassTokens([s], `${s.genreTabs} ui-tabs`)}>
                {GENRES.map(g => {
                  const on = selectedGenre === g;
                  return (
                    <button key={g} type="button" role="tab" aria-selected={on}
                      className={`ui-tabs__item${on ? ' ui-tabs__item--active' : ''}`}
                      onClick={() => { setSelectedGenre(g); setPrompt(''); }}
                      data-genre-chip={g}
                      data-ui={uiClassTokens([s], `ui-tabs__item${on ? ' ui-tabs__item--active' : ''}`)}
                    >
                      {g}
                    </button>
                  );
                })}
              </div>

              <div className={s.promptRow} data-ui={u(s.promptRow)}>
                <Input
                  className={`${s.promptInput} ui-search-field`}
                  prefix={<LineIcon name="sparkles" size={14} />}
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') void handleGenerateStyle(); }}
                  placeholder={t('stacksPage.promptPlaceholder', { genre: selectedGenre })}
                  allowClear
                  data-testid="stacks-prompt-input"
                  data-input-ref="true"
                  data-ui={uiClassTokens([s], `${s.promptInput} ui-search-field`)}
                />
                <Button type="primary" className={s.primaryGenBtn} onClick={() => void handleGenerateStyle()} loading={addBusy} data-testid="stacks-generate-btn" data-ui={u(s.primaryGenBtn)}>
                  {t('stacksPage.generateBtn')}
                </Button>
              </div>

              <div className={s.metaLinksRow} data-ui={u(s.metaLinksRow)}>
                <Button type="link" size="small" className={s.metaLinkBtn} onClick={() => setAdvOpen(v => !v)}>
                  {advOpen ? t('stacksPage.hideAdvanced') : t('stacksPage.channelLayerSettings')}
                </Button>
                <Button type="link" size="small" className={s.metaLinkBtn} onClick={() => { setSwapTargetUid(null); setDrawerOpen(v => !v); }}>
                  {drawerOpen ? t('stacksPage.hideSpliceDrawer') : t('stacksPage.openSpliceDrawer')}
                </Button>
              </div>

              {advOpen && (
                <div className={s.advRow} data-ui={u(s.advRow)}>
                  <div className={s.advItem} data-ui={u(s.advItem)}>
                    <span>{t('stacksPage.onlineChannel')}</span>
                    <div className={s.chSelect} data-ui={u(s.chSelect)}>
                      <NiceSelect size="md" className={s.select32} value={channelMode}
                        options={[
                          { value: 'auto', label: t('stacksPage.channelAuto') },
                          { value: 'splice', label: t('stacksPage.spliceOption', { suffix: avail?.spliceAccepted ? '' : (avail && !avail.spliceDirectEnabled ? t('stacksPage.spliceExperimentalSuffix') : t('stacksPage.spliceAgreementSuffix')) }) },
                          { value: 'lotsofsounds', label: t('stacksPage.channelLotsofsounds') },
                          { value: 'freesound', label: 'Freesound', disabled: !avail?.freesoundConfigured },
                          { value: 'pixabay', label: 'Pixabay', disabled: !avail?.pixabayConfigured },
                        ]}
                        onChange={(v) => {
                          const next = v as 'auto' | OnlineChannelId;
                          if (next === 'splice' && avail && !avail.spliceAccepted) {
                            if (!avail.spliceDirectEnabled) {
                              feedback.toast.info(t('stacksPage.spliceDisabledToast'), {
                                description: t('stacksPage.spliceDisabledDesc'),
                              });
                              return;
                            }
                            setAgreementOpen(true);
                          }
                          setChannelMode(next);
                        }}
                        aria-label={t('stacksPage.onlineChannelAria')}
                      />
                    </div>
                  </div>
                  <div className={s.advItem} data-ui={u(s.advItem)}>
                    <span>{t('stacksPage.layerCount')}</span>
                    <div className={s.countSelect} data-ui={u(s.countSelect)}>
                      <NiceSelect size="md" className={s.select32} value={layerCount} options={['4', '6', '8'].map(n => ({ value: n, label: t('stacksPage.layersN', { count: n }) }))} onChange={setLayerCount} aria-label={t('stacksPage.layerCountAria')} />
                    </div>
                  </div>
                  <Checkbox checked={harmonicMode} onChange={(e) => setHarmonicMode(e.target.checked)}>{t('stacksPage.harmonicPriority')}</Checkbox>
                </div>
              )}

              <div className={s.starterSection} data-ui={u(s.starterSection)}>
                <div className={s.sectionLabel} data-ui={u(s.sectionLabel)}>{t('stacksPage.starterSection')}</div>
                <div className={s.starterGrid} data-ui={u(s.starterGrid)}>
                  {STARTER_CARDS.map(card => (
                    <button
                      key={card.title}
                      type="button"
                      className={s.starterCard}
                      disabled={addBusy}
                      onClick={() => void handleGenerateStyle(card.prompt)}
                      data-ui={u(s.starterCard)}
                    >
                      <span className={s.starterTitle} data-ui={u(s.starterTitle)}>{card.title}</span>
                      <span className={s.starterMeta} data-ui={u(s.starterMeta)}>{card.meta}</span>
                    </button>
                  ))}
                </div>
              </div>

              {savedProjects.length > 0 && (
                <div className={s.savedSection} data-ui={u(s.savedSection)}>
                  <div className={s.sectionLabel} data-ui={u(s.sectionLabel)}>{t('stacksPage.recentSaved')}</div>
                  <div className={s.savedGrid} data-ui={u(s.savedGrid)}>
                    {savedProjects.slice(0, 4).map(sp => (
                      <button
                        key={sp.id}
                        type="button"
                        className={s.savedCard}
                        onClick={() => {
                          if (useStacksStore.getState().loadSaved(sp.id)) {
                            stacksEngine.stop();
                            feedback.toast.success(t('stacksPage.loadedSaved', { name: sp.name }));
                          }
                        }}
                        data-ui={u(s.savedCard)}
                      >
                        <div className={s.savedCardInfo} data-ui={u(s.savedCardInfo)}>
                          <div className={s.savedCardName} data-ui={u(s.savedCardName)}>{sp.name}</div>
                          <div className={s.savedCardMeta} data-ui={u(s.savedCardMeta)}>{Math.round(sp.bpm)} BPM · {sp.targetKey} · {t('stacksPage.layersN', { count: sp.layers.length })}</div>
                        </div>
                        <LineIcon name="play" size={12} />
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className={`${s.dropBox} ${dragActive ? s.dropBoxOn : ''}`} onClick={() => { fileIntentRef.current = 'seed'; fileInputRef.current?.click(); }} data-ui={u(s.dropBox, dragActive && s.dropBoxOn)}>
                <div className={s.dropLeft} data-ui={u(s.dropLeft)}>
                  <LineIcon name="folderPlus" size={20} />
                  <div>
                    <div className={s.dropTitle} data-ui={u(s.dropTitle)}>{t('stacksPage.seedDropTitle')}</div>
                    <div className={s.dropSub} data-ui={u(s.dropSub)}>{t('stacksPage.seedDropSub')}</div>
                  </div>
                </div>
                <Button>{t('stacksPage.chooseFile')}</Button>
              </div>
              <button
                type="button"
                className={s.libPickLink}
                onClick={() => openLibraryPicker('seed')}
                data-testid="stacks-pick-library-seed"
                data-ui={u(s.libPickLink)}
              >
                <LineIcon name="music" size={13} /> {t('stacksPage.pickSeedLibrary')}
              </button>
            </div>
          </div>

          <StacksBrowseDrawer
            open={drawerOpen}
            onClose={() => { setDrawerOpen(false); setSwapTargetUid(null); }}
            bpm={project.bpm}
            targetKey={project.targetKey}
            channels={modeToChannelPref(channelMode)}
            stackLayers={project.layers}
            enginePlaying={engine.playing}
            syncedPreviewId={engine.syncedPreview?.id ?? null}
            swapTargetLayer={null}
            onCancelSwapTarget={() => setSwapTargetUid(null)}
            onOpenLocalImport={() => { fileIntentRef.current = 'seed'; fileInputRef.current?.click(); }}
            onSeedFromSample={(smp) => void handleSeedFromOnline(smp)}
          />
        </div>
        {hiddenInputs}
      </div>
    );
  }

  const moreMenu: MenuProps['items'] = [
    { key: 'save', label: t('stacksPage.menuSave', { count: savedProjects.length }), icon: <LineIcon name="heart" size={14} />, onClick: () => setLibraryOpen(true) },
    { key: 'shuffle', label: t('stacksPage.menuShuffle'), icon: <LineIcon name="refresh" size={14} />, onClick: () => void handleGenerateStyle(project.prompt || selectedGenre) },
    { key: 'nl', label: t('stacksPage.menuNl'), icon: <LineIcon name="sparkles" size={14} />, onClick: () => setNlOpen(true) },
    { type: 'divider' },
    { key: 'exportRecipe', label: t('stacksPage.menuExportRecipe'), onClick: () => void handleExportRecipe() },
    { key: 'importRecipe', label: t('stacksPage.menuImportRecipe'), onClick: () => recipeInputRef.current?.click() },
    ...(onOpenOnline ? [{ key: 'browseOnline', label: t('stacksPage.menuBrowseOnline'), onClick: () => onOpenOnline() }] : []),
    { type: 'divider' },
    { key: 'clear', label: t('stacksPage.menuClear'), danger: true, onClick: handleClearAll },
  ];

  // ══════════════ 编辑态 ══════════════
  return (
    <div
      className={s.page}
      data-testid="stacks-page"
      data-layers-count={project.layers.length}
      data-max-level={maxLevel.toFixed(4)}
      data-position-beats={engine.positionBeats.toFixed(2)}
      data-load-error-count={Object.keys(engine.loadErrors).length}
      data-ui={u(s.page)}
      onDragOver={(e) => {
        if (!isFileDrag(e)) return;
        e.preventDefault(); setDragActive(true);
        if (dragTimerRef.current) clearTimeout(dragTimerRef.current);
        dragTimerRef.current = setTimeout(() => setDragActive(false), 500);
      }}
      onDrop={(e) => {
        if (!isFileDrag(e)) return;
        e.preventDefault(); setDragActive(false);
        if (e.dataTransfer.files?.length) void handleLocalFiles(e.dataTransfer.files, 'layer');
      }}
    >
      <div className={s.header} data-ui={u(s.header)}>
        <div className={s.headerTop} data-ui={u(s.headerTop)}>
          <div className={s.transportBtns} data-ui={u(s.transportBtns)}>
            <Button
              type="primary"
              className={s.transportBtn}
              onClick={() => stacksEngine.toggle()}
              icon={<LineIcon name={engine.playing ? 'pause' : 'play'} size={14} />}
              title={engine.playing ? t('stacksPage.pauseSpace') : t('stacksPage.playSpace')}
              aria-label={engine.playing ? t('stacksPage.pause') : t('stacksPage.play')}
              data-playing={engine.playing ? 'true' : 'false'}
              data-testid="stacks-play-btn"
            />
            <Button className={s.transportBtn} icon={<LineIcon name="stop" size={13} />} onClick={() => stacksEngine.stop()} title={t('stacksPage.stopTitle')} aria-label={t('stacksPage.stop')} data-testid="stacks-stop-btn" />
          </div>

          <Input className={`${s.nameInput} ui-search-field`} value={project.name}
            onChange={(e) => useStacksStore.getState().setProjectName(e.target.value)}
            onBlur={() => { if (dirty) useStacksStore.getState().saveCurrent(); }}
            aria-label={t('stacksPage.stackNameAria')} data-ui={u(s.nameInput, 'ui-search-field')} />

          <div className={s.actionsRow} data-ui={u(s.actionsRow)}>
            <Dropdown
              trigger={['click']}
              placement="bottomRight"
              open={openPop === 'bpm'}
              onOpenChange={(o) => { if (!o) useStacksStore.getState().endBpmAdjust(); setOpenPop(o ? 'bpm' : null); }}
              dropdownRender={() => (
                <div className={s.panelBox} data-ui={u(s.panelBox)}>
                  <div className={s.bpmStepRow} data-ui={u(s.bpmStepRow)}>
                    <span className={`${s.panelTitle} ${s.mb0}`} data-ui={u(s.panelTitle)}>{Math.round(project.bpm * 10) / 10} BPM</span>
                    <div className={s.bpmStepBtns} data-ui={u(s.bpmStepBtns)}>
                      <Button size="small" onClick={() => useStacksStore.getState().setBpm(Math.max(bpmMin, Math.round(project.bpm) - 1))} aria-label={t('stacksPage.bpmMinus')}>−1</Button>
                      <Button size="small" onClick={() => useStacksStore.getState().setBpm(Math.min(bpmMax, Math.round(project.bpm) + 1))} aria-label={t('stacksPage.bpmPlus')}>+1</Button>
                      {Math.round(project.bpm) !== project.baseBpm && (
                        <Button size="small" onClick={() => useStacksStore.getState().resetBpm()}>{t('stacksPage.reset')}</Button>
                      )}
                    </div>
                  </div>
                  <Slider
                    min={bpmMin}
                    max={bpmMax}
                    step={1}
                    value={Math.round(project.bpm)}
                    onChange={(v) => {
                      useStacksStore.getState().beginBpmAdjust();
                      useStacksStore.getState().setBpm(Number(v));
                    }}
                    onChangeComplete={() => useStacksStore.getState().endBpmAdjust()}
                    tooltip={{ formatter: (v) => `${v} BPM` }}
                    data-testid="stacks-bpm-slider"
                  />
                  <div className={s.statusLine} data-ui={u(s.statusLine)}>
                    <span>{bpmMin}</span>
                    <span>{t('stacksPage.bpmBase', { base: project.baseBpm })}</span>
                    <span>{bpmMax}</span>
                  </div>
                </div>
              )}
            >
              <Button data-testid="stacks-bpm-pill"><span data-testid="stacks-bpm-value">{Math.round(project.bpm)}</span> BPM</Button>
            </Dropdown>

            <Dropdown
              trigger={['click']}
              placement="bottomRight"
              open={openPop === 'key'}
              onOpenChange={(o) => setOpenPop(o ? 'key' : null)}
              dropdownRender={() => (
                <div className={s.panelBox} data-ui={u(s.panelBox)}>
                  <div className={s.panelTitle} data-ui={u(s.panelTitle)}>{t('stacksPage.transposeTitle')}</div>
                  <div className={s.keyStepRow} data-ui={u(s.keyStepRow)}>
                    <Button size="small" onClick={() => useStacksStore.getState().transposeKey(-1)} aria-label={t('stacksPage.semitoneDown')}>−</Button>
                    <span className={s.keyOffset} data-ui={u(s.keyOffset)}>{(project.keyTranspose || 0) > 0 ? '+' : ''}{project.keyTranspose || 0}</span>
                    <Button size="small" onClick={() => useStacksStore.getState().transposeKey(1)} aria-label={t('stacksPage.semitoneUp')} data-testid="stacks-key-up">+</Button>
                  </div>
                  <Button size="small" block disabled={(project.keyTranspose || 0) === 0} onClick={() => useStacksStore.getState().resetKey()} data-testid="stacks-key-reset">
                    {t('stacksPage.resetKey', { key: project.baseTargetKey || project.targetKey })}
                  </Button>
                  <div className={s.keyGridSection} data-ui={u(s.keyGridSection)}>
                    <span className={s.keyGridLabel} data-ui={u(s.keyGridLabel)}>{t('stacksPage.keyMinor')}</span>
                    <div className={s.keyGrid} data-ui={u(s.keyGrid)}>
                      {KEY_ROOTS.map(root => {
                        const k = `${root}min`;
                        const active = project.targetKey === k;
                        return (
                          <button key={k} type="button" className={`${s.keyCell}${active ? ` ${s.keyCellActive}` : ''}`} onClick={() => useStacksStore.getState().setTargetKey(k)} data-ui={u(s.keyCell, active && s.keyCellActive)}>
                            {root}m
                          </button>
                        );
                      })}
                    </div>
                    <span className={s.keyGridLabel} data-ui={u(s.keyGridLabel)}>{t('stacksPage.keyMajor')}</span>
                    <div className={s.keyGrid} data-ui={u(s.keyGrid)}>
                      {KEY_ROOTS.map(root => {
                        const k = `${root}maj`;
                        const active = project.targetKey === k;
                        return (
                          <button key={k} type="button" className={`${s.keyCell}${active ? ` ${s.keyCellActive}` : ''}`} onClick={() => useStacksStore.getState().setTargetKey(k)} data-ui={u(s.keyCell, active && s.keyCellActive)}>
                            {root}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <div className={s.panelRow} data-ui={u(s.panelRow)}>
                    <span className={s.subLabel} data-ui={u(s.subLabel)}>{t('stacksPage.autoPitchFollow')}</span>
                    <Switch size="small" checked={autoPitchAll} onChange={handleToggleAllPitch} />
                  </div>
                </div>
              )}
            >
              <Button data-testid="stacks-key-pill">
                {project.targetKey}{(project.keyTranspose || 0) !== 0 ? ` ${(project.keyTranspose || 0) > 0 ? '+' : ''}${project.keyTranspose}` : ''}
              </Button>
            </Dropdown>

            <button type="button" className="ui-icon-btn" disabled={!canUndo} onClick={() => useStacksStore.getState().undo()} title={t('stacksPage.undoTitle')} aria-label={t('stacksPage.undo')} data-testid="stacks-undo-btn">
              <LineIcon name="undo" size={14} />
            </button>
            <button type="button" className="ui-icon-btn" disabled={!canRedo} onClick={() => useStacksStore.getState().redo()} title={t('stacksPage.redoTitle')} aria-label={t('stacksPage.redo')} data-testid="stacks-redo-btn">
              <LineIcon name="redo" size={14} />
            </button>

            <Button icon={<LineIcon name="refresh" size={13} />} loading={spinning} onClick={() => void handleSpinUnlocked()} title={t('stacksPage.spinTitle')} data-testid="stacks-spin-btn">

              {t('stacksPage.spinBtn')}

            </Button>
            <Button type={drawerOpen ? 'primary' : 'default'} icon={<LineIcon name="plus" size={13} />} onClick={() => { setSwapTargetUid(null); setDrawerOpen(v => !v); }} data-testid="stacks-open-add">
              {drawerOpen ? t('stacksPage.hideDrawer') : t('stacksPage.layerDrawer')}
            </Button>
            <Button type="primary" icon={<LineIcon name="download" size={13} />} onClick={() => setExportOpen(true)} data-testid="stacks-open-export">{t('stacksPage.export')}</Button>
            <Dropdown menu={{ items: moreMenu }} trigger={['click']} placement="bottomRight">
              <button type="button" className="ui-icon-btn" title={t('stacksPage.more')} aria-label={t('stacksPage.moreActions')} data-testid="stacks-more-btn">
                <LineIcon name="more" size={16} />
              </button>
            </Dropdown>
          </div>
        </div>

        <div className={s.subBar} data-ui={u(s.subBar)}>
          <span className={s.subLeft} data-ui={u(s.subLeft)}>
            {dirty ? t('stacksPage.unsavedHint') : t('stacksPage.autoSaved')} · {t('stacksPage.layersOfMax', { count: project.layers.length, max: MAX_STACK_LAYERS })} · {t('stacksPage.barsLoop', { count: totalBars })}
          </span>
          <div className={s.subRight} data-ui={u(s.subRight)}>
            {engine.syncedPreview && (
              <Tag className={s.m0Tag} color="blue" closable onClose={() => { stacksEngine.stopSyncedPreview(); }}>
                {t('stacksPage.syncedPreview', { name: cleanAudioTitle(engine.syncedPreview.name).slice(0, 16) })}
              </Tag>
            )}
            <span className={s.masterVolWrap} data-ui={u(s.masterVolWrap)}>
              <LineIcon name="speaker" size={13} />
              <Slider
                className={s.masterVolSlider}
                min={0}
                max={1.2}
                step={0.01}
                value={masterVolume}
                onChange={(v) => stacksEngine.setMasterVolume(Number(v))}
                tooltip={{ formatter: (v) => t('stacksPage.masterVolumePercent', { pct: Math.round((v ?? 0) * 100) }) }}
                aria-label={t('stacksPage.masterVolume')}
              />
            </span>
            <span className={s.switchLine} data-ui={u(s.switchLine)}>

              {t('stacksPage.syncPreview')}

              <Switch size="small" checked={getStacksSyncedPreviewEnabled()} onChange={(v) => { setStacksSyncedPreviewEnabled(v); stacksEngine.stopSyncedPreview(); }} />
            </span>
          </div>
        </div>
      </div>

      <div className={s.workspaceSplit} data-ui={u(s.workspaceSplit)}>
        <div className={s.mixerColumn} data-ui={u(s.mixerColumn)}>
          <div className={s.timelineRuler} aria-label={t('stacksPage.timelineAria')} data-ui={u(s.timelineRuler)}>
            <div className={s.barTrack} data-ui={u(s.barTrack)}>
              {Array.from({ length: totalBars }, (_, barIdx) => {
                const isActive = barIdx === activeBarIdx;
                const fillPct = isActive ? Math.min(100, Math.max(0, barBeatFrac * 100)) : 0;
                return (
                  <button
                    key={barIdx}
                    type="button"
                    className={`${s.barSegment}${isActive ? ` ${s.barSegmentActive}` : ''}`}
                    onClick={() => stacksEngine.seekToBeat(barIdx * 4)}
                    title={t('stacksPage.jumpToBar', { bar: barIdx + 1 })}
                    data-ui={u(s.barSegment, isActive && s.barSegmentActive)}
                  >
                    {isActive && <span className={s.barPlayhead} style={{ width: `${fillPct}%` }} />}
                    <span className={s.barLabel}>Bar {barIdx + 1}</span>
                  </button>
                );
              })}
            </div>
            <span className={s.barReadout} data-ui={u(s.barReadout)}>{readoutBar}.{readoutBeat}</span>
          </div>

          <div className={s.listArea} role="list" data-ui={u(s.listArea)}>
            <div className={`${s.listHead} ${s.listGrid}`} data-ui={u(s.listHead, s.listGrid)}>
              <span>{t('stacksPage.colRole')}</span>
              <span>{t('stacksPage.colSample')}</span>
              <span>{t('stacksPage.colWaveform')}</span>
              <span className={s.headCtrlText}>{t('stacksPage.colControls')}</span>
            </div>

            {project.layers.map((layer, layerIndex) => {
              const isSeed = Boolean(project.seedId && layer.sample.id === project.seedId);
              const locked = isStackLayerLocked(project, layer);
              const audible = !layer.muted && (!anySolo || layer.solo);
              const favKey = onlineSampleKey(layer.sample.source, layer.sample.id);
              const isLocal = layer.sample.source === 'recording' || layer.sample.extras?.localFile === '1';
              return (
                <StackRow
                  key={layer.uid}
                  layer={layer}
                  targetKey={project.targetKey}
                  anySolo={anySolo}
                  audible={audible}
                  playing={engine.playing}
                  positionBeats={engine.positionBeats}
                  loading={engine.loadingUids.includes(layer.uid)}
                  loadError={engine.loadErrors[layer.uid]}
                  locked={locked}
                  isSeed={isSeed}
                  level={engine.levels[layer.uid] || 0}
                  isSwapTarget={swapTargetUid === layer.uid}
                  layerColor={getStackLayerColor(layerIndex)}
                  gridClassName={s.listGrid}
                  onToggleSeedLock={() => useStacksStore.getState().toggleLayerLock(layer.uid)}
                  onToggleLock={() => useStacksStore.getState().toggleLayerLock(layer.uid)}
                  onRetryLoad={() => stacksEngine.retryLayer(layer.uid)}
                  onSwap={() => void handleSwapLayer(layer.uid)}
                  swapping={swappingUid === layer.uid}
                  onRemove={() => useStacksStore.getState().removeLayer(layer.uid)}
                  onToggleMute={() => useStacksStore.getState().toggleMute(layer.uid)}
                  onToggleSolo={() => useStacksStore.getState().toggleSolo(layer.uid)}
                  onVolume={(v) => useStacksStore.getState().setLayerVolume(layer.uid, v)}
                  onToggleAutoPitch={() => useStacksStore.getState().toggleAutoPitch(layer.uid)}
                  onAdjustPitch={(d) => useStacksStore.getState().adjustPitchOffset(layer.uid, d)}
                  onPanChange={(p) => useStacksStore.getState().setLayerPan(layer.uid, p)}
                  onBarsChange={(b) => useStacksStore.getState().setLayerBars(layer.uid, b)}
                  onOpenDrawerSwap={() => { setSwapTargetUid(layer.uid); setDrawerOpen(true); }}
                  isFavorited={!isLocal && favoriteKeys.has(favKey)}
                  onToggleFavorite={isLocal ? undefined : () => toggleFavorite(layer.sample)}
                  isImported={isLocal || Boolean(importedMap[favKey])}
                  onImportToLibrary={isLocal ? undefined : () => void handleImportLayerToLibrary(layer.sample)}
                  onPrepareDrag={() => handlePrepareLayerDrag(layer)}
                  onDragStartToDaw={(e) => handleDragLayerToDaw(e, layer)}
                  onHover={setHoveredUid}
                />
              );
            })}

            {project.layers.length < MAX_STACK_LAYERS && (
              <div className={s.addLine} data-ui={u(s.addLine)}>
                <Button icon={<LineIcon name="sparkles" size={13} />} onClick={() => void handleQuickAddAuto(false)} loading={kindBusy === 'auto'} disabled={Boolean(kindBusy) || project.layers.length >= MAX_STACK_LAYERS} data-testid="stacks-quick-add">
                  {kindBusy === 'auto' ? t('stacksPage.pickingLoop') : t('stacksPage.aiAddLayer')}
                </Button>
                <div className={s.kindBox} data-ui={u(s.kindBox)}>
                  <NiceSelect size="md" className={s.select32} value="" placeholder={kindBusy && kindBusy !== 'auto' ? t('stacksPage.addingLayer') : t('stacksPage.addByInstrumentPlaceholder')}
                    options={STACK_KINDS.map(k => ({ value: k, label: stackTargetLabel(k) }))}
                    onChange={(v) => { if (v) void handleAddKind(v as StackTargetKind, false); }}
                    aria-label={t('stacksPage.addByInstrumentAria')} />
                </div>
              </div>
            )}

            <div className={s.shortcutLine} data-ui={u(s.shortcutLine)}>
              {t('stacksPage.shortcutLine')}
            </div>
          </div>
        </div>

        <StacksBrowseDrawer
          open={drawerOpen}
          onClose={() => { setDrawerOpen(false); setSwapTargetUid(null); }}
          bpm={project.bpm}
          targetKey={project.targetKey}
          channels={modeToChannelPref(channelMode)}
          stackLayers={project.layers}
          enginePlaying={engine.playing}
          syncedPreviewId={engine.syncedPreview?.id ?? null}
          swapTargetLayer={swapTargetLayer}
          onCancelSwapTarget={() => setSwapTargetUid(null)}
          onOpenLocalImport={() => { setAddTab('local'); setAddOpen(true); }}
          onSeedFromSample={(smp) => void handleSeedFromOnline(smp)}
        />
      </div>

      {/* 加层 Modal */}
      <Modal open={addOpen} onCancel={() => { if (!recording) setAddOpen(false); }} footer={null} width={560} centered title={t('stacksPage.addLayerTitle')}>
        <div className={s.modalBody} data-ui={u(s.modalBody)}>
          <div className={`${s.modalTabs} ui-tabs`} role="tablist" data-ui={uiClassTokens([s], `${s.modalTabs} ui-tabs`)}>
            {([['recommend', t('stacksPage.tabRecommend')], ['search', t('stacksPage.tabSearch')], ['local', t('stacksPage.tabLocal')]] as const).map(([k, label]) => (
              <button key={k} type="button" role="tab" aria-selected={addTab === k}
                className={`ui-tabs__item${addTab === k ? ' ui-tabs__item--active' : ''}`}
                onClick={() => setAddTab(k)}
                data-ui={uiClassTokens([s], `ui-tabs__item${addTab === k ? ' ui-tabs__item--active' : ''}`)}>
                {label}
              </button>
            ))}
          </div>

          {addTab === 'recommend' && (
            <>
              <p className={s.hintText} data-ui={u(s.hintText)}>{t('stacksPage.recommendHint', { bpm: Math.round(project.bpm) })}</p>
              <div className={s.kindBtnGrid} data-ui={u(s.kindBtnGrid)}>
                {STACK_KINDS.map(k => (
                  <Button key={k} disabled={Boolean(kindBusy) || project.layers.length >= MAX_STACK_LAYERS} loading={kindBusy === k} onClick={() => void handleAddKind(k, true)}>
                    {stackTargetLabel(k)}
                  </Button>
                ))}
              </div>
              <Button type="primary" block icon={<LineIcon name="sparkles" size={14} />} disabled={Boolean(kindBusy) || project.layers.length >= MAX_STACK_LAYERS} loading={kindBusy === 'auto'} onClick={() => void handleQuickAddAuto(true)}>
                {kindBusy === 'auto' ? t('stacksPage.findingBestLayer') : t('stacksPage.aiAutoLayer')}
              </Button>
            </>
          )}

          {addTab === 'search' && (
            <>
              <div className={s.fieldRow} data-ui={u(s.fieldRow)}>
                <Input className={`${s.flexInput} ui-search-field`} prefix={<LineIcon name="search" size={14} />} value={searchQ} onChange={(e) => setSearchQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void runOnlineSearch(); }} placeholder={t('stacksPage.searchOnlinePlaceholder')} allowClear data-ui={uiClassTokens([s], `${s.flexInput} ui-search-field`)} />
                <div className={s.chSmallBox} data-ui={u(s.chSmallBox)}>
                  <NiceSelect size="md" className={s.select32} value={searchCh} options={[{ value: 'auto', label: t('stacksPage.searchChannelAuto') }, { value: 'splice', label: 'Splice' }, { value: 'lotsofsounds', label: 'LotsOfSounds' }, { value: 'freesound', label: 'Freesound' }]} onChange={(v) => setSearchCh(v as 'auto' | OnlineChannelId)} aria-label={t('stacksPage.searchChannelAria')} />
                </div>
                <Button type="primary" onClick={() => void runOnlineSearch()} loading={searching}>{t('stacksPage.searchBtn')}</Button>
              </div>
              <div className={s.resultList} data-ui={u(s.resultList)}>
                {searchResults.map(smp => (
                  <div key={`${smp.source}:${smp.id}`} className={s.resultRow} data-ui={u(s.resultRow)}>
                    <div className={s.resultInfo} data-ui={u(s.resultInfo)}>
                      <div className={s.resultName} title={smp.name} data-ui={u(s.resultName)}>{cleanAudioTitle(smp.name)}</div>
                      <div className={s.resultMeta} data-ui={u(s.resultMeta)}>
                        {[parseSampleBpm(smp) ? `${parseSampleBpm(smp)} BPM` : '', parseSampleKey(smp) || '', sourceBadgeLabel(smp.source), `${smp.duration.toFixed(1)}s`].filter(Boolean).join(' · ')}
                      </div>
                    </div>
                    <div className={s.resultActions} data-ui={u(s.resultActions)}>
                      <Button size="small" icon={<LineIcon name="play" size={11} />} onClick={() => void handlePreviewSample(smp)} aria-label={t('stacksPage.previewAria')} />
                      <Button size="small" onClick={() => void handleSeedFromOnline(smp)} title={t('stacksPage.seedThisLoopTitle')}>{t('stacksPage.seedThisLoop')}</Button>
                      <Button size="small" type="primary" onClick={() => {
                        const r = addOnlineSampleToStacks(smp);
                        if (r.ok) { feedback.toast.success(t('stacksPage.addedCurrentStack')); setAddOpen(false); }
                        else if (r.reason === 'full') feedback.toast.info(t('stacksPage.fullRemoveOne'));
                        else if (r.reason === 'duplicate') feedback.toast.info(t('stacksPage.duplicateLayer'));
                      }}>+ {t('stacksPage.addBtn')}</Button>
                    </div>
                  </div>
                ))}
                {!searchResults.length && !searching && <p className={s.hintText} data-ui={u(s.hintText)}>{t('stacksPage.searchEmptyHint')}</p>}
              </div>
            </>
          )}

          {addTab === 'local' && (
            <>
              <div className={s.dropBox} onClick={() => { fileIntentRef.current = 'layer'; fileInputRef.current?.click(); }} data-ui={u(s.dropBox)}>
                <div className={s.dropLeft} data-ui={u(s.dropLeft)}>
                  <LineIcon name="folderPlus" size={20} />
                  <div>
                    <div className={s.dropTitle} data-ui={u(s.dropTitle)}>{t('stacksPage.importToStackTitle')}</div>
                    <div className={s.dropSub} data-ui={u(s.dropSub)}>{t('stacksPage.importToStackSub')}</div>
                  </div>
                </div>
                <Button size="small">{t('stacksPage.chooseFile')}</Button>
              </div>
              <button
                type="button"
                className={s.libPickLink}
                onClick={() => openLibraryPicker('layer')}
                data-testid="stacks-pick-library-layer"
                data-ui={u(s.libPickLink)}
              >
                <LineIcon name="music" size={13} /> {t('stacksPage.pickLibraryLayer')}
              </button>
              <div className={`${s.fieldRow} ${s.mt16mb0}`} data-ui={u(s.fieldRow)}>
                <span className={s.flexBold} data-ui={u(s.flexBold)}>{t('stacksPage.recordLayerTitle')}</span>
                <div className={s.countSelect} data-ui={u(s.countSelect)}>
                  <NiceSelect size="md" className={s.select32} value={recBars} options={['1', '2', '4'].map(n => ({ value: n, label: t('stacksPage.barsN', { count: n }) }))} onChange={setRecBars} aria-label={t('stacksPage.recordBarsAria')} />
                </div>
                <Button danger={recording} type={recording ? 'primary' : 'default'} icon={<LineIcon name="mic" size={13} />} onClick={() => void handleToggleRecording()}>
                  {recording ? t('stacksPage.stopRecording', { sec: recRemain }) : t('stacksPage.startRecording')}
                </Button>
              </div>
            </>
          )}
        </div>
      </Modal>

      {/* 导出 Modal */}
      <Modal open={exportOpen} onCancel={() => { if (!exportBusy) setExportOpen(false); }} footer={null} width={470} centered title={t('stacksPage.exportModalTitle')}>
        <div className={s.modalBody} data-testid="stacks-export-panel" data-ui={u(s.modalBody)}>
          <p className={s.hintText} data-ui={u(s.hintText)}>{t('stacksPage.exportHint')}</p>
          <div className={s.exportCard} data-ui={u(s.exportCard)}>
            <div>
              <div className={s.exportTitle} data-ui={u(s.exportTitle)}>{t('stacksPage.exportStemsTitle')}</div>
              <div className={s.exportDesc} data-ui={u(s.exportDesc)}>{t('stacksPage.exportStemsDesc')}</div>
            </div>
            <Button size="small" type="primary" disabled={exportBusy || project.bpm < 60} onClick={() => void runExport('stems')} data-testid="stacks-export-stems">{t('stacksPage.exportZip')}</Button>
          </div>
          <div className={s.exportCard} data-ui={u(s.exportCard)}>
            <div>
              <div className={s.exportTitle} data-ui={u(s.exportTitle)}>{t('stacksPage.exportMixTitle')}</div>
              <div className={s.exportDesc} data-ui={u(s.exportDesc)}>{t('stacksPage.exportMixDesc')}</div>
            </div>
            <Button size="small" type="primary" disabled={exportBusy || project.bpm < 60} onClick={() => void runExport('mix')} data-testid="stacks-export-mix">{t('stacksPage.exportWav')}</Button>
          </div>
          <div className={s.exportCard} data-ui={u(s.exportCard)}>
            <div>
              <div className={s.exportTitle} data-ui={u(s.exportTitle)}>{t('stacksPage.exportOriginalTitle')}</div>
              <div className={s.exportDesc} data-ui={u(s.exportDesc)}>{t('stacksPage.exportOriginalDesc')}</div>
            </div>
            <Button size="small" type="primary" disabled={exportBusy} onClick={() => void runExport('original')} data-testid="stacks-export-original">{t('stacksPage.exportZip')}</Button>
          </div>
          <Progress percent={exportProgress} size="small" showInfo={exportBusy} />
          <div className={s.statusLine} data-ui={u(s.statusLine)}>
            <span role="status">{exportBusy || exportLabel ? exportLabel : t('stacksPage.exportChooseFormat')}</span>
            {lastExportPath && <Button type="link" size="small" onClick={() => ipcClient.showItemInFolder(lastExportPath)}>{t('stacksPage.openFolder')}</Button>}
          </div>
        </div>
      </Modal>

      {/* 保存 / 我的 Stacks Modal */}
      <Modal open={libraryOpen} onCancel={() => setLibraryOpen(false)} footer={null} width={480} centered title={t('stacksPage.libraryTitle')}>
        <div className={s.modalBody} data-ui={u(s.modalBody)}>
          <div className={s.fieldRow} data-ui={u(s.fieldRow)}>
            <Input className={s.flexInput} value={saveName} onChange={(e) => setSaveName(e.target.value)} placeholder={project.name || t('stacksPage.saveNamePlaceholder')} onKeyDown={(e) => { if (e.key === 'Enter') handleSave(); }} data-ui={u(s.flexInput)} />
            <Button type="primary" onClick={() => handleSave()}>{t('stacksPage.saveCurrent')}</Button>
          </div>
          <div className={s.resultList} data-ui={u(s.resultList)}>
            {savedProjects.map(sp => (
              <div key={sp.id} className={s.resultRow} data-ui={u(s.resultRow)}>
                <div className={s.resultInfo} data-ui={u(s.resultInfo)}>
                  <div className={s.resultName} data-ui={u(s.resultName)}>{sp.name}</div>
                  <div className={s.resultMeta} data-ui={u(s.resultMeta)}>{sp.bpm} BPM · {sp.targetKey} · {t('stacksPage.layersN', { count: sp.layers.length })}</div>
                </div>
                <div className={s.resultActions} data-ui={u(s.resultActions)}>
                  <Button size="small" type="primary" onClick={() => {
                    if (useStacksStore.getState().loadSaved(sp.id)) { stacksEngine.stop(); setLibraryOpen(false); feedback.toast.success(t('stacksPage.loadedSaved', { name: sp.name })); }
                  }}>{t('stacksPage.load')}</Button>
                  <Button size="small" onClick={() => {
                    useStacksStore.getState().applyProject({ ...sp, id: `stack-${Date.now().toString(36)}`, name: t('stacksPage.copyName', { name: sp.name }) });
                    stacksEngine.stop(); setLibraryOpen(false);
                  }}>{t('stacksPage.duplicate')}</Button>
                  <Button size="small" danger icon={<LineIcon name="trash" size={12} />} onClick={() => useStacksStore.getState().deleteSaved(sp.id)} aria-label={t('stacksPage.deleteSavedAria')} />
                </div>
              </div>
            ))}
            {!savedProjects.length && <p className={s.hintText} data-ui={u(s.hintText)}>{t('stacksPage.libraryEmpty')}</p>}
          </div>
        </div>
      </Modal>

      {/* 智能改栈 Modal */}
      <Modal open={nlOpen} onCancel={() => setNlOpen(false)} footer={null} width={490} centered title={t('stacksPage.nlTitle')}>
        <div className={s.modalBody} data-ui={u(s.modalBody)}>
          <p className={s.hintText} data-ui={u(s.hintText)}>{t('stacksPage.nlHint')}</p>
          <div className={s.fieldRow} data-ui={u(s.fieldRow)}>
            <Input className={s.flexInput} value={nlCmd} onChange={(e) => setNlCmd(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void handleNlCommand(); }} placeholder={t('stacksPage.nlPlaceholder')} data-testid="stacks-nl-input" data-ui={u(s.flexInput)} />
            <Button type="primary" loading={nlBusy} onClick={() => void handleNlCommand()} data-testid="stacks-nl-btn">{t('stacksPage.execute')}</Button>
          </div>
          <div className={s.tagGroup} data-ui={u(s.tagGroup)}>
            {[t('stacksPage.nlExample1'), t('stacksPage.nlExample2'), t('stacksPage.nlExample3'), t('stacksPage.nlExample4')].map(ex => (
              <Tag key={ex} className={s.clickTag} onClick={() => { if (!nlBusy) void handleNlCommand(ex); }}>{ex}</Tag>
            ))}
          </div>
          <p className={s.hintText} data-ui={u(s.hintText)}>{t('stacksPage.flipHint')}</p>
          <div className={`${s.fieldRow} ${s.mb0}`} data-ui={u(s.fieldRow)}>
            <div className={s.chSelect} data-ui={u(s.chSelect)}>
              <NiceSelect value={flipStyle} options={['House', 'Lofi', 'Trap', 'Techno', 'Drill', 'Drum & Bass', 'R&B', 'Afrobeat', 'Phonk', 'Ambient'].map(g => ({ value: g, label: g }))} onChange={setFlipStyle} aria-label={t('stacksPage.flipTargetAria')} />
            </div>
            <Button type="primary" loading={flipBusy} onClick={() => void handleFlipStyle()} data-testid="stacks-flip-btn">{t('stacksPage.flipBtn')}</Button>
          </div>
        </div>
      </Modal>

      {hiddenInputs}
    </div>
  );
};

export default StacksPage;

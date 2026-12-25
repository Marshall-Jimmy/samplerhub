import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Modal } from 'antd';
import { toast } from 'sonner';
import { uiClassTokens } from '../utils/uiClassTokens';
import { LineIcon } from '../components/common/LineIcon';
import { NiceSelect } from '../components/common/NiceSelect';
import StackRow from '../components/stacks/StackRow';
import StackPopover from '../components/stacks/StackPopover';
import ChannelAgreementModal from '../components/online/ChannelAgreementModal';
import { SPLICE_AGREEMENT } from '@shared/constants/onlineChannels';
import { encodeWavPcm16 } from '@shared/audio/pitchDsp';
import { ipcClient } from '../services/ipcClient';
import { stacksEngine } from '../services/stacks/stacksEngine';
import { useStacksEngineState } from '../hooks/useStacksEngine';
import { getSharedAudioContext, resumeSharedAudio } from '../services/audio/masterRack';
import { useStacksStore, serializeStackRecipeJson } from '../services/stacks/stacksStore';
import { addOnlineSampleToStacks, getStacksSyncedPreviewEnabled, setStacksSyncedPreviewEnabled } from '../services/stacks/onlinePreviewBridge';
import {
  MAX_STACK_LAYERS,
  sourceBadgeLabel,
  type OnlineChannelId,
  type OnlineSampleItem,
} from '../services/stacks/stackTypes';
import {
  estimateNumBars,
  getProjectCycleBeats,
  isValidSeedLoop,
  kindToRole,
  parseSampleBpm,
  parseSampleKey,
  parseStackInstruction,
  stackTargetLabel,
  type StackTargetKind,
} from '../services/stacks/stackTheory';
import { inferRoleFromSample } from '../services/stacks/stackTheory';
import {
  defaultVolumeForRole,
  findSimilarLoopSeeds,
  flipStackStyle,
  generateStackFromPrompt,
  generateStackFromSeed,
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
import type { GroupRole } from '../services/aiMusicAdvisor';
import s from '../styles/pages/stacks-page.module.css';

const u = (...cls: Array<string | false | undefined>) => uiClassTokens([s], cls.filter(Boolean).join(' '));

const GENRES = ['House', 'Lofi', 'Trap', 'Techno', 'Drum & Bass', 'Drill', 'R&B', 'Afrobeat', 'Phonk', 'Ambient'];

const STACK_KINDS: StackTargetKind[] = ['drums', 'hat', 'bass', 'melody', 'keys', 'pad', 'vocal', 'fx'];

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

/** 解码本地音频文件并构造可播放的 Stack 本地层采样对象（存盘到沙箱目录） */
async function prepareLocalAudioItem(file: File): Promise<OnlineSampleItem> {
  const ext = file.name.split('.').pop()?.toLowerCase() || '';
  if (!['wav', 'mp3', 'flac', 'ogg', 'm4a', 'aiff', 'aif'].includes(ext)) {
    throw new Error('不支持该文件类型，请选择 WAV / MP3 / FLAC / OGG / M4A / AIFF');
  }
  const raw = await file.arrayBuffer();
  const saved = await ipcClient.stacksImportLocalAudio({ data: new Uint8Array(raw), fileName: file.name });
  const ctx = getSharedAudioContext();
  const decoded = await new Promise<AudioBuffer>((resolve, reject) => {
    ctx.decodeAudioData(raw.slice(0), resolve, () => reject(new Error('音频解码失败，文件可能损坏')));
  });
  if (decoded.duration > 30.5) {
    throw new Error(`这段音频 ${decoded.duration.toFixed(1)} 秒，太长了：请用 30 秒以内的 Loop（1/2/4/8 小节最佳）`);
  }
  if (decoded.duration < 0.35) {
    throw new Error('这段音频太短（不足 0.35 秒），请拖入完整的 Loop');
  }
  // 简易 BPM 检测（写在独立 worker/微任务外做纯计算）
  const { detectSimpleBpm, estimateLoopBeats } = await import('../services/stacks/stackTheory');
  const det = detectSimpleBpm(decoded.getChannelData(0), decoded.sampleRate, 24);
  const bpm = det && det.bpm >= 40 && det.bpm <= 300 ? Math.round(det.bpm) : null;
  return {
    id: `local-${saved.filePath}`,
    name: cleanAudioTitle(file.name),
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
  const project = useStacksStore(st => st.activeProject);
  const dirty = useStacksStore(st => st.dirty);
  const savedProjects = useStacksStore(st => st.savedProjects);
  const canUndo = useStacksStore(st => st.past.length > 0);
  const canRedo = useStacksStore(st => st.future.length > 0);
  const engine = useStacksEngineState();

  // 空状态表单
  const [selectedGenre, setSelectedGenre] = useState('House');
  const [prompt, setPrompt] = useState('');
  const [advOpen, setAdvOpen] = useState(false);
  const [channelMode, setChannelMode] = useState<'auto' | OnlineChannelId>('auto');
  const [layerCount, setLayerCount] = useState('6');
  const [harmonicMode, setHarmonicMode] = useState(false);

  // 浮层与弹窗开关
  const [openPop, setOpenPop] = useState<'bpm' | 'key' | 'more' | null>(null);
  const bpmBtnRef = useRef<HTMLButtonElement | null>(null);
  const keyBtnRef = useRef<HTMLButtonElement | null>(null);
  const moreBtnRef = useRef<HTMLButtonElement | null>(null);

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

  // 在线搜索
  const [searchQ, setSearchQ] = useState('loop');
  const [searchCh, setSearchCh] = useState<'auto' | OnlineChannelId>('auto');
  const [searching, setSearching] = useState(false);
  const [searchResults, setSearchResults] = useState<OnlineSampleItem[]>([]);
  const [previewingId, setPreviewingId] = useState<string | null>(null);

  // 录音
  const [recording, setRecording] = useState(false);
  const [recBars, setRecBars] = useState('1');
  const [recRemain, setRecRemain] = useState(0);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recChunksRef = useRef<Blob[]>([]);
  const recTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // 通用文件输入
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const fileIntentRef = useRef<'seed' | 'layer'>('seed');
  const recipeInputRef = useRef<HTMLInputElement | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const dragTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const bpmKeyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [agreementOpen, setAgreementOpen] = useState(false);
  const [agreementBusy, setAgreementBusy] = useState(false);
  const [avail, setAvail] = useState<OnlineChannelAvailability | null>(null);
  const [swappingUid, setSwappingUid] = useState<string | null>(null);
  const [hoveredUid, setHoveredUid] = useState<string | null>(null);
  const [autoPitchAll, setAutoPitchAll] = useState(true);

  useEffect(() => {
    void getOnlineChannelAvailability().then(setAvail).catch(() => {});
  }, [addOpen]);

  // 从 AI 选样等外部跳转过来自动生成
  useEffect(() => {
    const handler = (ev: Event) => {
      const q = (ev as CustomEvent<{ prompt?: string }>).detail?.prompt?.trim();
      if (q) void handleGenerateStyleRef.current(q);
    };
    window.addEventListener('samplerhub:stacks-generate', handler);
    return () => window.removeEventListener('samplerhub:stacks-generate', handler);
  }, []);

  const cycleBeats = getProjectCycleBeats(project);
  const bpmMin = Math.max(40, Math.min(300, Math.ceil(project.baseBpm * 0.8)));
  const bpmMax = Math.max(40, Math.min(300, Math.ceil(project.baseBpm * 1.2)));
  const progressRatio = engine.playing ? (((engine.positionBeats % cycleBeats) + cycleBeats) % cycleBeats) / cycleBeats : 0;
  const anySolo = project.layers.some(l => l.solo);
  const maxLevel = Object.values(engine.levels).reduce((m, v) => (v > m ? v : m), 0);

  // ── 生成与替换工程 ──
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
    toast.success(toastText || `已配好 ${res.layers.length} 层 · ${res.bpm} BPM ${res.targetKey}`);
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
      toast.error(`生成失败：${(err as Error).message}`);
    } finally {
      setAddBusy(false);
    }
  };
  const handleGenerateStyleRef = useRef(handleGenerateStyle);
  handleGenerateStyleRef.current = handleGenerateStyle;

  const handleSeedFromOnline = async (sample: OnlineSampleItem) => {
    if (addBusy) return;
    if (!isValidSeedLoop(sample)) {
      toast.warning('Stacks 只能以 Loop 作为种子（One-shot 不行）', { description: '正在为你找音色相近的 Loop…' });
      setAddBusy(true);
      try {
        const similar = await findSimilarLoopSeeds(sample, modeToChannelPref(channelMode));
        if (similar.length) {
          setSearchResults(similar);
          setAddTab('search');
          setAddOpen(true);
        } else {
          toast.info('没找到相近 Loop，换个关键词试试');
        }
      } catch (err) {
        toast.error((err as Error).message);
      } finally {
        setAddBusy(false);
      }
      return;
    }
    setAddBusy(true);
    setAddOpen(false);
    try {
      const res = await generateStackFromSeed(sample, { channels: modeToChannelPref(channelMode) });
      await applyGenerated(res, `已围绕种子配好 ${res.layers.length} 层（种子已锁定）`);
    } catch (err) {
      toast.error(`从种子生成失败：${(err as Error).message}`);
    } finally {
      setAddBusy(false);
    }
  };

  const handleLocalFiles = async (files: FileList | File[], intent: 'seed' | 'layer') => {
    const list = Array.from(files || []);
    if (!list.length) return;
    const f = list[0];
    setAddBusy(true);
    try {
      const item = await prepareLocalAudioItem(f);
      if (intent === 'seed') {
        setAddOpen(false);
        const res = await generateStackFromSeed(item, { channels: modeToChannelPref(channelMode) });
        await applyGenerated(res, `已围绕你的 Loop 配好 ${res.layers.length} 层`);
      } else {
        const r = addOnlineSampleToStacks(item);
        if (r.ok) {
          toast.success('已加入你的 Loop');
          setAddOpen(false);
        } else if (r.reason === 'full') {
          toast.info('已经满 8 层了，先删掉一层再加');
        } else if (r.reason === 'duplicate') {
          toast.info('这一层已经在 Stack 里了');
        }
      }
    } catch (err) {
      toast.error((err as Error).message || '导入音频失败');
    } finally {
      setAddBusy(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  // ── 加层 ──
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
      if (!sample) toast.info('没找到合适的新 Loop，可在「+ 加层 → 在线搜索」手动挑');
      else {
        const r = addOnlineSampleToStacks(sample);
        if (r.ok) {
          toast.success(`已加上：${cleanAudioTitle(sample.name).slice(0, 28)}`);
          if (closeAfter) setAddOpen(false);
        } else if (r.reason === 'full') toast.info('最多只能叠 8 层');
        else if (r.reason === 'duplicate') toast.info('抽到已有的一层了，再点一次换一条');
      }
    } catch (err) {
      toast.error(`补层失败：${(err as Error).message}`);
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
      if (!sample) toast.info(`暂时没找到合适的${stackTargetLabel(kind)}`);
      else {
        const r = addOnlineSampleToStacks(sample);
        if (r.ok) {
          toast.success(`已加上 ${stackTargetLabel(kind)}`);
          if (closeAfter) setAddOpen(false);
        } else if (r.reason === 'full') toast.info('最多只能叠 8 层');
        else if (r.reason === 'duplicate') toast.info('抽到已有的一层了，再试一次');
      }
    } catch (err) {
      toast.error(`补层失败：${(err as Error).message}`);
    } finally {
      setKindBusy(null);
    }
  };

  const handleSwapLayer = async (uid: string) => {
    if (swappingUid) return;
    const layer = project.layers.find(l => l.uid === uid);
    if (!layer) return;
    if (project.seedLocked && project.seedId && layer.sample.id === project.seedId) {
      toast.info('种子层已锁定：先点左侧「种子」小标签解锁');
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
      else toast.info('没找到新的同类 Loop');
    } catch (err) {
      toast.error(`换层失败：${(err as Error).message}`);
    } finally {
      setSwappingUid(null);
    }
  };

  // ── 在线搜索 ──
  const runOnlineSearch = useCallback(async (q?: string) => {
    const query = (q ?? searchQ).trim() || 'loop';
    setSearching(true);
    try {
      const a = await getOnlineChannelAvailability();
      setAvail(a);
      let chans: OnlineChannelId[] = [];
      if (searchCh !== 'auto') chans = [searchCh];
      else chans = a.availableChannels.length ? a.availableChannels : ['lotsofsounds'];
      if (chans.includes('splice') && !a.spliceAccepted) {
        chans = chans.filter(c => c !== 'splice');
        if (!chans.length) {
          setAgreementOpen(true);
          chans = ['lotsofsounds'];
        }
      }
      const bpm = project.bpm || 120;
      const match = await searchOnlineGroup(
        {
          title: query,
          role: 'melody',
          type: 'loop',
          keywords: query.split(/\s+/).filter(Boolean).slice(0, 4),
          pitchMatched: false,
        },
        { genre: query, genreZh: query, summary: '', grooveTips: [], bpm, bpmMin: Math.round(bpm * 0.8), bpmMax: Math.round(bpm * 1.2), keys: [project.targetKey], groups: [] },
        {
          channels: chans.length ? chans : ['lotsofsounds'],
          strictKeys: false,
          randomSeed: String(Date.now()),
          maxCandidates: 40,
        },
      );
      setSearchResults(match.pool.map(c => c.sample).slice(0, 30));
    } catch (err) {
      toast.error(`在线搜索失败：${(err as Error).message}`);
    } finally {
      setSearching(false);
    }
  }, [searchQ, searchCh, project.bpm, project.targetKey]);

  useEffect(() => {
    if (addOpen && addTab === 'search' && searchResults.length === 0 && !searching) {
      void runOnlineSearch('drum loop');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [addOpen, addTab]);

  const handlePreviewSample = async (sample: OnlineSampleItem) => {
    if (previewingId === sample.id) {
      stacksEngine.stopSyncedPreview();
      setPreviewingId(null);
      return;
    }
    try {
      if (stacksEngine.isPlaying()) {
        const ok = await stacksEngine.playSyncedPreview(sample);
        if (ok) setPreviewingId(sample.id);
      } else {
        // 非播放态也临时借 stacksEngine 起循环同步？直接本地简单播放预览（走 Howler 播放器试听）
        window.dispatchEvent(new CustomEvent('samplerhub:preview-online-sample', { detail: { sample } }));
        if (stacksEngine.isPlaying() === false) {
          // 用 Stacks 引擎临时播放一条预览（若未播放 Stack，playSyncedPreview 内部要求 playing，回退到解码播放）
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
          toast.success(`试听：${cleanAudioTitle(sample.name).slice(0, 24)}（6 秒）`);
        }
      }
    } catch (err) {
      toast.error(`试听失败：${(err as Error).message}`);
    }
  };

  // ── 录音叠层 ──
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
      toast.info('已经满 8 层了，先删掉一层再录');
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
            ctx.decodeAudioData(arr, resolve, () => reject(new Error('录音解码失败')));
          });
          const chs: Float32Array[] = [];
          for (let c = 0; c < Math.min(2, audioBuf.numberOfChannels); c++) {
            chs.push(new Float32Array(audioBuf.getChannelData(c)));
          }
          if (!chs.length) chs.push(new Float32Array(audioBuf.getChannelData(0)));
          const wav = encodeWavPcm16(chs, audioBuf.sampleRate);
          const id = `rec_${Date.now().toString(36)}`;
          const saved = await ipcClient.stacksSaveRecording({ data: wav, recordingId: id });
          const item: OnlineSampleItem = {
            id,
            name: `我的录音 ${bars}小节`,
            tags: ['loop', 'recording'],
            duration: audioBuf.duration,
            previewUrl: '',
            source: 'recording',
            extras: { filePath: saved.filePath, category: 'loop', bpm: String(project.bpm) },
          };
          const r = useStacksStore.getState().addSampleLayer(item);
          // 指定准确的小节数避免重算偏差
          if (r.ok) {
            const st = useStacksStore.getState();
            const last = st.activeProject.layers[st.activeProject.layers.length - 1];
            useStacksStore.setState({
              activeProject: {
                ...st.activeProject,
                layers: st.activeProject.layers.map(l => l.uid === last.uid
                  ? { ...l, numBars: bars, volume: 0.5, autoPitch: false, pitchOffset: 0 }
                  : l),
              },
            });
            toast.success('录音已叠为新的一层');
            setAddOpen(false);
          }
        } catch (err) {
          toast.error(`录音保存失败：${(err as Error).message}`);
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
        } else {
          setRecRemain(Math.ceil(left));
        }
      }, 150);
    } catch (err) {
      toast.error(`无法访问麦克风：${(err as Error).message}`);
    }
  };

  useEffect(() => () => {
    stopRecTimer();
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      try { mediaRecorderRef.current.stop(); } catch { /* noop */ }
    }
  }, []);

  // ── 智能改栈（自然语言）与翻风格 ──
  const handleNlCommand = async (textOverride?: string) => {
    const text = (textOverride ?? nlCmd).trim();
    if (!text || nlBusy) return;
    const parsed = parseStackInstruction(text);
    setNlBusy(true);
    const done: string[] = [];
    try {
      if (parsed.bpm) {
        useStacksStore.getState().setBpm(parsed.bpm);
        done.push(`BPM → ${parsed.bpm}`);
      }
      for (const kind of parsed.removeTargets) {
        const st = useStacksStore.getState();
        const layersNow = st.activeProject.layers;
        const findIdx = (() => {
          const role = kindToRole(kind);
          const targetIdx = layersNow.findIndex(l => kind === 'keys' ? (l.slotLabel || '').includes('和弦') || l.role === 'pad' : kind === 'drums' ? (l.role === 'perc' || l.role === 'kick') : l.role === role);
          return targetIdx;
        })();
        if (findIdx >= 0) {
          const target = layersNow[findIdx];
          const before = st.activeProject.layers.length;
          st.removeLayer(target.uid);
          if (useStacksStore.getState().activeProject.layers.length < before) done.push(`已删 ${stackTargetLabel(kind)}`);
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
            if (sample) { st.addSampleLayer(sample); done.push(`补上 ${stackTargetLabel(kind)}`); }
          }
          continue;
        }
        const target = layersNow[idx];
        const next = await swapOneLayerCandidate(layersNow, target.uid, {
          channels: modeToChannelPref(channelMode),
          bpm: project.bpm,
          targetKey: project.targetKey,
          extraKeywords: parsed.keywords,
          kindHint: kind,
          harmonicMode: true,
        });
        if (next) {
          const beforeSampleId = target.sample.id;
          st.swapLayerSample(target.uid, next);
          if (beforeSampleId !== useStacksStore.getState().activeProject.layers.find(l => l.uid === target.uid)?.sample.id) {
            done.push(`已换 ${stackTargetLabel(kind)}`);
          }
        }
      }
      if (done.length) {
        setNlCmd('');
        setNlOpen(false);
        toast.success(done.join(' · '));
      } else {
        toast.info('没识别出要改的项，试试示例指令');
      }
    } catch (err) {
      toast.error(`修改失败：${(err as Error).message}`);
    } finally {
      setNlBusy(false);
    }
  };

  const handleFlipStyle = async () => {
    if (flipBusy) return;
    setFlipBusy(true);
    try {
      const res = await flipStackStyle({
        layers: project.layers,
        bpm: project.bpm,
        targetKey: project.targetKey,
        channels: modeToChannelPref(channelMode),
      }, flipStyle);
      setNlOpen(false);
      await applyGenerated(res, `已保留种子翻成 ${flipStyle}`);
    } catch (err) {
      toast.error(`翻风格失败：${(err as Error).message}`);
    } finally {
      setFlipBusy(false);
    }
  };

  // ── 保存 / 配方 / 导出 ──
  const handleSave = (nameOverride?: string) => {
    const id = useStacksStore.getState().saveCurrent(nameOverride || saveName || undefined);
    void id;
    setSaveName('');
    toast.success('已保存到「我的 Stacks」');
  };

  const handleExportRecipe = async () => {
    setOpenPop(null);
    try {
      const text = serializeStackRecipeJson(useStacksStore.getState().activeProject);
      const bytes = new TextEncoder().encode(text);
      const res = await ipcClient.stacksSaveExport({
        data: bytes,
        fileName: `${project.name}_配方`,
        extension: 'json',
        filterName: 'Stacks 分享配方 (JSON)',
      });
      if (res.saved) toast.success('分享配方已导出');
    } catch (err) {
      toast.error(`导出配方失败：${(err as Error).message}`);
    }
  };

  const handleImportRecipeFile = async (file: File) => {
    try {
      const text = await file.text();
      const res = useStacksStore.getState().importRecipeJson(text);
      if (res.ok) {
        stacksEngine.stop();
        toast.success(`已导入配方${res.skippedRecordings ? `（跳过 ${res.skippedRecordings} 条仅存在于原电脑的录音）` : ''}，点 ▶ 播放试听`);
      } else {
        toast.error(res.error || '配方文件格式不正确');
      }
    } catch (err) {
      toast.error(`导入失败：${(err as Error).message}`);
    } finally {
      if (recipeInputRef.current) recipeInputRef.current.value = '';
    }
  };

  const runExport = async (kind: 'stems' | 'original' | 'mix', testIdLabel?: string) => {
    void testIdLabel;
    if (exportBusy) return;
    if ((kind === 'stems' || kind === 'mix') && project.bpm < 60) {
      toast.warning('低于 60 BPM 无法导出分轨/混音（官方规则），请改导原始采样');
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
        toast.success('导出成功', { description: res.filePath });
      } else {
        setExportLabel('已取消保存');
      }
    } catch (err) {
      setExportLabel(`导出失败：${(err as Error).message}`);
      toast.error(`导出失败：${(err as Error).message}`);
    } finally {
      setExportBusy(false);
    }
  };

  const handleClearAll = () => {
    const st = useStacksStore.getState();
    st.snapshotForUndo('user');
    stacksEngine.stop();
    useStacksStore.setState({ activeProject: { ...st.activeProject, layers: [], seedId: undefined, seedLocked: false }, dirty: true });
    setOpenPop(null);
    toast.info('已清空当前 Stack（可按 Ctrl+Z 撤销）');
  };

  const handleToggleAllPitch = () => {
    const next = !autoPitchAll;
    setAutoPitchAll(next);
    useStacksStore.setState(st => ({
      activeProject: {
        ...st.activeProject,
        layers: st.activeProject.layers.map(l => (l.role === 'bass' || l.role === 'melody' || l.role === 'pad' ? { ...l, autoPitch: next } : l)),
      },
    }));
  };

  // ── 键盘快捷键（捕获阶段，不影响输入框与全局） ──
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      const mod = e.ctrlKey || e.metaKey;
      if (e.code === 'Space' && !mod && !e.altKey) {
        e.preventDefault();
        e.stopPropagation();
        if (project.layers.length) stacksEngine.toggle();
        return;
      }
      if (mod && e.key.toLowerCase() === 'z' && !e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        useStacksStore.getState().undo();
        return;
      }
      if (mod && (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey))) {
        e.preventDefault();
        e.stopPropagation();
        useStacksStore.getState().redo();
        return;
      }
      if (!mod && !e.altKey && hoveredUid) {
        if (e.key.toLowerCase() === 'm') { e.stopPropagation(); useStacksStore.getState().toggleMute(hoveredUid); }
        if (e.key.toLowerCase() === 's') { e.stopPropagation(); useStacksStore.getState().toggleSolo(hoveredUid); }
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [project.layers.length, hoveredUid]);

  // ── 拖拽本地 Loop 进页面（官方 dragover 超时自动收起提示） ──
  const isFileDrag = (e: React.DragEvent) => Array.from(e.dataTransfer?.types || []).includes('Files');

  const hiddenInputs = (
    <>
      <input
        ref={fileInputRef}
        type="file"
        accept=".wav,.mp3,.flac,.ogg,.m4a,.aiff,.aif,audio/*"
        style={{ display: 'none' }}
        onChange={(e) => { if (e.target.files?.length) void handleLocalFiles(e.target.files, fileIntentRef.current); }}
      />
      <input
        ref={recipeInputRef}
        type="file"
        accept=".json,application/json"
        style={{ display: 'none' }}
        onChange={(e) => { if (e.target.files?.[0]) void handleImportRecipeFile(e.target.files[0]); }}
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
            toast.success('Splice 渠道已启用');
          } catch (err) {
            toast.error((err as Error).message);
          } finally {
            setAgreementBusy(false);
          }
        }}
        onDecline={() => setAgreementOpen(false)}
      />
    </>
  );

  // ══════════════ 空状态 ══════════════
  if (project.layers.length === 0) {
    return (
      <div className={s.page} data-testid="stacks-page" data-layers-count="0" data-ui={u(s.page)}>
        <div className={s.emptyScroll} data-ui={u(s.emptyScroll)}>
          <div
            className={s.emptyHero}
            data-testid="stacks-empty-state"
            onDragOver={(e) => { if (isFileDrag(e)) { e.preventDefault(); setDragActive(true); } }}
            onDragLeave={() => setDragActive(false)}
            onDrop={(e) => {
              if (!isFileDrag(e)) return;
              e.preventDefault();
              setDragActive(false);
              if (e.dataTransfer.files?.length) void handleLocalFiles(e.dataTransfer.files, 'seed');
            }}
            data-ui={u(s.emptyHero)}
          >
            <div className={s.eyebrow} data-ui={u(s.eyebrow)}>
              <LineIcon name="stack" size={12} />
              STACKS 灵感叠层
            </div>
            <h1 className={s.emptyTitle} data-ui={u(s.emptyTitle)}>把 Loop 叠成一段灵感</h1>
            <p className={s.emptySub} data-ui={u(s.emptySub)}>
              选一个曲风或写一句描述，自动挑兼容 Loop、对齐速度和调性，最多叠 8 层。
            </p>

            <div className={s.styleChips} data-ui={u(s.styleChips)}>
              {GENRES.map(g => (
                <button
                  key={g}
                  type="button"
                  className={`${s.styleChip} ${selectedGenre === g ? s.styleChipActive : ''}`}
                  onClick={() => { setSelectedGenre(g); setPrompt(''); }}
                  data-genre-chip={g}
                  data-ui={u(s.styleChip, selectedGenre === g && s.styleChipActive)}
                >
                  {g}
                </button>
              ))}
            </div>

            <div className={s.promptBar} data-ui={u(s.promptBar)}>
              <LineIcon name="sparkles" size={17} />
              <input
                type="text"
                className={s.textInput}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') void handleGenerateStyle(); }}
                placeholder={`${selectedGenre} · 可补充描述，如：温暖 Rhodes、86 BPM…`}
                data-testid="stacks-prompt-input"
                data-ui={u(s.textInput)}
              />
              <button
                type="button"
                className={s.btnPrimary}
                onClick={() => void handleGenerateStyle()}
                disabled={addBusy}
                data-testid="stacks-generate-btn"
                data-ui={u(s.btnPrimary)}
              >
                {addBusy ? '正在配 Loop…' : '生成 Stack'}
              </button>
            </div>

            <div className={s.linkRow} data-ui={u(s.linkRow)}>
              <button type="button" className={s.linkBtn} onClick={() => setAdvOpen(v => !v)} data-ui={u(s.linkBtn)}>
                {advOpen ? '收起高级选项 ▴' : '高级选项（渠道 · 层数）▾'}
              </button>
              <span>·</span>
              <button
                type="button"
                className={s.linkBtn}
                onClick={() => { setAddTab('search'); setAddOpen(true); }}
                data-ui={u(s.linkBtn)}
              >
                从在线 Loop 开始 →
              </button>
            </div>

            {advOpen && (
              <div className={s.advPanel} data-ui={u(s.advPanel)}>
                <div className={s.advItem} data-ui={u(s.advItem)}>
                  <span>在线渠道</span>
                  <div className={s.selectSm} data-ui={u(s.selectSm)}>
                    <NiceSelect
                      value={channelMode}
                      options={[
                        { value: 'auto', label: '自动（优先 Splice 等）' },
                        { value: 'splice', label: `Splice${avail?.spliceAccepted ? '' : '（需同意协议）'}` },
                        { value: 'lotsofsounds', label: 'LotsOfSounds（免费）' },
                        { value: 'freesound', label: 'Freesound', disabled: !avail?.freesoundConfigured },
                        { value: 'pixabay', label: 'Pixabay', disabled: !avail?.pixabayConfigured },
                      ]}
                      onChange={(v) => {
                        const next = v as 'auto' | OnlineChannelId;
                        setChannelMode(next);
                        if (next === 'splice' && avail && !avail.spliceAccepted) setAgreementOpen(true);
                      }}
                      aria-label="Stacks 在线渠道"
                    />
                  </div>
                </div>
                <div className={s.advItem} data-ui={u(s.advItem)}>
                  <span>层数</span>
                  <div className={s.selectXs} data-ui={u(s.selectXs)}>
                    <NiceSelect
                      value={layerCount}
                      options={['4', '6', '8'].map(n => ({ value: n, label: `${n} 层` }))}
                      onChange={setLayerCount}
                      aria-label="生成层数"
                    />
                  </div>
                </div>
                <label className={s.inlineCheck} title="开启后严格优先同调/关系调 Loop；关闭（默认）更偏向音色互补" data-ui={u(s.inlineCheck)}>
                  <input type="checkbox" checked={harmonicMode} onChange={(e) => setHarmonicMode(e.target.checked)} />
                  调性优先
                </label>
              </div>
            )}

            <div
              className={`${s.dropZone} ${dragActive ? s.dropZoneActive : ''}`}
              onClick={() => { fileIntentRef.current = 'seed'; fileInputRef.current?.click(); }}
              data-ui={u(s.dropZone, dragActive && s.dropZoneActive)}
            >
              <LineIcon name="folderPlus" size={22} />
              <div className={s.dropTextBox} data-ui={u(s.dropTextBox)}>
                <div className={s.dropTitle} data-ui={u(s.dropTitle)}>把自己的 Loop 拖进来当种子</div>
                <div className={s.dropHint} data-ui={u(s.dropHint)}>WAV / MP3 / FLAC / OGG · 30 秒以内 · 点击也可选择文件</div>
              </div>
            </div>
            {addBusy && <div className={`${s.hintText} ${s.mb0}`} data-ui={u(s.hintText)}>正在从在线库挑选兼容 Loop…</div>}
          </div>
        </div>
        {hiddenInputs}
      </div>
    );
  }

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
        e.preventDefault();
        setDragActive(true);
        if (dragTimerRef.current) clearTimeout(dragTimerRef.current);
        dragTimerRef.current = setTimeout(() => setDragActive(false), 500);
      }}
      onDrop={(e) => {
        if (!isFileDrag(e)) return;
        e.preventDefault();
        setDragActive(false);
        if (e.dataTransfer.files?.length) void handleLocalFiles(e.dataTransfer.files, 'layer');
      }}
    >
      <div className={s.topArea} data-ui={u(s.topArea)}>
        <div className={s.topRow} data-ui={u(s.topRow)}>
          <div className={s.transportGroup} data-ui={u(s.transportGroup)}>
            <button
              type="button"
              className={`${s.playCircle} ${engine.playing ? s.playCirclePlaying : ''}`}
              onClick={() => stacksEngine.toggle()}
              title={engine.playing ? '暂停 (空格)' : '播放 (空格)'}
              aria-label={engine.playing ? '暂停' : '播放'}
              data-playing={engine.playing ? 'true' : 'false'}
              data-testid="stacks-play-btn"
              data-ui={u(s.playCircle, engine.playing && s.playCirclePlaying)}
            >
              <LineIcon name={engine.playing ? 'pause' : 'play'} size={17} />
            </button>
            <button
              type="button"
              className={s.stopCircle}
              onClick={() => stacksEngine.stop()}
              title="停止并回到开头"
              aria-label="停止"
              data-testid="stacks-stop-btn"
              data-ui={u(s.stopCircle)}
            >
              <LineIcon name="stop" size={12} />
            </button>
          </div>

          <div className={s.nameBlock} data-ui={u(s.nameBlock)}>
            <input
              className={s.nameInput}
              value={project.name}
              onChange={(e) => useStacksStore.getState().setProjectName(e.target.value)}
              onBlur={() => { if (dirty) useStacksStore.getState().saveCurrent(); }}
              aria-label="Stack 名称"
              data-ui={u(s.nameInput)}
            />
            <div className={s.subMeta} data-ui={u(s.subMeta)}>
              {dirty && <span className={s.dirtyDot} data-ui={u(s.dirtyDot)} />}
              <span>{dirty ? '编辑中' : '已保存'}</span>
              <span>· {project.layers.length}/{MAX_STACK_LAYERS} 层</span>
              {addBusy && <span>· 正在配 Loop…</span>}
            </div>
          </div>

          <div className={s.pillRow} data-ui={u(s.pillRow)}>
            <button ref={bpmBtnRef} type="button" className={s.capsule} onClick={() => setOpenPop(openPop === 'bpm' ? null : 'bpm')} data-testid="stacks-bpm-pill" data-ui={u(s.capsule)}>
              <span data-testid="stacks-bpm-value">{Math.round(project.bpm)}</span> BPM <span className={s.capsuleCaret}>▾</span>
            </button>
            <button ref={keyBtnRef} type="button" className={s.capsule} onClick={() => setOpenPop(openPop === 'key' ? null : 'key')} data-testid="stacks-key-pill" data-ui={u(s.capsule)}>
              {project.targetKey}
              {(project.keyTranspose || 0) !== 0 && ` (${(project.keyTranspose || 0) > 0 ? '+' : ''}${project.keyTranspose})`}{' '}
              <span className={s.capsuleCaret}>▾</span>
            </button>

            <button type="button" className={s.iconBtn} disabled={!canUndo} onClick={() => useStacksStore.getState().undo()} title="撤销 (Ctrl+Z)" aria-label="撤销" data-testid="stacks-undo-btn" data-ui={u(s.iconBtn)}>
              <LineIcon name="undo" size={14} />
            </button>
            <button type="button" className={s.iconBtn} disabled={!canRedo} onClick={() => useStacksStore.getState().redo()} title="重做 (Ctrl+Shift+Z)" aria-label="重做" data-testid="stacks-redo-btn" data-ui={u(s.iconBtn)}>
              <LineIcon name="redo" size={14} />
            </button>

            <button type="button" className={s.btnSoftCapsule} onClick={() => { setAddTab('recommend'); setAddOpen(true); }} data-testid="stacks-open-add" data-ui={u(s.btnSoftCapsule)}>
              <LineIcon name="plus" size={13} /> 加层
            </button>
            <button type="button" className={s.btnSolidCapsule} onClick={() => setExportOpen(true)} data-testid="stacks-open-export" data-ui={u(s.btnSolidCapsule)}>
              <LineIcon name="download" size={13} /> 导出
            </button>
            <button ref={moreBtnRef} type="button" className={s.iconBtn} onClick={() => setOpenPop(openPop === 'more' ? null : 'more')} title="更多" aria-label="更多操作" data-ui={u(s.iconBtn)}>
              <LineIcon name="more" size={16} />
            </button>
          </div>
        </div>

        <div className={s.progressRow} data-ui={u(s.progressRow)}>
          <div className={s.loopTrack} data-ui={u(s.loopTrack)}>
            <div className={s.loopFill} style={{ width: `${Math.round(progressRatio * 1000) / 10}%` }} data-ui={u(s.loopFill)} />
          </div>
          <div className={s.statusMeta} data-ui={u(s.statusMeta)}>
            {engine.syncedPreview && (
              <span className={s.syncBadge} title={`同步试听：${engine.syncedPreview.name}`} data-ui={u(s.syncBadge)}>
                叠听：{cleanAudioTitle(engine.syncedPreview.name).slice(0, 18)}
              </span>
            )}
            <span>{Math.max(1, Math.round(cycleBeats / 4))} 小节循环 · 拖入音频可加层</span>
            <label className={s.syncLabel} title="Stack 播放时逛在线采样库，试听自动对齐节拍与调性" data-ui={u(s.syncLabel)}>
              <input
                type="checkbox"
                checked={getStacksSyncedPreviewEnabled()}
                onChange={(e) => { setStacksSyncedPreviewEnabled(e.target.checked); stacksEngine.stopSyncedPreview(); }}
              />
              同步试听
            </label>
          </div>
        </div>
      </div>

      <div className={s.listScroll} data-ui={u(s.listScroll)}>
        <div className={s.listHead} data-ui={u(s.listHead)}>
          <span>{project.seedId ? '种子与叠层（种子默认锁定）' : '叠层列表'}</span>
          <span>M 静音 · S 独奏</span>
        </div>

        {project.layers.map(layer => {
          const isSeed = Boolean(project.seedId && layer.sample.id === project.seedId);
          const locked = Boolean(project.seedLocked && isSeed);
          const audible = !layer.muted && (!anySolo || layer.solo);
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
              onToggleSeedLock={() => useStacksStore.getState().setSeedLocked(!locked)}
              onSwap={() => void handleSwapLayer(layer.uid)}
              swapping={swappingUid === layer.uid}
              onRemove={() => useStacksStore.getState().removeLayer(layer.uid)}
              onToggleMute={() => useStacksStore.getState().toggleMute(layer.uid)}
              onToggleSolo={() => useStacksStore.getState().toggleSolo(layer.uid)}
              onVolume={(v) => useStacksStore.getState().setLayerVolume(layer.uid, v)}
              onHover={setHoveredUid}
            />
          );
        })}

        {project.layers.length < MAX_STACK_LAYERS && (
          <div className={`${s.addRow} ${dragActive ? s.dropZoneActive : ''}`} data-ui={u(s.addRow, dragActive && s.dropZoneActive)}>
            <button
              type="button"
              className={s.addAutoBtn}
              onClick={() => void handleQuickAddAuto(false)}
              disabled={Boolean(kindBusy) || project.layers.length >= MAX_STACK_LAYERS}
              data-testid="stacks-quick-add"
              data-ui={u(s.addAutoBtn)}
            >
              <LineIcon name="sparkles" size={13} />
              {kindBusy === 'auto' ? '正在挑 Loop…' : 'AI 推荐加一层'}
            </button>
            <div className={s.addKindBox} data-ui={u(s.addKindBox)}>
              <NiceSelect
                value=""
                placeholder={kindBusy && kindBusy !== 'auto' ? '加层中…' : '按乐器加一层…'}
                options={STACK_KINDS.map(k => ({ value: k, label: stackTargetLabel(k) }))}
                onChange={(v) => { if (v) void handleAddKind(v as StackTargetKind, false); }}
                aria-label="按乐器加层"
              />
            </div>
          </div>
        )}

        <div className={s.footerHint} data-ui={u(s.footerHint)}>
          空格 播放/暂停 · Ctrl+Z 撤销 · 悬停层按 M 静音 / S 独奏
        </div>
      </div>

      {/* BPM Popover */}
      <StackPopover open={openPop === 'bpm'} anchorRef={bpmBtnRef} onClose={() => { useStacksStore.getState().endBpmAdjust(); setOpenPop(null); }} width={248}>
        <div className={s.popTitleRow} data-ui={u(s.popTitleRow)}>
          <span className={s.popBigVal} data-ui={u(s.popBigVal)}>{Math.round(project.bpm * 10) / 10} BPM</span>
          {Math.round(project.bpm) !== project.baseBpm && (
            <button type="button" className={s.btnSmPrimary} onClick={() => useStacksStore.getState().resetBpm()} data-ui={u(s.btnSmPrimary)}>
              重置 {project.baseBpm}
            </button>
          )}
        </div>
        <input
          type="range"
          className={s.popSlider}
          min={bpmMin}
          max={bpmMax}
          step={1}
          value={Math.round(project.bpm)}
          onPointerDown={() => useStacksStore.getState().beginBpmAdjust()}
          onPointerUp={() => useStacksStore.getState().endBpmAdjust()}
          onKeyDown={() => {
            useStacksStore.getState().beginBpmAdjust();
            if (bpmKeyTimerRef.current) clearTimeout(bpmKeyTimerRef.current);
            bpmKeyTimerRef.current = setTimeout(() => useStacksStore.getState().endBpmAdjust(), 450);
          }}
          onChange={(e) => useStacksStore.getState().setBpm(Number(e.target.value))}
          aria-label="Stack BPM"
          data-testid="stacks-bpm-slider"
          data-ui={u(s.popSlider)}
        />
        <div className={s.popScale} data-ui={u(s.popScale)}>
          <span>{bpmMin}</span>
          <span>基准 {project.baseBpm}</span>
          <span>{bpmMax}</span>
        </div>
      </StackPopover>

      {/* Key Popover */}
      <StackPopover open={openPop === 'key'} anchorRef={keyBtnRef} onClose={() => setOpenPop(null)} width={232}>
        <div className={s.popLabel} data-ui={u(s.popLabel)}>整套移调（不影响速度）</div>
        <div className={s.stepGroup} data-ui={u(s.stepGroup)}>
          <button type="button" className={s.stepBtn} onClick={() => useStacksStore.getState().transposeKey(-1)} aria-label="降半音" data-ui={u(s.stepBtn)}>−</button>
          <span className={s.stepOffset} data-ui={u(s.stepOffset)}>{(project.keyTranspose || 0) > 0 ? '+' : ''}{project.keyTranspose || 0}</span>
          <button type="button" className={s.stepBtn} onClick={() => useStacksStore.getState().transposeKey(1)} aria-label="升半音" data-testid="stacks-key-up" data-ui={u(s.stepBtn)}>+</button>
        </div>
        <button
          type="button"
          className={`${s.btnSm} ${s.fullWidth}`}
          disabled={(project.keyTranspose || 0) === 0}
          onClick={() => useStacksStore.getState().resetKey()}
          data-testid="stacks-key-reset"
          data-ui={u(s.btnSm)}
        >
          恢复原始调 {project.baseTargetKey || project.targetKey}
        </button>
        <div className={s.divider} data-ui={u(s.divider)} />
        <label className={s.inlineCheck} data-ui={u(s.inlineCheck)}>
          <input type="checkbox" checked={autoPitchAll} onChange={handleToggleAllPitch} />
          旋律 / 贝斯自动跟调
        </label>
      </StackPopover>

      {/* More Popover */}
      <StackPopover open={openPop === 'more'} anchorRef={moreBtnRef} onClose={() => setOpenPop(null)} width={224}>
        <button type="button" className={s.menuItem} onClick={() => { setOpenPop(null); setLibraryOpen(true); }} data-ui={u(s.menuItem)}>
          保存 / 我的 Stacks <span>{savedProjects.length}</span>
        </button>
        <button
          type="button"
          className={s.menuItem}
          onClick={() => {
            setOpenPop(null);
            void handleGenerateStyle(project.prompt || selectedGenre);
          }}
          data-ui={u(s.menuItem)}
        >
          整套换一批（同风格重抽） <LineIcon name="refresh" size={13} />
        </button>
        <button type="button" className={s.menuItem} onClick={() => { setOpenPop(null); setNlOpen(true); }} data-testid="stacks-open-nl" data-ui={u(s.menuItem)}>
          一句话改栈 / 翻风格… <LineIcon name="sparkles" size={13} />
        </button>
        <div className={s.divider} data-ui={u(s.divider)} />
        <button type="button" className={s.menuItem} onClick={() => void handleExportRecipe()} data-ui={u(s.menuItem)}>导出分享配方 (.json)</button>
        <button type="button" className={s.menuItem} onClick={() => { setOpenPop(null); recipeInputRef.current?.click(); }} data-ui={u(s.menuItem)}>导入分享配方 (.json)</button>
        {onOpenOnline && (
          <>
            <div className={s.divider} data-ui={u(s.divider)} />
            <button type="button" className={s.menuItem} onClick={() => { setOpenPop(null); onOpenOnline(); }} data-testid="stacks-browse-online" data-ui={u(s.menuItem)}>
              边放边逛在线库 →
            </button>
          </>
        )}
        <div className={s.divider} data-ui={u(s.divider)} />
        <button type="button" className={`${s.menuItem} ${s.menuDanger}`} onClick={handleClearAll} data-ui={u(s.menuItem, s.menuDanger)}>
          清空并重新开始
        </button>
      </StackPopover>

      {/* 加层 Modal */}
      <Modal
        open={addOpen}
        onCancel={() => { if (!recording) setAddOpen(false); }}
        footer={null}
        width={560}
        centered
        title="加一层"
        destroyOnClose={false}
      >
        <div className={s.modalBody} data-ui={u(s.modalBody)}>
          <div className={s.segTabs} role="tablist" data-ui={u(s.segTabs)}>
            {([
              ['recommend', '智能推荐'],
              ['search', '在线搜索'],
              ['local', '本地与录音'],
            ] as const).map(([k, label]) => (
              <button
                key={k}
                type="button"
                role="tab"
                aria-selected={addTab === k}
                className={`${s.segItem} ${addTab === k ? s.segItemOn : ''}`}
                onClick={() => setAddTab(k)}
                data-ui={u(s.segItem, addTab === k && s.segItemOn)}
              >
                {label}
              </button>
            ))}
          </div>

          {addTab === 'recommend' && (
            <>
              <p className={s.hintText} data-ui={u(s.hintText)}>
                按当前 Stack 的 {Math.round(project.bpm)} BPM 和调性自动挑兼容 Loop，点一个乐器直接加：
              </p>
              <div className={s.chipGrid} data-ui={u(s.chipGrid)}>
                {STACK_KINDS.map(k => (
                  <button
                    key={k}
                    type="button"
                    className={s.kindChip}
                    disabled={Boolean(kindBusy) || project.layers.length >= MAX_STACK_LAYERS}
                    onClick={() => void handleAddKind(k, true)}
                    data-ui={u(s.kindChip)}
                  >
                    {kindBusy === k ? '挑选中…' : stackTargetLabel(k)}
                  </button>
                ))}
              </div>
              <button
                type="button"
                className={s.btnPrimary}
                style={{ width: '100%' }}
                disabled={Boolean(kindBusy) || project.layers.length >= MAX_STACK_LAYERS}
                onClick={() => void handleQuickAddAuto(true)}
                data-ui={u(s.btnPrimary)}
              >
                <LineIcon name="sparkles" size={14} />
                {kindBusy === 'auto' ? '正在找最搭的一层…' : '不挑类型，AI 帮我配一层'}
              </button>
            </>
          )}

          {addTab === 'search' && (
            <>
              <div className={s.fieldRow} data-ui={u(s.fieldRow)}>
                <div className={s.searchInputWrap} data-ui={u(s.searchInputWrap)}>
                  <LineIcon name="search" size={14} />
                  <input
                    type="text"
                    className={s.textInput}
                    value={searchQ}
                    onChange={(e) => setSearchQ(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') void runOnlineSearch(); }}
                    placeholder="搜在线 Loop，如：dark bass loop / Rhodes chords…"
                    data-ui={u(s.textInput)}
                  />
                </div>
                <div className={s.channelBox} data-ui={u(s.channelBox)}>
                  <NiceSelect
                    value={searchCh}
                    options={[
                      { value: 'auto', label: '自动渠道' },
                      { value: 'splice', label: 'Splice' },
                      { value: 'lotsofsounds', label: 'LotsOfSounds' },
                      { value: 'freesound', label: 'Freesound' },
                    ]}
                    onChange={(v) => setSearchCh(v as 'auto' | OnlineChannelId)}
                    aria-label="搜索渠道"
                  />
                </div>
                <button type="button" className={`${s.btnPrimary} ${s.btnField}`} onClick={() => void runOnlineSearch()} disabled={searching} data-ui={u(s.btnPrimary)}>
                  {searching ? '搜索中' : '搜索'}
                </button>
              </div>
              <div className={s.resultList} data-ui={u(s.resultList)}>
                {searchResults.map(smp => (
                  <div key={`${smp.source}:${smp.id}`} className={s.resultItem} data-ui={u(s.resultItem)}>
                    <div className={s.resultInfo} data-ui={u(s.resultInfo)}>
                      <div className={s.resultName} title={smp.name} data-ui={u(s.resultName)}>{cleanAudioTitle(smp.name)}</div>
                      <div className={s.resultMeta} data-ui={u(s.resultMeta)}>
                        {[parseSampleBpm(smp) ? `${parseSampleBpm(smp)} BPM` : '', parseSampleKey(smp) || '', sourceBadgeLabel(smp.source), `${smp.duration.toFixed(1)}s`].filter(Boolean).join(' · ')}
                      </div>
                    </div>
                    <div className={s.resultBtns} data-ui={u(s.resultBtns)}>
                      <button type="button" className={s.btnSm} onClick={() => void handlePreviewSample(smp)} data-ui={u(s.btnSm)} aria-label="试听">
                        <LineIcon name={previewingId === smp.id && engine.syncedPreview?.id === smp.id ? 'pause' : 'play'} size={11} />
                      </button>
                      <button type="button" className={s.btnSm} onClick={() => void handleSeedFromOnline(smp)} title="以这个 Loop 为种子生成整套（可撤销）" data-ui={u(s.btnSm)}>
                        以此开局
                      </button>
                      <button
                        type="button"
                        className={s.btnSmPrimary}
                        onClick={() => {
                          const r = addOnlineSampleToStacks(smp);
                          if (r.ok) { toast.success('已加入当前 Stack'); setAddOpen(false); }
                          else if (r.reason === 'full') toast.info('已满 8 层，先删一层');
                          else if (r.reason === 'duplicate') toast.info('这层已经在 Stack 里了');
                        }}
                        data-ui={u(s.btnSmPrimary)}
                      >
                        + 加入
                      </button>
                    </div>
                  </div>
                ))}
                {!searchResults.length && !searching && (
                  <p className={s.hintText} data-ui={u(s.hintText)}>输入关键词点搜索，挑一段 Loop 加入或作为种子开局。</p>
                )}
              </div>
            </>
          )}

          {addTab === 'local' && (
            <>
              <div
                className={`${s.dropZone} ${dragActive ? s.dropZoneActive : ''}`}
                onClick={() => { fileIntentRef.current = 'layer'; fileInputRef.current?.click(); }}
                data-ui={u(s.dropZone, dragActive && s.dropZoneActive)}
              >
                <LineIcon name="folderPlus" size={20} />
                <div className={s.dropTextBox} data-ui={u(s.dropTextBox)}>
                  <div className={s.dropTitle} data-ui={u(s.dropTitle)}>导入本地音频 Loop 到当前 Stack</div>
                  <div className={s.dropHint} data-ui={u(s.dropHint)}>点击选择或直接把音频文件拖到这一页</div>
                </div>
              </div>
              <div className={`${s.divider} ${s.dividerWide}`} data-ui={u(s.divider)} />
              <div className={`${s.fieldRow} ${s.mb0}`} data-ui={u(s.fieldRow)}>
                <span className={s.flexLabel} data-ui={u(s.flexLabel)}>麦克风录音叠一层</span>
                <div className={s.selectXs} data-ui={u(s.selectXs)}>
                  <NiceSelect value={recBars} options={['1', '2', '4'].map(n => ({ value: n, label: `${n} 小节` }))} onChange={setRecBars} aria-label="录音小节数" />
                </div>
                <button type="button" className={recording ? s.btnPrimary : s.btnSm} onClick={() => void handleToggleRecording()} data-ui={u(recording ? s.btnPrimary : s.btnSm)}>
                  <LineIcon name="mic" size={13} />
                  {recording ? `停止（${recRemain}s）` : '开始录音'}
                </button>
              </div>
              {recording && <div className={`${s.recStatus} ${s.mt8}`} data-ui={u(s.recStatus)}>● 正在录音，到小节长度自动叠入…</div>}
            </>
          )}
        </div>
      </Modal>

      {/* 导出 Modal */}
      <Modal open={exportOpen} onCancel={() => { if (!exportBusy) setExportOpen(false); }} footer={null} width={470} centered title="导出 Stack">
        <div className={s.modalBody} data-testid="stacks-export-panel" data-ui={u(s.modalBody)}>
          <p className={s.hintText} data-ui={u(s.hintText)}>本地离线渲染 · 16-bit / 48 kHz · 自动先保存到本地 Stacks</p>

          <div className={s.exportOption} data-ui={u(s.exportOption)}>
            <div>
              <div className={s.exportOptTitle} data-ui={u(s.exportOptTitle)}>Stems 分轨 WAV（推荐）</div>
              <div className={s.exportOptDesc} data-ui={u(s.exportOptDesc)}>每轨已变速转调、等长对齐，ZIP 打包直接拖进任何 DAW</div>
            </div>
            <button type="button" className={s.btnSmPrimary} disabled={exportBusy || project.bpm < 60} onClick={() => void runExport('stems')} data-testid="stacks-export-stems" data-ui={u(s.btnSmPrimary)}>
              导出 ZIP
            </button>
          </div>

          <div className={s.exportOption} data-ui={u(s.exportOption)}>
            <div>
              <div className={s.exportOptTitle} data-ui={u(s.exportOptTitle)}>Stereo Mix 立体声混音</div>
              <div className={s.exportOptDesc} data-ui={u(s.exportOptDesc)}>按当前音量与静音独奏状态混成一条 WAV</div>
            </div>
            <button type="button" className={s.btnSmPrimary} disabled={exportBusy || project.bpm < 60} onClick={() => void runExport('mix')} data-testid="stacks-export-mix" data-ui={u(s.btnSmPrimary)}>
              导出 WAV
            </button>
          </div>

          <div className={s.exportOption} data-ui={u(s.exportOption)}>
            <div>
              <div className={s.exportOptTitle} data-ui={u(s.exportOptTitle)}>Original 原始采样</div>
              <div className={s.exportOptDesc} data-ui={u(s.exportOptDesc)}>未变速/未转调的原始 WAV，附手动对速与变调参数说明</div>
            </div>
            <button type="button" className={s.btnSmPrimary} disabled={exportBusy} onClick={() => void runExport('original')} data-testid="stacks-export-original" data-ui={u(s.btnSmPrimary)}>
              导出 ZIP
            </button>
          </div>

          {(project.bpm < 60) && <p className={`${s.hintText} ${s.mt8mb0}`} data-ui={u(s.hintText)}>当前低于 60 BPM：按官方规则不支持导出 Stems 与混音，请选原始采样。</p>}

          <div className={s.progressTrack} data-ui={u(s.progressTrack)}>
            <div className={s.progressFill} style={{ width: `${exportProgress}%` }} data-ui={u(s.progressFill)} />
          </div>
          <div className={s.exportStatus} data-ui={u(s.exportStatus)}>
            <span role="status" data-ui={u(s.exportStatus)}>{exportBusy || exportLabel ? exportLabel : '选择需要的格式即可导出'}</span>
            {lastExportPath && (
              <button type="button" className={s.linkBtn} onClick={() => ipcClient.showItemInFolder(lastExportPath)} data-ui={u(s.linkBtn)}>
                打开文件夹
              </button>
            )}
          </div>
        </div>
      </Modal>

      {/* 保存 / 我的 Stacks Modal */}
      <Modal open={libraryOpen} onCancel={() => setLibraryOpen(false)} footer={null} width={480} centered title="保存与我的 Stacks">
        <div className={s.modalBody} data-ui={u(s.modalBody)}>
          <div className={s.fieldRow} data-ui={u(s.fieldRow)}>
            <div className={s.searchInputWrap} data-ui={u(s.searchInputWrap)}>
              <input
                type="text"
                className={s.textInput}
                value={saveName}
                onChange={(e) => setSaveName(e.target.value)}
                placeholder={project.name || '给这个 Stack 起个名字'}
                onKeyDown={(e) => { if (e.key === 'Enter') handleSave(); }}
                data-ui={u(s.textInput)}
              />
            </div>
            <button type="button" className={`${s.btnPrimary} ${s.btnField}`} onClick={() => handleSave()} data-ui={u(s.btnPrimary)}>保存当前</button>
          </div>

          <div className={s.resultList} data-ui={u(s.resultList)}>
            {savedProjects.map(sp => (
              <div key={sp.id} className={s.resultItem} data-ui={u(s.resultItem)}>
                <div className={s.resultInfo} data-ui={u(s.resultInfo)}>
                  <div className={s.resultName} data-ui={u(s.resultName)}>{sp.name}</div>
                  <div className={s.resultMeta} data-ui={u(s.resultMeta)}>{sp.bpm} BPM · {sp.targetKey} · {sp.layers.length} 层</div>
                </div>
                <div className={s.resultBtns} data-ui={u(s.resultBtns)}>
                  <button
                    type="button"
                    className={s.btnSmPrimary}
                    onClick={() => {
                      if (useStacksStore.getState().loadSaved(sp.id)) {
                        stacksEngine.stop();
                        setLibraryOpen(false);
                        toast.success(`已载入「${sp.name}」`);
                      }
                    }}
                    data-ui={u(s.btnSmPrimary)}
                  >
                    载入
                  </button>
                  <button
                    type="button"
                    className={s.btnSm}
                    onClick={() => {
                      useStacksStore.getState().applyProject({ ...sp, id: `stack-${Date.now().toString(36)}`, name: `${sp.name} 副本` });
                      stacksEngine.stop();
                      setLibraryOpen(false);
                    }}
                    data-ui={u(s.btnSm)}
                  >
                    副本
                  </button>
                  <button
                    type="button"
                    className={s.btnSm}
                    onClick={() => useStacksStore.getState().deleteSaved(sp.id)}
                    data-ui={u(s.btnSm)}
                    aria-label="删除保存项"
                  >
                    <LineIcon name="trash" size={12} />
                  </button>
                </div>
              </div>
            ))}
            {!savedProjects.length && <p className={s.hintText} data-ui={u(s.hintText)}>还没有保存过的 Stacks，点上方「保存当前」即可收进本地库。</p>}
          </div>
        </div>
      </Modal>

      {/* 智能改栈 / 翻风格 Modal */}
      <Modal open={nlOpen} onCancel={() => setNlOpen(false)} footer={null} width={490} centered title="改栈与翻风格">
        <div className={s.modalBody} data-ui={u(s.modalBody)}>
          <p className={s.hintText} data-ui={u(s.hintText)}>用一句自然语言调整当前 Stack（对齐官方 update_stack）：</p>
          <div className={s.fieldRow} data-ui={u(s.fieldRow)}>
            <div className={s.searchInputWrap} data-ui={u(s.searchInputWrap)}>
              <LineIcon name="sparkles" size={14} />
              <input
                type="text"
                className={s.textInput}
                value={nlCmd}
                onChange={(e) => setNlCmd(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') void handleNlCommand(); }}
                placeholder="例如：把鼓换得更有冲击力，BPM 调到 95"
                data-testid="stacks-nl-input"
                data-ui={u(s.textInput)}
              />
            </div>
            <button type="button" className={`${s.btnPrimary} ${s.btnField}`} onClick={() => void handleNlCommand()} disabled={nlBusy} data-testid="stacks-nl-btn" data-ui={u(s.btnPrimary)}>
              {nlBusy ? '改栈中…' : '执行'}
            </button>
          </div>
          <div className={s.exampleChips} data-ui={u(s.exampleChips)}>
            {['BPM 调到 95', '把鼓换得更有冲击力', '换个暖一点的贝斯', '删了人声'].map(ex => (
              <button key={ex} type="button" className={s.exChip} onClick={() => void handleNlCommand(ex)} disabled={nlBusy} data-ui={u(s.exChip)}>
                {ex}
              </button>
            ))}
          </div>

          <div className={s.divider} style={{ marginBottom: 14 }} data-ui={u(s.divider)} />
          <p className={s.hintText} data-ui={u(s.hintText)}>保留种子 Loop，把其余层翻成另一种风格：</p>
          <div className={`${s.fieldRow} ${s.mb0}`} data-ui={u(s.fieldRow)}>
            <div className={s.selectSm} data-ui={u(s.selectSm)}>
              <NiceSelect value={flipStyle} options={GENRES.map(g => ({ value: g, label: g }))} onChange={setFlipStyle} aria-label="翻成目标风格" />
            </div>
            <button type="button" className={`${s.btnPrimary} ${s.btnField}`} onClick={() => void handleFlipStyle()} disabled={flipBusy} data-testid="stacks-flip-btn" data-ui={u(s.btnPrimary)}>
              {flipBusy ? '翻转中…' : '保留种子翻风格'}
            </button>
          </div>
        </div>
      </Modal>

      {hiddenInputs}
    </div>
  );
};

export default StacksPage;

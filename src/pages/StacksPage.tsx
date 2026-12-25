import { uiClassTokens } from '../utils/uiClassTokens';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { NiceSelect } from '../components/common/NiceSelect';
import { LineIcon } from '../components/common/LineIcon';
import StackLayerCard from '../components/stacks/StackLayerCard';
import ChannelAgreementModal from '../components/online/ChannelAgreementModal';
import { SPLICE_AGREEMENT } from '@shared/constants/onlineChannels';
import { toCompactKey } from '@shared/audio/keyTheory';
import { encodeWavPcm16 } from '@shared/audio/pitchDsp';
import { ipcClient } from '../services/ipcClient';
import { stacksEngine } from '../services/stacks/stacksEngine';
import { useStacksStore, createEmptyProject } from '../services/stacks/stacksStore';
import { useStacksEngineState } from '../hooks/useStacksEngine';
import {
  MAX_STACK_LAYERS,
  STACK_CHANNEL_META,
  STACK_ROLE_LABELS,
  sourceBadgeLabel,
  type OnlineChannelId,
  type OnlineSampleItem,
  type StackLayer,
  type StackProject,
} from '../services/stacks/stackTypes';
import {
  estimateLoopBeats,
  findLayerIndexForTarget,
  getLayerLoopBeats,
  getProjectCycleBeats,
  isValidSeedLoop,
  parseSampleBpm,
  parseSampleKey,
  parseStackInstruction,
  stackTargetLabel,
  type StackTargetKind,
} from '../services/stacks/stackTheory';
import {
  decodeAudioArrayBuffer,
  getOnlineChannelAvailability,
  searchOnlineGroup,
  type OnlineChannelAvailability,
} from '../services/stacks/onlineStacksSource';
import {
  defaultVolumeForRole,
  findSimilarLoopSeeds,
  flipStackStyle,
  generateStackFromPrompt,
  generateStackFromSeed,
  suggestCompatibleLayerForStack,
  suggestLayerForKind,
  swapOneLayerCandidate,
} from '../services/stacks/stackGenerator';
import { exportStack, exportStackRecipe, type StackExportKind } from '../services/stacks/stacksExport';
import {
  addOnlineSampleToStacks,
  getStacksSyncedPreviewEnabled,
  previewOnlineSampleSmart,
  setStacksSyncedPreviewEnabled,
} from '../services/stacks/onlinePreviewBridge';
import type { GroupRole } from '../services/aiMusicAdvisor';
import s from '../styles/pages/stacks-page.module.css';

const u = (...cls: Array<string | false | undefined>) => uiClassTokens([s], cls.filter(Boolean).join(' '));

const QUICK_STACK_GENRES = ['House', 'Lofi', 'Trap', 'Drum & Bass', 'Afrobeat', 'Amapiano', 'Drill', 'Techno', 'Phonk', 'R&B'];

type ChannelSelectMode = 'auto' | OnlineChannelId;
type BusyKind = null | 'generate' | 'seed' | 'regen';

function modeToChannelPref(mode: ChannelSelectMode): OnlineChannelId[] | 'auto' {
  return mode === 'auto' ? 'auto' : [mode];
}

function formatDur(sec: number): string {
  if (!sec || sec <= 0) return '--';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return m > 0 ? `${m}:${String(s).padStart(2, '0')}` : `${s}s`;
}

interface StacksPageProps {
  onOpenOnline?: () => void;
  onOpenGeneralSettings?: () => void;
  onOpenAiSettings?: () => void;
}

const StacksPage: React.FC<StacksPageProps> = ({ onOpenOnline, onOpenGeneralSettings }) => {
  const project = useStacksStore(st => st.activeProject);
  const savedProjects = useStacksStore(st => st.savedProjects);
  const dirty = useStacksStore(st => st.dirty);
  const pastCount = useStacksStore(st => st.past.length);
  const futureCount = useStacksStore(st => st.future.length);
  const engine = useStacksEngineState();

  const [mode, setMode] = useState<'style' | 'seed'>('style');
  const [genrePrompt, setGenrePrompt] = useState('House');
  const [layerCount, setLayerCount] = useState('6');
  const [harmonicMode, setHarmonicMode] = useState(true);
  const [channelMode, setChannelMode] = useState<ChannelSelectMode>('auto');
  const [avail, setAvail] = useState<OnlineChannelAvailability | null>(null);
  const [busy, setBusy] = useState<BusyKind>(null);
  const [busyLabel, setBusyLabel] = useState('');
  const [agreementOpen, setAgreementOpen] = useState(false);
  const [agreementBusy, setAgreementBusy] = useState(false);

  // 种子起步
  const [seedQuery, setSeedQuery] = useState('');
  const [seedResults, setSeedResults] = useState<OnlineSampleItem[]>([]);
  const [seedSearching, setSeedSearching] = useState(false);

  // 手动加层
  const [addOpen, setAddOpen] = useState(false);
  const [addQuery, setAddQuery] = useState('');
  const [addResults, setAddResults] = useState<OnlineSampleItem[]>([]);
  const [addSearching, setAddSearching] = useState(false);
  const [addAutoBusy, setAddAutoBusy] = useState(false);
  const [nlCmd, setNlCmd] = useState('');
  const [nlBusy, setNlBusy] = useState(false);
  const [flipStyle, setFlipStyle] = useState('House');
  const [flipBusy, setFlipBusy] = useState(false);
  const [emptyKinds, setEmptyKinds] = useState<Record<number, StackTargetKind>>({});
  const [slotFilling, setSlotFilling] = useState<number | null>(null);

  // 本地库面板
  const [savedOpen, setSavedOpen] = useState(false);
  const [renameId, setRenameId] = useState<string | null>(null);
  const [renameText, setRenameText] = useState('');
  const [confirmNew, setConfirmNew] = useState(false);

  // 导出
  const [exporting, setExporting] = useState<StackExportKind | null>(null);
  const [exportPct, setExportPct] = useState(0);
  const [exportLabel, setExportLabel] = useState('');
  const [lastExportPath, setLastExportPath] = useState<string | null>(null);

  // 同步试听开关
  const [syncEnabled, setSyncEnabled] = useState(getStacksSyncedPreviewEnabled());

  // 录音
  const [recRole, setRecRole] = useState<GroupRole>('melody');
  const [recBars, setRecBars] = useState('2');
  const [recording, setRecording] = useState(false);
  const [recSeconds, setRecSeconds] = useState(0);
  const recRef = useRef<{
    recorder: MediaRecorder;
    stream: MediaStream;
    chunks: BlobPart[];
    timer: ReturnType<typeof setTimeout> | null;
    tick: ReturnType<typeof setInterval> | null;
    startAt: number;
    targetBeats: number;
  } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const seedReqSeq = useRef(0);
  const addReqSeq = useRef(0);

  const refreshAvailability = useCallback(async () => {
    const a = await getOnlineChannelAvailability();
    setAvail(a);
    return a;
  }, []);

  useEffect(() => {
    stacksEngine.start();
    void refreshAvailability();
  }, [refreshAvailability]);

  // 空格播放/暂停（输入框聚焦时不劫持）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.code !== 'Space') return;
      e.preventDefault();
      handleTogglePlay();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const handleTogglePlay = () => {
    const p = useStacksStore.getState().activeProject;
    if (p.layers.length === 0) {
      toast.info('当前还没有叠层，先用上方曲风生成或从在线库挑一个 Loop 起步');
      return;
    }
    stacksEngine.toggle();
  };

  const runStyleRef = useRef<(override?: string) => Promise<void>>(async () => {});
  useEffect(() => {
    const handler = (ev: Event) => {
      const detail = (ev as CustomEvent<{ prompt?: string }>).detail;
      const q = detail?.prompt?.trim();
      if (q) {
        setMode('style');
        setGenrePrompt(q);
        void runStyleRef.current(q);
      }
    };
    window.addEventListener('samplerhub:stacks-generate', handler);
    return () => window.removeEventListener('samplerhub:stacks-generate', handler);
  }, []);

  const applyGeneratedResult = async (
    res: Awaited<ReturnType<typeof generateStackFromPrompt>>,
    autoPlay = true,
  ) => {
    useStacksStore.getState().replaceGeneratedLayers({
      name: res.name,
      prompt: res.prompt,
      bpm: res.bpm,
      targetKey: res.targetKey,
      layers: res.layers,
    });
    for (const w of res.warnings.slice(0, 2)) toast.warning(w, { duration: 6000 });
    if (res.layers.length > 0) {
      toast.success(`已生成「${res.name}」：${res.layers.length} 层 · ${res.bpm} BPM · ${res.targetKey}`, {
        description: `${res.sourceLabel} · 来源：${res.sourcesUsed.map(sourceBadgeLabel).join(' / ') || '在线渠道'}`,
      });
      stacksEngine.stop();
      if (autoPlay) {
        setTimeout(() => stacksEngine.play(), 120);
      }
    }
  };

  const runGenerateFromStyle = async (overridePrompt?: string) => {
    if (busy) return;
    const promptText = (overridePrompt ?? genrePrompt).trim() || 'House';
    if (overridePrompt !== undefined) setGenrePrompt(overridePrompt);
    setBusy('generate');
    setBusyLabel('AI 分析曲风并在在线库搭配兼容 Loop…');
    try {
      const res = await generateStackFromPrompt(promptText, {
        channels: modeToChannelPref(channelMode),
        layerCount: Number(layerCount) || 6,
        harmonicMode,
      });
      await applyGeneratedResult(res);
    } catch (err) {
      toast.error(`生成失败：${(err as Error).message}`);
    } finally {
      setBusy(null);
      setBusyLabel('');
    }
  };

  runStyleRef.current = runGenerateFromStyle;

  const runRegenerateCurrent = async () => {
    if (busy) return;
    const promptText = project.prompt && !project.prompt.startsWith('围绕种子 Loop') ? project.prompt : genrePrompt || project.name;
    setBusy('regen');
    setBusyLabel('正在整套重新生成…');
    try {
      const res = await generateStackFromPrompt(promptText, {
        channels: modeToChannelPref(channelMode),
        layerCount: Math.min(MAX_STACK_LAYERS, Math.max(4, project.layers.length || 6)),
      });
      await applyGeneratedResult(res);
    } catch (err) {
      toast.error(`重生成失败：${(err as Error).message}`);
    } finally {
      setBusy(null);
      setBusyLabel('');
    }
  };

  const handleSeedSearch = async (queryOverride?: string) => {
    const q = (queryOverride ?? seedQuery).trim();
    if (!q) {
      toast.info('输入 Loop 关键词，例如 drum loop / warm keys / dark pad');
      return;
    }
    setSeedQuery(q);
    const seq = ++seedReqSeq.current;
    setSeedSearching(true);
    try {
      const pref = modeToChannelPref(channelMode);
      const channels: OnlineChannelId[] = pref === 'auto' ? (avail?.availableChannels || ['lotsofsounds']) : pref;
      const targetBpm = project.bpm || 120;
      const planLike = {
        genre: '', genreZh: '', summary: '', grooveTips: [], bpm: targetBpm, bpmMin: targetBpm - 12, bpmMax: targetBpm + 12, keys: [project.targetKey], groups: [],
      };
      const match = await searchOnlineGroup({
        title: '在线 Loop',
        role: 'melody',
        type: 'any',
        keywords: [q],
        pitchMatched: false,
      }, planLike, {
        channels,
        strictKeys: false,
        enforceType: false,
        maxCandidates: 20,
      });
      if (seq !== seedReqSeq.current) return;
      setSeedResults(match.pool.map(c => c.sample));
      if (match.pool.length === 0) {
        toast.info(match.errors?.[0] || '没有找到匹配的在线 Loop，换个关键词或渠道试试');
      }
    } catch (err) {
      if (seq === seedReqSeq.current) toast.error(`搜索失败：${(err as Error).message}`);
    } finally {
      if (seq === seedReqSeq.current) setSeedSearching(false);
    }
  };

  const runSeedStack = async (sample: OnlineSampleItem) => {
    if (busy) return;
    // 官方 create_stack 规则：种子必须是 Loop；是 One-shot 时明确说明原因并提供相似 Loop，绝不静默换种子
    if (!isValidSeedLoop(sample)) {
      toast.warning('One-shot 不能作为 Stacks 种子', {
        description: 'Stacks 需要可循环的 Loop 才能无缝叠层。正在为你找风格/乐器相近的 Loop，挑一个再生成整套。',
        duration: 6500,
      });
      setBusy('seed');
      setBusyLabel('正在查找相似风格的 Loop 作种子…');
      try {
        const similar = await findSimilarLoopSeeds(sample, modeToChannelPref(channelMode));
        setSeedResults(similar);
        if (!similar.length) toast.info('暂时没找到相似的 Loop，请换更宽泛的 Loop 关键词搜索');
      } catch (err) {
        toast.error(`查找相似 Loop 失败：${(err as Error).message}`);
      } finally {
        setBusy(null);
        setBusyLabel('');
      }
      return;
    }
    setBusy('seed');
    setBusyLabel(`围绕「${sample.name.slice(0, 24)}」挑选兼容 Loop…`);
    try {
      const res = await generateStackFromSeed(sample, { channels: modeToChannelPref(channelMode) });
      await applyGeneratedResult(res);
    } catch (err) {
      toast.error(`从种子生成失败：${(err as Error).message}`);
    } finally {
      setBusy(null);
      setBusyLabel('');
    }
  };

  const handleAddSearch = async () => {
    const q = addQuery.trim();
    if (!q) {
      toast.info('输入关键词搜索在线采样');
      return;
    }
    const seq = ++addReqSeq.current;
    setAddSearching(true);
    try {
      const pref = modeToChannelPref(channelMode);
      const channels: OnlineChannelId[] = pref === 'auto' ? (avail?.availableChannels || ['lotsofsounds']) : pref;
      const bpm = project.bpm || 120;
      const match = await searchOnlineGroup({
        title: '在线 Loop',
        role: 'melody',
        type: 'any',
        keywords: [q],
        pitchMatched: false,
      }, {
        genre: '', genreZh: '', summary: '', grooveTips: [], bpm, bpmMin: bpm - 14, bpmMax: bpm + 14, keys: [project.targetKey], groups: [],
      }, {
        channels,
        strictKeys: false,
        enforceType: false,
        maxCandidates: 20,
      });
      if (seq !== addReqSeq.current) return;
      setAddResults(match.pool.map(c => c.sample));
      if (!match.pool.length) toast.info(match.errors?.[0] || '没有找到匹配采样');
    } catch (err) {
      if (seq === addReqSeq.current) toast.error(`搜索失败：${(err as Error).message}`);
    } finally {
      if (seq === addReqSeq.current) setAddSearching(false);
    }
  };

  const handleAutoAddLayer = async () => {
    if (addAutoBusy) return;
    if (project.layers.length >= MAX_STACK_LAYERS) {
      toast.warning('最多 8 层，先删掉一层再补');
      return;
    }
    setAddAutoBusy(true);
    try {
      const sample = await suggestCompatibleLayerForStack(project.layers, {
        bpm: project.bpm,
        targetKey: project.targetKey,
        prompt: project.prompt || genrePrompt,
        channels: modeToChannelPref(channelMode),
      });
      if (!sample) {
        toast.info('暂时没找到不重复的新层，可换渠道或手动搜索加层');
      } else {
        addOnlineSampleToStacks(sample);
      }
    } catch (err) {
      toast.error(`补层失败：${(err as Error).message}`);
    } finally {
      setAddAutoBusy(false);
    }
  };

  const handleSwapLayer = async (uid: string) => {
    try {
      const sample = await swapOneLayerCandidate(project.layers, uid, {
        channels: modeToChannelPref(channelMode),
        bpm: project.bpm,
        targetKey: project.targetKey,
      });
      if (!sample) {
        toast.info('这次没有换到新的候选，可再点一次试试');
        return;
      }
      stacksEngine.stopSyncedPreview();
      useStacksStore.getState().swapLayerSample(uid, sample);
    } catch (err) {
      toast.error(`换层失败：${(err as Error).message}`);
    }
  };

  const handleChannelChange = (v: string) => {
    const next = v as ChannelSelectMode;
    if (next === 'splice' && avail && !avail.spliceAccepted) {
      setAgreementOpen(true);
    }
    setChannelMode(next);
  };

  const handleAgreementAccept = async () => {
    setAgreementBusy(true);
    try {
      await ipcClient.onlineAcceptChannelAgreement('splice', SPLICE_AGREEMENT.version);
      const a = await refreshAvailability();
      setAgreementOpen(false);
      toast.success('已同意协议，Splice 渠道已启用');
      if (channelMode === 'auto' && a.spliceAccepted) setChannelMode('splice');
    } catch (err) {
      toast.error(`启用失败：${(err as Error).message}`);
    } finally {
      setAgreementBusy(false);
    }
  };

  // ── 录音叠层 ────────────────────────────────────────────────────────────────

  const stopRecording = useCallback(() => {
    const r = recRef.current;
    if (!r) return;
    if (r.timer) clearTimeout(r.timer);
    if (r.tick) clearInterval(r.tick);
    if (r.recorder.state !== 'inactive') {
      try { r.recorder.stop(); } catch { /* noop */ }
    }
  }, []);

  const startRecording = async () => {
    if (recording) {
      stopRecording();
      return;
    }
    if (project.layers.length >= MAX_STACK_LAYERS) {
      toast.warning('最多 8 层，先删一层再录音');
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      toast.error('当前环境不支持麦克风录音');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      });
      const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : '';
      const recorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
      const bars = Number(recBars) || 2;
      const targetBeats = bars * 4;
      const bpm = project.bpm || 120;
      const durMs = Math.round((targetBeats * 60) / bpm * 1000);
      const targetKeyAtRecord = project.targetKey;
      const chunks: BlobPart[] = [];
      recorder.ondataavailable = (e) => { if (e.data && e.data.size > 0) chunks.push(e.data); };
      recorder.onstop = () => {
        stream.getTracks().forEach(t => t.stop());
        recRef.current = null;
        setRecording(false);
        setRecSeconds(0);
        void (async () => {
          try {
            const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
            const raw = await decodeAudioArrayBuffer(await blob.arrayBuffer());
            const chs: Float32Array[] = [];
            for (let c = 0; c < raw.numberOfChannels; c++) chs.push(new Float32Array(raw.getChannelData(c)));
            const wavBytes = encodeWavPcm16(chs, raw.sampleRate);
            const recId = `rec${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
            const saved = await ipcClient.stacksSaveRecording({ data: wavBytes, recordingId: recId });
            const actualBeats = estimateLoopBeats(raw.duration, bpm);
            const beats = durMs > 0 ? targetBeats : actualBeats;
            const sample: OnlineSampleItem = {
              id: recId,
              name: `录音_${new Date().toLocaleTimeString('zh-CN', { hour12: false }).replace(/:/g, '')}.wav`,
              tags: ['recording', recRole],
              duration: raw.duration,
              previewUrl: '',
              source: 'recording',
              license: '用户自有录音',
              extras: {
                filePath: saved.filePath,
                beats: String(beats),
                bpm: String(bpm),
                key: targetKeyAtRecord,
              },
            };
            const st = useStacksStore.getState();
            const added = st.addSampleLayer(sample, recRole);
            if (!added.ok) toast.warning('录音已保存，但当前 Stack 已满，未加入');
            else {
              // 录音层默认按自然音高播放，避免人声被意外变调
              const layersNow = useStacksStore.getState().activeProject.layers;
              const mine = layersNow[layersNow.length - 1];
              if (mine) useStacksStore.getState().toggleAutoPitch(mine.uid);
              toast.success('录音已叠加为一层', { description: `时长 ${raw.duration.toFixed(2)}s，已对齐到 ${beats} 拍` });
            }
          } catch (err) {
            toast.error(`录音处理失败：${(err as Error).message}`);
          }
        })();
      };

      const startedAt = performance.now();
      recorder.start(200);
      const timer = setTimeout(() => stopRecording(), durMs);
      const tick = setInterval(() => {
        setRecSeconds((performance.now() - startedAt) / 1000);
      }, 100);
      recRef.current = { recorder, stream, chunks, timer, tick, startAt: startedAt, targetBeats };
      setRecording(true);
      setRecSeconds(0);
      toast.info(`开始录音 ${bars} 小节（${bpm} BPM）`, { description: '对着节拍直接哼唱或弹奏，到点自动叠入 Stack' });
    } catch (err) {
      toast.error(`无法访问麦克风：${(err as Error).message}`);
    }
  };

  useEffect(() => () => {
    const r = recRef.current;
    if (r) {
      if (r.timer) clearTimeout(r.timer);
      if (r.tick) clearInterval(r.tick);
      try { r.recorder.stop(); } catch { /* noop */ }
      r.stream.getTracks().forEach(t => t.stop());
    }
  }, []);

  // ── 保存 / 分享 ─────────────────────────────────────────────────────────────

  const handleFillSlot = async (slotIdx: number, kind: StackTargetKind) => {
    if (slotFilling !== null) return;
    setSlotFilling(slotIdx);
    try {
      const sample = await suggestLayerForKind(useStacksStore.getState().activeProject.layers, kind, {
        bpm: project.bpm,
        targetKey: project.targetKey,
        channels: modeToChannelPref(channelMode),
      });
      if (!sample) toast.info('暂时没找到合适的 Loop，可换关键词在「从在线库加层」手动挑');
      else {
        addOnlineSampleToStacks(sample, kind === 'keys' || kind === 'pad' ? 'pad' : undefined);
        // 指定槽位对应角色（和弦/铺底都映射为 pad）
      }
    } catch (err) {
      toast.error(`补层失败：${(err as Error).message}`);
    } finally {
      setSlotFilling(null);
    }
  };

  const handleNlCommand = async () => {
    const text = nlCmd.trim();
    if (!text || nlBusy) return;
    const parsed = parseStackInstruction(text);
    setNlBusy(true);
    const done: string[] = [];
    try {
      if (parsed.bpm) {
        useStacksStore.getState().setBpm(parsed.bpm);
        done.push(`BPM 调至 ${parsed.bpm}`);
      }
      for (const kind of parsed.removeTargets) {
        const st = useStacksStore.getState();
        const idx = findLayerIndexForTarget(st.activeProject.layers, kind);
        if (idx >= 0) {
          const l = st.activeProject.layers[idx];
          st.removeLayer(l.uid);
          done.push(`已删除 ${stackTargetLabel(kind)}`);
        }
      }
      for (const kind of parsed.swapTargets) {
        const st = useStacksStore.getState();
        const layersNow = st.activeProject.layers;
        const idx = findLayerIndexForTarget(layersNow, kind);
        if (idx < 0) {
          // 没有这一乐器层但有空位时，直接按该乐器补一层（对标 update_stack 的 add_compatible_layers）
          if (layersNow.length < MAX_STACK_LAYERS) {
            const sample = await suggestLayerForKind(layersNow, kind, {
              bpm: st.activeProject.bpm, targetKey: st.activeProject.targetKey, channels: modeToChannelPref(channelMode),
            });
            if (sample) { st.addSampleLayer(sample); done.push(`已补上 ${stackTargetLabel(kind)}`); }
          }
          continue;
        }
        const targetLayer = layersNow[idx];
        const sample = await swapOneLayerCandidate(layersNow, targetLayer.uid, {
          channels: modeToChannelPref(channelMode),
          bpm: st.activeProject.bpm,
          targetKey: st.activeProject.targetKey,
          extraKeywords: parsed.keywords,
          kindHint: kind,
        });
        if (sample) {
          st.swapLayerSample(targetLayer.uid, sample);
          done.push(`已更换 ${stackTargetLabel(kind)}`);
        }
      }
      if (done.length) {
        setNlCmd('');
        toast.success(done.join('；'));
      } else {
        toast.info('没识别出要修改的项。试试：“BPM 调到 90”、“把鼓换得更有冲击力”、“换一个暖一点的贝斯”或“删了人声”');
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
      await applyGeneratedResult(res);
    } catch (err) {
      toast.error(`翻风格失败：${(err as Error).message}`);
    } finally {
      setFlipBusy(false);
    }
  };

  const handleSave = () => {
    useStacksStore.getState().saveCurrent();
    toast.success(`已保存到本地 Stacks（${project.name}）`);
  };

  const handleNewEmptyStack = () => {
    if (dirty && !confirmNew) {
      setConfirmNew(true);
      toast.warning('当前 Stack 有未保存修改，再点一次确认新建空白 Stack');
      setTimeout(() => setConfirmNew(false), 4000);
      return;
    }
    stacksEngine.stop();
    useStacksStore.getState().applyProject(createEmptyProject('新建 Stack'));
    setConfirmNew(false);
  };

  const handleImportFile = async (file: File) => {
    try {
      const text = await file.text();
      const res = useStacksStore.getState().importRecipeJson(text);
      if (!res.ok) {
        toast.error(res.error || '导入失败');
      } else {
        stacksEngine.stop();
        toast.success('已导入分享的 Stack 配方', {
          description: res.skippedRecordings ? `${res.skippedRecordings} 层录音仅存于原机，已自动跳过` : '配方已载入，点播放即可试听',
        });
      }
    } catch (err) {
      toast.error(`读取文件失败：${(err as Error).message}`);
    }
  };

  const handleExportRecipe = async () => {
    try {
      const res = await exportStackRecipe(project);
      if (res.saved) toast.success('Stack 分享文件已导出', { description: res.filePath });
    } catch (err) {
      toast.error(`导出分享文件失败：${(err as Error).message}`);
    }
  };

  // ── 导出 Stems / Original / Mix ─────────────────────────────────────────────

  const handleExport = async (kind: StackExportKind) => {
    if (exporting) return;
    if (project.layers.length === 0) {
      toast.warning('当前 Stack 为空，请先添加采样层');
      return;
    }
    setExporting(kind);
    setExportPct(0);
    setExportLabel('准备离线渲染…');
    setLastExportPath(null);
    try {
      const res = await exportStack(kind, (pct, label) => {
        setExportPct(pct);
        setExportLabel(label);
      });
      if (res.saved && res.filePath) {
        setLastExportPath(res.filePath);
        toast.success('导出成功', {
          description: res.skippedCount ? `${res.filePath}\n（有 ${res.skippedCount} 层在线源失效已跳过，明细见包内 README）` : res.filePath,
          duration: 7000,
        });
      } else {
        setExportLabel('已取消保存');
      }
    } catch (err) {
      toast.error(`导出失败：${(err as Error).message}`);
      setExportLabel('');
    } finally {
      setExporting(null);
    }
  };

  // ── 试听行渲染（种子搜索与加层面板共用）─────────────────────────────────────

  const renderOnlineRow = (sample: OnlineSampleItem, extraAction?: React.ReactNode) => {
    const bpm = parseSampleBpm(sample);
    const key = parseSampleKey(sample);
    const isSyncedThis = engine.syncedPreview?.id === sample.id;
    const inStack = project.layers.some(l => l.sample.id === sample.id && l.sample.source === sample.source);
    return (
      <div key={`${sample.source}-${sample.id}`} className={s.resultRow} data-online-result={sample.id} data-ui={u(s.resultRow)}>
        <button
          type="button"
          className={s.resultPlayBtn}
          onClick={() => {
            void previewOnlineSampleSmart(sample).catch(err => toast.error(`试听失败：${(err as Error).message}`));
          }}
          title={stacksEngine.isPlaying() && syncEnabled ? '随当前 Stack 的 BPM/调性同步试听' : '试听'}
          aria-label={isSyncedThis ? '停止同步试听' : '试听'}
          data-ui={u(s.resultPlayBtn)}
        >
          <LineIcon name={isSyncedThis ? 'xmark' : 'play'} size={13} />
        </button>
        <div className={s.resultMain} data-ui={u(s.resultMain)}>
          <span className={s.resultName} title={sample.name} data-ui={u(s.resultName)}>{sample.name}</span>
          <div className={s.resultMeta} data-ui={u(s.resultMeta)}>
            <span className={s.miniTag} data-ui={u(s.miniTag)}>{sourceBadgeLabel(sample.source)}</span>
            {bpm && <span data-ui={u(s.resultMeta)}>{bpm} BPM</span>}
            {key && <span data-ui={u(s.resultMeta)}>{key}</span>}
            <span data-ui={u(s.resultMeta)}>{formatDur(sample.duration)}</span>
            {sample.extras?.category === 'loop' && <span className={s.miniTag} data-ui={u(s.miniTag)}>LOOP</span>}
          </div>
        </div>
        <div className={s.resultActions} data-ui={u(s.resultActions)}>
          {extraAction}
          <button
            type="button"
            className={s.btnSecondary}
            onClick={() => addOnlineSampleToStacks(sample)}
            disabled={inStack || project.layers.length >= MAX_STACK_LAYERS}
            title={inStack ? '已在 Stack 中' : '加入当前 Stack'}
            data-ui={u(s.btnSecondary)}
          >
            {inStack ? '已加入' : '+ 加层'}
          </button>
        </div>
      </div>
    );
  };

  // 分层计算与派生状态
  const bpmMin = Math.max(40, Math.min(300, Math.ceil(project.baseBpm * 0.8)));
  const bpmMax = Math.max(40, Math.min(300, Math.ceil(project.baseBpm * 1.2)));
  const anySolo = project.layers.some(l => l.solo);
  const cycleBeats = getProjectCycleBeats(project);
  const currentBeatIndex = ((Math.floor(engine.positionBeats) % cycleBeats) + cycleBeats) % cycleBeats;


  const channelOptions = useMemo(() => [
    { value: 'auto', label: '自动（优先可用在线渠道）' },
    { value: 'splice', label: `Splice 在线目录${avail?.spliceAccepted ? '' : '（需同意协议）'}` },
    { value: 'lotsofsounds', label: 'LotsOfSounds（免费）' },
    { value: 'freesound', label: `Freesound${avail?.freesoundConfigured ? '' : '（需 API Key）'}`, disabled: !avail?.freesoundConfigured },
    { value: 'pixabay', label: `Pixabay${avail?.pixabayConfigured ? '' : '（需 API Key）'}`, disabled: !avail?.pixabayConfigured },
  ], [avail]);

  return (
    <div className={s.page} data-testid="stacks-page" data-max-level={Object.values(engine.levels).reduce((m, v) => (v > m ? v : m), 0).toFixed(4)} data-position-beats={engine.positionBeats.toFixed(2)} data-layers-count={project.layers.length} data-load-error-count={Object.keys(engine.loadErrors).length} data-ui={u(s.page)}>
      {/* Hero */}
      <div className={s.hero} data-ui={u(s.hero)}>
        <div className={s.heroLeft} data-ui={u(s.heroLeft)}>
          <div className={s.heroIcon} data-ui={u(s.heroIcon)}>
            <LineIcon name="stack" size={24} strokeWidth={1.8} />
          </div>
          <div data-ui={u(s.heroLeft)}>
            <div className={s.heroTitleRow} data-ui={u(s.heroTitleRow)}>
              <h1 className={s.heroTitle} data-ui={u(s.heroTitle)}>Stacks 灵感叠层</h1>
              <span className={s.heroTag} data-ui={u(s.heroTag)}>面向在线采样</span>
              {dirty && (
                <span className={s.heroTag} data-ui={u(s.heroTag)}>
                  未保存<span className={s.dirtyDot} data-ui={u(s.dirtyDot)} />
                </span>
              )}
            </div>
            <p className={s.heroSub} data-ui={u(s.heroSub)}>
              从在线采样库自动挑调性、速度互相匹配的 Loop，最多叠 8 层；整套统一变速、自动转调，支持边放边逛在线库同步试听与录音叠层。
              本地离线免费导出 Stems / 原始采样 / 混音，无会员与 credits 门槛。
            </p>
          </div>
        </div>
        <div className={s.heroRight} data-ui={u(s.heroRight)}>
          <button type="button" className={s.btnSecondary} onClick={() => setSavedOpen(v => !v)} data-testid="stacks-saved-toggle" data-ui={u(s.btnSecondary)}>
            我的 Stacks ({savedProjects.length})
          </button>
          <button type="button" className={s.btnSecondary} onClick={() => fileInputRef.current?.click()} data-ui={u(s.btnSecondary)}>
            导入分享配方
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            style={{ display: 'none' }}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleImportFile(f);
              e.target.value = '';
            }}
          />
        </div>
      </div>

      {/* 可编辑工程名 */}
      <div className={s.createCard} data-ui={u(s.cardPanel, s.createCard)}>
        <div className={s.createTop} data-ui={u(s.createTop)}>
          <div className={s.segment} data-ui={u(s.segment)}>
            <button
              type="button"
              className={`${s.segmentItem} ${mode === 'style' ? s.segmentItemActive : ''}`}
              onClick={() => setMode('style')}
              data-ui={u(s.segmentItem, mode === 'style' && s.segmentItemActive)}
            >
              按风格直接生成
            </button>
            <button
              type="button"
              className={`${s.segmentItem} ${mode === 'seed' ? s.segmentItemActive : ''}`}
              onClick={() => setMode('seed')}
              data-testid="stacks-seed-tab"
              data-ui={u(s.segmentItem, mode === 'seed' && s.segmentItemActive)}
            >
              从单个 Loop 起步
            </button>
          </div>

          <div className={s.channelBar} data-ui={u(s.channelBar)}>
            <span data-ui={u(s.channelBar)}>在线渠道：</span>
            <div className={s.selectBox} data-ui={u(s.selectBox)}>
              <NiceSelect
                value={channelMode}
                options={channelOptions}
                onChange={handleChannelChange}
                aria-label="Stacks 在线渠道"
                data-testid="stacks-channel-select"
              />
            </div>
            {channelMode === 'auto' && avail && !avail.spliceAccepted && (
              <button type="button" className={s.btnAccentSoft} onClick={() => setAgreementOpen(true)} data-ui={u(s.btnAccentSoft)}>
                启用 Splice（同意协议）
              </button>
            )}
          </div>
        </div>

        {mode === 'style' ? (
          <>
            <div className={s.createRow} data-ui={u(s.createRow)}>
              <div className={s.inputShell} data-ui={u(s.inputShell)}>
                <span className={s.inputIcon} data-ui={u(s.inputIcon)}><LineIcon name="search" size={15} /></span>
                <input
                  type="text"
                  className={s.textInput}
                  value={genrePrompt}
                  onChange={(e) => setGenrePrompt(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter' && !busy) void runGenerateFromStyle(); }}
                  placeholder="描述曲风或氛围，例如 House、Amapiano、雨夜 Lofi、140 BPM 暗黑 Trap…"
                  aria-label="Stacks 风格描述"
                  data-testid="stacks-prompt-input"
                  data-ui={u(s.textInput)}
                />
              </div>
              <label className={`${s.metaNote} ${s.inlineCheckLabel}`} data-ui={u(s.metaNote, s.inlineCheckLabel)} title="官方 harmonicMode：开启时优先同调/关系调匹配，关闭时更偏向跨调音色互补">
                <input type="checkbox" checked={harmonicMode} onChange={(e) => setHarmonicMode(e.target.checked)} />
                调性优先
              </label>
              <div className={s.selectBoxSm} data-ui={u(s.selectBoxSm)}>
                <NiceSelect
                  value={layerCount}
                  options={[
                    { value: '4', label: '4 层' },
                    { value: '6', label: '6 层' },
                    { value: '8', label: '8 层（满）' },
                  ]}
                  onChange={setLayerCount}
                  aria-label="生成层数"
                />
              </div>
              <button
                type="button"
                className={s.btnPrimary}
                onClick={() => void runGenerateFromStyle()}
                disabled={Boolean(busy)}
                data-testid="stacks-generate-btn"
                data-ui={u(s.btnPrimary)}
              >
                <LineIcon name={busy === 'generate' ? 'refresh' : 'sparkles'} size={15} className={busy === 'generate' ? s.spinIcon : undefined} data-ui={u(busy === 'generate' && s.spinIcon)} />
                {busy === 'generate' ? '正在搭配…' : 'AI 生成 Stack'}
              </button>
            </div>
            <div className={s.chipRow} data-ui={u(s.chipRow)}>
              <span className={s.chipLabel} data-ui={u(s.chipLabel)}>试试风格：</span>
              {QUICK_STACK_GENRES.map(g => (
                <button key={g} type="button" className={s.chip} disabled={Boolean(busy)} onClick={() => void runGenerateFromStyle(g)} data-ui={u(s.chip)}>
                  {g}
                </button>
              ))}
            </div>
          </>
        ) : (
          <>
            <div className={s.createRow} data-ui={u(s.createRow)}>
              <div className={s.inputShell} data-ui={u(s.inputShell)}>
                <span className={s.inputIcon} data-ui={u(s.inputIcon)}><LineIcon name="search" size={15} /></span>
                <input
                  type="text"
                  className={s.textInput}
                  value={seedQuery}
                  onChange={(e) => setSeedQuery(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') void handleSeedSearch(); }}
                  placeholder="搜索一个你喜欢的 Loop，例如 warm rhodes、dark bell、drum break…"
                  aria-label="种子 Loop 搜索词"
                  data-testid="stacks-seed-search-input"
                  data-ui={u(s.textInput)}
                />
              </div>
              <button type="button" className={s.btnSecondary} onClick={() => void handleSeedSearch()} disabled={seedSearching} data-ui={u(s.btnSecondary)}>
                {seedSearching ? '搜索中…' : '搜索在线 Loop'}
              </button>
            </div>
            <div className={s.hintText} data-ui={u(s.hintText)}>
              点「以此生成整套」会锁定这个 Loop 的 BPM 与调性，围绕它自动挑选鼓组、贝斯、旋律等兼容层；也可以先点播放试听（Stack 播放中会随节拍同步）。
            </div>
            {seedResults.length > 0 && (
              <div className={s.resultList} data-testid="stacks-seed-results" data-ui={u(s.resultList)}>
                {seedResults.map(sample => renderOnlineRow(sample, (
                  <button
                    type="button"
                    className={s.btnAccentSoft}
                    disabled={Boolean(busy)}
                    onClick={() => void runSeedStack(sample)}
                    data-seed-build={sample.id}
                    data-ui={u(s.btnAccentSoft)}
                  >
                    以此生成整套
                  </button>
                )))}
              </div>
            )}
          </>
        )}
      </div>

      {/* 本地 Stacks 管理面板 */}
      {savedOpen && (
        <div className={s.savedPanel} data-ui={u(s.cardPanel, s.savedPanel)} data-testid="stacks-saved-panel">
          <div className={s.sectionHeader} data-ui={u(s.sectionHeader)}>
            <span className={s.sectionTitle} data-ui={u(s.sectionTitle)}>本地保存的 Stacks</span>
            <div className={s.sectionActions} data-ui={u(s.sectionActions)}>
              <button type="button" className={s.btnSecondary} onClick={handleNewEmptyStack} data-ui={u(s.btnSecondary)}>
                {confirmNew ? '确认新建空白 Stack' : '新建空白 Stack'}
              </button>
              <button type="button" className={s.btnAccentSoft} onClick={handleSave} data-ui={u(s.btnAccentSoft)}>保存当前</button>
            </div>
          </div>
          {savedProjects.length === 0 ? (
            <div className={s.hintText} data-ui={u(s.hintText)}>还没有保存过 Stack。做好搭配后点「保存当前」，下次随时一键载入或复制。</div>
          ) : (
            savedProjects.map(p => (
              <div key={p.id} className={`${s.savedRow} ${p.id === project.id ? s.savedRowActive : ''}`} data-ui={u(s.savedRow, p.id === project.id && s.savedRowActive)}>
                {renameId === p.id ? (
                  <div className={s.inputShell} data-ui={u(s.inputShell)}>
                    <input
                      className={s.textInput}
                      value={renameText}
                      onChange={(e) => setRenameText(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          useStacksStore.getState().renameSaved(p.id, renameText);
                          setRenameId(null);
                        }
                      }}
                      autoFocus
                    />
                  </div>
                ) : (
                  <div className={s.savedInfo} data-ui={u(s.savedInfo)}>
                    <span className={s.savedName} data-ui={u(s.savedName)}>{p.name}</span>
                    <span className={s.savedMeta} data-ui={u(s.savedMeta)}>
                      {p.bpm} BPM · {p.targetKey} · {p.layers.length} 层 · {new Date(p.updatedAt).toLocaleString('zh-CN')}
                    </span>
                  </div>
                )}
                <div className={s.sectionActions} data-ui={u(s.sectionActions)}>
                  {renameId === p.id ? (
                    <>
                      <button type="button" className={s.btnSecondary} onClick={() => { useStacksStore.getState().renameSaved(p.id, renameText); setRenameId(null); }} data-ui={u(s.btnSecondary)}>确定</button>
                      <button type="button" className={s.btnSecondary} onClick={() => setRenameId(null)} data-ui={u(s.btnSecondary)}>取消</button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        className={s.btnSecondary}
                        onClick={() => {
                          stacksEngine.stop();
                          useStacksStore.getState().loadSaved(p.id);
                          toast.success(`已载入「${p.name}」`);
                        }}
                        data-ui={u(s.btnSecondary)}
                      >
                        载入
                      </button>
                      <button type="button" className={s.btnSecondary} onClick={() => { useStacksStore.getState().duplicateSaved(p.id); toast.success('已复制 Stack'); }} data-ui={u(s.btnSecondary)}>复制</button>
                      <button type="button" className={s.btnSecondary} onClick={() => { setRenameId(p.id); setRenameText(p.name); }} data-ui={u(s.btnSecondary)}>重命名</button>
                      <button type="button" className={s.btnDangerText} onClick={() => useStacksStore.getState().deleteSaved(p.id)} data-ui={u(s.btnDangerText)}>删除</button>
                    </>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {/* Transport */}
      <div className={s.transportCard} data-ui={u(s.cardPanel, s.transportCard)} data-testid="stacks-transport">
        <div className={s.transportRow} data-ui={u(s.transportRow)}>
          <button
            type="button"
            className={s.playBtn}
            onClick={handleTogglePlay}
            aria-label={engine.playing ? '暂停 Stack' : '播放 Stack'}
            title={engine.playing ? '暂停（空格）' : '播放（空格）'}
            data-testid="stacks-play-btn"
            data-playing={String(engine.playing)}
            data-ui={u(s.playBtn)}
          >
            <LineIcon name={engine.playing ? 'pause' : 'play'} size={22} />
          </button>
          <button
            type="button"
            className={s.btnIconSm}
            onClick={() => stacksEngine.stop()}
            title="停止并回到开头"
            aria-label="停止"
            data-testid="stacks-stop-btn"
            data-ui={u(s.btnIconSm)}
          >
            <LineIcon name="xmark" size={13} />
          </button>

          <div className={s.bpmGroup} data-ui={u(s.bpmGroup)}>
            <div className={s.bpmReadout} data-ui={u(s.bpmReadout)}>
              <span className={s.bpmValue} data-testid="stacks-bpm-value" data-ui={u(s.bpmValue)}>{Math.round(project.bpm * 10) / 10}</span>
              <span className={s.bpmSub} data-ui={u(s.bpmSub)}>BPM · 基准 {project.baseBpm}</span>
            </div>
            <input
              type="range"
              className={s.bpmRange}
              min={bpmMin}
              max={bpmMax}
              step={1}
              value={project.bpm}
              onChange={(e) => useStacksStore.getState().setBpm(Number(e.target.value))}
              aria-label="Stacks BPM（±20%）"
              title={`BPM 滑块范围 ${bpmMin}–${bpmMax}（±20%）`}
              data-testid="stacks-bpm-slider"
              data-ui={u(s.bpmRange)}
            />
            <button type="button" className={s.btnIconSm} onClick={() => useStacksStore.getState().resetBpm()} title="恢复基准 BPM" data-ui={u(s.btnIconSm)}>
              <LineIcon name="refresh" size={13} />
            </button>
          </div>

          <div className={s.keyGroup} data-ui={u(s.keyGroup)} title="官方 Stacks 移调：按半音上下平移整套音高（不影响 BPM），点调名回到原始调">
            <span className={s.keyLabel} data-ui={u(s.keyLabel)}>调性</span>
            <button
              type="button"
              className={s.btnAccentSoft}
              onClick={() => useStacksStore.getState().resetKey()}
              title={`Reset to Original（原始调 ${project.baseTargetKey || project.targetKey}）`}
              data-testid="stacks-key-reset"
              data-ui={u(s.btnAccentSoft)}
            >
              {project.targetKey}
            </button>
            <button
              type="button"
              className={s.btnIconSm}
              onClick={() => useStacksStore.getState().transposeKey(-1)}
              title="整套降半音（不变速）"
              aria-label="整套降半音"
              data-ui={u(s.btnIconSm)}
            >
              −
            </button>
            <span className={s.bpmSub} style={{ minWidth: 26, textAlign: 'center' }} data-ui={u(s.bpmSub)}>
              {(project.keyTranspose || 0) > 0 ? `+${project.keyTranspose}` : (project.keyTranspose || 0)}
            </span>
            <button
              type="button"
              className={s.btnIconSm}
              onClick={() => useStacksStore.getState().transposeKey(1)}
              title="整套升半音（不变速）"
              aria-label="整套升半音"
              data-testid="stacks-key-up"
              data-ui={u(s.btnIconSm)}
            >
              +
            </button>
          </div>

          <div className={s.beatStrip} data-ui={u(s.beatStrip)} title={`循环周期 ${project.bars} 小节（4 拍 × ${project.bars}）`}>
            {Array.from({ length: cycleBeats }).map((_, i) => {
              const active = engine.playing && i === currentBeatIndex;
              const downbeat = i % 4 === 0;
              return (
                <span
                  key={i}
                  className={`${s.beatDot} ${downbeat ? s.beatDotDownbeat : ''} ${active ? s.beatDotActive : ''}`}
                  data-ui={u(s.beatDot, downbeat && s.beatDotDownbeat, active && s.beatDotActive)}
                />
              );
            })}
          </div>
        </div>

        <div className={s.transportRow} data-ui={u(s.transportRow)}>
          <div className={s.sectionActions} data-ui={u(s.sectionActions)}>
            <button type="button" className={s.btnSecondary} onClick={() => useStacksStore.getState().undo()} disabled={pastCount === 0} title="撤销 (Ctrl+Z)" data-testid="stacks-undo-btn" data-ui={u(s.btnSecondary)}>
              撤销
            </button>
            <button type="button" className={s.btnSecondary} onClick={() => useStacksStore.getState().redo()} disabled={futureCount === 0} title="重做 (Ctrl+Shift+Z)" data-testid="stacks-redo-btn" data-ui={u(s.btnSecondary)}>
              重做
            </button>
            <button type="button" className={s.btnSecondary} onClick={() => stacksEngine.setMetronome(!engine.metronome)} data-ui={u(s.btnSecondary)}>
              节拍器{engine.metronome ? '：开' : ''}
            </button>
            <label className={`${s.metaNote} ${s.inlineCheckLabel}`} data-ui={u(s.metaNote, s.inlineCheckLabel)}>
              <input
                type="checkbox"
                checked={syncEnabled}
                onChange={(e) => {
                  setSyncEnabled(e.target.checked);
                  setStacksSyncedPreviewEnabled(e.target.checked);
                }}
              />
              边放边逛同步试听
            </label>
          </div>

          <span className={s.spacer} data-ui={u(s.spacer)} />

          <div className={s.sectionActions} data-ui={u(s.sectionActions)}>
            <div className={`${s.inputShell} ${s.nameInputBox}`} data-ui={u(s.inputShell, s.nameInputBox)}>
              <input
                type="text"
                className={s.textInput}
                value={project.name}
                onChange={(e) => useStacksStore.getState().setProjectName(e.target.value)}
                aria-label="Stack 名称"
                data-ui={u(s.textInput)}
              />
            </div>
            <button type="button" className={s.btnAccentSoft} onClick={() => void runRegenerateCurrent()} disabled={Boolean(busy)} data-ui={u(s.btnAccentSoft)}>
              <LineIcon name="refresh" size={13} className={busy === 'regen' ? s.spinIcon : undefined} data-ui={u(busy === 'regen' && s.spinIcon)} />
              整套重生成
            </button>
            <button type="button" className={s.btnSecondary} onClick={handleSave} data-testid="stacks-save-btn" data-ui={u(s.btnSecondary)}>
              保存 Stack
            </button>
            <button type="button" className={s.btnSecondary} onClick={() => void handleExportRecipe()} title="导出配方 JSON 分享给别人，对方导入即可重现搭配思路" data-ui={u(s.btnSecondary)}>
              分享配方
            </button>
          </div>
        </div>

        <div className={s.nlBar} data-ui={u(s.nlBar)}>
          <div className={s.inputShell} style={{ height: 32 }} data-ui={u(s.inputShell, s.nlInputBox)}>
            <span className={s.inputIcon} data-ui={u(s.inputIcon)}><LineIcon name="sparkles" size={14} /></span>
            <input
              type="text"
              className={s.textInput}
              value={nlCmd}
              onChange={(e) => setNlCmd(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void handleNlCommand(); }}
              placeholder="像 Splice update_stack 那样改：“BPM 调到 90”、“把鼓换得更有冲击力”、“换个暖一点的贝斯”…"
              aria-label="自然语言改栈指令"
              data-testid="stacks-nl-input"
              data-ui={u(s.textInput)}
            />
          </div>
          <button type="button" className={s.btnSecondary} onClick={() => void handleNlCommand()} disabled={nlBusy || !nlCmd.trim()} data-testid="stacks-nl-btn" data-ui={u(s.btnSecondary)}>
            {nlBusy ? '改栈中…' : '智能改栈'}
          </button>
          <span className={s.hintText} data-ui={u(s.hintText)}>翻风格（保留种子 Loop）：</span>
          <div className={`${s.selectBoxSm} ${s.w180}`} data-ui={u(s.selectBoxSm, s.w180)}>
            <NiceSelect
              value={flipStyle}
              options={['House', 'Trap', 'Techno', 'Lofi', 'Drum & Bass', 'Drill', 'Afrobeat', 'Phonk', 'R&B'].map(g => ({ value: g, label: g }))}
              onChange={setFlipStyle}
              aria-label="翻成目标风格"
            />
          </div>
          <button type="button" className={s.btnSecondary} onClick={() => void handleFlipStyle()} disabled={flipBusy} data-testid="stacks-flip-btn" data-ui={u(s.btnSecondary)}>
            {flipBusy ? '翻转中…' : '保留种子翻风格'}
          </button>
        </div>
      </div>

      {(busy || busyLabel) && (
        <div className={s.noticeBar} data-ui={u(s.noticeBar)} role="status">
          <div className={s.noticeText} data-ui={u(s.noticeText)}>
            <LineIcon name="refresh" size={14} className={s.spinIcon} data-ui={u(s.spinIcon)} /> {busyLabel || '处理中…'}
          </div>
        </div>
      )}

      {avail && !avail.spliceAccepted && channelMode === 'auto' && (
        <div className={s.noticeBar} data-ui={u(s.noticeBar)}>
          <div className={s.noticeText} data-ui={u(s.noticeText)}>
            提示：Splice 在线目录自带精确 BPM、调性与 Loop 标签，是最适合 Stacks 的来源。当前正在用 LotsOfSounds 等免授权渠道；同意渠道协议后可解锁 Splice。
          </div>
          <button type="button" className={s.btnSecondary} onClick={() => setAgreementOpen(true)} data-ui={u(s.btnSecondary)}>查看并同意协议</button>
        </div>
      )}

      {/* Layers */}
      <div className={s.sectionHeader} data-ui={u(s.sectionHeader)}>
        <div className={s.sectionTitleGroup} data-ui={u(s.sectionTitleGroup)}>
          <h2 className={s.sectionTitle} data-ui={u(s.sectionTitle)}>叠层列表（{project.layers.length}/{MAX_STACK_LAYERS}）</h2>
          <span className={s.hintText} data-ui={u(s.hintText)}>
            {engine.syncedPreview
              ? `正在随 Stack 同步试听：${engine.syncedPreview.name.slice(0, 28)}…`
              : '点波形静音 · 长按独奏 · 变速与换调自动作用于整套'}
          </span>
        </div>
        <div className={s.sectionActions} data-ui={u(s.sectionActions)}>
          {engine.syncedPreview && (
            <button type="button" className={s.btnSecondary} onClick={() => stacksEngine.stopSyncedPreview()} data-ui={u(s.btnSecondary)}>
              停止同步试听
            </button>
          )}
          <button type="button" className={s.btnSecondary} onClick={() => void handleAutoAddLayer()} disabled={addAutoBusy || project.layers.length >= MAX_STACK_LAYERS} data-testid="stacks-auto-add-btn" data-ui={u(s.btnSecondary)}>
            {addAutoBusy ? '补层中…' : '自动补一层'}
          </button>
          <button type="button" className={s.btnSecondary} onClick={() => setAddOpen(v => !v)} data-ui={u(s.btnSecondary)}>
            {addOpen ? '收起搜索加层' : '从在线库加层'}
          </button>
          {onOpenOnline && (
            <button type="button" className={s.btnAccentSoft} onClick={onOpenOnline} title="保持 Stack 播放，去在线采样库边逛边试听" data-testid="stacks-browse-online-btn" data-ui={u(s.btnAccentSoft)}>
              边放边逛在线库 →
            </button>
          )}
          <div className={s.selectBoxSm} data-ui={u(s.selectBoxSm)}>
            <NiceSelect
              value={recRole}
              options={(['melody', 'bass', 'pad', 'vocal', 'perc', 'hat', 'fx'] as GroupRole[]).map(r => ({ value: r, label: STACK_ROLE_LABELS[r] }))}
              onChange={(v) => setRecRole(v as GroupRole)}
              aria-label="录音分层角色"
            />
          </div>
          <div className={`${s.selectBoxSm} ${s.w86}`} data-ui={u(s.selectBoxSm, s.w86)}>
            <NiceSelect
              value={recBars}
              options={[
                { value: '1', label: '1 小节' },
                { value: '2', label: '2 小节' },
                { value: '4', label: '4 小节' },
              ]}
              onChange={setRecBars}
              aria-label="录音小节长度"
            />
          </div>
          <button
            type="button"
            className={`${s.btnRecord} ${recording ? s.btnRecordActive : ''}`}
            onClick={() => void startRecording()}
            data-testid="stacks-record-btn"
            data-recording={String(recording)}
            data-ui={u(s.btnRecord, recording && s.btnRecordActive)}
          >
            <LineIcon name="mic" size={14} />
            {recording ? `录音中 ${recSeconds.toFixed(1)}s · 点击停止` : '录音叠一层'}
          </button>
        </div>
      </div>

      {addOpen && (
        <div className={s.addPanel} data-ui={u(s.cardPanel, s.addPanel)} data-testid="stacks-add-panel">
          <div className={s.createRow} data-ui={u(s.createRow)}>
            <div className={s.inputShell} data-ui={u(s.inputShell)}>
              <span className={s.inputIcon} data-ui={u(s.inputIcon)}><LineIcon name="search" size={15} /></span>
              <input
                type="text"
                className={s.textInput}
                value={addQuery}
                onChange={(e) => setAddQuery(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') void handleAddSearch(); }}
                placeholder="搜索在线采样加入当前 Stack，例如 bass loop / piano / clap…"
                data-testid="stacks-add-search-input"
                data-ui={u(s.textInput)}
              />
            </div>
            <button type="button" className={s.btnPrimary} onClick={() => void handleAddSearch()} disabled={addSearching} data-testid="stacks-add-search-btn" data-ui={u(s.btnPrimary)}>
              {addSearching ? '搜索中…' : '搜索'}
            </button>
          </div>
          {addResults.length > 0 && (
            <div className={s.resultList} data-ui={u(s.resultList)}>
              {addResults.map(sample => renderOnlineRow(sample))}
            </div>
          )}
        </div>
      )}

      <div className={s.layersGrid} data-testid="stacks-layers-grid" data-ui={u(s.layersGrid)}>
        {project.layers.map((layer: StackLayer) => {
          const audible = !layer.muted && (anySolo ? layer.solo : true);
          const loopBeats = getLayerLoopBeats(layer);
          const prog = ((engine.positionBeats % loopBeats) + loopBeats) % loopBeats / loopBeats;
          return (
            <StackLayerCard
              key={layer.uid}
              layer={layer}
              targetKey={project.targetKey}
              projectBpm={project.bpm}
              playing={engine.playing}
              audible={audible}
              level={engine.levels[layer.uid] || 0}
              loading={engine.loadingUids.includes(layer.uid)}
              loadError={engine.loadErrors[layer.uid]}
              loopProgress={prog}
              onSwap={() => handleSwapLayer(layer.uid)}
              onRemove={() => useStacksStore.getState().removeLayer(layer.uid)}
              onToggleMute={() => useStacksStore.getState().toggleMute(layer.uid)}
              onToggleSolo={() => useStacksStore.getState().toggleSolo(layer.uid)}
              onVolumeStart={() => useStacksStore.getState().snapshotForUndo()}
              onVolume={(v) => useStacksStore.getState().setLayerVolume(layer.uid, v)}
              onPitchDelta={(d) => useStacksStore.getState().adjustPitchOffset(layer.uid, d)}
              onToggleAutoPitch={() => useStacksStore.getState().toggleAutoPitch(layer.uid)}
            />
          );
        })}

        {Array.from({ length: MAX_STACK_LAYERS - project.layers.length }).map((_, slotIdx) => {
          const kind: StackTargetKind = emptyKinds[slotIdx] || (project.layers.length === 0 && slotIdx === 0 ? 'drums' : suggestDefaultSlotKind(project.layers, slotIdx));
          return (
            <div
              key={`empty-${slotIdx}`}
              className={s.emptySlot}
              data-testid={project.layers.length === 0 && slotIdx === 0 ? 'stacks-empty-state' : undefined}
              data-empty-slot={slotIdx}
              data-ui={u(s.emptySlot)}
            >
              <div className={s.emptyTitle} data-ui={u(s.emptyTitle)}>空层 {project.layers.length + slotIdx + 1} · 选一个乐器让 AI 补兼容 Loop</div>
              <div className={s.emptyDesc} data-ui={u(s.emptyDesc)}>
                官方空层机制：选定乐器后，AI 按当前 Stack 已有的 Loop 匹配兼容速度、调性的同类型 Loop。
              </div>
              <div className={s.slotPickRow} data-ui={u(s.slotPickRow)}>
                <div className={s.slotSelectBox} data-ui={u(s.slotSelectBox)}>
                  <NiceSelect
                    value={kind}
                    options={(['drums', 'hat', 'bass', 'melody', 'keys', 'pad', 'vocal', 'fx'] as StackTargetKind[]).map(k => ({ value: k, label: stackTargetLabel(k) }))}
                    onChange={(v) => setEmptyKinds(prev => ({ ...prev, [slotIdx]: v as StackTargetKind }))}
                    aria-label={`空层 ${slotIdx + 1} 乐器`}
                  />
                </div>
                <button
                  type="button"
                  className={s.btnAccentSoft}
                  disabled={slotFilling !== null}
                  onClick={() => void handleFillSlot(slotIdx, kind)}
                  data-ui={u(s.btnAccentSoft)}
                >
                  {slotFilling === slotIdx ? '匹配中…' : '+ AI 补这层'}
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {/* Export */}
      <div className={s.exportCard} data-ui={u(s.cardPanel, s.exportCard)} data-testid="stacks-export-panel">
        <div className={s.sectionHeader} data-ui={u(s.sectionHeader)}>
          <div className={s.sectionTitleGroup} data-ui={u(s.sectionTitleGroup)}>
            <h2 className={s.sectionTitle} data-ui={u(s.sectionTitle)}>导出到 DAW / 分享小样</h2>
            <span className={s.hintText} data-ui={u(s.hintText)}>导出前会自动先保存到本地 Stacks · 全程本地离线渲染，免费</span>
          </div>
        </div>

        <div className={s.exportGrid} data-ui={u(s.exportGrid)}>
          <div className={`${s.exportOption} ${s.exportOptionPrimary}`} data-ui={u(s.exportOption, s.exportOptionPrimary)}>
            <div className={s.exportTitle} data-ui={u(s.exportTitle)}>
              <span>1. Stems 分轨 WAV（推荐）</span>
              <span className={s.miniTag} data-ui={u(s.miniTag)}>官方推荐路线</span>
            </div>
            <p className={s.exportDesc} data-ui={u(s.exportDesc)}>
              每一层已变速到 {project.bpm} BPM、转到 {project.targetKey} 并统一小节长度，循环铺满 {project.bars} 小节，打包 ZIP 附工程参数与授权说明。
              兼容 FL Studio、Logic、Cubase、Live 等所有宿主，设好工程 BPM 拖入即对齐。
            </p>
            <button type="button" className={s.btnPrimary} onClick={() => void handleExport('stems')} disabled={Boolean(exporting)} data-testid="stacks-export-stems" data-ui={u(s.btnPrimary)}>
              {exporting === 'stems' ? '正在导出…' : '导出 Stems (.zip)'}
            </button>
          </div>

          <div className={s.exportOption} data-ui={u(s.exportOption)}>
            <div className={s.exportTitle} data-ui={u(s.exportTitle)}>2. Original 原始采样</div>
            <p className={s.exportDesc} data-ui={u(s.exportDesc)}>
              不做任何变速、转调，导出最原始的未处理 WAV（录音层导出原始录音）。适合你想在宿主里自己重新对速度和调性的场景。
            </p>
            <button type="button" className={s.btnSecondary} onClick={() => void handleExport('original')} disabled={Boolean(exporting)} data-testid="stacks-export-original" data-ui={u(s.btnSecondary)}>
              {exporting === 'original' ? '正在导出…' : '导出原始采样 (.zip)'}
            </button>
          </div>

          <div className={s.exportOption} data-ui={u(s.exportOption)}>
            <div className={s.exportTitle} data-ui={u(s.exportTitle)}>3. Stereo Mix 立体声混音</div>
            <p className={s.exportDesc} data-ui={u(s.exportDesc)}>
              按当前音量、声像与静音/独奏状态，把整套混成一条 {project.bars} 小节长的 16-bit 立体声 WAV，自带安全峰值保护，直接发小样试听。
            </p>
            <button type="button" className={s.btnSecondary} onClick={() => void handleExport('mix')} disabled={Boolean(exporting)} data-testid="stacks-export-mix" data-ui={u(s.btnSecondary)}>
              {exporting === 'mix' ? '正在渲染…' : '导出混音 (.wav)'}
            </button>
          </div>
        </div>

        {(exporting || exportLabel || lastExportPath) && (
          <div className={s.exportFooterRow} data-ui={u(s.exportFooterRow)} role="status">
            <div className={`${s.progressTrack} ${s.w180}`} data-ui={u(s.progressTrack, s.w180)}>
              <div className={s.progressFill} style={{ '--pct': `${exportPct}%` } as React.CSSProperties} data-ui={u(s.progressFill)} />
            </div>
            <span data-ui={u(s.exportFooterRow)}>{exportLabel || `进度 ${exportPct}%`}</span>
            {lastExportPath && (
              <button
                type="button"
                className={s.pathLinkBtn}
                onClick={() => window.electronAPI.send('show-item-in-folder', { filePath: lastExportPath })}
                data-ui={u(s.pathLinkBtn)}
              >
                在文件夹中显示
              </button>
            )}
          </div>
        )}

        <div className={s.hintText} data-ui={u(s.hintText)}>
          为什么不直接生成 .als / .song？ Ableton Live 与 Studio One 工程格式复杂且闭源，手写 XML 极易损坏工程；
          预对齐的 Stems 放进任何宿主（包括 Live）都比未验证的工程文件更稳。分享搭配思路可用上方「分享配方」导出 Stack JSON。
          版权提醒：Splice 预览源导出仅供个人参考，商用请替换正式授权采样；Freesound 请遵循对应 CC 条款（导出包内附逐层来源清单）。
        </div>
      </div>

      <ChannelAgreementModal
        open={agreementOpen}
        agreement={SPLICE_AGREEMENT}
        busy={agreementBusy}
        onAccept={handleAgreementAccept}
        onDecline={() => setAgreementOpen(false)}
      />
    </div>
  );
};

function suggestDefaultSlotKind(layers: StackLayer[], offset: number): StackTargetKind {
  const present = new Set<string>();
  for (const l of layers) {
    if (l.role === 'perc') present.add('drums');
    else if (l.role === 'hat') present.add('hat');
    else if (l.role === 'bass') present.add('bass');
    else if (l.role === 'melody') present.add('melody');
    else if (l.role === 'vocal') present.add('vocal');
    else if (l.role === 'fx') present.add('fx');
    else if (l.slotLabel && l.slotLabel.includes('和弦')) present.add('keys');
    else present.add('pad');
  }
  const all: StackTargetKind[] = ['drums', 'bass', 'melody', 'hat', 'keys', 'pad', 'vocal', 'fx'];
  const missing = all.filter(k => !present.has(k));
  const list = missing.length ? missing : all;
  return list[offset % list.length];
}

export default StacksPage;

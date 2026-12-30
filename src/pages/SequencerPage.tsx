import { logger } from '../utils/logger';
import { uiClassTokens } from '../utils/uiClassTokens'
import React, { useRef, useEffect, useCallback, useState, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Select, Dropdown } from 'antd';
import { CaretRightOutlined, BorderOutlined, RedoOutlined, SoundOutlined, PushpinOutlined, PushpinFilled, CustomerServiceOutlined, DownloadOutlined, ShakeOutlined, PlusOutlined, CloseOutlined, SaveOutlined, UploadOutlined } from '@ant-design/icons';
import { feedback } from '../utils/feedback';
import { useShallow } from 'zustand/react/shallow';
import { SequencerEngine } from '../components/sequencer/SequencerEngine';
import { Mixer } from '../components/mixer/Mixer';
import { SamplePickerModal, type PickedSample } from '../components/common/SamplePickerModal';
import { useSequencerStore, TrackType, StepCount, TimeSignature, Track } from '../stores/sequencerStore';
import { ipcClient } from '../services/ipcClient';
import { loadSampleAudioBuffer } from '../services/audio/sampleAudioCache';
import { WindowTitleStrip } from '../components/common/WindowTitleStrip';
import { LineIcon } from '../components/common/LineIcon';
import {
  persistLocalFileToStacksAudio,
  sendMusicBridge,
  registerMusicBridgeHandler,
  stripAudioExt,
  inferGroupRoleFromLabel,
  type AssignSamplePayload,
  type PadToSequencerPayload,
} from '../services/musicBridge';
import s from '../styles/pages/sequencer-page.module.css';
import sInline from './SequencerPage.module.css';

const TRACK_PALETTE = ['#FF5A3C', '#FFB020', '#2DD4BF', '#38BDF8', '#818CF8', '#C084FC', '#F472B6', '#34D399', '#E5D549', '#FB7185'];

/** Loop waveform canvas — redraws whenever the underlying filePath changes. */
function LoopWaveform({ trackId, filePath, engineRef, isPlaying, accentColor }: {
  trackId: string;
  filePath: string;
  engineRef: React.MutableRefObject<SequencerEngine | null>;
  isPlaying: boolean;
  accentColor: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [waveformData, setWaveformData] = useState<Float32Array | null>(null);

  useEffect(() => {
    let cancelled = false;
    setWaveformData(null);
    const start = performance.now();
    const tryExtract = () => {
      if (cancelled) return;
      const engine = engineRef.current;
      const buffer = engine && engine.hasBufferForPath(trackId, filePath) ? engine.getBuffer(trackId) : null;
      if (buffer) {
        const rawData = buffer.getChannelData(0);
        const N = 256;
        const block = Math.max(1, Math.floor(rawData.length / N));
        const wf = new Float32Array(N);
        for (let i = 0; i < N; i++) {
          let peak = 0;
          const end = Math.min(rawData.length, (i + 1) * block);
          for (let j = i * block; j < end; j += 2) {
            const v = Math.abs(rawData[j]);
            if (v > peak) peak = v;
          }
          wf[i] = peak;
        }
        setWaveformData(wf);
        return;
      }
      // Bounded polling: give up after 8s instead of running a 200ms interval forever.
      if (performance.now() - start < 8000) setTimeout(tryExtract, 150);
    };
    const timer = setTimeout(tryExtract, 20);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [trackId, filePath, engineRef]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !waveformData) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    canvas.width = Math.max(1, Math.round(rect.width * dpr));
    canvas.height = Math.max(1, Math.round(rect.height * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const w = rect.width, h = rect.height, mid = h / 2;
    ctx.clearRect(0, 0, w, h);
    const barW = w / waveformData.length;
    ctx.fillStyle = isPlaying ? accentColor : 'rgba(255,255,255,0.3)';
    for (let i = 0; i < waveformData.length; i++) {
      const barH = Math.min(waveformData[i] * 3, 1) * mid * 0.85;
      ctx.fillRect(i * barW, mid - barH, Math.max(barW - 0.5, 0.5), Math.max(1, barH * 2));
    }
  }, [waveformData, isPlaying, accentColor]);

  return <canvas ref={canvasRef} className={`${s.loopWaveformCanvas} ${sInline.c1}`}  data-ui={uiClassTokens([s, sInline], (`${s.loopWaveformCanvas} ${sInline.c1}`))}/>;
}

// Memoized step cell: only cells whose active/current state actually changed re-render
// on step ticks (~2 cells per tick instead of hundreds of buttons + whole page).
const StepCell = React.memo(function StepCell(props: {
  trackId: string;
  stepIndex: number;
  trackName: string;
  span: number;
  isActive: boolean;
  isCurrent: boolean;
  isBeatStart: boolean;
  beatParity: boolean;
  onPaintDown: (trackId: string, stepIndex: number, currentActive: boolean) => void;
  onPaintEnter: (trackId: string, stepIndex: number) => void;
  onKeyboardToggle: (trackId: string, stepIndex: number) => void;
}) {
  const { trackId, stepIndex, trackName, span, isActive, isCurrent, isBeatStart, onPaintDown, onPaintEnter, onKeyboardToggle } = props;
  return (
    <button
      type="button"
      className={`${s.stepButton} ${isActive ? s.stepButtonActive : ''} ${isCurrent ? s.stepButtonCurrent : ''} ${isBeatStart ? s.stepButtonBeat : ''}`}
      style={{ gridColumn: `span ${span}` }}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        onPaintDown(trackId, stepIndex, isActive);
      }}
      onPointerEnter={(e) => {
        if ((e.buttons & 1) === 0) return;
        onPaintEnter(trackId, stepIndex);
      }}
      onClick={(e) => {
        if (e.detail === 0) onKeyboardToggle(trackId, stepIndex);
      }}
      aria-label={`${trackName} step ${stepIndex + 1}`}
      aria-pressed={isActive}
     data-ui={uiClassTokens([s, sInline], (`${s.stepButton} ${isActive ? s.stepButtonActive : ''} ${isCurrent ? s.stepButtonCurrent : ''} ${isBeatStart ? s.stepButtonBeat : ''}`))}/>
  );
});

/** 轨道左侧标签列独立 memo：播放时 currentStep 高频跳动不再触发 antd Select 等重组件重渲染 */
const TrackLabelCell = React.memo(function TrackLabelCell(props: {
  trackId: string;
  name: string;
  sampleName?: string;
  type: TrackType;
  stepCount: StepCount;
  stepCountTitle: string;
  removeTitle: string;
  onSelect: (trackId: string) => void;
  onStepCountChange: (trackId: string, count: StepCount) => void;
  onRemove: (trackId: string) => void;
}) {
  const { trackId, name, sampleName, type, stepCount, stepCountTitle, removeTitle, onSelect, onStepCountChange, onRemove } = props;
  return (
    <div className={s.trackInfo} data-ui={uiClassTokens([s], (s.trackInfo))}>
      <button
        type="button"
        className={`${s.trackNameBtn} track-sel-btn`}
        onClick={() => onSelect(trackId)}
        title={`${sampleName || '点击选择音色'} · 点击更换音色`}
       data-ui={uiClassTokens([s], (`${s.trackNameBtn} track-sel-btn`))}>
        <span className="track-sel-title">
          <CustomerServiceOutlined className="track-sel-icon" />
          <span className="track-sel-name">{name}</span>
        </span>
        <span className={`track-sel-sub ${sampleName ? '' : 'track-sel-sub--empty'}`} data-ui={uiClassTokens([s], (`track-sel-sub ${sampleName ? '' : 'track-sel-sub--empty'}`))}>
          {sampleName || '点击选音色'}
        </span>
      </button>
      {type !== 'loop' ? (
        <Select
          value={stepCount}
          onChange={(v) => onStepCountChange(trackId, v as StepCount)}
          options={[
            { value: 8, label: '8' },
            { value: 16, label: '16' },
            { value: 32, label: '32' },
          ]}
          size="small"
          className={s.trackStepSelect}
          data-ui="trackStepSelect"
          title={stepCountTitle}
        />
      ) : (
        <span className={s.trackLoopTag} data-ui={uiClassTokens([s], (s.trackLoopTag))}>LOOP</span>
      )}
      <button
        type="button"
        className={s.removeTrackBtn}
        onClick={() => onRemove(trackId)}
        title={removeTitle}
       data-ui={uiClassTokens([s], (s.removeTrackBtn))}>
        <CloseOutlined />
      </button>
    </div>
  );
});

const MemoMixer = React.memo(Mixer);
const BASE_GRID_COLS = 32;

// 16 分音符位置高亮映射（与引擎 totalSteps 对应）
function getTotalStepsForTimeSig(ts: TimeSignature): number {
  return ts === '3/4' || ts === '6/8' ? 24 : 32;
}

const SequencerPage: React.FC = () => {
  const { t } = useTranslation();
  const engineRef = useRef<SequencerEngine | null>(null);
  const tracksRef = useRef<Track[]>([]);

  const {
    tracks, bpm, swing, masterVolume, isPlaying, currentStep, timeSignature,
    toggleStep, setStep, setTrackVelocity, setTrackSample, setTrackPan, setTrackPitch,
    setTrackDelaySend, setTrackReverbSend, setTrackStepCount, setTimeSignature,
    addTrack, removeTrack, setBpm, setSwing, setMasterVolume, setIsPlaying, setCurrentStep,
    resetPattern, randomizePattern, exportPattern, importPattern,
    mixerVisible, setMixerVisible, delayTime, delayFeedback, delayMix, reverbMix,
    setDelayTime, setDelayFeedback, setDelayMix, setReverbMix,
    setTrackMuted, setTrackSolo,
  } = useSequencerStore(useShallow((st) => ({
    tracks: st.tracks,
    bpm: st.bpm,
    swing: st.swing,
    masterVolume: st.masterVolume,
    isPlaying: st.isPlaying,
    currentStep: st.currentStep,
    timeSignature: st.timeSignature,
    toggleStep: st.toggleStep,
    setStep: st.setStep,
    setTrackVelocity: st.setTrackVelocity,
    setTrackSample: st.setTrackSample,
    setTrackPan: st.setTrackPan,
    setTrackPitch: st.setTrackPitch,
    setTrackDelaySend: st.setTrackDelaySend,
    setTrackReverbSend: st.setTrackReverbSend,
    setTrackStepCount: st.setTrackStepCount,
    setTimeSignature: st.setTimeSignature,
    addTrack: st.addTrack,
    removeTrack: st.removeTrack,
    setBpm: st.setBpm,
    setSwing: st.setSwing,
    setMasterVolume: st.setMasterVolume,
    setIsPlaying: st.setIsPlaying,
    setCurrentStep: st.setCurrentStep,
    resetPattern: st.resetPattern,
    randomizePattern: st.randomizePattern,
    exportPattern: st.exportPattern,
    importPattern: st.importPattern,
    mixerVisible: st.mixerVisible,
    setMixerVisible: st.setMixerVisible,
    delayTime: st.delayTime,
    delayFeedback: st.delayFeedback,
    delayMix: st.delayMix,
    reverbMix: st.reverbMix,
    setDelayTime: st.setDelayTime,
    setDelayFeedback: st.setDelayFeedback,
    setDelayMix: st.setDelayMix,
    setReverbMix: st.setReverbMix,
    setTrackMuted: st.setTrackMuted,
    setTrackSolo: st.setTrackSolo,
  })));
  tracksRef.current = tracks;

  const [isPinned, setIsPinned] = useState(false);
  const [selectingTrackId, setSelectingTrackId] = useState<string | null>(null);
  const [showAddTrack, setShowAddTrack] = useState(false);
  const [newTrackName, setNewTrackName] = useState('');
  const [newTrackType, setNewTrackType] = useState<TrackType>('drum');
  const [bpmDraft, setBpmDraft] = useState(String(bpm));
  useEffect(() => { setBpmDraft(String(bpm)); }, [bpm]);

  // 初始化音频引擎（只挂载一次）
  useEffect(() => {
    const engine = new SequencerEngine();
    engineRef.current = engine;
    void (async () => {
      await engine.initialize();
      engine.setOnStep((step) => setCurrentStep(step));
    })();
    return () => {
      engine.dispose();
      engineRef.current = null;
    };
  }, [setCurrentStep]);

  useEffect(() => { engineRef.current?.setBpm(bpm); }, [bpm]);
  useEffect(() => { engineRef.current?.setSwing(swing); }, [swing]);
  useEffect(() => { engineRef.current?.setTimeSignature(timeSignature); }, [timeSignature]);
  useEffect(() => { engineRef.current?.setMasterVolume(masterVolume); }, [masterVolume]);

  // 仅在 (trackId, filePath) 映射变化时并行加载缺失 buffer —— 点格子 / 推子 / BPM 调整不会重复跑加载循环
  const trackSourceKey = useMemo(() => tracks.map(t => `${t.id}=${t.filePath || ''}`).join('|'), [tracks]);

  useEffect(() => {
    let cancelled = false;
    const loadBuffers = async () => {
      const engine = engineRef.current;
      if (!engine) return;
      engine.pruneUnusedBuffers(new Set(tracksRef.current.map(t => t.id)));
      const missing = tracksRef.current.filter(t => t.filePath && !engine.hasBufferForPath(t.id, t.filePath));
      if (missing.length === 0) return;
      await Promise.all(missing.map(async (track) => {
        const pathAtStart = track.filePath!;
        try {
          const audioBuffer = await loadSampleAudioBuffer(pathAtStart);
          if (cancelled) return;
          const latestTrack = tracksRef.current.find((t) => t.id === track.id);
          if (latestTrack && latestTrack.filePath === pathAtStart) {
            engine.loadBuffer(track.id, audioBuffer, pathAtStart);
          }
        } catch (err) {
          if (!cancelled) logger.warn('[SequencerPage] Failed to load sample:', pathAtStart, (err as Error)?.message);
        }
      }));
      if (!cancelled) engine.syncLoops(useSequencerStore.getState().tracks);
    };
    void loadBuffers();
    return () => { cancelled = true; };
  }, [trackSourceKey]);

  // 播放期间同步鼓轨道参数与 loop 轨道状态（新选音色 / 换音色 / 调 pitch 立即生效）
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.updateTracks(tracks);
    engine.syncLoops(tracks);
  }, [tracks, isPlaying]);

  useEffect(() => {
    engineRef.current?.syncMixer(
      tracks.map(t => ({
        id: t.id,
        volume: t.velocity,
        pan: t.pan,
        delaySend: t.delaySend,
        reverbSend: t.reverbSend,
        muted: t.muted,
        solo: t.solo,
      })),
      masterVolume,
      { delayTime, delayFeedback, delayMix, reverbMix },
    );
  }, [tracks, masterVolume, delayTime, delayFeedback, delayMix, reverbMix]);

  // 移除已删除轨道的 buffer / loop
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    // Engine cleans up missing tracks lazily via syncLoops; drum one-shots end naturally.
  }, [tracks]);

  const stopPlayback = useCallback(() => {
    engineRef.current?.stop();
    setIsPlaying(false);
    setCurrentStep(-1);
  }, [setIsPlaying, setCurrentStep]);

  const handlePlay = useCallback(() => {
    if (isPlaying) {
      stopPlayback();
    } else {
      engineRef.current?.play(tracks);
      setIsPlaying(true);
    }
  }, [isPlaying, tracks, setIsPlaying, stopPlayback]);

  // Drag painting: idempotent setStep using target value (never toggles matching cells).
  const paintStrokeRef = useRef<{ active: boolean; value: boolean; seen: Set<string> }>({ active: false, value: false, seen: new Set() });
  useEffect(() => {
    const stop = () => { paintStrokeRef.current.active = false; paintStrokeRef.current.seen.clear(); };
    window.addEventListener('pointerup', stop);
    window.addEventListener('blur', stop);
    return () => { window.removeEventListener('pointerup', stop); window.removeEventListener('blur', stop); };
  }, []);

  const auditionTrack = useCallback((trackId: string) => {
    const engine = engineRef.current;
    const track = tracksRef.current.find((t) => t.id === trackId);
    if (!engine || !track) return;
    engine.previewTrack(track);
  }, []);

  const handlePaintDown = useCallback((trackId: string, stepIndex: number, currentActive: boolean) => {
    const next = !currentActive;
    paintStrokeRef.current = { active: true, value: next, seen: new Set([`${trackId}:${stepIndex}`]) };
    setStep(trackId, stepIndex, next);
    if (next) auditionTrack(trackId);
  }, [setStep, auditionTrack]);

  const handlePaintEnter = useCallback((trackId: string, stepIndex: number) => {
    const stroke = paintStrokeRef.current;
    if (!stroke.active) return;
    const key = `${trackId}:${stepIndex}`;
    if (stroke.seen.has(key)) return;
    stroke.seen.add(key);
    const track = tracksRef.current.find((t) => t.id === trackId);
    if (!track || stepIndex < 0 || stepIndex >= track.steps.length) return;
    if (track.steps[stepIndex] === stroke.value) return;
    setStep(trackId, stepIndex, stroke.value);
    if (stroke.value) auditionTrack(trackId);
  }, [setStep, auditionTrack]);

  const handleKeyboardToggle = useCallback((trackId: string, stepIndex: number) => {
    const track = tracksRef.current.find((t) => t.id === trackId);
    const wasActive = Boolean(track?.steps[stepIndex]);
    toggleStep(trackId, stepIndex);
    if (!wasActive) auditionTrack(trackId);
  }, [toggleStep, auditionTrack]);

  const handleTrackDrop = useCallback(async (trackId: string, filePath: string, fileName: string) => {
    const engine = engineRef.current;
    if (!engine) return;
    const displayName = fileName.replace(/\.[^.]+$/, '');
    setTrackSample(trackId, 0, filePath, displayName);
    try {
      const audioBuffer = await loadSampleAudioBuffer(filePath);
      const latest = useSequencerStore.getState().tracks.find(t => t.id === trackId);
      if (!latest || latest.filePath !== filePath) return;
      engine.loadBuffer(trackId, audioBuffer, filePath);
      engine.syncLoops(useSequencerStore.getState().tracks);
    } catch (err) {
      feedback.toast.error('无法加载拖入的音频', { description: `${fileName}: ${(err as Error)?.message?.slice(0, 80) ?? ''}` });
    }
  }, [setTrackSample]);

  const handlePickerSelect = useCallback(async (sample: PickedSample) => {
    if (!selectingTrackId) return false;
    const trackId = selectingTrackId;
    const engine = engineRef.current;
    if (!engine) return false;
    const displayName = sample.fileName.replace(/\.[^.]+$/, '');
    // 先绑定 store 再读共享缓存：试听过的采样瞬间命中，且连选时旧异步不会覆盖新选择
    setTrackSample(trackId, sample.id, sample.filePath, displayName);
    try {
      const audioBuffer = await loadSampleAudioBuffer(sample.filePath);
      const latest = useSequencerStore.getState().tracks.find(t => t.id === trackId);
      if (!latest || latest.filePath !== sample.filePath) return false;
      engine.loadBuffer(trackId, audioBuffer, sample.filePath);
      engine.syncLoops(useSequencerStore.getState().tracks);
      if (latest.type !== 'loop') engine.previewTrack(latest);
      return true;
    } catch (err) {
      feedback.toast.error('加载音色失败', { description: (err as Error)?.message?.slice(0, 120) });
      return false;
    }
  }, [selectingTrackId, setTrackSample]);

  const handleExportMidi = useCallback(async () => {
    try {
      const result = await ipcClient.exportSequencerMidi(tracks, bpm, timeSignature);
      if (result?.filePath) feedback.toast.success(`MIDI 已导出：${result.filePath}`);
      else feedback.toast.info('已取消导出');
    } catch (err) {
      feedback.toast.error('导出 MIDI 失败', { description: (err as Error)?.message?.slice(0, 120) });
    }
  }, [tracks, bpm, timeSignature]);

  const handleSavePattern = useCallback(async () => {
    try {
      await ipcClient.saveSequencerPattern(exportPattern());
      feedback.toast.success('Pattern 已保存');
    } catch (err) {
      feedback.toast.error('保存失败', { description: (err as Error)?.message?.slice(0, 120) });
    }
  }, [exportPattern]);

  const handleLoadPattern = useCallback(async () => {
    try {
      const result = await ipcClient.loadSequencerPattern();
      if (!result?.patternJson) return;
      const ok = importPattern(result.patternJson);
      if (ok) feedback.toast.success('Pattern 已加载');
      else feedback.toast.error('Pattern 文件格式无效');
    } catch (err) {
      feedback.toast.error('加载失败', { description: (err as Error)?.message?.slice(0, 120) });
    }
  }, [importPattern]);

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  }, []);

  const handleDrop = useCallback((e: React.DragEvent, trackId: string) => {
    e.preventDefault();
    let filePath = e.dataTransfer.getData('text/x-file-path');
    if (!filePath && e.dataTransfer.files.length > 0) {
      const file = e.dataTransfer.files[0];
      if (file.type.startsWith('audio/') || /\.(wav|mp3|flac|aiff|ogg|m4a)$/i.test(file.name)) {
        filePath = window.electronAPI.getPathForFile(file);
      }
    }
    if (filePath) {
      const fileName = filePath.split(/[\\/]/).pop() || 'Unknown';
      void handleTrackDrop(trackId, filePath, fileName);
    }
  }, [handleTrackDrop]);

  const handleAddTrack = useCallback(() => {
    if (!newTrackName.trim()) return;
    addTrack(newTrackName.trim(), newTrackType);
    setNewTrackName('');
    setShowAddTrack(false);
  }, [newTrackName, newTrackType, addTrack]);

  const handleSelectTrack = useCallback((trackId: string) => setSelectingTrackId(trackId), []);
  const handleStepCountChange = useCallback((trackId: string, count: StepCount) => setTrackStepCount(trackId, count), [setTrackStepCount]);
  const handleRemoveTrackById = useCallback((trackId: string) => removeTrack(trackId), [removeTrack]);

  // ── 四方联动：步进音序器 → 鼓垫 / Stacks，接收来自其他模块的音色与节奏 ──────────

  const handleSendToPad = useCallback(async () => {
    const st = useSequencerStore.getState();
    const drumTracks = st.tracks.filter(t => t.type === 'drum').slice(0, 9);
    if (drumTracks.length === 0) {
      feedback.toast.info('当前没有鼓组轨道可发送到鼓垫');
      return;
    }
    const ok = await sendMusicBridge('pad', 'loadSeqPatternToPad', {
      bpm: st.bpm,
      tracks: drumTracks.map(t => ({
        id: t.id,
        name: t.name,
        filePath: t.filePath,
        sampleName: t.sampleName,
        sampleId: t.sampleId,
        velocity: t.velocity,
        pan: t.pan,
        pitch: t.pitch,
        steps: [...t.steps],
        stepCount: t.stepCount,
      })),
    });
    if (ok) feedback.toast.success('已发送到鼓垫', { description: '前 9 条鼓轨的音色与节奏已同步到鼓垫窗口' });
    else feedback.toast.error('发送失败，请重试');
  }, []);

  const handleSendToStacks = useCallback(async (mode: 'new' | 'merge') => {
    const st = useSequencerStore.getState();
    const candidates = st.tracks.filter(t => t.type === 'drum' && t.filePath && !t.muted && t.steps.some(Boolean)).slice(0, 8);
    if (candidates.length === 0) {
      feedback.toast.info('请先在鼓轨道上绑定音色并点亮几个步进格', { description: '没有检测到可发送的节奏步进' });
      return;
    }
    const toastId = feedback.toast.loading('正在把音序器节奏发送到 Stacks…');
    try {
      const results = await Promise.all(candidates.map(async (t) => {
        try {
          const stackFilePath = await persistLocalFileToStacksAudio(t.filePath!, t.sampleName || t.name);
          return {
            key: t.id,
            name: t.name,
            sampleName: t.sampleName || stripAudioExt(t.filePath!),
            filePath: stackFilePath,
            stepCount: t.stepCount,
            steps: [...t.steps],
            velocity: t.velocity,
            pan: t.pan,
            pitch: t.pitch,
          };
        } catch {
          return null;
        }
      }));
      const built = results.filter((r): r is NonNullable<typeof r> => r !== null);
      if (built.length === 0) throw new Error('轨道音频读取失败，请检查采样文件是否存在');
      const ok = await sendMusicBridge('main', 'importPatternToStacks', {
        name: `音序器节奏 · ${st.bpm} BPM`,
        bpm: st.bpm,
        sourceLabel: '步进音序器',
        mode,
        tracks: built,
      });
      if (ok) {
        feedback.toast.success(mode === 'new' ? '已发送到 Stacks（新建并播放）' : '已叠加到当前 Stacks', {
          id: toastId,
          description: '可在 Stacks 灵感叠层中继续编鼓、叠 Loop',
        });
      } else {
        feedback.toast.error('发送到 Stacks 失败', { id: toastId });
      }
    } catch (err) {
      feedback.toast.error('发送到 Stacks 失败', { id: toastId, description: (err as Error)?.message?.slice(0, 120) });
    }
  }, []);

  useEffect(() => {
    return registerMusicBridgeHandler('sequencer', async (action, payload) => {
      let engine = engineRef.current;
      if (!engine) return;
      if (!engine.getContext()) {
        await engine.initialize();
        engine = engineRef.current;
        if (!engine) return;
      }

      if (action === 'assignSample') {
        const p = payload as AssignSamplePayload;
        if (!p?.filePath) return;
        const curTracks = useSequencerStore.getState().tracks;
        const hint = (p.roleHint || inferGroupRoleFromLabel(p.sampleName || p.filePath)).toLowerCase();
        const target =
          (p.trackId && curTracks.find(t => t.id === p.trackId)) ||
          (hint && curTracks.find(t => t.type === 'drum' && t.name.toLowerCase().includes(hint))) ||
          curTracks.find(t => t.type === 'drum' && !t.filePath) ||
          curTracks[0];
        if (!target) return;
        const name = p.sampleName || stripAudioExt(p.filePath);
        setTrackSample(target.id, p.sampleId || 0, p.filePath, name);
        try {
          const buf = await loadSampleAudioBuffer(p.filePath);
          const latest = useSequencerStore.getState().tracks.find(t => t.id === target.id);
          if (!latest || latest.filePath !== p.filePath) return;
          engine.loadBuffer(target.id, buf, p.filePath);
          engine.previewTrack(latest);
          feedback.toast.success(`已载入轨道 ${latest.name}：${name}`);
        } catch (err) {
          feedback.toast.error(`音色加载失败：${(err as Error)?.message?.slice(0, 80) || ''}`);
        }
        return;
      }

      if (action === 'loadPadPatternToSeq') {
        const p = payload as PadToSequencerPayload;
        if (!p || !Array.isArray(p.pads)) return;
        const rawSteps = p.steps || 16;
        const stepCount: StepCount = rawSteps === 8 || rawSteps === 32 ? rawSteps : 16;
        const nextTracks: Track[] = p.pads.slice(0, 10).map((pad, idx) => {
          const srcArr = p.tracks?.[pad.id] || [];
          return {
            id: `pad-seq-${idx}-${pad.id}`,
            name: pad.name,
            sampleName: pad.sampleName || (pad.filePath ? stripAudioExt(pad.filePath) : undefined),
            type: 'drum',
            stepCount,
            steps: Array.from({ length: stepCount }, (_, j) => Boolean(srcArr[j]?.active)),
            velocity: Math.min(1, Math.max(0.1, pad.volume || 0.8)),
            pan: pad.pan || 0,
            pitch: pad.pitch || 0,
            delaySend: 0,
            reverbSend: 0,
            sampleId: pad.sampleId,
            filePath: pad.filePath,
          };
        });
        useSequencerStore.getState().setBpm(Math.min(250, Math.max(40, Math.round(p.bpm || 120))));
        useSequencerStore.getState().setTracks(nextTracks);
        feedback.toast.success('已从鼓垫载入音色与节奏', { description: '点击播放即可试听' });
      }
    });
  }, [setTrackSample]);

  const selectingTrack = useMemo(
    () => tracks.find((t) => t.id === selectingTrackId) ?? null,
    [tracks, selectingTrackId],
  );

  const totalSteps = getTotalStepsForTimeSig(timeSignature);
  const groupSize = Math.max(1, Math.round(totalSteps / (Number(timeSignature.split('/')[0]) || 4)));

  const mixerChannels = useMemo(() => tracks.map((track) => ({
    id: track.id,
    name: track.sampleName ? `${track.name} · ${track.sampleName}` : track.name,
    volume: track.velocity,
    pan: track.pan,
    pitch: track.pitch,
    delaySend: track.delaySend,
    reverbSend: track.reverbSend,
    muted: track.muted,
    solo: track.solo,
  })), [tracks]);

  const mixerEffects = useMemo(() => ({ delayTime, delayFeedback, delayMix, reverbMix }), [delayTime, delayFeedback, delayMix, reverbMix]);
  const mixerCallbacks = useMemo(() => ({
    onVolumeChange: (id: string, volume: number) => setTrackVelocity(id, volume),
    onPanChange: setTrackPan,
    onPitchChange: setTrackPitch,
    onDelaySendChange: setTrackDelaySend,
    onReverbSendChange: setTrackReverbSend,
    onMuteToggle: (id: string) => {
      const t = useSequencerStore.getState().tracks.find(x => x.id === id);
      if (t) setTrackMuted(id, !t.muted);
    },
    onSoloToggle: (id: string) => {
      const t = useSequencerStore.getState().tracks.find(x => x.id === id);
      if (t) setTrackSolo(id, !t.solo);
    },
  }), [setTrackVelocity, setTrackPan, setTrackPitch, setTrackDelaySend, setTrackReverbSend, setTrackMuted, setTrackSolo]);
  const handleEffectChange = useCallback((key: string, value: number) => {
    switch (key) {
      case 'delayTime': setDelayTime(value); break;
      case 'delayFeedback': setDelayFeedback(value); break;
      case 'delayMix': setDelayMix(value); break;
      case 'reverbMix': setReverbMix(value); break;
    }
  }, [setDelayTime, setDelayFeedback, setDelayMix, setReverbMix]);
  const handleToggleMixer = useCallback(() => setMixerVisible(!useSequencerStore.getState().mixerVisible), [setMixerVisible]);
  const getMixerLevels = useCallback(() => engineRef.current?.getLevels() || {}, []);

  return (
    <div className={`${s.pageShell} ui-sequencer`} data-ui={uiClassTokens([s, sInline], (`${s.pageShell} ui-sequencer`))}>
      <WindowTitleStrip title={t('sequencer.title')} />
      <div className={s.container} data-ui={uiClassTokens([s, sInline], (s.container))}>
      {/* Header */}
      <div className={s.header} data-ui={uiClassTokens([s, sInline], (s.header))}>
        <div className={s.headerLeft} data-ui={uiClassTokens([s, sInline], (s.headerLeft))}>
          <h1 className={s.title} data-ui={uiClassTokens([s, sInline], (s.title))}>{t('sequencer.title')}</h1>
          <p className={s.subtitle} data-ui={uiClassTokens([s, sInline], (s.subtitle))}>{t('sequencer.subtitle')}</p>
        </div>
        <div className={s.headerActions} data-ui={uiClassTokens([s, sInline], (s.headerActions))}>
          <button onClick={handleSavePattern} className={s.headerBtn} title={t('sequencer.savePattern')} data-ui={uiClassTokens([s, sInline], (s.headerBtn))}>
            <SaveOutlined />
            <span>{t('sequencer.savePattern')}</span>
          </button>
          <button onClick={handleLoadPattern} className={s.headerBtn} title={t('sequencer.loadPattern')} data-ui={uiClassTokens([s, sInline], (s.headerBtn))}>
            <UploadOutlined />
            <span>{t('sequencer.loadPattern')}</span>
          </button>
          <button onClick={handleExportMidi} className={s.headerBtn} title={t('sequencer.exportMidi')} data-ui={uiClassTokens([s, sInline], (s.headerBtn))}>
            <DownloadOutlined />
            <span>{t('sequencer.exportMidi')}</span>
          </button>
          <button onClick={randomizePattern} className={s.headerBtn} title={t('sequencer.randomize')} data-ui={uiClassTokens([s, sInline], (s.headerBtn))}>
            <ShakeOutlined />
            <span>{t('sequencer.randomize')}</span>
          </button>
          <button onClick={resetPattern} className={s.headerBtn} title={t('sequencer.reset')} data-ui={uiClassTokens([s, sInline], (s.headerBtn))}>
            <RedoOutlined />
            <span>{t('sequencer.reset')}</span>
          </button>
          <button
            type="button"
            onClick={() => void handleSendToPad()}
            className={s.headerBtn}
            title="将鼓轨音色与节奏发送到鼓垫"
            data-testid="seq-send-to-pad"
            data-ui={uiClassTokens([s, sInline], s.headerBtn)}
          >
            <LineIcon name="grid" size={13} />
            <span>到鼓垫</span>
          </button>
          <Dropdown
            trigger={['click']}
            placement="bottomRight"
            menu={{
              items: [
                { key: 'new', icon: <LineIcon name="sparkles" size={13} />, label: '新建 Stack 并播放（同步当前 BPM）' },
                { key: 'merge', icon: <LineIcon name="plus" size={13} />, label: '叠加到当前 Stacks（贴合当前律动）' },
              ],
              onClick: ({ key }) => { void handleSendToStacks(key === 'merge' ? 'merge' : 'new'); },
            }}
          >
            <button type="button" className={s.headerBtn} title="把步进音序器自编鼓点节奏发送到 Stacks 灵感叠层" data-testid="seq-send-to-stacks" data-ui={uiClassTokens([s, sInline], s.headerBtn)}>
              <LineIcon name="stack" size={13} />
              <span>到 Stacks</span>
            </button>
          </Dropdown>
          <button
            onClick={async () => {
              const newState = !isPinned;
              setIsPinned(newState);
              await window.electronAPI.setAlwaysOnTop(newState);
            }}
            className={`${s.headerBtn} ${isPinned ? s.headerBtnActive : ''}`}
            title={isPinned ? t('sequencer.unpin') : t('sequencer.pin')}
           data-ui={uiClassTokens([s, sInline], (`${s.headerBtn} ${isPinned ? s.headerBtnActive : ''}`))}>
            {isPinned ? <PushpinFilled /> : <PushpinOutlined />}
          </button>
        </div>
      </div>

      {/* Controls */}
      <div className={s.controls} data-ui={uiClassTokens([s, sInline], (s.controls))}>
        <button
          onClick={handlePlay}
          className={`${s.playBtn} ${isPlaying ? s.playBtnActive : ''}`}
         data-ui={uiClassTokens([s, sInline], (`${s.playBtn} ${isPlaying ? s.playBtnActive : ''}`))}>
          {isPlaying ? <BorderOutlined /> : <CaretRightOutlined className={sInline.c2} />}
          <span>{isPlaying ? t('sequencer.stop') : t('sequencer.play')}</span>
        </button>

        <div className={s.controlGroup} data-ui={uiClassTokens([s, sInline], (s.controlGroup))}>
          <span className={s.controlLabel} data-ui={uiClassTokens([s, sInline], (s.controlLabel))}>BPM</span>
          <input
            type="number"
            min={40}
            max={250}
            value={bpmDraft}
            onChange={(e) => {
              setBpmDraft(e.target.value);
              const n = Number(e.target.value);
              if (Number.isFinite(n) && n >= 40 && n <= 250) setBpm(Math.round(n));
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                e.currentTarget.blur();
              }
            }}
            onBlur={(e) => {
              const n = Number(e.target.value);
              if (Number.isFinite(n) && n >= 40 && n <= 250) setBpm(Math.round(n));
              else setBpmDraft(String(bpm));
            }}
            className={s.bpmInput}
           data-ui={uiClassTokens([s, sInline], (s.bpmInput))}/>
        </div>

        <div className={s.controlGroup} data-ui={uiClassTokens([s, sInline], (s.controlGroup))}>
          <span className={s.controlLabel} data-ui={uiClassTokens([s, sInline], (s.controlLabel))}>{t('sequencer.timeSignature')}</span>
          <Select
            value={timeSignature}
            onChange={(v) => setTimeSignature(v as TimeSignature)}
            options={[
              { value: '3/4', label: '3/4' },
              { value: '4/4', label: '4/4' },
              { value: '6/8', label: '6/8' },
            ]}
            size="small"
            style={{ minWidth: 80 }}
          />
        </div>

        <div className={s.controlGroup} data-ui={uiClassTokens([s, sInline], (s.controlGroup))}>
          <span className={s.controlLabel} data-ui={uiClassTokens([s, sInline], (s.controlLabel))}>{t('sequencer.swing')}</span>
          <input
            type="range"
            min="0"
            max="100"
            step="1"
            value={swing}
            onChange={(e) => setSwing(Number(e.target.value))}
            className={s.slider}
           data-ui={uiClassTokens([s, sInline], (s.slider))}/>
          <span className={s.controlValue} data-ui={uiClassTokens([s, sInline], (s.controlValue))}>{Math.round(swing)}%</span>
        </div>

        <div className={s.controlGroup} data-ui={uiClassTokens([s, sInline], (s.controlGroup))}>
          <SoundOutlined className={s.controlIcon} />
          <input
            type="range"
            min="0"
            max="1"
            step="0.01"
            value={masterVolume}
            onChange={(e) => setMasterVolume(parseFloat(e.target.value))}
            className={s.slider}
           data-ui={uiClassTokens([s, sInline], (s.slider))}/>
          <span className={s.controlValue} data-ui={uiClassTokens([s, sInline], (s.controlValue))}>{Math.round(masterVolume * 100)}%</span>
        </div>
      </div>

      <div className={s.paintHintBar} data-ui={uiClassTokens([s, sInline], (s.paintHintBar))}>
        <span className={s.paintHintDot}  data-ui={uiClassTokens([s, sInline], (s.paintHintDot))}/>
        拖动格子可连续刷入 / 擦除步进（按亮格拖动为擦除，按空格拖动为刷入，点亮时自动试听）
      </div>

      {/* Step Grid */}
      <div className={s.gridContainer} data-ui={uiClassTokens([s, sInline], (s.gridContainer))}>
        <div className={`${s.scanLine} ${isPlaying && currentStep >= 0 ? s.scanLineVisible : ''}`}  data-ui={uiClassTokens([s, sInline], (`${s.scanLine} ${isPlaying && currentStep >= 0 ? s.scanLineVisible : ''}`))}/>

        <div className={s.gridHeader} data-ui={uiClassTokens([s, sInline], (s.gridHeader))}>
          <div className={s.trackLabelCell}  data-ui={uiClassTokens([s, sInline], (s.trackLabelCell))}/>
          <div className={s.stepNumbersGrid} data-ui={uiClassTokens([s, sInline], (s.stepNumbersGrid))}>
            {Array.from({ length: 16 }, (_, i) => {
              const gridCol = Math.round(i * BASE_GRID_COLS / 16);
              return (
                <div
                  key={i}
                  className={`${s.stepNumber} ${gridCol % groupSize === 0 ? s.stepNumberBeat : ''} ${currentStep === gridCol ? s.stepNumberActive : ''}`}
                 data-ui={uiClassTokens([s, sInline], (`${s.stepNumber} ${gridCol % groupSize === 0 ? s.stepNumberBeat : ''} ${currentStep === gridCol ? s.stepNumberActive : ''}`))}>
                  {i + 1}
                </div>
              );
            })}
          </div>
        </div>

        {tracks.map((track, trackIdx) => (
          <div
            key={track.id}
            style={{ '--track-color': TRACK_PALETTE[trackIdx % TRACK_PALETTE.length] } as React.CSSProperties}
            className={s.trackRow}
            onDragOver={handleDragOver}
            onDrop={(e) => handleDrop(e, track.id)}
           data-ui={uiClassTokens([s, sInline], (s.trackRow))}>
            <TrackLabelCell
              trackId={track.id}
              name={track.name}
              sampleName={track.sampleName}
              type={track.type}
              stepCount={track.stepCount}
              stepCountTitle={t('sequencer.stepCount')}
              removeTitle={t('sequencer.removeTrack')}
              onSelect={handleSelectTrack}
              onStepCountChange={handleStepCountChange}
              onRemove={handleRemoveTrackById}
            />
            {track.type === 'loop' ? (
              <div className={s.loopWaveformContainer} onClick={() => setSelectingTrackId(track.id)} style={{ cursor: 'pointer' }} title="点击更换 Loop 采样" data-ui={uiClassTokens([s, sInline], (s.loopWaveformContainer))}>
                {track.filePath ? (
                  <LoopWaveform
                    trackId={track.id}
                    filePath={track.filePath}
                    engineRef={engineRef}
                    isPlaying={isPlaying}
                    accentColor="var(--primary)"
                  />
                ) : (
                  <div className={s.loopEmpty} data-ui={uiClassTokens([s, sInline], (s.loopEmpty))}>
                    <CustomerServiceOutlined className={sInline.c4} />
                    <span>{t('sequencer.clickToSelect')}</span>
                  </div>
                )}
              </div>
            ) : (
              <div className={s.trackStepsGrid} data-ui={uiClassTokens([s, sInline], (s.trackStepsGrid))}>
                {track.steps.map((isActive, stepIndex) => {
                  const span = BASE_GRID_COLS / track.stepCount;
                  const globalIndex = Math.round(stepIndex * span);
                  const beatParity = Math.floor(globalIndex / groupSize) % 2 === 1;
                  const isBeatStart = globalIndex % groupSize === 0;
                  return (
                    <StepCell
                      key={stepIndex}
                      trackId={track.id}
                      stepIndex={stepIndex}
                      trackName={track.name}
                      span={span}
                      isActive={isActive}
                      isCurrent={currentStep === globalIndex}
                      isBeatStart={isBeatStart}
                      beatParity={beatParity}
                      onPaintDown={handlePaintDown}
                      onPaintEnter={handlePaintEnter}
                      onKeyboardToggle={handleKeyboardToggle}
                    />
                  );
                })}
              </div>
            )}
          </div>
        ))}

        {/* Add Track */}
        <div className={s.addTrackRow} data-ui={uiClassTokens([s, sInline], (s.addTrackRow))}>
          {!showAddTrack ? (
            <button
              className={s.addTrackBtn}
              onClick={() => setShowAddTrack(true)}
              disabled={tracks.length >= 10}
              title={tracks.length >= 10 ? '最多10个轨道' : t('sequencer.addTrack')}
             data-ui={uiClassTokens([s, sInline], (s.addTrackBtn))}>
              <PlusOutlined />
              <span>{t('sequencer.addTrack')} ({tracks.length}/10)</span>
            </button>
          ) : (
            <div className={s.addTrackForm} data-ui={uiClassTokens([s, sInline], (s.addTrackForm))}>
              <input
                type="text"
                value={newTrackName}
                onChange={(e) => setNewTrackName(e.target.value)}
                placeholder={t('sequencer.trackName')}
                className={s.addTrackInput}
                onKeyDown={(e) => { if (e.key === 'Enter') handleAddTrack(); }}
               data-ui={uiClassTokens([s, sInline], (s.addTrackInput))}/>
              <Select
                value={newTrackType}
                onChange={(v) => setNewTrackType(v as TrackType)}
                options={[
                  { value: 'drum', label: t('sequencer.drum') },
                  { value: 'loop', label: t('sequencer.loop') },
                ]}
                size="small"
                style={{ minWidth: 90 }}
              />
              <button className={s.addTrackConfirm} onClick={handleAddTrack} data-ui={uiClassTokens([s, sInline], (s.addTrackConfirm))}>
                {t('common.confirm')}
              </button>
              <button className={s.addTrackCancel} onClick={() => { setShowAddTrack(false); setNewTrackName(''); }} data-ui={uiClassTokens([s, sInline], (s.addTrackCancel))}>
                {t('common.cancel')}
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Shared searchable / previewable Sample Picker */}
      <SamplePickerModal
        open={selectingTrackId !== null}
        targetLabel={selectingTrack?.name ?? ''}
        trackType={selectingTrack?.type ?? 'drum'}
        currentFilePath={selectingTrack?.filePath}
        onClose={() => setSelectingTrackId(null)}
        onSelect={handlePickerSelect}
      />

    </div>
      <MemoMixer
        channels={mixerChannels}
        masterVolume={masterVolume}
        effects={mixerEffects}
        visible={mixerVisible}
        onToggleVisible={handleToggleMixer}
        onMasterVolumeChange={setMasterVolume}
        onEffectChange={handleEffectChange}
        callbacks={mixerCallbacks}
        getLevels={getMixerLevels}
      />
      </div>
  );
};

export default React.memo(SequencerPage);

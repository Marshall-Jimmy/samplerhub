import { logger } from '../utils/logger';
import { uiClassTokens } from '../utils/uiClassTokens'
import React, { useRef, useEffect, useCallback, useState, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Select } from 'antd';
import { CaretRightOutlined, BorderOutlined, RedoOutlined, SoundOutlined, PushpinOutlined, PushpinFilled, CustomerServiceOutlined, DownloadOutlined, ShakeOutlined, PlusOutlined, CloseOutlined, SaveOutlined, UploadOutlined } from '@ant-design/icons';
import { feedback } from '../utils/feedback';
import { useShallow } from 'zustand/react/shallow';
import { SequencerEngine } from '../components/sequencer/SequencerEngine';
import { Mixer } from '../components/mixer/Mixer';
import { SamplePickerModal, type PickedSample } from '../components/common/SamplePickerModal';
import { useSequencerStore, TrackType, StepCount, TimeSignature, Track } from '../stores/sequencerStore';
import { ipcClient } from '../services/ipcClient';
import { WindowTitleStrip } from '../components/common/WindowTitleStrip';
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

  // 加载已分配采样的 buffer —— 按 (trackId, filePath) 判断，换音色 / 导入 Pattern 后一定重新解码！
  useEffect(() => {
    let cancelled = false;
    const loadBuffers = async () => {
      const engine = engineRef.current;
      if (!engine) return;
      for (const track of tracks) {
        if (!track.filePath) continue;
        if (engine.hasBufferForPath(track.id, track.filePath)) continue;
        const pathAtStart = track.filePath;
        try {
          const raw = await ipcClient.getAudioBuffer(pathAtStart);
          if (cancelled) return;
          const ctx = engine.getContext();
          if (!ctx) continue;
          const audioBuffer = await ctx.decodeAudioData(raw instanceof ArrayBuffer ? raw.slice(0) : new Uint8Array(raw).slice().buffer);
          if (cancelled) return;
          // Only apply if the track's filePath didn't change to another sample while decoding
          const latestTrack = tracksRef.current.find((t) => t.id === track.id);
          if (latestTrack && latestTrack.filePath === pathAtStart) {
            engine.loadBuffer(track.id, audioBuffer, pathAtStart);
            engine.syncLoops(tracksRef.current);
          }
        } catch (err) {
          if (!cancelled) logger.warn('[SequencerPage] Failed to load sample:', pathAtStart, (err as Error)?.message);
        }
      }
    };
    void loadBuffers();
    return () => { cancelled = true; };
  }, [tracks]);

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
    try {
      const raw = await ipcClient.getAudioBuffer(filePath);
      const ctx = engine.getContext();
      if (!ctx) return;
      const audioBuffer = await ctx.decodeAudioData(raw instanceof ArrayBuffer ? raw.slice(0) : new Uint8Array(raw).slice().buffer);
      engine.loadBuffer(trackId, audioBuffer, filePath);
      setTrackSample(trackId, 0, filePath, fileName.replace(/\.[^.]+$/, ''));
    } catch (err) {
      feedback.toast.error('无法加载拖入的音频', { description: `${fileName}: ${(err as Error)?.message?.slice(0, 80) ?? ''}` });
    }
  }, [setTrackSample]);

  const handlePickerSelect = useCallback(async (sample: PickedSample) => {
    if (!selectingTrackId) return false;
    const engine = engineRef.current;
    if (!engine) return false;
    const ctx = engine.getContext();
    if (!ctx) return false;
    const raw = await ipcClient.getAudioBuffer(sample.filePath);
    const audioBuffer = await ctx.decodeAudioData(raw instanceof ArrayBuffer ? raw.slice(0) : new Uint8Array(raw).slice().buffer);
    engine.loadBuffer(selectingTrackId, audioBuffer, sample.filePath);
    setTrackSample(selectingTrackId, sample.id, sample.filePath, sample.fileName.replace(/\.[^.]+$/, ''));
    engine.syncLoops(tracksRef.current);
    return true;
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
            <div className={s.trackInfo} data-ui={uiClassTokens([s, sInline], (s.trackInfo))}>
              <button
                type="button"
                className={`${s.trackNameBtn} track-sel-btn`}
                onClick={() => setSelectingTrackId(track.id)}
                title={`${track.sampleName || '点击选择音色'} · 点击更换音色`}
               data-ui={uiClassTokens([s, sInline], (`${s.trackNameBtn} track-sel-btn`))}>
                <span className="track-sel-title">
                  <CustomerServiceOutlined className="track-sel-icon" />
                  <span className="track-sel-name">{track.name}</span>
                </span>
                <span className={`track-sel-sub ${track.sampleName ? '' : 'track-sel-sub--empty'}`} data-ui={uiClassTokens([s, sInline], (`track-sel-sub ${track.sampleName ? '' : 'track-sel-sub--empty'}`))}>
                  {track.sampleName || '点击选音色'}
                </span>
              </button>
              {track.type !== 'loop' ? (
                <Select
                  value={track.stepCount}
                  onChange={(v) => setTrackStepCount(track.id, v as StepCount)}
                  options={[
                    { value: 8, label: '8' },
                    { value: 16, label: '16' },
                    { value: 32, label: '32' },
                  ]}
                  size="small"
                  className={s.trackStepSelect}
                  data-ui="trackStepSelect"
                  title={t('sequencer.stepCount')}
                />
              ) : (
                <span className={s.trackLoopTag} data-ui={uiClassTokens([s, sInline], (s.trackLoopTag))}>LOOP</span>
              )}
              <button
                type="button"
                className={s.removeTrackBtn}
                onClick={() => removeTrack(track.id)}
                title={t('sequencer.removeTrack')}
               data-ui={uiClassTokens([s, sInline], (s.removeTrackBtn))}>
                <CloseOutlined />
              </button>
            </div>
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

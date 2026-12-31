import { logger } from '../utils/logger';
import { uiClassTokens } from '../utils/uiClassTokens'
import React, { useRef, useEffect, useCallback, useState, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Dropdown } from 'antd';
import { RedoOutlined, PushpinOutlined, PushpinFilled, StopOutlined, DownOutlined, RightOutlined } from '@ant-design/icons';
import DrumPad from '../components/pad/DrumPad';
import { StepSequencer } from '../components/sequencer/StepSequencer';
import { PadSequencerEngine } from '../components/sequencer/PadSequencerEngine';
import { Mixer } from '../components/mixer/Mixer';
import { PadEngine } from '../components/pad/PadEngine';
import { usePadStore, type PadConfig } from '../stores/padStore';
import { SamplePickerModal, type PickedSample } from '../components/common/SamplePickerModal';
import { LineIcon } from '../components/common/LineIcon';
import { WindowTitleStrip } from '../components/common/WindowTitleStrip';
import { loadSampleAudioBuffer } from '../services/audio/sampleAudioCache';
import {
  persistLocalFileToStacksAudio,
  sendMusicBridge,
  registerMusicBridgeHandler,
  stripAudioExt,
  type SequencerToPadPayload,
  type AssignSamplePayload,
} from '../services/musicBridge';
import { feedback } from '../utils/feedback';
import s from '../styles/pages/pad-page.module.css';
import sInline from './PadPage.module.css';

const MemoMixer = React.memo(Mixer);
const MemoDrumPad = React.memo(DrumPad);
const MemoStepSequencer = React.memo(StepSequencer);

interface PadGridSectionProps {
  onTrigger: (id: string, velocity?: number) => void;
  onVolumeChange: (id: string, volume: number) => void;
  onPanChange: (id: string, pan: number) => void;
  onPitchChange: (id: string, pitch: number) => void;
  onModeChange: (id: string, mode: 'oneshot' | 'loop') => void;
  onDelaySendChange: (id: string, send: number) => void;
  onReverbSendChange: (id: string, send: number) => void;
  onFileUpload: (id: string, file: File) => void;
  onSelectSample: (id: string) => void;
  onDropSample: (id: string, filePath: string, fileName: string) => void;
}

/** 隔离 activeKeys 高频变化：播放闪烁只重绘对应鼓垫，不触发整个 PadPage 重建 */
const PadGridSection: React.FC<PadGridSectionProps> = (props) => {
  const pads = usePadStore(st => st.pads);
  const activeKeys = usePadStore(st => st.activeKeys);
  return (
    <div className={s.padGrid} data-ui={uiClassTokens([s], (s.padGrid))}>
      {pads.map((pad) => (
        <MemoDrumPad
          key={pad.id}
          pad={pad}
          isActive={activeKeys.has(pad.key)}
          onTrigger={props.onTrigger}
          onVolumeChange={props.onVolumeChange}
          onPanChange={props.onPanChange}
          onPitchChange={props.onPitchChange}
          onModeChange={props.onModeChange}
          onDelaySendChange={props.onDelaySendChange}
          onReverbSendChange={props.onReverbSendChange}
          onFileUpload={props.onFileUpload}
          onSelectSample={props.onSelectSample}
          onDropSample={props.onDropSample}
        />
      ))}
    </div>
  );
};

const PadPage: React.FC = () => {
  const [isPinned, setIsPinned] = useState(false);
  const { t } = useTranslation();
  const engineRef = useRef<PadEngine>(new PadEngine());
  const seqEngineRef = useRef<PadSequencerEngine>(new PadSequencerEngine());
  const {
    pads,
    masterVolume,
    isInitialized,
    setPadVolume,
    setPadMuted,
    setPadSolo,
    setPadPan,
    setPadPitch,
    setPadSample,
    setPadMode,
    setPadDelaySend,
    setPadReverbSend,
    triggerPad,
    releasePad,
    setMasterVolume,
    setInitialized,
    resetPads,
    patterns,
    currentPatternIndex,
    isPlaying,
    currentStep,
    setIsPlaying,
    setCurrentStep,
    toggleStep,
    setStepActive,
    setStepVelocity,
    updatePattern,
    setCurrentPattern,
    delayTime,
    delayFeedback,
    delayMix,
    reverbMix,
    setDelayTime,
    setDelayFeedback,
    setDelayMix,
    setReverbMix,
    mixerVisible,
    setMixerVisible,
    sequencerVisible,
    setSequencerVisible,
  } = usePadStore();

  const padsRef = useRef<PadConfig[]>(pads);
  padsRef.current = pads;

  const [selectingPadId, setSelectingPadId] = useState<string | null>(null);

  // 初始化音频引擎
  useEffect(() => {
    const init = async () => {
      await engineRef.current.initialize();
      const ctx = engineRef.current.getContext();
      if (ctx) {
        seqEngineRef.current.initialize(ctx);
      }
      setInitialized(true);
    };
    init();

  return () => {
      seqEngineRef.current.dispose();
      engineRef.current.dispose();
    };
  }, [setInitialized]);

  // 设置音序器回调（只绑一次，内部读取 store 最新 pad，避免每次改参数重绑调度器回调）
  useEffect(() => {
    if (!isInitialized) return;
    seqEngineRef.current.setCallbacks({
      onStep: (step) => setCurrentStep(step),
      onTriggerPad: (padId, velocity) => {
        const pad = usePadStore.getState().pads.find((p) => p.id === padId);
        if (!pad) return;
        const hookOpts: any = { velocity, volume: 1, pan: pad.pan, pitch: pad.pitch, mode: pad.mode, delaySend: pad.delaySend, reverbSend: pad.reverbSend };
        if (typeof window !== 'undefined') {
          const results = (window as any).__modEventBus?.emit('pad:beforeTrigger', pad.id, hookOpts) || [];
          const overridden = results.find((r: any) => r && typeof r === 'object');
          const finalOpts = { ...hookOpts, ...(overridden || {}) };
          (window as any).__modEventBus?.emit('pad:trigger', pad.id, finalOpts);
          triggerPad(pad.key);
          engineRef.current.play(padId, finalOpts);
          if (pad.mode === 'oneshot') {
            setTimeout(() => {
              releasePad(pad.key);
            }, 150);
          }
          return;
        }
        triggerPad(pad.key);
        engineRef.current.play(padId, hookOpts);
        if (pad.mode === 'oneshot') {
          setTimeout(() => {
            releasePad(pad.key);
          }, 150);
        }
      },
    });
  }, [isInitialized, triggerPad, releasePad, setCurrentStep]);

  // 同步混音台参数到独立混音总线（推子/声像/发送/M/S 实时生效）
  useEffect(() => {
    if (!isInitialized) return;
    engineRef.current.syncMixer(
      pads.map(p => ({
        id: p.id,
        volume: p.volume,
        pan: p.pan,
        delaySend: p.delaySend,
        reverbSend: p.reverbSend,
        muted: p.muted,
        solo: p.solo,
      })),
      masterVolume,
      { delayTime, delayFeedback, delayMix, reverbMix },
    );
  }, [isInitialized, pads, masterVolume, delayTime, delayFeedback, delayMix, reverbMix]);

  // 主音量
  useEffect(() => {
    engineRef.current.setMasterVolume(masterVolume);
  }, [masterVolume]);

  // 效果器参数
  useEffect(() => {
    engineRef.current.setDelayTime(delayTime);
  }, [delayTime]);

  useEffect(() => {
    engineRef.current.setDelayFeedback(delayFeedback);
  }, [delayFeedback]);

  useEffect(() => {
    engineRef.current.setDelayMix(delayMix);
  }, [delayMix]);

  useEffect(() => {
    engineRef.current.setReverbMix(reverbMix);
  }, [reverbMix]);

  // 音序器 pattern 引用同步（点格子只更新 pattern 引用，不重启播放时钟）
  useEffect(() => {
    const pattern = patterns[currentPatternIndex] ?? patterns[0];
    seqEngineRef.current.setPattern(pattern);
  }, [currentPatternIndex, patterns]);

  // 音序器播放控制（仅在播放/暂停状态变化时启停）
  useEffect(() => {
    if (!isInitialized) return;
    if (isPlaying) {
      seqEngineRef.current.play();
    } else {
      seqEngineRef.current.stop();
      setCurrentStep(-1);
    }
  }, [isPlaying, isInitialized, setCurrentStep]);

  // 仅在 padId/filePath 映射变化时并行加载音频（共享解码缓存；调音量推子不会触发）
  const padSourceKey = useMemo(() => pads.map(p => `${p.id}=${p.filePath || ''}`).join('|'), [pads]);

  useEffect(() => {
    if (!isInitialized) return;
    let cancelled = false;
    const loadBuffers = async () => {
      const engine = engineRef.current;
      const targets = padsRef.current.filter(p => p.filePath && !engine.hasBufferForPath(p.id, p.filePath));
      await Promise.all(targets.map(async (pad) => {
        try {
          const audioBuffer = await loadSampleAudioBuffer(pad.filePath!);
          if (cancelled) return;
          engine.setBuffer(pad.id, audioBuffer, pad.filePath);
        } catch (err) {
          if (!cancelled) logger.error('[PadPage] Failed to load sample:', pad.filePath, err);
        }
      }));
    };
    void loadBuffers();
    return () => { cancelled = true; };
  }, [padSourceKey, isInitialized]);

  const handleTrigger = useCallback(
    (padId: string, velocity = 1) => {
      const pad = usePadStore.getState().pads.find((p) => p.id === padId);
      if (!pad) return;

      const hookOpts: any = { velocity, volume: 1, pan: pad.pan, pitch: pad.pitch, mode: pad.mode, delaySend: pad.delaySend, reverbSend: pad.reverbSend };
      if (typeof window !== 'undefined') {
        const results = (window as any).__modEventBus?.emit('pad:beforeTrigger', pad.id, hookOpts) || [];
        const overridden = results.find((r: any) => r && typeof r === 'object');
        const finalOpts = { ...hookOpts, ...(overridden || {}) };
        (window as any).__modEventBus?.emit('pad:trigger', pad.id, finalOpts);
        triggerPad(pad.key);
        engineRef.current.play(padId, finalOpts);
        if (pad.mode === 'oneshot') {
          setTimeout(() => { releasePad(pad.key); }, 150);
        }
        return;
      }

      triggerPad(pad.key);
      engineRef.current.play(padId, hookOpts);

      // oneshot 模式下 150ms 后移除 active 状态；loop 模式下保持 active 直到手动停止
      if (pad.mode === 'oneshot') {
        setTimeout(() => {
          releasePad(pad.key);
        }, 150);
      }
    },
    [triggerPad, releasePad]
  );

  // 键盘监听（回调引用稳定，不再随 pads 变动反复解绑/重绑）
  useEffect(() => {
    const isEditableElement = (el: EventTarget | null): boolean => {
      if (!el || !(el instanceof HTMLElement)) return false;
      const tag = el.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
      // 选样弹窗打开时不触发背后的鼓垫，键盘只服务弹窗
      if (selectingPadId) return;
      if (isEditableElement(event.target) || isEditableElement(document.activeElement)) return;
      const key = event.key.toUpperCase();
      const pad = usePadStore.getState().pads.find((p) => p.key === key);
      if (pad) {
        event.preventDefault();
        handleTrigger(pad.id);
      }
    };

    const handleKeyUp = (event: KeyboardEvent) => {
      const key = event.key.toUpperCase();
      releasePad(key);
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
    };
  }, [handleTrigger, releasePad, selectingPadId]);

  const handleVolumeChange = useCallback(
    (id: string, volume: number) => {
      setPadVolume(id, volume);
    },
    [setPadVolume]
  );

  const handlePanChange = useCallback(
    (id: string, pan: number) => {
      setPadPan(id, pan);
    },
    [setPadPan]
  );

  const handlePitchChange = useCallback(
    (id: string, pitch: number) => {
      setPadPitch(id, pitch);
    },
    [setPadPitch]
  );

  const handleDelaySendChange = useCallback(
    (id: string, send: number) => {
      setPadDelaySend(id, send);
    },
    [setPadDelaySend]
  );

  const handleReverbSendChange = useCallback(
    (id: string, send: number) => {
      setPadReverbSend(id, send);
    },
    [setPadReverbSend]
  );

  const handleModeChange = useCallback(
    (id: string, mode: 'oneshot' | 'loop') => {
      setPadMode(id, mode);
    },
    [setPadMode]
  );

  const handleFileUpload = useCallback(
    async (id: string, file: File) => {
      // 记录真实磁盘绝对路径，避免只存 file.name 导致重开窗口后无法恢复音色
      let diskPath = '';
      try { diskPath = window.electronAPI.getPathForFile(file) || ''; } catch { diskPath = ''; }
      if (diskPath) {
        const ok = await engineRef.current.loadSampleFromPath(diskPath, id);
        if (ok) {
          setPadSample(id, 0, diskPath, file.name.replace(/\.[^.]+$/, ''));
          return;
        }
      }
      const success = await engineRef.current.loadSampleFromFile(file, id);
      if (success) {
        setPadSample(id, 0, diskPath || '', file.name.replace(/\.[^.]+$/, ''));
      }
    },
    [setPadSample]
  );

  const handleSelectSample = useCallback((padId: string) => {
    setSelectingPadId(padId);
  }, []);

  const handlePickSample = useCallback(async (sample: PickedSample): Promise<boolean> => {
    if (!selectingPadId) return false;
    const padId = selectingPadId;
    const displayName = sample.fileName.replace(/\.[^.]+$/, '');
    // 先更新 UI 与持久化（消除 await 期间连选两次旧结果覆盖新结果的竞态），音频走共享缓存
    setPadSample(padId, sample.id, sample.filePath, displayName);
    try {
      const audioBuffer = await loadSampleAudioBuffer(sample.filePath);
      const latest = usePadStore.getState().pads.find(p => p.id === padId);
      if (!latest || latest.filePath !== sample.filePath) return false;
      engineRef.current.setBuffer(padId, audioBuffer, sample.filePath);
      engineRef.current.play(padId, { velocity: 0.85, pitch: latest.pitch, mode: 'oneshot' });
      return true;
    } catch (err) {
      logger.error('[PadPage] Failed to load sample:', err);
      return false;
    }
  }, [selectingPadId, setPadSample]);

  // 拖放加载采样到 Pad（共享解码缓存）
  const handleDropSample = useCallback(
    async (padId: string, filePath: string, fileName: string) => {
      setPadSample(padId, 0, filePath, fileName.replace(/\.[^.]+$/, ''));
      try {
        const audioBuffer = await loadSampleAudioBuffer(filePath);
        const latest = usePadStore.getState().pads.find(p => p.id === padId);
        if (!latest || latest.filePath !== filePath) return;
        engineRef.current.setBuffer(padId, audioBuffer, filePath);
      } catch (err) {
        logger.error('[PadPage] Failed to load dropped sample:', err);
      }
    },
    [setPadSample]
  );

  // ── 四方联动：鼓垫 → 步进音序器 / Stacks，接收来自其他模块的音色与节奏 ──────────

  const handleSendToSequencer = useCallback(async () => {
    const st = usePadStore.getState();
    const pattern = st.patterns[st.currentPatternIndex] ?? st.patterns[0];
    if (!pattern) return;
    const stepCount = pattern.steps || 16;
    const tracks: Record<string, Array<{ active: boolean; velocity: number }>> = {};
    for (const p of st.pads) {
      tracks[p.id] = Array.from({ length: stepCount }, (_, j) => {
        const cell = pattern.tracks[p.id]?.[j];
        return { active: Boolean(cell?.active), velocity: cell?.velocity ?? 0.8 };
      });
    }
    const ok = await sendMusicBridge('sequencer', 'loadPadPatternToSeq', {
      bpm: pattern.bpm || 120,
      steps: stepCount,
      pads: st.pads.map(p => ({
        id: p.id,
        name: p.name,
        filePath: p.filePath,
        sampleName: p.sampleName,
        sampleId: p.sampleId,
        volume: p.volume,
        pan: p.pan,
        pitch: p.pitch,
      })),
      tracks,
    });
    if (ok) feedback.toast.success(t('pad.toSeqSent'), { description: t('pad.toSeqSentDesc') });
    else feedback.toast.error(t('pad.sendFailed'));
  }, [t]);

  const handleSendToStacks = useCallback(async (mode: 'new' | 'merge') => {
    const st = usePadStore.getState();
    const pattern = st.patterns[st.currentPatternIndex] ?? st.patterns[0];
    if (!pattern) return;
    const activePads = st.pads.filter(p => {
      const cells = pattern.tracks[p.id];
      return p.filePath && Array.isArray(cells) && cells.some(c => c.active);
    });
    if (activePads.length === 0) {
      feedback.toast.info(t('pad.toStacksNoSteps'), { description: t('pad.toStacksNoStepsDesc') });
      return;
    }
    const toastId = feedback.toast.loading(t('pad.toStacksSending'));
    try {
      const stepCount = pattern.steps || 16;
      const built = await Promise.all(activePads.slice(0, 8).map(async (p) => {
        const stackFilePath = await persistLocalFileToStacksAudio(p.filePath!, p.sampleName || p.name);
        const stepsBool = Array.from({ length: stepCount }, (_, j) => Boolean(pattern.tracks[p.id]?.[j]?.active));
        return {
          key: p.id,
          name: p.name,
          sampleName: p.sampleName || stripAudioExt(p.filePath!),
          filePath: stackFilePath,
          stepCount,
          steps: stepsBool,
          velocity: p.volume,
          pan: p.pan,
          pitch: p.pitch,
        };
      }));
      const ok = await sendMusicBridge('main', 'importPatternToStacks', {
        name: t('pad.toStacksStackName', { name: pattern.name || t('pad.patternDefault') }),
        bpm: pattern.bpm || 120,
        sourceLabel: t('pad.sourceLabel'),
        mode,
        tracks: built,
      });
      if (ok) {
        feedback.toast.success(mode === 'new' ? t('pad.toStacksSentNew') : t('pad.toStacksMerged'), {
          id: toastId,
          description: t('pad.toStacksSentDesc'),
        });
      } else {
        feedback.toast.error(t('pad.toStacksFailed'), { id: toastId });
      }
    } catch (err) {
      feedback.toast.error(t('pad.samplePrepFailed'), { id: toastId, description: (err as Error)?.message?.slice(0, 120) });
    }
  }, [t]);

  useEffect(() => {
    if (!isInitialized) return;
    return registerMusicBridgeHandler('pad', async (action, payload) => {
      const engine = engineRef.current;
      if (action === 'assignSample') {
        const p = payload as AssignSamplePayload;
        if (!p?.filePath) return;
        const currentPads = usePadStore.getState().pads;
        const targetPad =
          (p.padId && currentPads.find(x => x.id === p.padId)) ||
          (typeof p.padIndex === 'number' && p.padIndex >= 0 ? currentPads[p.padIndex] : undefined) ||
          currentPads.find(x => !x.filePath) ||
          currentPads[0];
        if (!targetPad) return;
        const name = p.sampleName || stripAudioExt(p.filePath);
        usePadStore.getState().setPadSample(targetPad.id, p.sampleId || 0, p.filePath, name);
        try {
          const buf = await loadSampleAudioBuffer(p.filePath);
          const latest = usePadStore.getState().pads.find(x => x.id === targetPad.id);
          if (!latest || latest.filePath !== p.filePath) return;
          engine.setBuffer(targetPad.id, buf, p.filePath);
          engine.play(targetPad.id, { velocity: latest.volume || 0.85, pitch: latest.pitch, mode: 'oneshot' });
          usePadStore.getState().triggerPad(targetPad.key);
          window.setTimeout(() => usePadStore.getState().releasePad(targetPad.key), 220);
          feedback.toast.success(t('pad.assignedPadToast', { pad: targetPad.key, sample: name }));
        } catch (err) {
          feedback.toast.error(t('pad.loadSampleFailed'), { description: (err as Error)?.message?.slice(0, 80) || '' });
        }
        return;
      }

      if (action === 'loadSeqPatternToPad') {
        const p = payload as SequencerToPadPayload;
        if (!p || !Array.isArray(p.tracks)) return;
        const currentPads = usePadStore.getState().pads;
        const stepCounts = [8, 16, 32];
        const rawSteps = p.tracks[0]?.stepCount || 16;
        const targetSteps = stepCounts.includes(rawSteps) ? rawSteps : (rawSteps < 12 ? 8 : rawSteps > 24 ? 32 : 16);
        const nextPatternTracks: Record<string, Array<{ active: boolean; velocity: number }>> = {};
        const nextPads = currentPads.map((pad, idx) => {
          const src = p.tracks[idx];
          if (!src) {
            nextPatternTracks[pad.id] = Array.from({ length: targetSteps }, () => ({ active: false, velocity: 0.8 }));
            return pad;
          }
          nextPatternTracks[pad.id] = Array.from({ length: targetSteps }, (_, j) => ({
            active: Boolean(src.steps[j]),
            velocity: src.velocity ?? 0.8,
          }));
          return {
            ...pad,
            filePath: src.filePath || undefined,
            sampleId: src.sampleId ?? 0,
            sampleName: src.sampleName || (src.filePath ? stripAudioExt(src.filePath) : undefined),
            volume: src.velocity ?? pad.volume,
            pan: src.pan ?? 0,
            pitch: src.pitch ?? 0,
          };
        });
        const curIdx = usePadStore.getState().currentPatternIndex;
        usePadStore.getState().setPads(nextPads);
        usePadStore.getState().updatePattern(curIdx, {
          bpm: Math.min(250, Math.max(40, Math.round(p.bpm || 120))),
          steps: targetSteps as 8 | 16 | 32,
          tracks: nextPatternTracks,
        });
        // 并行预载音频到引擎（共享缓存）
        void Promise.all(nextPads.map(async (pad) => {
          if (!pad.filePath || engine.hasBufferForPath(pad.id, pad.filePath)) return;
          try {
            const buf = await loadSampleAudioBuffer(pad.filePath);
            engine.setBuffer(pad.id, buf, pad.filePath);
          } catch { /* 单个文件缺失不影响其他 pad */ }
        }));
        feedback.toast.success(t('pad.loadedFromSeq'), { description: t('pad.loadedFromSeqDesc') });
      }
    });
  }, [isInitialized, t]);

  const getMixerLevels = useCallback(() => engineRef.current.getLevels(), []);

  const mixerChannels = useMemo(() => pads.map((pad) => ({
    id: pad.id,
    name: pad.name,
    key: pad.key,
    volume: pad.volume,
    pan: pad.pan,
    pitch: pad.pitch,
    delaySend: pad.delaySend,
    reverbSend: pad.reverbSend,
    muted: pad.muted,
    solo: pad.solo,
  })), [pads]);
  const mixerEffects = useMemo(() => ({ delayTime, delayFeedback, delayMix, reverbMix }), [delayTime, delayFeedback, delayMix, reverbMix]);
  const handleMixerEffectChange = useCallback((key: string, value: number) => {
    switch (key) {
      case 'delayTime': setDelayTime(value); break;
      case 'delayFeedback': setDelayFeedback(value); break;
      case 'delayMix': setDelayMix(value); break;
      case 'reverbMix': setReverbMix(value); break;
    }
  }, [setDelayTime, setDelayFeedback, setDelayMix, setReverbMix]);
  const handleToggleMixer = useCallback(() => setMixerVisible(!usePadStore.getState().mixerVisible), [setMixerVisible]);
  const mixerCallbacks = useMemo(() => ({
    onVolumeChange: handleVolumeChange,
    onPanChange: handlePanChange,
    onPitchChange: handlePitchChange,
    onDelaySendChange: handleDelaySendChange,
    onReverbSendChange: handleReverbSendChange,
    onMuteToggle: (id: string) => { const p = usePadStore.getState().pads.find(x => x.id === id); if (p) setPadMuted(id, !p.muted); },
    onSoloToggle: (id: string) => { const p = usePadStore.getState().pads.find(x => x.id === id); if (p) setPadSolo(id, !p.solo); },
  }), [handleVolumeChange, handlePanChange, handlePitchChange, handleDelaySendChange, handleReverbSendChange, setPadMuted, setPadSolo]);

  return (
    <div className={`${s.pageShell} ui-pad-page`} data-ui={uiClassTokens([s, sInline], (`${s.pageShell} ui-pad-page`))}>
      <WindowTitleStrip title={t('pad.title')} />
      <div className={s.container} data-ui={uiClassTokens([s, sInline], (s.container))}>
      {/* Header */}
      <div className={s.header} data-ui={uiClassTokens([s, sInline], (s.header))}>
        <div className={s.headerLeft} data-ui={uiClassTokens([s, sInline], (s.headerLeft))}>
          <h1 className={s.title} data-ui={uiClassTokens([s, sInline], (s.title))}>{t('pad.title')}</h1>
          <p className={s.subtitle} data-ui={uiClassTokens([s, sInline], (s.subtitle))}>{t('pad.subtitle')}</p>
        </div>
        <div className={s.headerActions} data-ui={uiClassTokens([s, sInline], (s.headerActions))}>
          <button onClick={() => engineRef.current.stopAll()} className={s.headerBtn} title={t('pad.stopAll')} data-ui={uiClassTokens([s, sInline], (s.headerBtn))}>
            <StopOutlined />
            <span>{t('pad.stopAll')}</span>
          </button>
          <button onClick={() => { engineRef.current.clearBuffers(); resetPads(); }} className={s.headerBtn} title={t('pad.reset')} data-ui={uiClassTokens([s, sInline], (s.headerBtn))}>
            <RedoOutlined />
            <span>{t('pad.reset')}</span>
          </button>
          <button
            type="button"
            onClick={() => void handleSendToSequencer()}
            className={s.headerBtn}
            title={t('pad.sendToSeqHint')}
            data-testid="pad-send-to-seq"
            data-ui={uiClassTokens([s, sInline], s.headerBtn)}
          >
            <LineIcon name="waveform" size={13} />
            <span>{t('pad.sendToSeq')}</span>
          </button>
          <Dropdown
            trigger={['click']}
            placement="bottomRight"
            menu={{
              items: [
                { key: 'new', icon: <LineIcon name="sparkles" size={13} />, label: t('pad.toStacksNew') },
                { key: 'merge', icon: <LineIcon name="plus" size={13} />, label: t('pad.toStacksMerge') },
              ],
              onClick: ({ key }) => { void handleSendToStacks(key === 'merge' ? 'merge' : 'new'); },
            }}
          >
            <button type="button" className={s.headerBtn} title={t('pad.sendToStacksHint')} data-testid="pad-send-to-stacks" data-ui={uiClassTokens([s, sInline], s.headerBtn)}>
              <LineIcon name="stack" size={13} />
              <span>{t('pad.sendToStacks')}</span>
            </button>
          </Dropdown>
          <button
            onClick={async () => {
              const newState = !isPinned;
              setIsPinned(newState);
              await window.electronAPI.setAlwaysOnTop(newState);
            }}
            className={`${s.headerBtn} ${isPinned ? s.headerBtnActive : ''}`}
            title={isPinned ? t('pad.unpin') : t('pad.pin')}
           data-ui={uiClassTokens([s, sInline], (`${s.headerBtn} ${isPinned ? s.headerBtnActive : ''}`))}>
            {isPinned ? <PushpinFilled /> : <PushpinOutlined />}
          </button>
        </div>
      </div>

      {/* Step Sequencer - collapsible */}
      <div className={s.sequencerSection} data-ui={uiClassTokens([s, sInline], (s.sequencerSection))}>
        <button
          className={s.sectionToggle}
          onClick={() => setSequencerVisible(!sequencerVisible)}
         data-ui={uiClassTokens([s, sInline], (s.sectionToggle))}>
          <span className={sInline.c1} data-ui={uiClassTokens([s, sInline], (sInline.c1))}>{sequencerVisible ? <DownOutlined /> : <RightOutlined />}</span>
          <span>{t('sequencer.title')}</span>
        </button>
        {sequencerVisible && (
          <MemoStepSequencer
            pads={pads}
            pattern={patterns[currentPatternIndex] ?? patterns[0]}
            currentPatternIndex={currentPatternIndex}
            patternCount={patterns.length}
            isPlaying={isPlaying}
            currentStep={currentStep}
            onToggleStep={toggleStep}
            onSetStep={setStepActive}
            onSetStepVelocity={setStepVelocity}
            onPlay={() => setIsPlaying(true)}
            onStop={() => setIsPlaying(false)}
            onPatternChange={setCurrentPattern}
            onUpdatePattern={updatePattern}
            onTriggerPad={handleTrigger}
          />
        )}
      </div>

      {/* Pad Grid */}
      <PadGridSection
        onTrigger={handleTrigger}
        onVolumeChange={handleVolumeChange}
        onPanChange={handlePanChange}
        onPitchChange={handlePitchChange}
        onModeChange={handleModeChange}
        onDelaySendChange={handleDelaySendChange}
        onReverbSendChange={handleReverbSendChange}
        onFileUpload={handleFileUpload}
        onSelectSample={handleSelectSample}
        onDropSample={handleDropSample}
      />

      {/* Keyboard hint */}
      <div className={s.keyboardHint} data-ui={uiClassTokens([s, sInline], (s.keyboardHint))}>
        {t('pad.keyboardHint')}
      </div>

      <SamplePickerModal
        open={selectingPadId !== null}
        targetLabel={pads.find((p) => p.id === selectingPadId)?.name ?? ''}
        trackType="drum"
        currentFilePath={pads.find((p) => p.id === selectingPadId)?.filePath}
        onClose={() => setSelectingPadId(null)}
        onSelect={handlePickSample}
      />

    </div>
      {/* Mixer — docked to window bottom, outside scroll container */}
      <MemoMixer
        channels={mixerChannels}
        masterVolume={masterVolume}
        effects={mixerEffects}
        visible={mixerVisible}
        onToggleVisible={handleToggleMixer}
        onMasterVolumeChange={setMasterVolume}
        onEffectChange={handleMixerEffectChange}
        callbacks={mixerCallbacks}
        getLevels={getMixerLevels}
      />
      </div>
  );
};

export default React.memo(PadPage);

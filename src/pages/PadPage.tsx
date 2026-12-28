import { logger } from '../utils/logger';
import { uiClassTokens } from '../utils/uiClassTokens'
import React, { useRef, useEffect, useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { RedoOutlined, SoundOutlined, PushpinOutlined, PushpinFilled, StopOutlined, DownOutlined, RightOutlined } from '@ant-design/icons';
import DrumPad from '../components/pad/DrumPad';
import { StepSequencer } from '../components/sequencer/StepSequencer';
import { PadSequencerEngine } from '../components/sequencer/PadSequencerEngine';
import { Mixer } from '../components/mixer/Mixer';
import { PadEngine } from '../components/pad/PadEngine';
import { usePadStore } from '../stores/padStore';
import { ipcClient } from '../services/ipcClient';
import { SamplePickerModal, type PickedSample } from '../components/common/SamplePickerModal';
import s from '../styles/pages/pad-page.module.css';
import { WindowTitleStrip } from '../components/common/WindowTitleStrip';
import sInline from './PadPage.module.css';

// 通过 Electron 读取本地音频文件为 ArrayBuffer
async function readLocalAudioFile(filePath: string): Promise<ArrayBuffer | null> {
  try {
    return await ipcClient.getAudioBuffer(filePath);
  } catch {
    return null;
  }
}

const PadPage: React.FC = () => {
  const [isPinned, setIsPinned] = useState(false);
  const { t } = useTranslation();
  const engineRef = useRef<PadEngine>(new PadEngine());
  const seqEngineRef = useRef<PadSequencerEngine>(new PadSequencerEngine());
  const {
    pads,
    activeKeys,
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

  // 设置音序器回调（单独处理，避免 TDZ）
  useEffect(() => {
    if (!isInitialized) return;
    seqEngineRef.current.setCallbacks({
      onStep: (step) => setCurrentStep(step),
      onTriggerPad: (padId, velocity) => {
        const pad = pads.find((p) => p.id === padId);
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
  }, [isInitialized, pads, masterVolume, triggerPad, releasePad, setCurrentStep]);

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

  // 音序器播放控制
  useEffect(() => {
    const pattern = patterns[currentPatternIndex] ?? patterns[0];
    seqEngineRef.current.setPattern(pattern);
    if (isPlaying) {
      seqEngineRef.current.play();
    } else {
      seqEngineRef.current.stop();
      setCurrentStep(-1);
    }
  }, [isPlaying, currentPatternIndex, patterns, setCurrentStep]);

  // 加载已分配采样的 buffer
  useEffect(() => {
    if (!isInitialized) return;
    const loadBuffers = async () => {
      for (const pad of pads) {
        if (pad.filePath && !engineRef.current.hasBuffer(pad.id)) {
          try {
            const buffer = await readLocalAudioFile(pad.filePath);
            if (buffer) {
              await engineRef.current.loadSampleFromArrayBuffer(buffer, pad.id);
            }
          } catch (err) {
            logger.error('[PadPage] Failed to load sample:', pad.filePath, err);
          }
        }
      }
    };
    loadBuffers();
  }, [pads, isInitialized]);

  const handleTrigger = useCallback(
    (padId: string, velocity = 1) => {
      const pad = pads.find((p) => p.id === padId);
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
    [pads, masterVolume, triggerPad, releasePad]
  );

  // 键盘监听
  useEffect(() => {
    const isEditableElement = (el: EventTarget | null): boolean => {
      if (!el || !(el instanceof HTMLElement)) return false;
      const tag = el.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
      if (isEditableElement(event.target) || isEditableElement(document.activeElement)) return;
      const key = event.key.toUpperCase();
      const pad = pads.find((p) => p.key === key);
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
  }, [pads, handleTrigger, releasePad]);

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
      const success = await engineRef.current.loadSampleFromFile(file, id);
      if (success) {
        setPadSample(id, 0, file.name, file.name.replace(/\.[^.]+$/, ''));
      }
    },
    [setPadSample]
  );

  const handleSelectSample = useCallback((padId: string) => {
    setSelectingPadId(padId);
  }, []);

  const handlePickSample = useCallback(async (sample: PickedSample): Promise<boolean> => {
    if (!selectingPadId || !engineRef.current) return false;
    try {
      const buffer = await readLocalAudioFile(sample.filePath);
      if (!buffer) return false;
      await engineRef.current.loadSampleFromArrayBuffer(buffer, selectingPadId);
      setPadSample(selectingPadId, sample.id, sample.filePath, sample.fileName.replace(/\.[^.]+$/, ''));
      return true;
    } catch (err) {
      logger.error('[PadPage] Failed to load sample:', err);
      return false;
    }
  }, [selectingPadId, setPadSample]);

  // 拖放加载采样到 Pad
  const handleDropSample = useCallback(
    async (padId: string, filePath: string, fileName: string) => {
      try {
        const buffer = await readLocalAudioFile(filePath);
        if (buffer) {
          await engineRef.current.loadSampleFromArrayBuffer(buffer, padId);
          setPadSample(padId, 0, filePath, fileName.replace(/\.[^.]+$/, ''));
        }
      } catch (err) {
        logger.error('[PadPage] Failed to load dropped sample:', err);
      }
    },
    [setPadSample]
  );

  const getMixerLevels = useCallback(() => engineRef.current.getLevels(), []);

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
          <button onClick={resetPads} className={s.headerBtn} title={t('pad.reset')} data-ui={uiClassTokens([s, sInline], (s.headerBtn))}>
            <RedoOutlined />
            <span>{t('pad.reset')}</span>
          </button>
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
          <StepSequencer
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
      <div className={s.padGrid} data-ui={uiClassTokens([s, sInline], (s.padGrid))}>
        {pads.map((pad) => (
          <DrumPad
            key={pad.id}
            pad={pad}
            isActive={activeKeys.has(pad.key)}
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
        ))}
      </div>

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
      <Mixer
        channels={pads.map((pad) => ({
          id: pad.id,
          name: pad.filePath ? pad.name : pad.name,
          key: pad.key,
          volume: pad.volume,
          pan: pad.pan,
          pitch: pad.pitch,
          delaySend: pad.delaySend,
          reverbSend: pad.reverbSend,
          muted: pad.muted,
          solo: pad.solo,
        }))}
        masterVolume={masterVolume}
        effects={{
          delayTime,
          delayFeedback,
          delayMix,
          reverbMix,
        }}
        visible={mixerVisible}
        onToggleVisible={() => setMixerVisible(!mixerVisible)}
        onMasterVolumeChange={setMasterVolume}
        onEffectChange={(key, value) => {
          switch (key) {
            case 'delayTime': setDelayTime(value); break;
            case 'delayFeedback': setDelayFeedback(value); break;
            case 'delayMix': setDelayMix(value); break;
            case 'reverbMix': setReverbMix(value); break;
          }
        }}
        callbacks={{
          onVolumeChange: handleVolumeChange,
          onPanChange: handlePanChange,
          onPitchChange: handlePitchChange,
          onDelaySendChange: handleDelaySendChange,
          onReverbSendChange: handleReverbSendChange,
          onMuteToggle: (id) => { const p = pads.find(x => x.id === id); if (p) setPadMuted(id, !p.muted); },
          onSoloToggle: (id) => { const p = pads.find(x => x.id === id); if (p) setPadSolo(id, !p.solo); },
        }}
        getLevels={getMixerLevels}
      />
      </div>
  );
};

export default React.memo(PadPage);

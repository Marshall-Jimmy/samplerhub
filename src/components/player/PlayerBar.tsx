import { uiClassTokens } from '../../utils/uiClassTokens'
import { useSettingsStore } from '../../stores/settingsStore';
import { usePitchStore } from '../../stores/pitchStore';
import { usePlayerStore } from '../../stores/playerStore';
import { getPitchedDragToken, preparePitchedDragToken, type PitchDragDescriptor } from '../../services/pitchService';
import { feedback } from '../../utils/feedback';
import React, { useRef, useEffect, useCallback, useState, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useAudioPlayer } from '../../hooks/useAudioPlayer';
import { ipcClient } from '../../services/ipcClient';
import { loadSampleAudioBuffer } from '../../services/audio/sampleAudioCache';
import { getOnlineDragToken, getOnlineDragMeta, prepareOnlineDrag } from '../../utils/onlineDrag';
import { getCachedWaveformByPath, setCachedWaveformByPath, drawWaveformToCanvas } from '../../utils/waveformCache';
import { LineIcon } from '../common/LineIcon';
import VolumeControl from './VolumeControl';
import { NiceSelect } from '../common/NiceSelect';
import MidiShapeCanvas from '../midi/MidiShapeCanvas';
import { TIMBRE_OPTIONS, type TimbreChoice } from '../../services/midi/midiTimbres';
import { midiSetInstrumentOverride } from '../../hooks/useMidiPreview';

const TIMBRE_LABEL_KEYS: Record<string, string> = {
  auto: 'player.timbreAuto',
  tonalhat: 'player.timbreTonalhat',
  piano: 'player.timbrePiano',
  epiano: 'player.timbreEpiano',
  bass: 'player.timbreBass',
  strings: 'player.timbreStrings',
  lead: 'player.timbreLead',
  pad: 'player.timbrePad',
  pluck: 'player.timbrePluck',
  mallet: 'player.timbreMallet',
  organ: 'player.timbreOrgan',
  brass: 'player.timbreBrass',
  flute: 'player.timbreFlute',
  drums: 'player.timbreDrums',
};
import s from '../../styles/components/player-bar.module.css';
import { gsap, motionEnabled, MOTION_EASE } from '../../utils/motion';

// 使用 Web Audio API 解码音频获取真实波形
async function decodeWithWebAudio(filePath: string): Promise<number[] | null> {
  try {
    // 复用共享解码缓存与共享 AudioContext（替代旧的 base64 逐字节循环 + 每次开关独立 AudioContext）
    const audioBuffer = await loadSampleAudioBuffer(filePath);
    const rawData = audioBuffer.getChannelData(0);
    const SAMPLES = 200;
    const blockSize = Math.max(1, Math.floor(rawData.length / SAMPLES));
    const waveform: number[] = [];

    for (let i = 0; i < SAMPLES; i++) {
      let sum = 0;
      const end = Math.min(rawData.length, (i + 1) * blockSize);
      for (let j = i * blockSize; j < end; j++) {
        sum += Math.abs(rawData[j]);
      }
      waveform.push(sum / blockSize);
    }

    const max = Math.max(...waveform);
    if (max > 0) {
      for (let i = 0; i < waveform.length; i++) {
        waveform[i] = waveform[i] / max;
      }
    }

    return waveform;
  } catch {
    return null;
  }
}

const PlayerBar: React.FC = () => {
  const { t } = useTranslation();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const waveformDataRef = useRef<number[] | null>(null);
  const currentTheme = useSettingsStore(s => s.theme);
  const midiInstrument = useSettingsStore(s => s.midiInstrument) || 'auto';
  const [waveformLoaded, setWaveformLoaded] = useState(false);
  const {
    currentSampleId,
    currentSampleName,
    currentSamplePath,
    currentOnlineKey,
    isPlaying,
    duration,
    currentTime,
    progress,
    isLooping,
    pause,
    resume,
    seek,
    toggleLoop,
    playNext,
    playPrev,
    formatTime,
  } = useAudioPlayer();

  const [hoverTime, setHoverTime] = useState<number | null>(null);
  const [hoverX, setHoverX] = useState<number>(0);
  const playerBarRef = useRef<HTMLDivElement>(null);
  const eqRef = useRef<HTMLDivElement>(null);
  const playBtnRef = useRef<HTMLButtonElement>(null);

  // Bar rises in when it mounts; equalizer bars dance only while playing
  useEffect(() => {
    if (!playerBarRef.current || !motionEnabled()) return;
    const tween = gsap.fromTo(playerBarRef.current, { y: 22, opacity: 0 }, { y: 0, opacity: 1, duration: 0.46, ease: MOTION_EASE.out, clearProps: 'transform,opacity' });
    return () => { tween.kill(); };
  }, []);

  useEffect(() => {
    const eq = eqRef.current;
    if (!eq) return;
    const bars = Array.from(eq.querySelectorAll<HTMLElement>('[data-player-eq-bar]'));
    if (!isPlaying || !motionEnabled()) {
      gsap.killTweensOf(bars);
      gsap.set(bars, { scaleY: 0.32 });
      return;
    }
    const tweens = bars.map((bar, i) => gsap.to(bar, {
      scaleY: gsap.utils.random(0.4, 1, true),
      duration: gsap.utils.random(0.3, 0.55, true),
      repeat: -1,
      yoyo: true,
      repeatRefresh: true,
      ease: 'sine.inOut',
      delay: i * 0.08,
    }));
    return () => {
      tweens.forEach(tw => tw.kill());
      gsap.set(bars, { scaleY: 0.32, clearProps: 'transform' });
    };
  }, [isPlaying]);

  const isCurrentMidi = !currentOnlineKey && /\.(mid|midi)$/i.test(currentSamplePath || '');

  // 通过 IPC 从主进程获取真实波形数据（带 LRU 缓存）；MIDI 走音符卷帘无需音频波形
  useEffect(() => {
    if (!currentSamplePath || isCurrentMidi) {
      waveformDataRef.current = null;
      setWaveformLoaded(false);
      return;
    }

    const cached = getCachedWaveformByPath(currentSamplePath);
    if (cached) {
      waveformDataRef.current = cached;
      setWaveformLoaded(true);
      return;
    }

    waveformDataRef.current = null;
    setWaveformLoaded(false);
    let cancelled = false;

    const loadWaveform = async () => {
      try {
        if (currentSamplePath.startsWith('online-preview://')) {
          const realWaveform = await decodeWithWebAudio(currentSamplePath);
          if (!cancelled && realWaveform) {
            setCachedWaveformByPath(currentSamplePath, realWaveform);
            waveformDataRef.current = realWaveform;
            setWaveformLoaded(true);
          } else if (!cancelled) {
            setWaveformLoaded(false);
          }
          return;
        }
        const data = await ipcClient.getWaveform(currentSamplePath);
        if (cancelled) return;

        if (data && data.length > 0) {
          const isPseudo = !currentSamplePath.toLowerCase().endsWith('.wav');
          if (isPseudo) {
            try {
              const realWaveform = await decodeWithWebAudio(currentSamplePath);
              if (!cancelled && realWaveform) {
                setCachedWaveformByPath(currentSamplePath, realWaveform);
                waveformDataRef.current = realWaveform;
                setWaveformLoaded(true);
                return;
              }
            } catch {
              // Web Audio 解码失败，使用 IPC 返回的伪随机波形
            }
          }
          setCachedWaveformByPath(currentSamplePath, data);
          waveformDataRef.current = data;
          setWaveformLoaded(true);
        }
      } catch {
        if (!cancelled) setWaveformLoaded(false);
      }
    };

    loadWaveform();
    return () => { cancelled = true; };
  }, [currentSamplePath, isCurrentMidi]);

  // 仅在主题切换时重读 CSS 变量，避免每次 50ms 进度重绘触发全文档 getComputedStyle 重算
  const brandColor = useMemo(
    () => getComputedStyle(document.documentElement).getPropertyValue('--brand-primary').trim() || '#FF5A3C',
    [currentTheme],
  );

  // Draw waveform（使用统一绘制函数 + 峰值包络）
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const waveform = waveformDataRef.current;
    if (waveform && waveformLoaded) {
      const w = canvas.getBoundingClientRect().width;
      const progressX = progress * w;

      drawWaveformToCanvas(canvas, waveform, {
        accentColor: brandColor,
        isPlaying,
        progressX,
        hoverX: hoverTime !== null && duration > 0 ? (hoverTime / duration) * w : null,
      });

    } else {
      // 未加载或空闲时绘制干净的中线基准与节拍刻度，不留旧波形残影也不留白
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
      const w = Math.max(1, rect.width || 320);
      const h = Math.max(1, rect.height || 26);
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, w, h);
        const light = (document.documentElement.getAttribute('data-theme') || '') !== 'glass-dark';
        ctx.fillStyle = light ? 'rgba(120,120,128,0.3)' : 'rgba(235,235,245,0.3)';
        ctx.fillRect(0, h / 2 - 0.5, w, 1);
        ctx.fillStyle = light ? 'rgba(120,120,128,0.34)' : 'rgba(235,235,245,0.32)';
        const ticks = 64;
        for (let i = 0; i < ticks; i++) {
          const x = ((i + 0.5) / ticks) * w;
          const bh = i % 4 === 0 ? 10 : 5;
          ctx.beginPath();
          ctx.roundRect(x - 1, (h - bh) / 2, 2, bh, 1);
          ctx.fill();
        }
        if (hoverTime !== null && duration > 0) {
          ctx.fillStyle = light ? 'rgba(60,60,67,0.32)' : 'rgba(235,235,245,0.32)';
          ctx.fillRect((hoverTime / duration) * w - 0.5, 0, 1, h);
        }
      }
    }
  }, [progress, waveformLoaded, isPlaying, duration, hoverTime, brandColor]);

  const handleCanvasClick = useCallback((e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const newProgress = x / rect.width;
    seek(newProgress * duration);
  }, [duration, seek]);

  const handleWaveformKeyDown = useCallback((e: React.KeyboardEvent<HTMLCanvasElement>) => {
    if (!duration || duration <= 0) return;
    const step = Math.max(1, duration * 0.05);
    if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
      e.preventDefault();
      seek(Math.max(0, currentTime - step));
    } else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
      e.preventDefault();
      seek(Math.min(duration, currentTime + step));
    } else if (e.key === 'Home') {
      e.preventDefault();
      seek(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      seek(duration);
    }
  }, [currentTime, duration, seek]);

  // Volume is handled by the dedicated silky VolumeControl component

  const handleCanvasMouseMove = useCallback((e: React.MouseEvent<HTMLElement>) => {
    const canvas = canvasRef.current;
    if (!canvas || !duration) return;
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const ratio = x / rect.width;
    setHoverTime(ratio * duration);
    setHoverX(x);
  }, [duration]);

  const handleCanvasMouseLeave = useCallback(() => {
    setHoverTime(null);
  }, []);

  const handleTrackDragStart = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const pitchKey = currentOnlineKey ? 'online:' + currentOnlineKey : (currentSampleId != null ? 'local:' + currentSampleId : '');
    const activePitch = pitchKey ? (usePitchStore.getState().pitches[pitchKey] || 0) : 0;
    if (activePitch !== 0) {
      const customKey = usePitchStore.getState().customSourceKeys[pitchKey];
      const desc: PitchDragDescriptor = {
        pitchTargetKey: pitchKey,
        sourceCacheKey: currentOnlineKey ? ('online-preview:' + currentSamplePath) : currentSamplePath,
        originalFileName: currentSampleName || 'sample.wav',
        sourceKey: customKey || null,
        fetchBytes: currentOnlineKey
          ? (async () => {
              const cached = await ipcClient.onlineCachePreview(currentSamplePath, usePlayerStore.getState().currentOnlineSource || 'splice');
              return ipcClient.getAudioBuffer(cached.previewUrl);
            })
          : (() => ipcClient.getAudioBuffer(currentSamplePath)),
      };
      const token = getPitchedDragToken(desc, activePitch);
      if (token) {
        ipcClient.startPreparedDrag(token);
        return;
      }
      void preparePitchedDragToken(desc, activePitch);
      feedback.toast.info(t('player.pitchDragPreparing', '正在导出当前变调 WAV，请 1 秒后再次拖动'));
      return;
    }
    if (currentOnlineKey) {
      const token = getOnlineDragToken(currentOnlineKey);
      if (token) {
        ipcClient.startPreparedDrag(token);
        return;
      }
      const meta = getOnlineDragMeta(currentOnlineKey);
      if (meta) void prepareOnlineDrag(meta);
      feedback.toast.info(t('player.dragPreparing', '正在准备可拖入 DAW 的本地音频文件，请 1 秒后再次拖动'));
      return;
    }
    if (currentSampleId) ipcClient.startSampleDrag([currentSampleId]);
  }, [currentOnlineKey, currentSampleId, currentSamplePath, currentSampleName, t]);

  return (
    <div className={`${s.playerBar} ui-playerbar`} role="region" aria-label={t('player.play')} ref={playerBarRef} data-ui={uiClassTokens([s], (`${s.playerBar} ui-playerbar`))}>
      {/* Left: Transport Controls */}
      <div className={s.transport} data-ui={uiClassTokens([s], (s.transport))}>
        <button
          onClick={playPrev}
          disabled={!!currentOnlineKey}
          title={currentOnlineKey ? t('player.onlineNoQueue', '在线采样播放中，队列切换仅适用于本地库') : undefined}
          className={`${s.controlBtn} ${s.controlSmall}`}
          aria-label={t('player.prev')}
         data-ui={uiClassTokens([s], (`${s.controlBtn} ${s.controlSmall}`))}>
          <LineIcon name="backward" size={18} />
        </button>

        <button
          ref={playBtnRef}
          onClick={() => {
            if (motionEnabled() && playBtnRef.current) {
              gsap.fromTo(playBtnRef.current, { scale: 0.8 }, { scale: 1, duration: 0.36, ease: 'back.out(2.2)', clearProps: 'transform' });
            }
            isPlaying ? pause() : resume();
          }}
          className={s.playBtn}
          aria-label={isPlaying ? t('player.pause') : t('player.play')}
          aria-pressed={isPlaying}
         data-ui={uiClassTokens([s], (s.playBtn))}>
          <LineIcon name={isPlaying ? 'pause' : 'play'} size={24} />
        </button>

        <button
          onClick={playNext}
          disabled={!!currentOnlineKey}
          title={currentOnlineKey ? t('player.onlineNoQueue', '在线采样播放中，队列切换仅适用于本地库') : undefined}
          className={`${s.controlBtn} ${s.controlSmall}`}
          aria-label={t('player.next')}
         data-ui={uiClassTokens([s], (`${s.controlBtn} ${s.controlSmall}`))}>
          <LineIcon name="forward" size={18} />
        </button>
      </div>

      {/* Center: Waveform / MIDI Roll + Time */}
      <div className={s.waveformArea} data-ui={uiClassTokens([s], (s.waveformArea))}>
        <div className={s.sampleNameRow} data-player-track-name={currentOnlineKey ? 'online' : 'local'} data-ui={uiClassTokens([s], (s.sampleNameRow))}>
          {currentSampleName ? (
            <>
              <div className={s.equalizer} ref={eqRef} aria-hidden="true" data-ui={uiClassTokens([s], (s.equalizer))}>
                {[0, 1, 2, 3, 4].map(i => (
                  <span key={i} data-player-eq-bar className={s.eqBar}  data-ui={uiClassTokens([s], (s.eqBar))}/>
                ))}
              </div>
              {currentOnlineKey && <span className={s.onlineTag} data-ui={uiClassTokens([s], (s.onlineTag))}>{t('player.onlineTrack', '在线')}</span>}
              {isCurrentMidi && <span className={s.onlineTag} data-ui={uiClassTokens([s], (s.onlineTag))}>MIDI</span>}
              {isCurrentMidi && (
                <NiceSelect
                  value={midiInstrument}
                  onChange={(v) => midiSetInstrumentOverride(v as TimbreChoice)}
                  options={TIMBRE_OPTIONS.map(opt => ({ value: opt.value, label: TIMBRE_LABEL_KEYS[opt.value] ? t(TIMBRE_LABEL_KEYS[opt.value]) : opt.zh }))}
                  aria-label={t('player.midiTimbreAria', 'MIDI 试听音色')}
                  data-testid="player-midi-instrument-select"
                  menuWidth={152}
                />
              )}
              <div
                className={s.sampleName}
                data-player-song-name
                draggable={!!(currentSampleId || currentOnlineKey) && !isCurrentMidi}
                onDragStart={isCurrentMidi ? undefined : handleTrackDragStart}
                title={isCurrentMidi ? currentSampleName : t('player.dragNameToDaw', '按住拖到 DAW 直接使用')}
               data-ui={uiClassTokens([s], (s.sampleName))}>
                {currentSampleName}
              </div>
              {(currentSampleId || currentOnlineKey) && !isCurrentMidi && (
                <span
                  draggable
                  className={s.dragToDawBtn}
                  onDragStart={handleTrackDragStart}
                  title={t('player.dragToDaw', '按住拖动到 DAW')}
                  data-player-drag-handle
                 data-ui={uiClassTokens([s], (s.dragToDawBtn))}>
                  <LineIcon name="grip" size={14} />
                </span>
              )}
            </>
          ) : (
            <span className={s.idleTitle} data-ui={uiClassTokens([s], (s.idleTitle))}>{t('toolbar.readyToPlay', '准备播放')}</span>
          )}
        </div>
        <div
          className={s.waveformContainer}
          onMouseMove={isCurrentMidi ? handleCanvasMouseMove : undefined}
          onMouseLeave={isCurrentMidi ? handleCanvasMouseLeave : undefined}
         data-ui={uiClassTokens([s], (s.waveformContainer))}>
          {isCurrentMidi && currentSamplePath ? (
            <div className={s.midiLayer} data-ui={uiClassTokens([s], (s.midiLayer))}>
              <MidiShapeCanvas
                filePath={currentSamplePath}
                sampleId={currentSampleId ?? undefined}
                onSeek={t => seek(t)}
                seekable
                ariaLabel={t('player.midiRollAria', 'MIDI 播放进度卷帘')}
              />
            </div>
          ) : (
            <canvas
              ref={canvasRef}
              onClick={handleCanvasClick}
              onKeyDown={handleWaveformKeyDown}
              onMouseMove={handleCanvasMouseMove}
              onMouseLeave={handleCanvasMouseLeave}
              className={s.waveformCanvas}
              role="slider"
              aria-label={t('player.progress')}
              aria-valuemin={0}
              aria-valuemax={duration}
              aria-valuenow={currentTime}
              tabIndex={0}
             data-ui={uiClassTokens([s], (s.waveformCanvas))}/>
          )}
          {hoverTime !== null && duration > 0 && (
            <div
              className={s.hoverTooltip}
              style={{ left: Math.max(hoverX - 22, 0) }}
             data-ui={uiClassTokens([s], (s.hoverTooltip))}>
              {formatTime(hoverTime)}
            </div>
          )}
        </div>
        <div className={s.timeDisplay} data-ui={uiClassTokens([s], (s.timeDisplay))}>
          <span className={s.timeLabel} data-ui={uiClassTokens([s], (s.timeLabel))}>{formatTime(currentTime)}</span>
          <span className={s.timeLabel} data-ui={uiClassTokens([s], (s.timeLabel))}>{formatTime(duration)}</span>
        </div>
      </div>

      {/* Right: Volume + Controls */}
      <div className={s.rightControls} data-ui={uiClassTokens([s], (s.rightControls))}>
        {/* 循环播放（播放栏仅保留一键循环开关；A-B 区间状态机保留在 playerStore，供 tick 跳转 / MIDI 同步与模组 track 状态契约使用） */}
        <button
          type="button"
          onClick={() => toggleLoop()}
          className={`${s.controlBtn} ${s.controlSmall} ${s.loopBtn} ${isLooping ? s.loopBtnActive : ''}`}
          title={t('player.loop')}
          aria-label={t('player.loop')}
          aria-pressed={isLooping}
          data-testid="player-loop-toggle"
         data-ui={uiClassTokens([s], (`${s.controlBtn} ${s.controlSmall} ${s.loopBtn} ${isLooping ? s.loopBtnActive : ''}`))}>
          <LineIcon name="repeat" size={16} />
        </button>

        {/* 变速播放 */}

        <VolumeControl />
      </div>
    </div>
  );
};

export default PlayerBar;

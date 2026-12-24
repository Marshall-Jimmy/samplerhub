import { useSettingsStore } from '../../stores/settingsStore';
import { usePitchStore } from '../../stores/pitchStore';
import { usePlayerStore } from '../../stores/playerStore';
import { getPitchedDragToken, preparePitchedDragToken, type PitchDragDescriptor } from '../../services/pitchService';
import { toast } from 'sonner';
import React, { useRef, useEffect, useCallback, useState } from 'react';
import { ExportOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { handleIpcError } from '../../utils/ipcError';
import { useAudioPlayer } from '../../hooks/useAudioPlayer';
import { ipcClient } from '../../services/ipcClient';
import { getOnlineDragToken, getOnlineDragMeta, prepareOnlineDrag } from '../../utils/onlineDrag';
import { getCachedWaveformByPath, setCachedWaveformByPath, drawWaveformToCanvas } from '../../utils/waveformCache';
import { LineIcon } from '../common/LineIcon';
import s from '../../styles/components/player-bar.module.css';
import { gsap, motionEnabled, MOTION_EASE } from '../../utils/motion';
import sInline from './PlayerBar.module.css';

// 使用 Web Audio API 解码音频获取真实波形
async function decodeWithWebAudio(filePath: string): Promise<number[] | null> {
  let audioCtx: AudioContext | null = null;
  try {
    const result = await window.electronAPI.invoke('audio:getBuffer', { filePath });
    if (!result?.success || !result.data) return null;

    const binaryString = atob(result.data);
    const bytes = new Uint8Array(binaryString.length);
    for (let i = 0; i < binaryString.length; i++) {
      bytes[i] = binaryString.charCodeAt(i);
    }

    audioCtx = new AudioContext();
    const audioBuffer = await audioCtx.decodeAudioData(bytes.buffer);

    const rawData = audioBuffer.getChannelData(0);
    const SAMPLES = 200;
    const blockSize = Math.floor(rawData.length / SAMPLES);
    const waveform: number[] = [];

    for (let i = 0; i < SAMPLES; i++) {
      let sum = 0;
      for (let j = 0; j < blockSize; j++) {
        sum += Math.abs(rawData[i * blockSize + j]);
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
  } finally {
    audioCtx?.close();
  }
}

const PlayerBar: React.FC = () => {
  const { t } = useTranslation();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const waveformDataRef = useRef<number[] | null>(null);
  const currentTheme = useSettingsStore(s => s.theme);
  const [waveformLoaded, setWaveformLoaded] = useState(false);
  const [loopMenuOpen, setLoopMenuOpen] = useState(false);
  const loopMenuRef = useRef<HTMLDivElement>(null);
  const {
    currentSampleId,
    currentSampleName,
    currentSamplePath,
    currentOnlineKey,
    currentOnlineSource,
    isPlaying,
    duration,
    currentTime,
    progress,
    volume,
    isLooping,
    loopStart,
    loopEnd,
    isABLooping,
    pause,
    resume,
    seek,
    setVolume,
    toggleLoop,
    playNext,
    playPrev,
    setLoopA,
    setLoopB,
    clearABLoop,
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

  // 点击外部关闭循环下拉菜单
  useEffect(() => {
    if (!loopMenuOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (loopMenuRef.current && !loopMenuRef.current.contains(e.target as Node)) {
        setLoopMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [loopMenuOpen]);

  // 通过 IPC 从主进程获取真实波形数据（带 LRU 缓存）
  useEffect(() => {
    if (!currentSamplePath) {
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
  }, [currentSamplePath]);

  // Draw waveform（使用统一绘制函数 + 峰值包络）
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const waveform = waveformDataRef.current;
    if (waveform && waveformLoaded) {
      const w = canvas.getBoundingClientRect().width;
      const progressX = progress * w;

      const brandColor = getComputedStyle(document.documentElement).getPropertyValue('--brand-primary').trim() || '#FF5A3C';
      drawWaveformToCanvas(canvas, waveform, {
        accentColor: brandColor,
        isPlaying,
        progressX,
        hoverX: hoverTime !== null ? (hoverTime / duration) * w : null,
      });

      // A-B 循环标记叠加绘制
      const ctx = canvas.getContext('2d');
      if (ctx && (loopStart !== null || loopEnd !== null) && duration > 0) {
        const rect = canvas.getBoundingClientRect();
        const dpr = window.devicePixelRatio || 1;
        ctx.save();
        ctx.scale(1 / dpr, 1 / dpr); // reset scale to draw in CSS pixels
        ctx.scale(dpr, dpr);
        const cw = rect.width;
        const ch = rect.height;

        if (loopStart !== null && loopEnd !== null) {
          const aX = (loopStart / duration) * cw;
          const bX = (loopEnd / duration) * cw;
          ctx.fillStyle = brandColor + '22';
          ctx.fillRect(aX, 0, bX - aX, ch);
          ctx.fillStyle = brandColor;
          ctx.fillRect(aX - 1, 0, 2, ch);
          ctx.fillRect(bX - 1, 0, 2, ch);
        } else if (loopStart !== null) {
          const aX = (loopStart / duration) * cw;
          ctx.fillStyle = brandColor;
          ctx.fillRect(aX - 1, 0, 2, ch);
        }
        ctx.restore();
      }
    }
  }, [progress, waveformLoaded, isPlaying, loopStart, loopEnd, isABLooping, duration, hoverTime, currentTheme]);

  const handleCanvasClick = useCallback((e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const newProgress = x / rect.width;
    seek(newProgress * duration);
  }, [duration, seek]);

  const handleVolumeChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    setVolume(Number(e.target.value) / 100);
  }, [setVolume]);

  const handleCanvasMouseMove = useCallback((e: React.MouseEvent<HTMLCanvasElement>) => {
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
      toast.info('正在导出当前变调 WAV，请 1 秒后再次拖动');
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
      toast.info(t('player.dragPreparing', '正在准备可拖入 DAW 的本地音频文件，请 1 秒后再次拖动'));
      return;
    }
    if (currentSampleId) ipcClient.startSampleDrag([currentSampleId]);
  }, [currentOnlineKey, currentSampleId, currentSamplePath, currentSampleName, t]);

  return (
    <div className={`${s.playerBar} ui-playerbar`} role="region" aria-label={t('player.play')} ref={playerBarRef}>
      {/* Left: Transport Controls */}
      <div className={s.transport}>
        <button
          onClick={playPrev}
          disabled={!!currentOnlineKey}
          title={currentOnlineKey ? t('player.onlineNoQueue', '在线采样播放中，队列切换仅适用于本地库') : undefined}
          className={`${s.controlBtn} ${s.controlSmall}`}
          aria-label={t('player.prev')}
        >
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
        >
          <LineIcon name={isPlaying ? 'pause' : 'play'} size={24} />
        </button>

        <button
          onClick={playNext}
          disabled={!!currentOnlineKey}
          title={currentOnlineKey ? t('player.onlineNoQueue', '在线采样播放中，队列切换仅适用于本地库') : undefined}
          className={`${s.controlBtn} ${s.controlSmall}`}
          aria-label={t('player.next')}
        >
          <LineIcon name="forward" size={18} />
        </button>
      </div>

      {/* Center: Waveform + Time */}
      <div className={s.waveformArea}>
        {currentSampleName && (
          <div className={s.sampleNameRow} data-player-track-name={currentOnlineKey ? 'online' : 'local'}>
            <div className={s.equalizer} ref={eqRef} aria-hidden="true">
              {[0, 1, 2, 3, 4].map(i => (
                <span key={i} data-player-eq-bar className={s.eqBar} />
              ))}
            </div>
            {currentOnlineKey && <span className={s.onlineTag}>{t('player.onlineTrack', '在线')}</span>}
            <div
              className={s.sampleName}
              data-player-song-name
              draggable={!!(currentSampleId || currentOnlineKey)}
              onDragStart={handleTrackDragStart}
              title={t('player.dragNameToDaw', '按住拖到 DAW 直接使用')}
            >
              {currentSampleName}
            </div>
            {(currentSampleId || currentOnlineKey) && (
              <span
                draggable
                className={s.dragToDawBtn}
                onDragStart={handleTrackDragStart}
                title={t('player.dragToDaw', '按住拖动到 DAW')}
                data-player-drag-handle
              >
                <LineIcon name="grip" size={14} />
              </span>
            )}
          </div>
        )}
        <div className={s.waveformContainer}>
          <canvas
            ref={canvasRef}
            onClick={handleCanvasClick}
            onMouseMove={handleCanvasMouseMove}
            onMouseLeave={handleCanvasMouseLeave}
            className={s.waveformCanvas}
            role="slider"
            aria-label={t('player.progress')}
            aria-valuemin={0}
            aria-valuemax={duration}
            aria-valuenow={currentTime}
            tabIndex={0}
          />
          {hoverTime !== null && (
            <div
              className={s.hoverTooltip}
              style={{ left: Math.min(Math.max(hoverX - 20, 0), 200) }}
            >
              {formatTime(hoverTime)}
            </div>
          )}
        </div>
        <div className={s.timeDisplay}>
          <span className={s.timeLabel}>{formatTime(currentTime)}</span>
          <span className={s.timeLabel}>{formatTime(duration)}</span>
        </div>
      </div>

      {/* Right: Volume + Controls */}
      <div className={s.rightControls}>
        {/* 循环按钮 + A-B 循环下拉菜单 */}
        <div className={s.loopMenu} ref={loopMenuRef}>
          <button
            onClick={() => {
              if (!loopMenuOpen) {
                setLoopMenuOpen(true);
              } else {
                setLoopMenuOpen(false);
                toggleLoop();
              }
            }}
            className={`${s.controlBtn} ${s.controlSmall} ${s.loopBtn} ${isLooping ? s.loopBtnActive : ''}`}
            title={t('player.loop')}
            aria-label={t('player.loop')}
            aria-pressed={isLooping}
            aria-expanded={loopMenuOpen}
            aria-haspopup="true"
          >
            <LineIcon name="repeat" size={16} />
          </button>

          {/* A-B 循环下拉面板 */}
          <div className={`${s.loopDropdown} ${loopMenuOpen ? s.loopDropdownOpen : ''}`}>
            <div className={s.loopDropdownItem}>
              <button
                onClick={() => { toggleLoop(); setLoopMenuOpen(false); }}
                className={`${s.loopDropdownBtn} ${isLooping ? s.loopDropdownBtnActive : ''}`}
              >
                <LineIcon name="repeat" size={13} />
                <span>{t('player.loop')}</span>
              </button>
            </div>
            <div className={s.loopDropdownDivider} />
            <div className={s.loopDropdownItem}>
              <button
                onClick={() => { if (isABLooping) { clearABLoop(); } else { setLoopA(); } setLoopMenuOpen(false); }}
                className={`${s.loopDropdownBtn} ${loopStart !== null ? s.loopDropdownBtnActive : ''}`}
              >
                A
              </button>
              <button
                onClick={() => { setLoopB(); setLoopMenuOpen(false); }}
                className={`${s.loopDropdownBtn} ${loopEnd !== null ? s.loopDropdownBtnActive : ''}`}
              >
                B
              </button>
              {isABLooping && currentSamplePath && (
                <button
                  onClick={async () => {
                    try {
                      const outputPath = await ipcClient.exportSelection(currentSamplePath, loopStart!, loopEnd!);
                      toast.success(t('player.exportSuccess', { path: outputPath }));
                    } catch (err) { handleIpcError(err); }
                    setLoopMenuOpen(false);
                  }}
                  className={s.loopDropdownBtn}
                  title={t('player.exportSelection')}
                >
                  <ExportOutlined className={sInline.c1} />
                </button>
              )}
            </div>
          </div>
        </div>

        {/* A-B 循环（独立显示，>1024px 时可见） */}
        <div className={s.abLoop}>
          <button
            onClick={isABLooping ? clearABLoop : setLoopA}
            className={`${s.controlBtn} ${s.abBtn} ${loopStart !== null ? s.abBtnActive : ''}`}
            title={isABLooping ? t('player.clearABLoop') : t('player.setLoopA')}
            aria-label={isABLooping ? t('player.clearABLoop') : t('player.setLoopA')}
            aria-pressed={loopStart !== null}
          >
            A
          </button>
          <button
            onClick={setLoopB}
            className={`${s.controlBtn} ${s.abBtn} ${loopEnd !== null ? s.abBtnActive : ''}`}
            title={t('player.setLoopB')}
            aria-label={t('player.setLoopB')}
            aria-pressed={loopEnd !== null}
          >
            B
          </button>
          {isABLooping && currentSamplePath && (
            <button
              onClick={async () => {
                try {
                  const outputPath = await ipcClient.exportSelection(currentSamplePath, loopStart!, loopEnd!);
                  toast.success(t('player.exportSuccess', { path: outputPath }));
                } catch (err) { handleIpcError(err); }
              }}
              className={`${s.controlBtn} ${s.abBtn}`}
              title={t('player.exportSelection')}
              aria-label={t('player.exportSelection')}
            >
              <ExportOutlined className={sInline.c1} />
            </button>
          )}
        </div>

        {/* 变速播放 */}

        <div className={s.volumeControl}>
          <LineIcon name="speaker" size={16} className={s.volumeIcon} />
          <input
            type="range"
            min={0}
            max={100}
            value={Math.round(volume * 100)}
            onChange={handleVolumeChange}
            className={s.volumeSlider}
            aria-label={t('player.volume')}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(volume * 100)}
          />
        </div>
      </div>
    </div>
  );
};

export default PlayerBar;

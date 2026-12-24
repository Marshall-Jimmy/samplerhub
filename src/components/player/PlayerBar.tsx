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
import VolumeControl from './VolumeControl';
import MidiShapeCanvas from '../midi/MidiShapeCanvas';
import { TIMBRE_OPTIONS, type TimbreChoice } from '../../services/midi/midiTimbres';
import { midiSetInstrumentOverride } from '../../hooks/useMidiPreview';

const SHORT_TIMBRE_LABELS: Record<string, string> = {
  auto: '智能音色',
  tonalhat: '音调镲',
  piano: '钢琴',
  epiano: '电钢琴',
  bass: '贝斯',
  strings: '弦乐',
  lead: 'Lead',
  pad: 'Pad',
  pluck: '拨弦',
  mallet: '马林巴',
  organ: '风琴',
  brass: '铜管',
  flute: '长笛',
  drums: '鼓组',
};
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
  const midiInstrument = useSettingsStore(s => s.midiInstrument) || 'auto';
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
    isLooping,
    loopStart,
    loopEnd,
    isABLooping,
    pause,
    resume,
    seek,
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
  }, [progress, waveformLoaded, isPlaying, loopStart, loopEnd, isABLooping, duration, hoverTime, currentTheme]);

  const handleCanvasClick = useCallback((e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const newProgress = x / rect.width;
    seek(newProgress * duration);
  }, [duration, seek]);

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

      {/* Center: Waveform / MIDI Roll + Time */}
      <div className={s.waveformArea}>
        <div className={s.sampleNameRow} data-player-track-name={currentOnlineKey ? 'online' : 'local'}>
          {currentSampleName ? (
            <>
              <div className={s.equalizer} ref={eqRef} aria-hidden="true">
                {[0, 1, 2, 3, 4].map(i => (
                  <span key={i} data-player-eq-bar className={s.eqBar} />
                ))}
              </div>
              {currentOnlineKey && <span className={s.onlineTag}>{t('player.onlineTrack', '在线')}</span>}
              {isCurrentMidi && <span className={s.onlineTag}>MIDI</span>}
              {isCurrentMidi && (
                <select
                  className={s.midiTimbreSelect}
                  value={midiInstrument}
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) => { midiSetInstrumentOverride(e.target.value as TimbreChoice); }}
                  aria-label="MIDI 试听音色"
                  data-testid="player-midi-instrument-select"
                >
                  {TIMBRE_OPTIONS.map(opt => (
                    <option key={opt.value} value={opt.value}>
                      {SHORT_TIMBRE_LABELS[opt.value] || opt.zh}
                    </option>
                  ))}
                </select>
              )}
              <div
                className={s.sampleName}
                data-player-song-name
                draggable={!!(currentSampleId || currentOnlineKey) && !isCurrentMidi}
                onDragStart={isCurrentMidi ? undefined : handleTrackDragStart}
                title={isCurrentMidi ? currentSampleName : t('player.dragNameToDaw', '按住拖到 DAW 直接使用')}
              >
                {currentSampleName}
              </div>
              {(currentSampleId || currentOnlineKey) && !isCurrentMidi && (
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
            </>
          ) : (
            <span className={s.idleTitle}>{t('toolbar.readyToPlay', '准备播放')}</span>
          )}
        </div>
        <div
          className={s.waveformContainer}
          onMouseMove={isCurrentMidi ? handleCanvasMouseMove : undefined}
          onMouseLeave={isCurrentMidi ? handleCanvasMouseLeave : undefined}
        >
          {isCurrentMidi && currentSamplePath ? (
            <div className={s.midiLayer}>
              <MidiShapeCanvas
                filePath={currentSamplePath}
                sampleId={currentSampleId ?? undefined}
                onSeek={t => seek(t)}
                seekable
                ariaLabel="MIDI 播放进度卷帘"
              />
            </div>
          ) : (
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
          )}
          {hoverTime !== null && duration > 0 && (
            <div
              className={s.hoverTooltip}
              style={{ left: Math.max(hoverX - 22, 0) }}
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

        <VolumeControl />
      </div>
    </div>
  );
};

export default PlayerBar;

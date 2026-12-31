/**
 * 缩略 MIDI 音符形状画布
 * 用于列表行、波形行、网格卡片与底部播放栏：懒加载音符数据，实时播放进度通过 rAF 直接绘制。
 */
import { uiClassTokens } from '../../utils/uiClassTokens'
import React, { useRef, useEffect, useState, useCallback } from 'react';
import { tr } from '../../i18n/uiLang';
import { useMidiShape } from '../../services/midiShapeCache';
import { drawMidiShape } from '../../utils/midiDraw';
import { usePlayerStore } from '../../stores/playerStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { midiGetClock } from '../../hooks/useMidiPreview';
import s from './MidiShapeCanvas.module.css';

interface MidiShapeCanvasProps {
  filePath: string;
  sampleId?: number;
  accentColor?: string;
  bpm?: number | null;
  className?: string;
  /** 点击时：若正在播放该样本则跳转进度，否则触发 onActivate（或播放） */
  onActivate?: () => void;
  onSeek?: (time: number) => void;
  seekable?: boolean;
  ariaLabel?: string;
  /** 分类属于鼓组（MIDI Drum 等）时按鼓组配色与律动造型渲染 */
  drumHint?: boolean;
}

export const MidiShapeCanvas: React.FC<MidiShapeCanvasProps> = ({
  filePath,
  sampleId,
  accentColor,
  bpm,
  className,
  onActivate,
  onSeek,
  seekable = false,
  ariaLabel,
  drumHint = false,
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [hoverX, setHoverX] = useState<number | null>(null);
  const currentTheme = useSettingsStore(st => st.theme);

  const isCurrent = usePlayerStore(st => sampleId != null && st.currentSampleId === sampleId);
  const isPlayingCurrent = usePlayerStore(st => sampleId != null && st.currentSampleId === sampleId && st.isPlaying);

  const { shape, loaded } = useMidiShape(filePath, visible, bpm);

  // 可视区域懒加载
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const io = new IntersectionObserver(
      entries => { for (const e of entries) if (e.isIntersecting) { setVisible(true); io.disconnect(); } },
      { rootMargin: '160px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  const drawNow = useCallback(() => {
    const cv = canvasRef.current;
    if (!cv) return;
    let progress: number | null = null;
    let playing = false;
    if (isCurrent && shape) {
      const st = usePlayerStore.getState();
      const clk = midiGetClock();
      const dur = clk.duration > 0 ? clk.duration : (st.duration > 0 ? st.duration : shape.duration);
      const pos = clk.filePath === filePath ? clk.position : st.currentTime;
      progress = dur > 0 ? Math.min(1, Math.max(0, pos / dur)) : 0;
      playing = st.isPlaying && clk.playing;
    }
    drawMidiShape(cv, shape, {
      compact: true,
      accentColor,
      progress: playing || (progress !== null && progress > 0) ? progress : null,
      isPlaying: playing,
      hoverX,
      forceDrumPalette: drumHint,
    });
  }, [shape, isCurrent, accentColor, hoverX, drumHint]);

  // 尺寸、数据、主题、悬停变化时重绘
  useEffect(() => {
    drawNow();
  }, [drawNow, loaded, currentTheme]);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => drawNow());
    ro.observe(el);
    return () => ro.disconnect();
  }, [drawNow]);

  // 播放时的实时进度动画（仅在正在播放时跑 rAF，直接画到 canvas）
  useEffect(() => {
    if (!isPlayingCurrent) return;
    let raf = 0;
    const loop = () => {
      drawNow();
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [drawNow, isPlayingCurrent]);

  const handleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    e.stopPropagation();
    if (seekable && isCurrent && onSeek) {
      const rect = e.currentTarget.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      const dur = usePlayerStore.getState().duration || shape?.duration || 0;
      onSeek(ratio * dur);
    } else if (onActivate) {
      onActivate();
    }
  };

  return (
    <div ref={wrapRef} className={`${s.wrap} ${className || ''}`} data-midi-shape="true" data-ui={uiClassTokens([s], (`${s.wrap} ${className || ''}`))}>
      <canvas
        ref={canvasRef}
        className={`${s.canvas} ${seekable || onActivate ? s.clickable : ''}`}
        onClick={handleClick}
        onMouseMove={e => {
          const r = e.currentTarget.getBoundingClientRect();
          setHoverX(e.clientX - r.left);
        }}
        onMouseLeave={() => setHoverX(null)}
        role="img"
        aria-label={ariaLabel || (shape ? tr('MIDI 音符序列，共 {{count}} 个音符', 'MIDI note sequence, {{count}} notes').replace('{{count}}', String(shape.noteCount)) : tr('MIDI 音符序列', 'MIDI note sequence'))}
       data-ui={uiClassTokens([s], (`${s.canvas} ${seekable || onActivate ? s.clickable : ''}`))}/>
      {loaded && shape && shape.notes.length === 0 && (
        <span className={s.emptyHint} data-ui={uiClassTokens([s], (s.emptyHint))}>MIDI</span>
      )}
    </div>
  );
};

export default MidiShapeCanvas;

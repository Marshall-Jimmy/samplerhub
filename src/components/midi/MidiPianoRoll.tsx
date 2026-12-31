/**
 * MIDI 钢琴卷帘组件（完整详情视图）
 * 自适应宽度、深浅主题自适应、悬停音符详情气泡、播放进度光柱与实时琴键点亮。
 */
import { uiClassTokens } from '../../utils/uiClassTokens'
import React, { useRef, useEffect, useMemo, useState, useCallback } from 'react';
import { tr } from '../../i18n/uiLang';
import { buildMidiShape, useMidiShape, type MidiShapeModel } from '../../services/midiShapeCache';
import { drawMidiShape, hitTestNote, noteName } from '../../utils/midiDraw';
import { usePlayerStore } from '../../stores/playerStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { midiGetClock } from '../../hooks/useMidiPreview';
import s from './MidiPianoRoll.module.css';

interface NoteData {
  midi: number;
  time: number;
  duration: number;
  velocity: number;
  name: string;
}

interface TrackData {
  name: string;
  channel: number;
  notes: NoteData[];
  instrument: string | null;
}

interface MidiPianoRollProps {
  tracks?: TrackData[];
  duration?: number;
  filePath?: string;
  sampleId?: number;
  bpm?: number | null;
  height?: number;
  visibleTracks?: Set<number> | null;
  drumHint?: boolean;
  onNoteHover?: (info: { name: string; time: number; dur: number; vel: number } | null) => void;
}

export const MidiPianoRoll: React.FC<MidiPianoRollProps> = ({
  tracks,
  duration,
  filePath,
  sampleId,
  bpm,
  height = 216,
  visibleTracks = null,
  drumHint = false,
}) => {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(360);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [hoverPos, setHoverPos] = useState<{ x: number; y: number } | null>(null);
  const currentTheme = useSettingsStore(st => st.theme);

  const isCurrent = usePlayerStore(st => sampleId != null && st.currentSampleId === sampleId);
  const isPlayingCurrent = usePlayerStore(st => sampleId != null && st.currentSampleId === sampleId && st.isPlaying);

  const { shape: cachedShape } = useMidiShape(filePath, !!filePath && !tracks, bpm);

  const model: MidiShapeModel | null = useMemo(() => {
    if (filePath) return cachedShape ?? (tracks ? buildMidiShape({ duration: duration || 0, tracks }, bpm) : null);
    return tracks ? buildMidiShape({ duration: duration || 0, tracks }, bpm) : null;
  }, [filePath, cachedShape, tracks, duration, bpm]);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const measure = () => setWidth(Math.max(120, Math.floor(el.clientWidth)));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const drawNow = useCallback(() => {
    const cv = canvasRef.current;
    if (!cv || !model) return;
    let progress: number | null = null;
    let playing = false;
    if (isCurrent) {
      const st = usePlayerStore.getState();
      const clk = midiGetClock();
      const dur = clk.duration > 0 ? clk.duration : (st.duration > 0 ? st.duration : model.duration);
      const pos = clk.filePath === filePath ? clk.position : st.currentTime;
      progress = dur > 0 ? Math.min(1, Math.max(0, pos / dur)) : 0;
      playing = st.isPlaying && clk.playing;
    }
    drawMidiShape(cv, model, {
      compact: false,
      showKeyboard: true,
      visibleTracks,
      progress: playing || (progress !== null && progress > 0) ? progress : null,
      isPlaying: playing,
      hoverNoteIndex: hoverIdx,
      forceDrumPalette: drumHint,
    });
  }, [model, isCurrent, visibleTracks, hoverIdx, drumHint]);

  useEffect(() => {
    drawNow();
  }, [drawNow, width, height, currentTheme]);

  useEffect(() => {
    if (!isPlayingCurrent) return;
    let raf = 0;
    const loop = () => {
      drawNow();
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [isPlayingCurrent, drawNow]);

  const handleMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!model || !canvasRef.current) return;
    const idx = hitTestNote(canvasRef.current, model, {
      clientX: e.clientX,
      clientY: e.clientY,
      showKeyboard: true,
      compact: false,
      visibleTracks,
    });
    setHoverIdx(idx);
    const rect = canvasRef.current.getBoundingClientRect();
    setHoverPos({ x: e.clientX - rect.left, y: e.clientY - rect.top });
  };

  const handleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!model || !canvasRef.current) return;
    const rect = canvasRef.current.getBoundingClientRect();
    const x = e.clientX - rect.left;
    if (x < 38) return; // 键盘区域不触发跳转
    const ratio = Math.max(0, Math.min(1, (x - 38) / Math.max(1, rect.width - 42)));
    const time = ratio * model.duration;
    const st = usePlayerStore.getState();
    if (sampleId != null && st.currentSampleId === sampleId) {
      st.seek(time);
    }
  };

  const hoveredNote = hoverIdx !== null && model ? model.notes[hoverIdx] : null;

  return (
    <div ref={wrapRef} className={s.wrapper} style={{ height }} data-ui={uiClassTokens([s], (s.wrapper))}>
      {model && model.notes.length > 0 ? (
        <canvas
          ref={canvasRef}
          className={s.canvas}
          style={{ width, height }}
          onMouseMove={handleMove}
          onMouseLeave={() => { setHoverIdx(null); setHoverPos(null); }}
          onClick={handleClick}
         data-ui={uiClassTokens([s], (s.canvas))}/>
      ) : (
        <div className={s.empty} data-ui={uiClassTokens([s], (s.empty))}>{filePath ? tr('正在解析音符…', 'Parsing notes…') : tr('暂无音符数据', 'No note data')}</div>
      )}
      {hoveredNote && hoverPos && (
        <div
          className={s.tooltip}
          style={{
            left: Math.min(Math.max(42, hoverPos.x - 48), Math.max(46, width - 158)),
            top: Math.max(4, hoverPos.y - 52),
          }}
         data-ui={uiClassTokens([s], (s.tooltip))}>
          <span className={s.tipPitch} data-ui={uiClassTokens([s], (s.tipPitch))}>{hoveredNote.name || noteName(hoveredNote.midi)}</span>
          <span className={s.tipMeta} data-ui={uiClassTokens([s], (s.tipMeta))}>
            {tr('力度', 'Velocity')} {Math.round(hoveredNote.vel * 127)} · {hoveredNote.dur.toFixed(2)}s
          </span>
        </div>
      )}
    </div>
  );
};

export default MidiPianoRoll;

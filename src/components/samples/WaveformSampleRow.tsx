import { uiClassTokens } from '../../utils/uiClassTokens'
import { tr } from '../../i18n/uiLang';
import { getSampleCategoryName } from '../../utils/sampleFields';
import React, { useState, useCallback } from 'react';
import { HeartOutlined, HeartFilled, CaretRightOutlined, PauseOutlined } from '@ant-design/icons';
import CategoryIcon from '../common/CategoryIcon';
import { MidiShapeCanvas } from '../midi/MidiShapeCanvas';
import type { Sample } from '@shared/types/sample.types';
import { getCategoryColor } from '../../utils/categoryColors';
import { formatDuration } from '../../utils/format';
import { usePlayerStore } from '../../stores/playerStore';
import { useSampleWaveform } from '../../hooks/useSampleWaveform';
import s from '../../styles/components/waveform-sample-row.module.css';
import sInline from './WaveformSampleRow.module.css';

interface WaveformSampleRowProps {
  sample: Sample;
  isPlaying?: boolean;
  currentTime: number;
  isSelected: boolean;
  isMultiSelectMode: boolean;
  index?: number;
  onPlay: (id: number) => void;
  onFavorite: (id: number) => void;
  onSelect: (id: number, index: number, e: React.MouseEvent) => void;
  onSeek: (id: number, time: number) => void;
  onContextMenu?: (e: React.MouseEvent, sample: Sample) => void;
  onNativeDragStart?: (id: number) => void;
  /** 页面内投放目标（如相似音弹窗）打开时接管拖拽 */
  onInternalSampleDrag?: (e: React.DragEvent, sampleId: number) => void;
}

const WaveformSampleRow: React.FC<WaveformSampleRowProps> = ({
  sample,
  isSelected,
  isMultiSelectMode,
  index = 0,
  onPlay,
  onFavorite,
  onSelect,
  onSeek,
  onContextMenu,
  onNativeDragStart,
  onInternalSampleDrag,
}) => {
  const isPlaying = usePlayerStore(st => st.currentSampleId === sample.id && st.isPlaying);
  const [hoverX, setHoverX] = useState<number | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const catName = getSampleCategoryName(sample.category, 'uncategorized').toLowerCase();
  const accentColor = getCategoryColor(catName);

  const canvasRef = useSampleWaveform({
    sampleId: sample.id,
    waveformData: sample.waveformData,
    filePath: sample.filePath,
    isAudio: sample.fileType !== 'midi',
    accentColor,
    isPlaying,
    duration: sample.duration || 0,
    hoverX,
  });

  const handleCanvasClick = useCallback((e: React.MouseEvent<HTMLCanvasElement>) => {
    e.stopPropagation();
    if (sample.duration <= 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const time = ((e.clientX - rect.left) / rect.width) * sample.duration;
    onSeek(sample.id, time);
  }, [sample.id, sample.duration, onSeek]);

  const handleClick = useCallback((e: React.MouseEvent) => {
    if (e.ctrlKey || e.metaKey || e.shiftKey || isMultiSelectMode) onSelect(sample.id, index, e);
    else onPlay(sample.id);
  }, [isMultiSelectMode, sample.id, index, onSelect, onPlay]);

  const handleDragStart = useCallback((e: React.DragEvent) => {
    if (sample.fileType !== 'audio') {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (onInternalSampleDrag) {
      onInternalSampleDrag(e, sample.id);
      setIsDragging(true);
      return;
    }
    e.preventDefault(); e.stopPropagation();
    onNativeDragStart?.(sample.id);
    setIsDragging(true);
  }, [sample.fileType, sample.id, onNativeDragStart, onInternalSampleDrag]);

  return (
    <div
      draggable={sample.fileType === 'audio' && !!onNativeDragStart}
      onDragStart={handleDragStart}
      onDragEnd={() => setIsDragging(false)}
      onClick={handleClick}
      onContextMenu={onContextMenu ? (e) => onContextMenu(e, sample) : undefined}
      className={`${s.row} ${isSelected ? s.rowSelected : ''} ${isPlaying ? s.rowPlaying : ''} ${isDragging ? s.rowDragging : ''}`}
     data-ui={uiClassTokens([s, sInline], (`${s.row} ${isSelected ? s.rowSelected : ''} ${isPlaying ? s.rowPlaying : ''} ${isDragging ? s.rowDragging : ''}`))}>
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); onPlay(sample.id); }}
        className={`${s.playBtn} ${isPlaying ? s.playBtnPlaying : ''}`}
        aria-label={isPlaying ? 'Pause' : 'Play'}
       data-ui={uiClassTokens([s, sInline], (`${s.playBtn} ${isPlaying ? s.playBtnPlaying : ''}`))}>
        {isPlaying ? <PauseOutlined /> : <CaretRightOutlined className={sInline.c1} data-ui="c1" />}
      </button>

      <span className={s.catIcon} style={{ color: accentColor }} data-ui={uiClassTokens([s, sInline], (s.catIcon))}>
        <CategoryIcon name={catName} size={14} stroke={1.7} color={accentColor} />
      </span>

      <div className={s.nameCol} data-ui={uiClassTokens([s, sInline], (s.nameCol))}>
        <div className={`${s.name} ${isPlaying ? s.namePlaying : ''}`} data-ui={uiClassTokens([s, sInline], (`${s.name} ${isPlaying ? s.namePlaying : ''}`))}>{sample.fileName.replace(/\.[^/.]+$/, '')}</div>
        <div className={s.subInfo} data-ui={uiClassTokens([s, sInline], (s.subInfo))}>
          {sample.bpm != null && <span>{Math.round(sample.bpm)} BPM</span>}
          {sample.key && <span className={sInline.c2} data-ui={uiClassTokens([s, sInline], (sInline.c2))}>{sample.key}</span>}
          <span className={sInline.c3} data-ui={uiClassTokens([s, sInline], (sInline.c3))}>{sample.fileType === 'midi' ? 'MIDI' : sample.fileName.split('.').pop()?.toUpperCase()}</span>
        </div>
      </div>

      <div className={s.waveformCol} data-ui={uiClassTokens([s, sInline], (s.waveformCol))}>
        {sample.fileType === 'midi' ? (
          <MidiShapeCanvas
            filePath={sample.filePath}
            sampleId={sample.id}
            accentColor={accentColor}
            bpm={sample.bpm}
            onActivate={() => onPlay(sample.id)}
            onSeek={t => onSeek(sample.id, t)}
            seekable
            drumHint={catName.includes('drum') || catName.includes('percussion')}
            ariaLabel={`${sample.fileName} ${tr('MIDI 音符序列', 'MIDI note sequence')}`}
          />
        ) : (
          <canvas
            ref={canvasRef}
            onClick={handleCanvasClick}
            onMouseMove={e => setHoverX(e.clientX - e.currentTarget.getBoundingClientRect().left)}
            onMouseLeave={() => setHoverX(null)}
            className={s.waveform}
           data-ui={uiClassTokens([s, sInline], (s.waveform))}/>
        )}
      </div>

      <span className={s.duration} data-ui={uiClassTokens([s, sInline], (s.duration))}>{sample.duration > 0 ? formatDuration(sample.duration) : '--'}</span>

      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); onFavorite(sample.id); }}
        className={`${s.favBtn} ${sample.isFavorite ? s.favBtnActive : ''}`}
        aria-label="Favorite"
       data-ui={uiClassTokens([s, sInline], (`${s.favBtn} ${sample.isFavorite ? s.favBtnActive : ''}`))}>
        {sample.isFavorite ? <HeartFilled /> : <HeartOutlined />}
      </button>
    </div>
  );
};

export default React.memo(WaveformSampleRow);

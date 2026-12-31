import { uiClassTokens } from '../../utils/uiClassTokens'
import { tr } from '../../i18n/uiLang';
import { getSampleCategoryName } from '../../utils/sampleFields';
import React, { useState, useCallback } from 'react';
import { HeartOutlined, HeartFilled } from '@ant-design/icons';
import CategoryIcon from '../common/CategoryIcon';
import { MidiShapeCanvas } from '../midi/MidiShapeCanvas';
import type { Sample } from '@shared/types/sample.types';
import { getCategoryColor } from '../../utils/categoryColors';
import { usePlayerStore } from '../../stores/playerStore';
import { useSampleWaveform } from '../../hooks/useSampleWaveform';
import s from '../../styles/components/grid-sample-card.module.css';
import sInline from './GridSampleCard.module.css';

interface GridSampleCardProps {
  sample: Sample;
  isPlaying?: boolean;
  isSelected: boolean;
  isMultiSelectMode: boolean;
  index?: number;
  onPlay: (id: number) => void;
  onFavorite: (id: number) => void;
  onSelect: (id: number, index: number, e: React.MouseEvent) => void;
  onContextMenu?: (e: React.MouseEvent, sample: Sample) => void;
  onNativeDragStart?: (id: number) => void;
  /** 页面内投放目标（如相似音弹窗）打开时接管拖拽，走 HTML5 dataTransfer 而非原生 startDrag */
  onInternalSampleDrag?: (e: React.DragEvent, sampleId: number) => void;
}

const GridSampleCard: React.FC<GridSampleCardProps> = ({
  sample,
  isSelected,
  isMultiSelectMode,
  index = 0,
  onPlay,
  onFavorite,
  onSelect,
  onContextMenu,
  onNativeDragStart,
  onInternalSampleDrag,
}) => {
  const isPlaying = usePlayerStore(st => st.currentSampleId === sample.id && st.isPlaying);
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
  });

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
    e.preventDefault();
    e.stopPropagation();
    onNativeDragStart?.(sample.id);
    setIsDragging(true);
  }, [sample.fileType, sample.id, onNativeDragStart, onInternalSampleDrag]);

  const handleDragEnd = useCallback(() => setIsDragging(false), []);

  const handleClick = useCallback((e: React.MouseEvent) => {
    if (e.ctrlKey || e.metaKey || e.shiftKey || isMultiSelectMode) {
      onSelect(sample.id, index, e);
    } else {
      onPlay(sample.id);
    }
  }, [isMultiSelectMode, sample.id, index, onSelect, onPlay]);

  return (
    <div
      draggable={sample.fileType === 'audio' && !!onNativeDragStart}
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
      onClick={handleClick}
      onContextMenu={onContextMenu ? (e) => onContextMenu(e, sample) : undefined}
      style={{ '--card-accent': accentColor } as React.CSSProperties}
      className={`${s.card} ${isSelected ? s.cardSelected : ''} ${isPlaying ? s.cardPlaying : ''} ${isDragging ? s.cardDragging : ''}`}
     data-ui={uiClassTokens([s, sInline], (`${s.card} ${isSelected ? s.cardSelected : ''} ${isPlaying ? s.cardPlaying : ''} ${isDragging ? s.cardDragging : ''}`))}>
      <div className={s.accentBar} style={{ background: isPlaying ? 'var(--brand-primary)' : accentColor }}  data-ui={uiClassTokens([s, sInline], (s.accentBar))}/>

      {/* Top row: category chip + favorite */}
      <div className={s.topRow} data-ui={uiClassTokens([s, sInline], (s.topRow))}>
        <span className={s.catChip} style={{ color: accentColor }} data-ui={uiClassTokens([s, sInline], (s.catChip))}>
          <CategoryIcon name={catName} size={11} stroke={2} color={accentColor} />
          <span className={sInline.c1} data-ui={uiClassTokens([s, sInline], (sInline.c1))}>{getSampleCategoryName(sample.category, 'Uncategorized')}</span>
        </span>
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); onFavorite(sample.id); }}
          className={`${s.favBtn} ${sample.isFavorite ? s.favBtnVisible : ''}`}
          aria-label={sample.isFavorite ? 'Unfavorite' : 'Favorite'}
         data-ui={uiClassTokens([s, sInline], (`${s.favBtn} ${sample.isFavorite ? s.favBtnVisible : ''}`))}>
          {sample.isFavorite ? <HeartFilled /> : <HeartOutlined />}
        </button>
      </div>

      {/* Waveform / MIDI Shape */}
      <div className={s.waveBox} data-ui={uiClassTokens([s, sInline], (s.waveBox))}>
        {sample.fileType === 'midi' ? (
          <MidiShapeCanvas
            filePath={sample.filePath}
            sampleId={sample.id}
            accentColor={accentColor}
            bpm={sample.bpm}
            onActivate={() => onPlay(sample.id)}
            drumHint={catName.includes('drum') || catName.includes('percussion')}
            ariaLabel={`${sample.fileName} ${tr('MIDI 音符序列', 'MIDI note sequence')}`}
          />
        ) : (
          <canvas ref={canvasRef} className={s.waveform}  data-ui={uiClassTokens([s, sInline], (s.waveform))}/>
        )}
      </div>

      {/* Info */}
      <div className={s.info} data-ui={uiClassTokens([s, sInline], (s.info))}>
        <span className={`${s.name} ${isPlaying ? s.namePlaying : ''}`} title={sample.fileName} data-ui={uiClassTokens([s, sInline], (`${s.name} ${isPlaying ? s.namePlaying : ''}`))}>
          {sample.fileName.replace(/\.[^/.]+$/, '')}
        </span>
        <div className={s.meta} data-ui={uiClassTokens([s, sInline], (s.meta))}>
          {sample.fileType === 'midi' && <span className={s.midiBadge} data-ui={uiClassTokens([s, sInline], (s.midiBadge))}>MIDI</span>}
          {sample.bpm != null && <span className={s.bpmVal} data-ui={uiClassTokens([s, sInline], (s.bpmVal))}>{Math.round(sample.bpm)} BPM</span>}
          {sample.key && <span className={s.keyVal} data-ui={uiClassTokens([s, sInline], (s.keyVal))}>{sample.key}</span>}
          <span className={s.durVal} data-ui={uiClassTokens([s, sInline], (s.durVal))}>{sample.duration ? `${sample.duration.toFixed(1)}s` : '--'}</span>
        </div>
      </div>
    </div>
  );
};

export default React.memo(GridSampleCard);

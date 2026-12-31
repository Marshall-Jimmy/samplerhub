import { uiClassTokens } from '../../utils/uiClassTokens'
import { tr } from '../../i18n/uiLang';
import React, { useRef, useEffect, useState, useCallback } from 'react';
import {
  CaretRightOutlined,
  PauseOutlined,
  HeartOutlined,
  HeartFilled,
  TagOutlined,
} from '@ant-design/icons';
import { MidiShapeCanvas } from '../midi/MidiShapeCanvas';
import { useTranslation } from 'react-i18next';
import CategoryIcon from '../common/CategoryIcon';
import TagManager from '../tags/TagManager';
import { highlightText } from '../../utils/highlight';
import { getCategoryColor } from '../../utils/categoryColors';
import { formatDuration } from '../../utils/format';
import { usePlayerStore } from '../../stores/playerStore';
import { useSampleWaveform } from '../../hooks/useSampleWaveform';
import s from '../../styles/components/sample-card.module.css';
import sInline from './SampleCard.module.css';

interface SampleCardProps {
  id: number;
  name: string;
  filePath?: string;
  waveformData?: unknown;
  category: string;
  bpm?: number | null;
  musicalKey?: string | null;
  bitDepth?: string;
  sampleRate?: string;
  fileSize?: string;
  duration?: number;
  fileType?: 'audio' | 'midi';
  isFavorite?: boolean;
  isPlaying?: boolean;
  isCorrupted?: boolean;
  isFocused?: boolean;
  isSelected?: boolean;
  isMultiSelectMode?: boolean;
  index?: number;
  tagIds?: number[];
  onPlay?: (id: number) => void;
  onFavorite?: (id: number) => void;
  onExport?: (id: number) => void;
  onSelect?: (id: number, index: number, e: React.MouseEvent) => void;
  onContextMenu?: (e: React.MouseEvent, id: number) => void;
  onNativeDragStart?: (id: number) => void;
  /** 页面内投放目标（如相似音弹窗）打开时接管拖拽 */
  onInternalSampleDrag?: (e: React.DragEvent, sampleId: number) => void;
  searchQuery?: string;
}

const SampleCard: React.FC<SampleCardProps> = ({
  id,
  name,
  filePath,
  waveformData,
  category,
  bpm,
  musicalKey,
  duration,
  fileType = 'audio',
  isFavorite = false,
  isCorrupted = false,
  isFocused = false,
  isSelected = false,
  isMultiSelectMode = false,
  index = 0,
  tagIds = [],
  onPlay,
  onFavorite,
  onSelect,
  onContextMenu,
  onNativeDragStart,
  onInternalSampleDrag,
  searchQuery,
}) => {
  const { t } = useTranslation();
  const isCurrentlyPlaying = usePlayerStore(st => st.currentSampleId === id && st.isPlaying);
  const seek = usePlayerStore(st => st.seek);
  const [isHovered, setIsHovered] = useState(false);
  const [showTagManager, setShowTagManager] = useState(false);
  const tagCloseTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const catColor = getCategoryColor(category || 'uncategorized');
  const displayName = name.replace(/\.[^/.]+$/, '');
  const ext = (name.split('.').pop() || 'wav').toUpperCase();
  const isMidi = fileType === 'midi';

  const canvasRef = useSampleWaveform({
    sampleId: id,
    waveformData,
    filePath,
    isAudio: !isMidi,
    accentColor: catColor,
    isPlaying: isCurrentlyPlaying,
    duration: duration || 0,
    drawOptions: {},
  });

  useEffect(() => {
    return () => { if (tagCloseTimeoutRef.current) clearTimeout(tagCloseTimeoutRef.current); };
  }, []);

  const handleClick = useCallback((e: React.MouseEvent) => {
    if (e.ctrlKey || e.metaKey || e.shiftKey) {
      e.preventDefault(); e.stopPropagation();
      onSelect?.(id, index, e);
      return;
    }
    if (isMultiSelectMode && isSelected) {
      e.preventDefault(); e.stopPropagation();
      onSelect?.(id, index, e);
      return;
    }
    onPlay?.(id);
  }, [id, index, isMultiSelectMode, isSelected, onSelect, onPlay]);

  const handlePlay = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    onPlay?.(id);
  }, [id, onPlay]);

  const handleWaveClick = useCallback((e: React.MouseEvent<HTMLCanvasElement>) => {
    e.stopPropagation();
    if (isMidi || !filePath) { onPlay?.(id); return; }
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const st = usePlayerStore.getState();
    if (st.currentSampleId === id) {
      seek(ratio * (st.duration || duration || 0));
      if (!st.isPlaying) st.resume();
    } else {
      onPlay?.(id);
    }
  }, [id, isMidi, filePath, duration, onPlay, seek]);

  const handleDragStart = useCallback((e: React.DragEvent) => {
    if (!filePath || isMidi) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (onInternalSampleDrag) {
      onInternalSampleDrag(e, id);
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    onNativeDragStart?.(id);
  }, [filePath, isMidi, id, onNativeDragStart, onInternalSampleDrag]);

  return (
    <div
      data-sample-card={id}
      draggable={!!filePath && !isMidi && !!onNativeDragStart}
      onDragStart={handleDragStart}
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => {
        setIsHovered(false);
        if (showTagManager) tagCloseTimeoutRef.current = setTimeout(() => setShowTagManager(false), 300);
      }}
      onClick={handleClick}
      onContextMenu={onContextMenu ? (e) => onContextMenu(e, id) : undefined}
      className={`${s.card} ${isCurrentlyPlaying ? s.cardPlaying : ''} ${isFocused ? s.cardFocused : ''} ${isSelected ? s.cardSelected : ''} ${filePath ? s.cardDraggable : ''}`}
      style={{ '--card-accent': catColor } as React.CSSProperties}
     data-ui={uiClassTokens([s, sInline], (`${s.card} ${isCurrentlyPlaying ? s.cardPlaying : ''} ${isFocused ? s.cardFocused : ''} ${isSelected ? s.cardSelected : ''} ${filePath ? s.cardDraggable : ''}`))}>
      {/* Play button */}
      <button
        onClick={handlePlay}
        className={`${s.playBtn} ${isCurrentlyPlaying ? s.playBtnPlaying : ''}`}
        aria-label={isCurrentlyPlaying ? t('a11y.pauseSample', { name: displayName }) : t('a11y.playSample', { name: displayName })}
        aria-pressed={isCurrentlyPlaying}
        type="button"
       data-ui={uiClassTokens([s, sInline], (`${s.playBtn} ${isCurrentlyPlaying ? s.playBtnPlaying : ''}`))}>
        {isCurrentlyPlaying ? <PauseOutlined /> : <CaretRightOutlined className={sInline.c1} data-ui="c1" />}
      </button>

      {/* Name + sub info */}
      <div className={s.nameBlock} data-ui={uiClassTokens([s, sInline], (s.nameBlock))}>
        <div className={s.nameRow} data-ui={uiClassTokens([s, sInline], (s.nameRow))}>
          <span className={`${s.name} ${isCurrentlyPlaying ? s.namePlaying : ''} ${isCorrupted ? s.nameCorrupted : ''}`} data-ui={uiClassTokens([s, sInline], (`${s.name} ${isCurrentlyPlaying ? s.namePlaying : ''} ${isCorrupted ? s.nameCorrupted : ''}`))}>
            {searchQuery ? highlightText(displayName, searchQuery) : displayName}
          </span>
          {isCorrupted && <span className={s.corruptedBadge} data-ui={uiClassTokens([s, sInline], (s.corruptedBadge))}>ERR</span>}
        </div>
        <div className={s.subRow} data-ui={uiClassTokens([s, sInline], (s.subRow))}>
          <span className={s.catLabel} data-ui={uiClassTokens([s, sInline], (s.catLabel))}>{category || t('detail.uncategorized', 'Uncategorized')}</span>
          {(!isMidi || !(category || '').toLowerCase().includes('midi')) && (
            <span className={s.fmtTag} data-ui={uiClassTokens([s, sInline], (s.fmtTag))}>{ext}</span>
          )}
        </div>
      </div>

      {/* Wide waveform */}
      <div className={s.waveWrap} data-ui={uiClassTokens([s, sInline], (s.waveWrap))}>
        {isMidi ? (
          filePath ? (
            <MidiShapeCanvas
              filePath={filePath}
              sampleId={id}
              accentColor={catColor}
              bpm={bpm}
              onActivate={() => onPlay?.(id)}
              drumHint={(category || '').toLowerCase().includes('drum') || (category || '').toLowerCase().includes('percussion')}
              ariaLabel={`${displayName} ${tr('MIDI 音符序列', 'MIDI note sequence')}`}
            />
          ) : null
        ) : (
          <canvas
            ref={canvasRef}
            onClick={handleWaveClick}
            className={s.miniWaveform}
            title={t('library.clickWaveSeek', '点击波形播放或跳转进度')}
           data-ui={uiClassTokens([s, sInline], (s.miniWaveform))}/>
        )}
      </div>

      {/* Category icon cell */}
      <div className={s.catCell} data-ui={uiClassTokens([s, sInline], (s.catCell))}>
        <span className={s.catBadgeBox} style={{ color: catColor }} data-ui={uiClassTokens([s, sInline], (s.catBadgeBox))}>
          <CategoryIcon name={category} size={13} stroke={1.8} color={catColor} />
        </span>
      </div>

      {/* Metadata cells (aligned with listHeader) */}
      <span className={`${s.metaNum} ${s.bpmCell}`} data-ui={uiClassTokens([s, sInline], (`${s.metaNum} ${s.bpmCell}`))}>{bpm ? (Math.round(bpm * 10) / 10).toString().replace(/\.0$/, '') : '—'}</span>
      <span className={`${s.metaNum} ${s.keyCell}`} data-ui={uiClassTokens([s, sInline], (`${s.metaNum} ${s.keyCell}`))}>{musicalKey || '—'}</span>
      <span className={`${s.metaNum} ${s.durCell}`} data-ui={uiClassTokens([s, sInline], (`${s.metaNum} ${s.durCell}`))}>{duration != null && duration > 0 ? formatDuration(duration) : '—'}</span>

      {/* Actions */}
      <div className={`${s.actions} ${isHovered || isFavorite ? s.actionsVisible : ''}`} onClick={e => e.stopPropagation()} data-ui={uiClassTokens([s, sInline], (`${s.actions} ${isHovered || isFavorite ? s.actionsVisible : ''}`))}>
        <button
          type="button"
          onClick={e => { e.stopPropagation(); onFavorite?.(id); }}
          className={`${s.actionBtn} ${isFavorite ? s.actionBtnFavorite : ''}`}
          aria-label={isFavorite ? t('a11y.unfavoriteSample', { name: displayName }) : t('a11y.favoriteSample', { name: displayName })}
          aria-pressed={isFavorite}
         data-ui={uiClassTokens([s, sInline], (`${s.actionBtn} ${isFavorite ? s.actionBtnFavorite : ''}`))}>
          {isFavorite ? <HeartFilled /> : <HeartOutlined />}
        </button>
        <button
          type="button"
          onClick={e => { e.stopPropagation(); setShowTagManager(!showTagManager); }}
          className={`${s.actionBtn} ${showTagManager ? s.actionBtnTagActive : ''}`}
          aria-label={showTagManager ? t('a11y.closeTagManager') : t('a11y.openTagManager')}
          aria-expanded={showTagManager}
         data-ui={uiClassTokens([s, sInline], (`${s.actionBtn} ${showTagManager ? s.actionBtnTagActive : ''}`))}>
          <TagOutlined />
        </button>
      </div>

      {showTagManager && (
        <div
          className={s.tagPopup}
          onClick={e => e.stopPropagation()}
          onMouseEnter={() => { if (tagCloseTimeoutRef.current) clearTimeout(tagCloseTimeoutRef.current); }}
          onMouseLeave={() => { tagCloseTimeoutRef.current = setTimeout(() => setShowTagManager(false), 300); }}
         data-ui={uiClassTokens([s, sInline], (s.tagPopup))}>
          <TagManager sampleId={id} sampleTags={tagIds} onClose={() => setShowTagManager(false)} />
        </div>
      )}
    </div>
  );
};

export default SampleCard;

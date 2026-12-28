import { uiClassTokens } from '../../utils/uiClassTokens'
import React, { useState, useMemo, useEffect, useCallback, useRef } from 'react';
import { feedback } from '../../utils/feedback';
import { LineIcon } from '../common/LineIcon';
import { NiceSelect } from '../common/NiceSelect';
import { usePitchStore } from '../../stores/pitchStore';
import { usePlayerStore } from '../../stores/playerStore';
import { ipcClient } from '../../services/ipcClient';
import {
  type PitchDragDescriptor,
  getPitchedDragToken,
  preparePitchedDragToken,
  exportPitchedWavWithDialog,
} from '../../services/pitchService';
import {
  NOTE_NAMES,
  parseMusicalKey,
  formatMusicalKey,
  toCompactKey,
  transposeMusicalKey,
  computeSemitonesForTarget,
  formatSemitoneOffset,
  transposeFileName,
} from '@shared/audio/keyTheory';
import s from '../../styles/components/pitch-transposer.module.css';

export interface PitchTransposerProps {
  pitchTargetKey: string; // 'local:<id>' or 'online:<id>'
  originalKey: string | null;
  originalFileName: string;
  sourceCacheKey: string;
  fetchBytes: () => Promise<ArrayBuffer>;
  onPlayPreview: () => void;
  /** Whether this source is currently loaded in the bottom PlayerBar */
  isCurrentTrack: boolean;
  /** Optional library sample id to persist corrected source key into DB */
  localSampleId?: number;
  /** Fallback native drag when pitch is 0 (prepared token or local path) */
  onOriginalDragStart: (e: React.DragEvent) => void;
  compact?: boolean;
}

// 24 diatonic keys + chromatic sharps for quick source-key selection
const SOURCE_KEY_OPTIONS: string[] = [];
for (const n of NOTE_NAMES) {
  SOURCE_KEY_OPTIONS.push(n); // major (bare)
  SOURCE_KEY_OPTIONS.push(n + 'm'); // minor
}

const PitchTransposer: React.FC<PitchTransposerProps> = ({
  pitchTargetKey,
  originalKey,
  originalFileName,
  sourceCacheKey,
  fetchBytes,
  onPlayPreview,
  isCurrentTrack,
  localSampleId,
  onOriginalDragStart,
  compact = false,
}) => {
  const semitones = usePitchStore(st => st.pitches[pitchTargetKey] || 0);
  const customSourceKey = usePitchStore(st => st.customSourceKeys[pitchTargetKey]);
  const setPitch = usePitchStore(st => st.setPitch);
  const setCustomSourceKey = usePitchStore(st => st.setCustomSourceKey);

  const [autoPreview, setAutoPreview] = useState(true);
  const [lastPickedNote, setLastPickedNote] = useState<string | null>(null);
  const [dragTokenReady, setDragTokenReady] = useState(false);
  const [exporting, setExporting] = useState(false);
  const previewTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const effectiveSourceKey = customSourceKey || originalKey || null;
  const parsedSource = useMemo(() => parseMusicalKey(effectiveSourceKey), [effectiveSourceKey]);

  const targetKeyFull = useMemo(() => {
    if (parsedSource) return transposeMusicalKey(effectiveSourceKey, semitones);
    return null;
  }, [parsedSource, effectiveSourceKey, semitones]);

  const currentTargetRootPc = parsedSource
    ? (((parsedSource.rootPc + semitones) % 12) + 12) % 12
    : null;

  const srcLabel = parsedSource ? toCompactKey(effectiveSourceKey) : '未标调';
  const dstLabel = targetKeyFull
    ? toCompactKey(targetKeyFull)
    : (semitones !== 0
        ? `${formatSemitoneOffset(semitones)} st`
        : (lastPickedNote || '原调'));

  const fileInfo = useMemo(
    () => transposeFileName(originalFileName, semitones, effectiveSourceKey),
    [originalFileName, semitones, effectiveSourceKey],
  );

  const fetchBytesRef = useRef(fetchBytes);
  fetchBytesRef.current = fetchBytes;
  const descriptor = useMemo<PitchDragDescriptor>(() => ({
    pitchTargetKey,
    sourceCacheKey,
    originalFileName,
    sourceKey: effectiveSourceKey,
    fetchBytes: () => fetchBytesRef.current(),
  }), [pitchTargetKey, sourceCacheKey, originalFileName, effectiveSourceKey]);

  // Pre-render the pitched WAV in the background whenever pitch/key changes so dragstart is instant
  useEffect(() => {
    let cancelled = false;
    setDragTokenReady(false);
    if (semitones === 0) return;
    const timer = setTimeout(() => {
      void preparePitchedDragToken(descriptor, semitones).then((token) => {
        if (!cancelled && token) setDragTokenReady(true);
      });
    }, 100);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [descriptor, semitones]);

  const applySemitones = useCallback((nextSemis: number) => {
    const clamped = Math.max(-12, Math.min(12, Math.round(nextSemis)));
    setPitch(pitchTargetKey, clamped);

    // Case A: This track is currently in the PlayerBar -> hot-swap pitch seamlessly at current position
    if (isCurrentTrack) {
      setTimeout(() => usePlayerStore.getState().reapplyPitchForCurrent(), 20);
      return;
    }

    // Case B: Auto-preview the transposed sample after a short debounce
    if (autoPreview) {
      if (previewTimer.current) clearTimeout(previewTimer.current);
      previewTimer.current = setTimeout(() => {
        const player = usePlayerStore.getState();
        // Don't interrupt if something else started playing right after
        if (player.isPlaying) return;
        onPlayPreview();
      }, 180);
    }
  }, [pitchTargetKey, setPitch, isCurrentTrack, autoPreview, onPlayPreview]);

  useEffect(() => () => {
    if (previewTimer.current) clearTimeout(previewTimer.current);
  }, []);

  const handleTargetNoteClick = (targetRootPc: number) => {
    setLastPickedNote(NOTE_NAMES[targetRootPc % 12]);
    if (parsedSource) {
      // Keep minor/major character, compute most natural interval from original key
      const semis = computeSemitonesForTarget(effectiveSourceKey, targetRootPc);
      applySemitones(semis);
    } else {
      // Without source key: interpret click as offset relative to C (0), in [-5, +6]
      let d = targetRootPc % 12;
      if (d > 6) d -= 12;
      applySemitones(d);
    }
  };

  const handleSourceKeySelect = (val: string) => {
    if (val === '__auto__') {
      setCustomSourceKey(pitchTargetKey, null);
      if (localSampleId && originalKey) void ipcClient.pitchSetSampleKey(localSampleId, originalKey);
      return;
    }
    setCustomSourceKey(pitchTargetKey, val);
    if (localSampleId) {
      void ipcClient.pitchSetSampleKey(localSampleId, val).then(() => {
        window.dispatchEvent(new CustomEvent('samplerhub:sample-key-updated', { detail: { id: localSampleId, key: val } }));
      });
    }
  };

  const handlePitchedDragStart = (e: React.DragEvent) => {
    if (semitones === 0) {
      onOriginalDragStart(e);
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    const token = getPitchedDragToken(descriptor, semitones);
    if (token) {
      ipcClient.startPreparedDrag(token);
      return;
    }
    void preparePitchedDragToken(descriptor, semitones).then(() => setDragTokenReady(true));
    feedback.toast.info('正在渲染变调 WAV，请 1 秒后再次拖动即可导入 DAW');
  };

  const handleExport = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const saved = await exportPitchedWavWithDialog(descriptor, semitones);
      if (saved) {
        const base = saved.split(/[\\/]/).pop() || fileInfo.fileName;
        feedback.toast.success(`已导出变调采样：${base}`);
      }
    } catch (err) {
      feedback.toast.error(`导出失败：${(err as Error).message || '未知错误'}`);
    } finally {
      setExporting(false);
    }
  };

  const handlePreviewClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (isCurrentTrack) {
      usePlayerStore.getState().reapplyPitchForCurrent();
    } else {
      onPlayPreview();
    }
  };

  return (
    <div
      className={`${s.card} ${compact ? s.compact : ''}`}
      data-pitch-transposer={pitchTargetKey}
      onClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
     data-ui={uiClassTokens([s], (`${s.card} ${compact ? s.compact : ''}`))}>
      {/* Header */}
      <div className={s.header} data-ui={uiClassTokens([s], (s.header))}>
        <div className={s.titleWrap} data-ui={uiClassTokens([s], (s.titleWrap))}>
          <LineIcon name="sliders" size={14} className={s.titleIcon} />
          <span className={s.title} data-ui={uiClassTokens([s], (s.title))}>变调</span>
          {semitones !== 0 && (
            <span className={s.semiBadge} data-ui={uiClassTokens([s], (s.semiBadge))}>{formatSemitoneOffset(semitones)} st</span>
          )}
        </div>
        <div className={s.headerRight} data-ui={uiClassTokens([s], (s.headerRight))}>
          <button
            type="button"
            className={`${s.autoToggle} ${autoPreview ? s.autoToggleOn : ''}`}
            onClick={() => setAutoPreview(v => !v)}
            title="调整变调后自动试听效果"
            aria-pressed={autoPreview}
           data-ui={uiClassTokens([s], (`${s.autoToggle} ${autoPreview ? s.autoToggleOn : ''}`))}>
            <span className={s.autoDot}  data-ui={uiClassTokens([s], (s.autoDot))}/>
            自动试听
          </button>
          {semitones !== 0 && (
            <button type="button" className={s.resetBtn} onClick={() => applySemitones(0)} title="还原到原始音高" data-ui={uiClassTokens([s], (s.resetBtn))}>
              还原
            </button>
          )}
        </div>
      </div>

      {/* Key conversion summary */}
      <div className={s.keyFlow} data-ui={uiClassTokens([s], (s.keyFlow))}>
        <div className={s.keySide} data-ui={uiClassTokens([s], (s.keySide))}>
          <span className={s.keyCaption} data-ui={uiClassTokens([s], (s.keyCaption))}>原调</span>
          <div className={s.selectWrap} data-ui={uiClassTokens([s], (s.selectWrap))}>
            <NiceSelect
              size="md"
              value={customSourceKey || (originalKey ? '__detected__' : '__none__')}
              onChange={(val) => {
                if (val === '__detected__' || val === '__none__') {
                  setCustomSourceKey(pitchTargetKey, null);
                  return;
                }
                handleSourceKeySelect(val);
              }}
              options={[
                { value: '__detected__', label: originalKey ? srcLabel : '未标调', disabled: !originalKey },
                ...(!originalKey ? [{ value: '__none__', label: '选择原调…' }] : []),
                ...(customSourceKey ? [{ value: customSourceKey, label: toCompactKey(customSourceKey) }] : []),
                ...SOURCE_KEY_OPTIONS.map(k => ({ value: k, label: toCompactKey(k) })),
              ]}
              aria-label="选择或修正原调"
              title="可手动指定/修正原调（自动识别不准时使用）"
              menuWidth={152}
            />
          </div>
        </div>

        <div className={s.keyArrow} data-ui={uiClassTokens([s], (s.keyArrow))}>
          <svg width="20" height="14" viewBox="0 0 20 14" fill="none" aria-hidden="true">
            <path d="M1 7h16M13 2.5L17.5 7 13 11.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </div>

        <div className={`${s.keySide} ${s.keySideTarget}`} data-ui={uiClassTokens([s], (`${s.keySide} ${s.keySideTarget}`))}>
          <span className={s.keyCaption} data-ui={uiClassTokens([s], (s.keyCaption))}>变调后</span>
          <span className={`${s.targetKey} ${semitones !== 0 ? s.targetKeyActive : ''}`} data-pitch-target-label data-ui={uiClassTokens([s], (`${s.targetKey} ${semitones !== 0 ? s.targetKeyActive : ''}`))}>
            {dstLabel}
          </span>
        </div>
      </div>

      {/* 12 chromatic target notes */}
      <div className={s.noteGrid} role="group" aria-label="目标调选择" data-ui={uiClassTokens([s], (s.noteGrid))}>
        {NOTE_NAMES.map((note, idx) => {
          const active = currentTargetRootPc === idx;
          return (
            <button
              key={note}
              type="button"
              className={`${s.noteBtn} ${active ? s.noteBtnActive : ''}`}
              onClick={() => handleTargetNoteClick(idx)}
              title={parsedSource ? `变调到 ${toCompactKey(formatMusicalKey(idx, parsedSource.minor, parsedSource.minor ? 'm' : ''))}（${formatSemitoneOffset(computeSemitonesForTarget(effectiveSourceKey, idx))} 半音）` : `偏移到音级 ${note}`}
              aria-pressed={active}
             data-ui={uiClassTokens([s], (`${s.noteBtn} ${active ? s.noteBtnActive : ''}`))}>
              {note}
            </button>
          );
        })}
      </div>

      {/* Semitone fine adjustment */}
      <div className={s.fineRow} data-ui={uiClassTokens([s], (s.fineRow))}>
        <button type="button" className={s.stepBtn} onClick={() => applySemitones(semitones - 1)} aria-label="降低半音" title="降低 1 半音" data-ui={uiClassTokens([s], (s.stepBtn))}>−</button>
        <input
          type="range"
          min={-12}
          max={12}
          step={1}
          value={semitones}
          onChange={(e) => applySemitones(Number(e.target.value))}
          className={s.pitchSlider}
          aria-label="半音偏移"
          aria-valuetext={`${formatSemitoneOffset(semitones)} 半音`}
         data-ui={uiClassTokens([s], (s.pitchSlider))}/>
        <button type="button" className={s.stepBtn} onClick={() => applySemitones(semitones + 1)} aria-label="升高半音" title="升高 1 半音" data-ui={uiClassTokens([s], (s.stepBtn))}>+</button>
        <button
          type="button"
          className={s.semiValue}
          onClick={() => applySemitones(0)}
          title="点击归零半音偏移"
         data-ui={uiClassTokens([s], (s.semiValue))}>
          {semitones === 0 ? '0' : formatSemitoneOffset(semitones)}<span className={s.stUnit} data-ui={uiClassTokens([s], (s.stUnit))}>st</span>
        </button>
      </div>

      {/* Filename sync preview */}
      <div className={s.filePreview} title={`导出到 DAW 的文件名：\n${fileInfo.fileName}\n（BPM 与原曲速度保持不变）`} data-ui={uiClassTokens([s], (s.filePreview))}>
        <LineIcon name="music" size={12} className={s.fileIcon} />
        <span className={s.fileNameText} data-ui={uiClassTokens([s], (s.fileNameText))}>{semitones !== 0 ? fileInfo.fileName : originalFileName}</span>
        {semitones !== 0 && (
          <span className={`${s.syncBadge} ${fileInfo.replacedInName ? s.syncBadgeBlue : ''}`} data-ui={uiClassTokens([s], (`${s.syncBadge} ${fileInfo.replacedInName ? s.syncBadgeBlue : ''}`))}>
            {fileInfo.replacedInName ? '调名同步' : '新名标记'}
          </span>
        )}
      </div>

      {/* Actions: DAW drag + Export */}
      <div className={s.actionRow} data-ui={uiClassTokens([s], (s.actionRow))}>
        <div
          role="button"
          tabIndex={0}
          data-pitch-drag-handle
          data-drag-ready={semitones === 0 ? 'native' : (dragTokenReady ? 'true' : 'false')}
          data-drag-token={semitones !== 0 ? (getPitchedDragToken(descriptor, semitones) || '') : ''}
          data-export-name={fileInfo.fileName}
          draggable
          onDragStart={handlePitchedDragStart}
          onClick={handlePreviewClick}
          className={`${s.dragHandle} ${semitones !== 0 ? s.dragHandlePitched : ''}`}
          title={semitones !== 0
            ? `按住左键拖到 DAW 导入变调后的 WAV（${dstLabel}），点击试听`
            : '按住拖到 DAW 导入原始音频，点击试听'}
         data-ui={uiClassTokens([s], (`${s.dragHandle} ${semitones !== 0 ? s.dragHandlePitched : ''}`))}>
          <LineIcon name="grip" size={14} className={s.gripIcon} />
          <span className={s.dragLabel} data-ui={uiClassTokens([s], (s.dragLabel))}>{semitones !== 0 ? `拖到 DAW · ${dstLabel}` : '按住拖到 DAW'}</span>
          {semitones !== 0 && (
            <span className={`${s.readyDot} ${dragTokenReady ? s.readyDotOn : ''}`} title={dragTokenReady ? '变调 WAV 已就绪' : '正在渲染 WAV…'}  data-ui={uiClassTokens([s], (`${s.readyDot} ${dragTokenReady ? s.readyDotOn : ''}`))}/>
          )}
        </div>

        <button
          type="button"
          className={s.exportBtn}
          onClick={handleExport}
          disabled={exporting}
          title="将当前变调结果保存为 16-bit WAV（文件名自动带新调性）"
         data-ui={uiClassTokens([s], (s.exportBtn))}>
          <LineIcon name="download" size={13} />
          <span>{exporting ? '导出中' : '导出'}</span>
        </button>
      </div>

      {(!parsedSource || !compact) && (
        <div className={s.footnote} data-ui={uiClassTokens([s], (s.footnote))}>
          {!parsedSource
            ? '当前采样未标原调：可在上方「原调」下拉选原调，自动精确换算半音与文件名。'
            : '变调不改变速度与 BPM，试听与导出 WAV 完全一致。'}
        </div>
      )}
    </div>
  );
};

export default React.memo(PitchTransposer);

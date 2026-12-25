import { uiClassTokens } from '../../utils/uiClassTokens'
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { usePlayerStore } from '../../stores/playerStore';
import s from './VolumeControl.module.css';

const DEFAULT_VOLUME = 0.75;
const clamp01 = (v: number) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);

export interface VolumeControlProps {
  /** 受控音量 0..1；不传时绑定全局播放器音量（默认行为） */
  value?: number;
  /** 受控音量回调；不传时调用全局播放器 setVolume */
  onChange?: (v: number) => void;
  /** 受控静音标记（不传时按音量是否为 0 判断） */
  muted?: boolean;
  /** 受控静音切换回调（传入时点喇叭直接调用它） */
  onToggleMute?: () => void;
  /** 禁用喇叭静音按钮（如外部已有 Solo 激活时） */
  muteDisabled?: boolean;
  /** 紧凑轨道宽度（仅缩窄滑轨布局尺寸，外观与动效完全一致） */
  compact?: boolean;
  ariaLabel?: string;
  /** 兼容外部测试选择器时在喇叭按钮上附加 data-mute-btn */
  exposeMuteAttr?: boolean;
}

const VolumeControl: React.FC<VolumeControlProps> = ({
  value: valueProp,
  onChange: onChangeProp,
  muted: mutedProp,
  onToggleMute: onToggleMuteProp,
  muteDisabled = false,
  compact = false,
  ariaLabel,
  exposeMuteAttr = false,
}) => {
  const { t } = useTranslation();
  const storeVolume = usePlayerStore((st) => st.volume);
  const setPlayerVolume = usePlayerStore((st) => st.setVolume);
  const volume = typeof valueProp === 'number' ? valueProp : storeVolume;

  const wrapRef = useRef<HTMLDivElement>(null);
  const trackHitRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef(false);
  const volumeRef = useRef(volume);
  const lastClientXRef = useRef(0);
  const dragRectRef = useRef<DOMRect | null>(null);
  const lastAudibleRef = useRef(volume > 0 ? volume : DEFAULT_VOLUME);
  const hideBubbleTimerRef = useRef<number | null>(null);

  const [dragging, setDragging] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [kbFocus, setKbFocus] = useState(false);
  const kbModeRef = useRef(false);
  const [bubble, setBubble] = useState<{ left: number; top: number; visible: boolean }>({
    left: 0,
    top: 0,
    visible: false,
  });

  volumeRef.current = volume;
  const ratio = clamp01(volume);
  const percent = Math.round(ratio * 100);
  const muted = typeof mutedProp === 'boolean' ? mutedProp : ratio <= 0.0001;

  useEffect(() => {
    if (ratio > 0) lastAudibleRef.current = ratio;
  }, [ratio]);

  const clearBubbleTimer = useCallback(() => {
    if (hideBubbleTimerRef.current !== null) {
      window.clearTimeout(hideBubbleTimerRef.current);
      hideBubbleTimerRef.current = null;
    }
  }, []);

  const updateBubbleAtRatio = useCallback((r: number, rect: DOMRect, visible: boolean) => {
    setBubble({
      left: rect.left + clamp01(r) * rect.width,
      top: rect.top - 9,
      visible,
    });
  }, []);

  const showTransientBubble = useCallback((r: number, durationMs = 720) => {
    const rect = trackHitRef.current?.getBoundingClientRect();
    if (!rect) return;
    clearBubbleTimer();
    updateBubbleAtRatio(r, rect, true);
    hideBubbleTimerRef.current = window.setTimeout(() => {
      setBubble((b) => ({ ...b, visible: false }));
      hideBubbleTimerRef.current = null;
    }, durationMs);
  }, [clearBubbleTimer, updateBubbleAtRatio]);

  useEffect(() => () => clearBubbleTimer(), [clearBubbleTimer]);

  const applyVolume = useCallback((next: number) => {
    const v = clamp01(next);
    volumeRef.current = v;
    if (onChangeProp) onChangeProp(v);
    else setPlayerVolume(v);
    return v;
  }, [setPlayerVolume, onChangeProp]);

  const toggleMute = useCallback(() => {
    if (onToggleMuteProp) {
      onToggleMuteProp();
      const nextMute = !muted;
      const displayV = nextMute ? 0 : (volumeRef.current >= 0.05 ? volumeRef.current : DEFAULT_VOLUME);
      const rect = trackHitRef.current?.getBoundingClientRect();
      if (rect) {
        clearBubbleTimer();
        updateBubbleAtRatio(displayV, rect, true);
        hideBubbleTimerRef.current = window.setTimeout(() => {
          setBubble((b) => ({ ...b, visible: false }));
          hideBubbleTimerRef.current = null;
        }, 820);
      }
      return;
    }
    if (volumeRef.current > 0.0001) {
      lastAudibleRef.current = volumeRef.current;
      const v = applyVolume(0);
      showTransientBubble(v, 820);
    } else {
      const restored = lastAudibleRef.current >= 0.05 ? lastAudibleRef.current : DEFAULT_VOLUME;
      const v = applyVolume(restored);
      showTransientBubble(v, 820);
    }
  }, [applyVolume, showTransientBubble, onToggleMuteProp, muted, clearBubbleTimer, updateBubbleAtRatio]);

  const getRatioFromClientX = useCallback((clientX: number, rect: DOMRect) => {
    if (rect.width <= 0) return ratio;
    return clamp01((clientX - rect.left) / rect.width);
  }, [ratio]);

  const handlePointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    clearBubbleTimer();
    kbModeRef.current = false;
    setKbFocus(false);
    const rect = e.currentTarget.getBoundingClientRect();
    dragRectRef.current = rect;
    lastClientXRef.current = e.clientX;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // synthetic events or unsupported environment
    }
    trackHitRef.current?.focus({ preventScroll: true });
    draggingRef.current = true;
    setDragging(true);
    const v = applyVolume(getRatioFromClientX(e.clientX, rect));
    updateBubbleAtRatio(v, rect, true);
  }, [applyVolume, clearBubbleTimer, getRatioFromClientX, updateBubbleAtRatio]);

  const handlePointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    const rect = dragRectRef.current || e.currentTarget.getBoundingClientRect();
    const dx = e.clientX - lastClientXRef.current;
    lastClientXRef.current = e.clientX;
    // Shift 精细微调：以光标位移的 1/5 速率平滑微调；正常模式 1:1 跟手
    const next = e.shiftKey
      ? volumeRef.current + (dx / Math.max(1, rect.width)) * 0.2
      : getRatioFromClientX(e.clientX, rect);
    const v = applyVolume(next);
    updateBubbleAtRatio(v, rect, true);
  }, [applyVolume, getRatioFromClientX, updateBubbleAtRatio]);

  const endDrag = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    setDragging(false);
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }
    setBubble((b) => ({ ...b, visible: false }));
  }, []);

  const handleDoubleClick = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const v = applyVolume(DEFAULT_VOLUME);
    showTransientBubble(v, 900);
  }, [applyVolume, showTransientBubble]);

  const handleKeyDown = useCallback((e: React.KeyboardEvent<HTMLDivElement>) => {
    kbModeRef.current = true;
    setKbFocus(true);
    const fine = e.shiftKey;
    let next: number | null = null;
    switch (e.key) {
      case 'ArrowRight':
      case 'ArrowUp':
        next = volumeRef.current + (fine ? 0.01 : 0.05);
        break;
      case 'ArrowLeft':
      case 'ArrowDown':
        next = volumeRef.current - (fine ? 0.01 : 0.05);
        break;
      case 'PageUp':
        next = volumeRef.current + 0.1;
        break;
      case 'PageDown':
        next = volumeRef.current - 0.1;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = 1;
        break;
      case 'm':
      case 'M':
        e.preventDefault();
        toggleMute();
        return;
      default:
        return;
    }
    e.preventDefault();
    e.stopPropagation();
    const v = applyVolume(next);
    showTransientBubble(v, 700);
  }, [applyVolume, showTransientBubble, toggleMute]);

  // Native non-passive wheel handler for buttery trackpad & wheel control without page scroll
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (draggingRef.current) return;
      const rawDy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * 120 : e.deltaY;
      if (rawDy === 0) return;
      const sensitivity = e.shiftKey ? 0.00012 : 0.00045;
      const delta = Math.max(-0.08, Math.min(0.08, -rawDy * sensitivity));
      const v = applyVolume(volumeRef.current + delta);
      showTransientBubble(v, 680);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [applyVolume, showTransientBubble]);

  return (
    <div
      ref={wrapRef}
      className={`${s.volumeControl} ${dragging ? s.isDragging : ''} ${hovered ? s.isHovered : ''} ${compact ? s.volumeCompact : ''}`}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      data-testid="player-volume-control"
     data-ui={uiClassTokens([s], (`${s.volumeControl} ${dragging ? s.isDragging : ''} ${hovered ? s.isHovered : ''} ${compact ? s.volumeCompact : ''}`))}>
      <button
        type="button"
        className={`${s.muteBtn} ${muted ? s.muteBtnMuted : ''}`}
        onClick={toggleMute}
        disabled={muteDisabled}
        {...(exposeMuteAttr ? { 'data-mute-btn': true } : {})}
        onMouseDown={(e) => e.preventDefault()}
        title={muted
          ? t('player.unmute', '取消静音') + ' (M)'
          : t('player.mute', '静音') + ' (M)'}
        aria-label={muted ? t('player.unmute', '取消静音') : t('player.mute', '静音')}
        aria-pressed={muted}
       data-ui={uiClassTokens([s], (`${s.muteBtn} ${muted ? s.muteBtnMuted : ''}`))}>
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" className={s.speakerSvg} aria-hidden="true" data-ui={uiClassTokens([s], (s.speakerSvg))}>
          <path d="M3.2 9.2h3.6l4.9-4.1c.35-.3.85-.05.85.4v13c0 .45-.5.7-.85.4l-4.9-4.1H3.2a.5.5 0 0 1-.5-.5V9.7a.5.5 0 0 1 .5-.5Z" className={s.speakerBody}  data-ui={uiClassTokens([s], (s.speakerBody))}/>
          <g className={`${s.waveNear} ${ratio > 0.005 ? s.waveShown : s.waveHidden}`} data-ui={uiClassTokens([s], (`${s.waveNear} ${ratio > 0.005 ? s.waveShown : s.waveHidden}`))}>
            <path d="M15.2 9.2a4.1 4.1 0 0 1 0 5.6" />
          </g>
          <g className={`${s.waveFar} ${ratio >= 0.45 ? s.waveShown : s.waveHidden}`} data-ui={uiClassTokens([s], (`${s.waveFar} ${ratio >= 0.45 ? s.waveShown : s.waveHidden}`))}>
            <path d="M18.1 6.5a7.8 7.8 0 0 1 0 11" />
          </g>
          <g className={`${s.muteCross} ${muted ? s.waveShown : s.waveHidden}`} data-ui={uiClassTokens([s], (`${s.muteCross} ${muted ? s.waveShown : s.waveHidden}`))}>
            <path d="M16.2 10.2l4.6 4.6M20.8 10.2l-4.6 4.6" />
          </g>
        </svg>
      </button>

      <div
        ref={trackHitRef}
        className={`${s.trackHit} ${kbFocus ? s.trackHitKb : ''} ${compact ? s.trackHitCompact : ''}`}
        role="slider"
        tabIndex={0}
        aria-label={ariaLabel || t('player.volume', '音量')}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        aria-valuetext={`${percent}%`}
        aria-orientation="horizontal"
        title={t('player.volumeTip', '滚轮调节 · Shift 微调 · 双击恢复 75%')}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onLostPointerCapture={endDrag}
        onDoubleClick={handleDoubleClick}
        onKeyDown={handleKeyDown}
        onBlur={() => { kbModeRef.current = false; setKbFocus(false); }}
        onContextMenu={(e) => e.preventDefault()}
       data-ui={uiClassTokens([s], (`${s.trackHit} ${kbFocus ? s.trackHitKb : ''} ${compact ? s.trackHitCompact : ''}`))}>
        <div className={s.rail} data-ui={uiClassTokens([s], (s.rail))}>
          <div className={s.fill} style={{ transform: `scaleX(${ratio})` }}  data-ui={uiClassTokens([s], (s.fill))}/>
          <div className={s.thumbPos} style={{ left: `${ratio * 100}%` }} data-ui={uiClassTokens([s], (s.thumbPos))}>
            <div className={s.thumb}  data-ui={uiClassTokens([s], (s.thumb))}/>
          </div>
        </div>
      </div>

      <span className={s.readout} aria-hidden="true" data-ui={uiClassTokens([s], (s.readout))}>
        {percent}<span className={s.readoutUnit} data-ui={uiClassTokens([s], (s.readoutUnit))}>%</span>
      </span>

      {bubble.visible && typeof document !== 'undefined' && createPortal(
        <div
          className={`${s.bubble} ${dragging ? s.bubbleDragging : ''}`}
          style={{ left: `${bubble.left}px`, top: `${bubble.top}px` }}
          aria-hidden="true"
         data-ui={uiClassTokens([s], (`${s.bubble} ${dragging ? s.bubbleDragging : ''}`))}>
          {percent}<span className={s.bubbleUnit} data-ui={uiClassTokens([s], (s.bubbleUnit))}>%</span>
        </div>,
        document.body,
      )}
    </div>
  );
};

export default VolumeControl;

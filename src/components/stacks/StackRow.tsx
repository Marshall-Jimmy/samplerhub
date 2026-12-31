import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { uiClassTokens } from '../../utils/uiClassTokens';
import { Button, Slider, Switch, Tag, Tooltip } from 'antd';
import { LineIcon } from '../common/LineIcon';
import { computeLayerSemitones, getLayerLoopBeats, parseSampleBpm } from '../../services/stacks/stackTheory';
import { fetchOnlineAudioBuffer } from '../../services/stacks/onlineStacksSource';
import { sourceBadgeLabel, type StackLayer } from '../../services/stacks/stackTypes';
import type { GroupRole } from '../../services/aiMusicAdvisor';
import { drawWaveformToCanvas } from '../../utils/waveformCache';
import s from '../../styles/components/stack-row.module.css';

const u = (...cls: Array<string | false | undefined>) => uiClassTokens([s], cls.filter(Boolean).join(' '));

/** 层角色 → stackRow 命名空间键（slotLabel 关键词归一到角色码后再翻译） */
const ROLE_KEY: Record<GroupRole | 'chord' | 'bed', string> = {
  perc: 'rolePerc',
  kick: 'roleKick',
  snare: 'roleSnare',
  hat: 'roleHat',
  bass: 'roleBass',
  melody: 'roleMelody',
  pad: 'rolePad',
  vocal: 'roleVocal',
  fx: 'roleFx',
  chord: 'roleChord',
  bed: 'roleBed',
};

/** 高分辨率原始峰值桶数，交给曲库同款 drawWaveformToCanvas 内部按像素宽度平滑重采样 */
const PEAK_BINS = 768;

/** 解码完成前的低幅中性占位包络（同样经过曲库重采样平滑，不会出现假正弦波块） */
const PLACEHOLDER_PEAKS: number[] = Array.from({ length: PEAK_BINS }, (_, i) => {
  const t = i / PEAK_BINS;
  return 0.14 + 0.08 * Math.sin(t * Math.PI * 18) ** 2 + 0.04 * Math.cos(t * Math.PI * 43);
});

export interface StackRowProps {
  layer: StackLayer;
  targetKey: string;
  anySolo: boolean;
  audible: boolean;
  playing: boolean;
  positionBeats: number;
  loading: boolean;
  loadError?: string;
  locked: boolean;
  isSeed: boolean;
  /** 本层实时电平峰值（0..1） */
  level?: number;
  /** 是否正处于右侧抽屉的“替换目标”状态 */
  isSwapTarget?: boolean;
  /** 本层音量滑条轨道的低饱和柔色 */
  layerColor: string;
  /** 与表头共享的网格布局类（定义于 stacks-page.module.css，保证列 x 坐标零偏差） */
  gridClassName?: string;
  onToggleSeedLock: () => void;
  onToggleLock?: () => void;
  onRetryLoad: () => void;
  onSwap: () => void;
  swapping: boolean;
  onRemove: () => void;
  onToggleMute: () => void;
  onToggleSolo: () => void;
  onVolume: (v: number) => void;
  onToggleAutoPitch?: () => void;
  onAdjustPitch?: (delta: number) => void;
  onPanChange?: (pan: number) => void;
  onBarsChange?: (bars: number) => void;
  onOpenDrawerSwap?: () => void;
  isFavorited?: boolean;
  onToggleFavorite?: () => void;
  isImported?: boolean;
  onImportToLibrary?: () => void;
  onPrepareDrag?: () => void;
  onDragStartToDaw?: (e: React.DragEvent) => void;
  onHover?: (uid: string | null) => void;
}

export const StackRow: React.FC<StackRowProps> = React.memo(({
  layer,
  targetKey,
  anySolo,
  audible,
  playing,
  positionBeats,
  loading,
  loadError,
  locked,
  isSeed,
  level = 0,
  isSwapTarget = false,
  layerColor,
  gridClassName,
  onToggleSeedLock,
  onToggleLock,
  onRetryLoad,
  onSwap,
  swapping,
  onRemove,
  onToggleMute,
  onToggleSolo,
  onVolume,
  onToggleAutoPitch,
  onAdjustPitch,
  onPanChange,
  onBarsChange,
  onOpenDrawerSwap,
  isFavorited = false,
  onToggleFavorite,
  isImported = false,
  onImportToLibrary,
  onPrepareDrag,
  onDragStartToDaw,
  onHover,
}) => {
  const { t } = useTranslation();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const peaksRef = useRef<number[]>(PLACEHOLDER_PEAKS);
  const [peaksReady, setPeaksReady] = useState(false);
  const [expanded, setExpanded] = useState(false);

  const semis = useMemo(() => computeLayerSemitones(layer, targetKey), [layer, targetKey]);
  const srcBpm = useMemo(() => parseSampleBpm(layer.sample), [layer]);
  const loopBeats = useMemo(() => Math.max(1, getLayerLoopBeats(layer)), [layer]);
  const loopProgress = playing
    ? (((positionBeats % loopBeats) + loopBeats) % loopBeats) / loopBeats
    : 0;

  const displayRole = useMemo(() => {
    const lbl = layer.slotLabel || '';
    if (lbl.includes('和弦')) return t('stackRow.roleChord');
    if (lbl.includes('鼓组')) return t('stackRow.rolePerc');
    if (lbl.includes('贝斯')) return t('stackRow.roleBass');
    if (lbl.includes('踩镲')) return t('stackRow.roleHat');
    if (lbl.includes('旋律')) return t('stackRow.roleMelody');
    if (lbl.includes('铺底')) return t('stackRow.roleBed');
    if (lbl.includes('人声')) return t('stackRow.roleVocal');
    const key = ROLE_KEY[layer.role as keyof typeof ROLE_KEY] ?? ROLE_KEY.melody;
    return t(`stackRow.${key}`);
  }, [layer.slotLabel, layer.role, t]);

  useEffect(() => {
    let cancelled = false;
    setPeaksReady(false);
    void fetchOnlineAudioBuffer(layer.sample)
      .then((buf) => {
        if (cancelled) return;
        const d0 = buf.getChannelData(0);
        const peaks: number[] = [];
        const step = Math.max(1, d0.length / PEAK_BINS);
        for (let b = 0; b < PEAK_BINS; b++) {
          let m = 0;
          const s0 = Math.floor(b * step);
          const s1 = Math.min(d0.length, Math.max(s0 + 1, Math.floor((b + 1) * step)));
          for (let i = s0; i < s1; i += 2) {
            const a = Math.abs(d0[i]);
            if (a > m) m = a;
          }
          peaks.push(Math.min(1, m));
        }
        peaksRef.current = peaks;
        setPeaksReady(true);
      })
      .catch(() => { /* 保持占位包络 */ });
    return () => { cancelled = true; };
  }, [layer.sample.id, layer.sample.source, layer.sample.previewUrl]);

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const brand = getComputedStyle(document.documentElement).getPropertyValue('--brand-primary').trim() || '#007AFF';
    // 与主曲库行完全一致的波形渲染器：自适应柱距、平滑包络、品牌蓝渐变已播段；停止态 progress 为 0 不点亮
    drawWaveformToCanvas(canvas, peaksRef.current, {
      accentColor: brand,
      isPlaying: playing && peaksReady,
      progressRatio: playing ? loopProgress : 0,
      showCenterLine: false,
    });
  }, [loopProgress, playing, peaksReady]);

  useEffect(() => { draw(); }, [draw]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => draw());
    ro.observe(canvas);
    return () => ro.disconnect();
  }, [draw]);

  useEffect(() => {
    // 主题切换时同步重绘品牌色
    const obs = new MutationObserver(() => draw());
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => obs.disconnect();
  }, [draw]);

  const metaText = loadError
    ? t('stackRow.loadErrorMeta')
    : [(layer.sample.extras?.originLabel || sourceBadgeLabel(layer.sample.source)), srcBpm ? `${srcBpm} BPM` : ''].filter(Boolean).join(' · ');

  const meterPct = playing && audible ? Math.min(100, Math.round(level * 145)) : 0;
  const activeBars = layer.numBars || 4;
  const panLabel = layer.pan === 0
    ? 'C'
    : layer.pan < 0
      ? `L${Math.round(Math.abs(layer.pan) * 100)}`
      : `R${Math.round(layer.pan * 100)}`;

  return (
    <div
      className={`${s.rowShell} ${locked ? s.rowShellLocked : ''}`.trim()}
      onMouseEnter={() => onHover?.(layer.uid)}
      onMouseLeave={() => onHover?.(null)}
    >
      <div
        role="listitem"
        className={`${s.row} ${gridClassName || ''} ${layer.solo ? s.rowSolo : ''} ${isSwapTarget ? s.rowSwapTarget : ''} ${!audible ? s.rowInactive : ''}`.trim()}
        data-testid="stack-layer-row"
        data-layer-uid={layer.uid}
        data-muted={layer.muted ? 'true' : 'false'}
        data-solo={layer.solo ? 'true' : 'false'}
        data-locked={locked ? 'true' : 'false'}
        data-ui={u(s.row, gridClassName, layer.solo && s.rowSolo, !audible && s.rowInactive)}
      >
        <div className={s.roleCell} data-ui={u(s.roleCell)}>
          {onDragStartToDaw && layer.sample.source !== 'recording' && (
            <Tooltip title={t('stackRow.dragToDaw')}>
              <span
                className={s.dragGripBtn}
                draggable
                onPointerDown={() => onPrepareDrag?.()}
                onDragStart={onDragStartToDaw}
                aria-label={t('stackRow.dragToDaw')}
              >
                <LineIcon name="grip" size={14} />
              </span>
            </Tooltip>
          )}
          <Tag className={s.roleTag} data-ui={u(s.roleTag)}>{displayRole}</Tag>
        </div>

        <div className={s.info} data-ui={u(s.info)}>
          <span className={s.sampleName} title={layer.sample.name} data-ui={u(s.sampleName)}>
            {layer.sample.name.replace(/\.[a-z0-9]+$/i, '').replace(/_/g, ' ')}
          </span>
          <div className={s.metaRow} data-ui={u(s.metaRow)}>
            {semis !== 0 && (layer.autoPitch || layer.pitchOffset !== 0) ? `${metaText} · ${semis > 0 ? '+' : ''}${semis}st` : metaText}
            {layer.stepBeats && layer.stepBeats.length > 0 ? ` · ${t('stackRow.customRhythm')}` : (layer.numBars ? ` · ${layer.numBars}B` : '')}
            {(loading || swapping) ? ` · ${t('stackRow.preparing')}` : ''}
          </div>
        </div>

        <div className={s.waveArea} data-ui={u(s.waveArea)}>
          <canvas ref={canvasRef} className={s.waveCanvas} data-ui={u(s.waveCanvas)} />
          <div className={s.meterTrack} aria-hidden="true">
            <div className={s.meterFill} style={{ width: `${meterPct}%`, background: layerColor }} />
          </div>
          {loadError && (
            <button type="button" className={s.retryChip} onClick={onRetryLoad} title={t('stackRow.retryTitle')} data-retry-load data-ui={u(s.retryChip)}>
              {t('stackRow.retry')}
            </button>
          )}
        </div>

        <div className={s.controls} data-ui={u(s.controls)}>
          <div className={s.lockSlot} data-ui={u(s.lockSlot)}>
            <button
              type="button"
              className={`${s.iconBtn} ui-icon-btn ${locked ? s.lockBtnActive : ''}`}
              onClick={onToggleLock ?? onToggleSeedLock}
              title={locked ? t('stackRow.lockTitleLocked') : t('stackRow.lockTitleUnlocked')}
              aria-label={locked
                ? t(isSeed ? 'stackRow.unlockSeedAria' : 'stackRow.unlockLayerAria')
                : t(isSeed ? 'stackRow.lockSeedAria' : 'stackRow.lockLayerAria')}
              data-lock-btn
              {...(isSeed ? { 'data-seed-lock-btn': true } : {})}
              data-ui={u(s.iconBtn)}
            >
              {locked ? <LineIcon name="lock" size={14} /> : <LineIcon name="unlock" size={14} />}
            </button>
          </div>

          <div className={`${s.volBox} ${layer.muted ? s.volMuted : ''}`} data-ui={u(s.volBox, layer.muted && s.volMuted)}>
            <Slider
              className={s.volSlider}
              min={0}
              max={150}
              step={1}
              value={Math.round(layer.volume * 100)}
              onChange={(v) => onVolume(Number(v) / 100)}
              styles={{
                track: { background: layerColor },
                rail: { background: `color-mix(in srgb, ${layerColor} 22%, transparent)` },
              }}
              tooltip={{ formatter: (v) => `${v ?? 0}%` }}
              ariaLabelForHandle={t('stackRow.volumeAria', { role: displayRole })}
            />
            <span className={s.volNum} aria-hidden="true" data-ui={u(s.volNum)}>{Math.round(layer.volume * 100)}</span>
          </div>

          <button
            type="button"
            className={`${s.msBtn} ui-icon-btn ${layer.muted ? 'ui-icon-btn--active' : ''}`}
            onClick={onToggleMute}
            disabled={anySolo && !layer.solo}
            title={anySolo && !layer.solo ? t('stackRow.muteDisabledTitle') : t(layer.muted ? 'stackRow.unmuteTitle' : 'stackRow.muteTitle')}
            aria-label={t('stackRow.muteAria')}
            aria-pressed={layer.muted}
            data-mute-btn
            data-mute-toggle
            data-ui={u(s.msBtn)}
          >
            M
          </button>

          <button
            type="button"
            className={`${s.msBtn} ui-icon-btn ${layer.solo ? 'ui-icon-btn--active' : ''}`}
            onClick={onToggleSolo}
            title={layer.solo ? t('stackRow.soloOffTitle') : t('stackRow.soloOnTitle')}
            aria-label={t('stackRow.soloAria')}
            aria-pressed={layer.solo}
            data-solo-btn
            data-ui={u(s.msBtn)}
          >
            S
          </button>

          {(onToggleAutoPitch || onAdjustPitch || onPanChange || onBarsChange) && (
            <Tooltip title={t('stackRow.mixerToggleTip')}>
              <button
                type="button"
                className={`${s.iconBtn} ui-icon-btn ${expanded ? 'ui-icon-btn--active' : ''}`}
                onClick={() => setExpanded(prev => !prev)}
                aria-label={t('stackRow.mixerToggleAria')}
                aria-expanded={expanded}
                data-mixer-toggle-btn
              >
                <LineIcon name="sliders" size={14} />
              </button>
            </Tooltip>
          )}

          {onToggleFavorite && layer.sample.source !== 'recording' && (
            <Tooltip title={isFavorited ? t('stackRow.favRemoveTip') : t('stackRow.favAddTip')}>
              <button
                type="button"
                className={`${s.iconBtn} ui-icon-btn ${isFavorited ? s.favBtnActive : ''}`}
                onClick={onToggleFavorite}
                aria-label={isFavorited ? t('stackRow.favRemoveTip') : t('stackRow.favAria')}
              >
                {isFavorited ? <LineIcon name="heartFilled" size={14} /> : <LineIcon name="heart" size={14} />}
              </button>
            </Tooltip>
          )}

          {onImportToLibrary && layer.sample.source !== 'recording' && (
            <Tooltip title={isImported ? t('stackRow.importedTip') : t('stackRow.importTip')}>
              <button
                type="button"
                className={`${s.iconBtn} ui-icon-btn ${isImported ? s.doneBtnActive : ''}`}
                onClick={onImportToLibrary}
                aria-label={isImported ? t('stackRow.importedAria') : t('stackRow.importAria')}
              >
                {isImported ? <LineIcon name="checkmark" size={14} /> : <LineIcon name="download" size={14} />}
              </button>
            </Tooltip>
          )}

          <button
            type="button"
            className={`${s.iconBtn} ui-icon-btn`}
            onClick={onSwap}
            disabled={locked || swapping}
            title={locked ? t('stackRow.swapLockedTitle') : t('stackRow.swapTitle')}
            aria-label={t('stackRow.swapAria')}
            data-swap-btn
            data-ui={u(s.iconBtn)}
          >
            <LineIcon name="refresh" size={14} className={swapping ? s.spinIcon : undefined} />
          </button>
          <button
            type="button"
            className={`${s.iconBtn} ui-icon-btn`}
            onClick={onRemove}
            disabled={locked}
            title={locked ? t('stackRow.removeLockedTitle') : t('stackRow.removeTitle')}
            aria-label={t('stackRow.removeAria')}
            data-remove-btn
            data-ui={u(s.iconBtn)}
          >
            <LineIcon name="xmark" size={14} />
          </button>
        </div>
      </div>

      {expanded && (
        <div className={s.mixerPanel} data-testid="stack-layer-mixer">
          {onToggleAutoPitch && (
            <div className={s.mixerGroup}>
              <span className={s.mixerLabel}>{t('stackRow.autoPitch')}</span>
              <Switch size="small" checked={layer.autoPitch} onChange={onToggleAutoPitch} />
            </div>
          )}

          {onAdjustPitch && (
            <div className={s.mixerGroup}>
              <span className={s.mixerLabel}>{t('stackRow.pitch')}</span>
              <Button size="small" onClick={() => onAdjustPitch(-1)} disabled={layer.pitchOffset <= -12}>−</Button>
              <span
                className={s.mixerVal}
                title={t('stackRow.resetZeroTip')}
                onClick={() => { if (layer.pitchOffset !== 0) onAdjustPitch(-layer.pitchOffset); }}
              >
                {layer.pitchOffset > 0 ? `+${layer.pitchOffset}` : layer.pitchOffset}st
              </span>
              <Button size="small" onClick={() => onAdjustPitch(1)} disabled={layer.pitchOffset >= 12}>+</Button>
            </div>
          )}

          {onPanChange && (
            <div className={s.mixerGroup}>
              <span className={s.mixerLabel}>{t('stackRow.pan')}</span>
              <div className={s.panSliderWrap} onDoubleClick={() => onPanChange(0)} title={t('stackRow.panDoubleClickTip')}>
                <Slider
                  min={-100}
                  max={100}
                  step={1}
                  value={Math.round(layer.pan * 100)}
                  onChange={(v) => onPanChange(Number(v) / 100)}
                  tooltip={{ formatter: () => panLabel }}
                  className={s.panSlider}
                />
              </div>
              <span className={s.mixerVal} onClick={() => onPanChange(0)} title={t('stackRow.panClickCenterTip')}>{panLabel}</span>
            </div>
          )}

          {onBarsChange && (
            <div className={s.mixerGroup}>
              <span className={s.mixerLabel}>{t('stackRow.bars')}</span>
              <div className={s.barsGroup}>
                {[1, 2, 4, 8].map(b => (
                  <button
                    key={b}
                    type="button"
                    className={`${s.barPill} ${activeBars === b ? s.barPillActive : ''}`}
                    onClick={() => onBarsChange(b)}
                  >
                    {b}B
                  </button>
                ))}
              </div>
            </div>
          )}

          {onOpenDrawerSwap && (
            <button
              type="button"
              className={s.mixerDrawerBtn}
              disabled={locked}
              onClick={onOpenDrawerSwap}
            >
              {t('stackRow.drawerSwap')}
            </button>
          )}
        </div>
      )}
    </div>
  );
});

export default StackRow;

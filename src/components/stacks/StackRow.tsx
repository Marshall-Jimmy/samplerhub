import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { uiClassTokens } from '../../utils/uiClassTokens';
import { Slider, Tag } from 'antd';
import { LineIcon } from '../common/LineIcon';
import { computeLayerSemitones, getLayerLoopBeats, parseSampleBpm } from '../../services/stacks/stackTheory';
import { fetchOnlineAudioBuffer } from '../../services/stacks/onlineStacksSource';
import { sourceBadgeLabel, type StackLayer } from '../../services/stacks/stackTypes';
import type { GroupRole } from '../../services/aiMusicAdvisor';
import { drawWaveformToCanvas } from '../../utils/waveformCache';
import s from '../../styles/components/stack-row.module.css';

const u = (...cls: Array<string | false | undefined>) => uiClassTokens([s], cls.filter(Boolean).join(' '));

const ROLE_LABEL: Record<GroupRole, string> = {
  perc: '鼓组',
  kick: '底鼓',
  snare: '军鼓',
  hat: '踩镲',
  bass: '贝斯',
  melody: '旋律',
  pad: '键盘',
  vocal: '人声',
  fx: '纹理',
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
  /** 本层音量滑条轨道的低饱和柔色 */
  layerColor: string;
  /** 与表头共享的网格布局类（定义于 stacks-page.module.css，保证列 x 坐标零偏差） */
  gridClassName?: string;
  onToggleSeedLock: () => void;
  onRetryLoad: () => void;
  onSwap: () => void;
  swapping: boolean;
  onRemove: () => void;
  onToggleMute: () => void;
  onToggleSolo: () => void;
  onVolume: (v: number) => void;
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
  layerColor,
  gridClassName,
  onToggleSeedLock,
  onRetryLoad,
  onSwap,
  swapping,
  onRemove,
  onToggleMute,
  onToggleSolo,
  onVolume,
  onHover,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const peaksRef = useRef<number[]>(PLACEHOLDER_PEAKS);
  const [peaksReady, setPeaksReady] = useState(false);

  const semis = useMemo(() => computeLayerSemitones(layer, targetKey), [layer, targetKey]);
  const srcBpm = useMemo(() => parseSampleBpm(layer.sample), [layer]);
  const loopBeats = useMemo(() => Math.max(1, getLayerLoopBeats(layer)), [layer]);
  const loopProgress = playing
    ? (((positionBeats % loopBeats) + loopBeats) % loopBeats) / loopBeats
    : 0;

  const displayRole = useMemo(() => {
    const lbl = layer.slotLabel || '';
    if (lbl.includes('和弦')) return '和弦';
    if (lbl.includes('鼓组')) return '鼓组';
    if (lbl.includes('贝斯')) return '贝斯';
    if (lbl.includes('踩镲')) return '踩镲';
    if (lbl.includes('旋律')) return '旋律';
    if (lbl.includes('铺底')) return '铺底';
    if (lbl.includes('人声')) return '人声';
    return ROLE_LABEL[layer.role] || ROLE_LABEL.melody;
  }, [layer.slotLabel, layer.role]);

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
    ? '音源暂未加载成功'
    : [sourceBadgeLabel(layer.sample.source), srcBpm ? `${srcBpm} BPM` : ''].filter(Boolean).join(' · ');

  return (
    <div
      role="listitem"
      className={`${s.row} ${gridClassName || ''} ${layer.solo ? s.rowSolo : ''} ${!audible ? s.rowInactive : ''}`.trim()}
      data-testid="stack-layer-row"
      data-layer-uid={layer.uid}
      data-muted={layer.muted ? 'true' : 'false'}
      data-solo={layer.solo ? 'true' : 'false'}
      data-locked={locked ? 'true' : 'false'}
      onMouseEnter={() => onHover?.(layer.uid)}
      onMouseLeave={() => onHover?.(null)}
      data-ui={u(s.row, gridClassName, layer.solo && s.rowSolo, !audible && s.rowInactive)}
    >
      <div className={s.roleCell} data-ui={u(s.roleCell)}>
        <Tag className={s.roleTag} data-ui={u(s.roleTag)}>{displayRole}</Tag>
      </div>

      <div className={s.info} data-ui={u(s.info)}>
        <span className={s.sampleName} title={layer.sample.name} data-ui={u(s.sampleName)}>
          {layer.sample.name.replace(/\.[a-z0-9]+$/i, '').replace(/_/g, ' ')}
        </span>
        <div className={s.metaRow} data-ui={u(s.metaRow)}>
          {semis !== 0 && layer.autoPitch ? `${metaText} · 转调 ${semis > 0 ? '+' : ''}${semis}st` : metaText}
          {(loading || swapping) ? ' · 准备中…' : ''}
        </div>
      </div>

      <div className={s.waveArea} data-ui={u(s.waveArea)}>
        <canvas ref={canvasRef} className={s.waveCanvas} data-ui={u(s.waveCanvas)} />
        {loadError && (
          <button type="button" className={s.retryChip} onClick={onRetryLoad} title="重新拉取这一层的音源" data-retry-load data-ui={u(s.retryChip)}>
            重试加载
          </button>
        )}
      </div>

      <div className={s.controls} data-ui={u(s.controls)}>
        <div className={s.lockSlot} data-ui={u(s.lockSlot)}>
          {isSeed && (
            <button
              type="button"
              className={`${s.iconBtn} ui-icon-btn ${locked ? 'ui-icon-btn--active' : ''}`}
              onClick={onToggleSeedLock}
              title={locked ? '种子层已锁定（防止误换/误删），点击解锁' : '种子层已解锁，点击锁定'}
              aria-label={locked ? '解锁种子层' : '锁定种子层'}
              data-seed-lock-btn
              data-ui={u(s.iconBtn)}
            >
              <LineIcon name="lock" size={14} />
            </button>
          )}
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
            ariaLabelForHandle={`${displayRole} 音量`}
          />
          <span className={s.volNum} aria-hidden="true" data-ui={u(s.volNum)}>{Math.round(layer.volume * 100)}</span>
        </div>

        <button
          type="button"
          className={`${s.msBtn} ui-icon-btn ${layer.muted ? 'ui-icon-btn--active' : ''}`}
          onClick={onToggleMute}
          disabled={anySolo && !layer.solo}
          title={anySolo && !layer.solo ? '已有独奏层，取消独奏后可静音' : (layer.muted ? '取消静音 (M)' : '静音 (M)')}
          aria-label="静音"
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
          title={layer.solo ? '取消独奏 (S)' : '独奏这一层 (S)'}
          aria-label="独奏"
          aria-pressed={layer.solo}
          data-solo-btn
          data-ui={u(s.msBtn)}
        >
          S
        </button>

        <button
          type="button"
          className={`${s.iconBtn} ui-icon-btn`}
          onClick={onSwap}
          disabled={locked || swapping}
          title={locked ? '种子层已锁定，先点左侧锁图标解锁' : '换同类型 Loop'}
          aria-label="换同类型"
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
          title={locked ? '种子层已锁定，先解锁' : '删除这一层'}
          aria-label="删除层"
          data-remove-btn
          data-ui={u(s.iconBtn)}
        >
          <LineIcon name="xmark" size={14} />
        </button>
      </div>
    </div>
  );
});

export default StackRow;

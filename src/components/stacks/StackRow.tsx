import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { uiClassTokens } from '../../utils/uiClassTokens';
import { Tag } from 'antd';
import { LineIcon, type LineIconName } from '../common/LineIcon';
import VolumeControl from '../player/VolumeControl';
import { computeLayerSemitones, getLayerLoopBeats, parseSampleBpm } from '../../services/stacks/stackTheory';
import { fetchOnlineAudioBuffer } from '../../services/stacks/onlineStacksSource';
import { sourceBadgeLabel, type StackLayer } from '../../services/stacks/stackTypes';
import type { GroupRole } from '../../services/aiMusicAdvisor';
import s from '../../styles/components/stack-row.module.css';

const u = (...cls: Array<string | false | undefined>) => uiClassTokens([s], cls.filter(Boolean).join(' '));

const ROLE_META: Record<GroupRole, { short: string; icon: LineIconName }> = {
  perc: { short: '鼓组', icon: 'grid' },
  kick: { short: '底鼓', icon: 'grid' },
  snare: { short: '军鼓', icon: 'grid' },
  hat: { short: '踩镲', icon: 'equalizer' },
  bass: { short: '贝斯', icon: 'waveform' },
  melody: { short: '旋律', icon: 'music' },
  pad: { short: '键盘', icon: 'layout' },
  vocal: { short: '人声', icon: 'speaker' },
  fx: { short: '纹理', icon: 'sparkles' },
};

const BUCKETS = 64;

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
  const peaksRef = useRef<number[]>([]);
  const [peaksReady, setPeaksReady] = useState(false);
  const meta = ROLE_META[layer.role] || ROLE_META.melody;

  const semis = useMemo(() => computeLayerSemitones(layer, targetKey), [layer, targetKey]);
  const srcBpm = useMemo(() => parseSampleBpm(layer.sample), [layer.sample]);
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
    return meta.short;
  }, [layer.slotLabel, meta.short]);

  useEffect(() => {
    let cancelled = false;
    setPeaksReady(false);
    void fetchOnlineAudioBuffer(layer.sample)
      .then((buf) => {
        if (cancelled) return;
        const d0 = buf.getChannelData(0);
        const peaks: number[] = [];
        const step = Math.max(1, Math.floor(d0.length / BUCKETS));
        for (let b = 0; b < BUCKETS; b++) {
          let m = 0;
          const s0 = b * step;
          for (let i = s0; i < Math.min(d0.length, s0 + step); i += 4) {
            const a = Math.abs(d0[i]);
            if (a > m) m = a;
          }
          peaks.push(Math.min(1, m));
        }
        peaksRef.current = peaks;
        setPeaksReady(true);
      })
      .catch(() => { /* 占位波形 */ });
    return () => { cancelled = true; };
  }, [layer.sample.id, layer.sample.source]);

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth || 260;
    const h = canvas.clientHeight || 30;
    if (canvas.width !== Math.round(w * dpr)) canvas.width = Math.round(w * dpr);
    if (canvas.height !== Math.round(h * dpr)) canvas.height = Math.round(h * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    // 与曲库波形一致的配色：单一品牌蓝已播段 + 中性灰未播段
    const rootStyles = getComputedStyle(document.documentElement);
    const brand = rootStyles.getPropertyValue('--brand-primary').trim() || '#007AFF';
    const peaks = peaksRef.current.length
      ? peaksRef.current
      : Array.from({ length: BUCKETS }, (_, i) => 0.2 + 0.15 * Math.abs(Math.sin(i * 0.8)));
    const gap = w / peaks.length;
    const barW = Math.max(1.2, gap * 0.58);
    ctx.globalAlpha = audible ? 1 : 0.42;
    for (let i = 0; i < peaks.length; i++) {
      const x = i * gap + (gap - barW) / 2;
      const bh = Math.max(2, peaks[i] * (h - 4));
      const y = (h - bh) / 2;
      ctx.fillStyle = i / peaks.length <= loopProgress && (playing || peaksReady) ? brand : 'rgba(120, 120, 128, 0.26)';
      ctx.beginPath();
      ctx.roundRect ? ctx.roundRect(x, y, barW, bh, 1.5) : ctx.rect(x, y, barW, bh);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }, [loopProgress, audible, playing, peaksReady]);

  useEffect(() => { draw(); }, [draw]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => draw());
    ro.observe(canvas);
    return () => ro.disconnect();
  }, [draw]);

  const metaText = loadError
    ? '音源暂未加载成功'
    : [sourceBadgeLabel(layer.sample.source), srcBpm ? `${srcBpm} BPM` : ''].filter(Boolean).join(' · ');

  return (
    <div
      role="listitem"
      className={`${s.row} ${layer.solo ? s.rowSolo : ''} ${!audible ? s.rowInactive : ''}`}
      data-testid="stack-layer-row"
      data-layer-uid={layer.uid}
      data-muted={layer.muted ? 'true' : 'false'}
      data-solo={layer.solo ? 'true' : 'false'}
      data-locked={locked ? 'true' : 'false'}
      onMouseEnter={() => onHover?.(layer.uid)}
      onMouseLeave={() => onHover?.(null)}
      data-ui={u(s.row, layer.solo && s.rowSolo, !audible && s.rowInactive)}
    >
      <div className={s.roleIcon} data-ui={u(s.roleIcon)}>
        <LineIcon name={meta.icon} size={15} />
      </div>

      <div className={s.info} data-ui={u(s.info)}>
        <div className={s.nameRow} data-ui={u(s.nameRow)}>
          <Tag className={s.roleTag} data-ui={u(s.roleTag)}>{displayRole}</Tag>
          <span className={s.sampleName} title={layer.sample.name} data-ui={u(s.sampleName)}>
            {layer.sample.name.replace(/\.[a-z0-9]+$/i, '').replace(/_/g, ' ')}
          </span>
        </div>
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
        <VolumeControl
          value={layer.volume}
          onChange={onVolume}
          muted={layer.muted}
          onToggleMute={onToggleMute}
          muteDisabled={anySolo && !layer.solo}
          compact
          exposeMuteAttr
          ariaLabel={`${displayRole} 音量`}
        />

        <button
          type="button"
          className={`${s.soloBtn} ui-icon-btn ${layer.solo ? 'ui-icon-btn--active' : ''}`}
          onClick={onToggleSolo}
          title={layer.solo ? '取消独奏 (S)' : '独奏这一层 (S)'}
          aria-label="独奏"
          aria-pressed={layer.solo}
          data-solo-btn
          data-ui={u(s.soloBtn)}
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
          <LineIcon name="xmark" size={13} />
        </button>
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
            <LineIcon name="lock" size={13} />
          </button>
        )}
      </div>
    </div>
  );
});

export default StackRow;

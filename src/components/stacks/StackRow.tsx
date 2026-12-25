import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { uiClassTokens } from '../../utils/uiClassTokens';
import { LineIcon, type LineIconName } from '../common/LineIcon';
import { computeLayerSemitones, getLayerLoopBeats, parseSampleBpm } from '../../services/stacks/stackTheory';
import { fetchOnlineAudioBuffer } from '../../services/stacks/onlineStacksSource';
import { sourceBadgeLabel, type StackLayer } from '../../services/stacks/stackTypes';
import type { GroupRole } from '../../services/aiMusicAdvisor';
import s from '../../styles/components/stack-row.module.css';

const u = (...cls: Array<string | false | undefined>) => uiClassTokens([s], cls.filter(Boolean).join(' '));

interface RoleVisual {
  short: string;
  icon: LineIconName;
  accentClass: string;
}

const ROLE_VISUAL: Record<GroupRole, RoleVisual> = {
  perc: { short: '鼓组', icon: 'grid', accentClass: s.accentPerc },
  kick: { short: '底鼓', icon: 'grid', accentClass: s.accentPerc },
  snare: { short: '军鼓', icon: 'grid', accentClass: s.accentPerc },
  hat: { short: '踩镲', icon: 'equalizer', accentClass: s.accentHat },
  bass: { short: '贝斯', icon: 'waveform', accentClass: s.accentBass },
  melody: { short: '旋律', icon: 'music', accentClass: s.accentMelody },
  pad: { short: '键盘', icon: 'layout', accentClass: s.accentPad },
  vocal: { short: '人声', icon: 'speaker', accentClass: s.accentVocal },
  fx: { short: '纹理', icon: 'sparkles', accentClass: s.accentFx },
};

const BUCKETS = 72;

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
  const visual = ROLE_VISUAL[layer.role] || ROLE_VISUAL.melody;

  const semis = useMemo(() => computeLayerSemitones(layer, targetKey), [layer, targetKey]);
  const srcBpm = useMemo(() => parseSampleBpm(layer.sample), [layer.sample]);
  const loopBeats = useMemo(() => Math.max(1, getLayerLoopBeats(layer)), [layer]);
  const loopProgress = playing
    ? (((positionBeats % loopBeats) + loopBeats) % loopBeats) / loopBeats
    : 0;

  const displayRole = useMemo(() => {
    if (layer.slotLabel && layer.slotLabel !== '种子 Loop') {
      if (layer.slotLabel.includes('和弦')) return '和弦';
      if (layer.slotLabel.includes('鼓组')) return '鼓组';
      if (layer.slotLabel.includes('贝斯')) return '贝斯';
      if (layer.slotLabel.includes('踩镲')) return '踩镲';
      if (layer.slotLabel.includes('旋律')) return '旋律';
      if (layer.slotLabel.includes('铺底')) return '铺底';
      if (layer.slotLabel.includes('人声')) return '人声';
    }
    return visual.short;
  }, [layer.slotLabel, visual.short]);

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
    const h = canvas.clientHeight || 36;
    if (canvas.width !== Math.round(w * dpr)) canvas.width = Math.round(w * dpr);
    if (canvas.height !== Math.round(h * dpr)) canvas.height = Math.round(h * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const rowEl = canvas.parentElement;
    const accent = (rowEl ? getComputedStyle(rowEl).getPropertyValue('--row-accent') : '').trim() || '#007AFF';
    const peaks = peaksRef.current.length
      ? peaksRef.current
      : Array.from({ length: BUCKETS }, (_, i) => 0.2 + 0.15 * Math.abs(Math.sin(i * 0.8)));
    const gap = w / peaks.length;
    const barW = Math.max(1.2, gap * 0.56);
    ctx.globalAlpha = audible ? 1 : 0.48;
    for (let i = 0; i < peaks.length; i++) {
      const x = i * gap + (gap - barW) / 2;
      const bh = Math.max(2.5, peaks[i] * (h - 8));
      const y = (h - bh) / 2;
      ctx.fillStyle = i / peaks.length <= loopProgress && (playing || peaksReady) ? accent : 'rgba(148, 163, 184, 0.32)';
      ctx.beginPath();
      ctx.roundRect ? ctx.roundRect(x, y, barW, bh, 1.5) : ctx.rect(x, y, barW, bh);
      ctx.fill();
    }
    if (playing && audible) {
      const px = loopProgress * w;
      ctx.globalAlpha = 0.85;
      ctx.fillStyle = accent;
      ctx.fillRect(px - 0.5, 2, 1.5, h - 4);
    }
    ctx.globalAlpha = 1;
  }, [loopProgress, audible, playing, peaksReady]);

  useEffect(() => {
    draw();
  }, [draw]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => draw());
    ro.observe(canvas);
    return () => ro.disconnect();
  }, [draw]);

  // 构建简洁元信息行
  const metaPieces: string[] = [sourceBadgeLabel(layer.sample.source)];
  if (srcBpm) metaPieces.push(`${srcBpm} BPM`);
  if (loadError) metaPieces.push('源失效 · 可换层');
  else if (loading || swapping) metaPieces.push('准备中…');

  return (
    <div
      className={`${s.row} ${visual.accentClass} ${!audible && (layer.muted || anySolo) ? s.rowDim : ''}`}
      data-testid="stack-layer-row"
      data-layer-uid={layer.uid}
      data-muted={layer.muted ? 'true' : 'false'}
      data-solo={layer.solo ? 'true' : 'false'}
      data-locked={locked ? 'true' : 'false'}
      onMouseEnter={() => onHover?.(layer.uid)}
      onMouseLeave={() => onHover?.(null)}
      data-ui={u(s.row, visual.accentClass, (!audible && (layer.muted || anySolo)) && s.rowDim)}
    >
      <div className={s.roleTile} data-ui={u(s.roleTile)}>
        <LineIcon name={visual.icon} size={16} />
      </div>

      <div className={s.info} data-ui={u(s.info)}>
        <div className={s.roleLine} data-ui={u(s.roleLine)}>
          <span className={s.roleName} data-ui={u(s.roleName)}>{displayRole}</span>
          {isSeed && (
            <button
              type="button"
              className={`${s.seedBadge} ${locked ? s.seedBadgeLocked : ''}`}
              onClick={onToggleSeedLock}
              title={locked ? '种子层已锁定（防止误换/误删），点击解锁' : '种子层已解锁，点击重新锁定'}
              aria-label={locked ? '解锁种子层' : '锁定种子层'}
              data-seed-lock-btn
              data-ui={u(s.seedBadge, locked && s.seedBadgeLocked)}
            >
              <LineIcon name="lock" size={9} />
              <span>{locked ? '种子' : '已解锁'}</span>
            </button>
          )}
          {semis !== 0 && layer.autoPitch && (
            <span className={s.pitchTag} title={`自动转调到当前调（${semis > 0 ? '+' : ''}${semis} 半音）`} data-ui={u(s.pitchTag)}>
              {semis > 0 ? '+' : ''}{semis}st
            </span>
          )}
        </div>
        <div className={s.sampleName} title={layer.sample.name} data-ui={u(s.sampleName)}>
          {layer.sample.name.replace(/\.[a-z0-9]+$/i, '').replace(/_/g, ' ')}
        </div>
        <div className={s.metaLine} data-ui={u(s.metaLine)}>
          {loadError ? <span className={s.warnText} data-ui={u(s.warnText)}>源失效，点右侧换层</span> : metaPieces.join(' · ')}
        </div>
      </div>

      <div className={s.waveArea} data-ui={u(s.waveArea)}>
        <canvas ref={canvasRef} className={s.waveCanvas} data-ui={u(s.waveCanvas)} />
      </div>

      <div className={s.controls} data-ui={u(s.controls)}>
        <input
          type="range"
          className={s.volRange}
          min={0}
          max={100}
          step={1}
          value={Math.min(100, Math.round(Math.sqrt(Math.max(0, layer.volume)) * 100))}
          onChange={(e) => onVolume(Math.pow(Number(e.target.value) / 100, 2))}
          title={`音量 ${Math.min(100, Math.round(Math.sqrt(Math.max(0, layer.volume)) * 100))}%`}
          aria-label={`${layer.sample.name} 音量`}
          data-ui={u(s.volRange)}
        />
        <span className={s.volNum} data-ui={u(s.volNum)}>{Math.min(100, Math.round(Math.sqrt(Math.max(0, layer.volume)) * 100))}</span>

        <button
          type="button"
          className={`${s.msBtn} ${layer.muted ? s.muteOn : ''}`}
          onClick={onToggleMute}
          disabled={anySolo && !layer.solo}
          title={anySolo ? '有独奏层时不可静音（先取消 S）' : layer.muted ? '取消静音 (M)' : '静音 (M)'}
          aria-label="静音"
          data-mute-btn
          data-ui={u(s.msBtn, layer.muted && s.muteOn)}
        >
          M
        </button>
        <button
          type="button"
          className={`${s.msBtn} ${layer.solo ? s.soloOn : ''}`}
          onClick={onToggleSolo}
          title={layer.solo ? '取消独奏 (S)' : '独奏这一层 (S)'}
          aria-label="独奏"
          data-solo-btn
          data-ui={u(s.msBtn, layer.solo && s.soloOn)}
        >
          S
        </button>

        <button
          type="button"
          className={`${s.iconBtn} ${swapping ? s.iconBtnBusy : ''}`}
          onClick={onSwap}
          disabled={locked || swapping}
          title={locked ? '种子层已锁定，先点左侧「种子」解锁' : '换同类型 Loop'}
          aria-label="换同类型"
          data-swap-btn
          data-ui={u(s.iconBtn, swapping && s.iconBtnBusy)}
        >
          <LineIcon name="swap" size={13} />
        </button>
        <button
          type="button"
          className={s.iconBtn}
          onClick={onRemove}
          disabled={locked}
          title={locked ? '种子层已锁定，先解锁' : '删除这一层'}
          aria-label="删除层"
          data-remove-btn
          data-ui={u(s.iconBtn)}
        >
          <LineIcon name="xmark" size={12} />
        </button>
      </div>
    </div>
  );
});

export default StackRow;

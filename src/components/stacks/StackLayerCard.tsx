import { uiClassTokens } from '../../utils/uiClassTokens';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { LineIcon } from '../common/LineIcon';
import { computeLayerSemitones, isOneShotLayer, parseSampleBpm, parseSampleKey } from '../../services/stacks/stackTheory';
import { fetchOnlineAudioBuffer } from '../../services/stacks/onlineStacksSource';
import { STACK_ROLE_LABELS, STACK_ROLE_SHORT_LABELS, sourceBadgeLabel, type StackLayer } from '../../services/stacks/stackTypes';
import { transposeMusicalKey } from '@shared/audio/keyTheory';
import s from '../../styles/components/stack-layer-card.module.css';

const u = (...cls: Array<string | false | undefined>) => uiClassTokens([s], cls.filter(Boolean).join(' '));

interface StackLayerCardProps {
  layer: StackLayer;
  targetKey: string;
  projectBpm: number;
  playing: boolean;
  audible: boolean;
  level: number;
  loading: boolean;
  loadError?: string;
  loopProgress: number;
  onSwap: () => Promise<void> | void;
  onRemove: () => void;
  onToggleMute: () => void;
  onToggleSolo: () => void;
  onVolumeStart: () => void;
  onVolume: (v: number) => void;
  onPitchDelta: (delta: number) => void;
  onToggleAutoPitch: () => void;
}

const PEAK_BUCKETS = 96;

export const StackLayerCard: React.FC<StackLayerCardProps> = ({
  layer,
  targetKey,
  projectBpm,
  playing,
  audible,
  level,
  loading,
  loadError,
  loopProgress,
  onSwap,
  onRemove,
  onToggleMute,
  onToggleSolo,
  onVolumeStart,
  onVolume,
  onPitchDelta,
  onToggleAutoPitch,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const peaksRef = useRef<number[]>([]);
  const [swapping, setSwapping] = useState(false);
  const lpTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lpTriggeredRef = useRef(false);

  const semis = useMemo(() => computeLayerSemitones(layer, targetKey), [layer, targetKey]);
  const oneShot = useMemo(() => isOneShotLayer(layer), [layer]);
  const srcBpm = parseSampleBpm(layer.sample);
  const srcKey = parseSampleKey(layer.sample);
  const shiftedKey = srcKey ? transposeMusicalKey(srcKey, semis) : null;

  const drawPeaks = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth || 300;
    const h = canvas.clientHeight || 62;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    const styles = getComputedStyle(document.documentElement);
    const accent = styles.getPropertyValue('--brand-primary').trim() || '#007AFF';
    const peaks = peaksRef.current.length ? peaksRef.current : Array.from({ length: PEAK_BUCKETS }, (_, i) => 0.22 + 0.18 * Math.abs(Math.sin(i * 0.7)));
    const gap = w / peaks.length;
    const barW = Math.max(1.5, gap * 0.58);
    ctx.fillStyle = accent;
    for (let i = 0; i < peaks.length; i++) {
      const bh = Math.max(3, peaks[i] * (h - 14));
      const x = i * gap + (gap - barW) / 2;
      const y = (h - 8 - bh) / 2;
      ctx.beginPath();
      ctx.roundRect ? ctx.roundRect(x, y, barW, bh, 2) : ctx.rect(x, y, barW, bh);
      ctx.fill();
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    drawPeaks();
    const ro = new ResizeObserver(() => drawPeaks());
    if (canvasRef.current) ro.observe(canvasRef.current);

    void fetchOnlineAudioBuffer(layer.sample)
      .then((buf) => {
        if (cancelled) return;
        const data = buf.getChannelData(0);
        const peaks: number[] = [];
        const step = Math.max(1, Math.floor(buf.length / PEAK_BUCKETS));
        for (let b = 0; b < PEAK_BUCKETS; b++) {
          let max = 0;
          for (let i = b * step; i < Math.min(buf.length, (b + 1) * step); i += 4) {
            const v = Math.abs(data[i] || 0);
            if (v > max) max = v;
          }
          peaks.push(Math.min(1, max));
        }
        const maxP = Math.max(0.2, ...peaks);
        peaksRef.current = peaks.map(p => Math.max(0.06, Math.min(1, p / maxP)));
        drawPeaks();
      })
      .catch(() => { /* 保持占位波形 */ });

    return () => {
      cancelled = true;
      ro.disconnect();
    };
  }, [layer.sample.id, layer.sample.source, layer.sample.previewUrl, drawPeaks]);

  const clearLpTimer = () => {
    if (lpTimerRef.current) {
      clearTimeout(lpTimerRef.current);
      lpTimerRef.current = null;
    }
  };

  useEffect(() => () => clearLpTimer(), []);

  const handleSwapClick = async () => {
    if (swapping || loading) return;
    setSwapping(true);
    try {
      await onSwap();
    } finally {
      setSwapping(false);
    }
  };

  return (
    <div
      className={`${s.card} ${playing && audible ? s.cardPlaying : ''} ${!audible ? s.cardMuted : ''} ${layer.solo ? s.cardSolo : ''}`}
      data-layer-uid={layer.uid}
      data-layer-role={layer.role}
      data-muted={String(!audible)}
      data-solo={String(layer.solo)}
      data-testid="stack-layer-card"
      data-ui={u(s.card, playing && audible && s.cardPlaying, !audible && s.cardMuted, layer.solo && s.cardSolo)}
    >
      <div className={s.topRow} data-ui={u(s.topRow)}>
        <span className={s.roleBadge} data-ui={u(s.roleBadge)} title={layer.slotLabel || STACK_ROLE_LABELS[layer.role]}>
          <span className={s.roleDot} data-ui={u(s.roleDot)} />
          {layer.slotLabel || STACK_ROLE_LABELS[layer.role]}
        </span>
        <span className={s.sourceBadge} data-ui={u(s.sourceBadge)}>{sourceBadgeLabel(layer.sample.source)}</span>
        <span className={s.typeTag} data-ui={u(s.typeTag)}>
          {layer.sample.source === 'recording' ? '录音' : oneShot ? 'One-shot' : 'Loop'}
        </span>
        {!loading && loadError && (
          <span className={s.typeTag}  title={`音源拉取失败：${loadError}，可点「换同类型」换一条`}>源失效</span>
        )}
        {loading && (
          <span className={s.typeTag} title="正在对齐速度与调性">
            <LineIcon name="refresh" size={12} className={s.spin} data-ui={u(s.spin)} />
          </span>
        )}
        <span className={s.spacer} data-ui={u(s.spacer)} />
        <button
          type="button"
          className={s.removeBtn}
          onClick={onRemove}
          title="删除这一层"
          aria-label="删除这一层"
          data-remove-layer={layer.uid}
          data-ui={u(s.removeBtn)}
        >
          <LineIcon name="xmark" size={13} />
        </button>
      </div>

      <p className={s.title} title={layer.sample.name} data-ui={u(s.title)}>{layer.sample.name}</p>

      <div className={s.metaRow} data-ui={u(s.metaRow)}>
        <span className={s.metaPill} data-ui={u(s.metaPill)}>
          {srcBpm ? `${srcBpm} → ${Math.round(projectBpm * 10) / 10}` : `${Math.round(projectBpm)}`} BPM
        </span>
        {(srcKey || semis !== 0) && (
          <span className={`${s.metaPill} ${semis !== 0 ? s.metaPillAccent : ''}`} data-ui={u(s.metaPill, semis !== 0 && s.metaPillAccent)}>
            {srcKey ? `${srcKey}${shiftedKey && shiftedKey !== srcKey ? ` → ${shiftedKey}` : ''}` : '转调'}
            {semis !== 0 ? ` (${semis > 0 ? '+' : ''}${semis}st)` : ''}
          </span>
        )}
        {layer.pitchOffset !== 0 && (
          <span className={s.metaPillAccent} data-ui={u(s.metaPillAccent)}>
            手动 {layer.pitchOffset > 0 ? '+' : ''}{layer.pitchOffset}
          </span>
        )}
      </div>

      <div
        className={s.waveBox}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          lpTriggeredRef.current = false;
          clearLpTimer();
          lpTimerRef.current = setTimeout(() => {
            lpTriggeredRef.current = true;
            onToggleSolo();
          }, 480);
        }}
        onPointerUp={clearLpTimer}
        onPointerLeave={clearLpTimer}
        onClick={() => {
          if (lpTriggeredRef.current) {
            lpTriggeredRef.current = false;
            return;
          }
          onToggleMute();
        }}
        title="点击静音/取消静音 · 长按独奏（也可点 M / S 按钮）"
        data-wave-box={layer.uid}
        data-ui={u(s.waveBox)}
      >
        <canvas ref={canvasRef} className={s.waveCanvas} data-ui={u(s.waveCanvas)} />
        <div
          className={`${s.waveProgress} ${playing && audible && !oneShot ? s.waveProgressVisible : ''}`}
          style={{ '--prog': `${Math.min(100, Math.max(0, loopProgress * 100)).toFixed(1)}%` } as React.CSSProperties}
          data-ui={u(s.waveProgress, playing && audible && !oneShot && s.waveProgressVisible)}
        />
        <div className={s.levelTrack} data-ui={u(s.levelTrack)}>
          <div className={s.levelFill} style={{ '--level': `${Math.min(100, Math.round(level * 115)).toFixed(1)}%` } as React.CSSProperties} data-ui={u(s.levelFill)} />
        </div>
        <span className={s.waveHint} data-ui={u(s.waveHint)}>{audible ? '点击静音 · 长按独奏' : '已静音（点击恢复）'}</span>
      </div>

      <div className={s.mixerRow} data-ui={u(s.mixerRow)}>
        <input
          type="range"
          className={s.range}
          min={0}
          max={100}
          step={1}
          value={Math.min(100, Math.round(Math.sqrt(Math.max(0, layer.volume)) * 100))}
          onPointerDown={onVolumeStart}
          onChange={(e) => onVolume(Math.pow(Number(e.target.value) / 100, 2))}
          aria-label={`${STACK_ROLE_SHORT_LABELS[layer.role]} 音量`}
          data-vol-slider={layer.uid}
          data-ui={u(s.range)}
        />
        <span className={s.volLabel} data-ui={u(s.volLabel)}>{Math.round(Math.sqrt(Math.max(0, layer.volume)) * 100)}%</span>
        <button
          type="button"
          className={`${s.msBtn} ${layer.muted ? s.msBtnMuteOn : ''}`}
          onClick={onToggleMute}
          title="静音 (M)"
          aria-label="静音"
          aria-pressed={layer.muted}
          data-mute-btn={layer.uid}
          data-ui={u(s.msBtn, layer.muted && s.msBtnMuteOn)}
        >
          M
        </button>
        <button
          type="button"
          className={`${s.msBtn} ${layer.solo ? s.msBtnSoloOn : ''}`}
          onClick={onToggleSolo}
          title="独奏 (Solo)"
          aria-label="独奏"
          aria-pressed={layer.solo}
          data-solo-btn={layer.uid}
          data-ui={u(s.msBtn, layer.solo && s.msBtnSoloOn)}
        >
          S
        </button>
      </div>

      <div className={s.footerRow} data-ui={u(s.footerRow)}>
        <div className={s.pitchGroup} data-ui={u(s.pitchGroup)}>
          <button
            type="button"
            className={`${s.miniBtn} ${layer.autoPitch ? s.miniBtnActive : ''}`}
            onClick={onToggleAutoPitch}
            disabled={oneShot && layer.role !== 'melody' && layer.role !== 'bass'}
            title="自动按目标调转调（旋律/贝斯/Pad 生效）"
            data-ui={u(s.miniBtn, layer.autoPitch && s.miniBtnActive)}
          >
            调性自动
          </button>
          <button
            type="button"
            className={s.miniBtn}
            onClick={() => onPitchDelta(-1)}
            title="降半音"
            aria-label="降低半音"
            data-ui={u(s.miniBtn)}
          >
            −
          </button>
          <span className={s.volLabel} style={{ width: 34 }} data-ui={u(s.volLabel)}>
            {layer.pitchOffset > 0 ? `+${layer.pitchOffset}` : layer.pitchOffset}
          </span>
          <button
            type="button"
            className={s.miniBtn}
            onClick={() => onPitchDelta(1)}
            title="升半音"
            aria-label="升高半音"
            data-ui={u(s.miniBtn)}
          >
            +
          </button>
        </div>

        <button
          type="button"
          className={s.swapBtn}
          onClick={() => void handleSwapClick()}
          disabled={swapping}
          title="换成同类型的另一个 Loop（自动避开整套已有采样）"
          data-swap-btn={layer.uid}
          data-ui={u(s.swapBtn)}
        >
          <LineIcon name="refresh" size={12} className={swapping ? s.spin : undefined} data-ui={u(swapping && s.spin)} />
          {swapping ? '挑选中…' : '换同类型'}
        </button>
      </div>
    </div>
  );
};

export default StackLayerCard;

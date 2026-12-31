import { uiClassTokens } from '../../utils/uiClassTokens';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { feedback } from '../../utils/feedback';
import { DownloadOutlined, LoadingOutlined } from '@ant-design/icons';
import { LineIcon } from '../common/LineIcon';
import type { GroupRole } from '../../services/aiMusicAdvisor';
import { keyCompatibility } from '../../services/aiMusicAdvisor';
import type { OnlineSampleItem } from '../../services/stacks/stackTypes';
import { sourceBadgeLabel } from '../../services/stacks/stackTypes';
import { parseSampleBpm, parseSampleKey } from '../../services/stacks/stackTheory';
import { useStacksEngineState } from '../../hooks/useStacksEngine';
import {
  addOnlineSampleToStacks,
  downloadOnlineSampleWithToast,
  previewOnlineSampleSmart,
} from '../../services/stacks/onlinePreviewBridge';
import { usePlayerStore } from '../../stores/playerStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { ipcClient } from '../../services/ipcClient';
import { drawWaveformToCanvas } from '../../utils/waveformCache';
import { prepareOnlineDrag, getOnlineDragToken } from '../../utils/onlineDrag';
import { startSmartOnlineDrag } from '../../utils/pitchedDrag';
import s from '../../styles/components/ai-sample-finder.module.css';

const u = (...cls: Array<string | false | undefined>) => uiClassTokens([s], cls.filter(Boolean).join(' '));

interface Props {
  sample: OnlineSampleItem;
  score: number;
  planKeys: string[];
  pitchMatched: boolean;
  groupRole: GroupRole;
}

export const OnlineAiCard: React.FC<Props> = ({ sample, score, planKeys, pitchMatched, groupRole }) => {
  const { t } = useTranslation();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const splicePeaksRef = useRef<number[] | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const engine = useStacksEngineState();
  const currentOnlineKey = usePlayerStore(st => st.currentOnlineKey);
  const isPlayingStore = usePlayerStore(st => st.isPlaying);
  const freesoundApiKey = useSettingsStore(st => st.freesoundApiKey);

  const isSyncedThis = engine.syncedPreview?.id === sample.id;
  const isNormalThis = currentOnlineKey === sample.id && isPlayingStore && !isSyncedThis;
  const activePlaying = isSyncedThis || isNormalThis;

  const sourceKey = parseSampleKey(sample);
  const bpm = parseSampleBpm(sample);
  const affinity = useMemo(
    () => (pitchMatched && sourceKey ? keyCompatibility(sourceKey, planKeys) : { kind: 'none' as const, score: 0 }),
    [pitchMatched, sourceKey, planKeys],
  );

  useEffect(() => {
    let cancelled = false;
    let seed = 0;
    for (let i = 0; i < sample.name.length; i++) seed = (seed * 31 + sample.name.charCodeAt(i)) >>> 0;
    const fallback = Array.from({ length: 48 }, () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return 0.22 + ((seed & 0xff) / 255) * 0.72;
    });
    const paint = (vals: number[]) => {
      if (cancelled || !canvasRef.current) return;
      drawWaveformToCanvas(canvasRef.current, vals, {
        accentColor: '#007AFF',
        isPlaying: activePlaying,
        progressRatio: 0,
        barGap: 0.65,
        showCenterLine: false,
      });
    };
    const initial = splicePeaksRef.current || fallback;
    paint(initial);

    if (sample.extras?.waveformUrl && !splicePeaksRef.current) {
      ipcClient.onlineSpliceWaveform(sample.extras.waveformUrl)
        .then((vals) => {
          if (cancelled || !vals?.length) return;
          splicePeaksRef.current = vals;
          paint(vals.slice(0, 96));
        })
        .catch(() => { /* 保持占位波形 */ });
    }
    return () => { cancelled = true; };
  }, [sample.id, sample.name, sample.extras?.waveformUrl, activePlaying]);

  const headersForDrag = useMemo(() => {
    if (sample.source === 'freesound' && freesoundApiKey) return { Authorization: `Token ${freesoundApiKey}` };
    return undefined;
  }, [sample.source, freesoundApiKey]);

  const handlePlay = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (previewLoading) return;
    setPreviewLoading(true);
    try {
      await previewOnlineSampleSmart(sample);
    } catch (err) {
      feedback.toast.error(t('aiFinder.previewFailed', { message: (err as Error).message }));
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleAddStacks = (e: React.MouseEvent) => {
    e.stopPropagation();
    const res = addOnlineSampleToStacks(sample, groupRole);
    if (res.ok) feedback.toast.success(t('aiFinder.addedToStacks'), { description: sample.name, duration: 1800 });
  };

  const handleDownload = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (downloading) return;
    setDownloading(true);
    try {
      await downloadOnlineSampleWithToast(sample);
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div
      className={`${s.sampleCard} ${activePlaying ? s.sampleCardPlaying : ''}`}
      draggable
      onDragStart={(e) => {
        e.preventDefault();
        e.stopPropagation();
        startSmartOnlineDrag(sample, () => getOnlineDragToken(sample.id));
      }}
      onMouseEnter={() => {
        if (sample.source !== 'recording') {
          void prepareOnlineDrag({
            id: sample.id,
            name: sample.name,
            previewUrl: sample.previewUrl,
            downloadUrl: sample.downloadUrl,
            source: sample.source,
          }, headersForDrag);
        }
      }}
      title={t('aiFinder.cardOnlineTitle')}
      data-online-ai-card={sample.id}
      data-ui={u(s.sampleCard, activePlaying && s.sampleCardPlaying)}
    >
      <div className={s.cardTopRow} data-ui={u(s.cardTopRow)}>
        <button
          type="button"
          className={`${s.cardPlayBtn} ${activePlaying ? s.cardPlayBtnActive : ''}`}
          onClick={(e) => void handlePlay(e)}
          aria-label={activePlaying ? t('aiFinder.pausePreview') : t('aiFinder.playSampleAria', { name: sample.name })}
          data-online-preview-btn={sample.id}
          data-ui={u(s.cardPlayBtn, activePlaying && s.cardPlayBtnActive)}
        >
          {previewLoading ? <LoadingOutlined spin /> : <LineIcon name={activePlaying ? 'pause' : 'play'} size={14} />}
        </button>

        {sourceKey ? (
          <span className={`${s.keyChip} ${pitchMatched && (affinity.kind === 'exact' || affinity.kind === 'relative') ? s.keyChipMatch : ''}`} data-ui={u(s.keyChip, pitchMatched && (affinity.kind === 'exact' || affinity.kind === 'relative') && s.keyChipMatch)}>
            {sourceKey}
          </span>
        ) : (
          <span className={s.keyChipEmpty} data-ui={u(s.keyChipEmpty)}>{t('aiFinder.noKey')}</span>
        )}
        <span className={s.onlineSourceBadge} data-ui={u(s.onlineSourceBadge)}>{sourceBadgeLabel(sample.source)}</span>
      </div>

      <div className={s.cardName} title={sample.name} data-ui={u(s.cardName)}>{sample.name}</div>

      <div className={s.waveWrap} data-ui={u(s.waveWrap)}>
        <canvas ref={canvasRef} className={s.waveCanvas} aria-hidden="true" data-ui={u(s.waveCanvas)} />
      </div>

      <div className={s.cardFooter} data-ui={u(s.cardFooter)}>
        <div className={s.cardMeta} data-ui={u(s.cardMeta)}>
          {bpm ? <span>{Math.round(bpm)} BPM</span> : <span className={s.muted} data-ui={u(s.muted)}>— BPM</span>}
          <span className={s.metaDot} data-ui={u(s.metaDot)}>·</span>
          <span>{(sample.duration || 0).toFixed(1)}s</span>
          <span className={s.scoreBadge} data-ui={u(s.scoreBadge)}>{t('aiFinder.score', { score })}</span>
        </div>
        <div className={s.onlineFooterBtns} data-ui={u(s.onlineFooterBtns)}>
          {pitchMatched && (affinity.kind === 'relative' || affinity.kind === 'exact') && (
            <span className={s.affBadge} data-ui={u(s.affBadge)}>{affinity.kind === 'exact' ? t('aiFinder.keyExact') : t('aiFinder.keyRelative')}</span>
          )}
          <button type="button" className={s.onlineBtnAccent} onClick={handleAddStacks} title={t('aiFinder.addStacksTitle')} data-ai-add-stacks={sample.id} data-ui={u(s.onlineBtnAccent)}>
            + Stacks
          </button>
          <button type="button" className={s.onlineBtn} onClick={(e) => void handleDownload(e)} disabled={downloading} title={t('aiFinder.downloadTitle')} aria-label={t('aiFinder.downloadAria')} data-ui={u(s.onlineBtn)}>
            {downloading ? <LoadingOutlined spin /> : <DownloadOutlined />}
          </button>
        </div>
      </div>
    </div>
  );
};

export default OnlineAiCard;

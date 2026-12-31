import { uiClassTokens } from '../../utils/uiClassTokens'
import React, { useRef, useEffect, useState, useCallback } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { tr } from '../../i18n/uiLang';
import {
  CloseOutlined,
  HeartOutlined,
  HeartFilled,
  PlayCircleOutlined,
  PauseOutlined,
  FolderOpenOutlined,
  CopyOutlined,
  DesktopOutlined,
  ThunderboltOutlined,
  SoundOutlined,
} from '@ant-design/icons';
import type { Sample } from '@shared/types/sample.types';
import { ipcClient } from '../../services/ipcClient';
import { usePlayerStore } from '../../stores/playerStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { getWaveformOrFallback, onWaveformUpgraded, drawWaveformToCanvas } from '../../utils/waveformCache';
import { getCategoryColor } from '../../utils/categoryColors';
import { formatFileSize } from '../../utils/format';
import { normalizeSampleTags, getInferredTags, getSampleCategoryName } from '../../utils/sampleFields';
import SimilarityRadar, { computeSimilarityRadar } from './SimilarityRadar';
import { MidiPreview } from '../midi/MidiPreview';
import PitchTransposer from '../pitch/PitchTransposer';
import { startSmartLocalDrag } from '../../utils/pitchedDrag';
import { LineIcon } from '../common/LineIcon';
import s from '../../styles/components/sample-detail-panel.module.css';
import { gsap, motionEnabled, MOTION_EASE } from '../../utils/motion';
import sInline from './SampleDetailPanel.module.css';

interface SampleDetailPanelProps {
  sample: Sample | null;
  onClose: () => void;
  onFavorite: (id: number) => void;
  onPlaySample?: (sample: Sample) => void;
  /** 打开「相似音检索」并以当前采样为种子 */
  onFindSimilar?: (sample: Sample) => void;
  /** 把当前采样发送到 Stacks 灵感叠层 */
  onSendToStacks?: (sample: Sample) => void;
  /** 页面内投放目标（如相似音弹窗）打开时接管拖拽 */
  onInternalSampleDrag?: (e: React.DragEvent, sampleId: number) => void;
}

const MIN_WIDTH = 240;
const MAX_WIDTH = 560;

const SampleDetailPanel: React.FC<SampleDetailPanelProps> = ({ sample, onClose, onFavorite, onPlaySample, onFindSimilar, onSendToStacks, onInternalSampleDrag }) => {
  const { t } = useTranslation();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [hoverX, setHoverX] = useState<number | null>(null);
  const [wfVersion, setWfVersion] = useState(0);
  useEffect(() => { if (sample?.id != null) return onWaveformUpgraded(sample.id, () => setWfVersion(v => v + 1)); }, [sample?.id]);
  const panelWidth = useSettingsStore(s => s.detailPanelWidth);
  const currentTheme = useSettingsStore(s => s.theme);
  const setLayoutPrefs = useSettingsStore(s => s.setLayoutPrefs);
  const isDragging = useRef(false);
  const currentSampleId = usePlayerStore(s => s.currentSampleId);
  const isPlaying = usePlayerStore(s => s.isPlaying);
  const currentTime = usePlayerStore(s => s.currentTime);
  const isCurrentPlaying = sample && currentSampleId === sample.id && isPlaying;
  const panelRef = useRef<HTMLDivElement>(null);

  // Panel glides in from the right whenever the inspected sample changes
  useEffect(() => {
    const el = panelRef.current;
    if (!el || !sample || !motionEnabled()) return;
    const tween = gsap.fromTo(el, { x: 24, opacity: 0 }, { x: 0, opacity: 1, duration: 0.4, ease: MOTION_EASE.out, clearProps: 'transform,opacity' });
    return () => { tween.kill(); };
  }, [sample?.id]);

  // Check if small screen
  const isSmallScreen = window.innerWidth < 768;

  const { data: similarSamples } = useQuery({
    queryKey: ['similar-samples', sample?.id],
    queryFn: async () => {
      const result = await ipcClient.getSimilarSamples(sample!.id, 6);
      return result.similar;
    },
    enabled: !!sample,
  });

  const { data: audioSegments } = useQuery({
    queryKey: ['audio-segments', sample?.id],
    queryFn: () => ipcClient.getAudioSegments(sample!.id),
    enabled: !!sample,
  });

  // Drag resize handler
  const handleDragStart = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    isDragging.current = true;
    const startX = e.clientX;
    const startWidth = panelWidth;

    const handleMove = (moveE: MouseEvent) => {
      if (!isDragging.current) return;
      const delta = startX - moveE.clientX;
      const newWidth = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, startWidth + delta));
      setLayoutPrefs({ detailPanelWidth: newWidth });
    };

    const handleUp = () => {
      isDragging.current = false;
      document.removeEventListener('mousemove', handleMove);
      document.removeEventListener('mouseup', handleUp);
    };

    document.addEventListener('mousemove', handleMove);
    document.addEventListener('mouseup', handleUp);
  }, [panelWidth, setLayoutPrefs]);

  useEffect(() => {
    if (!sample || !canvasRef.current) return;
    const waveform = getWaveformOrFallback(sample.id, sample.waveformData, sample.filePath);
    const catColor = getCategoryColor(getSampleCategoryName(sample.category, 'uncategorized'));
    const progressX = isCurrentPlaying && sample.duration > 0
      ? (currentTime / sample.duration) * canvasRef.current.getBoundingClientRect().width
      : 0;
    drawWaveformToCanvas(canvasRef.current, waveform || [], {
      accentColor: catColor,
      isPlaying: !!isCurrentPlaying,
      progressX,
      hoverX,
      showCenterLine: true,
    });
  }, [sample, isCurrentPlaying, currentTime, hoverX, wfVersion, currentTheme]);

  const handleCanvasClick = useCallback((e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!sample || sample.duration <= 0) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const time = (x / rect.width) * sample.duration;
    const playerState = usePlayerStore.getState();
    if (playerState.currentSampleId !== sample.id) {
      playerState.play(sample.id, sample.filePath, sample.fileName);
    }
    playerState.seek(time);
  }, [sample]);

  const handlePlay = useCallback(() => {
    if (!sample) return;
    const playerState = usePlayerStore.getState();
    if (playerState.currentSampleId === sample.id && playerState.isPlaying) {
      playerState.pause();
    } else {
      playerState.play(sample.id, sample.filePath, sample.fileName);
    }
  }, [sample]);

  if (!sample) return null;

  const metaItems = [
    { label: t('detail.fileName'), value: sample.fileName },
    { label: t('detail.sampleRate'), value: sample.sampleRate ? `${(sample.sampleRate / 1000).toFixed(1)} kHz` : '-' },
    { label: t('detail.bitRate'), value: sample.bitRate ? `${Math.round(sample.bitRate / 1000)} kbps` : '-' },
    { label: t('detail.channels'), value: sample.channels === 1 ? t('detail.mono') : sample.channels === 2 ? t('detail.stereo') : `${sample.channels} ch` },
    { label: t('detail.fileSize'), value: formatFileSize(sample.fileSize) },
    { label: t('detail.category'), value: getSampleCategoryName(sample.category, t('detail.uncategorized')) },
    { label: t('detail.playCount'), value: String(sample.playCount) },
    { label: t('detail.filePath'), value: sample.filePath },
  ];

  // Small screen: overlay/drawer mode
  if (isSmallScreen) {
    return (
      <>
        <div className={s.overlayBackdrop} onClick={onClose}  data-ui={uiClassTokens([s, sInline], (s.overlayBackdrop))}/>
        <div className={s.panelOverlay} data-ui={uiClassTokens([s, sInline], (s.panelOverlay))}>
          <div className={s.header} data-ui={uiClassTokens([s, sInline], (s.header))}>
            <span className={s.headerTitle} data-ui={uiClassTokens([s, sInline], (s.headerTitle))}>{t('detail.title')}</span>
            <button onClick={onClose} className={s.closeBtn} data-ui={uiClassTokens([s, sInline], (s.closeBtn))}>
              <CloseOutlined />
            </button>
          </div>
          <div className={s.content} data-ui={uiClassTokens([s, sInline], (s.content))}>
            {/* Reuse same content structure */}
            <DetailContent
              sample={sample}
              canvasRef={canvasRef}
              hoverX={hoverX}
              setHoverX={setHoverX}
              isCurrentPlaying={!!isCurrentPlaying}
              onCanvasClick={handleCanvasClick}
              onPlay={handlePlay}
              onFavorite={onFavorite}
              similarSamples={similarSamples}
              audioSegments={audioSegments}
              onPlaySample={onPlaySample}
              onFindSimilar={onFindSimilar}
              onSendToStacks={onSendToStacks}
              onInternalSampleDrag={onInternalSampleDrag}
              metaItems={metaItems}
            />
          </div>
        </div>
      </>
    );
  }

  // Desktop: resizable side panel
  return (
    <div className={`${s.panel} ui-detail-panel`} style={{ width: panelWidth }} ref={panelRef} data-ui={uiClassTokens([s, sInline], (`${s.panel} ui-detail-panel`))}>
      {/* Drag handle */}
      <div
        className={s.resizeHandle}
        onMouseDown={handleDragStart}
       data-ui={uiClassTokens([s, sInline], (s.resizeHandle))}/>

      <div className={s.header} data-ui={uiClassTokens([s, sInline], (s.header))}>
        <span className={s.headerTitle} data-ui={uiClassTokens([s, sInline], (s.headerTitle))}>{t('detail.title')}</span>
        <button onClick={onClose} className={s.closeBtn} data-ui={uiClassTokens([s, sInline], (s.closeBtn))}>
          <CloseOutlined />
        </button>
      </div>

      <div className={s.content} data-ui={uiClassTokens([s, sInline], (s.content))}>
        <DetailContent
          sample={sample}
          canvasRef={canvasRef}
          hoverX={hoverX}
          setHoverX={setHoverX}
          isCurrentPlaying={!!isCurrentPlaying}
          onCanvasClick={handleCanvasClick}
          onPlay={handlePlay}
          onFavorite={onFavorite}
          similarSamples={similarSamples}
          audioSegments={audioSegments}
          onPlaySample={onPlaySample}
              onFindSimilar={onFindSimilar}
              onSendToStacks={onSendToStacks}
          onInternalSampleDrag={onInternalSampleDrag}
          metaItems={metaItems}
        />
      </div>
    </div>
  );
};

const DetailPitchSection: React.FC<{ sample: Sample; onPlay: () => void }> = ({ sample, onPlay }) => {
  const isCurrentTrack = usePlayerStore(st => st.currentSampleId === sample.id && st.currentOnlineKey === null);
  const fetchBytes = useCallback(() => ipcClient.getAudioBuffer(sample.filePath), [sample.filePath]);
  const handleOriginalDrag = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    startSmartLocalDrag([sample]);
  }, [sample]);

  return (
    <PitchTransposer
      pitchTargetKey={'local:' + sample.id}
      originalKey={sample.key}
      originalFileName={sample.fileName}
      sourceCacheKey={sample.filePath}
      fetchBytes={fetchBytes}
      onPlayPreview={onPlay}
      isCurrentTrack={isCurrentTrack}
      localSampleId={sample.id}
      onOriginalDragStart={handleOriginalDrag}
    />
  );
};

/* Extracted content to avoid duplication */
interface DetailContentProps {
  sample: Sample;
  canvasRef: React.RefObject<HTMLCanvasElement>;
  hoverX: number | null;
  setHoverX: (x: number | null) => void;
  isCurrentPlaying: boolean;
  onCanvasClick: (e: React.MouseEvent<HTMLCanvasElement>) => void;
  onPlay: () => void;
  onFavorite: (id: number) => void;
  similarSamples: any;
  audioSegments?: Array<{
    id: number;
    sampleId: number;
    label: string;
    displayLabel: string | null;
    startTime: number;
    endTime: number;
    peakProb: number;
  }>;
  onPlaySample?: (sample: Sample) => void;
  onFindSimilar?: (sample: Sample) => void;
  onSendToStacks?: (sample: Sample) => void;
  onInternalSampleDrag?: (e: React.DragEvent, sampleId: number) => void;
  metaItems: { label: string; value: string }[];
}

const DetailContent: React.FC<DetailContentProps> = ({
  sample, canvasRef, setHoverX, isCurrentPlaying,
  onCanvasClick, onPlay, onFavorite, similarSamples, audioSegments, onPlaySample, onFindSimilar, onSendToStacks, onInternalSampleDrag, metaItems,
}) => {
  const { t } = useTranslation();
  // tags 可能是 Tag[]（列表接口）或逗号分隔字符串（原始行接口），统一归一化，避免 string.map 崩溃。
  const userTags = normalizeSampleTags(sample.tags);
  const inferredTags = getInferredTags(sample);

  // 按标签分组事件段
  const groupedSegments = React.useMemo(() => {
    if (!audioSegments || audioSegments.length === 0) return [];
    const map = new Map<string, typeof audioSegments>();
    for (const seg of audioSegments) {
      const key = seg.displayLabel || seg.label;
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(seg);
    }
    return Array.from(map.entries()).map(([label, segs]) => ({
      label,
      segs: segs.sort((a, b) => a.startTime - b.startTime),
      maxProb: Math.max(...segs.map(s => s.peakProb)),
    })).sort((a, b) => b.maxProb - a.maxProb);
  }, [audioSegments]);

  return (
    <>
    {/* Hero title & badges */}
    <h2 className={s.heroTitle} data-ui={uiClassTokens([s, sInline], (s.heroTitle))}>{sample.fileName}</h2>
    <div className={s.heroBadges} data-ui={uiClassTokens([s, sInline], (s.heroBadges))}>
      {(() => {
        const catName = getSampleCategoryName(sample.category, t('detail.uncategorized'));
        const ext = (sample.fileName.split('.').pop() || '').toUpperCase();
        const sameAsExt = catName.trim().toLowerCase() === ext.trim().toLowerCase();
        const catColor = getCategoryColor(catName);
        return (
          <>
            <span className={s.heroChip} data-ui={uiClassTokens([s, sInline], (s.heroChip))}>
              <span className={sInline.catDot} style={{ background: catColor }}  data-ui={uiClassTokens([s, sInline], (sInline.catDot))}/>
              <span style={{ color: 'var(--text-primary)' }}>{catName}</span>
            </span>
            {!sameAsExt && ext && sample.fileType !== 'midi' && <span className={s.heroChip} data-ui={uiClassTokens([s, sInline], (s.heroChip))}>{ext}</span>}
          </>
        );
      })()}
    </div>

    {/* Stat tiles */}
    <div className={s.statGrid} data-ui={uiClassTokens([s, sInline], (s.statGrid))}>
      <div className={s.statTile} data-ui={uiClassTokens([s, sInline], (s.statTile))}>
        <span className={s.statLabel} data-ui={uiClassTokens([s, sInline], (s.statLabel))}>BPM</span>
        <span className={s.statValue} data-ui={uiClassTokens([s, sInline], (s.statValue))}>{sample.bpm != null ? Math.round(sample.bpm) : '—'}</span>
      </div>
      <div className={s.statTile} data-ui={uiClassTokens([s, sInline], (s.statTile))}>
        <span className={s.statLabel} data-ui={uiClassTokens([s, sInline], (s.statLabel))}>KEY</span>
        <span className={`${s.statValue} ${s.statValueAccent}`} data-ui={uiClassTokens([s, sInline], (`${s.statValue} ${s.statValueAccent}`))}>{sample.key || '—'}</span>
      </div>
      <div className={s.statTile} data-ui={uiClassTokens([s, sInline], (s.statTile))}>
        <span className={s.statLabel} data-ui={uiClassTokens([s, sInline], (s.statLabel))}>{t('detail.duration')}</span>
        <span className={`${s.statValue} ${sInline.c1}`}  data-ui={uiClassTokens([s, sInline], (`${s.statValue} ${sInline.c1}`))}>{sample.duration != null ? `${sample.duration.toFixed(2)}s` : '—'}</span>
      </div>
    </div>

    {/* MIDI 文件显示钢琴卷帘，音频文件显示波形 */}
    {sample.fileType === 'midi' ? (
      <MidiPreview sample={{ ...sample, categoryName: getSampleCategoryName(sample.category, '') }} />
    ) : (
      <div className={s.waveCard} data-ui={uiClassTokens([s, sInline], (s.waveCard))}>
      <div className={s.waveCardHead} data-ui={uiClassTokens([s, sInline], (s.waveCardHead))}>
        <span>{t('detail.waveformPreview', '波形预览')}</span>
        <span>{t('detail.dragHintShort', '点击跳转 · 拖到 DAW')}</span>
      </div>
      <div
        className={s.waveformWrap}
        draggable
        title={tr('按住拖动到 DAW（直接导入此音频文件）', 'Hold and drag to your DAW (imports this audio file directly)')}
        onDragStart={(e) => {
          if (sample.fileType === 'audio' && onInternalSampleDrag) {
            onInternalSampleDrag(e, sample.id);
            return;
          }
          e.preventDefault();
          e.stopPropagation();
          if (sample.fileType === 'audio') startSmartLocalDrag([sample]);
        }}
       data-ui={uiClassTokens([s, sInline], (s.waveformWrap))}>
        <canvas
          ref={canvasRef}
          onClick={onCanvasClick}
          onMouseMove={e => setHoverX(e.clientX - e.currentTarget.getBoundingClientRect().left)}
          onMouseLeave={() => setHoverX(null)}
          className={s.waveform}
         data-ui={uiClassTokens([s, sInline], (s.waveform))}/>
      </div>
      <div className={s.waveRuler} data-ui={uiClassTokens([s, sInline], (s.waveRuler))}>
        <span>0.00s</span>
        <span>{sample.duration ? `${(sample.duration / 2).toFixed(2)}s` : ''}</span>
        <span>{sample.duration ? `${sample.duration.toFixed(2)}s` : ''}</span>
      </div>
      </div>
    )}

    {sample.fileType !== 'midi' && (
      <div className={sInline.c2} data-ui={uiClassTokens([s, sInline], (sInline.c2))}>
        <DetailPitchSection sample={sample} onPlay={onPlay} />
      </div>
    )}

    <div className={s.playRow} data-ui={uiClassTokens([s, sInline], (s.playRow))}>
      <button onClick={onPlay} className={s.playBtn} data-ui={uiClassTokens([s, sInline], (s.playBtn))}>
        {isCurrentPlaying ? <PauseOutlined /> : <PlayCircleOutlined />}
        {isCurrentPlaying ? t('player.pause') : t('player.play')}
      </button>
      <button onClick={() => onFavorite(sample.id)} className={`${s.favBtn} ${sample.isFavorite ? s.favBtnActive : ''}`} data-ui={uiClassTokens([s, sInline], (`${s.favBtn} ${sample.isFavorite ? s.favBtnActive : ''}`))}>
        {sample.isFavorite ? <HeartFilled /> : <HeartOutlined />}
      </button>
    </div>

    <div className={s.quickActions} data-ui={uiClassTokens([s, sInline], (s.quickActions))}>
      <button onClick={() => ipcClient.showItemInFolder(sample.filePath)} className={s.quickBtn} data-ui={uiClassTokens([s, sInline], (s.quickBtn))}>
        <FolderOpenOutlined className={sInline.c3} data-ui="c3" /> {t('detail.openFolder')}
      </button>
      <button onClick={() => { navigator.clipboard.writeText(sample.filePath); }} className={s.quickBtn} data-ui={uiClassTokens([s, sInline], (s.quickBtn))}>
        <CopyOutlined className={sInline.c3} data-ui="c3" /> {t('detail.copyPath')}
      </button>
      <button
        type="button"
        title={tr('按住左键拖到 DAW 轨道或桌面（点击不会触发，需按住拖动）', 'Hold left mouse button and drag to a DAW track or desktop (click does not trigger)')}
        draggable={sample.fileType === 'audio'}
        onDragStart={(e) => {
          if (sample.fileType === 'audio' && onInternalSampleDrag) {
            onInternalSampleDrag(e, sample.id);
            return;
          }
          e.preventDefault();
          e.stopPropagation();
          if (sample.fileType === 'audio') startSmartLocalDrag([sample]);
        }}
        className={s.quickBtn}
       data-ui={uiClassTokens([s, sInline], (s.quickBtn))}>
        <DesktopOutlined className={sInline.c3} data-ui="c3" /> {t('detail.dragToDAW')}
      </button>
      {onSendToStacks && sample.fileType === 'audio' && (
        <button onClick={() => onSendToStacks(sample)} className={s.quickBtn} data-ui={uiClassTokens([s, sInline], (s.quickBtn))}>
          <LineIcon name="stack" size={13} className={sInline.c3} /> {tr('发送到 Stacks', 'Send to Stacks')}
        </button>
      )}
    </div>

    <div className={s.metaBlock} data-ui={uiClassTokens([s, sInline], (s.metaBlock))}>
      {metaItems.map(item => (
        <div key={item.label} className={s.metaRow} data-ui={uiClassTokens([s, sInline], (s.metaRow))}>
          <span className={s.metaLabel} data-ui={uiClassTokens([s, sInline], (s.metaLabel))}>{item.label}</span>
          <span className={s.metaValue} data-ui={uiClassTokens([s, sInline], (s.metaValue))}>{item.value}</span>
        </div>
      ))}
    </div>

    {userTags.length > 0 && (
      <div className={s.tagsSection} data-ui={uiClassTokens([s, sInline], (s.tagsSection))}>
        <span className={s.tagsTitle} data-ui={uiClassTokens([s, sInline], (s.tagsTitle))}>{t('detail.tags')}</span>
        <div className={s.tagsList} data-ui={uiClassTokens([s, sInline], (s.tagsList))}>
          {userTags.map(tag => (
            <span key={tag.id} className={s.tag} style={{ background: `${tag.color}18`, color: tag.color, borderColor: `${tag.color}30` }} data-ui={uiClassTokens([s, sInline], (s.tag))}>
              {tag.name}
            </span>
          ))}
        </div>
      </div>
    )}

    {/* 频谱推断标签 */}
    {inferredTags && (
      <div className={s.tagsSection} data-ui={uiClassTokens([s, sInline], (s.tagsSection))}>
        <span className={s.tagsTitle} data-ui={uiClassTokens([s, sInline], (s.tagsTitle))}>{t('library.inferredTags')}</span>
        <div className={s.tagsList} data-ui={uiClassTokens([s, sInline], (s.tagsList))}>
          {inferredTags.split(',').filter(Boolean).map(tag => (
            <span key={tag} className={`${s.tag} ${sInline.c4}`}  data-ui={uiClassTokens([s, sInline], (`${s.tag} ${sInline.c4}`))}>
              {t(`inferredTags.${tag.trim()}`, tag.trim())}
            </span>
          ))}
        </div>
      </div>
    )}

    {/* PANNs 音频事件时间轴标签 */}
    {groupedSegments.length > 0 && (
      <div className={s.segmentsSection} data-ui={uiClassTokens([s, sInline], (s.segmentsSection))}>
        <div className={s.segmentsHeader} data-ui={uiClassTokens([s, sInline], (s.segmentsHeader))}>
          <SoundOutlined className={sInline.c5} />
          <span className={s.segmentsTitle} data-ui={uiClassTokens([s, sInline], (s.segmentsTitle))}>{t('detail.audioSegments')}</span>
        </div>
        <div className={s.segmentsList} data-ui={uiClassTokens([s, sInline], (s.segmentsList))}>
          {groupedSegments.map(({ label, segs, maxProb }) => (
            <div key={label} className={s.segmentGroup} data-ui={uiClassTokens([s, sInline], (s.segmentGroup))}>
              <div className={s.segmentLabel} data-ui={uiClassTokens([s, sInline], (s.segmentLabel))}>
                <span className={s.segmentName} data-ui={uiClassTokens([s, sInline], (s.segmentName))}>{label}</span>
                <span className={s.segmentProb} data-ui={uiClassTokens([s, sInline], (s.segmentProb))}>{Math.round(maxProb * 100)}%</span>
              </div>
              <div className={s.segmentTimeline} data-ui={uiClassTokens([s, sInline], (s.segmentTimeline))}>
                {segs.map((seg, idx) => (
                  <div
                    key={idx}
                    className={s.segmentBar}
                    style={{
                      left: `${(seg.startTime / sample.duration) * 100}%`,
                      width: `${Math.max(((seg.endTime - seg.startTime) / sample.duration) * 100, 1)}%`,
                      opacity: 0.4 + seg.peakProb * 0.6,
                    }}
                    title={`${label}: ${seg.startTime.toFixed(2)}s - ${seg.endTime.toFixed(2)}s (${Math.round(seg.peakProb * 100)}%)`}
                   data-ui={uiClassTokens([s, sInline], (s.segmentBar))}/>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    )}

    {
      <div className={s.similarSection} data-ui={uiClassTokens([s, sInline], (s.similarSection))}>
        <div className={s.similarHeader} data-ui={uiClassTokens([s, sInline], (s.similarHeader))}>
          <ThunderboltOutlined className={sInline.c5} />
          <span className={s.similarTitle} data-ui={uiClassTokens([s, sInline], (s.similarTitle))}>{t('detail.similar')}</span>
          <button
            type="button"
            className={s.similarMoreBtn}
            onClick={() => onFindSimilar?.(sample)}
            title={t('detail.findSimilarHint', '以当前采样为种子，按声音特征检索全库')}
            data-testid="detail-find-similar"
          >
            <LineIcon name="waveform" size={13} /> {t('detail.findSimilar', '找相似')}
          </button>
        </div>
        {similarSamples && similarSamples.length > 0 && (
          <>
            <SimilarityRadar
              data={computeSimilarityRadar(sample, similarSamples[0])}
              size={160}
            />
            <div className={s.similarList} data-ui={uiClassTokens([s, sInline], (s.similarList))}>
              {similarSamples.slice(0, 6).map((sim: Sample) => (
                <button
                  key={sim.id}
                  onClick={() => onPlaySample?.(sim)}
                  className={s.similarItem}
                 data-ui={uiClassTokens([s, sInline], (s.similarItem))}>
                  <PlayCircleOutlined className={sInline.c6} />
                  <span className={s.similarName} data-ui={uiClassTokens([s, sInline], (s.similarName))}>{sim.fileName}</span>
                  {sim.bpm != null && (
                    <span className={s.similarBpm} data-ui={uiClassTokens([s, sInline], (s.similarBpm))}>{Math.round(sim.bpm)} BPM</span>
                  )}
                </button>
              ))}
            </div>
          </>
        )}
      </div>
    }
  </>
  );
};

export default React.memo(SampleDetailPanel);

import { uiClassTokens } from '../../utils/uiClassTokens';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { tr } from '../../i18n/uiLang';
import { CloseOutlined } from '@ant-design/icons';
import { useQuery, keepPreviousData } from '@tanstack/react-query';
import { LineIcon } from '../common/LineIcon';
import { useModalPresence } from '../../hooks/useModalPresence';
import { ipcClient } from '../../services/ipcClient';
import { usePlayerStore } from '../../stores/playerStore';
import { getSharedAudioContext } from '../../services/audio/masterRack';
import { encodeWavPcm16 } from '../../../shared/audio/pitchDsp';
import { feedback } from '../../utils/feedback';
import { formatDuration } from '../../utils/format';
import type { Sample } from '@shared/types/sample.types';
import s from './SimilarSoundModal.module.css';

type SimilarItem = Sample & { similarity: number };

interface SimilarSoundModalProps {
  open: boolean;
  onClose: () => void;
  /** 以库内某个采样为种子（详情面板「找相似」） */
  seedSampleId?: number | null;
  /** 点击结果里的「定位」，在曲库中打开该采样详情 */
  onLocateSample?: (sampleId: number) => void;
}

const MAX_AUDIO_BYTES = 100 * 1024 * 1024;
const MAX_RECORD_MS = 5000;
const LIB_PAGE_SIZE = 40;
const AUDIO_EXT_RE = /\.(wav|mp3|flac|ogg|m4a|aiff?|aac|wma|opus)$/i;
export const INTERNAL_SAMPLE_DRAG_MIME = 'application/x-samplerhub-sample';

/**
 * 相似音检索 — 非模态浮窗（不遮挡主库列表）：
 * - 从曲库直接搜索 / 点选采样作为种子（无需关闭窗口即可连续换种子对比结果）
 * - 支持从主库把采样直接拖进本窗口任意位置（弹窗打开期间列表走内部 HTML5 拖拽）
 * - 支持拖入外部音频文件、点击选择文件、现场录音几秒
 * 主进程用 12 维频谱特征向量做 cosine 相似度排序，完全离线。
 */
const SimilarSoundModal: React.FC<SimilarSoundModalProps> = ({
  open,
  onClose,
  seedSampleId = null,
  onLocateSample,
}) => {
  const { t } = useTranslation();
  const { mounted, leaving } = useModalPresence(open);
  const dialogRef = useRef<HTMLDivElement>(null);

  const [results, setResults] = useState<SimilarItem[]>([]);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [seedLabel, setSeedLabel] = useState('');
  const [activeSeedId, setActiveSeedId] = useState<number | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [recording, setRecording] = useState(false);
  const [inputTab, setInputTab] = useState<'library' | 'external'>('library');
  const [libQuery, setLibQuery] = useState('');
  const [debouncedLibQuery, setDebouncedLibQuery] = useState('');
  const [headerDragging, setHeaderDragging] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const mediaRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const searchSeqRef = useRef(0);
  const dragDepthRef = useRef(0);
  const panelOffsetRef = useRef({ x: 0, y: 0 });
  const headerDragRef = useRef<{ startX: number; startY: number; baseX: number; baseY: number } | null>(null);

  const stopRecording = useCallback(() => {
    const mr = mediaRef.current;
    if (mr && mr.state !== 'inactive') {
      mr.stop();
    }
    setRecording(false);
  }, []);

  const stopStream = useCallback(() => {
    const stream = streamRef.current;
    if (stream) {
      stream.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
  }, []);

  const runSearch = useCallback(async (payload: { sampleId?: number; audioBytes?: Uint8Array; fileName?: string }) => {
    const seq = ++searchSeqRef.current;
    setActiveSeedId(typeof payload.sampleId === 'number' ? payload.sampleId : null);
    setSearching(true);
    setError(null);
    try {
      const res = await ipcClient.findSimilarByAudio({ ...payload, limit: 15 });
      if (seq !== searchSeqRef.current) return;
      const items = res.items || [];
      setResults(items);
      setSeedLabel(res.source?.fileName || payload.fileName || '');
      if (items.length === 0) {
        setError(t('similar.emptyLibrary', '曲库中还没有带声音特征向量的采样。请先导入采样，等待后台自动分析完成后再试。'));
      }
    } catch (err) {
      if (seq !== searchSeqRef.current) return;
      setResults([]);
      setError((err as Error).message || t('similar.failed', '无法分析这段音频：请尝试 WAV 文件，或安装 ffmpeg 以解析其它格式。'));
    } finally {
      if (seq === searchSeqRef.current) setSearching(false);
    }
  }, [t]);

  // 打开时：有种子就自动检索；否则重置为干净的初始面板
  useEffect(() => {
    if (!mounted) return;
    setResults([]);
    setError(null);
    setDragOver(false);
    dragDepthRef.current = 0;
    panelOffsetRef.current = { x: 0, y: 0 };
    if (dialogRef.current) dialogRef.current.style.transform = '';
    if (seedSampleId) {
      void runSearch({ sampleId: seedSampleId });
    } else {
      setSeedLabel('');
      setActiveSeedId(null);
    }
  }, [mounted, seedSampleId, runSearch]);

  // Esc 关闭
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    if (!open && mediaRef.current && mediaRef.current.state !== 'inactive') {
      mediaRef.current.stop();
    }
    if (!open) setRecording(false);
  }, [open]);

  useEffect(() => () => {
    try {
      const mr = mediaRef.current;
      if (mr && mr.state !== 'inactive') mr.stop();
    } catch { /* ignore */ }
    stopStream();
  }, [stopStream]);

  // 曲库种子列表搜索（服务端 FTS / 文件名检索 + 防抖）
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedLibQuery(libQuery.trim()), 200);
    return () => clearTimeout(timer);
  }, [libQuery]);

  const { data: libData, isLoading: libLoading } = useQuery({
    queryKey: ['similarLibrarySeeds', debouncedLibQuery],
    enabled: open && mounted && inputTab === 'library',
    placeholderData: keepPreviousData,
    staleTime: 15_000,
    queryFn: () => ipcClient.searchSamples({
      query: debouncedLibQuery || undefined,
      fileType: 'audio',
      limit: LIB_PAGE_SIZE,
      offset: 0,
      sortField: 'fileName',
      sortDirection: 'asc',
    }),
  });
  const libSamples: Sample[] = libData?.items ?? [];

  const handleFile = useCallback(async (file: File | null | undefined) => {
    if (!file) return;
    if (file.size === 0) {
      setError(t('similar.failed', '无法分析这段音频：请尝试 WAV 文件，或安装 ffmpeg 以解析其它格式。'));
      return;
    }
    if (file.size > MAX_AUDIO_BYTES) {
      setError(t('similar.tooLarge', '音频文件过大（上限 100MB）'));
      return;
    }
    try {
      const buf = await file.arrayBuffer();
      await runSearch({ audioBytes: new Uint8Array(buf), fileName: file.name });
    } catch (err) {
      setError((err as Error).message || t('similar.failed', '无法分析这段音频：请尝试 WAV 文件，或安装 ffmpeg 以解析其它格式。'));
    }
  }, [runSearch, t]);

  // 按磁盘 / 预览路径读取字节并检索（库内 filePath、拖拽 text/x-file-path 等通用兜底）
  const handlePath = useCallback(async (filePath: string, explicitName?: string) => {
    try {
      const ab = await ipcClient.getAudioBuffer(filePath);
      const bytes = ab instanceof Uint8Array
        ? new Uint8Array(ab.buffer.slice(ab.byteOffset, ab.byteOffset + ab.byteLength))
        : new Uint8Array((ab as ArrayBuffer).slice(0));
      if (bytes.byteLength === 0) throw new Error('empty');
      const fallbackName = filePath.split(/[\\/]/).pop() || 'audio.wav';
      await runSearch({ audioBytes: bytes, fileName: explicitName || fallbackName });
    } catch (err) {
      setResults([]);
      setError((err as Error)?.message?.slice(0, 140) || t('similar.failed', '无法分析这段音频：请尝试 WAV 文件，或安装 ffmpeg 以解析其它格式。'));
    }
  }, [runSearch, t]);

  // 统一接收三类拖拽：① 库内拖拽 JSON（带 sampleId 秒搜）② 文本路径 ③ 外部 OS 文件
  const handleDataTransferDrop = useCallback(async (dt: DataTransfer | null) => {
    if (!dt) return;
    try {
      const internalRaw = dt.getData(INTERNAL_SAMPLE_DRAG_MIME);
      if (internalRaw) {
        try {
          const parsed = JSON.parse(internalRaw) as { id?: number; filePath?: string; fileName?: string };
          if (typeof parsed?.id === 'number' && Number.isInteger(parsed.id) && parsed.id > 0) {
            await runSearch({ sampleId: parsed.id, fileName: parsed.fileName });
            return;
          }
          if (parsed?.filePath) {
            await handlePath(parsed.filePath, parsed.fileName);
            return;
          }
        } catch { /* malformed json falls through to path/files */ }
      }

      const plainPath = (dt.getData('text/x-file-path') || dt.getData('text/plain') || '').trim();
      if (plainPath && (plainPath.startsWith('online-preview://') || (AUDIO_EXT_RE.test(plainPath) && !plainPath.includes('\n')))) {
        await handlePath(plainPath);
        return;
      }

      const file = dt.files?.[0];
      if (file) {
        await handleFile(file);
        return;
      }

      setError(t('similar.dropUnsupported', '请拖入音频文件或曲库里的音频采样'));
    } catch (err) {
      setError((err as Error)?.message || t('similar.dropUnsupported', '请拖入音频文件或曲库里的音频采样'));
    }
  }, [runSearch, handlePath, handleFile, t]);

  // 标题栏拖拽移动浮窗位置（方便让开用户正在看的主库区域；直接写 DOM transform 不触发 React 重渲染）
  const handleHeaderPointerDown = useCallback((e: React.PointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest('button')) return;
    headerDragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      baseX: panelOffsetRef.current.x,
      baseY: panelOffsetRef.current.y,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
    setHeaderDragging(true);
  }, []);

  const handleHeaderPointerMove = useCallback((e: React.PointerEvent<HTMLElement>) => {
    const d = headerDragRef.current;
    if (!d || !dialogRef.current) return;
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    const maxX = Math.max(160, window.innerWidth - 160);
    const maxY = Math.max(120, window.innerHeight - 120);
    const nextX = Math.min(maxX, Math.max(-maxX, d.baseX + dx));
    const nextY = Math.min(maxY, Math.max(-maxY, d.baseY + dy));
    panelOffsetRef.current = { x: nextX, y: nextY };
    dialogRef.current.style.transform = `translate(${nextX}px, ${nextY}px)`;
  }, []);

  const handleHeaderPointerUp = useCallback((e: React.PointerEvent<HTMLElement>) => {
    if (!headerDragRef.current) return;
    headerDragRef.current = null;
    try { e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
    setHeaderDragging(false);
  }, []);

  const handleRecordClick = useCallback(async () => {
    if (recording) {
      stopRecording();
      return;
    }
    try {
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
        throw new Error('unsupported');
      }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      const chunks: BlobPart[] = [];
      const mr = new MediaRecorder(stream);
      mr.ondataavailable = (e) => { if (e.data.size > 0) chunks.push(e.data); };
      mr.onstop = async () => {
        setRecording(false);
        stopStream();
        try {
          const blob = new Blob(chunks, { type: mr.mimeType || 'audio/webm' });
          const ab = await blob.arrayBuffer();
          // 用共享 AudioContext 解码，绝不 close 全局共享上下文
          const ctx = getSharedAudioContext();
          const decoded = await new Promise<AudioBuffer>((resolve, reject) => {
            ctx.decodeAudioData(ab.slice(0), resolve, () => reject(new Error('decode failed')));
          });
          const mono = decoded.getChannelData(0);
          const maxSamples = Math.min(mono.length, Math.floor(decoded.sampleRate * 8));
          const wav = encodeWavPcm16([mono.slice(0, maxSamples)], decoded.sampleRate);
          await runSearch({ audioBytes: wav, fileName: 'recording.wav' });
        } catch {
          setSearching(false);
          setError(t('similar.failed', '无法分析这段音频：请尝试 WAV 文件，或安装 ffmpeg 以解析其它格式。'));
        }
      };
      mediaRef.current = mr;
      mr.start();
      setRecording(true);
      window.setTimeout(() => {
        if (mediaRef.current && mediaRef.current.state === 'recording') mediaRef.current.stop();
      }, MAX_RECORD_MS);
    } catch {
      setRecording(false);
      stopStream();
      feedback.toast.error(t('similar.micError', '当前环境无法访问麦克风或开始录音'));
    }
  }, [recording, runSearch, stopRecording, stopStream, t]);

  if (!mounted) return null;

  const handlePlay = (item: SimilarItem) => {
    usePlayerStore.getState().play(item.id, item.filePath, item.fileName);
  };

  const handleLocate = (item: SimilarItem) => {
    onLocateSample?.(item.id);
    onClose();
  };

  const modal = (
    <div className={`${s.backdrop} ${leaving ? s.leaving : ''}`} data-ui="similar-sound-backdrop">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="false"
        aria-labelledby="similar-sound-title"
        className={`${s.dialog} ${leaving ? s.leaving : ''} ${dragOver ? s.dialogDragOver : ''}`.trim()}
        data-ui="similar-sound-dialog"
        data-drag-over={dragOver ? 'true' : 'false'}
        onDragEnter={(e) => {
          e.preventDefault();
          e.stopPropagation();
          dragDepthRef.current += 1;
          setDragOver(true);
        }}
        onDragOver={(e) => {
          e.preventDefault();
          e.stopPropagation();
          e.dataTransfer.dropEffect = 'copy';
          if (!dragOver) setDragOver(true);
        }}
        onDragLeave={(e) => {
          e.preventDefault();
          e.stopPropagation();
          dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
          if (dragDepthRef.current === 0) setDragOver(false);
        }}
        onDrop={(e) => {
          e.preventDefault();
          e.stopPropagation();
          dragDepthRef.current = 0;
          setDragOver(false);
          void handleDataTransferDrop(e.dataTransfer);
        }}
      >
        <header
          className={`${s.header} ${headerDragging ? s.headerDragging : ''}`.trim()}
          onPointerDown={handleHeaderPointerDown}
          onPointerMove={handleHeaderPointerMove}
          onPointerUp={handleHeaderPointerUp}
          title={t('similar.subtitle', '从曲库挑采样、直接拖入库内采样或外部音频，找相似声音')}
          data-ui={uiClassTokens([s], `${s.header} ${headerDragging ? s.headerDragging : ''}`)}
        >
          <div className={s.headerText} data-ui={uiClassTokens([s], s.headerText)}>
            <h2 id="similar-sound-title" className={s.title} data-ui={uiClassTokens([s], s.title)}>
              <LineIcon name="waveform" size={16} />
              {t('similar.title', '相似音检索')}
            </h2>
            <p className={s.subtitle} data-ui={uiClassTokens([s], s.subtitle)}>
              {t('similar.subtitle', '从曲库挑采样、直接拖入库内采样或外部音频，找相似声音')}
            </p>
          </div>
          <button type="button" className={s.closeBtn} onClick={onClose} aria-label={t('similar.close', '关闭')} data-ui={uiClassTokens([s], s.closeBtn)}>
            <CloseOutlined />
          </button>
        </header>

        {seedLabel && (
          <div className={s.seedRow} data-ui={uiClassTokens([s], s.seedRow)}>
            <span className={s.seedTag} data-ui={uiClassTokens([s], s.seedTag)}>
              {t('similar.seedLabel', '种子音频')}: {seedLabel}
            </span>
          </div>
        )}

        <div className={s.inputTabs} role="tablist" data-ui={uiClassTokens([s], s.inputTabs)}>
          <button
            type="button"
            role="tab"
            aria-selected={inputTab === 'library'}
            className={`${s.inputTab} ${inputTab === 'library' ? s.inputTabActive : ''}`.trim()}
            onClick={() => setInputTab('library')}
            data-testid="similar-tab-library"
            data-ui={uiClassTokens([s], `${s.inputTab} ${inputTab === 'library' ? s.inputTabActive : ''}`)}
          >
            {t('similar.tabLibrary', '从曲库选择')}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={inputTab === 'external'}
            className={`${s.inputTab} ${inputTab === 'external' ? s.inputTabActive : ''}`.trim()}
            onClick={() => setInputTab('external')}
            data-testid="similar-tab-external"
            data-ui={uiClassTokens([s], `${s.inputTab} ${inputTab === 'external' ? s.inputTabActive : ''}`)}
          >
            {t('similar.tabExternal', '外部音频 / 录音')}
          </button>
        </div>

        {inputTab === 'library' ? (
          <div className={s.libraryPicker} data-ui={uiClassTokens([s], s.libraryPicker)}>
            <input
              type="text"
              className={s.libSearch}
              value={libQuery}
              onChange={(e) => setLibQuery(e.target.value)}
              placeholder={t('similar.libSearchPlaceholder', '搜索曲库采样名作为种子…')}
              data-testid="similar-lib-search"
              data-ui={uiClassTokens([s], s.libSearch)}
            />
            <div className={s.libList} data-testid="similar-lib-list" data-ui={uiClassTokens([s], s.libList)}>
              {libLoading ? (
                <div className={s.libEmpty} data-ui={uiClassTokens([s], s.libEmpty)}>{t('similar.libLoading', '正在加载曲库…')}</div>
              ) : libSamples.length === 0 ? (
                <div className={s.libEmpty} data-ui={uiClassTokens([s], s.libEmpty)}>{t('similar.libEmpty', '没有找到匹配的音频采样')}</div>
              ) : (
                libSamples.map((sample) => {
                  const isActive = activeSeedId === sample.id;
                  return (
                    <button
                      key={sample.id}
                      type="button"
                      className={`${s.libRow} ${isActive ? s.libRowActive : ''}`.trim()}
                      onClick={() => { void runSearch({ sampleId: sample.id }); }}
                      title={`${sample.fileName} · ${tr('点击以此采样为种子找相似', 'Click to find similar sounds using this sample as seed')}`}
                      data-testid="similar-lib-row"
                      data-sample-id={sample.id}
                      data-active={isActive ? 'true' : 'false'}
                      data-ui={uiClassTokens([s], `${s.libRow} ${isActive ? s.libRowActive : ''}`)}
                    >
                      <span className={s.libName} data-ui={uiClassTokens([s], s.libName)}>{sample.fileName}</span>
                      <span className={s.libMeta} data-ui={uiClassTokens([s], s.libMeta)}>
                        {[
                          sample.duration > 0 ? formatDuration(sample.duration) : '',
                          sample.bpm ? `${Math.round(sample.bpm)} BPM` : '',
                        ].filter(Boolean).join(' · ')}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
            <span className={s.libHint} data-ui={uiClassTokens([s], s.libHint)}>
              {t('similar.libHint', '点击任意采样立即检索；也可以从主库直接拖采样进本窗口')}
            </span>
          </div>
        ) : (
          <div className={s.actions} data-ui={uiClassTokens([s], s.actions)}>
            <div
              className={`${s.dropZone} ${dragOver ? s.dropZoneActive : ''}`.trim()}
              role="button"
              tabIndex={0}
              onClick={() => fileInputRef.current?.click()}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInputRef.current?.click(); } }}
              data-testid="similar-drop-zone"
              data-ui={uiClassTokens([s], `${s.dropZone} ${dragOver ? s.dropZoneActive : ''}`)}
            >
              <LineIcon name="waveform" size={20} />
              <span className={s.dropTitle} data-ui={uiClassTokens([s], s.dropTitle)}>{t('similar.dropTitle', '拖入音频或库内采样，或点击选择文件')}</span>
              <span className={s.dropHint} data-ui={uiClassTokens([s], s.dropHint)}>{t('similar.dropHint', 'WAV 识别效果最好；MP3 / M4A / FLAC 等需系统安装 ffmpeg')}</span>
              <input
                ref={fileInputRef}
                type="file"
                accept="audio/*,.wav,.mp3,.flac,.ogg,.m4a,.aiff,.aif,.aac"
                className={s.fileInput}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  void handleFile(file);
                }}
              />
            </div>

            <button
              type="button"
              className={`${s.recordBtn} ${recording ? s.recordBtnActive : ''}`.trim()}
              onClick={() => void handleRecordClick()}
              data-testid="similar-record-btn"
              data-ui={uiClassTokens([s], `${s.recordBtn} ${recording ? s.recordBtnActive : ''}`)}
            >
              <LineIcon name="mic" size={16} />
              <span>{recording ? t('similar.recordStop', '停止并检索') : t('similar.record', '录一段找相似（最多 5 秒）')}</span>
            </button>
          </div>
        )}

        <div className={s.resultArea} data-ui={uiClassTokens([s], s.resultArea)}>
          {searching ? (
            <div className={s.stateBox} data-ui={uiClassTokens([s], s.stateBox)}>
              <LineIcon name="waveform" size={18} />
              <span>{t('similar.searching', '正在分析声音特征并检索曲库…')}</span>
            </div>
          ) : error ? (
            <div className={s.stateBox} data-ui={uiClassTokens([s], s.stateBox)}>
              <span>{error}</span>
            </div>
          ) : results.length === 0 ? (
            <div className={s.stateBox} data-ui={uiClassTokens([s], s.stateBox)}>
              <span>{t('similar.empty', '还没有结果 —— 从上方曲库点选一个采样，或拖入音频开始检索。')}</span>
            </div>
          ) : (
            <>
              <div className={s.resultHeader} data-ui={uiClassTokens([s], s.resultHeader)}>
                {t('similar.results', { count: results.length })}
              </div>
              <ul className={s.resultList} data-ui={uiClassTokens([s], s.resultList)}>
                {results.map((item, idx) => {
                  const pct = Math.round(Math.max(0, Math.min(1, item.similarity)) * 100);
                  return (
                    <li key={item.id} className={s.resultRow} data-testid="similar-result-row" data-ui={uiClassTokens([s], s.resultRow)}>
                      <span className={s.rank} data-ui={uiClassTokens([s], s.rank)}>{idx + 1}</span>
                      <button
                        type="button"
                        className={s.playBtn}
                        onClick={() => handlePlay(item)}
                        aria-label={t('similar.play', '试听')}
                        title={t('similar.play', '试听')}
                        data-ui={uiClassTokens([s], s.playBtn)}
                      >
                        <LineIcon name="play" size={13} />
                      </button>
                      <div className={s.mainCol} data-ui={uiClassTokens([s], s.mainCol)}>
                        <div className={s.nameRow} data-ui={uiClassTokens([s], s.nameRow)}>
                          <span className={s.fileName} title={item.fileName} data-ui={uiClassTokens([s], s.fileName)}>{item.fileName}</span>
                          <span className={s.meta} data-ui={uiClassTokens([s], s.meta)}>
                            {formatDuration(item.duration || 0)}
                            {item.bpm != null ? ` · ${Math.round(item.bpm)} BPM` : ''}
                            {item.key ? ` · ${item.key}` : ''}
                          </span>
                        </div>
                        <div className={s.barRow} data-ui={uiClassTokens([s], s.barRow)}>
                          <div className={s.barTrack} data-ui={uiClassTokens([s], s.barTrack)}>
                            <div className={s.barFill} style={{ width: `${pct}%` }} data-ui={uiClassTokens([s], s.barFill)} />
                          </div>
                          <span className={s.score} data-ui={uiClassTokens([s], s.score)}>{pct}%</span>
                        </div>
                      </div>
                      <button
                        type="button"
                        className={s.locateBtn}
                        onClick={() => handleLocate(item)}
                        data-ui={uiClassTokens([s], s.locateBtn)}
                      >
                        {t('similar.locate', '定位')}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </div>

        <footer className={s.footer} data-ui={uiClassTokens([s], s.footer)}>
          {t('similar.footerNote', '基于本地声音特征（亮度、频谱平坦度、频带能量等 12 维）离线比对，不会上传任何音频。')}
        </footer>
      </div>
    </div>
  );

  return createPortal(modal, document.body);
};

export default SimilarSoundModal;

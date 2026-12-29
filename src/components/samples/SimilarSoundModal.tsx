import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { CloseOutlined } from '@ant-design/icons';
import { LineIcon } from '../common/LineIcon';
import { useModalPresence } from '../../hooks/useModalPresence';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { ipcClient } from '../../services/ipcClient';
import { usePlayerStore } from '../../stores/playerStore';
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

/**
 * 相似音检索 — 以「声音」为输入的库内检索：
 * - 拖入 / 选择任意音频文件
 * - 现场录音几秒（renderer 编码 16-bit WAV）
 * - 以当前选中的库内采样为种子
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
  useFocusTrap({ active: mounted, containerRef: dialogRef });

  const [results, setResults] = useState<SimilarItem[]>([]);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [seedLabel, setSeedLabel] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const [recording, setRecording] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const mediaRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const searchSeqRef = useRef(0);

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

  // 打开时：有种子就自动检索；否则清空上一次结果
  useEffect(() => {
    if (!mounted) return;
    setResults([]);
    setError(null);
    if (seedSampleId) {
      void runSearch({ sampleId: seedSampleId });
    } else {
      setSeedLabel('');
    }
  }, [mounted, seedSampleId, runSearch]);

  // Esc 关闭 + 关闭时清理录音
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

  const handleFile = useCallback(async (file: File | null | undefined) => {
    if (!file) return;
    if (file.size === 0) {
      feedback.toast.error(t('similar.failed', '无法分析这段音频：请尝试 WAV 文件，或安装 ffmpeg 以解析其它格式。'));
      return;
    }
    if (file.size > MAX_AUDIO_BYTES) {
      feedback.toast.error(t('similar.tooLarge', '音频文件过大（上限 100MB）'));
      return;
    }
    try {
      const buf = await file.arrayBuffer();
      await runSearch({ audioBytes: new Uint8Array(buf), fileName: file.name });
    } catch (err) {
      setError((err as Error).message || t('similar.failed', '无法分析这段音频：请尝试 WAV 文件，或安装 ffmpeg 以解析其它格式。'));
    }
  }, [runSearch, t]);

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOver(false);
    const file = e.dataTransfer?.files?.[0];
    void handleFile(file);
  }, [handleFile]);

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
          const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
          const ctx = new AudioCtx();
          const decoded = await ctx.decodeAudioData(ab);
          await ctx.close();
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
    <div
      className={`${s.backdrop} ${leaving ? s.leaving : ''}`}
      data-ui="similar-sound-backdrop"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="similar-sound-title"
        className={`${s.dialog} ${leaving ? s.leaving : ''}`}
        data-ui="similar-sound-dialog"
      >
        <header className={s.header}>
          <div className={s.headerText}>
            <h2 id="similar-sound-title" className={s.title}>
              <LineIcon name="waveform" size={16} />
              {t('similar.title', '相似音检索')}
            </h2>
            <p className={s.subtitle}>
              {t('similar.subtitle', '拖入一段音频或现场录几秒，按声音特征在你的曲库里找相似采样')}
            </p>
          </div>
          <button type="button" className={s.closeBtn} onClick={onClose} aria-label={t('similar.close', '关闭')}>
            <CloseOutlined />
          </button>
        </header>

        {seedLabel && (
          <div className={s.seedRow}>
            <span className={s.seedTag}>
              {t('similar.seedLabel', '种子音频')}: {seedLabel}
            </span>
          </div>
        )}

        <div className={s.actions}>
          <div
            className={`${s.dropZone} ${dragOver ? s.dropZoneActive : ''}`}
            role="button"
            tabIndex={0}
            onClick={() => fileInputRef.current?.click()}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInputRef.current?.click(); } }}
            onDragOver={(e) => { e.preventDefault(); e.stopPropagation(); setDragOver(true); }}
            onDragLeave={(e) => { e.preventDefault(); setDragOver(false); }}
            onDrop={handleDrop}
            data-testid="similar-drop-zone"
          >
            <LineIcon name="waveform" size={20} />
            <span className={s.dropTitle}>{t('similar.dropTitle', '拖入音频文件，或点击选择')}</span>
            <span className={s.dropHint}>{t('similar.dropHint', 'WAV 识别效果最好；MP3 / M4A / FLAC 等需系统安装 ffmpeg')}</span>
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
            className={`${s.recordBtn} ${recording ? s.recordBtnActive : ''}`}
            onClick={() => void handleRecordClick()}
            data-testid="similar-record-btn"
          >
            <LineIcon name="mic" size={16} />
            <span>{recording ? t('similar.recordStop', '停止并检索') : t('similar.record', '录一段找相似（最多 5 秒）')}</span>
          </button>
        </div>

        <div className={s.resultArea}>
          {searching ? (
            <div className={s.stateBox}>
              <LineIcon name="waveform" size={18} />
              <span>{t('similar.searching', '正在分析声音特征并检索曲库…')}</span>
            </div>
          ) : error ? (
            <div className={s.stateBox}>
              <span>{error}</span>
            </div>
          ) : results.length === 0 ? (
            <div className={s.stateBox}>
              <span>{t('similar.empty', '还没有结果 —— 拖入音频、录一段，或对选中的采样点击“找相似”。')}</span>
            </div>
          ) : (
            <>
              <div className={s.resultHeader}>
                {t('similar.results', { count: results.length })}
              </div>
              <ul className={s.resultList}>
                {results.map((item, idx) => {
                  const pct = Math.round(Math.max(0, Math.min(1, item.similarity)) * 100);
                  return (
                    <li key={item.id} className={s.resultRow} data-testid="similar-result-row">
                      <span className={s.rank}>{idx + 1}</span>
                      <button
                        type="button"
                        className={s.playBtn}
                        onClick={() => handlePlay(item)}
                        aria-label={t('similar.play', '试听')}
                        title={t('similar.play', '试听')}
                      >
                        <LineIcon name="play" size={13} />
                      </button>
                      <div className={s.mainCol}>
                        <div className={s.nameRow}>
                          <span className={s.fileName} title={item.fileName}>{item.fileName}</span>
                          <span className={s.meta}>
                            {formatDuration(item.duration || 0)}
                            {item.bpm != null ? ` · ${Math.round(item.bpm)} BPM` : ''}
                            {item.key ? ` · ${item.key}` : ''}
                          </span>
                        </div>
                        <div className={s.barRow}>
                          <div className={s.barTrack}>
                            <div className={s.barFill} style={{ width: `${pct}%` }} />
                          </div>
                          <span className={s.score}>{pct}%</span>
                        </div>
                      </div>
                      <button
                        type="button"
                        className={s.locateBtn}
                        onClick={() => handleLocate(item)}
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

        <footer className={s.footer}>
          {t('similar.footerNote', '基于本地声音特征（亮度、频谱平坦度、频带能量等 12 维）离线比对，不会上传任何音频。')}
        </footer>
      </div>
    </div>
  );

  return createPortal(modal, document.body);
};

export default SimilarSoundModal;

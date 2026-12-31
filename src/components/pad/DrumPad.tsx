import { uiClassTokens } from '../../utils/uiClassTokens'
import React, { useRef, useCallback, useState } from 'react';
import { UploadOutlined, SoundOutlined, DownOutlined, UpOutlined, CustomerServiceOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import type { PadConfig } from '../../stores/padStore';
import s from '../../styles/components/pad/drum-pad.module.css';

interface DrumPadProps {
  pad: PadConfig;
  isActive: boolean;
  onTrigger: (id: string, velocity?: number) => void;
  onVolumeChange: (id: string, volume: number) => void;
  onPanChange: (id: string, pan: number) => void;
  onPitchChange?: (id: string, pitch: number) => void;
  onModeChange: (id: string, mode: 'oneshot' | 'loop') => void;
  onDelaySendChange?: (id: string, send: number) => void;
  onReverbSendChange?: (id: string, send: number) => void;
  onFileUpload: (id: string, file: File) => void;
  onSelectSample?: (id: string) => void;
  onDropSample?: (id: string, filePath: string, fileName: string) => void;
}

const PAD_HUES: Record<string, string> = {
  Q: '#FF5A3C', W: '#FFB020', E: '#E5D549',
  A: '#2DD4BF', S: '#38BDF8', D: '#818CF8',
  Z: '#C084FC', X: '#F472B6', C: '#34D399',
};

const DrumPad: React.FC<DrumPadProps> = ({
  pad,
  isActive,
  onTrigger,
  onVolumeChange,
  onPanChange,
  onPitchChange,
  onModeChange,
  onDelaySendChange,
  onReverbSendChange,
  onFileUpload,
  onSelectSample,
  onDropSample,
}) => {
  const { t } = useTranslation();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const [expanded, setExpanded] = useState(false);

  const hue = PAD_HUES[pad.key] || '#FF5A3C';
  const hasSample = !!pad.filePath || !!pad.sampleId;

  const handleClick = useCallback(() => onTrigger(pad.id), [pad.id, onTrigger]);

  const handleFileChange = useCallback((event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    // 与拖放一致：部分 Windows 音频（如 .m4a/.aiff）File.type 为空，需按扩展名兜底
    if (file && (file.type.startsWith('audio/') || /\.(wav|mp3|flac|aiff?|ogg|m4a)$/i.test(file.name))) onFileUpload(pad.id, file);
    event.target.value = '';
  }, [pad.id, onFileUpload]);

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(false);
    let filePath = e.dataTransfer.getData('text/x-file-path');
    if (!filePath && e.dataTransfer.files.length > 0) {
      const file = e.dataTransfer.files[0];
      if (file.type.startsWith('audio/') || /\.(wav|mp3|flac|aiff|ogg|m4a)$/i.test(file.name)) {
        filePath = window.electronAPI.getPathForFile(file);
      }
    }
    if (filePath && onDropSample) {
      const fileName = filePath.split(/[\\/]/).pop() || 'Unknown';
      onDropSample(pad.id, filePath, fileName);
    }
  }, [pad.id, onDropSample]);

  return (
    <div
      className={`${s.padContainer} ${!hasSample ? s.padEmpty : ''} ${isDragOver ? s.padDragOver : ''}`}
      style={{ '--pad-color': hue } as React.CSSProperties}
      onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; setIsDragOver(true); }}
      onDragLeave={() => setIsDragOver(false)}
      onDrop={handleDrop}
     data-ui={uiClassTokens([s], (`${s.padContainer} ${!hasSample ? s.padEmpty : ''} ${isDragOver ? s.padDragOver : ''}`))}>
      {/* Tactile velocity pad */}
      <div
        className={`${s.padButton} ${isActive ? s.padActive : ''}`}
        onClick={handleClick}
        role="button"
        tabIndex={0}
        aria-label={`${t('pad.play')} ${pad.name}`}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); handleClick(); }
        }}
       data-ui={uiClassTokens([s], (`${s.padButton} ${isActive ? s.padActive : ''}`))}>
        <span className={s.padKeyCap} data-ui={uiClassTokens([s], (s.padKeyCap))}>{pad.key}</span>
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); onModeChange(pad.id, pad.mode === 'oneshot' ? 'loop' : 'oneshot'); }}
          className={`${s.padModeChip} ${pad.mode === 'loop' ? s.padModeLoop : ''}`}
          title={pad.mode === 'oneshot' ? t('pad.oneshot') : t('pad.loop')}
         data-ui={uiClassTokens([s], (`${s.padModeChip} ${pad.mode === 'loop' ? s.padModeLoop : ''}`))}>
          {pad.mode === 'loop' ? 'LOOP' : '1-SHOT'}
        </button>

        <div className={s.padGlyph} aria-hidden="true" data-ui={uiClassTokens([s], (s.padGlyph))}>
          <SoundOutlined />
        </div>
        <span className={s.padName} data-ui={uiClassTokens([s], (s.padName))}>{pad.name}</span>
        {pad.sampleName && (
          <span
            title={pad.sampleName}
            style={{ display: 'block', maxWidth: '100%', fontSize: 10, lineHeight: 1.2, opacity: 0.65, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
          >
            {pad.sampleName}
          </span>
        )}
      </div>

      {/* Compact core controls */}
      <div className={s.padControls} data-ui={uiClassTokens([s], (s.padControls))}>
        <div className={s.coreSliders} data-ui={uiClassTokens([s], (s.coreSliders))}>
          <div className={s.controlRow} data-ui={uiClassTokens([s], (s.controlRow))}>
            <span className={s.panLabel} data-ui={uiClassTokens([s], (s.panLabel))}>VOL</span>
            <input
              type="range" min="0" max="1" step="0.01" value={pad.volume}
              onChange={(e) => onVolumeChange(pad.id, parseFloat(e.target.value))}
              className={s.slider} aria-label={`${pad.name} volume`}
             data-ui={uiClassTokens([s], (s.slider))}/>
            <span className={s.controlValue} data-ui={uiClassTokens([s], (s.controlValue))}>{Math.round(pad.volume * 100)}</span>
          </div>
          <div className={s.controlRow} data-ui={uiClassTokens([s], (s.controlRow))}>
            <span className={s.panLabel} data-ui={uiClassTokens([s], (s.panLabel))}>PAN</span>
            <input
              type="range" min="-1" max="1" step="0.01" value={pad.pan}
              onChange={(e) => onPanChange(pad.id, parseFloat(e.target.value))}
              className={s.slider} aria-label={`${pad.name} pan`}
             data-ui={uiClassTokens([s], (s.slider))}/>
            <span className={s.controlValue} data-ui={uiClassTokens([s], (s.controlValue))}>
              {pad.pan > 0 ? `R${Math.round(pad.pan * 100)}` : pad.pan < 0 ? `L${Math.round(-pad.pan * 100)}` : 'C'}
            </span>
          </div>
        </div>

        {expanded && (
          <div className={s.extraControls} data-ui={uiClassTokens([s], (s.extraControls))}>
            {onPitchChange && (
              <div className={s.controlRow} data-ui={uiClassTokens([s], (s.controlRow))}>
                <span className={s.panLabel} data-ui={uiClassTokens([s], (s.panLabel))}>PITCH</span>
                <input type="range" min="-12" max="12" step="1" value={pad.pitch}
                  onChange={(e) => onPitchChange(pad.id, parseInt(e.target.value))} className={s.slider} aria-label={`${pad.name} pitch`}  data-ui={uiClassTokens([s], (s.slider))}/>
                <span className={s.controlValue} data-ui={uiClassTokens([s], (s.controlValue))}>{pad.pitch > 0 ? `+${pad.pitch}` : pad.pitch}</span>
              </div>
            )}
            {onDelaySendChange && (
              <div className={s.controlRow} data-ui={uiClassTokens([s], (s.controlRow))}>
                <span className={s.panLabel} data-ui={uiClassTokens([s], (s.panLabel))}>DEL</span>
                <input type="range" min="0" max="1" step="0.01" value={pad.delaySend}
                  onChange={(e) => onDelaySendChange(pad.id, parseFloat(e.target.value))} className={s.slider} aria-label={`${pad.name} delay send`}  data-ui={uiClassTokens([s], (s.slider))}/>
                <span className={s.controlValue} data-ui={uiClassTokens([s], (s.controlValue))}>{Math.round(pad.delaySend * 100)}</span>
              </div>
            )}
            {onReverbSendChange && (
              <div className={s.controlRow} data-ui={uiClassTokens([s], (s.controlRow))}>
                <span className={s.panLabel} data-ui={uiClassTokens([s], (s.panLabel))}>REV</span>
                <input type="range" min="0" max="1" step="0.01" value={pad.reverbSend}
                  onChange={(e) => onReverbSendChange(pad.id, parseFloat(e.target.value))} className={s.slider} aria-label={`${pad.name} reverb send`}  data-ui={uiClassTokens([s], (s.slider))}/>
                <span className={s.controlValue} data-ui={uiClassTokens([s], (s.controlValue))}>{Math.round(pad.reverbSend * 100)}</span>
              </div>
            )}
          </div>
        )}

        <div className={s.padActions} data-ui={uiClassTokens([s], (s.padActions))}>
          <button type="button" onClick={() => setExpanded(!expanded)} className={`${s.actionBtn} ${expanded ? s.actionBtnActive : ''}`} title="Pitch / Delay / Reverb" data-ui={uiClassTokens([s], (`${s.actionBtn} ${expanded ? s.actionBtnActive : ''}`))}>
            {expanded ? <UpOutlined /> : <DownOutlined />}
            <span>{expanded ? t('pad.collapse') : t('pad.fineTune')}</span>
          </button>
          <button type="button" onClick={() => fileInputRef.current?.click()} className={s.actionBtn} title={t('pad.loadAudio')} data-ui={uiClassTokens([s], (s.actionBtn))}>
            <UploadOutlined />
          </button>
          {onSelectSample && (
            <button type="button" onClick={() => onSelectSample(pad.id)} className={s.actionBtn} title={t('pad.selectFromLibrary')} data-ui={uiClassTokens([s], (s.actionBtn))}>
              <CustomerServiceOutlined />
            </button>
          )}
        </div>
      </div>
      <input ref={fileInputRef} type="file" accept="audio/*,.wav,.mp3,.flac,.ogg,.aiff,.aif,.m4a" onChange={handleFileChange} className={s.hiddenInput}  data-ui={uiClassTokens([s], (s.hiddenInput))}/>
    </div>
  );
};

export default DrumPad;

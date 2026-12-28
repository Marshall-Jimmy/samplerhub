/**
 * MIDI 预览组件（详情面板内嵌）
 * 展示与主题一致的精美钢琴卷帘、音轨筛选、拍号/音符统计与乐器标签。
 */
import { uiClassTokens } from '../../utils/uiClassTokens'
import React, { useMemo, useState, useCallback, useEffect } from 'react';
import { NiceSelect } from '../common/NiceSelect';
import { useTranslation } from 'react-i18next';
import { useMidiShape } from '../../services/midiShapeCache';
import { MidiPianoRoll } from './MidiPianoRoll';
import { TIMBRE_META, TIMBRE_OPTIONS, type TimbreChoice, type TimbreId } from '../../services/midi/midiTimbres';
import { midiSetInstrumentOverride, getMidiCurrentTimbres, onMidiStateChange } from '../../hooks/useMidiPreview';
import { useSettingsStore } from '../../stores/settingsStore';
import { usePlayerStore } from '../../stores/playerStore';
import s from '../../styles/components/midi-preview.module.css';

interface MidiPreviewProps {
  sample: {
    id: number;
    filePath: string;
    fileName: string;
    fileType?: string;
    bpm?: number | null;
    midiInstruments?: string | string[] | null;
    midiTimeSignature?: string | null;
    midiTrackCount?: number | null;
    midiNoteCount?: number | null;
    duration?: number | null;
    categoryName?: string;
  };
  onClose?: () => void;
}

export const MidiPreview: React.FC<MidiPreviewProps> = ({ sample }) => {
  const { t, i18n } = useTranslation();
  const isZh = (i18n.language || '').toLowerCase().startsWith('zh');
  const [hiddenTracks, setHiddenTracks] = useState<Set<number>>(() => new Set());
  const instrumentChoice = useSettingsStore(st => st.midiInstrument) || 'auto';
  const currentSampleId = usePlayerStore(st => st.currentSampleId);
  const isCurrent = currentSampleId === sample.id;
  const [liveTimbres, setLiveTimbres] = useState<TimbreId[]>([]);

  useEffect(() => {
    const update = () => setLiveTimbres(getMidiCurrentTimbres());
    update();
    return onMidiStateChange(update);
  }, [sample.filePath, instrumentChoice]);

  const handleInstrumentChange = useCallback((value: string) => {
    midiSetInstrumentOverride(value as TimbreChoice);
  }, []);

  const { shape, loaded } = useMidiShape(sample.filePath, true, sample.bpm);

  const visibleTracks = useMemo(() => {
    if (!shape) return null;
    if (hiddenTracks.size === 0) return null;
    const set = new Set<number>();
    shape.tracks.forEach((_, idx) => { if (!hiddenTracks.has(idx)) set.add(idx); });
    return set;
  }, [shape, hiddenTracks]);

  const toggleTrack = useCallback((idx: number) => {
    setHiddenTracks(prev => {
      const next = new Set(prev);
      if (next.has(idx)) next.delete(idx);
      else next.add(idx);
      return next;
    });
  }, []);

  const trackItems = useMemo(() => {
    if (!shape) return [];
    return shape.tracks
      .map((tr, idx) => ({ idx, ...tr }))
      .filter(tr => tr.notes.length > 0);
  }, [shape]);

  const _instruments = useMemo(() => {
    if (shape?.instruments?.length) return shape.instruments;
    if (!sample.midiInstruments) return [];
    if (typeof sample.midiInstruments === 'string') {
      try { return JSON.parse(sample.midiInstruments); } catch { return []; }
    }
    return sample.midiInstruments;
  }, [shape, sample.midiInstruments]);

  if (sample.fileType && sample.fileType !== 'midi') return null;

  const bpmText = shape?.bpm ? Math.round(shape.bpm) : (sample.bpm ? Math.round(sample.bpm) : null);
  const tsText = shape?.timeSig
    ? `${shape.timeSig[0]}/${shape.timeSig[1]}`
    : (sample.midiTimeSignature || null);
  const noteCount = shape?.noteCount ?? sample.midiNoteCount ?? null;

  return (
    <div className={s.container} data-testid="midi-preview" data-ui={uiClassTokens([s], (s.container))}>
      <div className={s.header} data-ui={uiClassTokens([s], (s.header))}>
        <div className={s.title} data-ui={uiClassTokens([s], (s.title))}>
          <span className={s.midiBadge} data-ui={uiClassTokens([s], (s.midiBadge))}>MIDI</span>
          <span className={s.sectionTitle} data-ui={uiClassTokens([s], (s.sectionTitle))}>{t('midi.pianoRoll', '钢琴卷帘')}</span>
          {bpmText && <span className={s.inlineMeta} data-ui={uiClassTokens([s], (s.inlineMeta))}>{bpmText} BPM</span>}
          {tsText && <span className={s.inlineMeta} data-ui={uiClassTokens([s], (s.inlineMeta))}>{tsText}</span>}
        </div>
        <span className={s.countSummary} data-ui={uiClassTokens([s], (s.countSummary))}>
          {noteCount != null ? `${noteCount.toLocaleString()} ${t('midi.notesShort', '音符')}` : ''}
        </span>
      </div>

      {/* 试听音色选择栏（边播边换，即时生效） */}
      <div className={s.timbreBar} data-testid="midi-timbre-bar" data-ui={uiClassTokens([s], (s.timbreBar))}>
        <span className={s.timbreBarLabel} data-ui={uiClassTokens([s], (s.timbreBarLabel))}>{isZh ? '试听音色' : 'Sound'}</span>
        <NiceSelect
            value={instrumentChoice}
            onChange={handleInstrumentChange}
            options={TIMBRE_OPTIONS.map(opt => ({ value: opt.value, label: isZh ? opt.zh : opt.en }))}
            aria-label={isZh ? 'MIDI 试听音色' : 'MIDI Instrument'}
            data-testid="midi-instrument-select"
            menuWidth={160}
          />
        {isCurrent && liveTimbres.length > 0 && (
          <span className={s.activeTimbreHint} data-ui={uiClassTokens([s], (s.activeTimbreHint))}>
            {isZh ? '正在发声：' : 'Playing: '}
            <b>{liveTimbres.map(id => (isZh ? TIMBRE_META[id]?.zh : TIMBRE_META[id]?.en) || id).join(' + ')}</b>
          </span>
        )}
      </div>

      {/* 钢琴卷帘主体 */}
      <div className={s.rollContainer} data-ui={uiClassTokens([s], (s.rollContainer))}>
        <MidiPianoRoll
          filePath={sample.filePath}
          sampleId={sample.id}
          bpm={sample.bpm}
          height={214}
          visibleTracks={visibleTracks}
          drumHint={/drum|percussion/i.test(sample.categoryName || '')}
        />
        {!loaded && (
          <div className={s.loadingOverlay} data-ui={uiClassTokens([s], (s.loadingOverlay))}>{t('common.loading', '加载中...')}</div>
        )}
      </div>

      {/* 多音轨筛选胶囊 */}
      {trackItems.length > 1 && (
        <div className={s.trackFilterRow} data-ui={uiClassTokens([s], (s.trackFilterRow))}>
          {trackItems.map((tr, i) => {
            const active = !hiddenTracks.has(tr.idx);
            const hue = (i * 47 + 205) % 360;
            return (
              <button
                key={tr.idx}
                type="button"
                onClick={() => toggleTrack(tr.idx)}
                className={`${s.trackChip} ${active ? s.trackChipActive : ''}`}
                title={tr.instrument || tr.name}
               data-ui={uiClassTokens([s], (`${s.trackChip} ${active ? s.trackChipActive : ''}`))}>
                <span
                  className={s.trackDot}
                  style={{
                    background: active ? `hsl(${hue}, 72%, 56%)` : 'var(--text-tertiary)',
                  }}
                 data-ui={uiClassTokens([s], (s.trackDot))}/>
                <span className={s.trackName} data-ui={uiClassTokens([s], (s.trackName))}>
                  {tr.instrument || tr.name || `Track ${tr.idx + 1}`}
                </span>
                <span className={s.trackCount} data-ui={uiClassTokens([s], (s.trackCount))}>{tr.notes.length}</span>
              </button>
            );
          })}
        </div>
      )}

      {/* 乐器标签 + 交互提示 */}
      <div className={s.footerRow} data-ui={uiClassTokens([s], (s.footerRow))}>
        {shape?.isDrumHeavy || shape?.isRhythmPattern || /drum|percussion/i.test(sample.categoryName || '') ? (
          <div className={s.instrumentTags} data-ui={uiClassTokens([s], (s.instrumentTags))}>
            <span className={s.legendItem} data-ui={uiClassTokens([s], (s.legendItem))}><i style={{ background: '#FF5E57' }} />Kick</span>
            <span className={s.legendItem} data-ui={uiClassTokens([s], (s.legendItem))}><i style={{ background: '#F5A623' }} />Snare / Clap</span>
            <span className={s.legendItem} data-ui={uiClassTokens([s], (s.legendItem))}><i style={{ background: '#0DB7A4' }} />Hi-Hat</span>
          </div>
        ) : (isCurrent && liveTimbres.length > 0) ? (
          <div className={s.instrumentTags} data-ui={uiClassTokens([s], (s.instrumentTags))}>
            {liveTimbres.slice(0, 4).map(id => (
              <span key={id} className={s.instrumentTag} data-ui={uiClassTokens([s], (s.instrumentTag))}>{isZh ? TIMBRE_META[id]?.zh : TIMBRE_META[id]?.en}</span>
            ))}
          </div>
        ) : <span />}
        <span className={s.hintText} data-ui={uiClassTokens([s], (s.hintText))}>{t('midi.rollHint', '悬停查看音符 · 点击卷帘跳转')}</span>
      </div>
    </div>
  );
};

export default MidiPreview;

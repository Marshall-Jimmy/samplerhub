import { uiClassTokens } from '../../utils/uiClassTokens'
import React from 'react';
import { useTranslation } from 'react-i18next';
import { WindowTitleStrip } from './WindowTitleStrip';
import { LineIcon } from './LineIcon';
import s from '../../styles/components/tool-window-loader.module.css';
import { tr } from '../../i18n/uiLang';

const PAD_COLORS = [
  '#FF5A5F', '#FF9F0A', '#FFD60A',
  '#30D158', '#32ADE6', '#0A84FF',
  '#5E5CE6', '#BF5AF2', '#FF375F',
];

// Musical pattern preview for the sequencer splash (Kick, Snare, Closed Hat, Perc)
const SEQ_ROWS: number[][] = [
  [0, 4, 8, 12, 14],
  [4, 12],
  [0, 2, 4, 6, 8, 10, 12, 14],
  [3, 7, 11, 13],
];
const ROW_COLORS = ['#FF5A5F', '#0A84FF', '#FF9F0A', '#30D158'];

export const ToolWindowLoader: React.FC<{ kind: 'pad' | 'sequencer' }> = ({ kind }) => {
  const { t } = useTranslation();
  const title = kind === 'pad' ? t('pad.title') : t('sequencer.title');
  const sub = kind === 'pad' ? t('pad.subtitle') : t('sequencer.subtitle');

  return (
    <div className={s.shell} data-tool-loader={kind} data-ui={uiClassTokens([s], (s.shell))}>
      <WindowTitleStrip title={title} />
      <div className={s.stage} data-ui={uiClassTokens([s], (s.stage))}>
        {kind === 'pad' ? (
          <div className={s.padGrid} aria-hidden="true" data-ui={uiClassTokens([s], (s.padGrid))}>
            {PAD_COLORS.map((color, i) => {
              const row = Math.floor(i / 3);
              const col = i % 3;
              return (
                <div
                  key={i}
                  className={s.padCell}
                  style={{
                    background: `linear-gradient(160deg, ${color}24, ${color}14)`,
                    boxShadow: `inset 0 0 0 0.5px ${color}38`,
                    animationDelay: `${(row + col) * 120}ms`,
                  }}
                 data-ui={uiClassTokens([s], (s.padCell))}>
                  <span className={s.padDot} style={{ background: color, animationDelay: `${(row + col) * 120}ms` }}  data-ui={uiClassTokens([s], (s.padDot))}/>
                </div>
              );
            })}
          </div>
        ) : (
          <div className={s.seqPreview} aria-hidden="true" data-ui={uiClassTokens([s], (s.seqPreview))}>
            <div className={s.sweepBeam}  data-ui={uiClassTokens([s], (s.sweepBeam))}/>
            {SEQ_ROWS.map((activeSteps, r) => (
              <div key={r} className={s.seqRow} data-ui={uiClassTokens([s], (s.seqRow))}>
                <span className={s.seqTrackDot} style={{ background: ROW_COLORS[r] }}  data-ui={uiClassTokens([s], (s.seqTrackDot))}/>
                <div className={s.seqCells} data-ui={uiClassTokens([s], (s.seqCells))}>
                  {Array.from({ length: 16 }, (_, step) => {
                    const on = activeSteps.includes(step);
                    return (
                      <span
                        key={step}
                        className={`${s.seqCell} ${on ? s.seqCellOn : ''} ${step % 4 === 0 ? s.seqCellBeat : ''}`}
                        style={on ? { background: ROW_COLORS[r] } : undefined}
                       data-ui={uiClassTokens([s], (`${s.seqCell} ${on ? s.seqCellOn : ''} ${step % 4 === 0 ? s.seqCellBeat : ''}`))}/>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}

        <div className={s.labelWrap} data-ui={uiClassTokens([s], (s.labelWrap))}>
          <div className={s.titleRow} data-ui={uiClassTokens([s], (s.titleRow))}>
            <LineIcon name={kind === 'pad' ? 'grid' : 'waveform'} size={15} className={s.titleIcon} />
            <span className={s.title} data-ui={uiClassTokens([s], (s.title))}>{title}</span>
          </div>
          <p className={s.subtitle} data-ui={uiClassTokens([s], (s.subtitle))}>{sub || tr('正在准备音频引擎…', 'Preparing audio engine…')}</p>
        </div>
      </div>
    </div>
  );
};

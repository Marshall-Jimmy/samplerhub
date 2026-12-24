import React from 'react';
import { useTranslation } from 'react-i18next';
import { WindowTitleStrip } from './WindowTitleStrip';
import { LineIcon } from './LineIcon';
import s from '../../styles/components/tool-window-loader.module.css';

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
    <div className={s.shell} data-tool-loader={kind}>
      <WindowTitleStrip title={title} />
      <div className={s.stage}>
        {kind === 'pad' ? (
          <div className={s.padGrid} aria-hidden="true">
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
                >
                  <span className={s.padDot} style={{ background: color, animationDelay: `${(row + col) * 120}ms` }} />
                </div>
              );
            })}
          </div>
        ) : (
          <div className={s.seqPreview} aria-hidden="true">
            <div className={s.sweepBeam} />
            {SEQ_ROWS.map((activeSteps, r) => (
              <div key={r} className={s.seqRow}>
                <span className={s.seqTrackDot} style={{ background: ROW_COLORS[r] }} />
                <div className={s.seqCells}>
                  {Array.from({ length: 16 }, (_, step) => {
                    const on = activeSteps.includes(step);
                    return (
                      <span
                        key={step}
                        className={`${s.seqCell} ${on ? s.seqCellOn : ''} ${step % 4 === 0 ? s.seqCellBeat : ''}`}
                        style={on ? { background: ROW_COLORS[r] } : undefined}
                      />
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}

        <div className={s.labelWrap}>
          <div className={s.titleRow}>
            <LineIcon name={kind === 'pad' ? 'grid' : 'waveform'} size={15} className={s.titleIcon} />
            <span className={s.title}>{title}</span>
          </div>
          <p className={s.subtitle}>{sub || '正在准备音频引擎…'}</p>
        </div>
      </div>
    </div>
  );
};

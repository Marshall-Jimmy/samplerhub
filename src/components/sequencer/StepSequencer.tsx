import { uiClassTokens } from '../../utils/uiClassTokens'
import React, { useCallback, useRef, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { NiceSelect } from '../common/NiceSelect';
import { PlayCircleOutlined, PauseCircleOutlined, StepBackwardOutlined, StepForwardOutlined } from '@ant-design/icons';
import { PadConfig } from '../../stores/padStore';
import { SequencerPattern } from '../../stores/padStore';
import s from '../../styles/components/sequencer/step-sequencer.module.css';

interface StepSequencerProps {
  pads: PadConfig[];
  pattern: SequencerPattern;
  currentPatternIndex: number;
  patternCount?: number;
  isPlaying: boolean;
  currentStep: number;
  onToggleStep: (patternIndex: number, padId: string, stepIndex: number) => void;
  /** Idempotent step setter for drag-painting; avoids toggling cells that already match. */
  onSetStep?: (patternIndex: number, padId: string, stepIndex: number, active: boolean) => void;
  onSetStepVelocity: (patternIndex: number, padId: string, stepIndex: number, velocity: number) => void;
  onPlay: () => void;
  onStop: () => void;
  onPatternChange: (index: number) => void;
  onUpdatePattern: (index: number, updates: Partial<SequencerPattern>) => void;
  onTriggerPad: (padId: string, velocity?: number) => void;
}

export const StepSequencer: React.FC<StepSequencerProps> = ({
  pads,
  pattern,
  currentPatternIndex,
  patternCount,
  isPlaying,
  currentStep,
  onToggleStep,
  onSetStep,
  onSetStepVelocity,
  onPlay,
  onStop,
  onPatternChange,
  onUpdatePattern,
  onTriggerPad,
}) => {
  const { t } = useTranslation();
  const paintRef = useRef<{ active: boolean; value: boolean; seen: Set<string> }>({ active: false, value: false, seen: new Set() });
  const [bpmDraft, setBpmDraft] = useState(String(pattern?.bpm ?? 120));

  useEffect(() => {
    setBpmDraft(String(pattern?.bpm ?? 120));
  }, [pattern?.bpm]);

  useEffect(() => {
    const stop = () => { paintRef.current.active = false; paintRef.current.seen.clear(); };
    window.addEventListener('pointerup', stop);
    window.addEventListener('blur', stop);
    return () => { window.removeEventListener('pointerup', stop); window.removeEventListener('blur', stop); };
  }, []);

  const applyCellValue = useCallback((padId: string, stepIndex: number, active: boolean, currentActive: boolean) => {
    if (active === currentActive) return;
    if (onSetStep) {
      onSetStep(currentPatternIndex, padId, stepIndex, active);
    } else {
      onToggleStep(currentPatternIndex, padId, stepIndex);
    }
    // Preview the pad only when activating a step (never when erasing).
    if (active) onTriggerPad(padId, 0.8);
  }, [currentPatternIndex, onSetStep, onToggleStep, onTriggerPad]);

  const handleCellPointerDown = useCallback((padId: string, stepIndex: number) => {
    const isActive = Boolean(pattern?.tracks[padId]?.[stepIndex]?.active);
    const next = !isActive;
    paintRef.current = { active: true, value: next, seen: new Set([`${padId}:${stepIndex}`]) };
    applyCellValue(padId, stepIndex, next, isActive);
  }, [pattern, applyCellValue]);

  const handleCellPointerEnter = useCallback((padId: string, stepIndex: number) => {
    if (!paintRef.current.active) return;
    const k = `${padId}:${stepIndex}`;
    if (paintRef.current.seen.has(k)) return;
    paintRef.current.seen.add(k);
    const currentActive = Boolean(pattern?.tracks[padId]?.[stepIndex]?.active);
    applyCellValue(padId, stepIndex, paintRef.current.value, currentActive);
  }, [pattern, applyCellValue]);

  const handleVelocityChange = useCallback((padId: string, stepIndex: number, velocity: number) => {
    onSetStepVelocity(currentPatternIndex, padId, stepIndex, velocity);
  }, [currentPatternIndex, onSetStepVelocity]);

  if (!pattern) return null;

  const commitBpm = (raw: string) => {
    const n = Number(raw);
    if (!Number.isFinite(n)) {
      setBpmDraft(String(pattern.bpm));
      return;
    }
    const clamped = Math.min(250, Math.max(40, Math.round(n)));
    setBpmDraft(String(clamped));
    if (clamped !== pattern.bpm) onUpdatePattern(currentPatternIndex, { bpm: clamped });
  };

  return (
    <div className={s.sequencer} data-ui={uiClassTokens([s], (s.sequencer))}>
      {/* Toolbar */}
      <div className={s.toolbar} data-ui={uiClassTokens([s], (s.toolbar))}>
        <div className={s.transport} data-ui={uiClassTokens([s], (s.transport))}>
          <button
            className={s.transportBtn}
            onClick={() => onPatternChange(Math.max(0, currentPatternIndex - 1))}
            disabled={currentPatternIndex === 0}
            aria-label="Previous pattern"
           data-ui={uiClassTokens([s], (s.transportBtn))}>
            <StepBackwardOutlined />
          </button>
          <button
            className={`${s.transportBtn} ${s.playBtn}`}
            onClick={isPlaying ? onStop : onPlay}
            aria-label={isPlaying ? 'Stop' : 'Play'}
           data-ui={uiClassTokens([s], (`${s.transportBtn} ${s.playBtn}`))}>
            {isPlaying ? <PauseCircleOutlined /> : <PlayCircleOutlined />}
          </button>
          <button
            className={s.transportBtn}
            onClick={() => onPatternChange(currentPatternIndex + 1)}
            disabled={patternCount !== undefined ? currentPatternIndex >= patternCount - 1 : false}
            aria-label="Next pattern"
           data-ui={uiClassTokens([s], (s.transportBtn))}>
            <StepForwardOutlined />
          </button>
        </div>

        <div className={s.patternInfo} data-ui={uiClassTokens([s], (s.patternInfo))}>
          <span className={s.patternName} data-ui={uiClassTokens([s], (s.patternName))}>{pattern.name}</span>
          <span className={s.patternNumber} data-ui={uiClassTokens([s], (s.patternNumber))}>P{currentPatternIndex + 1}</span>
        </div>

        <div className={s.controls} data-ui={uiClassTokens([s], (s.controls))}>
          <div className={s.control} data-ui={uiClassTokens([s], (s.control))}>
            <label>{t('sequencer.steps')}</label>
            <NiceSelect
              size="md"
              value={String(pattern.steps)}
              onChange={(v) => onUpdatePattern(currentPatternIndex, { steps: Number(v) })}
              options={[
                { value: '8', label: '8' },
                { value: '16', label: '16' },
                { value: '32', label: '32' },
              ]}
              menuWidth={88}
            />
          </div>

          <div className={s.control} data-ui={uiClassTokens([s], (s.control))}>
            <label>{t('sequencer.bpm')}</label>
            <input
              type="number"
              min={40}
              max={250}
              value={bpmDraft}
              onChange={(e) => {
                setBpmDraft(e.target.value);
                const n = Number(e.target.value);
                if (Number.isFinite(n) && n >= 40 && n <= 250) onUpdatePattern(currentPatternIndex, { bpm: Math.round(n) });
              }}
              onBlur={(e) => commitBpm(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') commitBpm((e.target as HTMLInputElement).value); }}
            />
          </div>

          <div className={s.control} data-ui={uiClassTokens([s], (s.control))}>
            <label>{t('sequencer.swing')}</label>
            <input
              type="range"
              min="0"
              max="100"
              step="1"
              value={pattern.swing}
              onChange={(e) => onUpdatePattern(currentPatternIndex, { swing: Number(e.target.value) })}
            />
            <span>{Math.round(pattern.swing)}%</span>
          </div>
        </div>
      </div>

      {/* Step Grid */}
      <div className={s.grid} data-ui={uiClassTokens([s], (s.grid))}>
        {/* Step numbers header */}
        <div className={s.row} data-ui={uiClassTokens([s], (s.row))}>
          <div className={s.padLabel} data-ui={uiClassTokens([s], (s.padLabel))}></div>
          {Array.from({ length: pattern.steps }, (_, i) => (
            <div
              key={i}
              className={`${s.stepNumber} ${i === currentStep ? s.currentStep : ''} ${i % 4 === 0 ? s.beatStep : ''}`}
             data-ui={uiClassTokens([s], (`${s.stepNumber} ${i === currentStep ? s.currentStep : ''} ${i % 4 === 0 ? s.beatStep : ''}`))}>
              {i + 1}
            </div>
          ))}
        </div>

        {/* Pad rows */}
        {pads.map((pad) => (
          <div key={pad.id} className={s.row} data-ui={uiClassTokens([s], (s.row))}>
            <div className={s.padLabel} title={pad.sampleName || pad.name} data-ui={uiClassTokens([s], (s.padLabel))}>
              <span className={s.padKey} data-ui={uiClassTokens([s], (s.padKey))}>{pad.key}</span>
              <span className={s.padName} data-ui={uiClassTokens([s], (s.padName))}>{pad.name}</span>
            </div>
            {Array.from({ length: pattern.steps }, (_, stepIndex) => {
              const track = pattern.tracks[pad.id];
              const step = track?.[stepIndex];
              const isActive = step?.active ?? false;
              const velocity = typeof step?.velocity === 'number' ? step.velocity : 0.8;

              return (
                <div
                  key={stepIndex}
                  role="button"
                  tabIndex={0}
                  className={`${s.step} ${isActive ? s.active : ''} ${stepIndex === currentStep ? s.current : ''}`}
                  style={isActive ? { backgroundColor: 'var(--brand-primary)' } : undefined}
                  onPointerDown={(e) => {
                    if (e.button !== 0) return;
                    e.preventDefault();
                    handleCellPointerDown(pad.id, stepIndex);
                  }}
                  onPointerEnter={(e) => {
                    if (!paintRef.current.active) return;
                    if ((e.buttons & 1) === 0) { paintRef.current.active = false; return; }
                    handleCellPointerEnter(pad.id, stepIndex);
                  }}
                  onClick={(e) => {
                    // Keyboard activation only (pointer handled in pointerdown).
                    if (e.detail === 0) {
                      const cur = Boolean(pattern.tracks[pad.id]?.[stepIndex]?.active);
                      applyCellValue(pad.id, stepIndex, !cur, cur);
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); }
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    if (isActive) {
                      const newVelocity = velocity >= 1 ? 0.25 : velocity + 0.25;
                      handleVelocityChange(pad.id, stepIndex, newVelocity);
                    }
                  }}
                  title={isActive ? `Velocity: ${Math.round(velocity * 100)}%` : t('sequencer.clickToActivate')}
                 data-ui={uiClassTokens([s], (`${s.step} ${isActive ? s.active : ''} ${stepIndex === currentStep ? s.current : ''}`))}>
                  {isActive && (
                    <div
                      className={s.velocityIndicator}
                      style={{ opacity: velocity }}
                     data-ui={uiClassTokens([s], (s.velocityIndicator))}/>
                  )}
                </div>
              );
            })}
          </div>
        ))}
      </div>

      {/* Velocity legend */}
      <div className={s.legend} data-ui={uiClassTokens([s], (s.legend))}>
        <span>{t('sequencer.rightClickToChangeVelocity')}</span>
      </div>
    </div>
  );
};

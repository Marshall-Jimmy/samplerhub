import { uiClassTokens } from '../../utils/uiClassTokens'
import React, { useEffect, useRef, useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { modUIRegistry, type ModMixerKnob } from '../../mods/modUIRegistry';
import { LineIcon } from '../common/LineIcon';
import { MixerProps, MixerChannel } from './types';
import { Fader, formatDb } from './Fader';
import { MiniKnob } from './MiniKnob';
import s from '../../styles/components/mixer/mixer.module.css';

const PALETTE = ['#FF5A5F', '#FF9F0A', '#FFD60A', '#30D158', '#32ADE6', '#0A84FF', '#5E5CE6', '#BF5AF2', '#FF375F', '#64D2FF'];

const panLabel = (p: number): string => {
  if (Math.abs(p) < 0.06) return 'C';
  return p < 0 ? `L${Math.round(Math.abs(p) * 50)}` : `R${Math.round(p * 50)}`;
};

const fmtPct = (v: number) => `${Math.round(v * 100)}%`;

const cleanChannelLabel = (raw: string): string => {
  const noExt = raw.replace(/\.(wav|mp3|flac|ogg|aiff?|m4a)$/i, '');
  const noBpm = noExt.replace(/[_\-\s]*\d{2,3}\s*bpm[_\-\s]*/gi, ' ').replace(/(^|[_\-\s])\d{2,3}(?=[_\-\s]|$)/g, '$1');
  const cleaned = noBpm.replace(/[_\-]{2,}/g, ' ').replace(/^[_\-\s]+|[_\-\s]+$/g, '').trim();
  return cleaned.length >= 2 ? cleaned : noExt;
};

export const Mixer: React.FC<MixerProps> = ({
  channels,
  masterVolume,
  effects,
  visible,
  onToggleVisible,
  onMasterVolumeChange,
  onEffectChange,
  callbacks,
  getLevels,
}) => {
  const { t } = useTranslation();
  const meterElements = useRef<Map<string, HTMLDivElement>>(new Map());
  const [modKnobs, setModKnobs] = useState<ModMixerKnob[]>(() => modUIRegistry.getKnobs());
  useEffect(() => modUIRegistry.subscribe(() => setModKnobs(modUIRegistry.getKnobs())), []);
  const smoothedLevels = useRef<Record<string, number>>({});

  const registerMeter = useCallback((id: string) => (el: HTMLDivElement | null) => {
    if (el) meterElements.current.set(id, el);
    else meterElements.current.delete(id);
  }, []);

  // Drive LED meters directly via DOM clip-path (no React re-render per frame)
  useEffect(() => {
    if (!visible || !getLevels) return;
    let rafId = 0;
    const tick = () => {
      try {
        const levels = getLevels();
        for (const [id, el] of meterElements.current) {
          const target = levels[id] || 0;
          const prev = smoothedLevels.current[id] || 0;
          const next = target > prev ? target : prev * 0.82 + target * 0.18;
          smoothedLevels.current[id] = next;
          el.style.clipPath = `inset(${Math.max(0, Math.min(100, (1 - next) * 100)).toFixed(1)}% 0 0 0)`;
        }
      } catch { /* ignore metering errors */ }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [visible, getLevels]);

  const handleResetAll = (e: React.MouseEvent) => {
    e.stopPropagation();
    for (const ch of channels) {
      callbacks.onVolumeChange(ch.id, 0.8);
      callbacks.onPanChange(ch.id, 0);
      callbacks.onPitchChange?.(ch.id, 0);
      callbacks.onDelaySendChange?.(ch.id, 0);
      callbacks.onReverbSendChange?.(ch.id, 0);
      if (ch.muted) callbacks.onMuteToggle?.(ch.id);
      if (ch.solo) callbacks.onSoloToggle?.(ch.id);
    }
    onMasterVolumeChange(0.8);
    onEffectChange('delayTime', 0.3);
    onEffectChange('delayFeedback', 0.3);
    onEffectChange('delayMix', 0.12);
    onEffectChange('reverbMix', 0.12);
  };

  const renderChannel = (channel: MixerChannel, index: number) => {
    const color = channel.color || PALETTE[index % PALETTE.length];
    const dly = channel.delaySend ?? 0;
    const rev = channel.reverbSend ?? 0;
    const pitch = channel.pitch;

    return (
      <div
        key={channel.id}
        className={`${s.channel} ${channel.solo ? s.channelSolo : ''}`}
        data-mixer-channel={channel.id}
       data-ui={uiClassTokens([s], (`${s.channel} ${channel.solo ? s.channelSolo : ''}`))}>
        <div className={s.accentBar} style={{ background: color }}  data-ui={uiClassTokens([s], (s.accentBar))}/>

        <div className={s.channelHeader} data-ui={uiClassTokens([s], (s.channelHeader))}>
          {channel.key ? (
            <span className={s.channelKey} style={{ background: `${color}22`, color }} data-ui={uiClassTokens([s], (s.channelKey))}>{channel.key}</span>
          ) : null}
          <span className={s.channelName} title={channel.name} data-ui={uiClassTokens([s], (s.channelName))}>{cleanChannelLabel(channel.name)}</span>
        </div>

        <Fader
          value={channel.volume}
          defaultValue={0.8}
          onChange={(v) => callbacks.onVolumeChange(channel.id, v)}
          ariaLabel={t('mixer.channelVolume', { name: channel.name })}
          meterRef={registerMeter(channel.id)}
        />
        <div className={s.faderDb} data-ui={uiClassTokens([s], (s.faderDb))}>{formatDb(channel.volume)}<span className={s.dbUnit} data-ui={uiClassTokens([s], (s.dbUnit))}>dB</span></div>

        <div className={s.msRow} data-ui={uiClassTokens([s], (s.msRow))}>
          <button
            type="button"
            className={`${s.msBtn} ${channel.muted ? s.muteActive : ''}`}
            onClick={() => callbacks.onMuteToggle?.(channel.id)}
            aria-pressed={!!channel.muted}
            aria-label={t('mixer.channelMute', { name: channel.name })}
            title={t('mixer.muteTitle')}
           data-ui={uiClassTokens([s], (`${s.msBtn} ${channel.muted ? s.muteActive : ''}`))}>
            M
          </button>
          <button
            type="button"
            className={`${s.msBtn} ${channel.solo ? s.soloActive : ''}`}
            onClick={() => callbacks.onSoloToggle?.(channel.id)}
            aria-pressed={!!channel.solo}
            aria-label={t('mixer.channelSolo', { name: channel.name })}
            title={t('mixer.soloTitle')}
           data-ui={uiClassTokens([s], (`${s.msBtn} ${channel.solo ? s.soloActive : ''}`))}>
            S
          </button>
        </div>

        <div className={s.knobGrid} data-ui={uiClassTokens([s], (s.knobGrid))}>
          <MiniKnob
            label="PAN"
            value={channel.pan}
            min={-1}
            max={1}
            defaultValue={0}
            displayValue={panLabel(channel.pan)}
            onChange={(v) => callbacks.onPanChange(channel.id, v)}
            ariaLabel={t('mixer.channelPan', { name: channel.name })}
          />
          <MiniKnob
            label="DLY"
            value={dly}
            min={0}
            max={1}
            defaultValue={0}
            displayValue={fmtPct(dly)}
            onChange={(v) => callbacks.onDelaySendChange?.(channel.id, v)}
            ariaLabel={t('mixer.channelDelay', { name: channel.name })}
          />
          <MiniKnob
            label="REV"
            value={rev}
            min={0}
            max={1}
            defaultValue={0}
            displayValue={fmtPct(rev)}
            onChange={(v) => callbacks.onReverbSendChange?.(channel.id, v)}
            ariaLabel={t('mixer.channelReverb', { name: channel.name })}
          />
        </div>

        {pitch !== undefined && callbacks.onPitchChange && (
          <div className={s.pitchRow} data-ui={uiClassTokens([s], (s.pitchRow))}>
            <span className={s.pitchLabel} data-ui={uiClassTokens([s], (s.pitchLabel))}>PITCH</span>
            <input
              type="range"
              min={-12}
              max={12}
              step={1}
              value={pitch}
              onChange={(e) => callbacks.onPitchChange!(channel.id, parseInt(e.target.value, 10))}
              onDoubleClick={() => callbacks.onPitchChange!(channel.id, 0)}
              className={s.pitchSlider}
              aria-label={t('mixer.channelPitch', { name: channel.name })}
             data-ui={uiClassTokens([s], (s.pitchSlider))}/>
            <span className={s.pitchVal} data-ui={uiClassTokens([s], (s.pitchVal))}>{pitch > 0 ? `+${pitch}` : pitch}</span>
          </div>
        )}
      </div>
    );
  };

  return (
    <section
      className={`${s.mixer} ${visible ? s.visible : ''}`}
      data-mixer-root
      data-visible={visible ? 'true' : 'false'}
      aria-label={t('mixer.master')}
     data-ui={uiClassTokens([s], (`${s.mixer} ${visible ? s.visible : ''}`))}>
      <button
        type="button"
        className={s.bar}
        onClick={onToggleVisible}
        data-mixer-toggle
        aria-expanded={visible}
        title={visible ? t('mixer.hide') : t('mixer.show')}
       data-ui={uiClassTokens([s], (s.bar))}>
        <div className={s.barLeft} data-ui={uiClassTokens([s], (s.barLeft))}>
          <LineIcon name="equalizer" size={15} className={s.barIcon} />
          <span className={s.barTitle} data-ui={uiClassTokens([s], (s.barTitle))}>{t('mixer.title')}</span>
          <span className={s.barCount} data-ui={uiClassTokens([s], (s.barCount))}>{t('mixer.channels', { count: channels.length })}</span>
        </div>

        {!visible && (
          <div className={s.barSummary} data-ui={uiClassTokens([s], (s.barSummary))}>
            <span>Delay {fmtPct(effects.delayMix)}</span>
            <span className={s.barDot} data-ui={uiClassTokens([s], (s.barDot))}>·</span>
            <span>Reverb {fmtPct(effects.reverbMix)}</span>
          </div>
        )}

        <div className={s.barRight} data-ui={uiClassTokens([s], (s.barRight))}>
          <span className={s.barMaster} data-ui={uiClassTokens([s], (s.barMaster))}>{t('mixer.masterOut', { value: fmtPct(masterVolume) })}</span>
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true" style={{ transform: visible ? 'rotate(0deg)' : 'rotate(180deg)', transition: 'transform 0.2s ease' }}>
            <path d="M3 8.5L7 4.5L11 8.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </div>
      </button>

      {visible && (
        <div className={s.panel} data-ui={uiClassTokens([s], (s.panel))}>
          <div className={s.toolbar} data-ui={uiClassTokens([s], (s.toolbar))}>
            <span className={s.toolbarHint} data-ui={uiClassTokens([s], (s.toolbarHint))}>{t('mixer.hint')}</span>
            <button type="button" className={s.resetAllBtn} onClick={handleResetAll} data-ui={uiClassTokens([s], (s.resetAllBtn))}>{t('mixer.resetAll')}</button>
          </div>

          <div className={s.body} data-ui={uiClassTokens([s], (s.body))}>
            <div className={s.channelsScroll} data-ui={uiClassTokens([s], (s.channelsScroll))}>
              <div className={s.channels} data-ui={uiClassTokens([s], (s.channels))}>
                {channels.map((ch, i) => renderChannel(ch, i))}
              </div>
            </div>

            <div className={s.masterRack} data-ui={uiClassTokens([s], (s.masterRack))}>
              <div className={s.masterStrip} data-ui={uiClassTokens([s], (s.masterStrip))}>
                <span className={s.masterTitle} data-ui={uiClassTokens([s], (s.masterTitle))}>{t('mixer.master')}</span>
                <Fader
                  value={masterVolume}
                  defaultValue={0.8}
                  onChange={onMasterVolumeChange}
                  ariaLabel={t('mixer.masterVolume')}
                  meterRef={registerMeter('master')}
                />
                <div className={s.faderDb} data-ui={uiClassTokens([s], (s.faderDb))}>{formatDb(masterVolume)}<span className={s.dbUnit} data-ui={uiClassTokens([s], (s.dbUnit))}>dB</span></div>
              </div>

              <div className={s.fxRack} data-ui={uiClassTokens([s], (s.fxRack))}>
                <div className={s.fxCard} data-ui={uiClassTokens([s], (s.fxCard))}>
                  <div className={s.fxHeader} data-ui={uiClassTokens([s], (s.fxHeader))}>
                    <span className={s.fxTitle} data-ui={uiClassTokens([s], (s.fxTitle))}>{t('mixer.delayFxTitle')}</span>
                    <span className={s.fxBadge} data-ui={uiClassTokens([s], (s.fxBadge))}>{fmtPct(effects.delayMix)}</span>
                  </div>
                  <div className={s.fxKnobs} data-ui={uiClassTokens([s], (s.fxKnobs))}>
                    <MiniKnob
                      label="TIME"
                      size={30}
                      value={effects.delayTime}
                      min={0.05}
                      max={1}
                      defaultValue={0.3}
                      displayValue={`${Math.round(effects.delayTime * 1000)}ms`}
                      onChange={(v) => onEffectChange('delayTime', v)}
                      ariaLabel={t('mixer.delayTime')}
                    />
                    <MiniKnob
                      label="FDBK"
                      size={30}
                      value={effects.delayFeedback}
                      min={0}
                      max={0.95}
                      defaultValue={0.3}
                      displayValue={fmtPct(effects.delayFeedback)}
                      onChange={(v) => onEffectChange('delayFeedback', v)}
                      ariaLabel={t('mixer.delayFeedback')}
                    />
                    <MiniKnob
                      label="MIX"
                      size={30}
                      value={effects.delayMix}
                      min={0}
                      max={1}
                      defaultValue={0.12}
                      displayValue={fmtPct(effects.delayMix)}
                      onChange={(v) => onEffectChange('delayMix', v)}
                      ariaLabel={t('mixer.delayMix')}
                    />
                  </div>
                </div>

                <div className={s.fxCard} data-ui={uiClassTokens([s], (s.fxCard))}>
                  <div className={s.fxHeader} data-ui={uiClassTokens([s], (s.fxHeader))}>
                    <span className={s.fxTitle} data-ui={uiClassTokens([s], (s.fxTitle))}>{t('mixer.reverbFxTitle')}</span>
                    <span className={s.fxBadge} data-ui={uiClassTokens([s], (s.fxBadge))}>{fmtPct(effects.reverbMix)}</span>
                  </div>
                  <div className={s.reverbBody} data-ui={uiClassTokens([s], (s.reverbBody))}>
                    <MiniKnob
                      label="MIX"
                      size={30}
                      value={effects.reverbMix}
                      min={0}
                      max={1}
                      defaultValue={0.12}
                      displayValue={fmtPct(effects.reverbMix)}
                      onChange={(v) => onEffectChange('reverbMix', v)}
                      ariaLabel={t('mixer.reverbMix')}
                    />
                    <div className={s.reverbInfo} data-ui={uiClassTokens([s], (s.reverbInfo))}>
                      <span className={s.reverbInfoTitle} data-ui={uiClassTokens([s], (s.reverbInfoTitle))}>{t('mixer.reverbInfoTitle')}</span>
                      <span className={s.reverbInfoSub} data-ui={uiClassTokens([s], (s.reverbInfoSub))}>{t('mixer.reverbInfoSub')}</span>
                    </div>
                  </div>
                </div>

                {modKnobs.length > 0 && (
                  <div className={s.fxCard} data-testid="mixer-mod-knobs" data-ui={uiClassTokens([s], (s.fxCard))}>
                    <div className={s.fxHeader} data-ui={uiClassTokens([s], (s.fxHeader))}>
                      <span className={s.fxTitle} data-ui={uiClassTokens([s], (s.fxTitle))}>{t('mixer.modKnobs')}</span>
                      <span className={s.fxBadge} data-ui={uiClassTokens([s], (s.fxBadge))}>{modKnobs.length}</span>
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, padding: '6px 4px 4px' }}>
                      {modKnobs.map(k => (
                        <MiniKnob
                          key={k.id}
                          label={k.label.slice(0, 6)}
                          size={34}
                          value={k.value}
                          min={k.min}
                          max={k.max}
                          defaultValue={k.defaultValue}
                          displayValue={Number(k.value).toFixed(Math.abs(k.max - k.min) < 2 ? 2 : 0)}
                          onChange={(v) => modUIRegistry.setKnobValue(k.id, v)}
                          ariaLabel={k.label}
                        />
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};

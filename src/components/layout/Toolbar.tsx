import React, { useEffect, useRef, useState } from 'react';
import { LineIcon } from '../common/LineIcon';
import TrafficLights from '../common/TrafficLights';
import { useTranslation } from 'react-i18next';
import { usePlayerStore } from '../../stores/playerStore';
import { modUIRegistry, ModToolbarButton } from '../../mods/modUIRegistry';
import s from '../../styles/components/toolbar.module.css';
import { gsap, motionEnabled, MOTION_EASE } from '../../utils/motion';
import sInline from './Toolbar.module.css';
import brandGlyphUrl from '../../assets/brand-glyph.svg';

interface ToolbarProps {
  sidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  playerVisible: boolean;
  onTogglePlayer: () => void;
  onOpenSettings: () => void;
  onOpenHelp: () => void;
  onOpenDocs: (initialTab?: string) => void;
  onOpenLayout?: () => void;
}

const Toolbar: React.FC<ToolbarProps> = ({
  sidebarCollapsed,
  onToggleSidebar,
  playerVisible,
  onTogglePlayer,
  onOpenSettings,
  onOpenHelp,
  onOpenDocs,
  onOpenLayout,
}) => {
  const { t } = useTranslation();
  const { currentSampleName, isPlaying } = usePlayerStore();
  const [modButtons, setModButtons] = useState<ModToolbarButton[]>([]);
  const brandRef = useRef<HTMLDivElement>(null);
  const eqRef = useRef<HTMLSpanElement>(null);

  // Brand lockup entrance (logo pops in, wordmark slides up)
  useEffect(() => {
    const root = brandRef.current;
    if (!root || !motionEnabled()) return;
    const ctx = gsap.context(() => {
      const mark = root.querySelector('[data-brand-mark]');
      if (mark) gsap.fromTo(mark, { scale: 0.6, rotate: -14, opacity: 0 }, { scale: 1, rotate: 0, opacity: 1, duration: 0.55, ease: 'back.out(1.7)', clearProps: 'transform,opacity' });
      gsap.fromTo(root.querySelectorAll('span'), { y: 10, opacity: 0 }, { y: 0, opacity: 1, duration: 0.42, stagger: 0.07, delay: 0.06, ease: MOTION_EASE.out, clearProps: 'transform,opacity' });
    }, root);
    return () => ctx.revert();
  }, []);

  // Now-playing equalizer: organic bars while audio is playing
  useEffect(() => {
    const eq = eqRef.current;
    if (!eq) return;
    const bars = Array.from(eq.querySelectorAll<HTMLElement>('[data-toolbar-eq-bar]'));
    if (!isPlaying || !motionEnabled()) {
      gsap.killTweensOf(bars);
      gsap.set(bars, { scaleY: 0.4 });
      return;
    }
    const tweens = bars.map((bar, i) =>
      gsap.to(bar, {
        scaleY: gsap.utils.random(0.45, 1, true),
        duration: gsap.utils.random(0.26, 0.46, true),
        repeat: -1,
        yoyo: true,
        repeatRefresh: true,
        ease: 'sine.inOut',
        delay: i * 0.07,
      }),
    );
    return () => {
      tweens.forEach(tw => tw.kill());
      gsap.set(bars, { scaleY: 0.4, clearProps: 'transform' });
    };
  }, [isPlaying]);

  useEffect(() => {
    setModButtons(modUIRegistry.getButtons());
    const unsubscribe = modUIRegistry.subscribe(() => {
      setModButtons([...modUIRegistry.getButtons()]);
    });
    return () => { unsubscribe(); };
  }, []);
  return (
    <div className={`${s.toolbar} ui-topbar`}>
      {/* Left Section */}
      <div className={s.left}>
        <TrafficLights />
        <button
          onClick={onToggleSidebar}
          className={`${s.btn} ui-icon-btn`}
          title={sidebarCollapsed ? t('toolbar.expandSidebar') : t('toolbar.collapseSidebar')}
          aria-label={sidebarCollapsed ? t('toolbar.expandSidebar') : t('toolbar.collapseSidebar')}
          aria-pressed={!sidebarCollapsed}
        >
          <LineIcon name="sidebar" size={18} />
        </button>

        <div className={s.brand} ref={brandRef}>
          <span className={s.logoMark} data-brand-mark aria-hidden="true">
            <img src={brandGlyphUrl} alt="" width="28" height="28" draggable={false} />
          </span>
          <span className={s.brandAccent}>Jima's</span>
          <span className={s.brandSub}>SamplerHub</span>
        </div>
      </div>

      {/* Center Section */}
      <div className={s.center}>
        <div className={s.nowPlaying}>
          {isPlaying && currentSampleName ? (
            <>
              <span className={s.equalizer} ref={eqRef} aria-hidden="true">
                {[0, 1, 2, 3, 4].map(i => (
                  <span key={i} data-toolbar-eq-bar className={s.eqBar} />
                ))}
              </span>
              <span className={`${s.sampleName} ${s.sampleNameActive}`}>{currentSampleName}</span>
            </>
          ) : (
            <>
              <span className={s.playingIndicator} aria-hidden="true" />
              <span className={s.sampleName}>{t('toolbar.readyToPlay')}</span>
            </>
          )}
        </div>
      </div>

      {/* Right Section */}
      <div className={s.right}>
        <div className={`${s.studioGroup} ui-segment`} role="group" aria-label="Studio tools">
          <button
            onClick={() => window.electronAPI.createPadWindow()}
            className={`${s.studioBtn} ui-segment__item ui-segment__item--labeled`}
            title={t('pad.title')}
            aria-label={t('pad.title')}
          >
            <LineIcon name="grid" size={14} />
            <span className={s.studioLabel}>{t('pad.title')}</span>
          </button>
          <button
            onClick={() => window.electronAPI.createSequencerWindow()}
            className={`${s.studioBtn} ui-segment__item ui-segment__item--labeled`}
            title={t('sequencer.title')}
            aria-label={t('sequencer.title')}
          >
            <LineIcon name="equalizer" size={14} />
            <span className={s.studioLabel}>{t('sequencer.title')}</span>
          </button>
        </div>

        <div className={s.divider} />

        {/* Mod Buttons */}
        {modButtons.map(btn => (
          <button
            key={btn.id}
            onClick={btn.onClick}
            className={`${s.btn} ui-icon-btn`}
            title={btn.tooltip}
            aria-label={btn.tooltip || btn.label || btn.id}
            data-mod-toolbar-button={btn.id}
            style={btn.label ? { width: 'auto', paddingLeft: 8, paddingRight: 8, gap: 5 } : undefined}
          >
            <span style={{ fontSize: 14, lineHeight: 1, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', minWidth: 14 }}>{btn.icon}</span>
            {btn.label && <span style={{ fontSize: 11.5, fontWeight: 500, whiteSpace: 'nowrap' }}>{btn.label}</span>}
          </button>
        ))}

        {modButtons.length > 0 && <div className={s.divider} />}

        <button
          onClick={onTogglePlayer}
          className={`${s.btn} ui-icon-btn ${playerVisible ? `${s.btnActive} ui-icon-btn--active` : ''}`}
          title={t('toolbar.togglePlayer')}
          aria-label={t('toolbar.togglePlayer')}
          aria-pressed={playerVisible}
        >
          <LineIcon name="speaker" size={16} strokeWidth={1.7} />
        </button>

        <button
          onClick={onOpenHelp}
          className={`${s.btn} ui-icon-btn`}
          title={t('toolbar.help')}
          aria-label={t('toolbar.help')}
        >
          <LineIcon name="question" size={16} strokeWidth={1.7} />
        </button>

        <button
          onClick={() => onOpenDocs('tutorial')}
          className={`${s.btn} ui-icon-btn`}
          title={t('toolbar.docs')}
          aria-label={t('toolbar.docs')}
        >
          <LineIcon name="book" size={16} strokeWidth={1.7} />
        </button>

        {onOpenLayout && (
          <button
            onClick={onOpenLayout}
            className={`${s.btn} ui-icon-btn`}
            title={t('layoutCustomizer.entry', '页面比例与布局定制')}
            aria-label={t('layoutCustomizer.entry', '页面比例与布局定制')}
            data-open-layout-customizer
          >
            <LineIcon name="layout" size={16} strokeWidth={1.7} />
          </button>
        )}

        <button
          onClick={onOpenSettings}
          className={`${s.btn} ui-icon-btn`}
          title={t('toolbar.settings')}
          aria-label={t('toolbar.settings')}
        >
          <LineIcon name="gearshape" size={16} strokeWidth={1.7} />
        </button>
      </div>
    </div>
  );
};

export default Toolbar;

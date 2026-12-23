import React, { useEffect, useRef, useState } from 'react';
import {
  MenuFoldOutlined,
  MenuUnfoldOutlined,
  SettingOutlined,
  QuestionCircleOutlined,
  SoundOutlined,
  CustomerServiceOutlined,
  AppstoreOutlined,
  BookOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { usePlayerStore } from '../../stores/playerStore';
import { modUIRegistry, ModToolbarButton } from '../../mods/modUIRegistry';
import s from '../../styles/components/toolbar.module.css';
import { gsap, motionEnabled, MOTION_EASE } from '../../utils/motion';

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
      gsap.fromTo(root.querySelector('img'), { scale: 0.6, rotate: -14, opacity: 0 }, { scale: 1, rotate: 0, opacity: 1, duration: 0.6, ease: 'back.out(1.8)', clearProps: 'transform,opacity' });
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
    <div className={s.toolbar}>
      {/* Left Section */}
      <div className={s.left}>
        <button
          onClick={onToggleSidebar}
          className={s.btn}
          title={sidebarCollapsed ? t('toolbar.expandSidebar') : t('toolbar.collapseSidebar')}
          aria-label={sidebarCollapsed ? t('toolbar.expandSidebar') : t('toolbar.collapseSidebar')}
          aria-pressed={!sidebarCollapsed}
        >
          {sidebarCollapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}
        </button>

        <div className={s.brand} ref={brandRef}>
          <img src="./appIcon_256.png" alt="SamplerHub" className={s.logo} draggable={false} />
          <span className={s.brandAccent}>Jima's</span>
          <span className={s.brandSub}>{' '}SamplerHub</span>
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
              <span className={s.sampleName}>{currentSampleName}</span>
            </>
          ) : (
            <span className={s.sampleName}>{t('toolbar.readyToPlay')}</span>
          )}
        </div>
      </div>

      {/* Right Section */}
      <div className={s.right}>
        <button
          onClick={() => window.electronAPI.createPadWindow()}
          className={s.btn}
          title={t('pad.title')}
          aria-label={t('pad.title')}
        >
          <AppstoreOutlined />
        </button>

        <button
          onClick={() => window.electronAPI.createSequencerWindow()}
          className={s.btn}
          title={t('sequencer.title')}
          aria-label={t('sequencer.title')}
        >
          <CustomerServiceOutlined />
        </button>

        <div className={s.divider} />

        {/* Mod Buttons */}
        {modButtons.map(btn => (
          <button
            key={btn.id}
            onClick={btn.onClick}
            className={s.btn}
            title={btn.tooltip}
            aria-label={btn.tooltip}
          >
            <span style={{ fontSize: 16 }}>{btn.icon}</span>
          </button>
        ))}

        {modButtons.length > 0 && <div className={s.divider} />}

        <button
          onClick={onTogglePlayer}
          className={`${s.btn} ${playerVisible ? s.btnActive : ''}`}
          title={t('toolbar.togglePlayer')}
          aria-label={t('toolbar.togglePlayer')}
          aria-pressed={playerVisible}
        >
          <SoundOutlined />
        </button>

        <button
          onClick={onOpenHelp}
          className={s.btn}
          title={t('toolbar.help')}
          aria-label={t('toolbar.help')}
        >
          <QuestionCircleOutlined />
        </button>

        <button
          onClick={() => onOpenDocs('tutorial')}
          className={s.btn}
          title={t('toolbar.docs')}
          aria-label={t('toolbar.docs')}
        >
          <BookOutlined />
        </button>

        {onOpenLayout && (
          <button
            onClick={onOpenLayout}
            className={s.btn}
            title={t('layoutCustomizer.entry', '页面比例与布局定制')}
            aria-label={t('layoutCustomizer.entry', '页面比例与布局定制')}
            data-open-layout-customizer
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="3" width="18" height="18" rx="3" />
              <path d="M9 3v18M9 14h12" />
            </svg>
          </button>
        )}

        <button
          onClick={onOpenSettings}
          className={s.btn}
          title={t('toolbar.settings')}
          aria-label={t('toolbar.settings')}
        >
          <SettingOutlined />
        </button>
      </div>
    </div>
  );
};

export default Toolbar;

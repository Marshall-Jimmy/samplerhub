import { logger } from '../../utils/logger';
import { uiClassTokens } from '../../utils/uiClassTokens'
import React, { useEffect, useRef, useState } from 'react';
import { LineIcon } from '../common/LineIcon';
import TrafficLights from '../common/TrafficLights';
import { useTranslation } from 'react-i18next';
import { usePlayerStore } from '../../stores/playerStore';
import { useShallow } from 'zustand/react/shallow';
import { modUIRegistry, ModToolbarButton } from '../../mods/modUIRegistry';
import { ModIcon } from '../mods/ModIcon';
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
  const { currentSampleName, isPlaying } = usePlayerStore(useShallow(s => ({ currentSampleName: s.currentSampleName, isPlaying: s.isPlaying })));
  const [modButtons, setModButtons] = useState<ModToolbarButton[]>([]);
  const [winWidth, setWinWidth] = useState(() => (typeof window !== 'undefined' ? window.innerWidth : 1440));
  const [modMoreOpen, setModMoreOpen] = useState(false);
  const modMoreRef = useRef<HTMLDivElement>(null);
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

  // 监听窗口宽度与点击外部 / Escape 关闭“更多模组”菜单
  useEffect(() => {
    const onResize = () => setWinWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    const onPointerDown = (e: PointerEvent) => {
      if (!modMoreRef.current) return;
      if (!modMoreRef.current.contains(e.target as Node)) setModMoreOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setModMoreOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('resize', onResize);
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  // 根据窗口宽度给模组区分配固定预算，超出部分自动收进“⋯”菜单，绝不与原生按钮重叠
  const modBudget = Math.min(360, Math.max(66, Math.floor(winWidth * 0.28)));
  const perBtnSlot = 29; // 28px 按钮 + 1px 间距
  const fitsAll = modButtons.length * perBtnSlot <= modBudget;
  const maxVisible = fitsAll ? modButtons.length : Math.max(1, Math.floor((modBudget - 32) / perBtnSlot));
  const visibleModButtons = modButtons.slice(0, maxVisible);
  const overflowModButtons = modButtons.slice(maxVisible);

  const runModButton = (btn: ModToolbarButton) => {
    try { btn.onClick(); } catch (err) { logger.error('[ModToolbar] button onClick failed:', err); }
  };
  const formatModTooltip = (btn: ModToolbarButton) => {
    const label = (btn.label || '').trim();
    const tip = (btn.tooltip || '').trim();
    if (label && tip && label !== tip && !tip.includes(label)) return `${label} — ${tip}`;
    return label || tip || btn.id;
  };
  return (
    <div className={`${s.toolbar} ui-topbar`} data-ui={uiClassTokens([s, sInline], (`${s.toolbar} ui-topbar`))}>
      {/* Left Section */}
      <div className={s.left} data-ui={uiClassTokens([s, sInline], (s.left))}>
        <TrafficLights />
        <button
          onClick={onToggleSidebar}
          className={`${s.btn} ui-icon-btn`}
          title={sidebarCollapsed ? t('toolbar.expandSidebar') : t('toolbar.collapseSidebar')}
          aria-label={sidebarCollapsed ? t('toolbar.expandSidebar') : t('toolbar.collapseSidebar')}
          aria-pressed={!sidebarCollapsed}
         data-ui={uiClassTokens([s, sInline], (`${s.btn} ui-icon-btn`))}>
          <LineIcon name="sidebar" size={18} />
        </button>

        <div className={s.brand} ref={brandRef} data-ui={uiClassTokens([s, sInline], (s.brand))}>
          <span className={s.logoMark} data-brand-mark aria-hidden="true" data-ui={uiClassTokens([s, sInline], (s.logoMark))}>
            <img src={brandGlyphUrl} alt="" width="28" height="28" draggable={false} />
          </span>
          <span className={s.brandAccent} data-ui={uiClassTokens([s, sInline], (s.brandAccent))}>Jima's</span>
          <span className={s.brandSub} data-ui={uiClassTokens([s, sInline], (s.brandSub))}>SamplerHub</span>
        </div>
      </div>

      {/* Center Section */}
      <div className={s.center} data-ui={uiClassTokens([s, sInline], (s.center))}>
        <div className={s.nowPlaying} data-ui={uiClassTokens([s, sInline], (s.nowPlaying))}>
          {isPlaying && currentSampleName ? (
            <>
              <span className={s.equalizer} ref={eqRef} aria-hidden="true" data-ui={uiClassTokens([s, sInline], (s.equalizer))}>
                {[0, 1, 2, 3, 4].map(i => (
                  <span key={i} data-toolbar-eq-bar className={s.eqBar}  data-ui={uiClassTokens([s, sInline], (s.eqBar))}/>
                ))}
              </span>
              <span className={`${s.sampleName} ${s.sampleNameActive}`} data-ui={uiClassTokens([s, sInline], (`${s.sampleName} ${s.sampleNameActive}`))}>{currentSampleName}</span>
            </>
          ) : (
            <>
              <span className={s.playingIndicator} aria-hidden="true"  data-ui={uiClassTokens([s, sInline], (s.playingIndicator))}/>
              <span className={s.sampleName} data-ui={uiClassTokens([s, sInline], (s.sampleName))}>{t('toolbar.readyToPlay')}</span>
            </>
          )}
        </div>
      </div>

      {/* Right Section */}
      <div className={s.right} data-ui={uiClassTokens([s, sInline], (s.right))}>
        <div className={`${s.studioGroup} ui-segment`} role="group" aria-label="Studio tools" data-ui={uiClassTokens([s, sInline], (`${s.studioGroup} ui-segment`))}>
          <button
            onClick={() => window.electronAPI.createPadWindow()}
            className={`${s.studioBtn} ui-segment__item ui-segment__item--labeled`}
            title={t('pad.title')}
            aria-label={t('pad.title')}
           data-ui={uiClassTokens([s, sInline], (`${s.studioBtn} ui-segment__item ui-segment__item--labeled`))}>
            <LineIcon name="grid" size={14} />
            <span className={s.studioLabel} data-ui={uiClassTokens([s, sInline], (s.studioLabel))}>{t('pad.title')}</span>
          </button>
          <button
            onClick={() => window.electronAPI.createSequencerWindow()}
            className={`${s.studioBtn} ui-segment__item ui-segment__item--labeled`}
            title={t('sequencer.title')}
            aria-label={t('sequencer.title')}
           data-ui={uiClassTokens([s, sInline], (`${s.studioBtn} ui-segment__item ui-segment__item--labeled`))}>
            <LineIcon name="equalizer" size={14} />
            <span className={s.studioLabel} data-ui={uiClassTokens([s, sInline], (s.studioLabel))}>{t('sequencer.title')}</span>
          </button>
        </div>

        <div className={s.divider}  data-ui={uiClassTokens([s, sInline], (s.divider))}/>

        {/* Mod Buttons：统一 SVG 图标胶囊组（禁止 emoji），超出容量自动收纳 */}
        {modButtons.length > 0 && (
          <div className={s.modGroup} role="group" aria-label={t('mods.groupAria')} data-testid="mod-toolbar-group" data-ui={uiClassTokens([s, sInline], (s.modGroup))}>
            {visibleModButtons.map(btn => (
              <button
                key={btn.id}
                type="button"
                onClick={() => runModButton(btn)}
                className={`${s.modBtn} ${modMoreOpen ? s.modBtnActive : ''}`}
                title={formatModTooltip(btn)}
                aria-label={formatModTooltip(btn)}
                data-mod-toolbar-button={btn.id}
               data-ui={uiClassTokens([s, sInline], (`${s.modBtn} ${modMoreOpen ? s.modBtnActive : ''}`))}>
                <ModIcon
                  icon={btn.icon}
                  context={{ id: btn.id, label: btn.label, tooltip: btn.tooltip }}
                  size={15}
                  strokeWidth={1.75}
                />
              </button>
            ))}
            {overflowModButtons.length > 0 && (
              <div className={s.modMoreWrap} ref={modMoreRef} data-ui={uiClassTokens([s, sInline], (s.modMoreWrap))}>
                <button
                  type="button"
                  className={`${s.modMoreBtn} ${modMoreOpen ? s.modBtnActive : ''}`}
                  onClick={() => setModMoreOpen(v => !v)}
                  title={t('mods.moreButtons', { count: overflowModButtons.length })}
                  aria-label={t('mods.moreButtons', { count: overflowModButtons.length })}
                  aria-expanded={modMoreOpen}
                  aria-haspopup="menu"
                  data-mod-more-button
                 data-ui={uiClassTokens([s, sInline], (`${s.modMoreBtn} ${modMoreOpen ? s.modBtnActive : ''}`))}>
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <circle cx="5.5" cy="12" r="1.65" />
                    <circle cx="12" cy="12" r="1.65" />
                    <circle cx="18.5" cy="12" r="1.65" />
                  </svg>
                </button>
                {modMoreOpen && (
                  <div className={s.modMenu} role="menu" data-testid="mod-overflow-menu" data-ui={uiClassTokens([s, sInline], (s.modMenu))}>
                    <div className={s.modMenuHeader} data-ui={uiClassTokens([s, sInline], (s.modMenuHeader))}>{t('mods.moreHeader', { count: overflowModButtons.length })}</div>
                    {overflowModButtons.map(btn => (
                      <button
                        key={btn.id}
                        type="button"
                        role="menuitem"
                        className={s.modMenuItem}
                        onClick={() => {
                          setModMoreOpen(false);
                          runModButton(btn);
                        }}
                        data-mod-menu-button={btn.id}
                       data-ui={uiClassTokens([s, sInline], (s.modMenuItem))}>
                        <ModIcon
                          icon={btn.icon}
                          context={{ id: btn.id, label: btn.label, tooltip: btn.tooltip }}
                          size={15}
                          strokeWidth={1.75}
                        />
                        <span className={s.modMenuLabel} data-ui={uiClassTokens([s, sInline], (s.modMenuLabel))}>{(btn.label || '').trim() || (btn.tooltip || '').trim() || btn.id}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {modButtons.length > 0 && <div className={s.divider}  data-ui={uiClassTokens([s, sInline], (s.divider))}/>}

        <button
          onClick={onTogglePlayer}
          className={`${s.btn} ui-icon-btn ${playerVisible ? `${s.btnActive} ui-icon-btn--active` : ''}`}
          title={t('toolbar.togglePlayer')}
          aria-label={t('toolbar.togglePlayer')}
          aria-pressed={playerVisible}
         data-ui={uiClassTokens([s, sInline], (`${s.btn} ui-icon-btn ${playerVisible ? `${s.btnActive} ui-icon-btn--active` : ''}`))}>
          <LineIcon name="speaker" size={16} strokeWidth={1.7} />
        </button>

        <button
          onClick={onOpenHelp}
          className={`${s.btn} ui-icon-btn`}
          title={t('toolbar.help')}
          aria-label={t('toolbar.help')}
         data-ui={uiClassTokens([s, sInline], (`${s.btn} ui-icon-btn`))}>
          <LineIcon name="question" size={16} strokeWidth={1.7} />
        </button>

        <button
          onClick={() => onOpenDocs('tutorial')}
          className={`${s.btn} ui-icon-btn`}
          title={t('toolbar.docs')}
          aria-label={t('toolbar.docs')}
         data-ui={uiClassTokens([s, sInline], (`${s.btn} ui-icon-btn`))}>
          <LineIcon name="book" size={16} strokeWidth={1.7} />
        </button>

        {onOpenLayout && (
          <button
            onClick={onOpenLayout}
            className={`${s.btn} ui-icon-btn`}
            title={t('layoutCustomizer.entry', '页面比例与布局定制')}
            aria-label={t('layoutCustomizer.entry', '页面比例与布局定制')}
            data-open-layout-customizer
           data-ui={uiClassTokens([s, sInline], (`${s.btn} ui-icon-btn`))}>
            <LineIcon name="layout" size={16} strokeWidth={1.7} />
          </button>
        )}

        <button
          onClick={onOpenSettings}
          className={`${s.btn} ui-icon-btn`}
          title={t('toolbar.settings')}
          aria-label={t('toolbar.settings')}
         data-ui={uiClassTokens([s, sInline], (`${s.btn} ui-icon-btn`))}>
          <LineIcon name="gearshape" size={16} strokeWidth={1.7} />
        </button>
      </div>
    </div>
  );
};

export default Toolbar;

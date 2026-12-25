import { uiClassTokens } from '../../utils/uiClassTokens'
import React, { useState, useCallback, lazy, Suspense, useEffect, useRef, Component } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import Toolbar from './Toolbar';
import Sidebar from '../Sidebar';
import LayoutCustomizerModal from './LayoutCustomizerModal';
import ModPanelsRenderer from '../mods/ModPanelsRenderer';
const PlayerBar = lazy(() => import('../player/PlayerBar'));

class ErrorBoundary extends Component<{ children: React.ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  render() {
    if (this.state.error) {
      return (
        <div className={sInline.c1} data-ui={uiClassTokens([s, sInline], (sInline.c1))}>
          <div className={sInline.c2} data-ui={uiClassTokens([s, sInline], (sInline.c2))}>Mod Panel Error</div>
          <pre className={sInline.c3} data-ui={uiClassTokens([s, sInline], (sInline.c3))}>
            {this.state.error?.message}
          </pre>
        </div>
      );
    }
    return this.props.children;
  }
}
const SettingsModal = lazy(() => import('../settings/SettingsModal'));
const HelpModal = lazy(() => import('../help/HelpModal'));
const DocsModal = lazy(() => import('../docs/DocsModal'));
const OnlineSampleBrowser = lazy(() => import('../online/OnlineSampleBrowser'));
const AiSampleFinder = lazy(() => import('../ai/AiSampleFinder'));
const StacksPage = lazy(() => import('../../pages/StacksPage'));
import StacksFloatingBar from '../stacks/StacksFloatingBar';
import { useSettingsStore } from '../../stores/settingsStore';
import { useProfileStore } from '../../stores/profileStore';
import { Modal } from 'antd';
import DeliveryQAPanel from '../game/DeliveryQAPanel';

import { gsap, motionEnabled, MOTION_EASE } from '../../utils/motion';
import s from '../../styles/components/layout.module.css';
import sInline from './Layout.module.css';

type SidebarMode = 'expanded' | 'collapsed' | 'overlay';

interface LayoutProps {
  children: React.ReactNode;
}

const BREAKPOINT_MD = 1024;
const BREAKPOINT_SM = 768;

function useSidebarMode(): { mode: SidebarMode; width: number } {
  const [windowWidth, setWindowWidth] = useState(window.innerWidth);

  useEffect(() => {
    const handleResize = () => setWindowWidth(window.innerWidth);
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  if (windowWidth < BREAKPOINT_SM) return { mode: 'overlay', width: 0 };
  if (windowWidth < BREAKPOINT_MD) return { mode: 'collapsed', width: 56 };
  return { mode: 'expanded', width: 256 };
}

const Layout: React.FC<LayoutProps> = ({ children }) => {
  const { t } = useTranslation();
  const [sidebarVisible, setSidebarVisible] = useState(true);
  const [playerVisible, setPlayerVisible] = useState(true);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [layoutCustomizerOpen, setLayoutCustomizerOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [docsOpen, setDocsOpen] = useState(false);
  const [docsInitialTab, setDocsInitialTab] = useState<string>('tutorial');
  const [overlayOpen, setOverlayOpen] = useState(false);
  const [showOnline, setShowOnline] = useState(false);
  const [showAi, setShowAi] = useState(false);
  const [showStacks, setShowStacks] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<'general' | 'ai'>('general');
  const [closeDialogVisible, setCloseDialogVisible] = useState(false);
  const layoutRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);

  // 游戏模式面板状态
  const [gameQaOpen, setGameQaOpen] = useState(false);
  const onlineSampleEnabled = useSettingsStore(s => s.onlineSampleEnabled);
  const prefSidebarWidth = useSettingsStore(s => s.sidebarWidth);
  const playerBarHeight = useSettingsStore(s => s.playerBarHeight);
  const uiScale = useSettingsStore(s => s.uiScale);
  const uiRadius = useSettingsStore(s => s.uiRadius);

  // Apply native page zoom factor (WebContents zoom)
  useEffect(() => {
    if (window.electronAPI?.setZoomFactor) {
      window.electronAPI.setZoomFactor(uiScale).catch(() => {});
    }
  }, [uiScale]);
  const appMode = useProfileStore(s => s.appMode);


  // 关闭在线采样开关时，自动退出在线浏览
  useEffect(() => {
    if (!onlineSampleEnabled) {
      setShowOnline(false);
    }
  }, [onlineSampleEnabled]);

  // 监听窗口关闭请求（来自主进程）
  useEffect(() => {
    const cleanup = window.electronAPI.on('window:close-requested', () => {
      setCloseDialogVisible(true);
    });
    return cleanup;
  }, []);

  // 监听游戏模式工具事件
  useEffect(() => {
    const handleQa = () => setGameQaOpen(true);
    window.addEventListener('game:open-qa', handleQa);
    return () => window.removeEventListener('game:open-qa', handleQa);
  }, []);

  // View transition (library ↔ online samples): soft lift-in so the swap feels continuous
  useEffect(() => {
    const el = contentRef.current;
    if (!el || !motionEnabled()) return;
    const tween = gsap.fromTo(
      el,
      { opacity: 0, y: 12, scale: 0.994 },
      { opacity: 1, y: 0, scale: 1, duration: 0.4, ease: MOTION_EASE.out, clearProps: 'transform,opacity' },
    );
    return () => { tween.kill(); };
  }, [showOnline]);

  const { mode: sidebarMode, width: sidebarWidth } = useSidebarMode();

  // In overlay mode, sidebar is hidden by default; toggle opens overlay
  // In collapsed mode, sidebar shows icons only
  // In expanded mode, full sidebar
  const showSidebar = sidebarMode === 'overlay' ? overlayOpen : sidebarVisible;
  const effectiveWidth = sidebarMode === 'overlay' ? 256 : (sidebarMode === 'expanded' ? prefSidebarWidth : sidebarWidth);

  const toggleSidebar = useCallback(() => {
    if (sidebarMode === 'overlay') {
      setOverlayOpen(prev => !prev);
    } else {
      setSidebarVisible(prev => !prev);
    }
  }, [sidebarMode]);

  const togglePlayer = useCallback(() => {
    setPlayerVisible(prev => !prev);
  }, []);

  const closeOverlay = useCallback(() => {
    setOverlayOpen(false);
  }, []);

  const openStacks = useCallback(() => {
    setShowOnline(false);
    setShowAi(false);
    setShowStacks(true);
    setOverlayOpen(false);
  }, []);

  useEffect(() => {
    window.addEventListener('samplerhub:open-stacks', openStacks);
    return () => window.removeEventListener('samplerhub:open-stacks', openStacks);
  }, [openStacks]);

  const openOnlineView = useCallback(() => {
    setShowAi(false);
    setShowStacks(false);
    setShowOnline(true);
    setOverlayOpen(false);
  }, []);

  const openAiView = useCallback(() => {
    setShowOnline(false);
    setShowStacks(false);
    setShowAi(true);
    setOverlayOpen(false);
  }, []);

  const openLibraryView = useCallback(() => {
    setShowOnline(false);
    setShowAi(false);
    setShowStacks(false);
  }, []);

  const openDocs = useCallback((initialTab?: string) => {
    setDocsInitialTab(initialTab || 'tutorial');
    setDocsOpen(true);
  }, []);

  return (
    <div className={s.layout} ref={layoutRef} style={{ '--radius-md': `${uiRadius}px`, '--radius-lg': `${uiRadius + 4}px`, '--radius-sm': `${Math.max(2, uiRadius - 4)}px` } as React.CSSProperties} data-ui={uiClassTokens([s, sInline], (s.layout))}>
      <div className={s.aurora} aria-hidden="true"  data-ui={uiClassTokens([s, sInline], (s.aurora))}/>

      {/* Top Toolbar */}
      <Toolbar
        sidebarCollapsed={sidebarMode === 'overlay' ? !overlayOpen : !sidebarVisible}
        onToggleSidebar={toggleSidebar}
        playerVisible={playerVisible}
        onTogglePlayer={togglePlayer}
        onOpenSettings={() => { setSettingsInitialTab('general'); setSettingsOpen(true); }}
        onOpenHelp={() => setHelpOpen(true)}
        onOpenDocs={openDocs}
        onOpenLayout={() => setLayoutCustomizerOpen(true)}
      />

      {/* Main Content Area */}
      <div className={s.mainArea} data-ui={uiClassTokens([s, sInline], (s.mainArea))}>
        {/* Sidebar */}
        {sidebarMode === 'overlay' ? (
          <AnimatePresence>
            {overlayOpen && (
              <>
                <motion.div
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.2 }}
                  className={s.overlayBackdrop}
                  onClick={closeOverlay}
                />
                <motion.div
                  initial={{ x: -256, opacity: 0 }}
                  animate={{ x: 0, opacity: 1 }}
                  exit={{ x: -256, opacity: 0 }}
                  transition={{ duration: 0.25, ease: [0.4, 0, 0.2, 1] }}
                  className={s.sidebarOverlay}
                >
                  <Sidebar collapsed={false} onOpenOnline={openOnlineView} onOpenAi={openAiView} onOpenStacks={openStacks} onNavigateLibrary={openLibraryView} activeSectionKey={showOnline ? 'online' : showAi ? 'ai' : showStacks ? 'stacks' : undefined} />
                </motion.div>
              </>
            )}
          </AnimatePresence>
        ) : (
          sidebarVisible && (
            <div className={s.sidebarWrapper} style={{ width: effectiveWidth }} data-ui={uiClassTokens([s, sInline], (s.sidebarWrapper))}>
              <Sidebar collapsed={sidebarMode === 'collapsed'} onOpenOnline={openOnlineView} onOpenAi={openAiView} onOpenStacks={openStacks} onNavigateLibrary={openLibraryView} activeSectionKey={showOnline ? 'online' : showAi ? 'ai' : showStacks ? 'stacks' : undefined} />
            </div>
          )
        )}

        {/* Content */}
        <div className={s.contentArea} ref={contentRef} data-ui={uiClassTokens([s, sInline], (s.contentArea))}>
          <div className={s.contentScroll} data-ui={uiClassTokens([s, sInline], (s.contentScroll))}>
            {showOnline ? (
              <Suspense fallback={null}>
                <OnlineSampleBrowser />
              </Suspense>
            ) : showAi ? (
              <Suspense fallback={null}>
                <AiSampleFinder
                  onBrowseLibrary={() => setShowAi(false)}
                  onOpenAiSettings={() => { setSettingsInitialTab('ai'); setSettingsOpen(true); }}
                  onOpenGeneralSettings={() => { setSettingsInitialTab('general'); setSettingsOpen(true); }}
                />
              </Suspense>
            ) : showStacks ? (
              <Suspense fallback={null}>
                <StacksPage
                  onOpenOnline={openOnlineView}
                  onOpenGeneralSettings={() => { setSettingsInitialTab('general'); setSettingsOpen(true); }}
                  onOpenAiSettings={() => { setSettingsInitialTab('ai'); setSettingsOpen(true); }}
                />
              </Suspense>
            ) : (
              children
            )}
          </div>
        </div>


      </div>

      {/* Bottom Player Bar */}
      {playerVisible && (
        <div className={s.playerWrapper} style={{ height: playerBarHeight }} data-ui={uiClassTokens([s, sInline], (s.playerWrapper))}>
          <Suspense fallback={null}>
            <PlayerBar />
          </Suspense>
        </div>
      )}

      {/* Modals */}
      <Suspense fallback={null}>
        <SettingsModal open={settingsOpen} onClose={() => setSettingsOpen(false)} onOpenDocs={openDocs} onOpenLayout={() => setLayoutCustomizerOpen(true)} initialTab={settingsInitialTab} />
        <LayoutCustomizerModal open={layoutCustomizerOpen} onClose={() => setLayoutCustomizerOpen(false)} />
        <HelpModal open={helpOpen} onClose={() => setHelpOpen(false)} />
        <DocsModal open={docsOpen} onClose={() => setDocsOpen(false)} initialTab={docsInitialTab} />
        {gameQaOpen && appMode === 'game' && (
          <Modal
            title={t('game.deliveryQA', '交付质检')}
            open={gameQaOpen}
            onCancel={() => setGameQaOpen(false)}
            footer={null}
            width={600}
            styles={{
              content: { background: 'var(--bg-surface)', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-lg)' },
              header: { background: 'var(--bg-surface)', borderBottom: '1px solid var(--border-subtle)' },
              body: { background: 'var(--bg-surface)', maxHeight: '70vh', overflow: 'auto' },
            }}
          >
            <DeliveryQAPanel />
          </Modal>
        )}
      </Suspense>

      <StacksFloatingBar visible={!showStacks} onOpen={openStacks} />

      {/* 自定义关闭确认弹窗 */}
      <AnimatePresence>
        {closeDialogVisible && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            className={sInline.c4}
            onClick={() => setCloseDialogVisible(false)}
          >
          <motion.div
            initial={{ y: 12, scale: 0.96, opacity: 0 }}
            animate={{ y: 0, scale: 1, opacity: 1 }}
            exit={{ y: 8, scale: 0.97, opacity: 0 }}
            transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
              onClick={e => e.stopPropagation()}
              className={sInline.c5}
            >
              <div className={sInline.c6} data-ui={uiClassTokens([s, sInline], (sInline.c6))}>
                {t('app.closeTitle', '关闭窗口')}
              </div>
              <div className={sInline.c7} data-ui={uiClassTokens([s, sInline], (sInline.c7))}>
                {t('app.closeMessage', '缩小到托盘后可通过托盘图标重新打开。')}
              </div>
              <div className={sInline.c8} data-ui={uiClassTokens([s, sInline], (sInline.c8))}>
                <button
                  onClick={() => {
                    setCloseDialogVisible(false);
                    window.electronAPI.send('window:minimize-to-tray');
                  }}
                  className={sInline.c9}
                 data-ui={uiClassTokens([s, sInline], (sInline.c9))}>
                  {t('app.minimizeToTray', '缩小到托盘')}
                </button>
                <button
                  onClick={() => {
                    setCloseDialogVisible(false);
                    window.electronAPI.send('window:force-quit');
                  }}
                  className={sInline.c10}
                 data-ui={uiClassTokens([s, sInline], (sInline.c10))}>
                  {t('app.forceQuit', '直接退出')}
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Mod Panels (floating / modal / sidebar 统一渲染) */}
      <ModPanelsRenderer />
    </div>
  );
};

export default Layout;

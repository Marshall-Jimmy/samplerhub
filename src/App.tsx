import { errMessage } from '@shared/utils/errorMessage';
import { logger } from './utils/logger';
import React, { useEffect, lazy, Suspense, useState, useCallback } from 'react';
import { ConfigProvider, theme } from 'antd';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Toaster } from 'sonner';
import { feedback } from './utils/feedback';
import Layout from './components/layout/Layout';
import LibraryPage from './pages/LibraryPage';
import ErrorBoundary from './components/ErrorBoundary';
import AppLoader from './components/common/AppLoader';
import Onboarding from './components/onboarding/Onboarding';
import { usePlayerStore } from './stores/playerStore';
import { useSettingsStore, THEME_COLORS, BuiltinThemeName } from './stores/settingsStore';
import { useShortcutStore, parseShortcut } from './stores/shortcutStore';
import { initModLoader, modLoader } from './mods/modLoaderInstance';
import { isInternalDragActive } from './utils/internalDragState';
import { ipcClient } from './services/ipcClient';
import { hydrateAiSecrets } from './services/aiSecrets';
import { tr } from './i18n/uiLang';

const PadPage = lazy(() => import('./pages/PadPage'));
const SequencerPage = lazy(() => import('./pages/SequencerPage'));
import { ToolWindowLoader } from './components/common/ToolWindowLoader';

// 检测当前窗口类型
function getToolType(): 'main' | 'pad' | 'sequencer' {
  const params = new URLSearchParams(window.location.search);
  const tool = params.get('tool');
  if (tool === 'pad') return 'pad';
  if (tool === 'sequencer') return 'sequencer';
  return 'main';
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 5 * 60 * 1000,
      refetchOnWindowFocus: false,
    },
  },
});

const toolType = getToolType();
const isToolWindow = toolType !== 'main';

const App: React.FC = () => {
  const currentTheme = useSettingsStore((s) => s.theme);
  const hasCompletedOnboarding = useSettingsStore((s) => s.hasCompletedOnboarding);
  const [isReady, setIsReady] = useState(false);
  const [loaderDone, setLoaderDone] = useState(false);
  const [showOnboarding, setShowOnboarding] = useState(false);

  // Backend handlers are registered before the renderer is loaded, so the UI
  // can become interactive immediately without fixed startup sleeps.
  useEffect(() => {
    initModLoader();
    // AI Key 从主进程加密存储回填（旧版明文 Key 也会在这里迁移），不阻塞首屏
    void hydrateAiSecrets();
    setIsReady(true);
  }, []);

  // Onboarding 检测：已完成 → 跳过；DB 有数据 → 跳过；否则显示引导
  useEffect(() => {
    if (!isReady) return;

    const checkOnboarding = async () => {
      // 已完成过 onboarding，直接跳过
      if (hasCompletedOnboarding) {
        return;
      }

      // A one-row paginated query avoids loading the library merely to decide
      // whether onboarding is needed.
      try {
        const result = await ipcClient.getSamplesPaginated(0, 1);
        if (result.total > 0) {
          // 有数据的老用户，标记完成并跳过
          useSettingsStore.getState().setHasCompletedOnboarding(true);
          return;
        }
      } catch {
        // 查询失败，继续显示 onboarding
      }

      // 新用户，显示 onboarding
      setShowOnboarding(true);
    };

    checkOnboarding();
  }, [isReady, hasCompletedOnboarding]);

  const handleOnboardingComplete = useCallback(() => {
    setShowOnboarding(false);
  }, []);

  // 性能监控：首屏渲染时间
  useEffect(() => {
    const mountTime = performance.now();
    logger.info(`[Perf] App mounted: ${mountTime.toFixed(0)}ms`);

    // 监控长任务
    if (typeof PerformanceObserver !== 'undefined') {
      try {
        const obs = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            if (entry.duration > 100) {
              logger.warn(`[Perf] Long task: ${entry.duration.toFixed(0)}ms`);
            }
          }
        });
        obs.observe({ type: 'longtask', buffered: true });
        return () => obs.disconnect();
      } catch { /* PerformanceObserver not available */ }
    }
  }, []);

  // 全局错误捕获
  useEffect(() => {
    const handleError = (e: ErrorEvent) => {
      logger.error('[Global Error]', e.message, e.filename, e.lineno);
      try {
        if (window.electronAPI?.send) {
          window.electronAPI.send('error:report', {
            source: 'GlobalError',
            message: e.message,
            filename: e.filename,
            lineno: e.lineno,
            colno: e.colno,
            timestamp: new Date().toISOString(),
          });
        }
      } catch {}
    };

    const handleUnhandledRejection = (e: PromiseRejectionEvent) => {
      logger.error('[Unhandled Rejection]', e.reason);
      try {
        if (window.electronAPI?.send) {
          window.electronAPI.send('error:report', {
            source: 'UnhandledRejection',
            message: e.reason?.message || String(e.reason),
            stack: e.reason?.stack,
            timestamp: new Date().toISOString(),
          });
        }
      } catch {}
    };
    window.addEventListener('error', handleError);
    window.addEventListener('unhandledrejection', handleUnhandledRejection);
    return () => {
      window.removeEventListener('error', handleError);
      window.removeEventListener('unhandledrejection', handleUnhandledRejection);
    };
  }, []);

  // Web Vitals 性能监控
  useEffect(() => {
    if (typeof PerformanceObserver === 'undefined') return;

    const reportMetric = (name: string, value: number) => {
      logger.info(`[Perf] ${name}: ${value.toFixed(2)}`);
      try {
        if (window.electronAPI?.send) {
          window.electronAPI.send('perf:metric', { name, value, timestamp: Date.now() });
        }
      } catch {}
    };

    try {
      // LCP (Largest Contentful Paint)
      const lcpObs = new PerformanceObserver((list) => {
        const entries = list.getEntries();
        if (entries.length > 0) reportMetric('LCP', entries[entries.length - 1].startTime);
      });
      lcpObs.observe({ type: 'largest-contentful-paint', buffered: true });

      // FID (First Input Delay) → 使用 'first-input'
      const fidObs = new PerformanceObserver((list) => {
        const entry = list.getEntries()[0] as any;
        if (entry) reportMetric('FID', entry.processingStart - entry.startTime);
      });
      fidObs.observe({ type: 'first-input', buffered: true });

      // CLS (Cumulative Layout Shift)
      let clsValue = 0;
      const clsObs = new PerformanceObserver((list) => {
        for (const entry of list.getEntries() as any[]) {
          if (!entry.hadRecentInput) clsValue += entry.value;
        }
        reportMetric('CLS', clsValue);
      });
      clsObs.observe({ type: 'layout-shift', buffered: true });

      // FCP (First Contentful Paint)
      const fcpObs = new PerformanceObserver((list) => {
        const entry = list.getEntries()[0];
        if (entry) reportMetric('FCP', entry.startTime);
      });
      fcpObs.observe({ type: 'paint', buffered: true });

      return () => {
        lcpObs.disconnect();
        fidObs.disconnect();
        clsObs.disconnect();
        fcpObs.disconnect();
      };
    } catch { /* PerformanceObserver not available for some types */ }
  }, []);

  // 同步写入主题属性，确保子组件 effect 绘制波形/读取 CSS 变量时拿到最新主题（子 effect 先于父 effect 执行）
  if (typeof document !== 'undefined' && document.documentElement.getAttribute('data-theme') !== currentTheme) {
    document.documentElement.setAttribute('data-theme', currentTheme);
  }

  // 全局防浏览器默认导航兜底：文件拖放到非投放区空白处松手时，阻止窗口被导航成 file:///...
  // （在 window 冒泡末端只 preventDefault、不 stopPropagation，不影响任何正常内部 drop 目标先执行自己的逻辑）
  useEffect(() => {
    const preventNavDrop = (e: DragEvent) => {
      const t = e.target as HTMLElement | null;
      // 输入框允许文本拖放默认行为；文件类型由各自业务处理，这里统一兜底防止导航
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return;
      e.preventDefault();
    };
    window.addEventListener('drop', preventNavDrop, false);
    return () => window.removeEventListener('drop', preventNavDrop, false);
  }, []);

  // 全局拖拽安装模组：支持把 .mod.js 或 .zip 直接拖到主窗口任意位置（不影响 .wav 等音频采样拖入）
  useEffect(() => {
    if (isToolWindow) return;
    const isModFile = (name: string) => /\.(mod\.js|zip)$/i.test(name);

    const onDragOver = (e: DragEvent) => {
      // 仅在拖拽项明确包含文件时不阻止默认行为以外的逻辑（具体类型在 drop 时判断）
      if (e.dataTransfer?.types?.includes('Files')) {
        // 不 preventDefault，避免抢走采样列表自身的拖放提示；drop 阶段对模组文件做捕获拦截即可
      }
    };

    const onDrop = (e: DragEvent) => {
      if (isInternalDragActive()) return; // 库内拖出的文件落回窗口不属于外部模组安装
      const files = Array.from(e.dataTransfer?.files || []);
      const modFiles = files.filter(f => isModFile(f.name));
      if (modFiles.length === 0) return; // 非模组文件交给页面原有拖放（如导入音频）

      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();

      void (async () => {
        let okCount = 0;
        const errors: string[] = [];
        for (const file of modFiles) {
          try {
            const mod = await modLoader.loadModFromFile(file);
            okCount++;
            feedback.toast.success(tr('模组已安装并启用：{{name}}', 'Mod installed and enabled: {{name}}').replace('{{name}}', mod.manifest.name), {
              description: `v${mod.manifest.version} · ${file.name}`,
            });
          } catch (err: unknown) {
            const msg = errMessage(err);
            errors.push(`${file.name}: ${msg}`);
            feedback.toast.error(tr('模组安装失败：{{name}}', 'Mod installation failed: {{name}}').replace('{{name}}', file.name), { description: msg });
          }
        }
        if (okCount > 0) {
          logger.info(`[ModDrop] 成功安装 ${okCount} 个模组`, errors);
        }
      })();
    };

    window.addEventListener('dragover', onDragOver, true);
    window.addEventListener('drop', onDrop, true);
    return () => {
      window.removeEventListener('dragover', onDragOver, true);
      window.removeEventListener('drop', onDrop, true);
    };
  }, []);

  // 监听托盘图标的播放/暂停事件
  useEffect(() => {
    const cleanup = window.electronAPI.on('tray:toggle-play', () => {
      const { isPlaying, pause, resume, currentSampleId, currentOnlineKey } = usePlayerStore.getState();
      if (currentSampleId || currentOnlineKey) {
        if (isPlaying) pause();
        else resume();
      }
    });
    return cleanup;
  }, []);

  const customThemes = useSettingsStore((s) => s.customThemes);
  const isLightTheme = currentTheme === 'glass-light' || (currentTheme.startsWith('custom-')
    && customThemes.some(t => `custom-${t.id}` === currentTheme && /^#(?:[0-9A-Fa-f]{6})$/.test(t.colors.bgBase)
      && parseInt(t.colors.bgBase.slice(1, 3), 16) * 0.299 + parseInt(t.colors.bgBase.slice(3, 5), 16) * 0.587 + parseInt(t.colors.bgBase.slice(5, 7), 16) * 0.114 > 140));

  const primaryColor = THEME_COLORS[currentTheme as BuiltinThemeName]?.primary
    || customThemes.find(t => `custom-${t.id}` === currentTheme)?.colors.brandPrimary
    || '#007AFF';
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const target = e.target as HTMLElement;
      const isInput = target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable;

      // Ctrl+F: 聚焦搜索
      if (e.ctrlKey && e.key === 'f') {
        e.preventDefault();
        const searchInput = document.querySelector('input[placeholder*="搜索"], input[placeholder*="Search"]') as HTMLInputElement;
        if (searchInput) searchInput.focus();
        return;
      }

      // Play/Pause（使用用户配置的快捷键，不在输入框/按钮/下拉菜单时）
      if (!isInput && parseShortcut(useShortcutStore.getState().shortcuts.playPause)(e)) {
        const activeEl = document.activeElement as HTMLElement | null;
        const activeTag = activeEl?.tagName;
        if (e.key === ' ' && (activeTag === 'BUTTON' || activeTag === 'SELECT' || activeTag === 'A' || activeEl?.getAttribute('role') === 'button')) return;
        e.preventDefault();
        const { isPlaying, pause, resume, currentSampleId, currentOnlineKey } = usePlayerStore.getState();
        if (currentSampleId || currentOnlineKey) {
          if (isPlaying) pause();
          else resume();
        }
        return;
      }

      // Ctrl+Left: 上一曲
      if (e.ctrlKey && e.key === 'ArrowLeft') {
        e.preventDefault();
        usePlayerStore.getState().playPrev();
        return;
      }

      // Ctrl+Right: 下一曲
      if (e.ctrlKey && e.key === 'ArrowRight') {
        e.preventDefault();
        usePlayerStore.getState().playNext();
        return;
      }

      // Ctrl+Up: 音量增大
      if (e.ctrlKey && e.key === 'ArrowUp') {
        e.preventDefault();
        const { volume, setVolume } = usePlayerStore.getState();
        setVolume(Math.min(1, volume + 0.05));
        return;
      }

      // Ctrl+Down: 音量减小
      if (e.ctrlKey && e.key === 'ArrowDown') {
        e.preventDefault();
        const { volume, setVolume } = usePlayerStore.getState();
        setVolume(Math.max(0, volume - 0.05));
        return;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  return (
    <ErrorBoundary>
      <AppLoader
        visible={!isReady}
        onFadeOut={() => setLoaderDone(true)}
      />
      {(isReady || loaderDone) && (
      <QueryClientProvider client={queryClient}>
        <ConfigProvider
        theme={{
          algorithm: isLightTheme ? theme.defaultAlgorithm : theme.darkAlgorithm,
          token: {
            colorPrimary: primaryColor,
            colorBgContainer: 'var(--bg-elevated)',
            colorBgElevated: 'var(--bg-elevated)',
            colorText: 'var(--text-primary)',
            colorTextSecondary: 'var(--text-secondary)',
            colorBorder: 'var(--border-default)',
            borderRadius: 7,
            fontFamily: "'Inter', -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI Variable Text', 'Segoe UI', 'PingFang SC', 'Microsoft YaHei UI', sans-serif",
            fontSize: 13,
          },
          components: {
            Menu: {
              darkItemBg: 'transparent',
              darkItemColor: 'var(--text-secondary)',
              darkItemSelectedBg: 'var(--brand-soft)',
              darkItemSelectedColor: 'var(--brand-primary)',
              darkItemHoverBg: 'var(--bg-hover)',
            },
            Input: {
              colorBgContainer: 'var(--bg-elevated)',
              colorBorder: 'var(--border-default)',
              activeBorderColor: primaryColor,
              hoverBorderColor: 'var(--border-strong)',
            },
            Button: {
              colorPrimary: primaryColor,
              colorPrimaryHover: primaryColor,
            },
          },
        }}
      >
        {isToolWindow ? (
          <Suspense fallback={<ToolWindowLoader kind={toolType === 'pad' ? 'pad' : 'sequencer'} />}>
            {toolType === 'pad' && <PadPage />}
            {toolType === 'sequencer' && <SequencerPage />}
          </Suspense>
        ) : (
          <>
            {showOnboarding && <Onboarding onComplete={handleOnboardingComplete} />}
            <Layout>
              <LibraryPage />
            </Layout>
          </>
        )}
        <Toaster
          position="bottom-right"
          toastOptions={{
            duration: 3000,
            style: {
              background: 'var(--bg-elevated)',
              color: 'var(--text-primary)',
              border: '1px solid var(--border-default)',
              borderRadius: 'var(--radius-md)',
              fontSize: 13,
            },
          }}
        />
      </ConfigProvider>
      </QueryClientProvider>
      )}
    </ErrorBoundary>
  );
};

export default App;

/**
 * AppLoader - 应用启动加载动画
 * 在应用初始化完成前展示，完成后淡出
 */

import { uiClassTokens } from '../../utils/uiClassTokens'
import React, { useState, useEffect } from 'react';
import s from './AppLoader.module.css';
import brandIconDark from '../../assets/brand-icon.png';
import brandIconLight from '../../assets/brand-icon-light.png';
import { useSettingsStore } from '../../stores/settingsStore';

interface AppLoaderProps {
  /** 是否可见 */
  visible: boolean;
  /** 淡出完成后回调 */
  onFadeOut?: () => void;
}

const AppLoader: React.FC<AppLoaderProps> = ({ visible, onFadeOut }) => {
  const [mounted, setMounted] = useState(true);

  useEffect(() => {
    if (!visible && mounted) {
      // 触发淡出动画，400ms 后从 DOM 移除
      const timer = setTimeout(() => {
        setMounted(false);
        onFadeOut?.();
      }, 400);
      return () => clearTimeout(timer);
    }
  }, [visible, mounted, onFadeOut]);

  if (!mounted) return null;

  return (
    <div className={s.p1} style={{ opacity: visible ? 1 : 0, pointerEvents: visible ? 'auto' : 'none' }} data-ui={uiClassTokens([s], (s.p1))}>
      <LoaderContent />
    </div>
  );
};

const LoaderContent: React.FC = () => {
  const theme = useSettingsStore(st => st.theme);
  const isDark = typeof document !== 'undefined'
    ? document.documentElement.getAttribute('data-theme') === 'glass-dark'
    : theme === 'glass-dark';
  return (
  <>
    {/* Logo 脉冲动画（浅色瓷白图标 / 深色玻璃图标自适应） */}
    <div className={s.c1} data-ui={uiClassTokens([s], (s.c1))}>
      <img src={isDark ? brandIconDark : brandIconLight} width="72" height="72" alt="SamplerHub" draggable={false} />
    </div>

    {/* 标题 */}
    <div className={s.c2} data-ui={uiClassTokens([s], (s.c2))}>
      Jima's SamplerHub
    </div>

    {/* 加载指示器 */}
    <div className={s.c3} data-ui={uiClassTokens([s], (s.c3))}>
      {[0, 1, 2].map(i => (
        <div
          key={i}
          className={s.p2} style={{ animation: `apploader-dot 1.4s ease-in-out ${i * 0.2}s infinite` }}
         data-ui={uiClassTokens([s], (s.p2))}/>
      ))}
    </div>

    <style>{`
      @keyframes apploader-pulse {
        0%, 100% { transform: scale(1); }
        50% { transform: scale(1.05); }
      }
      @keyframes apploader-dot {
        0%, 80%, 100% { opacity: 0.4; transform: scale(1); }
        40% { opacity: 1; transform: scale(1.3); }
      }
    `}</style>
  </>
  );
};

export default AppLoader;
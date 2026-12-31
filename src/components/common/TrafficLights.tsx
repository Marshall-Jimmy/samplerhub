import { uiClassTokens } from '../../utils/uiClassTokens'
import React, { useEffect, useState } from 'react';
import { tr } from '../../i18n/uiLang';
import s from '../../styles/components/traffic-lights.module.css';

/**
 * 桌面窗口左上角三键控制（关闭 / 最小化 / 缩放），悬停显示符号、失焦变灰。
 */
export const TrafficLights: React.FC<{ className?: string }> = ({ className }) => {
  const [focused, setFocused] = useState(true);

  useEffect(() => {
    const onFocus = () => setFocused(true);
    const onBlur = () => setFocused(false);
    window.addEventListener('focus', onFocus);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('blur', onBlur);
    };
  }, []);

  return (
    <div
      className={`${s.lights} ${focused ? '' : s.inactive} ${className || ''}`}
      onDoubleClick={(e) => e.stopPropagation()}
      aria-hidden="false"
     data-ui={uiClassTokens([s], (`${s.lights} ${focused ? '' : s.inactive} ${className || ''}`))}>
      <button
        type="button"
        className={`${s.light} ${s.close}`}
        aria-label={tr('关闭窗口', 'Close window')}
        title={tr('关闭', 'Close')}
        onClick={() => window.electronAPI?.close?.()}
       data-ui={uiClassTokens([s], (`${s.light} ${s.close}`))}>
        <svg viewBox="0 0 12 12" className={s.glyph} aria-hidden="true" data-ui={uiClassTokens([s], (s.glyph))}>
          <path d="M3.4 3.4l5.2 5.2M8.6 3.4l-5.2 5.2" strokeWidth="1.15" strokeLinecap="round" />
        </svg>
      </button>
      <button
        type="button"
        className={`${s.light} ${s.minimize}`}
        aria-label={tr('最小化窗口', 'Minimize window')}
        title={tr('最小化', 'Minimize')}
        onClick={() => window.electronAPI?.minimize?.()}
       data-ui={uiClassTokens([s], (`${s.light} ${s.minimize}`))}>
        <svg viewBox="0 0 12 12" className={s.glyph} aria-hidden="true" data-ui={uiClassTokens([s], (s.glyph))}>
          <path d="M3 6h6" strokeWidth="1.2" strokeLinecap="round" />
        </svg>
      </button>
      <button
        type="button"
        className={`${s.light} ${s.zoom}`}
        aria-label={tr('缩放窗口', 'Maximize window')}
        title={tr('缩放', 'Maximize')}
        onClick={() => window.electronAPI?.maximize?.()}
       data-ui={uiClassTokens([s], (`${s.light} ${s.zoom}`))}>
        <svg viewBox="0 0 12 12" className={s.glyph} aria-hidden="true" data-ui={uiClassTokens([s], (s.glyph))}>
          <path d="M4.2 3.6h4.2v4.2M7.8 3.6L3.6 7.8" strokeWidth="1.05" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
    </div>
  );
};

export default TrafficLights;

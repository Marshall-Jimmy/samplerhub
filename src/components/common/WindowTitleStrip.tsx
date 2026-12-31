import { uiClassTokens } from '../../utils/uiClassTokens'
import React, { useState } from 'react';
import { tr } from '../../i18n/uiLang';
import TrafficLights from './TrafficLights';
import { LineIcon } from './LineIcon';
import s from '../../styles/components/window-title-strip.module.css';

/**
 * 独立工具窗口顶部的可拖拽标题带（含三色窗口键与置顶开关）。
 */
export const WindowTitleStrip: React.FC<{ title: string }> = ({ title }) => {
  const [pinned, setPinned] = useState(false);

  const togglePin = async () => {
    const next = !pinned;
    setPinned(next);
    try {
      await window.electronAPI?.setAlwaysOnTop?.(next);
    } catch {
      setPinned(!next);
    }
  };

  return (
    <header className={s.strip} data-ui={uiClassTokens([s], (s.strip))}>
      <TrafficLights />
      <div className={s.titleWrap} data-ui={uiClassTokens([s], (s.titleWrap))}>
        <span className={s.title} data-ui={uiClassTokens([s], (s.title))}>{title}</span>
      </div>
      <div className={s.actions} data-ui={uiClassTokens([s], (s.actions))}>
        <button
          type="button"
          className={`${s.iconBtn} ${pinned ? s.iconBtnActive : ''}`}
          onClick={togglePin}
          aria-label={tr('窗口置顶', 'Keep window on top')}
          title={pinned ? tr('取消置顶', 'Unpin window') : tr('窗口置顶', 'Keep window on top')}
         data-ui={uiClassTokens([s], (`${s.iconBtn} ${pinned ? s.iconBtnActive : ''}`))}>
          <LineIcon name="pin" size={14} />
        </button>
      </div>
    </header>
  );
};

export default WindowTitleStrip;

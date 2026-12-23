import React, { useState } from 'react';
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
    <header className={s.strip}>
      <TrafficLights />
      <div className={s.titleWrap}>
        <span className={s.title}>{title}</span>
      </div>
      <div className={s.actions}>
        <button
          type="button"
          className={`${s.iconBtn} ${pinned ? s.iconBtnActive : ''}`}
          onClick={togglePin}
          aria-label="窗口置顶"
          title={pinned ? '取消置顶' : '窗口置顶'}
        >
          <LineIcon name="pin" size={14} />
        </button>
      </div>
    </header>
  );
};

export default WindowTitleStrip;

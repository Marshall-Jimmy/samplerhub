import React from 'react';

export type LineIconName =
  | 'sidebar'
  | 'waveform'
  | 'music'
  | 'heart'
  | 'heartFilled'
  | 'clock'
  | 'cloud'
  | 'folderPlus'
  | 'plus'
  | 'grid'
  | 'equalizer'
  | 'list'
  | 'sliders'
  | 'sparkles'
  | 'search'
  | 'gearshape'
  | 'question'
  | 'book'
  | 'layout'
  | 'speaker'
  | 'backward'
  | 'forward'
  | 'play'
  | 'pause'
  | 'repeat'
  | 'grip'
  | 'command'
  | 'xmark'
  | 'checkmark'
  | 'chevronRight'
  | 'download'
  | 'pin'
  | 'lock'
  | 'unlock'
  | 'trash'
  | 'stack'
  | 'mic'
  | 'refresh'
  | 'more'
  | 'swap'
  | 'stop'
  | 'undo'
  | 'redo';

interface LineIconProps {
  name: LineIconName;
  size?: number;
  strokeWidth?: number;
  className?: string;
  style?: React.CSSProperties;
}

const STROKED: Record<Exclude<LineIconName, 'play' | 'pause' | 'backward' | 'forward' | 'heartFilled'>, React.ReactNode> = {
  sidebar: (
    <>
      <rect x="3.2" y="4.2" width="17.6" height="15.6" rx="3.2" />
      <path d="M9.4 4.2v15.6" />
      <path d="M6.3 8.4v3.2" strokeWidth="2" />
    </>
  ),
  waveform: <path d="M3 10v4M6.5 7.4v9.2M10 4.5v15M13.5 7v10M17 5.6v12.8M20.5 9.6v4.8" />,
  music: (
    <>
      <path d="M9 18.2V5.4l11-2v12.8" />
      <circle cx="6" cy="18.2" r="3" />
      <circle cx="17" cy="16.2" r="3" />
    </>
  ),
  heart: (
    <path d="M12 20.3s-7.7-4.6-9.2-9C1.5 7.6 3.6 4.6 7 4.6c2.1 0 3.7 1.1 5 2.8 1.3-1.7 2.9-2.8 5-2.8 3.4 0 5.5 3 4.2 6.7-1.5 4.4-9.2 9-9.2 9Z" />
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.3V12l3.1 2" />
    </>
  ),
  cloud: <path d="M17.4 18.8H8.6a4.9 4.9 0 0 1-.7-9.73A5.7 5.7 0 0 1 18.9 10.5a4.2 4.2 0 0 1-1.5 8.3Z" />,
  folderPlus: (
    <>
      <path d="M3 7.6A2.6 2.6 0 0 1 5.6 5h3.9l2 2h7A2.5 2.5 0 0 1 21 9.5v8a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5v-9.9Z" />
      <path d="M12 11.4v4.8M9.6 13.8h4.8" />
    </>
  ),
  plus: <path d="M12 5.2v13.6M5.2 12h13.6" />,
  grid: (
    <>
      <rect x="3.5" y="3.5" width="7" height="7" rx="1.8" />
      <rect x="13.5" y="3.5" width="7" height="7" rx="1.8" />
      <rect x="3.5" y="13.5" width="7" height="7" rx="1.8" />
      <rect x="13.5" y="13.5" width="7" height="7" rx="1.8" />
    </>
  ),
  equalizer: <path d="M6 5.5v13M12 9v6M18 3.5v17" />,
  list: (
    <>
      <path d="M8.5 6h11.5M8.5 12h11.5M8.5 18h11.5" />
      <path d="M4.5 6h.01M4.5 12h.01M4.5 18h.01" strokeWidth="2.4" />
    </>
  ),
  sliders: (
    <>
      <path d="M4 7h7.7M16.3 7H20M4 17h3.7M12.3 17H20" />
      <circle cx="14" cy="7" r="2.3" />
      <circle cx="10" cy="17" r="2.3" />
    </>
  ),
  sparkles: (
    <>
      <path d="M11 3.8 12.9 9.1 18.2 11l-5.3 1.9L11 18.2l-1.9-5.3L3.8 11l5.3-1.9L11 3.8Z" />
      <path d="M18.5 3v3.6M16.7 4.8h3.6M18.8 16.4v3M17.3 17.9h3" />
    </>
  ),
  search: (
    <>
      <circle cx="10.8" cy="10.8" r="6.7" />
      <path d="m16 16 4.2 4.2" />
    </>
  ),
  gearshape: (
    <>
      <path d="M12.22 2.6h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73v.18a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4.6a2 2 0 0 0-2-2z" />
      <circle cx="12" cy="12.6" r="3" />
    </>
  ),
  question: (
    <>
      <circle cx="12" cy="12" r="8.6" />
      <path d="M9.5 9.2a2.6 2.6 0 0 1 5.05.8c0 1.75-2.55 2.05-2.55 3.5" />
      <path d="M12 16.8h.01" strokeWidth="2.3" />
    </>
  ),
  book: (
    <>
      <path d="M12 6.5C10.4 4.9 7.8 4.6 4 4.6v13.8c3.8 0 6.4.3 8 1.9 1.6-1.6 4.2-1.9 8-1.9V4.6c-3.8 0-6.4.3-8 1.9Z" />
      <path d="M12 6.5v13.8" />
    </>
  ),
  layout: (
    <>
      <rect x="3.5" y="4" width="17" height="16" rx="2.6" />
      <path d="M9.2 4v16M9.2 14h11.3" />
    </>
  ),
  speaker: (
    <>
      <path d="M3.5 9.5h3.2L11.5 5.4v13.2l-4.8-4.1H3.5v-5Z" />
      <path d="M15.3 8.8a4.5 4.5 0 0 1 0 6.4M18 6.2a8 8 0 0 1 0 11.6" />
    </>
  ),
  repeat: <path d="M4 10.5V9a3.5 3.5 0 0 1 3.5-3.5h12M16.5 2.5l3 3-3 3M20 13.5V15a3.5 3.5 0 0 1-3.5 3.5h-12M7.5 21.5l-3-3 3-3" />,
  grip: (
    <>
      <circle cx="8.5" cy="6.5" r="1.2" fill="currentColor" stroke="none" />
      <circle cx="15.5" cy="6.5" r="1.2" fill="currentColor" stroke="none" />
      <circle cx="8.5" cy="12" r="1.2" fill="currentColor" stroke="none" />
      <circle cx="15.5" cy="12" r="1.2" fill="currentColor" stroke="none" />
      <circle cx="8.5" cy="17.5" r="1.2" fill="currentColor" stroke="none" />
      <circle cx="15.5" cy="17.5" r="1.2" fill="currentColor" stroke="none" />
    </>
  ),
  command: (
    <path d="M18 3a3 3 0 0 0-3 3v12a3 3 0 0 0 3 3 3 3 0 0 0 3-3 3 3 0 0 0-3-3H6a3 3 0 0 0-3 3 3 3 0 0 0 3 3 3 3 0 0 0 3-3V6a3 3 0 0 0-3-3 3 3 0 0 0-3 3 3 3 0 0 0 3 3h12Z" />
  ),
  xmark: <path d="m6.5 6.5 11 11m0-11-11 11" />,
  checkmark: <path d="m5 12.5 4.5 4.5L19 7.5" />,
  chevronRight: <path d="m9 5.5 6.5 6.5L9 18.5" />,
  download: <path d="M12 4v11m0 0-4.2-4.2M12 15l4.2-4.2M4.5 19.5h15" />,
  pin: (
    <>
      <path d="m14.5 4.5 5 5-2.5.8-3.4 3.4-.4 3.8-3.2-3.2-4.5 4.2 4.2-4.5L3.5 11.3l3.8-.4 3.4-3.4.8-2.5 3 3.5" />
    </>
  ),
  lock: (
    <>
      <rect x="5" y="10.5" width="14" height="10" rx="2.4" />
      <path d="M8 10.5V7.5a4 4 0 0 1 8 0v3" />
    </>
  ),
  unlock: (
    <>
      <rect x="5" y="10.5" width="14" height="10" rx="2.4" />
      <path d="M8 10.5V7.5a4 4 0 0 1 7.6-1.7" />
    </>
  ),
  trash: <path d="M4 6.5h16M9 6.5V4.8A1.3 1.3 0 0 1 10.3 3.5h3.4A1.3 1.3 0 0 1 15 4.8v1.7m3 0-.8 12.3a1.8 1.8 0 0 1-1.8 1.7H8.6a1.8 1.8 0 0 1-1.8-1.7L6 6.5M10 10.5v6m4-6v6" />,
  stack: (
    <>
      <path d="M12 3.2 21 7.6l-9 4.4-9-4.4 9-4.4Z" />
      <path d="m3 12 9 4.4 9-4.4" />
      <path d="m3 16.2 9 4.4 9-4.4" />
    </>
  ),
  mic: (
    <>
      <rect x="9" y="3.2" width="6" height="11" rx="3" />
      <path d="M5.8 11a6.2 6.2 0 0 0 12.4 0M12 17.2v3.6M8.5 20.8h7" />
    </>
  ),
  refresh: (
    <>
      <path d="M20 11.2a8 8 0 0 0-13.8-4.6L4 8.8" />
      <path d="M4 4.4v4.4h4.4" />
      <path d="M4 12.8a8 8 0 0 0 13.8 4.6L20 15.2" />
      <path d="M20 19.6v-4.4h-4.4" />
    </>
  ),
  more: (
    <>
      <circle cx="5" cy="12" r="1.35" fill="currentColor" stroke="none" />
      <circle cx="12" cy="12" r="1.35" fill="currentColor" stroke="none" />
      <circle cx="19" cy="12" r="1.35" fill="currentColor" stroke="none" />
    </>
  ),
  swap: <path d="M4.5 8.5h14l-3.5-3.5m3.5 10.5h-14l3.5 3.5" />,
  stop: <rect x="6" y="6" width="12" height="12" rx="3" fill="currentColor" stroke="none" />,
  undo: <path d="M9 13.5 4 8.5l5-5M4.5 8.5H14a5.5 5.5 0 0 1 0 11H9.5" />,
  redo: <path d="m15 13.5 5-5-5-5M19.5 8.5H10a5.5 5.5 0 0 0 0 11h4.5" />,
};



export const LineIcon: React.FC<LineIconProps> = ({ name, size = 16, strokeWidth = 1.6, className, style }) => {
  if (name === 'play') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className} style={style} aria-hidden="true">
        <path
          d="M7.4 5.1v13.8c0 1.18 1.3 1.9 2.3 1.23l10.2-6.9c.92-.62.92-1.84 0-2.46L9.7 3.87c-1-.67-2.3.05-2.3 1.23Z"
          fill="currentColor"
          stroke="currentColor"
          strokeWidth="1"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  if (name === 'heartFilled') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" className={className} style={{ display: 'inline-block', verticalAlign: 'middle', flexShrink: 0, ...style }} aria-hidden="true">
        <path d="M12 20.3s-7.7-4.6-9.2-9C1.5 7.6 3.6 4.6 7 4.6c2.1 0 3.7 1.1 5 2.8 1.3-1.7 2.9-2.8 5-2.8 3.4 0 5.5 3 4.2 6.7-1.5 4.4-9.2 9-9.2 9Z" />
      </svg>
    );
  }
  if (name === 'pause') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" className={className} style={style} aria-hidden="true">
        <rect x="6.2" y="4.4" width="4.2" height="15.2" rx="1.4" />
        <rect x="13.6" y="4.4" width="4.2" height="15.2" rx="1.4" />
      </svg>
    );
  }
  if (name === 'backward' || name === 'forward') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" className={className} style={style} aria-hidden="true">
        {name === 'backward' ? (
          <>
            <rect x="4.4" y="5.2" width="2.6" height="13.6" rx="1.2" />
            <path d="M19.6 6.1v11.8c0 .96-1.05 1.53-1.87.98l-8.9-5.9c-.76-.5-.76-1.46 0-1.96l8.9-5.9c.82-.55 1.87.02 1.87.98Z" />
          </>
        ) : (
          <>
            <rect x="17" y="5.2" width="2.6" height="13.6" rx="1.2" />
            <path d="M4.4 6.1v11.8c0 .96 1.05 1.53 1.87.98l8.9-5.9c.76-.5.76-1.46 0-1.96l-8.9-5.9C5.45 5.06 4.4 5.14 4.4 6.1Z" />
          </>
        )}
      </svg>
    );
  }
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      style={{ display: 'inline-block', verticalAlign: 'middle', flexShrink: 0, ...style }}
      aria-hidden="true"
    >
      {STROKED[name]}
    </svg>
  );
};

export default LineIcon;

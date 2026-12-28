import React from 'react';
import { resolveModIcon, type ModIconContext, type ModIconName } from '../../mods/modIcons';

const PATHS: Record<ModIconName, React.ReactNode> = {
  synth: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="3" />
      <path d="M6 9.6c1.3-2.9 2.4-2.9 3.6 0s2.3 2.9 3.6 0 2.4-2.7 4.8.3" />
      <path d="M7.2 15v1.6M12 15v1.6M16.8 15v1.6" strokeWidth="2" />
    </>
  ),
  keyboard: (
    <>
      <rect x="3" y="5" width="18" height="14" rx="2.5" />
      <rect x="6.3" y="5" width="2.1" height="7.6" rx="0.5" fill="currentColor" stroke="none" />
      <rect x="10.95" y="5" width="2.1" height="7.6" rx="0.5" fill="currentColor" stroke="none" />
      <rect x="15.6" y="5" width="2.1" height="7.6" rx="0.5" fill="currentColor" stroke="none" />
      <path d="M8.4 12.6V19M13.05 12.6V19M17.7 12.6V19" />
    </>
  ),
  sparkles: (
    <>
      <path d="M11.2 3.8c.4 3.7 2.4 5.7 6.1 6.1-3.7.4-5.7 2.4-6.1 6.1-.4-3.7-2.4-5.7-6.1-6.1 3.7-.4 5.7-2.4 6.1-6.1Z" />
      <path d="M18.3 14.2c.2 1.8 1.1 2.7 2.9 2.9-1.8.2-2.7 1.1-2.9 2.9-.2-1.8-1.1-2.7-2.9-2.9 1.8-.2 2.7-1.1 2.9-2.9Z" />
      <circle cx="5.2" cy="18.6" r="0.8" fill="currentColor" stroke="none" />
    </>
  ),
  flask: (
    <>
      <path d="M9.5 3.5h5M10.6 3.5v5.1l-5 8.9A2 2 0 0 0 7.3 20.5h9.4a2 2 0 0 0 1.7-3l-4.9-8.9V3.5" />
      <path d="M7.2 14.6h9.6" />
      <circle cx="11.2" cy="17.6" r="0.65" fill="currentColor" stroke="none" />
      <circle cx="13.8" cy="16.9" r="0.5" fill="currentColor" stroke="none" />
    </>
  ),
  puzzle: (
    <path d="M4 10V6.5A2.5 2.5 0 0 1 6.5 4H10v1.5a2 2 0 1 1 4 0V4h3.5A2.5 2.5 0 0 1 20 6.5V10h-1.5a2 2 0 1 0 0 4H20v3.5a2.5 2.5 0 0 1-2.5 2.5H6.5A2.5 2.5 0 0 1 4 17.5V14h1.5a2 2 0 1 1 0-4H4Z" />
  ),
  waveform: <path d="M3 10v4M6.5 7.4v9.2M10 4.5v15M13.5 7v10M17 5.6v12.8M20.5 9.6v4.8" />,
  sliders: (
    <>
      <path d="M4 7h5M13 7h7M4 12h9M17 12h3M4 17h3M11 17h9" />
      <circle cx="11" cy="7" r="2" />
      <circle cx="15" cy="12" r="2" />
      <circle cx="9" cy="17" r="2" />
    </>
  ),
  drum: (
    <>
      <ellipse cx="12" cy="7.5" rx="8" ry="3" />
      <path d="M4 7.5v8.5c0 1.66 3.58 3 8 3s8-1.34 8-3V7.5" />
      <path d="M8 10.2v8M16 10.2v8" opacity="0.7" />
      <path d="M5 3.5l5 3M19 3.5l-5 3" />
    </>
  ),
  fx: (
    <>
      <rect x="5" y="3" width="14" height="18" rx="3" />
      <circle cx="12" cy="7.5" r="1.8" />
      <circle cx="12" cy="14.8" r="3" />
      <path d="M12 12.8v1.4" />
    </>
  ),
  midi: (
    <>
      <circle cx="12" cy="12" r="8.8" />
      <circle cx="7.8" cy="10.2" r="0.9" fill="currentColor" stroke="none" />
      <circle cx="9.6" cy="7.4" r="0.9" fill="currentColor" stroke="none" />
      <circle cx="12" cy="6.6" r="0.9" fill="currentColor" stroke="none" />
      <circle cx="14.4" cy="7.4" r="0.9" fill="currentColor" stroke="none" />
      <circle cx="16.2" cy="10.2" r="0.9" fill="currentColor" stroke="none" />
      <path d="M10.3 16.6h3.4l-.7-2.1h-2l-.7 2.1Z" />
    </>
  ),
  palette: (
    <>
      <path d="M12 3.5a8.5 8.5 0 1 0 0 17c1.3 0 2-.8 2-1.8 0-.7-.4-1.1-.4-1.7 0-.9.7-1.5 1.7-1.5H17a4 4 0 0 0 4-4c0-4.4-4.1-8-9-8Z" />
      <circle cx="7.8" cy="10.5" r="1" fill="currentColor" stroke="none" />
      <circle cx="11" cy="7.5" r="1" fill="currentColor" stroke="none" />
      <circle cx="15" cy="8" r="1" fill="currentColor" stroke="none" />
      <circle cx="7.5" cy="14.5" r="1" fill="currentColor" stroke="none" />
    </>
  ),
  globe: (
    <>
      <circle cx="12" cy="12" r="8.8" />
      <ellipse cx="12" cy="12" rx="3.8" ry="8.8" />
      <path d="M3.6 9h16.8M3.6 15h16.8" />
    </>
  ),
  bell: (
    <>
      <path d="M6 16.5h12c-.9-1.5-1.4-3-1.4-5.4a4.6 4.6 0 0 0-9.2 0c0 2.4-.5 3.9-1.4 5.4Z" />
      <path d="M10.3 19.5a2 2 0 0 0 3.4 0M12 4.2V3" />
    </>
  ),
  folder: (
    <path d="M3 7.6A2.6 2.6 0 0 1 5.6 5h3.9l2 2h7A2.5 2.5 0 0 1 21 9.5v8a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5v-9.9Z" />
  ),
  save: (
    <>
      <path d="M5 4h11l3 3v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z" />
      <path d="M7 4v4.5h7V4M7 14.5h10V20H7v-5.5Z" />
    </>
  ),
  headphones: (
    <>
      <path d="M4 14.5V12a8 8 0 0 1 16 0v2.5" />
      <rect x="3.2" y="13.5" width="4" height="6" rx="1.5" />
      <rect x="16.8" y="13.5" width="4" height="6" rx="1.5" />
    </>
  ),
  fileText: (
    <>
      <path d="M14 4H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9l-5-5Z" />
      <path d="M14 4v5h5M9 12.5h6M9 16h4" />
    </>
  ),
  link: (
    <>
      <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1" />
      <path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />
    </>
  ),
  database: (
    <>
      <ellipse cx="12" cy="5.8" rx="7.5" ry="2.8" />
      <path d="M4.5 5.8v12.4c0 1.55 3.36 2.8 7.5 2.8s7.5-1.25 7.5-2.8V5.8" />
      <path d="M4.5 12c0 1.55 3.36 2.8 7.5 2.8s7.5-1.25 7.5-2.8" />
    </>
  ),
  zap: <path d="M13 3L5.5 13.2h5.4L11 21l7.5-10.2h-5.4L13 3Z" />,
  heart: <path d="M12 20.3s-7.7-4.6-9.2-9C1.5 7.6 3.6 4.6 7 4.6c2.1 0 3.7 1.1 5 2.8 1.3-1.7 2.9-2.8 5-2.8 3.4 0 5.5 3 4.2 6.7-1.5 4.4-9.2 9-9.2 9Z" />,
  clock: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.3V12l3.1 2" />
    </>
  ),
  cloud: <path d="M17.4 18.8H8.6a4.9 4.9 0 0 1-.7-9.73A5.7 5.7 0 0 1 18.9 10.5a4.2 4.2 0 0 1-1.5 8.3Z" />,
  code: <path d="M8.5 7L3.5 12l5 5M15.5 7l5 5-5 5M13.5 4.5l-3 15" />,
  star: <path d="M12 3.8l2.5 5.1 5.6.8-4.05 3.95.95 5.58L12 16.6l-5 2.63.95-5.58L3.9 9.7l5.6-.8L12 3.8Z" />,
  metronome: (
    <>
      <path d="M9.2 4h5.6L19 20H5L9.2 4Z" />
      <path d="M12 8l3.8 7.8" />
      <path d="M8 17h8" />
    </>
  ),
  music: (
    <>
      <path d="M9 18.2V5.4l11-2v12.8" />
      <circle cx="6" cy="18.2" r="3" />
      <circle cx="17" cy="16.2" r="3" />
    </>
  ),
};

export interface ModIconProps {
  /** 模组声明的 icon 字段（内置图标名 / SVG 字符串 / 旧 emoji 均安全处理，绝不渲染 emoji） */
  icon?: unknown;
  /** 用于智能推断图标的上下文（模组 id、按钮 label、tooltip） */
  context?: ModIconContext;
  size?: number;
  strokeWidth?: number;
  className?: string;
  style?: React.CSSProperties;
}

export const ModIcon: React.FC<ModIconProps> = ({
  icon,
  context,
  size = 16,
  strokeWidth = 1.7,
  className,
  style,
}) => {
  const resolved = resolveModIcon(icon, context);

  if (resolved.kind === 'svg' && resolved.svg) {
    const dataUri = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(resolved.svg)}`;
    return (
      <span
        className={`mod-custom-svg${className ? ` ${className}` : ''}`}
        style={{
          width: size,
          height: size,
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          flexShrink: 0,
          lineHeight: 0,
          color: 'inherit',
          ...style,
        }}
        aria-hidden="true"
      >
        <img
          src={dataUri}
          alt=""
          width={size}
          height={size}
          draggable={false}
          style={{ width: size, height: size, display: 'block', pointerEvents: 'none' }}
        />
      </span>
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
      {PATHS[resolved.name || 'puzzle']}
    </svg>
  );
};

export default ModIcon;

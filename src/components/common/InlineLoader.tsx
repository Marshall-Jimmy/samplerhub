/**
 * InlineLoader - 通用内联加载指示器
 * 三点跳动动画，替代 antd Spin 的默认方框旋转图标
 */

import { uiClassTokens } from '../../utils/uiClassTokens'
import React from 'react';
import s from './InlineLoader.module.css';

interface InlineLoaderProps {
  /** 尺寸：small(12px) | medium(18px) | large(24px) */
  size?: 'small' | 'medium' | 'large';
  /** 颜色，默认使用主题色 */
  color?: string;
  /** 额外 className */
  className?: string;
  /** 额外 style */
  style?: React.CSSProperties;
}

const sizeMap = {
  small: { dot: 5, gap: 4 },
  medium: { dot: 7, gap: 5 },
  large: { dot: 9, gap: 6 },
};

const InlineLoader: React.FC<InlineLoaderProps> = ({
  size = 'medium',
  color,
  className,
  style,
}) => {
  const { dot, gap } = sizeMap[size];

  return (
    <div
      className={className ? `${className} ${s.p1}` : s.p1}
      style={{ gap, ...style }}
     data-ui={uiClassTokens([s], (className ? `${className} ${s.p1}` : s.p1))}>
      {[0, 1, 2].map(i => (
        <span
          key={i}
          className={s.p2} style={{ width: dot, height: dot, background: color || 'var(--accent-primary, #6366F1)', animation: `inlineloader-bounce 1.4s ease-in-out ${i * 0.16}s infinite` }}
         data-ui={uiClassTokens([s], (s.p2))}/>
      ))}
      <style>{`
        @keyframes inlineloader-bounce {
          0%, 80%, 100% { opacity: 0.3; transform: scale(0.8); }
          40% { opacity: 1; transform: scale(1.2); }
        }
      `}</style>
    </div>
  );
};

export default InlineLoader;
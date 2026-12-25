import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { uiClassTokens } from '../../utils/uiClassTokens';
import s from '../../styles/components/stack-popover.module.css';

const u = (...cls: Array<string | false | undefined>) => uiClassTokens([s], cls.filter(Boolean).join(' '));

export interface StackPopoverProps {
  open: boolean;
  anchorRef: React.RefObject<HTMLElement | null>;
  onClose: () => void;
  children: React.ReactNode;
  width?: number;
  align?: 'left' | 'right';
}

/** 轻量 Portal 浮层：不受父级 overflow 裁切，点击外部或 Esc 自动关闭 */
export const StackPopover: React.FC<StackPopoverProps> = ({
  open,
  anchorRef,
  onClose,
  children,
  width = 240,
  align = 'right',
}) => {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const [visible, setVisible] = useState(false);

  useLayoutEffect(() => {
    if (!open || !anchorRef.current) {
      setVisible(false);
      return;
    }
    const rect = anchorRef.current.getBoundingClientRect();
    const vw = window.innerWidth || 1200;
    const vh = window.innerHeight || 800;
    let left = align === 'right' ? rect.right - width : rect.left;
    left = Math.max(10, Math.min(vw - width - 10, left));
    let top = rect.bottom + 8;
    const estimatedH = panelRef.current?.offsetHeight || 260;
    if (top + estimatedH > vh - 10 && rect.top - estimatedH - 8 > 10) {
      top = rect.top - estimatedH - 8;
    }
    setPos({ top, left });
    const raf = requestAnimationFrame(() => setVisible(true));
    return () => cancelAnimationFrame(raf);
  }, [open, align, width, anchorRef]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (panelRef.current?.contains(t)) return;
      if (anchorRef.current?.contains(t)) return;
      // NiceSelect 下拉也 Portal 到 body，点击它的选项时不要误关 Popover
      if ((t as HTMLElement)?.closest?.('[data-nice-select-dropdown], [class*="NiceSelect"]')) return;
      onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    const timer = setTimeout(() => {
      window.addEventListener('mousedown', onDown, true);
    }, 10);
    window.addEventListener('keydown', onKey, true);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [open, onClose, anchorRef]);

  if (!open || typeof document === 'undefined') return null;

  return createPortal(
    <div
      ref={panelRef}
      className={`${s.panel} ${visible ? s.panelOpen : ''}`}
      style={{ top: pos.top, left: pos.left, width }}
      role="dialog"
      data-stack-popover
      data-ui={u(s.panel, visible && s.panelOpen)}
    >
      {children}
    </div>,
    document.body,
  );
};

export default StackPopover;

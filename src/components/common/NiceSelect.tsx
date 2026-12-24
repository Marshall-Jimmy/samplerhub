import { uiClassTokens } from '../../utils/uiClassTokens'
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import s from './NiceSelect.module.css';

export interface NiceSelectOption {
  value: string;
  label: string;
  hint?: string;
  group?: string;
  disabled?: boolean;
}

export interface NiceSelectProps {
  value: string;
  options: NiceSelectOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  title?: string;
  'aria-label'?: string;
  'data-testid'?: string;
  size?: 'sm' | 'md';
  align?: 'left' | 'right';
  menuWidth?: number;
  className?: string;
}

interface MenuPos {
  left: number;
  top: number;
  width: number;
}

export const NiceSelect: React.FC<NiceSelectProps> = ({
  value,
  options,
  onChange,
  placeholder = '请选择',
  title,
  'aria-label': ariaLabel,
  'data-testid': testId,
  size = 'sm',
  align = 'left',
  menuWidth,
  className,
}) => {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<MenuPos | null>(null);
  const [activeIndex, setActiveIndex] = useState(-1);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const selectedOption = useMemo(() => options.find(o => o.value === value), [options, value]);
  const displayLabel = selectedOption ? selectedOption.label : (value || placeholder);

  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current;
    const menu = menuRef.current;
    if (!trigger || !menu) return;
    const rect = trigger.getBoundingClientRect();
    const width = Math.min(window.innerWidth - 16, Math.max(menuWidth || 0, rect.width, 96));
    const menuH = menu.offsetHeight || Math.min(300, options.length * 32 + 16);

    const spaceBelow = window.innerHeight - rect.bottom;
    const spaceAbove = rect.top;
    let top: number;
    let placement: 'top' | 'bottom';
    if (spaceBelow >= menuH + 8 || spaceBelow >= spaceAbove) {
      top = rect.bottom + 6;
      placement = 'bottom';
    } else {
      top = rect.top - menuH - 6;
      placement = 'top';
    }
    top = Math.max(8, Math.min(window.innerHeight - menuH - 8, top));

    let left = align === 'right' ? rect.right - width : rect.left;
    left = Math.max(8, Math.min(window.innerWidth - width - 8, left));

    menu.dataset.placement = placement;
    setPos(prev => (prev && prev.left === left && prev.top === top && prev.width === width ? prev : { left, top, width }));
  }, [align, menuWidth, options.length]);

  // 打开时初始化键盘高亮项
  useEffect(() => {
    if (!open) return;
    const idx = options.findIndex(o => o.value === value && !o.disabled);
    if (idx >= 0) setActiveIndex(idx);
    else {
      const first = options.findIndex(o => !o.disabled);
      setActiveIndex(first);
    }
  }, [open, options, value]);

  // 首次渲染菜单后精确测量定位（useLayoutEffect 避免闪烁）
  useLayoutEffect(() => {
    if (open) updatePosition();
  }, [open, updatePosition]);

  // 外部点击 / 滚动 / 缩放时关闭或跟随
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (triggerRef.current?.contains(t) || menuRef.current?.contains(t)) return;
      setOpen(false);
    };
    const onScrollOrResize = (e: Event) => {
      if (menuRef.current && e.target instanceof Node && menuRef.current.contains(e.target)) return;
      updatePosition();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
        return;
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        const dir = e.key === 'ArrowDown' ? 1 : -1;
        setActiveIndex(prev => {
          if (options.length === 0) return -1;
          let next = prev;
          for (let i = 0; i < options.length; i++) {
            next = (next + dir + options.length) % options.length;
            if (!options[next]?.disabled) break;
          }
          return next;
        });
        return;
      }
      if (e.key === 'Enter') {
        if (activeIndex >= 0 && options[activeIndex] && !options[activeIndex].disabled) {
          e.preventDefault();
          e.stopPropagation();
          onChange(options[activeIndex].value);
          setOpen(false);
          triggerRef.current?.focus();
        }
      }
      if (e.key === 'Tab') setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('resize', onScrollOrResize);
    window.addEventListener('scroll', onScrollOrResize, true);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('resize', onScrollOrResize);
      window.removeEventListener('scroll', onScrollOrResize, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open, activeIndex, options, onChange, updatePosition]);

  // 键盘移动时滚动到可见
  useEffect(() => {
    if (!open || activeIndex < 0 || !listRef.current) return;
    const el = listRef.current.querySelector<HTMLElement>(`[data-opt-index="${activeIndex}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [open, activeIndex]);

  const onTriggerKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      setOpen(true);
    }
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={`${s.trigger} ${size === 'md' ? s.triggerMd : s.triggerSm} ${open ? s.triggerOpen : ''} ${className || ''}`}
        onClick={(e) => { e.stopPropagation(); setOpen(v => !v); }}
        onKeyDown={onTriggerKeyDown}
        title={title}
        aria-label={ariaLabel || selectedOption?.label || placeholder}
        aria-haspopup="listbox"
        aria-expanded={open}
        data-testid={testId}
        data-value={value}
       data-ui={uiClassTokens([s], (`${s.trigger} ${size === 'md' ? s.triggerMd : s.triggerSm} ${open ? s.triggerOpen : ''} ${className || ''}`))}>
        <span className={s.triggerText} data-ui={uiClassTokens([s], (s.triggerText))}>{displayLabel}</span>
        <svg className={s.chevron} width="10" height="10" viewBox="0 0 12 12" fill="none" aria-hidden="true" data-ui={uiClassTokens([s], (s.chevron))}>
          <path d="M2.5 4.5L6 8l3.5-3.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>

      {open && typeof document !== 'undefined' && createPortal(
        <div
          ref={menuRef}
          className={s.menu}
          role="listbox"
          aria-label={ariaLabel}
          data-testid={testId ? `${testId}-menu` : 'nice-select-menu'}
          style={{
            position: 'fixed',
            left: pos ? pos.left : -9999,
            top: pos ? pos.top : -9999,
            width: pos ? pos.width : (menuWidth || 180),
            visibility: pos ? 'visible' : 'hidden',
            zIndex: 10000,
          }}
         data-ui={uiClassTokens([s], (s.menu))}>
          <div ref={listRef} className={s.list} data-ui={uiClassTokens([s], (s.list))}>
            {options.map((opt, idx) => {
              const isSelected = opt.value === value;
              const showGroup = opt.group && (idx === 0 || options[idx - 1].group !== opt.group);
              return (
                <React.Fragment key={`${opt.value}-${idx}`}>
                  {showGroup && <div className={s.groupLabel} data-ui={uiClassTokens([s], (s.groupLabel))}>{opt.group}</div>}
                  <button
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    disabled={opt.disabled}
                    data-opt-index={idx}
                    data-option-value={opt.value}
                    className={`${s.item} ${isSelected ? s.itemSelected : ''} ${activeIndex === idx ? s.itemActive : ''}`}
                    onMouseEnter={() => { if (!opt.disabled) setActiveIndex(idx); }}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (opt.disabled) return;
                      onChange(opt.value);
                      setOpen(false);
                      triggerRef.current?.focus();
                    }}
                   data-ui={uiClassTokens([s], (`${s.item} ${isSelected ? s.itemSelected : ''} ${activeIndex === idx ? s.itemActive : ''}`))}>
                    <span className={s.checkSlot} aria-hidden="true" data-ui={uiClassTokens([s], (s.checkSlot))}>
                      {isSelected && (
                        <svg width="12" height="12" viewBox="0 0 16 16" fill="none">
                          <path d="M3 8.3l3.2 3.2L13 4.7" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                        </svg>
                      )}
                    </span>
                    <span className={s.itemLabel} data-ui={uiClassTokens([s], (s.itemLabel))}>{opt.label}</span>
                    {opt.hint && <span className={s.itemHint} data-ui={uiClassTokens([s], (s.itemHint))}>{opt.hint}</span>}
                  </button>
                </React.Fragment>
              );
            })}
            {options.length === 0 && <div className={s.empty} data-ui={uiClassTokens([s], (s.empty))}>暂无选项</div>}
          </div>
        </div>,
        document.body,
      )}
    </>
  );
};

export default NiceSelect;

import { uiClassTokens } from '../../utils/uiClassTokens'
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import s from './NiceSelect.module.css';
import { useOverlayPosition } from '../../hooks/useOverlayPosition';
import { tr } from '../../i18n/uiLang';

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
  placeholder = tr('请选择', 'Select'),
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
  const activeIndexRef = useRef(-1);
  activeIndexRef.current = activeIndex;
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const valueRef = useRef(value);
  valueRef.current = value;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const selectedOption = useMemo(() => options.find(o => o.value === value), [options, value]);
  const displayLabel = selectedOption ? selectedOption.label : (value || placeholder);

  const updatePosition = useOverlayPosition({
    open,
    anchorRef: triggerRef,
    overlayRef: menuRef,
    align,
    menuWidth,
    offset: 6,
    padding: 8,
    // 菜单内部滚动不应触发重定位；外部 scroll/resize 由下方监听统一处理
    followViewport: false,
    beforeMeasure: () => {
      const trigger = triggerRef.current;
      const menu = menuRef.current;
      if (!trigger || !menu) return;
      const rect = trigger.getBoundingClientRect();
      const width = Math.min(window.innerWidth - 16, Math.max(menuWidth || 0, rect.width, 96));
      menu.style.width = `${width}px`;
    },
    onPosition: (next) => {
      setPos(prev => (prev && prev.left === next.left && prev.top === next.top && prev.width === next.width
        ? prev
        : { left: next.left, top: next.top, width: next.width }));
    },
  });

  // 打开时初始化键盘高亮项（仅在 open 从 false 变为 true 时初始化，避免父组件每次渲染传入新 options 数组导致键盘高亮被重置）
  useEffect(() => {
    if (!open) return;
    const opts = optionsRef.current;
    const idx = opts.findIndex(o => o.value === valueRef.current && !o.disabled);
    const initial = idx >= 0 ? idx : opts.findIndex(o => !o.disabled);
    activeIndexRef.current = initial;
    setActiveIndex(initial);
  }, [open]);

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
      const opts = optionsRef.current;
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
          if (opts.length === 0) return -1;
          let next = prev;
          for (let i = 0; i < opts.length; i++) {
            next = (next + dir + opts.length) % opts.length;
            if (!opts[next]?.disabled) break;
          }
          activeIndexRef.current = next;
          return next;
        });
        return;
      }
      if (e.key === 'Enter') {
        const cur = activeIndexRef.current;
        if (cur >= 0 && opts[cur] && !opts[cur].disabled) {
          e.preventDefault();
          e.stopPropagation();
          onChangeRef.current(opts[cur].value);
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
  }, [open, updatePosition]);

  // 键盘移动时滚动到可见
  useEffect(() => {
    if (!open || activeIndex < 0 || !listRef.current) return;
    const el = listRef.current.querySelector<HTMLElement>(`[data-opt-index="${activeIndex}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [open, activeIndex]);

  const onTriggerKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      const opts = optionsRef.current;
      const idx = opts.findIndex(o => o.value === valueRef.current && !o.disabled);
      const initial = idx >= 0 ? idx : opts.findIndex(o => !o.disabled);
      activeIndexRef.current = initial;
      setActiveIndex(initial);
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
            {options.length === 0 && <div className={s.empty} data-ui={uiClassTokens([s], (s.empty))}>{tr('暂无选项', 'No options')}</div>}
          </div>
        </div>,
        document.body,
      )}
    </>
  );
};

export default NiceSelect;

import { uiClassTokens } from '../../utils/uiClassTokens'
import React, { useEffect, useId, useMemo, useRef, useState, useCallback } from 'react';
import { nextMenuIndex, canActivateMenuItem } from '../../utils/menuKeyboard';
import { useOverlayPosition } from '../../hooks/useOverlayPosition';
import s from '../../styles/components/context-menu.module.css';
import sInline from './ContextMenu.module.css';
import { tr } from '../../i18n/uiLang';

export interface ContextMenuItem {
  key: string;
  label: string;
  icon?: React.ReactNode;
  danger?: boolean;
  disabled?: boolean;
  divider?: boolean;
  shortcut?: string;
  onClick?: () => void;
}

interface ContextMenuProps {
  x: number;
  y: number;
  items: ContextMenuItem[];
  onClose: () => void;
}

const ContextMenu: React.FC<ContextMenuProps> = ({ x, y, items, onClose }) => {
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const [adjustedPos, setAdjustedPos] = useState({ x, y });
  const [focusedIdx, setFocusedIdx] = useState(-1);

  const nonDividerItems = useMemo(() => items.filter(i => !i.divider), [items]);
  // 用 ref 保存最新状态，避免每次方向键高亮都卸载重挂 document 级监听
  const focusedIdxRef = useRef(focusedIdx);
  focusedIdxRef.current = focusedIdx;
  const itemsRef = useRef(nonDividerItems);
  itemsRef.current = nonDividerItems;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useOverlayPosition({
    open: true,
    overlayRef: menuRef,
    anchorPoint: { x, y },
    padding: 8,
    followViewport: false,
    onPosition: (pos) => setAdjustedPos({ x: pos.left, y: pos.top }),
  });

  useEffect(() => {
    // 容器取得焦点后 aria-activedescendant 才能被读屏正确播报
    menuRef.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    const handleClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onCloseRef.current();
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      const list = itemsRef.current;
      if (e.key === 'Escape') { onCloseRef.current(); return; }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const dir = e.key === 'ArrowDown' ? 1 : -1;
        setFocusedIdx(prev => nextMenuIndex(dir, prev, list));
      } else if (e.key === 'Enter') {
        const idx = focusedIdxRef.current;
        if (canActivateMenuItem(idx, list)) {
          e.preventDefault();
          list[idx].onClick?.();
          onCloseRef.current();
        }
      }
    };
    // 延后一拍挂载，避开打开菜单的那次 contextmenu 事件；监听只随组件生命周期挂一次
    const timer = setTimeout(() => {
      document.addEventListener('mousedown', handleClick);
      document.addEventListener('keydown', handleKeyDown);
    }, 0);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('mousedown', handleClick);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  let itemIdx = 0;

  return (
    <div
      ref={menuRef} data-context-menu
      role="menu"
      tabIndex={-1}
      aria-label={tr('上下文菜单', 'Context menu')}
      aria-activedescendant={focusedIdx >= 0 ? `${menuId}-item-${focusedIdx}` : undefined}
      className={`${s.menu} ui-menu`}
      style={{ left: adjustedPos.x, top: adjustedPos.y }}
     data-ui={uiClassTokens([s, sInline], (`${s.menu} ui-menu`))}>
      {items.map((item) => {
        const isDivider = item.divider;
        const currentIdx = isDivider ? -1 : itemIdx++;
        const isFocused = currentIdx === focusedIdx;
        return (
          <React.Fragment key={item.key}>
            {isDivider && <div className={`${s.divider} ui-menu__divider`}  data-ui={uiClassTokens([s, sInline], (`${s.divider} ui-menu__divider`))}/>}
            {!isDivider && (
              <div
                id={`${menuId}-item-${currentIdx}`}
                role="menuitem"
                aria-disabled={item.disabled || undefined}
                onClick={() => {
                  if (!item.disabled) {
                    item.onClick?.();
                    onClose();
                  }
                }}
                onMouseEnter={() => setFocusedIdx(currentIdx)}
                className={`${s.item} ui-menu__item ${item.danger ? `${s.itemDanger} ui-menu__item--danger` : ''} ${item.disabled ? `${s.itemDisabled} ui-menu__item--disabled` : ''} ${isFocused ? `${s.itemFocused} ui-menu__item--focused` : ''}`}
               data-ui={uiClassTokens([s, sInline], (`${s.item} ui-menu__item ${item.danger ? `${s.itemDanger} ui-menu__item--danger` : ''} ${item.disabled ? `${s.itemDisabled} ui-menu__item--disabled` : ''} ${isFocused ? `${s.itemFocused} ui-menu__item--focused` : ''}`))}>
                {item.icon && <span className={s.itemIcon} data-ui={uiClassTokens([s, sInline], (s.itemIcon))}>{item.icon}</span>}
                <span className={sInline.c1} data-ui={uiClassTokens([s, sInline], (sInline.c1))}>{item.label}</span>
                {item.shortcut && <kbd className={`${`${s.itemShortcut} ui-menu__shortcut`} ${sInline.c2}`}  data-ui={uiClassTokens([s, sInline], (`${`${s.itemShortcut} ui-menu__shortcut`} ${sInline.c2}`))}>{item.shortcut}</kbd>}
              </div>
            )}
          </React.Fragment>
        );
      })}
    </div>
  );
};

export function useContextMenu() {
  const [menuState, setMenuState] = useState<{
    visible: boolean;
    x: number;
    y: number;
    items: ContextMenuItem[];
  }>({ visible: false, x: 0, y: 0, items: [] });

  const showMenu = useCallback((e: React.MouseEvent, items: ContextMenuItem[]) => {
    e.preventDefault();
    e.stopPropagation();
    setMenuState({ visible: true, x: e.clientX, y: e.clientY, items });
  }, []);

  const hideMenu = useCallback(() => {
    setMenuState(prev => ({ ...prev, visible: false }));
  }, []);

  const MenuComponent = useCallback(() => {
    if (!menuState.visible) return null;
    return <ContextMenu x={menuState.x} y={menuState.y} items={menuState.items} onClose={hideMenu} />;
  }, [menuState, hideMenu]);

  return { showMenu, MenuComponent };
}

export default ContextMenu;

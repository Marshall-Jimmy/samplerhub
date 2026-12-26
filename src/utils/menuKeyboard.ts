/**
 * 菜单键盘导航纯逻辑（内部使用，供 ContextMenu 与单测共用）
 */
export interface MenuItemLike {
  disabled?: boolean;
}

/** 按方向跳过 disabled 项；到达边界时保持原高亮，不循环 */
export function nextMenuIndex(direction: 1 | -1, current: number, items: MenuItemLike[]): number {
  let next = current + direction;
  while (next >= 0 && next < items.length) {
    if (!items[next]?.disabled) return next;
    next += direction;
  }
  return current;
}

/** Enter 只触发未禁用的高亮项 */
export function canActivateMenuItem(index: number, items: MenuItemLike[]): boolean {
  return index >= 0 && index < items.length && !items[index]?.disabled;
}

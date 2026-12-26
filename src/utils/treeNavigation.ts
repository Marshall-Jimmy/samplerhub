/**
 * 分类树 roving tabindex 与方向键导航纯逻辑（内部使用，供 CategoryTree 与单测共用）
 */
export interface TreeNodeMeta {
  parentId: string | null;
  hasChildren: boolean;
  expanded: boolean;
}

/** 容器内只允许一个 tabIndex=0（活动项），其余为 -1；活动项不在可见列表时回退首项 */
export function getRovingTabIndex(id: string, activeId: string | null, orderedIds: string[]): 0 | -1 {
  if (orderedIds.length === 0) return -1;
  const effective = activeId && orderedIds.includes(activeId) ? activeId : orderedIds[0];
  return id === effective ? 0 : -1;
}

export interface TreeNavigationResult {
  focusId?: string;
  toggleId?: string;
  setExpanded?: { id: string; expanded: boolean };
}

/**
 * 计算 tree 的方向键语义：
 * - ArrowDown / ArrowUp：在可见节点间移动（Home / End 到首尾）
 * - ArrowRight：未展开则展开，已展开则进入第一个子节点
 * - ArrowLeft：已展开则折叠，否则回到父节点
 */
export function computeTreeNavigation(
  key: string,
  currentId: string | null,
  orderedIds: string[],
  meta: Record<string, TreeNodeMeta>,
  childIds: Record<string, string[]>,
): TreeNavigationResult {
  if (orderedIds.length === 0) return {};
  const idx = currentId ? orderedIds.indexOf(currentId) : -1;
  const current = meta[currentId || ''];

  switch (key) {
    case 'ArrowDown':
      return { focusId: orderedIds[idx < 0 ? 0 : Math.min(orderedIds.length - 1, idx + 1)] };
    case 'ArrowUp':
      return { focusId: orderedIds[idx < 0 ? 0 : Math.max(0, idx - 1)] };
    case 'Home':
      return { focusId: orderedIds[0] };
    case 'End':
      return { focusId: orderedIds[orderedIds.length - 1] };
    case 'ArrowRight':
      if (!current || !current.hasChildren) return {};
      if (!current.expanded) return { setExpanded: { id: currentId!, expanded: true } };
      {
        const firstChild = (childIds[currentId!] || [])[0];
        if (firstChild && orderedIds.includes(firstChild)) return { focusId: firstChild };
      }
      return {};
    case 'ArrowLeft':
      if (!current) return {};
      if (current.hasChildren && current.expanded) return { setExpanded: { id: currentId!, expanded: false } };
      if (current.parentId && orderedIds.includes(current.parentId)) return { focusId: current.parentId };
      return {};
    default:
      return {};
  }
}

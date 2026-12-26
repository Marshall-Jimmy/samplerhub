/**
 * 键盘/读屏语义守护：纯导航逻辑 + 组件契约静态断言
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { nextMenuIndex, canActivateMenuItem } from '../../src/utils/menuKeyboard';
import { getRovingTabIndex, computeTreeNavigation, type TreeNodeMeta } from '../../src/utils/treeNavigation';

const root = path.resolve(__dirname, '..', '..');
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('menuKeyboard', () => {
  const items = [{}, { disabled: true }, {}, { disabled: true }, {}];

  it('ArrowDown / ArrowUp 跳过 disabled 项且到达边界不循环', () => {
    expect(nextMenuIndex(1, -1, items)).toBe(0);
    expect(nextMenuIndex(1, 0, items)).toBe(2);
    expect(nextMenuIndex(1, 2, items)).toBe(4);
    expect(nextMenuIndex(1, 4, items)).toBe(4);
    expect(nextMenuIndex(-1, 4, items)).toBe(2);
    expect(nextMenuIndex(-1, 2, items)).toBe(0);
    expect(nextMenuIndex(-1, 0, items)).toBe(0);
  });

  it('Enter 只触发未禁用的高亮项', () => {
    expect(canActivateMenuItem(-1, items)).toBe(false);
    expect(canActivateMenuItem(1, items)).toBe(false);
    expect(canActivateMenuItem(2, items)).toBe(true);
    expect(canActivateMenuItem(99, items)).toBe(false);
  });
});

describe('treeNavigation (roving tabindex)', () => {
  const ordered = ['cat-1', 'cat-1a', 'cat-2', 'folder:a'];
  const meta: Record<string, TreeNodeMeta> = {
    'cat-1': { parentId: null, hasChildren: true, expanded: true },
    'cat-1a': { parentId: 'cat-1', hasChildren: false, expanded: false },
    'cat-2': { parentId: null, hasChildren: true, expanded: false },
    'folder:a': { parentId: null, hasChildren: false, expanded: false },
  };
  const childIds = { 'cat-1': ['cat-1a'], 'cat-2': [] };

  it('容器内始终只有一个 tabIndex=0，活动项失效时回退首项', () => {
    expect(ordered.filter(id => getRovingTabIndex(id, 'cat-1a', ordered) === 0)).toEqual(['cat-1a']);
    expect(ordered.filter(id => getRovingTabIndex(id, null, ordered) === 0)).toEqual(['cat-1']);
    expect(ordered.filter(id => getRovingTabIndex(id, 'gone', ordered) === 0)).toEqual(['cat-1']);
  });

  it('ArrowDown / ArrowUp / Home / End 在可见节点间移动', () => {
    expect(computeTreeNavigation('ArrowDown', 'cat-1', ordered, meta, childIds).focusId).toBe('cat-1a');
    expect(computeTreeNavigation('ArrowUp', 'cat-2', ordered, meta, childIds).focusId).toBe('cat-1a');
    expect(computeTreeNavigation('Home', 'folder:a', ordered, meta, childIds).focusId).toBe('cat-1');
    expect(computeTreeNavigation('End', 'cat-1', ordered, meta, childIds).focusId).toBe('folder:a');
    expect(computeTreeNavigation('ArrowDown', 'folder:a', ordered, meta, childIds).focusId).toBe('folder:a');
  });

  it('ArrowRight 展开或进入子节点，ArrowLeft 折叠或返回父节点', () => {
    expect(computeTreeNavigation('ArrowRight', 'cat-2', ordered, meta, childIds).setExpanded).toEqual({ id: 'cat-2', expanded: true });
    expect(computeTreeNavigation('ArrowRight', 'cat-1', ordered, meta, childIds).focusId).toBe('cat-1a');
    expect(computeTreeNavigation('ArrowLeft', 'cat-1', ordered, meta, childIds).setExpanded).toEqual({ id: 'cat-1', expanded: false });
    expect(computeTreeNavigation('ArrowLeft', 'cat-1a', ordered, meta, childIds).focusId).toBe('cat-1');
  });
});

describe('组件 ARIA 契约', () => {
  it('ContextMenu 具备 menu/menuitem/aria-activedescendant/aria-disabled，且监听只挂载一次', () => {
    const src = read('src/components/common/ContextMenu.tsx');
    expect(src).toContain('role="menu"');
    expect(src).toContain('role="menuitem"');
    expect(src).toContain('aria-activedescendant=');
    expect(src).toContain('aria-disabled=');
    expect(src).toContain('}, []);');
    expect(src).not.toMatch(/\[onClose,\s*focusedIdx/);
  });

  it('CategoryTree 使用 roving tabindex 与容器级键盘导航', () => {
    const src = read('src/components/CategoryTree.tsx');
    expect(src).toContain('role="tree"');
    expect(src).toContain('role="treeitem"');
    expect(src).toContain('getRovingTabIndex(');
    expect(src).toContain('onKeyDown={handleTreeKeyDown}');
    expect(src.match(/tabIndex=\{getRovingTabIndex\(/g)?.length).toBe(2);
    expect(src).not.toMatch(/data-tree-select[\s\S]{0,600}tabIndex=\{0\}/);
  });
});

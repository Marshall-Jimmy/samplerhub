import { uiClassTokens } from '../utils/uiClassTokens'
import React, { useState, useCallback, useRef, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { tr } from '../i18n/uiLang';
import { ipcClient } from '../services/ipcClient';
import { useLibraryStore } from '../stores/libraryStore';
import { useShallow } from 'zustand/react/shallow';
import {
  CaretRightOutlined,
  FolderOutlined,
  FolderOpenOutlined,
} from '@ant-design/icons';
import CategoryIcon from './common/CategoryIcon';
import { getCategoryColor } from '../utils/categoryColors';
import type { Category, FolderNode } from '@shared/types/sample.types';
import s from '../styles/components/category-tree.module.css';
import { gsap, motionEnabled } from '../utils/motion';
import { getRovingTabIndex, computeTreeNavigation, type TreeNodeMeta } from '../utils/treeNavigation';
import sInline from './CategoryTree.module.css';

interface CategoryNode {
  id: string;
  name: string;
  icon?: React.ReactNode;
  color?: string;
  count?: number;
  sampleCount?: number;
  children?: CategoryNode[];
  isSystem?: boolean;
  dbId?: number;
}

interface CategoryTreeProps {
  activeSection: string;
  onSectionChange: (key: string) => void;
}

function formatCountBadge(n: number): string {
  if (n >= 10000) return `${Math.round(n / 1000)}k`;
  if (n >= 1000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  return String(n);
}

const CategoryTree: React.FC<CategoryTreeProps> = ({ activeSection, onSectionChange }) => {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set(['cat-100']));
  const [categoriesCollapsed, setCategoriesCollapsed] = useState(false);
  const [filesCollapsed, setFilesCollapsed] = useState(false);
  const { setActiveCategory, setActiveFolder, setActiveSection, activeCategoryId, activeFolderPath } = useLibraryStore(useShallow(s => ({ setActiveCategory: s.setActiveCategory, setActiveFolder: s.setActiveFolder, setActiveSection: s.setActiveSection, activeCategoryId: s.activeCategoryId, activeFolderPath: s.activeFolderPath })));

  const { data: categories } = useQuery({
    queryKey: ['categories', 'v2'], // v2: 修复了 children 污染问题后强制刷新缓存
    queryFn: () => ipcClient.getCategories(),
    structuralSharing: false, // 防止缓存对象被意外污染
  });

  const [filesSectionExpanded, setFilesSectionExpanded] = useState(false);

  const { data: folderTree } = useQuery({
    queryKey: ['folderTree'],
    queryFn: () => ipcClient.getFolderTree(),
    enabled: filesSectionExpanded, // 只有展开文件面板时才加载
    staleTime: 10 * 60 * 1000, // 10 分钟内不重新请求
  });

  const dbCategoryNodes: CategoryNode[] = React.useMemo(() => {
    const cats = categories || [];
    // 构建 parent -> children 映射（不修改原始对象）
    const childrenMap = new Map<number, Category[]>();
    cats.forEach((cat: Category) => {
      if (cat.parentId !== null && cat.parentId !== undefined) {
        const siblings = childrenMap.get(cat.parentId) || [];
        siblings.push(cat);
        childrenMap.set(cat.parentId, siblings);
      }
    });
    
    // 构建节点
    const buildNode = (cat: Category): CategoryNode => {
      const color = getCategoryColor(cat.name);
      const childCats = childrenMap.get(cat.id) || [];
      // 先复制再排序，避免修改 childrenMap 中的原始数组
      const childNodes = [...childCats]
        .sort((a, b) => a.sortOrder - b.sortOrder)
        .map(buildNode);
      return {
        id: `cat-${cat.id}`,
        name: cat.name,
        icon: <CategoryIcon name={cat.name} size={14} stroke={1.65} color={color} />,
        color,
        isSystem: cat.isSystem,
        dbId: cat.id,
        sampleCount: cat.sampleCount,
        children: childNodes.length > 0 ? childNodes : undefined,
      };
    };
    
    // 只渲染顶层分类（parentId === null）
    return cats
      .filter((cat: Category) => cat.parentId === null || cat.parentId === undefined)
      .sort((a: Category, b: Category) => a.sortOrder - b.sortOrder)
      .map(buildNode);
  }, [categories]);

  const toggleExpand = useCallback((id: string) => {
    setExpandedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const setExpanded = useCallback((id: string, expanded: boolean) => {
    setExpandedIds(prev => {
      if (prev.has(id) === expanded) return prev;
      const next = new Set(prev);
      if (expanded) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  const handleNodeClick = useCallback((node: CategoryNode) => {
    if (node.dbId) {
      setActiveCategory(node.dbId);
    } else if (node.id === 'favorites') {
      setActiveSection('favorites');
    } else if (node.id === 'recent') {
      setActiveSection('recent');
    }
    onSectionChange(node.id);
  }, [setActiveCategory, setActiveSection, onSectionChange]);

  const handleFolderClick = useCallback((folderPath: string) => {
    setActiveFolder(folderPath);
    onSectionChange(`folder:${folderPath}`);
  }, [setActiveFolder, onSectionChange]);

  const treeRef = useRef<HTMLDivElement>(null);
  const [focusedNodeId, setFocusedNodeId] = useState<string | null>(null);

  // Keep sidebar counts fresh when background analysis / library changes reclassify samples.
  useEffect(() => {
    const unsubMeta = ipcClient.onMetadataJobComplete(() => {
      queryClient.invalidateQueries({ queryKey: ['categories'] });
      queryClient.invalidateQueries({ queryKey: ['samples'] });
    });
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsubLib = ipcClient.onLibraryChanged(() => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        queryClient.invalidateQueries({ queryKey: ['categories'] });
      }, 800);
    });
    return () => {
      if (typeof unsubMeta === 'function') unsubMeta();
      if (typeof unsubLib === 'function') unsubLib();
      if (timer) clearTimeout(timer);
    };
  }, [queryClient]);

  // Expand ancestors of the selected category so deep navigation stays visible.
  useEffect(() => {
    if (!activeCategoryId || !categories) return;
    const byId = new Map<number, Category>((categories as Category[]).map(c => [c.id, c]));
    const chain: string[] = [];
    let cur = byId.get(activeCategoryId);
    while (cur && cur.parentId !== null && cur.parentId !== undefined) {
      chain.push(`cat-${cur.parentId}`);
      cur = byId.get(cur.parentId);
    }
    if (chain.length > 0) {
      setExpandedIds(prev => {
        if (chain.every(id => prev.has(id))) return prev;
        const next = new Set(prev);
        chain.forEach(id => next.add(id));
        return next;
      });
    }
  }, [activeCategoryId, categories]);

  const allParentNodeIds = React.useMemo(
    () => dbCategoryNodes.filter(n => n.children && n.children.length > 0).map(n => n.id),
    [dbCategoryNodes],
  );
  const allExpanded = allParentNodeIds.length > 0 && allParentNodeIds.every(id => expandedIds.has(id));

  // Active nav item: indicator grows in and the row springs back like a physical pill
  useEffect(() => {
    const root = treeRef.current;
    if (!root || !motionEnabled()) return;
    const active = root.querySelector<HTMLElement>('[data-tree-active="true"]');
    if (!active) return;
    gsap.fromTo(active, { x: -5, scale: 0.975 }, { x: 0, scale: 1, duration: 0.34, ease: 'back.out(1.6)', clearProps: 'transform' });
    const indicator = active.querySelector<HTMLElement>('[data-active-indicator]');
    if (indicator) {
      gsap.fromTo(indicator, { scaleY: 0.2, opacity: 0 }, { scaleY: 1, opacity: 1, duration: 0.32, ease: 'power3.out', clearProps: 'transform,opacity' });
    }
  }, [activeSection, activeCategoryId]);

  const { visibleNodeIds, metaById } = React.useMemo(() => {
    const ids: string[] = [];
    const meta: Record<string, TreeNodeMeta> = {};
    if (!categoriesCollapsed) {
      const walkCats = (nodes: CategoryNode[], parentId: string | null) => {
        for (const n of nodes) {
          const hasChildren = !!(n.children && n.children.length > 0);
          const expanded = hasChildren && expandedIds.has(n.id);
          ids.push(n.id);
          meta[n.id] = { parentId, hasChildren, expanded };
          if (expanded) walkCats(n.children!, n.id);
        }
      };
      walkCats(dbCategoryNodes, null);
    }
    if (folderTree && !filesCollapsed) {
      const walkFolders = (nodes: FolderNode[], parentId: string | null) => {
        for (const n of nodes) {
          const id = `folder:${n.path}`;
          const hasChildren = !!(n.children && n.children.length > 0);
          const expanded = hasChildren && expandedIds.has(id);
          ids.push(id);
          meta[id] = { parentId, hasChildren, expanded };
          if (expanded) walkFolders(n.children, id);
        }
      };
      walkFolders(folderTree, null);
    }
    return { visibleNodeIds: ids, metaById: meta };
  }, [categoriesCollapsed, filesCollapsed, expandedIds, dbCategoryNodes, folderTree]);

  const focusTreeNode = useCallback((id: string) => {
    setFocusedNodeId(id);
    const escaped = id.replace(/["\\]/g, '\\$&');
    treeRef.current?.querySelector<HTMLElement>(`[data-tree-node-id="${escaped}"]`)?.focus();
  }, []);

  const handleTreeKeyDown = useCallback((e: React.KeyboardEvent<HTMLDivElement>) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>('[role="treeitem"]');
    const currentId = el?.dataset.treeNodeId || null;
    if (!currentId) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      el?.querySelector<HTMLElement>('[data-tree-select]')?.click();
      return;
    }
    const childIds: Record<string, string[]> = {};
    for (const id of visibleNodeIds) {
      const pid = metaById[id]?.parentId;
      if (pid) (childIds[pid] ||= []).push(id);
    }
    const result = computeTreeNavigation(e.key, currentId, visibleNodeIds, metaById, childIds);
    if (result.setExpanded) {
      e.preventDefault();
      setExpanded(result.setExpanded.id, result.setExpanded.expanded);
      setFocusedNodeId(currentId);
    } else if (result.focusId) {
      e.preventDefault();
      focusTreeNode(result.focusId);
    }
  }, [visibleNodeIds, metaById, setExpanded, focusTreeNode]);

  const renderNode = (node: CategoryNode, depth: number = 0) => {
    const isExpanded = expandedIds.has(node.id);
    const hasChildren = node.children && node.children.length > 0;
    const isActive = activeSection === 'category' && activeCategoryId !== null && node.dbId === activeCategoryId;

    return (
      <div
        key={node.id}
        role="treeitem"
        data-tree-node-id={node.id}
        data-tree-depth={depth}
        tabIndex={getRovingTabIndex(node.id, focusedNodeId, visibleNodeIds)}
        onFocus={() => setFocusedNodeId(node.id)}
        aria-expanded={hasChildren ? isExpanded : undefined}
        aria-selected={isActive}>
        <div
          data-tree-select
          onClick={() => {
            if (hasChildren) toggleExpand(node.id);
            handleNodeClick(node);
          }}
          data-tree-active={isActive ? 'true' : undefined}
          className={`${s.node} ${isActive ? s.nodeActive : ''}`}
          style={{ paddingLeft: `${12 + depth * 18}px`, '--node-color': node.color || 'var(--brand-accent)' } as React.CSSProperties}
         data-ui={uiClassTokens([s, sInline], (`${s.node} ${isActive ? s.nodeActive : ''}`))}>
          {isActive && (
            <div
              className={s.activeIndicator}
              data-active-indicator
              style={{ background: node.color || 'var(--brand-accent)' }}
             data-ui={uiClassTokens([s, sInline], (s.activeIndicator))}/>
          )}

          {hasChildren ? (
            <motion.span
              animate={{ rotate: isExpanded ? 90 : 0 }}
              transition={{ duration: 0.15 }}
              className={`${s.expandArrow} ${isExpanded ? s.expandArrowExpanded : ''}`}
            >
              <CaretRightOutlined />
            </motion.span>
          ) : (
            <span className={s.expandSpacer}  data-ui={uiClassTokens([s, sInline], (s.expandSpacer))}/>
          )}

          <span className={s.nodeIcon} style={{ color: node.color }} data-ui={uiClassTokens([s, sInline], (s.nodeIcon))}>
            {node.icon || (
              <span className={s.nodeDot} style={{ background: node.color }}  data-ui={uiClassTokens([s, sInline], (s.nodeDot))}/>
            )}
          </span>

          <span className={s.nodeName} data-ui={uiClassTokens([s, sInline], (s.nodeName))}>
            {node.name}
          </span>

          {node.sampleCount !== undefined && (
            <span className={s.nodeCount} title={`${node.name}: ${node.sampleCount} ${tr('个采样', 'samples')}`} data-ui={uiClassTokens([s, sInline], (s.nodeCount))}>
              {formatCountBadge(node.sampleCount)}
            </span>
          )}
        </div>

        <AnimatePresence>
          {hasChildren && isExpanded && (
            <motion.div
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: 'auto', opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ duration: 0.15 }}
              className={s.children}
            >
              {node.children!.map(child => renderNode(child, depth + 1))}
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    );
  };

  const renderFolderNode = (node: FolderNode, depth: number = 0) => {
    const nodeId = `folder:${node.path}`;
    const isExpanded = expandedIds.has(nodeId);
    const hasChildren = node.children && node.children.length > 0;
    const isActive = activeSection === 'folder' && activeFolderPath === node.path;

    return (
      <div
        key={nodeId}
        role="treeitem"
        data-tree-node-id={nodeId}
        data-tree-depth={depth}
        tabIndex={getRovingTabIndex(nodeId, focusedNodeId, visibleNodeIds)}
        onFocus={() => setFocusedNodeId(nodeId)}
        aria-expanded={hasChildren ? isExpanded : undefined}
        aria-selected={isActive}>
        <div
          data-tree-select
          onClick={(e) => {
            e.stopPropagation();
            if (hasChildren) toggleExpand(nodeId);
            handleFolderClick(node.path);
          }}
          data-tree-active={isActive ? 'true' : undefined}
          className={`${s.node} ${isActive ? s.nodeActive : ''}`}
          style={{ paddingLeft: `${12 + depth * 18}px`, '--node-color': '#F59E0B' } as React.CSSProperties}
         data-ui={uiClassTokens([s, sInline], (`${s.node} ${isActive ? s.nodeActive : ''}`))}>
          {isActive && (
            <div className={`${s.activeIndicator} ${sInline.c1}`} data-active-indicator   data-ui={uiClassTokens([s, sInline], (`${s.activeIndicator} ${sInline.c1}`))}/>
          )}

          {hasChildren ? (
            <motion.span
              animate={{ rotate: isExpanded ? 90 : 0 }}
              transition={{ duration: 0.15 }}
              className={`${s.expandArrow} ${isExpanded ? s.expandArrowExpanded : ''}`}
            >
              <CaretRightOutlined />
            </motion.span>
          ) : (
            <span className={s.expandSpacer}  data-ui={uiClassTokens([s, sInline], (s.expandSpacer))}/>
          )}

          <span className={`${s.nodeIcon} ${sInline.c2}`}  data-ui={uiClassTokens([s, sInline], (`${s.nodeIcon} ${sInline.c2}`))}>
            {isExpanded && hasChildren ? <FolderOpenOutlined className={sInline.c3} data-ui="c3" /> : <FolderOutlined className={sInline.c3} data-ui="c3" />}
          </span>

          <span className={s.nodeName} data-ui={uiClassTokens([s, sInline], (s.nodeName))}>
            {node.name}
          </span>

          <span className={s.nodeCount} title={`${node.name}: ${(node.sampleCount ?? 0).toLocaleString()} ${tr('个采样（含子文件夹）', 'samples (including subfolders)')}`} data-ui={uiClassTokens([s, sInline], (s.nodeCount))}>
            {(node.sampleCount ?? 0).toLocaleString()}
          </span>
        </div>

        <AnimatePresence>
          {hasChildren && isExpanded && (
            <motion.div
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: 'auto', opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ duration: 0.15 }}
              className={s.children}
            >
              {node.children.map(child => renderFolderNode(child, depth + 1))}
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    );
  };

  return (
    <div className={s.tree} role="tree" aria-label={tr('分类导航', 'Category navigation')} ref={treeRef} onKeyDown={handleTreeKeyDown} data-ui={uiClassTokens([s, sInline], (s.tree))}>
      {/* 分类组 - 可折叠 */}
      <div
        className={s.groupHeader}
        onClick={() => setCategoriesCollapsed(!categoriesCollapsed)}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setCategoriesCollapsed(!categoriesCollapsed); } }}
       data-ui={uiClassTokens([s, sInline], (s.groupHeader))}>
        <motion.span
          animate={{ rotate: categoriesCollapsed ? 0 : 90 }}
          transition={{ duration: 0.15 }}
          className={s.groupArrow}
        >
          <CaretRightOutlined />
        </motion.span>
        <span className={s.treeLabel} data-ui={uiClassTokens([s, sInline], (s.treeLabel))}>{t('sidebar.categories')}</span>
        <span
          role="button"
          tabIndex={-1}
          onClick={(e) => {
            e.stopPropagation();
            setExpandedIds(allExpanded ? new Set() : new Set(allParentNodeIds));
          }}
          onKeyDown={(e) => e.stopPropagation()}
          style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--text-tertiary)', cursor: 'pointer', padding: '0 2px' }}
          title={allExpanded ? tr('收起全部分类', 'Collapse all categories') : tr('展开全部分类', 'Expand all categories')}
        >
          {allExpanded ? tr('收起', 'Collapse') : tr('展开全部', 'Expand all')}
        </span>
      </div>

      <AnimatePresence>
        {!categoriesCollapsed && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.15 }}
            className={s.children}
          >
            {dbCategoryNodes.map(cat => renderNode(cat))}
          </motion.div>
        )}
      </AnimatePresence>

      {/* 文件组 - 可折叠，默认折叠，展开时才加载 folderTree */}
      <div
        className={s.groupHeader}
        onClick={() => {
          const next = !filesCollapsed;
          setFilesCollapsed(next);
          if (next === false) {
            setFilesSectionExpanded(true); // 展开时触发加载
          }
        }}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setFilesCollapsed(!filesCollapsed); } }}
       data-ui={uiClassTokens([s, sInline], (s.groupHeader))}>
        <motion.span
          animate={{ rotate: filesCollapsed ? 0 : 90 }}
          transition={{ duration: 0.15 }}
          className={s.groupArrow}
        >
          <CaretRightOutlined />
        </motion.span>
        <span className={s.treeLabel} data-ui={uiClassTokens([s, sInline], (s.treeLabel))}>{t('sidebar.files')}</span>
      </div>

      <AnimatePresence>
        {!filesCollapsed && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.15 }}
            className={s.children}
          >
            {folderTree ? (
              folderTree.map(node => renderFolderNode(node))
            ) : (
              <div className={sInline.c4} data-ui={uiClassTokens([s, sInline], (sInline.c4))}>
                {filesSectionExpanded ? t('common.loading', 'Loading...') : t('sidebar.clickToLoad', 'Click to load folders')}
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};

export default CategoryTree;

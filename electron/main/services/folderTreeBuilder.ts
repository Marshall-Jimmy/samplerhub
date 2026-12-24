/**
 * 文件夹树构建与子树采样计数（纯函数，便于单元测试）
 *
 * 计数口径与右侧列表的 folderPath 过滤完全一致：
 * 每个文件夹的 sampleCount = 该目录直属采样数 + 所有子孙目录采样数之和。
 */

export interface FolderTreeNode {
  path: string;          // 正斜杠规范路径，如 D:/Samples/Claps
  name: string;          // 目录名
  sampleCount: number;   // 子树总数
  children: FolderTreeNode[];
}

export function normalizeFolderPath(p: string): string {
  return String(p || '').replace(/\\/g, '/').replace(/\/+/g, '/').replace(/\/+$/, '');
}

/** 判断是否为盘符根（如 D: 或 /）——盘符根不单独作为节点展示 */
function isDriveRoot(p: string): boolean {
  return /^[A-Za-z]:$/.test(p) || p === '';
}

export function buildFolderTree(
  rows: Array<{ file_path: string }>,
  watchedPathsRaw: string[],
  collator: Intl.Collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }),
): FolderTreeNode[] {
  const watchedPaths = watchedPathsRaw
    .map(normalizeFolderPath)
    .filter(Boolean)
    .filter((p, i, arr) => arr.indexOf(p) === i)
    .sort((a, b) => a.localeCompare(b));

  // 1. 统计每个目录直属的采样文件数
  const directCount = new Map<string, number>();
  for (const r of rows) {
    const p = normalizeFolderPath(r.file_path);
    const slash = p.lastIndexOf('/');
    if (slash <= 0) continue;
    const dir = p.slice(0, slash);
    if (isDriveRoot(dir)) continue;
    directCount.set(dir, (directCount.get(dir) || 0) + 1);
  }

  // 2. 先收集“所有含采样目录 + 它们的全部祖先目录”的完整闭集，保证祖先链绝不缺失
  const allDirs = new Set<string>();
  for (const dir of directCount.keys()) {
    let cur: string = dir;
    while (cur && !isDriveRoot(cur)) {
      allDirs.add(cur);
      const slash = cur.lastIndexOf('/');
      if (slash <= 0) break;
      cur = cur.slice(0, slash);
    }
  }

  // 3. 一次性为完整闭集创建节点
  const nodes = new Map<string, FolderTreeNode>();
  for (const dirPath of allDirs) {
    const slash = dirPath.lastIndexOf('/');
    const name = slash >= 0 ? (dirPath.slice(slash + 1) || dirPath) : dirPath;
    nodes.set(dirPath, { path: dirPath, name, sampleCount: 0, children: [] });
  }

  // 4. 统一挂载父子关系（此时所有祖先都已存在于 nodes，绝不断链）
  const topLevelCandidates: FolderTreeNode[] = [];
  for (const node of nodes.values()) {
    const slash = node.path.lastIndexOf('/');
    const parentPath = slash > 0 ? node.path.slice(0, slash) : '';
    const parent = nodes.get(parentPath);
    if (parent && parent !== node) {
      parent.children.push(node);
    } else {
      topLevelCandidates.push(node);
    }
  }

  // 5. 自底向上递归计算子树总数（记忆集确保每个节点只计算一次）
  const computed = new Set<string>();
  const computeCounts = (node: FolderTreeNode): number => {
    if (computed.has(node.path)) return node.sampleCount;
    let total = directCount.get(node.path) || 0;
    for (const child of node.children) total += computeCounts(child);
    node.sampleCount = total;
    computed.add(node.path);
    return total;
  };
  for (const root of topLevelCandidates) computeCounts(root);

  // 6. 子文件夹按名称自然排序
  for (const node of nodes.values()) {
    if (node.children.length > 1) node.children.sort((a, b) => collator.compare(a.name, b.name));
  }

  // 7. 组装顶层：优先按 watched_folders 监控根挂载；确保每个顶层节点及其全部后代计数均已算好
  const tree: FolderTreeNode[] = [];
  if (watchedPaths.length > 0) {
    const directChildrenOf = (wp: string): FolderTreeNode[] => {
      const list: FolderTreeNode[] = [];
      for (const node of nodes.values()) {
        const slash = node.path.lastIndexOf('/');
        const parentPath = slash > 0 ? node.path.slice(0, slash) : '';
        if (parentPath === wp) list.push(node);
      }
      return list.sort((a, b) => collator.compare(a.name, b.name));
    };

    for (const wp of watchedPaths) {
      const existing = nodes.get(wp);
      if (existing) {
        computeCounts(existing);
        tree.push(existing);
      } else {
        // 监控根本身没有直属文件（不在 nodes 中），但它的子目录节点存在：手动包装根并真实计算总数
        const children = directChildrenOf(wp).filter(c => c.path.startsWith(wp + '/'));
        if (children.length > 0) {
          const rootNode: FolderTreeNode = {
            path: wp,
            name: wp.split('/').pop() || wp,
            sampleCount: 0,
            children,
          };
          // 递归计算整棵包装子树的总数（不依赖 computed 缓存跳过未算过的子节点）
          const sumTree = (n: FolderTreeNode): number => {
            n.sampleCount = (directCount.get(n.path) || 0) + n.children.reduce((s, c) => s + sumTree(c), 0);
            computed.add(n.path);
            return n.sampleCount;
          };
          sumTree(rootNode);
          tree.push(rootNode);
        }
      }
    }
  } else {
    topLevelCandidates.sort((a, b) => collator.compare(a.name, b.name));
    tree.push(...topLevelCandidates);
  }

  return tree;
}

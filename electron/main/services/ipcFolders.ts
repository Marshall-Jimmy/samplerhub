import { ipcMain, dialog, BrowserWindow } from 'electron';
import { IPC_CHANNELS } from '../../../shared/types/ipc.types';
import type { IpcContext } from './ipcTypes';
import { watchedFolders, samples } from '../../../drizzle/schema';
import { eq, sql, desc } from 'drizzle-orm';
import { scanFolder, abortScan } from './fileScanner';
import { startWatching, stopWatching } from './fileWatcher';
import { reclassifySamplesSync, classifySampleByIdSync } from './classifier';
import { getSqlite } from './database';
import { detectSilence } from './waveformGenerator';
import { validatePath, validatePositiveInt } from './ipcValidation';

export function registerFoldersHandlers(ctx: IpcContext): void {
  const { db, sqlite } = ctx;

  // 添加监控文件夹
  ipcMain.handle(IPC_CHANNELS.ADD_WATCHED_FOLDER, async (_event, data: { path: string }) => {
    try {
      const folderPath = validatePath(data?.path, 'folder path');
      await db.insert(watchedFolders).values({ path: folderPath }).onConflictDoNothing();
      startWatching(folderPath);
      return { success: true };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // 获取监控文件夹
  ipcMain.handle(IPC_CHANNELS.GET_WATCHED_FOLDERS, async () => {
    try {
      const result = await db.select().from(watchedFolders);
      return { success: true, data: result };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // 移除监控文件夹
  ipcMain.handle(IPC_CHANNELS.REMOVE_WATCHED_FOLDER, async (_event, data: { path: string }) => {
    try {
      const folderPath = validatePath(data?.path, 'folder path');
      stopWatching(folderPath);
      await db.delete(watchedFolders).where(eq(watchedFolders.path, folderPath));
      return { success: true };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // 获取文件夹树结构（按采样所在目录构建）
  // O(n)：旧实现每个节点都要遍历全部路径做前缀匹配，且每次调用都重建整棵树，
  // 万级采样库上会阻塞主进程。这里一次遍历建索引，再按父路径直接挂载。
  // 文件夹树缓存：按样本总数 / 最大 id / 监听目录签名失效，重复调用 O(1)
  let folderTreeCache: { sig: string; data: unknown } | null = null;
  const treeCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

  ipcMain.handle(IPC_CHANNELS.GET_FOLDER_TREE, async () => {
    try {
      const countRow = sqlite.prepare('SELECT COUNT(*) AS c, COALESCE(MAX(id), 0) AS m FROM samples').get() as { c: number; m: number };
      const watchedRows = sqlite.prepare('SELECT path, is_active FROM watched_folders ORDER BY path').all() as Array<{ path: string; is_active: number }>;
      const watchedPaths = watchedRows.filter((w) => w.is_active !== 0).map((w) => String(w.path).replace(/\\/g, '/').replace(/\/+$/, ''));
      const sig = `${countRow.c}:${countRow.m}:${watchedPaths.join('|')}`;
      if (folderTreeCache && folderTreeCache.sig === sig) {
        return { success: true, data: folderTreeCache.data };
      }

      type FolderNode = { path: string; name: string; sampleCount: number; children: FolderNode[] };
      const rows = sqlite.prepare('SELECT file_path FROM samples').all() as Array<{ file_path: string }>;

      // 1. Count direct samples per parent directory (forward-slash normalized keys).
      const directCount = new Map<string, number>();
      for (const r of rows) {
        const p = r.file_path.includes('\\') ? r.file_path.replace(/\\/g, '/') : r.file_path;
        const slash = p.lastIndexOf('/');
        if (slash <= 0) continue;
        const dir = p.slice(0, slash);
        directCount.set(dir, (directCount.get(dir) || 0) + 1);
      }

      // 2. Build nodes only for directories that contain samples or their ancestors.
      const nodes = new Map<string, FolderNode>();
      const ensureNode = (dirPath: string): FolderNode => {
        const existing = nodes.get(dirPath);
        if (existing) return existing;
        const slash = dirPath.lastIndexOf('/');
        const node: FolderNode = {
          path: dirPath,
          name: slash >= 0 ? (dirPath.slice(slash + 1) || dirPath) : dirPath,
          sampleCount: 0,
          children: [],
        };
        nodes.set(dirPath, node);
        return node;
      };
      // Pre-create nodes for all dirs with samples, then link to parent chain.
      for (const dirPath of directCount.keys()) ensureNode(dirPath);

      // Link children bottom-up: walk unique sorted dir paths (longest first).
      const sortedDirs = Array.from(nodes.keys()).sort((a, b) => b.length - a.length);
      for (const dirPath of sortedDirs) {
        const slash = dirPath.lastIndexOf('/');
        if (slash <= 0) continue;
        const parentPath = dirPath.slice(0, slash);
        const parentNode = ensureNode(parentPath);
        parentNode.children.push(nodes.get(dirPath)!);
      }

      // 3. Bottom-up sampleCount = direct samples + sum of children sampleCount.
      const computeCounts = (node: FolderNode): number => {
        let total = directCount.get(node.path) || 0;
        for (const child of node.children) total += computeCounts(child);
        node.sampleCount = total;
        return total;
      };
      const rootsFromNodes: FolderNode[] = [];
      for (const dirPath of sortedDirs) {
        const slash = dirPath.lastIndexOf('/');
        const parentPath = slash > 0 ? dirPath.slice(0, slash) : '';
        if (!parentPath || !nodes.has(parentPath)) rootsFromNodes.push(nodes.get(dirPath)!);
      }
      for (const r of rootsFromNodes) computeCounts(r);

      for (const node of nodes.values()) {
        if (node.children.length > 1) node.children.sort((a, b) => treeCollator.compare(a.name, b.name));
      }

      // 4. Assemble top-level nodes under watched roots (same behavior as before).
      const tree: FolderNode[] = [];
      if (watchedPaths.length > 0) {
        const childMap = new Map<string, FolderNode[]>();
        for (const node of nodes.values()) {
          const slash = node.path.lastIndexOf('/');
          if (slash <= 0) continue;
          const parent = node.path.slice(0, slash);
          const list = childMap.get(parent);
          if (list) list.push(node);
          else childMap.set(parent, [node]);
        }
        for (const wp of watchedPaths) {
          const existing = nodes.get(wp);
          if (existing) {
            tree.push(existing);
          } else {
            const children = childMap.get(wp) ?? [];
            if (children.length > 0) {
              tree.push({ path: wp, name: wp.split('/').pop() || wp, sampleCount: 0, children });
            }
          }
        }
      } else {
        rootsFromNodes.sort((a, b) => treeCollator.compare(a.name, b.name));
        tree.push(...rootsFromNodes);
      }

      folderTreeCache = { sig, data: tree };
      return { success: true, data: tree };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // 扫描进度事件
  ipcMain.on(IPC_CHANNELS.SCAN_PROGRESS, (_event, progress) => {
    const windows = BrowserWindow.getAllWindows();
    windows.forEach((win: Electron.BrowserWindow) => {
      win.webContents.send(IPC_CHANNELS.SCAN_PROGRESS, progress);
    });
  });

  // 扫描指定文件夹
  ipcMain.handle(IPC_CHANNELS.SCAN_FOLDER, async (_event, data: { folderPath: string }) => {
    try {
      const folderPath = validatePath(data?.folderPath, 'folder path');
      const result = await scanFolder(folderPath, (progress) => {
        const windows = BrowserWindow.getAllWindows();
        windows.forEach((w: Electron.BrowserWindow) => {
          if (!w.isDestroyed()) {
            w.webContents.send(IPC_CHANNELS.SCAN_PROGRESS, {
              ...progress,
              folderPath: folderPath,
            });
          }
        });
      });
      return { success: true, data: result };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // 开始扫描（打开文件夹对话框 / 指定目录，支持多目录并发扫描）
  ipcMain.handle(IPC_CHANNELS.START_SCAN, async (_event, data?: { folderPath?: string | null }) => {
    try {
      let filePaths: string[];
      if (data?.folderPath) {
        filePaths = [data.folderPath];
      } else {
        const win = BrowserWindow.getFocusedWindow();
        const result = await dialog.showOpenDialog(win!, {
          properties: ['openDirectory', 'multiSelections'],
          title: '选择采样文件夹（可多选）',
        });
        if (result.canceled || result.filePaths.length === 0) {
          return { success: true, data: null };
        }
        filePaths = result.filePaths;
      }

      // Register watched folders up-front and start native watchers (1 handle each).
      for (const folderPath of filePaths) {
        await db.insert(watchedFolders).values({ path: folderPath }).onConflictDoNothing();
        startWatching(folderPath);
      }

      const results = await Promise.all(filePaths.map(async (folderPath) => {
        try {
          return await scanFolder(folderPath, (progress) => {
            const windows = BrowserWindow.getAllWindows();
            windows.forEach((w: Electron.BrowserWindow) => {
              if (!w.isDestroyed()) {
                w.webContents.send(IPC_CHANNELS.SCAN_PROGRESS, { ...progress, folderPath });
              }
            });
          });
        } catch (err) {
          console.warn(`[Scan] Scan failed for ${folderPath}:`, (err as Error).message);
          return { added: 0, updated: 0, deleted: 0 };
        }
      }));

      let totalAdded = 0, totalUpdated = 0, totalDeleted = 0;
      for (const r of results) {
        totalAdded += r.added;
        totalUpdated += r.updated;
        totalDeleted += r.deleted;
      }
      return { success: true, data: { folderPath: filePaths.join('; '), added: totalAdded, updated: totalUpdated, deleted: totalDeleted } };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // 取消扫描
  ipcMain.handle(IPC_CHANNELS.STOP_SCAN, async () => {
    abortScan();
    return { success: true };
  });

  // 打开文件夹对话框
  ipcMain.handle(IPC_CHANNELS.DIALOG_OPEN_FOLDER, async () => {
    try {
      const win = BrowserWindow.getFocusedWindow();
      const result = await dialog.showOpenDialog(win!, {
        properties: ['openDirectory'],
        title: '选择采样文件夹',
      });
      if (result.canceled) return { success: true, data: null };
      return { success: true, data: result.filePaths[0] };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // 多文件夹选择对话框
  ipcMain.handle(IPC_CHANNELS.DIALOG_OPEN_FOLDERS, async () => {
    try {
      const win = BrowserWindow.getFocusedWindow();
      const result = await dialog.showOpenDialog(win!, {
        properties: ['openDirectory', 'multiSelections'],
        title: '选择采样文件夹（可多选）',
      });
      if (result.canceled) return { success: true, data: null };
      return { success: true, data: result.filePaths };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // 分类单个采样（用户显式触发：忽略锁定标记并更新该条）
  ipcMain.handle(IPC_CHANNELS.CLASSIFY_SAMPLE, async (_event, data: { sampleId: number }) => {
    try {
      const categoryId = classifySampleByIdSync(getSqlite(), Number(data?.sampleId));
      return { success: true, data: categoryId };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // 分类所有采样（重跑所有未手动锁定分类的样本；之前只查 category_id IS NULL 导致永远返回 0）
  ipcMain.handle(IPC_CHANNELS.CLASSIFY_ALL, async () => {
    try {
      const stats = reclassifySamplesSync(getSqlite(), { respectLocked: true });
      return { success: true, data: stats.updated };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // ===== 使用统计 =====
  ipcMain.handle(IPC_CHANNELS.RECORD_PLAY, async (_event, data: { sampleId: number }) => {
    try {
      const now = Math.floor(Date.now() / 1000);
      sqlite.prepare(`
        INSERT INTO usage_stats (sample_id, play_count, last_played_at, first_played_at)
        VALUES (?, 1, ?, ?)
        ON CONFLICT(sample_id) DO UPDATE SET
          play_count = play_count + 1,
          last_played_at = ?
      `).run(data.sampleId, now, now, now);
      return { success: true };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  ipcMain.handle(IPC_CHANNELS.GET_USAGE_STATS, async () => {
    try {
      const totalPlays = sqlite.prepare('SELECT SUM(play_count) as total FROM usage_stats').get() as { total: number | null };
      const uniqueSamples = sqlite.prepare('SELECT COUNT(*) as count FROM usage_stats WHERE play_count > 0').get() as { count: number };
      const avgPlays = sqlite.prepare('SELECT AVG(play_count) as avg FROM usage_stats WHERE play_count > 0').get() as { avg: number | null };
      const neverPlayed = sqlite.prepare('SELECT COUNT(*) as count FROM samples WHERE id NOT IN (SELECT sample_id FROM usage_stats)').get() as { count: number };
      return {
        success: true,
        data: {
          totalPlays: totalPlays.total || 0,
          uniqueSamples: uniqueSamples.count,
          avgPlays: Math.round((avgPlays.avg || 0) * 10) / 10,
          neverPlayed: neverPlayed.count,
        },
      };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  ipcMain.handle(IPC_CHANNELS.GET_MOST_PLAYED, async (_event, data: { limit?: number }) => {
    try {
      const limit = data.limit || 20;
      const rows = sqlite.prepare(`
        SELECT s.*, u.play_count, u.last_played_at, c.name as category_name
        FROM usage_stats u
        JOIN samples s ON u.sample_id = s.id
        LEFT JOIN categories c ON s.category_id = c.id
        ORDER BY u.play_count DESC
        LIMIT ?
      `).all(limit);
      return { success: true, data: rows };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  ipcMain.handle(IPC_CHANNELS.GET_LEAST_PLAYED, async (_event, data: { limit?: number }) => {
    try {
      const limit = data.limit || 20;
      const rows = sqlite.prepare(`
        SELECT s.*, COALESCE(u.play_count, 0) as play_count, u.last_played_at, c.name as category_name
        FROM samples s
        LEFT JOIN usage_stats u ON u.sample_id = s.id
        LEFT JOIN categories c ON s.category_id = c.id
        ORDER BY COALESCE(u.play_count, 0) ASC, s.file_name ASC
        LIMIT ?
      `).all(limit);
      return { success: true, data: rows };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // ===== 空白检测 =====
  ipcMain.handle(IPC_CHANNELS.DETECT_SILENCE, async (_event, data: { filePath: string; threshold?: number }) => {
    try {
      const result = detectSilence(data.filePath, data.threshold);
      if (!result) return { success: false, error: 'Cannot detect silence for this format' };
      return { success: true, data: result };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });
}

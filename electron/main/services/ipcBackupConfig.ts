import { ipcMain, dialog, BrowserWindow } from 'electron';
import { IPC_CHANNELS } from '../../../shared/types/ipc.types';
import type { IpcContext } from './ipcTypes';
import fs from 'node:fs';
import { createBackup, restoreBackup, listBackups } from './backupService';
import { scheduleDatabaseRestart } from './database';

export function registerBackupConfigHandlers(_ctx: IpcContext): void {
  // ===== 备份/恢复 =====

  ipcMain.handle(IPC_CHANNELS.BACKUP_CREATE, async () => {
    try {
      const result = await createBackup();
      if (!result.success) {
        return { success: false, error: result.error ?? 'Backup failed' };
      }
      return { success: true, data: result };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  ipcMain.handle(IPC_CHANNELS.BACKUP_RESTORE, async (_event, data: { fileName: string }) => {
    try {
      const result = await restoreBackup(data?.fileName ?? '');
      if (result.requiresRestart) {
        // 先让 invoke 响应有机会返回，再退出并重启。旧 handler 捕获的连接
        // 已关闭，因此不能在当前进程继续提供数据库操作。
        scheduleDatabaseRestart();
      }
      if (!result.success) {
        return { success: false, error: result.error ?? 'Restore failed' };
      }
      return { success: true, data: result };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  ipcMain.handle(IPC_CHANNELS.BACKUP_LIST, async () => {
    try {
      const backups = listBackups();
      return { success: true, data: backups };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // ===== 配置导入/导出 =====
  // 快照由渲染进程从真实的 localStorage 持久化层采集/回写（见 src/utils/configPort.ts），
  // 主进程只负责弹系统文件对话框并读写用户选中的 JSON 文件。
  const MAX_CONFIG_FILE_BYTES = 5 * 1024 * 1024;

  ipcMain.handle(IPC_CHANNELS.CONFIG_EXPORT, async (_event, payload: { data?: unknown }) => {
    try {
      const data = payload?.data;
      if (!data || typeof data !== 'object') {
        return { success: false, error: 'No configuration data to export' };
      }
      let text: string;
      try {
        text = JSON.stringify(data, null, 2);
      } catch {
        return { success: false, error: 'Configuration data is not serializable' };
      }
      if (Buffer.byteLength(text, 'utf8') > MAX_CONFIG_FILE_BYTES) {
        return { success: false, error: 'Configuration export exceeds the 5 MB limit' };
      }

      const saveResult = await dialog.showSaveDialog(BrowserWindow.getFocusedWindow()!, {
        title: '导出配置',
        defaultPath: `samplerhub-config-${Date.now()}.json`,
        filters: [{ name: 'JSON 配置', extensions: ['json'] }],
      });
      if (saveResult.canceled || !saveResult.filePath) {
        return { success: true, data: null };
      }

      fs.writeFileSync(saveResult.filePath, text, 'utf-8');
      const configs = (data as { configs?: Record<string, unknown> }).configs;
      return {
        success: true,
        data: {
          path: saveResult.filePath,
          count: configs && typeof configs === 'object' ? Object.keys(configs).length : 0,
        },
      };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  ipcMain.handle(IPC_CHANNELS.CONFIG_IMPORT, async () => {
    try {
      const openResult = await dialog.showOpenDialog(BrowserWindow.getFocusedWindow()!, {
        title: '导入配置',
        properties: ['openFile'],
        filters: [{ name: 'JSON 配置', extensions: ['json'] }],
      });
      if (openResult.canceled || openResult.filePaths.length === 0) {
        return { success: true, data: null };
      }

      const filePath = openResult.filePaths[0];
      const stat = fs.statSync(filePath);
      if (!stat.isFile() || stat.size > MAX_CONFIG_FILE_BYTES) {
        return { success: false, error: '配置文件名无效或超过 5 MB 上限' };
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
      } catch {
        return { success: false, error: '配置文件不是合法的 JSON' };
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { success: false, error: 'Invalid config format' };
      }
      const configs = (parsed as { configs?: unknown }).configs;
      if (!configs || typeof configs !== 'object' || Array.isArray(configs)) {
        return { success: false, error: 'Invalid config format' };
      }

      // 校验通过后交给渲染进程按白名单键回写 localStorage（这里不再直接改用户数据目录）
      return { success: true, data: { data: parsed } };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });
}

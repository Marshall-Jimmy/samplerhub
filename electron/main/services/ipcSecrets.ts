import { app, ipcMain, safeStorage } from 'electron';
import path from 'node:path';
import { IPC_CHANNELS } from '../../../shared/types/ipc.types';
import { SecretStore } from './secretStore';

/**
 * 机密存取 IPC：渲染层不再把 API Key 明文写进 localStorage / 导出配置。
 * 主进程用 safeStorage（Windows DPAPI / macOS Keychain / Linux libsecret）加密后落盘到
 * userData/secrets.json；系统加密不可用时仅保留内存态（本次会话有效），不写明文。
 */
const ALLOWED_SECRET_KEYS = new Set(['ai.apiKey', 'online.freesoundApiKey', 'online.pixabayApiKey']);
const MAX_SECRET_LENGTH = 512;

let store: SecretStore | null = null;

function getStore(): SecretStore {
  if (!store) {
    store = new SecretStore(path.join(app.getPath('userData'), 'secrets.json'), {
      isAvailable: () => {
        try { return safeStorage.isEncryptionAvailable(); } catch { return false; }
      },
      encrypt: (plain) => safeStorage.encryptString(plain),
      decrypt: (payload) => safeStorage.decryptString(payload),
    });
  }
  return store;
}

function normalizeKey(raw: unknown): string | null {
  return typeof raw === 'string' && ALLOWED_SECRET_KEYS.has(raw) ? raw : null;
}

export function registerSecretsHandlers(): void {
  ipcMain.handle(IPC_CHANNELS.SECRET_GET, (_event, data: { key?: unknown } | undefined) => {
    try {
      const key = normalizeKey(data?.key);
      if (!key) return { success: false, error: 'Unknown secret key' };
      return { success: true, data: { value: getStore().get(key) } };
    } catch (err) {
      return { success: false, error: (err as Error).message };
    }
  });

  ipcMain.handle(IPC_CHANNELS.SECRET_SET, (_event, data: { key?: unknown; value?: unknown } | undefined) => {
    try {
      const key = normalizeKey(data?.key);
      if (!key) return { success: false, error: 'Unknown secret key' };
      if (typeof data?.value !== 'string' || data.value.length > MAX_SECRET_LENGTH) {
        return { success: false, error: 'Invalid secret value' };
      }
      const value = data.value.trim();
      if (!value) {
        getStore().delete(key);
        return { success: true, data: { persisted: true } };
      }
      const result = getStore().set(key, value);
      return { success: true, data: { persisted: result.persisted } };
    } catch (err) {
      return { success: false, error: (err as Error).message };
    }
  });

  ipcMain.handle(IPC_CHANNELS.SECRET_DELETE, (_event, data: { key?: unknown } | undefined) => {
    try {
      const key = normalizeKey(data?.key);
      if (!key) return { success: false, error: 'Unknown secret key' };
      getStore().delete(key);
      return { success: true, data: { deleted: true } };
    } catch (err) {
      return { success: false, error: (err as Error).message };
    }
  });
}

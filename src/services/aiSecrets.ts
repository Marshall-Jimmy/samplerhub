import { logger } from '../utils/logger';
import { ipcClient } from './ipcClient';
import { useSettingsStore, takeLegacyAiApiKey, AI_API_KEY_SECRET } from '../stores/settingsStore';

/**
 * 启动时调用一次：
 * 1) 旧版本把 API Key 明文存在 localStorage（samplerhub-settings）。这里取出旧 Key 写回 store，
 *    走 setAiConfig 存进主进程 safeStorage 加密存储，并触发一次持久化，用不含 Key 的快照覆盖旧 localStorage。
 * 2) 正常路径下从主进程加密存储读取 Key，回填到内存态的 aiConfig.apiKey（永不进入 localStorage / 配置导出）。
 */
export async function hydrateAiSecrets(): Promise<void> {
  try {
    const legacy = takeLegacyAiApiKey();
    if (legacy) {
      useSettingsStore.getState().setAiConfig({ apiKey: legacy });
      return;
    }
    const value = await ipcClient.secretGet(AI_API_KEY_SECRET);
    if (value) {
      useSettingsStore.setState((st) => ({ aiConfig: { ...st.aiConfig, apiKey: value } }));
    }
  } catch (err) {
    logger.warn('[aiSecrets] 读取加密存储的 AI Key 失败:', err);
  }
}

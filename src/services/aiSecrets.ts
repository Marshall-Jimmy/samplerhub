import { logger } from '../utils/logger';
import { ipcClient } from './ipcClient';
import {
  useSettingsStore,
  takeLegacyAiApiKey,
  takeLegacyOnlineApiKeys,
  AI_API_KEY_SECRET,
  FREESOUND_API_KEY_SECRET,
  PIXABAY_API_KEY_SECRET,
} from '../stores/settingsStore';

/**
 * 启动时调用一次：
 * 1) 旧版本把 AI / Freesound / Pixabay API Key 明文存在 localStorage（samplerhub-settings）。
 *    这里取出旧 Key 写回 store，走 setter 存进主进程 safeStorage 加密存储，并触发一次持久化，
 *    用不含任何 Key 的快照覆盖旧 localStorage。
 * 2) 正常路径下从主进程加密存储读取各类 Key，回填到内存态（永不进入 localStorage / 配置导出）。
 */
export async function hydrateAiSecrets(): Promise<void> {
  try {
    const legacyAi = takeLegacyAiApiKey();
    if (legacyAi) {
      useSettingsStore.getState().setAiConfig({ apiKey: legacyAi });
    } else {
      const value = await ipcClient.secretGet(AI_API_KEY_SECRET);
      if (value) {
        useSettingsStore.setState((st) => ({ aiConfig: { ...st.aiConfig, apiKey: value } }));
      }
    }

    const legacyOnline = takeLegacyOnlineApiKeys();
    if (legacyOnline.freesound) {
      useSettingsStore.getState().setFreesoundApiKey(legacyOnline.freesound);
    } else {
      const fsKey = await ipcClient.secretGet(FREESOUND_API_KEY_SECRET);
      if (fsKey) {
        useSettingsStore.setState({ freesoundApiKey: fsKey });
      }
    }

    if (legacyOnline.pixabay) {
      useSettingsStore.getState().setPixabayApiKey(legacyOnline.pixabay);
    } else {
      const pxKey = await ipcClient.secretGet(PIXABAY_API_KEY_SECRET);
      if (pxKey) {
        useSettingsStore.setState({ pixabayApiKey: pxKey });
      }
    }
  } catch (err) {
    logger.warn('[aiSecrets] 读取加密存储的 API Key 失败:', err);
  }
}

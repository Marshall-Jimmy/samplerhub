/**
 * 在线采样试听与下载共享桥接：
 * - Stack 正在播放且开启“同步试听”时，试听自动走 Stacks 引擎（对齐 BPM/拍点/调性）
 * - 否则回退到应用标准 Howler 在线试听（完全保持原有行为）
 */
import { feedback } from '../../utils/feedback';
import { tr } from '../../i18n/uiLang';
import { ipcClient } from '../ipcClient';
import { usePlayerStore } from '../../stores/playerStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { stacksEngine } from './stacksEngine';
import { useStacksStore, type AddLayerResult } from './stacksStore';
import type { OnlineSampleItem } from './stackTypes';
import { isCompatibleLoopForStack } from './stackTheory';

let syncedPreviewEnabled = true;
export function setStacksSyncedPreviewEnabled(v: boolean): void {
  syncedPreviewEnabled = v;
  if (!v) stacksEngine.stopSyncedPreview();
}
export function getStacksSyncedPreviewEnabled(): boolean {
  return syncedPreviewEnabled;
}

export async function previewOnlineSampleStandard(sample: OnlineSampleItem): Promise<void> {
  const store = usePlayerStore.getState();
  if (store.currentOnlineKey === sample.id && !stacksEngine.isPlaying()) {
    if (store.isPlaying) store.pause(); else store.resume();
    return;
  }
  const { previewUrl } = await ipcClient.onlineCachePreview(sample.previewUrl, sample.source, sample.name);
  usePlayerStore.getState().playExternal({
    key: sample.id,
    url: previewUrl,
    fileName: sample.name,
    source: sample.source,
  });
}

/** 返回 'synced'（随 Stack 同步播放）或 'normal'（标准播放器） */
export async function previewOnlineSampleSmart(sample: OnlineSampleItem): Promise<'synced' | 'normal'> {
  if (stacksEngine.isPlaying() && syncedPreviewEnabled) {
    try {
      const ok = await stacksEngine.playSyncedPreview(sample);
      if (ok) return 'synced';
    } catch (err) {
      feedback.toast.warning(tr('同步试听失败（{{msg}}），已改用普通试听', 'Synced preview failed ({{msg}}) — using normal preview').replace('{{msg}}', (err as Error).message));
    }
  }
  await previewOnlineSampleStandard(sample);
  return 'normal';
}

export function isOnlineSampleNormallyPlaying(sampleId: string, currentOnlineKey: string | null, isPlaying: boolean): boolean {
  return currentOnlineKey === sampleId && isPlaying;
}

export function addOnlineSampleToStacks(sample: OnlineSampleItem, roleHint?: import('../aiMusicAdvisor').GroupRole): AddLayerResult {
  if (stacksEngine.isPlaying()) {
    const compat = isCompatibleLoopForStack(sample, stacksEngine.getSnapshot().bpm);
    if (!compat.ok) {
      feedback.toast.info(tr('当前 Stack 播放中：仅兼容的 Loop 可一键加入', 'Stack is playing: only compatible loops can be added in one click'), { description: compat.reason });
      return { ok: false, reason: 'incompatible' };
    }
  }
  const res = useStacksStore.getState().addSampleLayer(sample, roleHint);
  if (res.ok) {
    stacksEngine.stopSyncedPreview();

  } else if (res.reason === 'full') {
    feedback.toast.warning(tr('Stacks 最多叠 8 层，请先删掉一层再加', 'Stacks holds up to 8 layers — remove one before adding another'));
  } else if (res.reason === 'duplicate') {
    feedback.toast.info(tr('这层已经在当前 Stack 里了', 'This layer is already in the current Stack'));
  }
  return res;
}

export function requestOpenStacksPage(): void {
  window.dispatchEvent(new CustomEvent('samplerhub:open-stacks'));
}

export async function downloadOnlineSampleWithToast(sample: OnlineSampleItem): Promise<boolean> {
  const st = useSettingsStore.getState();
  const rawUrl = sample.downloadUrl || sample.previewUrl;
  if (!rawUrl) {
    feedback.toast.warning(tr('该采样没有可下载地址', 'This sample has no downloadable URL'));
    return false;
  }
  const base = sample.name.replace(/[<>:"/\\|?*]/g, '_').slice(0, 80);
  const hasExt = /\.(wav|mp3|ogg|flac|aiff?|m4a)$/i.test(base);
  const ext = sample.source === 'splice' ? '.wav' : hasExt ? '' : '.mp3';
  const fileName = hasExt && sample.source !== 'splice' ? base : `${base.replace(/\.[a-z0-9]+$/i, '')}${ext}`;
  const headers: Record<string, string> = {};
  if (sample.source === 'freesound' && st.freesoundApiKey) {
    headers.Authorization = `Token ${st.freesoundApiKey}`;
  }
  try {
    const result = await ipcClient.onlineDownload(
      rawUrl,
      fileName,
      headers,
      st.onlineDownloadFolder || undefined,
      sample.source,
    );
    feedback.toast.success(tr('采样已下载并导入曲库', 'Sample downloaded and imported into library'), { description: result.path, duration: 5000 });
    return true;
  } catch (err) {
    const msg = (err as Error)?.message || tr('下载失败', 'Download failed');
    if (msg.includes('文件已存在')) feedback.toast.info(tr('该采样已在下载目录中存在', 'This sample already exists in the download folder'));
    else feedback.toast.error(msg);
    return false;
  }
}

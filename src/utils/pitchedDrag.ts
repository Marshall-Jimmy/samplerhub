/**
 * Unified drag routing when samples have active pitch-shift settings.
 * Ensures native dragstart fires synchronously using pre-staged WAV tokens.
 */
import type { Sample } from '@shared/types/sample.types';
import { tr } from '../i18n/uiLang';
import { ipcClient } from '../services/ipcClient';
import { usePitchStore } from '../stores/pitchStore';
import {
  type PitchDragDescriptor,
  getPitchedDragToken,
  preparePitchedDragToken,
} from '../services/pitchService';
import { getOnlineDragToken } from './onlineDrag';
import { feedback } from './feedback';

export function buildLocalPitchDescriptor(sample: Pick<Sample, 'id' | 'filePath' | 'fileName' | 'key'>, effectiveKey?: string | null): PitchDragDescriptor {
  const pk = 'local:' + sample.id;
  const custom = usePitchStore.getState().customSourceKeys[pk];
  return {
    pitchTargetKey: pk,
    sourceCacheKey: sample.filePath,
    originalFileName: sample.fileName,
    sourceKey: effectiveKey !== undefined ? effectiveKey : (custom || sample.key || null),
    fetchBytes: () => ipcClient.getAudioBuffer(sample.filePath),
  };
}

export function buildOnlinePitchDescriptor(sample: { id: string; name: string; previewUrl: string; source?: string; extras?: Record<string, string> }, _urlOverride?: string): PitchDragDescriptor {
  const pk = 'online:' + sample.id;
  const custom = usePitchStore.getState().customSourceKeys[pk];
  return {
    pitchTargetKey: pk,
    sourceCacheKey: 'online-preview:' + sample.previewUrl,
    originalFileName: sample.name.toLowerCase().endsWith('.wav') || sample.name.toLowerCase().endsWith('.mp3') ? sample.name : sample.name + '.wav',
    sourceKey: custom || sample.extras?.key || null,
    fetchBytes: async () => {
      const { previewUrl: cachedPath } = await ipcClient.onlineCachePreview(sample.previewUrl, sample.source || 'splice', sample.name);
      return ipcClient.getAudioBuffer(cachedPath);
    },
  };
}

export function getLocalSamplePitch(sample: { id: number }): number {
  return usePitchStore.getState().pitches['local:' + sample.id] || 0;
}

export function getOnlineSamplePitch(id: string): number {
  return usePitchStore.getState().pitches['online:' + id] || 0;
}

/**
 * Starts a native OS drag for a batch of local samples.
 * - Samples with pitch=0 are dragged from their original file paths.
 * - Samples with pitch!=0 are dragged from their pre-staged transposed WAVs (tokens).
 * If any pitched sample has its WAV token ready, we route the whole batch through token staging
 * (original file paths are registered too so mixed batches stay 100% consistent).
 */
export function startSmartLocalDrag(samples: Array<Pick<Sample, 'id' | 'filePath' | 'fileName' | 'key'>>): void {
  if (!samples.length) return;
  const pitched = samples.filter(s => getLocalSamplePitch(s) !== 0);
  if (pitched.length === 0) {
    ipcClient.startSampleDrag(samples.map(s => s.id));
    return;
  }

  // For each pitched sample check token availability synchronously
  const tokens: Array<string | null> = samples.map(s => {
    const semis = getLocalSamplePitch(s);
    if (semis === 0) return '__ORIGINAL__' as unknown as string;
    return getPitchedDragToken(buildLocalPitchDescriptor(s), semis);
  });

  if (tokens.every(t => t && t !== '__ORIGINAL__')) {
    ipcClient.startPreparedDragTokens(tokens as string[]);
    return;
  }

  // Kick background preparation for missing pitched items and notify user
  void Promise.all(pitched.map(s => preparePitchedDragToken(buildLocalPitchDescriptor(s), getLocalSamplePitch(s))));

  // Fallback: if there is a single sample and its token isn't ready yet, try starting native path drag
  // only when it has zero pitch; otherwise prompt user to drag again in a moment.
  feedback.toast.info(tr('变调音频正在后台导出 WAV，请 1 秒后再次拖动到 DAW', 'Pitched audio WAV is exporting in the background — drag to your DAW again in 1 second'));
}

export function startSmartOnlineDrag(
  sample: { id: string; name: string; previewUrl: string; extras?: Record<string, string> },
  getOriginalTokenFallback: () => string | null,
  urlForPlayback?: string,
): void {
  const semis = getOnlineSamplePitch(sample.id);
  if (semis !== 0) {
    const desc = buildOnlinePitchDescriptor(sample, urlForPlayback);
    const token = getPitchedDragToken(desc, semis);
    if (token) {
      ipcClient.startPreparedDrag(token);
      return;
    }
    void preparePitchedDragToken(desc, semis).then(() => {
      feedback.toast.info(tr('变调音频已准备好，请再拖一次即可导入 DAW', 'Pitched audio is ready — drag once more to import into your DAW'));
    });
    feedback.toast.info(tr('正在导出变调后的 WAV，请 1 秒后再次拖动', 'Exporting pitched WAV — drag again in 1 second'));
    return;
  }

  const token = getOriginalTokenFallback() || getOnlineDragToken(sample.id);
  if (token) {
    ipcClient.startPreparedDrag(token);
  }
}

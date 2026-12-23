/**
 * Shared online drag-to-DAW preparation cache.
 *
 * `drag:start-prepared` must fire synchronously inside `dragstart`, so the local WAV/MP3
 * file must already exist before the drag starts. This helper caches main-issued tokens
 * per online sample and dedupes concurrent prepare requests (hover, pointerdown, preview,
 * background prefetch).
 */
import { ipcClient } from '../services/ipcClient';

export interface OnlineDragSourceMeta {
  id: string;
  name: string;
  previewUrl: string;
  downloadUrl?: string;
  source: string;
}

const tokenByKey = new Map<string, string>();
const metaByKey = new Map<string, OnlineDragSourceMeta>();
const headersByKey = new Map<string, Record<string, string>>();
const inflight = new Map<string, Promise<string | null>>();

export function getOnlineDragToken(key: string): string | null {
  return tokenByKey.get(key) ?? null;
}

export function getOnlineDragMeta(key: string): OnlineDragSourceMeta | undefined {
  return metaByKey.get(key);
}

export function registerOnlineDragMeta(meta: OnlineDragSourceMeta, headers?: Record<string, string>): void {
  metaByKey.set(meta.id, meta);
  if (headers) headersByKey.set(meta.id, headers);
}

export function prepareOnlineDrag(meta: OnlineDragSourceMeta, headers?: Record<string, string>): Promise<string | null> {
  registerOnlineDragMeta(meta, headers);
  const existing = tokenByKey.get(meta.id);
  if (existing) return Promise.resolve(existing);
  const running = inflight.get(meta.id);
  if (running) return running;

  const url = meta.downloadUrl || meta.previewUrl;
  if (!url) return Promise.resolve(null);

  const p = ipcClient.onlinePrepareDrag({
    url,
    previewUrl: meta.previewUrl,
    downloadUrl: meta.downloadUrl,
    fileName: meta.name,
    source: meta.source,
    headers: headersByKey.get(meta.id),
  })
    .then(res => {
      if (res?.token) {
        tokenByKey.set(meta.id, res.token);
        return res.token;
      }
      return null;
    })
    .catch(() => null)
    .finally(() => {
      inflight.delete(meta.id);
    });

  inflight.set(meta.id, p);
  return p;
}

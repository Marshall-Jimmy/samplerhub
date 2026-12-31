/**
 * Splicerr native direct channel (1:1 protocol port of Robert-K/splicerr, MIT).
 *
 * Replaces the third-party splice.mahui.site middleman with Splicerr's native pipeline:
 *  - Direct anonymous GraphQL: POST https://surfaces-graphql.splice.com/graphql
 *    (Origin/Referer: https://splice.com, NO top-level operationName, NO token/account)
 *  - Full Splicerr filters: 8 AssetSortType sorts, ASC/DESC order, random_seed, loop/oneshot,
 *    key + chord_type, min/max BPM, tag_ids (UUIDs) and tag_summary aggregation.
 *  - Preview MP3 descramble: 28-byte header ("sp" + LE dataSize + 18-byte XOR block),
 *    two XOR passes [0, dataSize) and [2*dataSize, 3*dataSize).
 *  - Waveform: S3 waveform blob (gzip/zlib/raw JSON) -> peak-downsampled 256 points.
 *  - Download/export: Splicerr's saveSample pipeline — descrambled MP3 -> Rust mp3-wav
 *    (strip 1105-sample LAME/decoder delay, snap loops to BPM beats, 16-bit PCM WAV).
 *
 * Consent gating is enforced at the IPC layer AND defensively in every public entry point
 * of this module so no code path can bypass the agreement.
 */

import { app, net } from 'electron';
import { tr } from '../utils/i18n';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createHash } from 'node:crypto';
import { hasAcceptedChannelAgreement } from './onlineChannelAgreements';
import { isRustCoreAvailable, rustConvertMp3ToWav } from './rustCore';
import { storePreviewInCache, type OnlineSample, type SearchResult } from './onlineSampleApi';
import { SPLICE_SAMPLES_SEARCH_QUERY, SPLICE_SOUNDS_AUTOCOMPLETE_QUERY } from './splicerrGraphql';

const GRAPHQL_ENDPOINT = 'https://surfaces-graphql.splice.com/graphql';

interface GqlAssetFile { asset_file_type_slug?: string; url?: string }
interface GqlAsset {
  uuid?: string;
  name?: string;
  files?: GqlAssetFile[];
  bpm?: number;
  key?: string;
  chord_type?: string;
  duration?: number;
  asset_category_slug?: string;
  parents?: { items?: Array<{ name?: string; files?: GqlAssetFile[] }> };
  tags?: Array<{ label?: string }>;
}
interface GqlSuggestion { autocompleteTerm?: string; autocompleteUuid?: string }
interface GqlResponse {
  data?: {
    assetsSearch?: {
      items?: GqlAsset[];
      response_metadata?: { records?: number };
      pagination_metadata?: { currentPage?: number; totalPages?: number };
      tag_summary?: TagSummaryEntry[];
    };
    soundsSearchSuggestions?: { results?: GqlSuggestion[]; autocompleteUuid?: string };
  };
  errors?: Array<{ message?: string }>;
}
type WaveformPayload = number[] | { data?: unknown };
const GRAPHQL_HEADERS: Record<string, string> = {
  'Content-Type': 'application/json',
  'Accept': 'application/json',
  'Origin': 'https://splice.com',
  'Referer': 'https://splice.com/',
};

export const SPLICE_ASSET_URL_PREFIX = 'splice-direct://asset/';
export const SPLICE_WAVE_URL_PREFIX = 'splice-direct://waveform/';

export const SPLICE_KEYS = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;
export const SPLICE_SORTS = ['popularity', 'random', 'relevance', 'recency', 'bpm', 'duration', 'key', 'name'] as const;
const ORDERED_SORTS = new Set(['bpm', 'duration', 'key', 'name']);

export function isSpliceDirectUrl(url: string): boolean {
  return typeof url === 'string' && url.startsWith('splice-direct://');
}

/** Same formatting as Splicerr's formatKey(): key.toUpperCase() + ' min' / ' maj'. */
export function formatSpliceKey(key?: string | null, chordType?: string | null): string {
  if (!key) return '';
  const root = String(key).toUpperCase();
  const chord = chordType ? ` ${String(chordType).substring(0, 3)}` : '';
  return `${root}${chord}`;
}

function assertAgreement(): void {
  if (!hasAcceptedChannelAgreement('splice')) {
    const err = new Error(tr('需要先同意《Splice 在线采样渠道使用协议》才能使用该渠道', 'Accept the Splice Online Channel Agreement before using this channel')) as Error & { code?: string };
    err.code = 'AGREEMENT_REQUIRED';
    throw err;
  }
}

// ===== In-memory asset metadata store (signed S3 URLs stay in main process, expire after ~6h) =====

interface SpliceDirectAsset {
  uuid: string;
  rawPath: string;
  fileName: string;
  packName: string;
  bpm: number | null;
  key: string | null;
  chordType: string | null;
  durationMs: number;
  category: string;
  previewS3Url: string;
  waveformS3Url: string;
  coverUrl: string;
  storedAt: number;
}

const assetStore = new Map<string, SpliceDirectAsset>();
const ASSET_STORE_MAX = 4000;

interface AssetMetaIndexEntry {
  uuid: string;
  rawPath: string;
  fileName: string;
  packName: string;
  bpm: number | null;
  key: string | null;
  chordType: string | null;
  durationMs: number;
  category: string;
  updatedAt: number;
}

let metaIndexLoaded = false;
const assetMetaIndex = new Map<string, AssetMetaIndexEntry>();
let persistTimer: ReturnType<typeof setTimeout> | null = null;

function indexFilePath(): string | null {
  try {
    const dp = splicePreviewDiskPath('__probe__');
    if (!dp) return null;
    return path.join(path.dirname(dp), 'asset-index.json');
  } catch { return null; }
}

function ensureMetaIndexLoaded(): void {
  if (metaIndexLoaded) return;
  metaIndexLoaded = true;
  try {
    const fp = indexFilePath();
    if (!fp || !fs.existsSync(fp)) return;
    const raw = JSON.parse(fs.readFileSync(fp, 'utf-8'));
    if (raw && typeof raw === 'object') {
      for (const [k, v] of Object.entries(raw as Record<string, AssetMetaIndexEntry>)) {
        if (v && typeof v.rawPath === 'string') assetMetaIndex.set(k, v);
      }
    }
  } catch { /* ignore corrupt index */ }
}

function schedulePersistIndex(): void {
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    try {
      const fp = indexFilePath();
      if (!fp) return;
      const entries = [...assetMetaIndex.entries()].slice(-2000);
      fs.writeFileSync(fp, JSON.stringify(Object.fromEntries(entries)));
    } catch { /* best effort */ }
  }, 2500);
}

function rememberMeta(a: SpliceDirectAsset): void {
  ensureMetaIndexLoaded();
  if (assetMetaIndex.has(a.uuid)) assetMetaIndex.delete(a.uuid);
  assetMetaIndex.set(a.uuid, {
    uuid: a.uuid,
    rawPath: a.rawPath,
    fileName: a.fileName,
    packName: a.packName,
    bpm: a.bpm,
    key: a.key,
    chordType: a.chordType,
    durationMs: a.durationMs,
    category: a.category,
    updatedAt: Date.now(),
  });
  while (assetMetaIndex.size > 2000) {
    const oldest = assetMetaIndex.keys().next().value as string | undefined;
    if (!oldest) break;
    assetMetaIndex.delete(oldest);
  }
  schedulePersistIndex();
}

function putAsset(a: SpliceDirectAsset): void {
  if (assetStore.has(a.uuid)) assetStore.delete(a.uuid);
  assetStore.set(a.uuid, a);
  while (assetStore.size > ASSET_STORE_MAX) {
    const oldest = assetStore.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    assetStore.delete(oldest);
  }
  rememberMeta(a);
}

function indexAssetToDirectAsset(entry: AssetMetaIndexEntry, previewS3Url = '', waveformS3Url = ''): SpliceDirectAsset {
  return {
    uuid: entry.uuid,
    rawPath: entry.rawPath,
    fileName: entry.fileName,
    packName: entry.packName,
    bpm: entry.bpm,
    key: entry.key,
    chordType: entry.chordType,
    durationMs: entry.durationMs,
    category: entry.category,
    previewS3Url,
    waveformS3Url,
    coverUrl: '',
    storedAt: Date.now(),
  };
}

/** 用文件名经公共 assetsSearch 回查精确 uuid，拿到新的签名预览 URL（重启/签名过期自愈核心） */
async function refreshAssetMetaByUuid(uuid: string, nameHint?: string, force = false): Promise<SpliceDirectAsset> {
  ensureMetaIndexLoaded();
  if (!force) {
    const cached = assetStore.get(uuid);
    if (cached && Date.now() - cached.storedAt < 5 * 60 * 60 * 1000) return cached;
  }
  const rawEntry = assetMetaIndex.get(uuid);
  const fullRaw = nameHint || rawEntry?.rawPath || assetStore.get(uuid)?.rawPath || rawEntry?.fileName || '';
  const rawFile = String(fullRaw).split('/').pop() || String(fullRaw);
  const baseName = rawFile.replace(/\.[a-z0-9]{2,4}$/i, '').trim();
  const queries = [
    baseName,
    baseName.split(/[_\s-]+/).filter(t => t.length >= 2).slice(0, 5).join(' '),
  ].filter(q => q.length >= 3);

  const findQuery = "query FindAsset($query: String, $random_seed: String) { assetsSearch(filter: {legacy: true, published: true, asset_type_slug: sample, query: $query}, pagination: {page: 1, limit: 30}, sort: {sort: relevance, order: DESC}) { items { ... on IAsset { uuid name files { asset_file_type_slug url } } ... on SampleAsset { bpm key duration asset_category_slug } } } }";

  for (const q of Array.from(new Set(queries))) {
    try {
      const json = await spliceGraphql(findQuery, { query: q, random_seed: randomSpliceSeed() }, 18_000);
      const items = (json?.data?.assetsSearch?.items || []).filter((x: GqlAsset) => x && x.uuid);
      const hit = items.find((x: GqlAsset) => String(x.uuid) === uuid)
        || (rawFile ? items.find((x: GqlAsset) => String(x.name) === rawFile || String(x.name).endsWith('/' + rawFile)) : undefined);
      if (hit) {
        const previewFile = (hit.files || []).find((f: GqlAssetFile) => f?.asset_file_type_slug === 'preview_mp3') || hit.files?.[0];
        const waveFile = (hit.files || []).find((f: GqlAssetFile) => f?.asset_file_type_slug === 'waveform');
        if (previewFile?.url) {
          const a: SpliceDirectAsset = {
            uuid,
            rawPath: String(hit.name || rawFile),
            fileName: String(hit.name || rawFile).split('/').pop() || `${uuid}.wav`,
            packName: assetMetaIndex.get(uuid)?.packName || assetStore.get(uuid)?.packName || '',
            bpm: typeof hit.bpm === 'number' ? hit.bpm : (assetMetaIndex.get(uuid)?.bpm ?? null),
            key: hit.key ? String(hit.key) : (assetMetaIndex.get(uuid)?.key ?? null),
            chordType: assetMetaIndex.get(uuid)?.chordType ?? null,
            durationMs: typeof hit.duration === 'number' ? hit.duration : (assetMetaIndex.get(uuid)?.durationMs ?? 0),
            category: String(hit.asset_category_slug || assetMetaIndex.get(uuid)?.category || ''),
            previewS3Url: String(previewFile.url),
            waveformS3Url: waveFile?.url ? String(waveFile.url) : '',
            coverUrl: '',
            storedAt: Date.now(),
          };
          putAsset(a);
          return a;
        }
      }
    } catch { /* try next query */ }
  }
  throw new Error(tr('无法刷新该 Splice 采样的试听链接（签名已过期或网络异常），可点重试或换层', 'Could not refresh the Splice preview link (expired signature or network error) — retry or swap the layer'));
}

async function resolveAssetForFetch(uuid: string, nameHint?: string): Promise<SpliceDirectAsset> {
  try {
    return getAssetByUuid(uuid);
  } catch {
    return refreshAssetMetaByUuid(uuid, nameHint, false);
  }
}

function getAssetByUuid(uuid: string): SpliceDirectAsset {
  const a = assetStore.get(uuid);
  if (!a) throw new Error(tr('该采样的直连链接已失效或不在当前会话中，请重新搜索后再试', 'This sample’s direct link expired or is not in the current session — search again'));
  if (Date.now() - a.storedAt > 5.5 * 60 * 60 * 1000) {
    assetStore.delete(uuid);
    throw new Error(tr('S3 签名链接已过期（有效期约 6 小时），请重新搜索后再试', 'S3 signed link expired (about 6 hours validity) — search again'));
  }
  return a;
}

function extractUuidFromDirectUrl(url: string): string {
  if (!isSpliceDirectUrl(url)) throw new Error('Invalid Splice direct URL');
  const rest = url.slice('splice-direct://'.length);
  const parts = rest.split('/').filter(Boolean); // ['asset'|'waveform', '<uuid>']
  const uuid = decodeURIComponent(parts[parts.length - 1] || '');
  if (!/^[A-Za-z0-9_-]{6,128}$/.test(uuid)) throw new Error('Malformed Splice asset id');
  return uuid;
}

function sanitizeSegment(s: string): string {
  const clean = (s || '').replace(/[^a-zA-Z0-9#_\-.一-鿿 ]/g, '_').trim().replace(/^\.+/, '');
  return clean.slice(0, 80) || 'sample';
}

/** Splicerr randomSeed(): Math.floor(Math.random() * Number.MAX_SAFE_INTEGER).toString() */
export function randomSpliceSeed(): string {
  return Math.floor(Math.random() * Number.MAX_SAFE_INTEGER).toString();
}

// ===== GraphQL transport (mirrors Splicerr's Rust reqwest command semantics) =====

async function spliceGraphql(query: string, variables: Record<string, unknown>, timeoutMs = 20_000): Promise<GqlResponse> {
  // NEVER send a top-level operationName — Cloudflare challenges it.
  const body = JSON.stringify({ query, variables });

  let lastErr: Error | null = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await new Promise(r => setTimeout(r, 700 * attempt));
    let response: Response;
    try {
      response = await net.fetch(GRAPHQL_ENDPOINT, {
        method: 'POST',
        headers: GRAPHQL_HEADERS,
        body,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      lastErr = new Error(tr(`Splice 直连网络错误：${(err as Error).message}`, `Splice direct network error: ${(err as Error).message}`));
      continue;
    }

    const challenged = response.headers.get('cf-mitigated') === 'challenge';
    const text = await response.text();
    if (challenged) {
      lastErr = new Error(tr('Splice 接口触发 Cloudflare 安全校验，请稍后重试', 'Splice API triggered a Cloudflare security check — retry later'));
      await new Promise(r => setTimeout(r, 1500));
      continue;
    }
    if (response.status >= 500) {
      lastErr = new Error(tr(`Splice 接口暂时繁忙 (HTTP ${response.status})`, `Splice API is temporarily busy (HTTP ${response.status})`));
      continue;
    }
    if (!response.ok) {
      throw new Error(`Splice GraphQL HTTP ${response.status}: ${text.slice(0, 200)}`);
    }

    let json: GqlResponse;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error(tr('Splice GraphQL 返回了非 JSON 响应', 'Splice GraphQL returned a non-JSON response'));
    }
    if (!json.data && Array.isArray(json.errors) && json.errors.length > 0) {
      throw new Error(json.errors.map((e: { message?: string }) => e?.message || 'GraphQL error').join('; '));
    }
    return json;
  }
  throw lastErr ?? new Error(tr('Splice GraphQL 请求失败', 'Splice GraphQL request failed'));
}

// ===== Search =====

export interface SpliceDirectSearchOptions {
  page?: number;
  pageSize?: number;
  sort?: string;
  order?: 'ASC' | 'DESC';
  type?: '' | 'loop' | 'oneshot';
  tagIds?: string[];
  key?: string;
  chordType?: '' | 'major' | 'minor';
  minBpm?: number;
  maxBpm?: number;
  randomSeed?: string;
}

interface TagSummaryEntry {
  count?: number;
  tag?: { uuid?: string; label?: string };
}

export async function searchSpliceDirect(query: string, options: SpliceDirectSearchOptions = {}): Promise<SearchResult> {
  assertAgreement();

  const page = Math.max(1, Math.min(500, Math.trunc(Number(options.page) || 1)));
  const limit = Math.max(10, Math.min(50, Math.trunc(Number(options.pageSize) || 30)));
  const sort = (SPLICE_SORTS as readonly string[]).includes(options.sort || '') ? (options.sort as string) : 'relevance';
  const order = options.order === 'ASC' && ORDERED_SORTS.has(sort) ? 'ASC' : (options.order === 'ASC' ? 'ASC' : 'DESC');
  const typeSlug = options.type === 'loop' || options.type === 'oneshot' ? options.type : null;

  const key = options.key && (SPLICE_KEYS as readonly string[]).includes(options.key.toUpperCase())
    ? options.key.toUpperCase()
    : null;
  const chordType = options.chordType === 'major' || options.chordType === 'minor' ? options.chordType : null;
  const tagIds = Array.isArray(options.tagIds)
    ? options.tagIds.filter(t => typeof t === 'string' && /^[A-Za-z0-9_-]{4,64}$/.test(t)).slice(0, 20)
    : [];

  const clampBpm = (v: unknown): number | null => {
    const n = typeof v === 'number' ? v : Number(v);
    return Number.isFinite(n) && n >= 20 && n <= 300 ? Math.round(n) : null;
  };
  const minBpm = clampBpm(options.minBpm);
  const maxBpm = clampBpm(options.maxBpm);
  const [bMin, bMax] = minBpm !== null && maxBpm !== null && minBpm > maxBpm ? [maxBpm, minBpm] : [minBpm, maxBpm];

  const variables = {
    order,
    sort,
    limit,
    page,
    tags: tagIds,
    key,
    chord_type: key ? chordType : null,
    bpm: null,
    min_bpm: bMin,
    max_bpm: bMax,
    asset_category_slug: typeSlug,
    random_seed: options.randomSeed && typeof options.randomSeed === 'string' ? options.randomSeed : randomSpliceSeed(),
    query: (query || '').trim() || null,
    ac_uuid: null,
  };

  const json = await spliceGraphql(SPLICE_SAMPLES_SEARCH_QUERY, variables, 20_000);
  const pageObj = json?.data?.assetsSearch;
  if (!pageObj || !Array.isArray(pageObj.items)) {
    throw new Error(tr('Splice 返回了异常的数据结构', 'Splice returned an unexpected data structure'));
  }

  const samples: OnlineSample[] = [];
  for (const item of pageObj.items) {
    const uuid = String(item?.uuid || '').trim();
    if (!/^[A-Za-z0-9:_-]{6,128}$/.test(uuid)) continue;

    const rawPath = String(item.name || 'sample.wav');
    const fileName = rawPath.split('/').filter(Boolean).pop() || rawPath || `${uuid}.wav`;
    const files: Array<{ asset_file_type_slug?: string; url?: string; path?: string }> = Array.isArray(item.files) ? item.files : [];
    const previewFile = files.find(f => f?.asset_file_type_slug === 'preview_mp3');
    const waveFile = files.find(f => f?.asset_file_type_slug === 'waveform');
    if (!previewFile?.url) continue; // No preview available — skip like a robust client

    const parents = item.parents?.items || [];
    const pack = parents[0] || {};
    const packName = String(pack.name || '');
    const packFiles = Array.isArray(pack.files) ? pack.files : [];
    const packCover = packFiles.find((f: GqlAssetFile) => f?.asset_file_type_slug === 'cover_image')?.url || '';
    const ownCover = files.find(f => f?.asset_file_type_slug === 'cover_image')?.url || '';
    const coverUrl = String(packCover || ownCover || '');

    const bpm = typeof item.bpm === 'number' && item.bpm > 0 ? item.bpm : null;
    const keyStr = item.key ? String(item.key) : null;
    const chordStr = item.chord_type ? String(item.chord_type) : null;
    const durationMs = typeof item.duration === 'number' && item.duration > 0 ? item.duration : 0;
    const category = item.asset_category_slug ? String(item.asset_category_slug) : '';
    const keyLabel = formatSpliceKey(keyStr, chordStr);

    putAsset({
      uuid,
      rawPath,
      fileName,
      packName,
      bpm,
      key: keyStr,
      chordType: chordStr,
      durationMs,
      category,
      previewS3Url: String(previewFile.url),
      waveformS3Url: waveFile?.url ? String(waveFile.url) : '',
      coverUrl,
      storedAt: Date.now(),
    });

    const tags = Array.isArray(item.tags)
      ? item.tags.map((t: { label?: string }) => String(t?.label || '').trim()).filter(Boolean).slice(0, 8)
      : [];

    samples.push({
      id: `sp-${uuid}`,
      name: fileName,
      tags,
      duration: durationMs / 1000,
      previewUrl: `${SPLICE_ASSET_URL_PREFIX}${uuid}`,
      downloadUrl: `${SPLICE_ASSET_URL_PREFIX}${uuid}`,
      source: 'splice',
      license: 'Splice 预览源 · 16-bit WAV 导出 · 仅限个人试听评估',
      description: [packName, bpm ? `${bpm} BPM` : '', keyLabel].filter(Boolean).join(' · '),
      extras: {
        pack: packName,
        bpm: bpm ? String(bpm) : '',
        key: keyLabel,
        category,
        cover: coverUrl,
        thumbnailUrl: coverUrl,
        waveformUrl: waveFile?.url ? `${SPLICE_WAVE_URL_PREFIX}${uuid}` : '',
        filename: fileName,
        rawId: uuid,
        path: rawPath,
      },
    });
  }

  const records = Number(pageObj?.response_metadata?.records) || samples.length;
  const currentPage = Number(pageObj?.pagination_metadata?.currentPage) || page;
  const totalPages = Number(pageObj?.pagination_metadata?.totalPages) || 0;

  const tagSummary = (Array.isArray(pageObj.tag_summary) ? pageObj.tag_summary : [])
    .map((row: TagSummaryEntry) => ({
      label: String(row?.tag?.label || '').trim(),
      uuid: String(row?.tag?.uuid || '').trim(),
      count: Number(row?.count) || 0,
    }))
    .filter((t: { label: string; uuid: string }) => t.label && t.uuid)
    .slice(0, 16);

  return {
    samples,
    total: records,
    page: currentPage,
    pageSize: limit,
    hasMore: samples.length > 0 && (totalPages ? currentPage < totalPages : samples.length === limit),
    tagSummary,
  };
}

// ===== Autocomplete (SoundsSearchAutocomplete) =====

export async function fetchSpliceAutocomplete(term: string): Promise<Array<{ term: string; autocompleteUuid: string }>> {
  assertAgreement();
  const clean = (term || '').trim().slice(0, 120);
  if (!clean) return [];
  const json = await spliceGraphql(SPLICE_SOUNDS_AUTOCOMPLETE_QUERY, { term: clean }, 10_000);
  const results = json?.data?.soundsSearchSuggestions?.results;
  if (!Array.isArray(results)) return [];
  const autoUuid = json?.data?.soundsSearchSuggestions?.autocompleteUuid;
  return results
    .map((r: GqlSuggestion) => ({
      term: String(r?.autocompleteTerm || '').trim(),
      autocompleteUuid: String(r?.autocompleteUuid || autoUuid || ''),
    }))
    .filter((r: { term: string }) => r.term)
    .slice(0, 7);
}

// ===== Descramble (1:1 port of Splicerr descrambler.ts) =====

export function descrambleSplicePreview(raw: Buffer): Buffer {
  if (raw.length < 28) throw new Error('Preview container too small');
  const isMagicSp = raw[0] === 0x73 && raw[1] === 0x70; // "sp"
  if (!isMagicSp) {
    // Already plain MP3 (defensive)
    if (raw[0] === 0xff || (raw[0] === 0x49 && raw[1] === 0x44 && raw[2] === 0x33)) return Buffer.from(raw);
    throw new Error(tr('预览音频容器头无效', 'Invalid preview audio container header'));
  }
  const dataSize = Number(raw.readBigUInt64LE(2));
  const block = raw.subarray(10, 28); // 18-byte ASCII XOR block
  const audio = Buffer.from(raw.subarray(28)); // copy, in-place XOR
  if (!Number.isFinite(dataSize) || dataSize <= 0 || dataSize > audio.length * 4) {
    throw new Error(tr('预览音频容器长度字段异常', 'Invalid preview audio container length field'));
  }
  const blockLen = block.length;
  // Pass 1: [0, dataSize)
  const end1 = Math.min(dataSize, audio.length);
  for (let i = 0, ei = 0; i < end1; i++, ei = (ei + 1) % blockLen) {
    audio[i] ^= block[ei];
  }
  // Pass 2: [2*dataSize, 3*dataSize), key index resets to 0 (matches Splicerr descramblePass)
  const start2 = 2 * dataSize;
  const end2 = Math.min(3 * dataSize, audio.length);
  for (let i = start2, ei = 0; i < end2; i++, ei = (ei + 1) % blockLen) {
    audio[i] ^= block[ei];
  }
  return audio;
}

// ===== MP3 in-memory cache (reused between preview and WAV export, like Splicerr blob cache) =====

const mp3Cache = new Map<string, { buffer: Buffer; ts: number }>();
const MP3_CACHE_MAX = 60;
let previewDiskDirCache: string | null | undefined;

export function splicePreviewDiskPath(uuid: string): string | null {
  try {
    if (!app || typeof (app as { getPath?: unknown }).getPath !== 'function') return null;
    if (previewDiskDirCache === undefined) {
      const dir = path.join(app.getPath('userData'), 'online-preview-audio-cache');
      fs.mkdirSync(dir, { recursive: true });
      previewDiskDirCache = dir;
    }
    if (!previewDiskDirCache) return null;
    const hash = createHash('sha256').update(`splicerr-mp3:${uuid}`).digest('hex').slice(0, 32);
    return path.join(previewDiskDirCache, `${hash}.mp3`);
  } catch {
    return null;
  }
}

function prunePreviewDisk(dir: string): void {
  try {
    const entries = fs.readdirSync(dir).filter(f => f.endsWith('.mp3'));
    if (entries.length <= 180) return;
    const withStat = entries.map(f => {
      const p = path.join(dir, f);
      try { return { p, m: fs.statSync(p).mtimeMs }; } catch { return { p, m: 0 }; }
    }).sort((a, b) => a.m - b.m);
    for (const item of withStat.slice(0, entries.length - 150)) {
      try { fs.unlinkSync(item.p); } catch { /* ignore */ }
    }
  } catch { /* best effort */ }
}

function isValidMp3Buffer(buf: Buffer): boolean {
  if (!buf || buf.length < 256) return false;
  return (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0) || (buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33);
}

function readDiskMp3(uuid: string): Buffer | null {
  const diskPath = splicePreviewDiskPath(uuid);
  if (!diskPath || !fs.existsSync(diskPath)) return null;
  try {
    // 本地已下载去扰的 MP3 不存在签名过期：保留 30 天（LRU 容量清理兜底）
    if (Date.now() - fs.statSync(diskPath).mtimeMs > 30 * 24 * 60 * 60 * 1000) return null;
    const buf = fs.readFileSync(diskPath);
    if (!isValidMp3Buffer(buf)) {
      try { fs.unlinkSync(diskPath); } catch { /* noop */ }
      return null;
    }
    mp3Cache.set(uuid, { buffer: buf, ts: Date.now() });
    while (mp3Cache.size > MP3_CACHE_MAX) {
      const oldest = mp3Cache.keys().next().value as string | undefined;
      if (!oldest) break;
      mp3Cache.delete(oldest);
    }
    return buf;
  } catch { return null; }
}

function writeMp3Caches(uuid: string, mp3: Buffer): void {
  const diskPath = splicePreviewDiskPath(uuid);
  if (diskPath) {
    try {
      fs.writeFileSync(diskPath, mp3);
      prunePreviewDisk(path.dirname(diskPath));
    } catch { /* disk cache optional */ }
  }
  mp3Cache.set(uuid, { buffer: mp3, ts: Date.now() });
  while (mp3Cache.size > MP3_CACHE_MAX) {
    const oldest = mp3Cache.keys().next().value as string | undefined;
    if (!oldest) break;
    mp3Cache.delete(oldest);
  }
}

async function downloadMp3ForAsset(asset: SpliceDirectAsset, forceRefresh = false): Promise<Buffer> {
  const targetAsset = forceRefresh ? await refreshAssetMetaByUuid(asset.uuid, asset.fileName, true) : asset;
  if (!targetAsset.previewS3Url) throw new Error(tr('该采样暂无试听源', 'This sample has no preview source'));

  const response = await net.fetch(targetAsset.previewS3Url, {
    headers: { 'User-Agent': 'Mozilla/5.0', 'Accept': '*/*' },
    signal: AbortSignal.timeout(30_000),
  });
  if (response.status === 403 || response.status === 401) {
    // 签名提前过期：自动回查刷新签名重下一次
    if (!forceRefresh) return downloadMp3ForAsset(targetAsset, true);
    throw new Error(tr(`下载 Splice 音频流失败 (HTTP ${response.status})（S3 签名自动刷新后仍被拒绝）`, `Failed to download Splice audio stream (HTTP ${response.status}) even after S3 signature refresh`));
  }
  if (!response.ok) {
    throw new Error(tr(`下载 Splice 音频流失败 (HTTP ${response.status})`, `Failed to download Splice audio stream (HTTP ${response.status})`));
  }
  const raw = Buffer.from(await response.arrayBuffer());
  const mp3 = descrambleSplicePreview(raw);
  if (!isValidMp3Buffer(mp3)) {
    throw new Error(tr('Splice 返回的预览内容不是有效的 MP3 音频（可能被限流或链接失效）', 'Splice returned content that is not valid MP3 audio (rate-limited or expired link)'));
  }
  writeMp3Caches(asset.uuid, mp3);
  return mp3;
}

/** 统一按 uuid 获取去扰 MP3 与元数据：本地磁盘/内存优先 → 元数据回查 → 网络下载（签名过期自动刷新） */
async function resolveMp3AndAssetByUuid(uuid: string, nameHint?: string): Promise<{ mp3: Buffer; asset: SpliceDirectAsset }> {
  assertAgreement();
  ensureMetaIndexLoaded();
  const idx = assetMetaIndex.get(uuid);
  const fallbackAsset = assetStore.get(uuid)
    || (idx ? indexAssetToDirectAsset(idx) : null)
    || ({ uuid, rawPath: nameHint || `${uuid}.wav`, fileName: nameHint || `${uuid}.wav`, packName: '', bpm: null, key: null, chordType: null, durationMs: 0, category: '', previewS3Url: '', waveformS3Url: '', coverUrl: '', storedAt: Date.now() } as SpliceDirectAsset);

  // 1) 内存去扰 MP3 缓存
  const memHit = mp3Cache.get(uuid);
  if (memHit) return { mp3: memHit.buffer, asset: fallbackAsset };

  // 2) 本地磁盘缓存（重启后依然可用，无需签名）
  const diskHit = readDiskMp3(uuid);
  if (diskHit) return { mp3: diskHit, asset: fallbackAsset };

  // 3) 需要联网下载：内存无新鲜元数据时先按文件名回查新签名
  let asset: SpliceDirectAsset;
  try {
    asset = getAssetByUuid(uuid);
  } catch {
    asset = await refreshAssetMetaByUuid(uuid, nameHint, true);
  }
  const mp3 = await downloadMp3ForAsset(asset);
  return { mp3, asset: assetStore.get(uuid) || asset };
}

export async function prepareSpliceDirectPreview(assetUrl: string, assetNameHint?: string): Promise<string> {
  assertAgreement();
  const uuid = extractUuidFromDirectUrl(assetUrl);
  const { mp3 } = await resolveMp3AndAssetByUuid(uuid, assetNameHint);
  const key = createHash('sha256').update(`splice-direct-mp3:${uuid}`).digest('hex').slice(0, 32);
  return storePreviewInCache(key, mp3, 'audio/mpeg');
}

// ===== Waveform (gzip/zlib/raw JSON -> 256 peak points, port of waveform.svelte) =====

const waveCache = new Map<string, number[]>();
const WAVE_CACHE_MAX = 600;

function downsampleWaveform(data: number[], points = 768): number[] {
  const clean = data.map(v => (Number.isFinite(Number(v)) ? Math.abs(Number(v)) : 0));
  if (clean.length === 0) return [];
  const maxVal = clean.reduce((m, v) => (v > m ? v : m), 0);
  if (maxVal <= 0) return [];
  // Trim leading/trailing near-silent padding (Splice waveform JSON often pads silent tail to fixed length)
  const thresh = maxVal * 0.015;
  let first = 0;
  while (first < clean.length && clean[first] <= thresh) first++;
  let last = clean.length - 1;
  while (last > first && clean[last] <= thresh) last--;
  const sStart = Math.max(0, first - 1);
  const sEnd = Math.min(clean.length, last + 2);
  const sliced = clean.slice(sStart, sEnd);
  const n = sliced.length;
  const bins = Math.min(points, Math.max(16, n));
  const out = new Array<number>(bins);
  for (let i = 0; i < bins; i++) {
    const start = Math.floor((i * n) / bins);
    const end = Math.max(start + 1, Math.floor(((i + 1) * n) / bins));
    let peak = 0, sum = 0, count = 0;
    for (let j = start; j < Math.min(n, end); j++) {
      const v = sliced[j];
      if (v > peak) peak = v;
      sum += v; count++;
    }
    out[i] = (peak * 0.3 + (count > 0 ? sum / count : 0) * 0.7) / maxVal;
  }
  const sorted = [...out].sort((a, b) => a - b);
  const ref = Math.max(sorted[Math.floor(sorted.length * 0.96)] || 0, 1e-6);
  return out.map(v => Math.min(1, v / ref));
}

function decodeWaveformBytes(buf: Buffer): WaveformPayload {
  // Gzip (S3 objects may carry gzip body either with or without Content-Encoding: gzip)
  let payload = buf;
  if (buf.length > 2 && buf[0] === 0x1f && buf[1] === 0x8b) {
    payload = zlib.gunzipSync(buf);
  } else if (buf.length > 2 && buf[0] === 0x78) {
    try { payload = zlib.inflateSync(buf); } catch { payload = buf; }
  }
  return JSON.parse(payload.toString('utf8'));
}

export async function fetchSpliceDirectWaveform(inputUrl: string): Promise<number[]> {
  assertAgreement();
  let s3Url = '';
  if (isSpliceDirectUrl(inputUrl)) {
    const uuid = extractUuidFromDirectUrl(inputUrl);
    try { s3Url = getAssetByUuid(uuid).waveformS3Url; } catch { const a = await resolveAssetForFetch(uuid); s3Url = a.waveformS3Url; }
    if (!s3Url) return [];
  } else {
    // Only allow known Splice waveform CDN hosts (SSRF guard)
    const u = new URL(inputUrl);
    const okHost = u.hostname.endsWith('.amazonaws.com') || u.hostname === 'spliceblob.splice.com' || u.hostname.endsWith('.splice.com');
    if (u.protocol !== 'https:' || !okHost) throw new Error('Invalid waveform URL');
    s3Url = u.toString();
  }

  const hit = waveCache.get(s3Url);
  if (hit) {
    waveCache.delete(s3Url);
    waveCache.set(s3Url, hit);
    return hit;
  }

  const response = await net.fetch(s3Url, { signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(`Waveform HTTP ${response.status}`);
  const buf = Buffer.from(await response.arrayBuffer());
  const parsed = decodeWaveformBytes(buf);
  const arr: number[] = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.data) ? parsed.data : []);
  const values = downsampleWaveform(arr, 768);

  waveCache.set(s3Url, values);
  while (waveCache.size > WAVE_CACHE_MAX) {
    const oldest = waveCache.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    waveCache.delete(oldest);
  }
  return values;
}

// ===== Export to 16-bit WAV (Splicerr saveSample + export.rs pipeline) =====

export function spliceExportExtension(): '.wav' | '.mp3' {
  return isRustCoreAvailable() ? '.wav' : '.mp3';
}

/**
 * Export one Splice direct sample to `targetDir/<PackName>/<fileName>.wav` (or .mp3 fallback).
 * Reuses the already-descrambled MP3 if the user previewed it first (instant like Splicerr).
 */
export async function exportSpliceDirectSample(assetUrl: string, targetDir: string): Promise<{
  path: string;
  saveDir: string;
  bytes: number;
  format: 'wav16' | 'mp3';
  durationSec?: number;
}> {
  assertAgreement();
  const uuid = extractUuidFromDirectUrl(assetUrl);
  const { mp3, asset } = await resolveMp3AndAssetByUuid(uuid);

  const packDir = asset.packName ? path.join(targetDir, sanitizeSegment(asset.packName)) : targetDir;
  fs.mkdirSync(packDir, { recursive: true });

  const baseName = sanitizeSegment(asset.fileName.replace(/\.[a-z0-9]{2,4}$/i, ''));
  const desiredPath = path.join(packDir, `${baseName}${isRustCoreAvailable() ? '.wav' : '.mp3'}`);
  if (fs.existsSync(desiredPath) && fs.statSync(desiredPath).size > 44) {
    // Splicerr saveSample(): reuse existing file at destination path
    return {
      path: desiredPath,
      saveDir: packDir,
      bytes: fs.statSync(desiredPath).size,
      format: isRustCoreAvailable() ? 'wav16' : 'mp3',
      durationSec: asset.durationMs > 0 ? asset.durationMs / 1000 : undefined,
    };
  }

  if (isRustCoreAvailable()) {
    const targetWav = desiredPath;
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'samplerhub-splice-'));
    const tmpMp3 = path.join(tmpDir, 'preview.mp3');
    try {
      fs.writeFileSync(tmpMp3, mp3);
      // Splicerr export rule: BPM alignment applies to loops only (files.svelte.ts)
      const alignBpm = asset.category === 'loop' && asset.bpm ? asset.bpm : undefined;
      const result = await rustConvertMp3ToWav(tmpMp3, targetWav, asset.durationMs, alignBpm, true);
      if (result && fs.existsSync(targetWav) && fs.statSync(targetWav).size > 44) {
        return {
          path: targetWav,
          saveDir: packDir,
          bytes: fs.statSync(targetWav).size,
          format: 'wav16',
          durationSec: result.durationSec,
        };
      }
      throw new Error(tr('WAV 转换未产出有效文件', 'WAV conversion produced no valid file'));
    } finally {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }

  // Fallback when Rust core is unavailable: save descrambled MP3
  const targetMp3 = path.join(packDir, `${baseName}.mp3`);
  fs.writeFileSync(targetMp3, mp3);
  return { path: targetMp3, saveDir: packDir, bytes: mp3.length, format: 'mp3' };
}

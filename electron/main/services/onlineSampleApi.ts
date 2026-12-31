/**
 * 在线采样 API 代理服务
 * 在主进程中代理 HTTP 请求，避免渲染进程的 CORS 限制
 *
 * 支持的 API：
 * - Lotsofsounds: 免费，无需认证
 * - Freesound: 需要 API Key（用户自行提供）
 * - SND.dev: 免费，无需认证
 * - Pixabay: 通过网页爬取搜索音效（官方 API 不支持音效）
 */
import { errMessage } from '../../../shared/utils/errorMessage';
import { logger } from './logger';
import { tr } from '../utils/i18n';

import { net, protocol } from 'electron';
import { createHash } from 'node:crypto';
import { resolveSafeExternalUrl } from './aiEndpointGuard';

const MAX_PREVIEW_BYTES = 20 * 1024 * 1024; // 20 MB
const MAX_DOWNLOAD_BYTES = 50 * 1024 * 1024; // 50 MB

async function readResponseWithCap(response: Response, maxBytes: number): Promise<Buffer> {
  const contentLength = response.headers.get('content-length');
  if (contentLength) {
    const parsedLength = Number(contentLength);
    if (Number.isFinite(parsedLength) && parsedLength > maxBytes) {
      throw new Error(tr(`响应体超过大小上限 (${maxBytes} bytes)`, `Response exceeds size limit (${maxBytes} bytes)`));
    }
  }
  if (!response.body) {
    const ab = await response.arrayBuffer();
    if (ab.byteLength > maxBytes) {
      throw new Error(tr(`响应体超过大小上限 (${maxBytes} bytes)`, `Response exceeds size limit (${maxBytes} bytes)`));
    }
    return Buffer.from(ab);
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new Error(tr(`响应体超过大小上限 (${maxBytes} bytes)`, `Response exceeds size limit (${maxBytes} bytes)`));
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks, total);
}

// ===== 类型定义 =====

export interface OnlineSample {
  id: string;
  name: string;
  tags: string[];
  duration: number;
  previewUrl: string;
  downloadUrl?: string;
  source: 'lotsofsounds' | 'freesound' | 'snddev' | 'pixabay' | 'splice';
  license?: string;
  description?: string;
  /** 额外元数据：上传者、播放次数等 */
  extras?: Record<string, string>;
}

export interface SearchResult {
  samples: OnlineSample[];
  total: number;
  page: number;
  pageSize: number;
  hasMore: boolean;
  /** Tag aggregation from Splice GraphQL (tag_summary) for chip filtering */
  tagSummary?: Array<{ label: string; uuid: string; count: number }>;
}

// ===== HTTP 请求工具 =====

async function fetchJSON(url: string, headers?: Record<string, string>): Promise<any> {
  const response = await net.fetch(url, { headers });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}: ${response.statusText}`);
  }
  return response.json();
}

async function fetchBuffer(
  url: string,
  headers?: Record<string, string>,
  timeoutMs = 30000,
  maxBytes = MAX_DOWNLOAD_BYTES,
): Promise<Buffer> {
  await resolveSafeExternalUrl(url, { allowLoopback: false });
  const response = await net.fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}: ${response.statusText}`);
  }
  return readResponseWithCap(response, maxBytes);
}

async function fetchText(url: string, headers?: Record<string, string>): Promise<string> {
  const response = await net.fetch(url, { headers });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}: ${response.statusText}`);
  }
  return response.text();
}

// ===== 预览音频缓存 =====
// 缓存已下载的预览音频 Buffer，供 online-preview:// 协议使用
const previewCache = new Map<string, { buffer: Buffer; contentType: string; timestamp: number }>();
const PREVIEW_CACHE_TTL = 20 * 60 * 1000; // 20 分钟内存预览缓存（减少长时间编排中途过期）
const PREVIEW_CACHE_MAX = 80; // 最多缓存 80 个
const PREVIEW_CACHE_MAX_BYTES = 120 * 1024 * 1024; // 总缓存上限 120 MB

function cleanPreviewCache() {
  const now = Date.now();
  let totalBytes = 0;
  for (const [key, val] of previewCache) {
    if (now - val.timestamp > PREVIEW_CACHE_TTL) {
      previewCache.delete(key);
    } else {
      totalBytes += val.buffer.byteLength;
    }
  }
  // 如果数量或总字节超过上限，按时间顺序删除最旧的
  if (previewCache.size > PREVIEW_CACHE_MAX || totalBytes > PREVIEW_CACHE_MAX_BYTES) {
    const entries = [...previewCache.entries()].sort((a, b) => a[1].timestamp - b[1].timestamp);
    while (entries.length > 0 && (previewCache.size > PREVIEW_CACHE_MAX || totalBytes > PREVIEW_CACHE_MAX_BYTES)) {
      const [key, val] = entries.shift()!;
      previewCache.delete(key);
      totalBytes -= val.buffer.byteLength;
    }
  }
}

/**
 * 预下载音频到缓存，返回可用于 online-preview:// 协议的 URL
 * URL 格式: online-preview://cache/<hexToken>（纯十六进制 token，避免路径分隔符被 URL 规范化改写）
 */
const losStreamUrlCache = new Map<string, { resolved: string; ts: number }>();
const LOS_STREAM_CACHE_TTL = 90 * 1000; // CloudFront 签名有效期短，缓存 90 秒防止过期 403

/** 把 API 流端点（如 LOS /stream 返回 JSON 包装）解析为真实可下载的音频 URL */
export async function resolveOnlineMediaUrl(rawUrl: string, extraHeaders?: Record<string, string>): Promise<string> {
  let fullUrl = rawUrl;
  if (fullUrl.startsWith('/')) fullUrl = `${PIXABAY_BASE}${fullUrl}`;
  let host = '';
  let pathname = '';
  try {
    const u = new URL(fullUrl);
    host = u.hostname;
    pathname = u.pathname;
  } catch {
    return fullUrl;
  }
  if (host === 'api.lotsofsounds.com' && pathname.endsWith('/stream')) {
    const hit = losStreamUrlCache.get(fullUrl);
    if (hit && Date.now() - hit.ts < LOS_STREAM_CACHE_TTL) return hit.resolved;
    await resolveSafeExternalUrl(fullUrl, { allowLoopback: false });
    const json = await fetchJSON(fullUrl, {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      'Accept': 'application/json',
      ...extraHeaders,
    });
    const candidate = json?.data?.stream_url || json?.stream_url;
    if (typeof candidate === 'string' && (candidate.startsWith('https:') || candidate.startsWith('http:'))) {
      await resolveSafeExternalUrl(candidate, { allowLoopback: false });
      losStreamUrlCache.set(fullUrl, { resolved: candidate, ts: Date.now() });
      return candidate;
    }
    throw new Error(tr('无法解析 LotsOfSounds 音频流地址', 'Cannot parse LotsOfSounds audio stream URL'));
  }
  await resolveSafeExternalUrl(fullUrl, { allowLoopback: false });
  return fullUrl;
}

function extractNestedStreamUrl(buf: Buffer): string | null {
  if (buf.length < 20 || buf[0] !== 0x7b) return null;
  try {
    const j = JSON.parse(buf.toString('utf-8'));
    const cand = j?.data?.stream_url || j?.stream_url || j?.data?.url;
    return typeof cand === 'string' && cand.startsWith('http') ? cand : null;
  } catch {
    return null;
  }
}

/** 嗅探常见音频魔数，避免把 CDN/接口返回的 HTML 或 JSON 错误页写进预览缓存导致解码失败 */
export function isLikelyAudioBuffer(buf: Buffer): boolean {
  if (!buf || buf.length < 256) return false;
  if (buf.toString('ascii', 0, 4) === 'RIFF') return true;
  if (buf.toString('ascii', 0, 4) === 'OggS') return true;
  if (buf.toString('ascii', 0, 4) === 'fLaC') return true;
  if (buf.toString('ascii', 0, 4) === 'FORM') return true;
  if (buf.toString('ascii', 0, 3) === 'ID3') return true;
  if (buf.length > 12 && buf.toString('ascii', 4, 8) === 'ftyp') return true;
  if (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0) return true;
  return false;
}

export async function cachePreviewAudio(url: string): Promise<string> {
  cleanPreviewCache();

  const cacheKey = createHash('sha256').update(url).digest('hex').slice(0, 32);
  const cached = previewCache.get(cacheKey);
  if (cached && Date.now() - cached.timestamp < PREVIEW_CACHE_TTL && isLikelyAudioBuffer(cached.buffer)) {
    return `online-preview://cache/${cacheKey}`;
  }

  const buildHeaders = (u: string) => {
    let ref = `${PIXABAY_BASE}/`;
    try { ref = `${new URL(u).origin}/`; } catch { /* keep default */ }
    return {
      'Referer': ref,
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
      'Accept': 'audio/webm,audio/ogg,audio/wav,audio/*;q=0.9,*/*;q=0.8',
    };
  };

  const fetchValidated = async (targetUrl: string): Promise<{ buffer: Buffer; finalUrl: string }> => {
    await resolveSafeExternalUrl(targetUrl, { allowLoopback: false });
    let buffer = await fetchBuffer(targetUrl, buildHeaders(targetUrl), 35000, MAX_PREVIEW_BYTES);
    const nested = extractNestedStreamUrl(buffer);
    if (nested && nested !== targetUrl) {
      await resolveSafeExternalUrl(nested, { allowLoopback: false });
      targetUrl = nested;
      buffer = await fetchBuffer(targetUrl, buildHeaders(targetUrl), 35000, MAX_PREVIEW_BYTES);
    }
    return { buffer, finalUrl: targetUrl };
  };

  let resolvedUrl = await resolveOnlineMediaUrl(url);
  let result: { buffer: Buffer; finalUrl: string };
  try {
    result = await fetchValidated(resolvedUrl);
  } catch (err) {
    // LOS 签名 CDN 403：清除旧 resolve 缓存重取新签名再试一次
    if (/HTTP 403/i.test(String((err as Error)?.message || '')) && url.includes('lotsofsounds.com')) {
      losStreamUrlCache.delete(url);
      resolvedUrl = await resolveOnlineMediaUrl(url);
      result = await fetchValidated(resolvedUrl);
    } else {
      throw err;
    }
  }

  const { buffer } = result;
  if (!isLikelyAudioBuffer(buffer)) {
    const head = buffer.subarray(0, 24).toString('utf-8').replace(/\s+/g, ' ');
    throw new Error(tr(`预览源未返回有效音频（大小 ${buffer.length}B，疑似失效链接或限流）: ${head.slice(0, 18)}`, `Preview source returned no valid audio (${buffer.length}B, likely expired link or rate-limited): ${head.slice(0, 18)}`));
  }

  let contentType = 'audio/mpeg';
  try {
    const uObj = new URL(result.finalUrl);
    const pathLower = uObj.pathname.toLowerCase();
    if (pathLower.endsWith('.wav')) contentType = 'audio/wav';
    else if (pathLower.endsWith('.ogg')) contentType = 'audio/ogg';
    else if (pathLower.endsWith('.flac')) contentType = 'audio/flac';
  } catch { /* keep mp3 */ }

  previewCache.set(cacheKey, { buffer, contentType, timestamp: Date.now() });
  cleanPreviewCache();
  return `online-preview://cache/${cacheKey}`;
}

/** Store an already-downloaded/decoded audio buffer into the online-preview cache. */
export function storePreviewInCache(cacheKey: string, buffer: Buffer, contentType: string): string {
  const safeKey = cacheKey.replace(/[^a-zA-Z0-9_-]/g, '');
  previewCache.set(safeKey, { buffer, contentType, timestamp: Date.now() });
  cleanPreviewCache();
  return `online-preview://cache/${safeKey}`;
}

/**
 * 从缓存获取预览音频 Buffer
 */
export function getCachedPreview(cacheKey: string): { buffer: Buffer; contentType: string } | null {
  const cached = previewCache.get(cacheKey);
  if (!cached) return null;
  if (Date.now() - cached.timestamp > PREVIEW_CACHE_TTL) {
    previewCache.delete(cacheKey);
    return null;
  }
  return { buffer: cached.buffer, contentType: cached.contentType };
}

/**
 * 注册 online-preview:// 自定义协议
 * 在主进程 app.whenReady() 中调用
 */
export function registerOnlinePreviewProtocol() {
  protocol.handle('online-preview', (request) => {
    // 解析 token：新格式 online-preview://cache/<token>，兼容旧格式 online-preview:///<key>
    const parsed = new URL(request.url);
    const segments = (parsed.hostname ? `${parsed.hostname}${parsed.pathname}` : parsed.pathname).split('/').filter(Boolean);
    const cacheKey = decodeURIComponent(segments[segments.length - 1] || '');
    const cached = getCachedPreview(cacheKey);

    // 只放行本应用来源（file:// 的 Origin: null 或 Vite 开发服务器），不再用 '*'
    const origin = request.headers.get('Origin');
    const devOrigin = process.env.VITE_DEV_SERVER_URL ? new URL(process.env.VITE_DEV_SERVER_URL).origin : null;
    const allowedOrigin = !!origin && (origin === 'null' || (!!devOrigin && origin === devOrigin));
    const baseHeaders: Record<string, string> = {
      'Content-Type': cached?.contentType || 'audio/mpeg',
      'Cache-Control': 'public, max-age=300',
      'Accept-Ranges': 'bytes',
      ...(allowedOrigin && origin ? { 'Access-Control-Allow-Origin': origin } : {}),
    };
    if (origin && !allowedOrigin) {
      return new Response('Forbidden: disallowed origin', { status: 403, headers: baseHeaders });
    }

    if (!cached) {
      return new Response('Not found', { status: 404, headers: baseHeaders });
    }

    const total = cached.buffer.length;
    const rangeHeader = request.headers.get('Range');
    if (rangeHeader) {
      const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
      if (match) {
        let start = match[1] ? parseInt(match[1], 10) : 0;
        let end = match[2] ? parseInt(match[2], 10) : total - 1;
        if (!match[1] && match[2]) { start = Math.max(0, total - parseInt(match[2], 10)); end = total - 1; }
        end = Math.min(end, total - 1);
        if (start >= 0 && start <= end && total > 0) {
          const slice = new Uint8Array(cached.buffer.subarray(start, end + 1));
          return new Response(slice, {
            status: 206,
            headers: {
              ...baseHeaders,
              'Content-Range': `bytes ${start}-${end}/${total}`,
              'Content-Length': String(slice.byteLength),
            },
          });
        }
        return new Response(null, { status: 416, headers: { ...baseHeaders, 'Content-Range': `bytes */${total}` } });
      }
    }

    return new Response(new Uint8Array(cached.buffer), {
      status: 200,
      headers: { ...baseHeaders, 'Content-Length': String(total) },
    });
  });
}

// ===== Lotsofsounds API =====

const LOTSOFSOUNDS_BASE = 'https://api.lotsofsounds.com/api/v1';

export async function searchLotsofsounds(query: string, page: number = 1): Promise<SearchResult> {
  const params = new URLSearchParams();
  if (query) params.append('q', query);
  params.append('page', String(page));
  params.append('limit', '20');

  const url = `${LOTSOFSOUNDS_BASE}/sounds/sample?${params}`;
  const data = await fetchJSON(url);

  const samples: OnlineSample[] = (data.data || []).map((item: any) => {
    const rawStream = String(item.stream_url || '');
    const origin = new URL(LOTSOFSOUNDS_BASE).origin;
    const streamUrl = rawStream.startsWith('http') ? rawStream : (rawStream ? `${origin}${rawStream}` : '');
    return {
    id: `los-${item.id}`,
    name: item.name,
    tags: item.tags || [],
    duration: item.duration || 0,
    previewUrl: streamUrl,
    downloadUrl: streamUrl,
    source: 'lotsofsounds' as const,
    description: item.description,
    };
  });

  return {
    samples,
    total: data.pagination?.total || samples.length,
    page: data.pagination?.page || page,
    pageSize: data.pagination?.limit || 20,
    hasMore: page < (data.pagination?.totalPages || 1),
  };
}

// ===== Freesound API =====

const FREESOUND_BASE = 'https://freesound.org/apiv2';

export async function searchFreesound(
  apiKey: string,
  query: string,
  options: {
    filter?: string;
    sort?: string;
    page?: number;
    pageSize?: number;
  } = {}
): Promise<SearchResult> {
  const params = new URLSearchParams();
  params.append('query', query);
  params.append('fields', 'id,name,tags,duration,previews,license,description');
  params.append('page_size', String(options.pageSize || 20));
  params.append('page', String(options.page || 1));
  if (options.filter) params.append('filter', options.filter);
  if (options.sort) params.append('sort', options.sort);

  const url = `${FREESOUND_BASE}/search/?${params}`;
  const data = await fetchJSON(url, { Authorization: `Token ${apiKey}` });

  const samples: OnlineSample[] = (data.results || []).map((item: any) => ({
    id: `fs-${item.id}`,
    name: item.name,
    tags: item.tags || [],
    duration: item.duration || 0,
    previewUrl: item.previews?.['preview-hq-mp3'] || item.previews?.['preview-lq-mp3'] || '',
    downloadUrl: `${FREESOUND_BASE}/sounds/${item.id}/download/`,
    source: 'freesound' as const,
    license: item.license,
    description: item.description,
  }));

  return {
    samples,
    total: data.count || 0,
    page: options.page || 1,
    pageSize: options.pageSize || 20,
    hasMore: !!data.next,
  };
}

// ===== SND.dev API =====

const SNDDEV_BASE = 'https://cdn.snd.dev';

// SND.dev 的音效分类
const SNDDEV_CATEGORIES: Record<string, string> = {
  'notification': tr('通知', 'Notification'),
  'alert': tr('提醒', 'Alert'),
  'success': tr('成功', 'Success'),
  'error': tr('错误', 'Error'),
  'warning': tr('警告', 'Warning'),
  'click': tr('点击', 'Click'),
  'toggle': tr('切换', 'Toggle'),
  'navigation': tr('导航', 'Navigation'),
  'typing': tr('输入', 'Typing'),
  'message': tr('消息', 'Message'),
};

export async function searchSnddev(category?: string): Promise<SearchResult> {
  // SND.dev 是静态 CDN，按分类列出音效
  const categories = category ? [category] : Object.keys(SNDDEV_CATEGORIES);

  const samples: OnlineSample[] = [];

  for (const cat of categories) {
    // SND.dev 提供预设音效 URL
    const variants = ['1', '2', '3'];
    for (const v of variants) {
      samples.push({
        id: `snd-${cat}-${v}`,
        name: `${SNDDEV_CATEGORIES[cat] || cat} ${v}`,
        tags: [cat, 'ui', 'interaction'],
        duration: 0.5,
        previewUrl: `${SNDDEV_BASE}/audio/${cat}/${v}.mp3`,
        downloadUrl: `${SNDDEV_BASE}/audio/${cat}/${v}.mp3`,
        source: 'snddev' as const,
        license: 'Free for commercial use',
      });
    }
  }

  return {
    samples,
    total: samples.length,
    page: 1,
    pageSize: samples.length,
    hasMore: false,
  };
}

export function getSnddevCategories(): Record<string, string> {
  return SNDDEV_CATEGORIES;
}

// ===== Pixabay 音效搜索（Bootstrap JSON） =====
// Pixabay 官方 API 不支持音效搜索，只有图片和视频 API
// 通过请求搜索页面 HTML，提取 __BOOTSTRAP_URL__，然后获取 bootstrap JSON 数据

const PIXABAY_BASE = 'https://pixabay.com';

/**
 * Pixabay 音效热门分类
 */
export const PIXABAY_SOUND_CATEGORIES: Record<string, string> = {
  'nature': '自然',
  'animals': '动物',
  'music': '音乐',
  'transportation': '交通',
  'emergency': '紧急',
  'household': '家居',
  'tools': '工具',
  'human': '人声',
  'electronic': '电子',
  'impact': '撞击',
  'transition': '过渡',
  'ambient': '环境',
  'foley': '拟音',
  'game': '游戏',
  'notification': '通知',
  'interface': '界面',
};

/**
 * 从搜索页面 HTML 提取 bootstrap URL
 */
function extractBootstrapUrl(html: string): string | null {
  const match = html.match(/window\.__BOOTSTRAP_URL__\s*=\s*['"]([^'"]+)['"]/);
  return match ? match[1] : null;
}

/**
 * 解析 bootstrap JSON 中的音效数据
 */
function parseBootstrapResults(data: any): {
  samples: OnlineSample[];
  total: number;
  page: number;
  pages: number;
} {
  const page = data?.page;
  if (!page?.results) {
    return { samples: [], total: 0, page: 1, pages: 0 };
  }

  const samples: OnlineSample[] = (page.results || []).map((item: any) => {
    const sources = item.sources || {};
    const tagList = item.tagList || [];
    const tags = tagList.map((t: any) => Array.isArray(t) ? t[0] : t).filter(Boolean);

    return {
      id: `px-${item.id}`,
      name: item.name || `Sound ${item.id}`,
      tags,
      duration: item.duration || 0,
      previewUrl: sources.src || '',
      downloadUrl: sources.downloadUrl
        ? `${PIXABAY_BASE}${sources.downloadUrl}`
        : sources.src || '',
      source: 'pixabay' as const,
      license: 'Pixabay License (免费商用)',
      description: item.description || '',
      extras: {
        slug: (item.href || '').replace(/^\/sound-effects\//, '').replace(/\/$/, ''),
        filename: sources.filename || '',
        waveformUrl: sources.waveformUrl ? `${PIXABAY_BASE}${sources.waveformUrl}` : '',
        thumbnailUrl: sources.thumbnailUrl || '',
        viewCount: String(item.viewCount || 0),
        downloadCount: String(item.downloadCount || 0),
        likeCount: String(item.likeCount || 0),
        username: item.user?.username || '',
        mediaType: item.mediaDescriptiveType || 'sound_effect',
        rating: String(item.rating || 0),
      },
    };
  });

  return {
    samples,
    total: page.total || 0,
    page: page.page || 1,
    pages: page.pages || 0,
  };
}

/**
 * 搜索 Pixabay 音效
 * 1. 请求搜索页面 HTML，提取 __BOOTSTRAP_URL__
 * 2. 请求 bootstrap JSON，解析音效数据
 * 3. 如果失败，回退到视频 API
 */
export async function searchPixabay(
  apiKey: string,
  query: string,
  options: {
    category?: string;
    lang?: string;
    order?: 'popular' | 'latest';
    page?: number;
    perPage?: number;
  } = {}
): Promise<SearchResult> {
  const page = options.page || 1;
  const order = options.order || 'popular';
  const orderMap: Record<string, string> = {
    'popular': 'most-relevant',
    'latest': 'latest',
  };
  const orderParam = orderMap[order] || 'most-relevant';

  // 构建搜索 URL
  // Pixabay 搜索支持中文，URL 中空格替换为 -，encodeURIComponent 处理特殊字符
  let searchUrl: string;
  if (query && query.trim()) {
    const trimmed = query.trim();
    // Pixabay 搜索 URL 格式：/sound-effects/search/{query}/
    // 空格替换为 -，其他字符用 encodeURIComponent
    const pathQuery = trimmed.split(/\s+/).map(part => encodeURIComponent(part)).join('-');
    searchUrl = `${PIXABAY_BASE}/sound-effects/search/${pathQuery}/?order=${orderParam}&pagi=${page}`;
  } else {
    searchUrl = `${PIXABAY_BASE}/sound-effects/?order=${orderParam}&pagi=${page}`;
  }

  // 请求头模拟浏览器
  const headers: Record<string, string> = {
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.9,zh-CN;q=0.8,zh;q=0.7',
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
    'Referer': `${PIXABAY_BASE}/`,
  };

  try {
    // 步骤 1：获取搜索页面 HTML
    const html = await fetchText(searchUrl, headers);

    // 步骤 2：提取 bootstrap URL
    const bootstrapUrl = extractBootstrapUrl(html);
    if (!bootstrapUrl) {
      throw new Error(tr('无法提取 bootstrap URL，页面结构可能已变化', 'Could not extract bootstrap URL — page structure may have changed'));
    }

    // 步骤 3：请求 bootstrap JSON
    const fullBootstrapUrl = bootstrapUrl.startsWith('http')
      ? bootstrapUrl
      : `${PIXABAY_BASE}${bootstrapUrl}`;

    const jsonData = await fetchJSON(fullBootstrapUrl, headers);

    // 步骤 4：解析结果
    const { samples, total, page: currentPage, pages } = parseBootstrapResults(jsonData);

    return {
      samples,
      total,
      page: currentPage,
      pageSize: options.perPage || 20,
      hasMore: currentPage < pages,
    };
  } catch (error: unknown) {
    // 如果网页爬取失败（如 Cloudflare 拦截），回退到视频 API
    logger.warn('[Pixabay] Bootstrap fetch failed, falling back to video API:', errMessage(error));
    return searchPixabayVideoFallback(apiKey, query, options);
  }
}

/**
 * Pixabay 视频 API 回退方案
 * 当网页爬取失败时使用（如 Cloudflare 拦截）
 * 注意：这搜索的是视频，不是纯音效，但可以找到一些音乐/背景音
 */
async function searchPixabayVideoFallback(
  apiKey: string,
  query: string,
  options: {
    category?: string;
    order?: 'popular' | 'latest';
    page?: number;
    perPage?: number;
  } = {}
): Promise<SearchResult> {
  const params = new URLSearchParams();
  params.append('key', apiKey);
  params.append('q', query);
  params.append('category', 'music');
  params.append('lang', 'en');
  params.append('order', options.order || 'popular');
  params.append('page', String(options.page || 1));
  params.append('per_page', String(options.perPage || 20));
  params.append('safesearch', 'true');
  params.append('video_type', 'animation');

  const url = `https://pixabay.com/api/videos/?${params}`;
  const data = await fetchJSON(url);

  const samples: OnlineSample[] = (data.hits || []).map((item: any) => {
    const videos = item.videos || {};
    const preview = videos.tiny || videos.small || videos.medium || videos.large;
    const download = videos.medium || videos.large || preview;

    return {
      id: `px-vid-${item.id}`,
      name: item.tags ? item.tags.split(',')[0].trim() : `Pixabay Music ${item.id}`,
      tags: (item.tags || '').split(',').map((t: string) => t.trim()).filter(Boolean),
      duration: item.duration || 0,
      previewUrl: preview?.url || '',
      downloadUrl: download?.url ? `${download.url}?download=1` : undefined,
      source: 'pixabay' as const,
      license: 'Pixabay License (免费商用)',
      description: `by ${item.user}`,
      extras: {
        type: 'video',
      },
    };
  });

  return {
    samples,
    total: data.totalHits || 0,
    page: options.page || 1,
    pageSize: options.perPage || 20,
    hasMore: (options.page || 1) * (options.perPage || 20) < (data.totalHits || 0),
  };
}

// ===== 下载采样到本地 =====

export async function downloadOnlineSample(
  url: string,
  targetPath: string,
  headers?: Record<string, string>
): Promise<string> {
  // 处理相对 URL（如 Pixabay 的 /sound-effects/download/id-xxx.mp3）
  let fullUrl = url;
  if (url.startsWith('/')) {
    fullUrl = `${PIXABAY_BASE}${url}`;
  }

  fullUrl = await resolveOnlineMediaUrl(fullUrl, headers);
  await resolveSafeExternalUrl(fullUrl, { allowLoopback: false });
  let referer = `${PIXABAY_BASE}/`;
  try { referer = `${new URL(fullUrl).origin}/`; } catch { /* keep default */ }
  const downloadHeaders: Record<string, string> = {
    ...headers,
    'Referer': referer,
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
  };

  const buffer = await fetchBuffer(fullUrl, downloadHeaders, 90000, MAX_DOWNLOAD_BYTES);
  const fs = await import('node:fs');
  fs.writeFileSync(targetPath, buffer);
  return targetPath;
}


// ===== 旧 Splice 第三方代理地址（仅保留协议门禁识别用） =====
// 当前 Splice 检索/试听/导出已全部走 splicerrChannel.ts 的直连管线；
// 这里仅保留旧代理地址识别（isSpliceApiUrl），让任何指向旧代理的遗留链接仍被
// 协议门禁拦截（不能因为换了通道就绕过同意校验）。

const DEFAULT_SPLICE_BASE = 'https://splice.mahui.site';

/** Base URL of the legacy Splice proxy (override with SAMPLERHUB_SPLICE_BASE). */
export function getSpliceBaseUrl(): string {
  return (process.env.SAMPLERHUB_SPLICE_BASE || DEFAULT_SPLICE_BASE).replace(/\/+$/, '');
}

/** True when the URL points at the legacy Splice proxy origin (agreement gate helper). */
export function isSpliceApiUrl(url: string): boolean {
  try {
    return new URL(url).origin === new URL(getSpliceBaseUrl()).origin;
  } catch {
    return false;
  }
}

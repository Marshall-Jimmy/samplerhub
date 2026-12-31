import dns from 'node:dns';
import { tr } from '../utils/i18n';
import {
  classifyAiEndpointHost,
  resolveChatCompletionsUrl,
} from '../../../shared/constants/aiEndpointPolicy';

export interface SafeAiEndpoint {
  /** 已通过字符串策略校验的 chat/completions URL（保留原始 hostname 用于 TLS SNI / Host 头） */
  endpoint: string;
  /** 已校验的解析结果，请求层通过自定义 lookup 绑定到该 IP，防止 DNS rebinding */
  pinnedIp: string;
  family: 4 | 6;
}

export interface SafeExternalUrl {
  url: URL;
  pinnedIp: string;
  family: 4 | 6;
}

/**
 * Node 22 / Electron 44+ 兼容的自定义 DNS lookup：
 * `autoSelectFamily: true` 默认会向 lookup 传入 `{ all: true }`，必须回调对象数组
 * `[{ address, family }]` 而不是 `(err, address, family)`，否则直接抛出 ERR_INVALID_IP_ADDRESS。
 */
export function createPinnedLookup(pinnedIp: string, family: 4 | 6) {
  return (
    _hostname: string,
    options: unknown,
    cb?: (err: NodeJS.ErrnoException | null, address: any, family?: number) => void,
  ) => {
    const callback = typeof options === 'function' ? (options as any) : cb;
    const opts = typeof options === 'object' && options !== null ? (options as { all?: boolean }) : {};
    if (opts.all) {
      callback?.(null, [{ address: pinnedIp, family }]);
    } else {
      callback?.(null, pinnedIp, family);
    }
  };
}

export function stripIpv6Brackets(hostname: string): string {
  return hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
}

/**
 * 通用外部 URL 安全校验（SSRF / DNS Rebinding 防护）：
 * - 仅允许 http / https
 * - 校验主机名与全部 DNS 解析 IP，默认仅放行公网地址（可通过 allowLoopback 放行回环）
 */
export async function resolveSafeExternalUrl(
  rawUrl: string,
  opts: { allowLoopback?: boolean } = {},
): Promise<SafeExternalUrl> {
  let url: URL;
  try {
    url = new URL(String(rawUrl ?? '').trim());
  } catch {
    throw new Error(tr('无效的请求 URL', 'Invalid request URL'));
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(tr('仅允许 http:// 或 https:// 协议请求', 'Only http:// or https:// requests are allowed'));
  }

  const hostKind = classifyAiEndpointHost(url.hostname);
  const allowLoopback = opts.allowLoopback === true;
  if (hostKind !== 'public' && !(allowLoopback && hostKind === 'loopback')) {
    throw new Error(tr('目标地址不允许指向内网、链路本地或本机地址', 'Target address must not be private, link-local or loopback'));
  }

  const lookupHost = stripIpv6Brackets(url.hostname);
  let records: Array<{ address: string; family: number }>;
  try {
    records = await dns.promises.lookup(lookupHost, { all: true, verbatim: true });
  } catch (err) {
    throw new Error(tr(`无法解析目标域名 ${lookupHost}: ${(err as Error).message}`, `Cannot resolve target host ${lookupHost}: ${(err as Error).message}`));
  }
  if (!records || records.length === 0) {
    throw new Error(tr(`目标域名 ${lookupHost} 没有可用的 DNS 记录`, `Target host ${lookupHost} has no usable DNS records`));
  }

  const allowedKind = hostKind === 'loopback' ? 'loopback' : 'public';
  for (const r of records) {
    const ipKind = classifyAiEndpointHost(r.address);
    if (ipKind !== allowedKind) {
      throw new Error(
        `目标域名 ${lookupHost} 解析到不允许的 IP 地址（${r.address}），出于安全考虑已拒绝请求`,
      );
    }
  }

  const first = records[0];
  return {
    url,
    pinnedIp: first.address,
    family: first.family === 6 ? 6 : 4,
  };
}

/**
 * AI 接口地址二次校验：先做主机名字符串策略，再解析 DNS 并校验所有返回 IP。
 * - 公网域名若解析到私网/链路本地/CGNAT/ULA，直接拒绝（防 DNS rebinding / SSRF）
 * - 仅允许 http/https；3xx 重定向不跟随（避免通过跳转绕过校验）
 * - 返回固定 IP，调用方用 Node http(s) 的自定义 lookup 把连接钉在该 IP 上
 */
export async function resolveSafeAiEndpoint(rawBase: string): Promise<SafeAiEndpoint> {
  const endpoint = resolveChatCompletionsUrl(rawBase);
  const url = new URL(endpoint);
  const hostKind = classifyAiEndpointHost(url.hostname);
  if (hostKind !== 'public' && hostKind !== 'loopback') {
    throw new Error(tr('AI 接口地址不允许指向内网或链路本地地址', 'AI endpoint must not be a private or link-local address'));
  }

  const lookupHost = stripIpv6Brackets(url.hostname);
  let records: Array<{ address: string; family: number }>;
  try {
    records = await dns.promises.lookup(lookupHost, { all: true, verbatim: true });
  } catch (err) {
    throw new Error(tr(`无法解析 AI 接口域名 ${lookupHost}: ${(err as Error).message}`, `Cannot resolve AI endpoint host ${lookupHost}: ${(err as Error).message}`));
  }
  if (!records || records.length === 0) {
    throw new Error(tr(`AI 接口域名 ${lookupHost} 没有可用的 DNS 记录`, `AI endpoint host ${lookupHost} has no usable DNS records`));
  }

  const allowedKind = hostKind === 'loopback' ? 'loopback' : 'public';
  for (const r of records) {
    const ipKind = classifyAiEndpointHost(r.address);
    if (ipKind !== allowedKind) {
      throw new Error(
        `AI 接口域名 ${lookupHost} 解析到不允许的 IP 地址（${r.address}），出于安全考虑已拒绝请求`,
      );
    }
  }

  const first = records[0];
  return {
    endpoint,
    pinnedIp: first.address,
    family: first.family === 6 ? 6 : 4,
  };
}

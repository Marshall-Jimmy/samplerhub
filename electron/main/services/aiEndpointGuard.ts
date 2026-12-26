import dns from 'node:dns';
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
    throw new Error('AI 接口地址不允许指向内网或链路本地地址');
  }

  let records: Array<{ address: string; family: number }>;
  try {
    records = await dns.promises.lookup(url.hostname, { all: true, verbatim: true });
  } catch (err) {
    throw new Error(`无法解析 AI 接口域名 ${url.hostname}: ${(err as Error).message}`);
  }
  if (!records || records.length === 0) {
    throw new Error(`AI 接口域名 ${url.hostname} 没有可用的 DNS 记录`);
  }

  const allowedKind = hostKind === 'loopback' ? 'loopback' : 'public';
  for (const r of records) {
    const ipKind = classifyAiEndpointHost(r.address);
    if (ipKind !== allowedKind) {
      throw new Error(
        `AI 接口域名 ${url.hostname} 解析到不允许的 IP 地址（${r.address}），出于安全考虑已拒绝请求`,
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

/**
 * AI 接口地址（Base URL）安全策略：主进程发起请求前强制校验，渲染层仅用于输入提示。
 * - 仅允许 http / https；
 * - 拒绝内网（RFC1918）、链路本地（169.254/16、fe80::/10，含云元数据地址）、CGNAT（100.64/10）、
 *   IPv6 ULA（fc00::/7）以及单标签内网主机名，防止被诱导把 API Key / 提示词发往局域网地址；
 * - 放行本机回环（localhost / *.localhost / 127.0.0.0/8 / ::1 / ::ffff:127.x）以继续支持本地 Ollama。
 */
export type AiEndpointHostKind = 'public' | 'loopback' | 'private' | 'invalid'

function parseIpv4(host: string): number[] | null {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (!match) return null
  const parts = match.slice(1).map(Number)
  return parts.every((n) => n >= 0 && n <= 255) ? parts : null
}

export function classifyAiEndpointHost(rawHost: string): AiEndpointHostKind {
  if (typeof rawHost !== 'string' || !rawHost) return 'invalid'
  let host = rawHost.trim().toLowerCase()
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1)
  host = host.replace(/\.+$/, '')
  if (!host) return 'invalid'

  // IPv4-mapped IPv6（::ffff:192.168.1.10）
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(host)
  if (mapped) return classifyAiEndpointHost(mapped[1])

  if (host === 'localhost' || host.endsWith('.localhost')) return 'loopback'

  const v4 = parseIpv4(host)
  if (v4) {
    const [a, b] = v4
    if (a === 127) return 'loopback'
    if (a === 0 || a === 10) return 'private' // 0.0.0.0/8、10/8
    if (a === 172 && b >= 16 && b <= 31) return 'private'
    if (a === 192 && b === 168) return 'private'
    if (a === 169 && b === 254) return 'private' // link-local / 云元数据
    if (a === 100 && b >= 64 && b <= 127) return 'private' // CGNAT（含部分云内网段）
    return 'public'
  }

  if (host.includes(':')) {
    if (host === '::1' || host === '0:0:0:0:0:0:0:1') return 'loopback'
    if (host === '::') return 'private'
    if (/^f[cd][0-9a-f]{0,2}:/.test(host)) return 'private' // fc00::/7 ULA
    if (/^fe[89ab][0-9a-f]?:/.test(host)) return 'private' // fe80::/10 link-local
    return 'public'
  }

  // 无点号的主机名（如 http://nas:8080）只会在本机 hosts / 内网 DNS 生效
  if (!host.includes('.')) return 'private'
  return 'public'
}

export function classifyAiEndpointUrl(rawBase: string): AiEndpointHostKind {
  try {
    const parsed = new URL(String(rawBase ?? '').trim())
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return 'invalid'
    return classifyAiEndpointHost(parsed.hostname)
  } catch {
    return 'invalid'
  }
}

export function resolveChatCompletionsUrl(rawBase: string): string {
  const trimmed = String(rawBase ?? '').trim().replace(/\/+$/, '')
  if (!trimmed) throw new Error('请填写 API 接口地址（Base URL）')
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error('API 接口地址格式不正确')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('API 接口地址仅支持 http:// 或 https://')
  }
  const kind = classifyAiEndpointHost(parsed.hostname)
  if (kind === 'private') {
    throw new Error('AI 接口地址不允许指向内网或链路本地地址（仅支持公网地址，或 localhost / 127.0.0.1 等本机回环地址用于本地模型）')
  }
  if (kind === 'invalid') {
    throw new Error('API 接口地址格式不正确')
  }
  if (trimmed.endsWith('/chat/completions')) return trimmed
  return `${trimmed}/chat/completions`
}

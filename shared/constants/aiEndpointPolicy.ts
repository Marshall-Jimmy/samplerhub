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

function classifyIpv4Octets(v4: number[]): AiEndpointHostKind {
  const [a, b, c] = v4
  if (a === 127) return 'loopback'
  if (a === 0 || a === 10) return 'private' // 0.0.0.0/8, 10/8
  if (a === 100 && b >= 64 && b <= 127) return 'private' // CGNAT 100.64.0.0/10
  if (a === 169 && b === 254) return 'private' // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return 'private' // RFC1918
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return 'private' // IETF protocol / TEST-NET-1
  if (a === 192 && b === 168) return 'private' // RFC1918
  if (a === 198 && (b === 18 || b === 19)) return 'private' // benchmarking 198.18.0.0/15
  if (a === 198 && b === 51 && c === 100) return 'private' // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return 'private' // TEST-NET-3
  if (a >= 224) return 'private' // multicast 224.0.0.0/4 & reserved 240.0.0.0/4
  return 'public'
}

/** Parse an IPv6 literal (without brackets/zone) into 8 16-bit hextets. */
function parseIpv6ToHextets(addr: string): number[] | null {
  if (!addr) return null
  const halves = addr.split('::')
  if (halves.length > 2) return null

  const parseSide = (side: string): number[] | null => {
    if (!side) return []
    const parts = side.split(':')
    const out: number[] = []
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]
      if (!part) return null
      if (part.includes('.')) {
        if (i !== parts.length - 1) return null
        const v4 = parseIpv4(part)
        if (!v4) return null
        out.push(((v4[0] << 8) | v4[1]) & 0xffff, ((v4[2] << 8) | v4[3]) & 0xffff)
      } else {
        if (!/^[0-9a-f]{1,4}$/i.test(part)) return null
        out.push(parseInt(part, 16))
      }
    }
    return out
  }

  const left = parseSide(halves[0])
  if (!left) return null
  if (halves.length === 1) {
    return left.length === 8 ? left : null
  }
  const right = parseSide(halves[1])
  if (!right) return null
  const missing = 8 - (left.length + right.length)
  if (missing < 1) return null
  return [...left, ...new Array<number>(missing).fill(0), ...right]
}

function octetsFromHextets(hi: number, lo: number): number[] {
  return [(hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff]
}

function classifyIpv6(host: string): AiEndpointHostKind {
  // Zone IDs (e.g. fe80::1%eth0) are strictly local-scoped
  if (host.includes('%')) return 'private'
  const h = parseIpv6ToHextets(host)
  if (!h) return 'invalid'

  const allZeroPrefix = (count: number) => h.slice(0, count).every((v) => v === 0)

  // :: unspecified
  if (allZeroPrefix(8)) return 'private'
  // ::1 loopback
  if (allZeroPrefix(7) && h[7] === 1) return 'loopback'
  // ::ffff:0:0/96 IPv4-mapped IPv6 (covers ::ffff:169.254.169.254 AND ::ffff:a9fe:a9fe)
  if (allZeroPrefix(5) && h[5] === 0xffff) {
    return classifyIpv4Octets(octetsFromHextets(h[6], h[7]))
  }
  // ::ffff:0:0:0/96 IPv4-translated / SIIT
  if (allZeroPrefix(4) && h[4] === 0xffff && h[5] === 0) {
    return classifyIpv4Octets(octetsFromHextets(h[6], h[7]))
  }
  // ::/96 deprecated IPv4-compatible
  if (allZeroPrefix(6)) {
    const kind = classifyIpv4Octets(octetsFromHextets(h[6], h[7]))
    return kind === 'loopback' ? 'private' : kind
  }
  // 64:ff9b::/96 NAT64 well-known prefix
  if (h[0] === 0x0064 && h[1] === 0xff9b && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0) {
    const kind = classifyIpv4Octets(octetsFromHextets(h[6], h[7]))
    return kind === 'loopback' ? 'private' : kind
  }
  // 64:ff9b:1::/48 NAT64 local-use prefix
  if (h[0] === 0x0064 && h[1] === 0xff9b && h[2] === 1) return 'private'
  // 2002::/16 6to4
  if (h[0] === 0x2002) {
    const kind = classifyIpv4Octets(octetsFromHextets(h[1], h[2]))
    return kind === 'loopback' ? 'private' : kind
  }
  // 0100::/64 discard prefix
  if (h[0] === 0x0100 && h[1] === 0 && h[2] === 0 && h[3] === 0) return 'private'
  // 2001:0::/32 Teredo, 2001:db8::/32 documentation
  if (h[0] === 0x2001 && (h[1] === 0 || h[1] === 0x0db8)) return 'private'
  // fc00::/7 ULA
  if ((h[0] & 0xfe00) === 0xfc00) return 'private'
  // fe80::/10 link-local
  if ((h[0] & 0xffc0) === 0xfe80) return 'private'
  // fec0::/10 deprecated site-local
  if ((h[0] & 0xffc0) === 0xfec0) return 'private'
  // ff00::/8 multicast
  if ((h[0] & 0xff00) === 0xff00) return 'private'
  return 'public'
}

export function classifyAiEndpointHost(rawHost: string): AiEndpointHostKind {
  if (typeof rawHost !== 'string' || !rawHost) return 'invalid'
  let host = rawHost.trim().toLowerCase()
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1)
  host = host.replace(/\.+$/, '')
  if (!host) return 'invalid'

  if (host === 'localhost' || host.endsWith('.localhost')) return 'loopback'

  const v4 = parseIpv4(host)
  if (v4) return classifyIpv4Octets(v4)

  if (host.includes(':')) return classifyIpv6(host)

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

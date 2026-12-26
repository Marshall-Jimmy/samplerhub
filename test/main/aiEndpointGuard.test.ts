import { beforeEach, describe, expect, it, vi } from 'vitest';
import dns from 'node:dns';
import { resolveSafeAiEndpoint } from '../../electron/main/services/aiEndpointGuard';

vi.mock('node:dns', () => ({
  default: { promises: { lookup: vi.fn() } },
}));

const lookup = vi.mocked(dns.promises.lookup);

describe('AI endpoint DNS guard (SSRF / DNS rebinding)', () => {
  beforeEach(() => {
    lookup.mockReset();
  });

  it('allows a public hostname resolving only to public IPs and pins the first address', async () => {
    lookup.mockResolvedValue([
      { address: '140.82.112.3', family: 4 },
      { address: '104.16.0.1', family: 4 },
    ] as any);
    const safe = await resolveSafeAiEndpoint('https://api.openai.com/v1');
    expect(safe.endpoint).toBe('https://api.openai.com/v1/chat/completions');
    expect(safe.pinnedIp).toBe('140.82.112.3');
    expect(safe.family).toBe(4);
    expect(lookup).toHaveBeenCalledWith('api.openai.com', { all: true, verbatim: true });
  });

  it('rejects a public hostname resolving to private / link-local / loopback IPs', async () => {
    for (const ip of ['127.0.0.1', '10.0.0.8', '169.254.169.254', '100.64.0.1', '::1', 'fd00::1']) {
      lookup.mockResolvedValue([{ address: ip, family: ip.includes(':') ? 6 : 4 }] as any);
      await expect(resolveSafeAiEndpoint('https://evil.example.com/v1'), ip).rejects.toThrow(/不允许的 IP/);
    }
  });

  it('rejects mixed public + private DNS results', async () => {
    lookup.mockResolvedValue([
      { address: '93.184.216.34', family: 4 },
      { address: '192.168.1.10', family: 4 },
    ] as any);
    await expect(resolveSafeAiEndpoint('https://example.com/v1')).rejects.toThrow(/不允许的 IP/);
  });

  it('allows loopback hostnames only when they resolve exclusively to loopback', async () => {
    lookup.mockResolvedValue([{ address: '127.0.0.1', family: 4 }] as any);
    const safe = await resolveSafeAiEndpoint('http://localhost:11434/v1');
    expect(safe.pinnedIp).toBe('127.0.0.1');

    lookup.mockResolvedValue([{ address: '192.168.1.5', family: 4 }] as any);
    await expect(resolveSafeAiEndpoint('http://localhost:11434/v1')).rejects.toThrow(/不允许的 IP/);
  });

  it('rejects private hostnames before DNS lookup and surfaces DNS failures', async () => {
    await expect(resolveSafeAiEndpoint('http://192.168.1.10/v1')).rejects.toThrow(/内网/);
    expect(lookup).not.toHaveBeenCalled();

    lookup.mockRejectedValue(new Error('ENOTFOUND'));
    await expect(resolveSafeAiEndpoint('https://api.openai.com/v1')).rejects.toThrow(/无法解析/);

    lookup.mockResolvedValue([] as any);
    await expect(resolveSafeAiEndpoint('https://api.openai.com/v1')).rejects.toThrow(/没有可用的 DNS/);
  });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';
import dns from 'node:dns';
import {
  createPinnedLookup,
  resolveSafeAiEndpoint,
  resolveSafeExternalUrl,
  stripIpv6Brackets,
} from '../../electron/main/services/aiEndpointGuard';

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

  it('createPinnedLookup handles both single-entry and all:true modes', async () => {
    const pinnedLookup = createPinnedLookup('93.184.216.34', 4);
    const single = await new Promise<{ address: string; family: number }>((resolve, reject) => {
      pinnedLookup('example.com', {}, (err, address, family) => {
        if (err) reject(err);
        else resolve({ address: address as string, family: family as number });
      });
    });
    expect(single).toEqual({ address: '93.184.216.34', family: 4 });

    const all = await new Promise<Array<{ address: string; family: number }>>((resolve, reject) => {
      pinnedLookup('example.com', { all: true }, (err, addresses) => {
        if (err) reject(err);
        else resolve(addresses as Array<{ address: string; family: number }>);
      });
    });
    expect(all).toEqual([{ address: '93.184.216.34', family: 4 }]);
  });

  it('stripIpv6Brackets strips surrounding brackets only', () => {
    expect(stripIpv6Brackets('[2001:db8::1]')).toBe('2001:db8::1');
    expect(stripIpv6Brackets('2001:db8::1')).toBe('2001:db8::1');
    expect(stripIpv6Brackets('api.openai.com')).toBe('api.openai.com');
  });

  it('resolveSafeExternalUrl blocks loopback/private targets and allows public targets', async () => {
    await expect(resolveSafeExternalUrl('http://127.0.0.1:8080/x', { allowLoopback: false })).rejects.toThrow();
    await expect(resolveSafeExternalUrl('http://[::ffff:a9fe:a9fe]/latest', { allowLoopback: false })).rejects.toThrow();
    await expect(resolveSafeExternalUrl('http://10.0.0.1/secret', { allowLoopback: false })).rejects.toThrow();
    expect(lookup).not.toHaveBeenCalled();

    lookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }] as any);
    const safe = await resolveSafeExternalUrl('https://example.com/audio.mp3', { allowLoopback: false });
    expect(safe.pinnedIp).toBe('93.184.216.34');
    expect(safe.family).toBe(4);
  });
});

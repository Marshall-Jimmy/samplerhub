import { beforeEach, describe, expect, it, vi } from 'vitest';

function installLocalStorageStub() {
  const mem = new Map<string, string>();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => (mem.has(k) ? mem.get(k)! : null),
    setItem: (k: string, v: string) => { mem.set(k, String(v)); },
    removeItem: (k: string) => { mem.delete(k); },
    clear: () => { mem.clear(); },
    key: (i: number) => Array.from(mem.keys())[i] ?? null,
    get length() { return mem.size; },
  };
}

const availability = (over: Partial<{
  spliceAccepted: boolean;
  spliceVersion: string;
  freesoundConfigured: boolean;
  pixabayConfigured: boolean;
  availableChannels: Array<'splice' | 'lotsofsounds' | 'freesound' | 'pixabay' | 'snddev'>;
}> = {}) => ({
  spliceAccepted: false,
  spliceVersion: '1.0',
  freesoundConfigured: false,
  pixabayConfigured: false,
  availableChannels: ['lotsofsounds'] as Array<'splice' | 'lotsofsounds' | 'freesound' | 'pixabay' | 'snddev'>,
  ...over,
});

describe('online channel gate plan (sanitizeChannelsForRun)', () => {
  beforeEach(() => {
    vi.resetModules();
    installLocalStorageStub();
  });

  it('drops splice and flags spliceBlocked when the agreement is not accepted', async () => {
    const { sanitizeChannelsForRun } = await import('../../src/services/stacks/onlineStacksSource');
    const plan = sanitizeChannelsForRun(['splice', 'lotsofsounds'], availability());
    expect(plan).toEqual({ channels: ['lotsofsounds'], spliceBlocked: true });
  });

  it('keeps splice when accepted and falls back when nothing remains', async () => {
    const { sanitizeChannelsForRun } = await import('../../src/services/stacks/onlineStacksSource');
    const accepted = sanitizeChannelsForRun(['splice'], availability({ spliceAccepted: true, availableChannels: ['splice', 'lotsofsounds'] }));
    expect(accepted).toEqual({ channels: ['splice'], spliceBlocked: false });

    const blockedOnly = sanitizeChannelsForRun(['splice'], availability());
    expect(blockedOnly).toEqual({ channels: ['lotsofsounds'], spliceBlocked: true });
  });

  it('filters key-gated channels that are not configured', async () => {
    const { sanitizeChannelsForRun } = await import('../../src/services/stacks/onlineStacksSource');
    const plan = sanitizeChannelsForRun(['freesound', 'pixabay', 'lotsofsounds'], availability({ freesoundConfigured: true }));
    expect(plan).toEqual({ channels: ['freesound', 'lotsofsounds'], spliceBlocked: false });
  });

  it('auto mode uses available channels, never returning an empty list', async () => {
    const { sanitizeChannelsForRun } = await import('../../src/services/stacks/onlineStacksSource');
    expect(sanitizeChannelsForRun('auto', availability({ availableChannels: ['lotsofsounds', 'pixabay'] })))
      .toEqual({ channels: ['lotsofsounds', 'pixabay'], spliceBlocked: false });
    expect(sanitizeChannelsForRun('auto', availability({ availableChannels: [] })))
      .toEqual({ channels: ['lotsofsounds'], spliceBlocked: false });
  });
});

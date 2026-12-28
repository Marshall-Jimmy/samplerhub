import { describe, expect, it } from 'vitest';
import {
  CONFIG_STORAGE_KEYS,
  applyConfigImport,
  buildConfigExport,
  type ConfigStorage,
} from '../../src/utils/configPort';

function createFakeStorage(initial: Record<string, string> = {}) {
  const data = new Map<string, string>(Object.entries(initial));
  const storage: ConfigStorage = {
    getItem: (key) => (data.has(key) ? data.get(key)! : null),
    setItem: (key, value) => {
      data.set(key, value);
    },
  };
  return { storage, data };
}

describe('configPort', () => {
  it('exports every known persisted store as raw localStorage strings', () => {
    const settings = JSON.stringify({ state: { theme: 'glass-dark' }, version: 1 });
    const shortcuts = JSON.stringify({ state: { shortcuts: { playPause: 'Space' } }, version: 0 });
    const { storage } = createFakeStorage({
      'samplerhub-settings': settings,
      'samplerhub-shortcuts': shortcuts,
      'unrelated-key': 'ignored',
    });

    const payload = buildConfigExport(storage);

    expect(payload.version).toBe(2);
    expect(typeof payload.exportedAt).toBe('string');
    expect(payload.configs).toEqual({
      'samplerhub-settings': settings,
      'samplerhub-shortcuts': shortcuts,
    });
  });

  it('returns an empty snapshot (not a crash) when storage is unavailable', () => {
    const payload = buildConfigExport(null);
    expect(payload).toMatchObject({ version: 2, configs: {} });
    expect(Object.keys(payload)).toEqual(['version', 'exportedAt', 'configs']);
  });

  it('round-trips an export into a fresh storage, overwriting existing values', () => {
    const { storage: source } = createFakeStorage({
      'samplerhub-settings': JSON.stringify({ state: { theme: 'glass-dark' }, version: 1 }),
      'library-settings': JSON.stringify({ state: { viewMode: 'grid' }, version: 0 }),
    });
    const payload = buildConfigExport(source);

    const { storage: target, data } = createFakeStorage({
      'samplerhub-settings': JSON.stringify({ state: { theme: 'glass-light' }, version: 1 }),
    });
    const stats = applyConfigImport(target, payload);

    expect(stats).toEqual({ imported: 2, skipped: 0 });
    expect(data.get('samplerhub-settings')).toBe(payload.configs['samplerhub-settings']);
    expect(data.get('library-settings')).toBe(payload.configs['library-settings']);
  });

  it('accepts legacy object values by serializing them', () => {
    const { storage, data } = createFakeStorage();
    const stats = applyConfigImport(storage, {
      version: 1,
      configs: { 'samplerhub-shortcuts': { shortcuts: { playPause: 'Enter' } } },
    });
    expect(stats).toEqual({ imported: 1, skipped: 0 });
    expect(JSON.parse(data.get('samplerhub-shortcuts')!)).toEqual({ shortcuts: { playPause: 'Enter' } });
  });

  it('skips unknown keys, invalid JSON, non-object and oversized entries', () => {
    const { storage, data } = createFakeStorage();
    const oversized = JSON.stringify({ state: { blob: 'x'.repeat(2 * 1024 * 1024 + 10) } });
    const stats = applyConfigImport(storage, {
      configs: {
        'samplerhub-library': JSON.stringify({ legacy: true }), // 旧键，不在白名单
        'samplerhub-settings': '{broken json',
        'samplerhub-profile': 12345,
        'samplerhub-stacks-v1': oversized,
        'samplerhub-pitches': JSON.stringify({ state: { pitches: {} }, version: 0 }),
      },
    });

    expect(stats).toEqual({ imported: 1, skipped: 4 });
    expect(data.size).toBe(1);
    expect(data.has('samplerhub-pitches')).toBe(true);
    // 损坏内容绝不能落进 localStorage
    expect(data.has('samplerhub-settings')).toBe(false);
  });

  it('ignores malformed payloads and never throws', () => {
    const { storage, data } = createFakeStorage();
    expect(applyConfigImport(storage, null)).toEqual({ imported: 0, skipped: 0 });
    expect(applyConfigImport(storage, 'not-an-object')).toEqual({ imported: 0, skipped: 0 });
    expect(applyConfigImport(storage, { configs: [] })).toEqual({ imported: 0, skipped: 0 });
    expect(applyConfigImport(null, { configs: { 'samplerhub-settings': '{}' } })).toEqual({ imported: 0, skipped: 0 });
    expect(data.size).toBe(0);
  });

  it('lists exactly the stores that currently use zustand persist', () => {
    expect([...CONFIG_STORAGE_KEYS]).toEqual([
      'samplerhub-settings',
      'samplerhub-shortcuts',
      'samplerhub-pitches',
      'samplerhub-profile',
      'library-settings',
      'search-history',
      'samplerhub-stacks-v1',
    ]);
  });

  it('strips plaintext API keys from samplerhub-settings during both export and import', () => {
    const leakySettings = JSON.stringify({
      state: {
        theme: 'glass-dark',
        aiConfig: { provider: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-leak', model: 'gpt-4o-mini' },
        freesoundApiKey: 'fs-leak',
        pixabayApiKey: 'px-leak',
      },
      version: 1,
    });
    const { storage: source } = createFakeStorage({ 'samplerhub-settings': leakySettings });
    const exported = buildConfigExport(source);
    expect(exported.configs['samplerhub-settings']).not.toContain('sk-leak');
    expect(exported.configs['samplerhub-settings']).not.toContain('fs-leak');
    expect(exported.configs['samplerhub-settings']).not.toContain('px-leak');
    expect(JSON.parse(exported.configs['samplerhub-settings']).state.theme).toBe('glass-dark');

    const { storage: target, data } = createFakeStorage();
    const stats = applyConfigImport(target, { version: 2, configs: { 'samplerhub-settings': leakySettings } });
    expect(stats).toEqual({ imported: 1, skipped: 0 });
    const written = data.get('samplerhub-settings') ?? '';
    expect(written).not.toContain('sk-leak');
    expect(written).not.toContain('fs-leak');
    expect(written).not.toContain('px-leak');
  });
});

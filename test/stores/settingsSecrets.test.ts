import { afterEach, describe, expect, it, vi } from 'vitest';

type StoreModule = typeof import('../../src/stores/settingsStore');

function installLocalStorageStub() {
  const mem = new Map<string, string>();
  const storage = {
    getItem: (k: string) => (mem.has(k) ? mem.get(k)! : null),
    setItem: (k: string, v: string) => { mem.set(k, String(v)); },
    removeItem: (k: string) => { mem.delete(k); },
    clear: () => { mem.clear(); },
    key: (i: number) => Array.from(mem.keys())[i] ?? null,
    get length() { return mem.size; },
  };
  (globalThis as { localStorage?: unknown }).localStorage = storage;
  return storage;
}

async function loadStore(): Promise<StoreModule> {
  vi.resetModules();
  return import('../../src/stores/settingsStore');
}

describe('settingsStore AI secret handling', () => {
  afterEach(() => {
    delete (globalThis as { window?: unknown }).window;
    delete (globalThis as { localStorage?: unknown }).localStorage;
  });

  it('keeps apiKey in memory state but strips it from the persisted snapshot', async () => {
    const storage = installLocalStorageStub();
    const mod = await loadStore();
    mod.useSettingsStore.getState().setAiConfig({ apiKey: 'sk-should-not-persist', model: 'gpt-test' });

    const state = mod.useSettingsStore.getState();
    expect(state.aiConfig.apiKey).toBe('sk-should-not-persist');
    expect(state.aiConfig.model).toBe('gpt-test');

    const snapshot = mod.useSettingsStore.persist.getOptions().partialize?.(state) as
      | { aiConfig: { apiKey: string; model: string } }
      | undefined;
    expect(snapshot?.aiConfig.apiKey).toBe('');
    expect(snapshot?.aiConfig.model).toBe('gpt-test');
    expect(JSON.stringify(snapshot)).not.toContain('sk-should-not-persist');

    // 真实写入 localStorage 的快照同样不含明文 Key
    const persistedRaw = storage.getItem('samplerhub-settings') ?? '';
    expect(persistedRaw).not.toContain('sk-should-not-persist');
  });

  it('migrates a legacy plaintext key out of localStorage instead of keeping it', async () => {
    const storage = installLocalStorageStub();
    storage.setItem('samplerhub-settings', JSON.stringify({
      state: {
        theme: 'glass-dark',
        aiConfig: { provider: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-legacy-plain', model: 'gpt-4o-mini' },
      },
      version: 1,
    }));
    const mod = await loadStore();
    // merge 捕获旧 Key 且不再放入 state
    expect(mod.useSettingsStore.getState().aiConfig.apiKey).toBe('');
    expect(mod.takeLegacyAiApiKey()).toBe('sk-legacy-plain');
    expect(mod.takeLegacyAiApiKey()).toBe('');
    // 其他持久化偏好照常恢复
    expect(mod.useSettingsStore.getState().theme).toBe('glass-dark');
  });

  it('writes apiKey changes to main-process secret storage via secret:set IPC', async () => {
    installLocalStorageStub();
    const invoke = vi.fn().mockResolvedValue({
      success: true,
      data: { persisted: true, value: '', deleted: true },
    });
    (globalThis as { window?: unknown }).window = { electronAPI: { invoke } };
    const mod = await loadStore();

    mod.useSettingsStore.getState().setAiConfig({ apiKey: 'sk-ipc' });
    await vi.waitFor(() => {
      expect(invoke).toHaveBeenCalledWith('secret:set', { key: mod.AI_API_KEY_SECRET, value: 'sk-ipc' });
    });

    invoke.mockClear();
    mod.useSettingsStore.getState().setAiConfig({ baseUrl: 'https://api.example.com/v1' });
    await Promise.resolve();
    await Promise.resolve();
    expect(invoke).not.toHaveBeenCalled();
  });

  it('default config never contains a hardcoded key', async () => {
    installLocalStorageStub();
    const mod = await loadStore();
    expect(mod.DEFAULT_AI_CONFIG.apiKey).toBe('');
  });

  it('strips freesoundApiKey and pixabayApiKey from localStorage and persists them via secret:set', async () => {
    const storage = installLocalStorageStub();
    const invoke = vi.fn().mockResolvedValue({
      success: true,
      data: { persisted: true, value: '', deleted: true },
    });
    (globalThis as { window?: unknown }).window = { electronAPI: { invoke } };
    const mod = await loadStore();

    mod.useSettingsStore.getState().setFreesoundApiKey('fs-secret-123');
    mod.useSettingsStore.getState().setPixabayApiKey('px-secret-456');

    expect(mod.useSettingsStore.getState().freesoundApiKey).toBe('fs-secret-123');
    expect(mod.useSettingsStore.getState().pixabayApiKey).toBe('px-secret-456');

    const persistedRaw = storage.getItem('samplerhub-settings') ?? '';
    expect(persistedRaw).not.toContain('fs-secret-123');
    expect(persistedRaw).not.toContain('px-secret-456');

    await vi.waitFor(() => {
      expect(invoke).toHaveBeenCalledWith('secret:set', { key: mod.FREESOUND_API_KEY_SECRET, value: 'fs-secret-123' });
      expect(invoke).toHaveBeenCalledWith('secret:set', { key: mod.PIXABAY_API_KEY_SECRET, value: 'px-secret-456' });
    });
  });

  it('migrates legacy plaintext freesoundApiKey and pixabayApiKey out of localStorage', async () => {
    const storage = installLocalStorageStub();
    storage.setItem('samplerhub-settings', JSON.stringify({
      state: {
        freesoundApiKey: 'legacy-fs',
        pixabayApiKey: 'legacy-px',
      },
      version: 1,
    }));
    const mod = await loadStore();
    expect(mod.useSettingsStore.getState().freesoundApiKey).toBe('');
    expect(mod.useSettingsStore.getState().pixabayApiKey).toBe('');
    expect(mod.takeLegacyOnlineApiKeys()).toEqual({ freesound: 'legacy-fs', pixabay: 'legacy-px' });
    expect(mod.takeLegacyOnlineApiKeys()).toEqual({ freesound: '', pixabay: '' });
  });
});

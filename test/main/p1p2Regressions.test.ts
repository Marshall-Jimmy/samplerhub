import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: {
    getPath: () => process.cwd(),
  },
  net: {
    fetch: vi.fn(),
  },
  protocol: {
    handle: vi.fn(),
  },
}));

import { getCachedPreview, storePreviewInCache } from '../../electron/main/services/onlineSampleApi';

const root = path.resolve(__dirname, '..', '..');

describe('P1/P2 regressions', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('evicts oldest preview cache entries when total size exceeds 120 MB', () => {
    vi.useFakeTimers();
    const fiftyMb = 50 * 1024 * 1024;

    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    storePreviewInCache('k1', Buffer.alloc(fiftyMb), 'audio/wav');

    vi.advanceTimersByTime(1000);
    storePreviewInCache('k2', Buffer.alloc(fiftyMb), 'audio/wav');

    vi.advanceTimersByTime(1000);
    storePreviewInCache('k3', Buffer.alloc(fiftyMb), 'audio/wav');

    expect(getCachedPreview('k1')).toBeNull();
    expect(getCachedPreview('k2')).not.toBeNull();
    expect(getCachedPreview('k3')).not.toBeNull();
  });

  it('fileWatcher handles ENOENT and ENOTDIR via isMissingFileError', () => {
    const src = fs.readFileSync(path.join(root, 'electron/main/services/fileWatcher.ts'), 'utf8');
    expect(src).toMatch(/isMissingFileError/);
    expect(src).toContain('ENOENT');
    expect(src).toContain('ENOTDIR');
  });

  it('ipcSamples quotes FTS5 prefix terms and uses notInArray for orphan cleanup', () => {
    const src = fs.readFileSync(path.join(root, 'electron/main/services/ipcSamples.ts'), 'utf8');
    expect(src).toContain('"${t}"*');
    expect(src).toContain('notInArray');
  });

  it('audioFeatureExtractor uses execFileSync and randomUUID instead of execSync', () => {
    const src = fs.readFileSync(path.join(root, 'electron/main/services/audioFeatureExtractor.ts'), 'utf8');
    expect(src).toContain('execFileSync');
    expect(src).not.toMatch(/\bexecSync\b/);
    expect(src).toContain('randomUUID');
  });

  it('ipcAudio validates EXPORT_SELECTION paths with resolveAllowedMediaPath without silent copyFileSync fallback', () => {
    const src = fs.readFileSync(path.join(root, 'electron/main/services/ipcAudio.ts'), 'utf8');
    const start = src.indexOf('IPC_CHANNELS.EXPORT_SELECTION');
    expect(start).toBeGreaterThanOrEqual(0);
    const block = src.slice(start, start + 1500);
    expect(block).toContain('resolveAllowedMediaPath');
    expect(block).not.toContain('copyFileSync');
  });
});

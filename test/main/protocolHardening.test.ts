import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

let mockedFolders: Array<{ path: string }> = [];
vi.mock('../../electron/main/services/database', () => ({
  getDatabase: () => ({
    select: () => ({ from: () => ({ all: () => mockedFolders }) }),
  }),
}));
vi.mock('../../drizzle/schema', () => ({ watchedFolders: {} }));

import {
  ALLOWED_AUDIO_EXTENSIONS,
  getAllowedAudioRoots,
  invalidateAllowedAudioRoots,
  resolveAllowedMediaPath,
} from '../../electron/main/services/audioRootWhitelist';

const root = path.resolve(__dirname, '..', '..');
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('protocol hardening', () => {
  beforeEach(() => {
    invalidateAllowedAudioRoots();
    mockedFolders = [];
  });

  it('local-audio whitelist cache is invalidated immediately when folders change', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'samplerhub-audio-root-'));
    try {
      const expected = await fs.promises.realpath(dir);
      mockedFolders = [{ path: dir }];
      expect(await getAllowedAudioRoots()).toEqual([expected]);
      mockedFolders = [];
      // 未失效时仍返回缓存；失效后立刻反映目录移除
      expect(await getAllowedAudioRoots()).toEqual([expected]);
      invalidateAllowedAudioRoots();
      expect(await getAllowedAudioRoots()).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('ipcFolders invalidates the whitelist on add/remove watched folder', () => {
    const src = read('electron/main/services/ipcFolders.ts');
    for (const channel of ['ADD_WATCHED_FOLDER', 'REMOVE_WATCHED_FOLDER']) {
      const start = src.indexOf(`ipcMain.handle(IPC_CHANNELS.${channel},`);
      expect(start).toBeGreaterThanOrEqual(0);
      const end = src.indexOf('\n  });', start);
      expect(src.slice(start, end), `${channel} 应失效 local-audio 白名单`).toContain('invalidateAllowedAudioRoots()');
    }
  });

  it('online-preview protocol does not use wildcard CORS', () => {
    const src = read('electron/main/services/onlineSampleApi.ts');
    expect(src).not.toContain("'Access-Control-Allow-Origin': '*'");
    expect(src).toContain('Forbidden: disallowed origin');
    expect(src).toContain("origin === 'null'");
  });

  it('resolveAllowedMediaPath enforces whitelist, extension, and rejects UNC paths', async () => {
    const allowedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'samplerhub-media-ok-'));
    const otherDir = fs.mkdtempSync(path.join(os.tmpdir(), 'samplerhub-media-no-'));
    const okAudio = path.join(allowedDir, 'kick.wav');
    const badExt = path.join(allowedDir, 'notes.txt');
    const badDb = path.join(allowedDir, 'library.db');
    const outsideAudio = path.join(otherDir, 'snare.wav');
    fs.writeFileSync(okAudio, 'RIFF');
    fs.writeFileSync(badExt, 'hello');
    fs.writeFileSync(badDb, 'sqlite');
    fs.writeFileSync(outsideAudio, 'RIFF');
    try {
      mockedFolders = [{ path: allowedDir }];
      const expected = await fs.promises.realpath(okAudio);
      expect(await resolveAllowedMediaPath(okAudio, { allowedExts: ALLOWED_AUDIO_EXTENSIONS })).toBe(expected);
      await expect(resolveAllowedMediaPath(badExt, { allowedExts: ALLOWED_AUDIO_EXTENSIONS })).rejects.toThrow(/Forbidden|extension|Invalid/i);
      await expect(resolveAllowedMediaPath(badDb, { allowedExts: ALLOWED_AUDIO_EXTENSIONS })).rejects.toThrow(/Forbidden|extension|Invalid/i);
      await expect(resolveAllowedMediaPath(outsideAudio, { allowedExts: ALLOWED_AUDIO_EXTENSIONS })).rejects.toThrow(/Forbidden|whitelist/i);
      await expect(resolveAllowedMediaPath('\\\\evil-host\\share\\a.wav', { allowedExts: ALLOWED_AUDIO_EXTENSIONS })).rejects.toThrow(/Forbidden|UNC|Invalid/i);
    } finally {
      fs.rmSync(allowedDir, { recursive: true, force: true });
      fs.rmSync(otherDir, { recursive: true, force: true });
    }
  });

  it('local-audio protocol enables streaming and rejects non-empty hostname/UNC', () => {
    const src = read('electron/main/index.ts');
    expect(src).toMatch(/scheme:\s*'local-audio'[\s\S]*?stream:\s*true/);
    expect(src).toContain('if (parsedUrl.hostname)');
    expect(src).toContain('Forbidden: remote or UNC hosts are not allowed');
  });
});

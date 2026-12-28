// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'samplerhub-dragtest-'));

vi.mock('node:dns', () => ({
  default: { promises: { lookup: vi.fn().mockResolvedValue([{ address: '93.184.216.34', family: 4 }]) } },
}));

vi.mock('electron', () => ({
  app: { getPath: () => tmpRoot },
  net: { fetch: vi.fn() },
  protocol: { handle: vi.fn(), registerSchemesAsPrivileged: vi.fn() },
}));

import { prepareOnlineDragFile, resolveDragToken } from '../../electron/main/services/onlineDragExport';
import { setAgreementFileForTests } from '../../electron/main/services/onlineChannelAgreements';
import { SPLICE_AGREEMENT } from '../../shared/constants/onlineChannels';
import { acceptChannelAgreement } from '../../electron/main/services/onlineChannelAgreements';

describe('online drag export token whitelist & agreement gate', () => {
  beforeEach(() => {
    setAgreementFileForTests(path.join(tmpRoot, `agreements-${Date.now()}-${Math.random()}.json`));
  });

  afterEach(() => {
    setAgreementFileForTests(null);
  });

  it('rejects invalid or unknown drag tokens', () => {
    expect(resolveDragToken('')).toBeNull();
    expect(resolveDragToken('abc')).toBeNull();
    expect(resolveDragToken('x'.repeat(32))).toBeNull();
    expect(resolveDragToken('a'.repeat(32))).toBeNull();
    expect(resolveDragToken(123 as unknown)).toBeNull();
  });

  it('blocks Splice drag preparation before agreement consent (even without source field)', async () => {
    await expect(prepareOnlineDragFile({
      url: 'splice-direct://asset/abcdef123456',
      fileName: 'a.wav',
    })).rejects.toMatchObject({ code: 'AGREEMENT_REQUIRED' });

    await expect(prepareOnlineDragFile({
      url: 'splice-direct://asset/abcdef123456',
      fileName: 'a.wav',
      source: 'splice',
    })).rejects.toMatchObject({ code: 'AGREEMENT_REQUIRED' });
  });

  it('prepares a local staging file via token and keeps tokens scoped to the staging root', async () => {
    // Non-Splice branch downloads via net.fetch into staging cache
    const { net } = await import('electron');
    const fakeAudio = Buffer.alloc(4096, 7);
    (net.fetch as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: new Headers(),
      arrayBuffer: async () => fakeAudio.buffer.slice(fakeAudio.byteOffset, fakeAudio.byteOffset + fakeAudio.byteLength),
    } as unknown as Response);

    const prepared = await prepareOnlineDragFile({
      url: 'https://cdn.example.com/audio/test-sample.mp3',
      fileName: 'test-sample.mp3',
      source: 'freesound',
    });
    expect(prepared.token).toMatch(/^[a-f0-9]{32}$/);
    expect(fs.existsSync(prepared.filePath)).toBe(true);
    expect(prepared.fileName.endsWith('.mp3')).toBe(true);

    const resolved = resolveDragToken(prepared.token);
    expect(resolved).toBe(fs.realpathSync(prepared.filePath));
    expect(resolveDragToken('b'.repeat(32))).toBeNull();
  });
});

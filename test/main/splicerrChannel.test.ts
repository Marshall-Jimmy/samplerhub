// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

vi.mock('electron', () => ({
  net: { fetch: vi.fn() },
  protocol: { handle: vi.fn(), registerSchemesAsPrivileged: vi.fn() },
}));

import {
  descrambleSplicePreview,
  formatSpliceKey,
  isSpliceDirectUrl,
  fetchSpliceDirectWaveform,
  prepareSpliceDirectPreview,
} from '../../electron/main/services/splicerrChannel';
import { setAgreementFileForTests } from '../../electron/main/services/onlineChannelAgreements';

describe('Splicerr native direct channel protocol', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'samplerhub-splicerr-test-'));
    setAgreementFileForTests(path.join(tmpDir, 'channel-agreements.json'));
  });

  afterEach(() => {
    setAgreementFileForTests(null);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('descrambles a real Splice preview container byte-for-byte identically to Splicerr', () => {
    const fixture = path.resolve(__dirname, '../fixtures/splice-preview-scrambled.bin');
    const raw = fs.readFileSync(fixture);
    const out = descrambleSplicePreview(raw);
    expect(out.length).toBe(16718);
    expect(out[0]).toBe(0xff);
    expect(out[1]).toBe(0xfb);
    const sha = crypto.createHash('sha256').update(out).digest('hex');
    expect(sha).toBe('8c539b5e5eb55426cfef90caa7cf3f64ceef2714d1fd955865e022c63f07c8d5');
  });

  it('XORs exactly [0,d) and [2d,3d) and resets key index for pass 2', () => {
    const d = 20;
    const block = Buffer.from('0123456789abcdefgh', 'ascii'); // 18 bytes
    const total = 4 * d;
    const plain = Buffer.alloc(total);
    for (let i = 0; i < total; i++) plain[i] = (i * 7 + 3) & 0xff;
    const scrambled = Buffer.alloc(28 + total);
    scrambled.write('sp', 0, 'ascii');
    scrambled.writeBigUInt64LE(BigInt(d), 2);
    block.copy(scrambled, 10, 0, 18);
    plain.copy(scrambled, 28);

    // Apply forward XOR with exact Splicerr two-pass rule
    const audio = scrambled.subarray(28);
    for (let i = 0; i < d; i++) audio[i] ^= block[i % 18];
    for (let i = 2 * d, ei = 0; i < 3 * d; i++, ei++) audio[i] ^= block[ei % 18];

    const restored = descrambleSplicePreview(scrambled);
    expect(Buffer.compare(restored, plain)).toBe(0);
    // Byte in gap [d, 2d) must remain untouched and equal plain
    expect(restored[d]).toBe(plain[d]);
  });

  it('formats keys the same way as Splicerr formatKey', () => {
    expect(formatSpliceKey('c#', 'minor')).toBe('C# min');
    expect(formatSpliceKey('d', 'major')).toBe('D maj');
    expect(formatSpliceKey('F', null)).toBe('F');
    expect(formatSpliceKey(null, 'minor')).toBe('');
  });

  it('recognizes splice-direct:// URLs and blocks them before agreement consent', async () => {
    expect(isSpliceDirectUrl('splice-direct://asset/abc123def456')).toBe(true);
    expect(isSpliceDirectUrl('https://splice.mahui.site/api/audio/x')).toBe(false);

    await expect(prepareSpliceDirectPreview('splice-direct://asset/abc123def456')).rejects.toThrow(/协议/);
    await expect(fetchSpliceDirectWaveform('splice-direct://waveform/abc123def456')).rejects.toThrow(/协议/);
  });
});

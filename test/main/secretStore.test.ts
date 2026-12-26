import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SecretStore, type SecretCipher } from '../../electron/main/services/secretStore';

/** 伪加密：字母反序 + 前缀，足以验证落盘内容不含明文。 */
const fakeCipher = (available: boolean): SecretCipher => ({
  isAvailable: () => available,
  encrypt: (plain) => Buffer.from(`enc:${plain.split('').reverse().join('')}`, 'utf8'),
  decrypt: (payload) => {
    const text = payload.toString('utf8');
    if (!text.startsWith('enc:')) throw new Error('bad ciphertext');
    return text.slice(4).split('').reverse().join('');
  },
});

describe('SecretStore', () => {
  let dir: string;
  let file: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'samplerhub-secret-'));
    file = path.join(dir, 'secrets.json');
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('persists encrypted values and never writes plaintext', () => {
    const store = new SecretStore(file, fakeCipher(true));
    const result = store.set('ai.apiKey', 'sk-super-secret');
    expect(result.persisted).toBe(true);
    const onDisk = fs.readFileSync(file, 'utf8');
    expect(onDisk).not.toContain('sk-super-secret');
    expect(JSON.parse(onDisk).entries['ai.apiKey'].alg).toBe('os');

    // 新实例（模拟重启）仍能解密
    const reloaded = new SecretStore(file, fakeCipher(true));
    expect(reloaded.get('ai.apiKey')).toBe('sk-super-secret');
  });

  it('falls back to memory only when OS encryption is unavailable', () => {
    const store = new SecretStore(file, fakeCipher(false));
    const result = store.set('ai.apiKey', 'sk-temp');
    expect(result.persisted).toBe(false);
    expect(fs.existsSync(file)).toBe(false);
    expect(store.get('ai.apiKey')).toBe('sk-temp');
  });

  it('clears value on empty set and delete without touching other keys', () => {
    const store = new SecretStore(file, fakeCipher(true));
    store.set('a', '1');
    store.set('b', '2');
    store.delete('a');
    expect(store.get('a')).toBe('');
    expect(store.get('b')).toBe('2');
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).entries).toEqual({ b: expect.any(Object) });
    store.set('b', '');
    expect(store.get('b')).toBe('');
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).entries).toEqual({});
  });

  it('survives corrupted files and undecryptable entries', () => {
    fs.writeFileSync(file, '{not json', 'utf8');
    const store = new SecretStore(file, fakeCipher(true));
    expect(store.get('ai.apiKey')).toBe('');
    store.set('ai.apiKey', 'sk-ok');
    expect(store.get('ai.apiKey')).toBe('sk-ok');

    fs.writeFileSync(file, JSON.stringify({ version: 1, entries: { 'ai.apiKey': { alg: 'os', data: 'bm90LWVuYw==' } } }), 'utf8');
    const broken = new SecretStore(file, fakeCipher(true));
    expect(broken.get('ai.apiKey')).toBe('');
  });
});

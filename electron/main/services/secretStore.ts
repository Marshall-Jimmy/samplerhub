import fs from 'node:fs';
import path from 'node:path';

/** 加密能力由调用方注入（生产环境用 Electron safeStorage，测试用伪加密实现）。 */
export interface SecretCipher {
  isAvailable(): boolean;
  encrypt(plain: string): Buffer;
  decrypt(payload: Buffer): string;
}

type SecretEntry = { alg: 'os'; data: string };
interface SecretFile {
  version: 1;
  entries: Record<string, SecretEntry>;
}

/**
 * 小型机密存储：仅以操作系统级加密（Electron safeStorage → DPAPI / Keychain / libsecret）
 * 的密文落盘到 userData/secrets.json；加密不可用时只保留在进程内存中（本次会话有效），
 * 绝不降级写明文。
 */
export class SecretStore {
  private memory = new Map<string, string>();
  private loaded: SecretFile | null = null;

  constructor(private readonly filePath: string, private readonly cipher: SecretCipher) {}

  private readFile(): SecretFile {
    if (this.loaded) return this.loaded;
    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as Partial<SecretFile>;
      const entries: Record<string, SecretEntry> = {};
      if (raw && raw.entries && typeof raw.entries === 'object') {
        for (const [k, v] of Object.entries(raw.entries as Record<string, unknown>)) {
          const e = v as Partial<SecretEntry>;
          if (typeof k === 'string' && k.length > 0 && k.length <= 64 && e && e.alg === 'os' && typeof e.data === 'string') {
            entries[k] = { alg: 'os', data: e.data };
          }
        }
      }
      this.loaded = { version: 1, entries };
    } catch {
      this.loaded = { version: 1, entries: {} };
    }
    return this.loaded;
  }

  private writeFile(file: SecretFile): boolean {
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const tmp = `${this.filePath}.tmp-${process.pid}-${Date.now()}`;
      fs.writeFileSync(tmp, JSON.stringify(file), { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(tmp, this.filePath);
      return true;
    } catch {
      return false;
    }
  }

  get(key: string): string {
    const mem = this.memory.get(key);
    if (mem !== undefined) return mem;
    const entry = this.readFile().entries[key];
    if (!entry || !this.cipher.isAvailable()) return '';
    try {
      const plain = this.cipher.decrypt(Buffer.from(entry.data, 'base64'));
      return typeof plain === 'string' ? plain : '';
    } catch {
      return '';
    }
  }

  set(key: string, value: string): { persisted: boolean } {
    const plain = String(value ?? '');
    if (!plain) {
      this.delete(key);
      return { persisted: true };
    }
    this.memory.set(key, plain);
    if (!this.cipher.isAvailable()) return { persisted: false };
    try {
      const encrypted = this.cipher.encrypt(plain);
      const current = this.readFile();
      const next: SecretFile = { version: 1, entries: { ...current.entries, [key]: { alg: 'os', data: encrypted.toString('base64') } } };
      const persisted = this.writeFile(next);
      if (persisted) this.loaded = next;
      return { persisted };
    } catch {
      return { persisted: false };
    }
  }

  delete(key: string): void {
    this.memory.delete(key);
    const current = this.readFile();
    if (!(key in current.entries)) return;
    const entries = { ...current.entries };
    delete entries[key];
    const next: SecretFile = { version: 1, entries };
    this.writeFile(next);
    this.loaded = next;
  }

  clearMemory(): void {
    this.memory.clear();
  }
}

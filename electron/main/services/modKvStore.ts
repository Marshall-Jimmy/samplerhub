import fs from 'node:fs';
import { tr } from '../utils/i18n';
import path from 'node:path';

export interface ModKvStoreOptions {
  /** 模组数据根目录（<userData>/mods-data），每个模组一个子目录 */
  rootDir: string;
  /** 读取磁盘 manifest 中的权限列表（主进程权威校验用） */
  getPermissions: (modId: string) => Iterable<string>;
  /** 单个值 JSON 序列化后的上限（默认 512 KB） */
  maxValueBytes?: number;
  /** 单个模组 KV 文件总大小上限（默认 5 MB） */
  maxTotalBytes?: number;
}

const SAFE_MOD_ID = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const MAX_KEY_LENGTH = 256;
const DEFAULT_MAX_VALUE_BYTES = 512 * 1024;
const DEFAULT_MAX_TOTAL_BYTES = 5 * 1024 * 1024;

/**
 * 主进程模组 KV 存储：替代渲染层 localStorage 实现 api.storage。
 * - 每次读写都按磁盘 manifest 的 permissions 做权威校验（storage:read / storage:write）
 * - 数据落在 <rootDir>/<modId>/kv.json，路径严格限制在 rootDir 内
 * - 值与总量有大小上限，写入走临时文件 + rename 原子替换
 */
export class ModKvStore {
  private cache = new Map<string, Record<string, any>>();

  constructor(private readonly opts: ModKvStoreOptions) {}

  private safeModId(raw: unknown): string {
    if (typeof raw !== 'string' || !SAFE_MOD_ID.test(raw) || raw.includes('..')) {
      throw new Error(tr('无效的模组 ID', 'Invalid mod ID'));
    }
    return raw;
  }

  private perms(modId: string): Set<string> {
    return new Set<string>(this.opts.getPermissions(modId));
  }

  private requireRead(modId: string): void {
    const p = this.perms(modId);
    if (!p.has('storage:read') && !p.has('storage:write')) {
      throw new Error(tr('Permission denied: 模组需要权限 "storage:read"', 'Permission denied: mod requires "storage:read"'));
    }
  }

  private requireWrite(modId: string): void {
    if (!this.perms(modId).has('storage:write')) {
      throw new Error(tr('Permission denied: 模组需要权限 "storage:write"', 'Permission denied: mod requires "storage:write"'));
    }
  }

  private validateKey(raw: unknown): string {
    if (typeof raw !== 'string' || !raw.trim() || raw.length > MAX_KEY_LENGTH) {
      throw new Error(tr(`无效的存储键（需为非空字符串且不超过 ${MAX_KEY_LENGTH} 字符）`, `Invalid storage key (must be a non-empty string of at most ${MAX_KEY_LENGTH} characters)`));
    }
    return raw;
  }

  private filePath(modId: string): string {
    const root = path.resolve(this.opts.rootDir);
    const dir = path.resolve(root, modId);
    if (dir !== root && !dir.startsWith(root + path.sep)) {
      throw new Error(tr('拒绝访问：路径超出模组数据目录', 'Access denied: path is outside the mod data directory'));
    }
    return path.join(dir, 'kv.json');
  }

  private load(modId: string): Record<string, any> {
    const cached = this.cache.get(modId);
    if (cached) return cached;
    let data: Record<string, any> = {};
    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath(modId), 'utf8'));
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) data = raw;
    } catch { /* missing or corrupt -> empty */ }
    this.cache.set(modId, data);
    return data;
  }

  private persist(modId: string, data: Record<string, any>): void {
    const file = this.filePath(modId);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify(data), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, file);
    this.cache.set(modId, data);
  }

  get(modIdRaw: unknown, keyRaw: unknown): any {
    const modId = this.safeModId(modIdRaw);
    this.requireRead(modId);
    const key = this.validateKey(keyRaw);
    const data = this.load(modId);
    return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : undefined;
  }

  set(modIdRaw: unknown, keyRaw: unknown, value: unknown): void {
    const modId = this.safeModId(modIdRaw);
    this.requireWrite(modId);
    const key = this.validateKey(keyRaw);
    let serialized: string | undefined;
    try {
      serialized = JSON.stringify(value);
    } catch {
      throw new Error(tr('模组存储值必须是可 JSON 序列化的数据', 'Mod storage value must be JSON-serializable'));
    }
    if (serialized === undefined) {
      throw new Error(tr('模组存储值必须是可 JSON 序列化的数据（不能是 undefined / 函数 / Symbol）', 'Mod storage value must be JSON-serializable (no undefined / functions / symbols)'));
    }
    const maxValueBytes = this.opts.maxValueBytes ?? DEFAULT_MAX_VALUE_BYTES;
    if (Buffer.byteLength(serialized, 'utf8') > maxValueBytes) {
      throw new Error(tr(`模组存储值超过大小限制（${maxValueBytes} 字节）`, `Mod storage value exceeds size limit (${maxValueBytes} bytes)`));
    }
    const current = this.load(modId);
    const next = { ...current, [key]: value };
    const maxTotalBytes = this.opts.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES;
    if (Buffer.byteLength(JSON.stringify(next), 'utf8') > maxTotalBytes) {
      throw new Error(tr(`模组存储总量超过限制（${maxTotalBytes} 字节）`, `Mod total storage exceeds limit (${maxTotalBytes} bytes)`));
    }
    this.persist(modId, next);
  }

  remove(modIdRaw: unknown, keyRaw: unknown): boolean {
    const modId = this.safeModId(modIdRaw);
    this.requireWrite(modId);
    const key = this.validateKey(keyRaw);
    const current = this.load(modId);
    if (!Object.prototype.hasOwnProperty.call(current, key)) return false;
    const next = { ...current };
    delete next[key];
    this.persist(modId, next);
    return true;
  }

  keys(modIdRaw: unknown): string[] {
    const modId = this.safeModId(modIdRaw);
    this.requireRead(modId);
    return Object.keys(this.load(modId));
  }

  clear(modIdRaw: unknown): void {
    const modId = this.safeModId(modIdRaw);
    this.requireWrite(modId);
    this.persist(modId, {});
  }
}

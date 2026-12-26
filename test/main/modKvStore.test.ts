import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ModKvStore } from '../../electron/main/services/modKvStore';

describe('ModKvStore (main-process authoritative mod storage)', () => {
  let root: string;
  let perms: Map<string, string[]>;
  let store: ModKvStore;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'samplerhub-modkv-'));
    perms = new Map();
    store = new ModKvStore({
      rootDir: root,
      getPermissions: (id) => perms.get(id) ?? [],
    });
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('isolates data per mod and persists to <root>/<modId>/kv.json', () => {
    perms.set('mod.a', ['storage:read', 'storage:write']);
    perms.set('mod.b', ['storage:read', 'storage:write']);
    store.set('mod.a', 'k', { n: 1 });
    store.set('mod.b', 'k', { n: 2 });

    const raw = fs.readFileSync(path.join(root, 'mod.a', 'kv.json'), 'utf8');
    expect(JSON.parse(raw)).toEqual({ k: { n: 1 } });
    expect(store.keys('mod.a')).toEqual(['k']);

    // 新实例（模拟重启）仍能读到
    const reloaded = new ModKvStore({ rootDir: root, getPermissions: (id) => perms.get(id) ?? [] });
    expect(reloaded.get('mod.a', 'k')).toEqual({ n: 1 });
    expect(reloaded.get('mod.b', 'k')).toEqual({ n: 2 });
    expect(reloaded.get('mod.a', 'missing')).toBeUndefined();
  });

  it('denies reads and writes when the disk manifest lacks storage permissions', () => {
    perms.set('mod.none', []);
    perms.set('mod.read', ['storage:read']);
    perms.set('mod.write', ['storage:write']);

    expect(() => store.get('mod.none', 'k')).toThrow(/Permission denied/);
    expect(() => store.set('mod.none', 'k', 1)).toThrow(/Permission denied/);
    expect(() => store.keys('mod.none')).toThrow(/Permission denied/);
    expect(() => store.clear('mod.none')).toThrow(/Permission denied/);

    expect(store.get('mod.read', 'k')).toBeUndefined();
    expect(store.keys('mod.read')).toEqual([]);
    expect(() => store.set('mod.read', 'k', 1)).toThrow(/storage:write/);
    expect(() => store.remove('mod.read', 'k')).toThrow(/storage:write/);
    expect(() => store.clear('mod.read')).toThrow(/storage:write/);

    // storage:write 视为也可读（与渲染层 api.storage 约定一致）
    store.set('mod.write', 'k', 'v');
    expect(store.get('mod.write', 'k')).toBe('v');
    expect(fs.existsSync(path.join(root, 'mod.none'))).toBe(false);
  });

  it('validates mod id, key and JSON-serializable values', () => {
    perms.set('ok', ['storage:read', 'storage:write']);
    expect(() => store.get('../evil', 'k')).toThrow(/无效的模组 ID/);
    expect(() => store.get('ok', '')).toThrow(/无效的存储键/);
    expect(() => store.get('ok', 'x'.repeat(257))).toThrow(/无效的存储键/);
    expect(() => store.set('ok', 'k', undefined)).toThrow(/JSON/);
    expect(() => store.set('ok', 'k', () => {})).toThrow(/JSON/);
    const cyclic: any = {};
    cyclic.self = cyclic;
    expect(() => store.set('ok', 'k', cyclic)).toThrow(/JSON/);
  });

  it('enforces per-value and total size limits', () => {
    perms.set('mod.limits', ['storage:read', 'storage:write']);
    const small = new ModKvStore({
      rootDir: root,
      getPermissions: (id) => perms.get(id) ?? [],
      maxValueBytes: 64,
      maxTotalBytes: 100,
    });
    small.set('mod.limits', 'a', 'x'.repeat(40));
    expect(() => small.set('mod.limits', 'b', 'y'.repeat(80))).toThrow(/大小限制/);
    expect(() => small.set('mod.limits', 'b', 'y'.repeat(54))).toThrow(/总量/);
    // 失败的写入不破坏已有数据
    expect(small.get('mod.limits', 'a')).toBe('x'.repeat(40));
  });

  it('remove / clear behave and missing keys are reported', () => {
    perms.set('mod.c', ['storage:read', 'storage:write']);
    expect(store.remove('mod.c', 'nope')).toBe(false);
    store.set('mod.c', 'a', 1);
    store.set('mod.c', 'b', 2);
    expect(store.remove('mod.c', 'a')).toBe(true);
    expect(store.keys('mod.c')).toEqual(['b']);
    store.clear('mod.c');
    expect(store.keys('mod.c')).toEqual([]);
    expect(store.get('mod.c', 'b')).toBeUndefined();
  });
});

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  userData: '',
  backupDatabaseTo: vi.fn(),
  assertValidDatabaseFile: vi.fn(),
  resetDatabaseConnection: vi.fn(),
}));

vi.mock('electron', () => ({
  app: { getPath: () => mocks.userData },
}));

vi.mock('electron-log', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock('../../electron/main/services/database', () => ({
  assertValidDatabaseFile: mocks.assertValidDatabaseFile,
  backupDatabaseTo: mocks.backupDatabaseTo,
  getDbPath: () => path.join(mocks.userData, 'samplerhub.db'),
  resetDatabaseConnection: mocks.resetDatabaseConnection,
}));

import { createBackup, restoreBackup, listBackups } from '../../electron/main/services/backupService';

const tempDirs: string[] = [];

beforeEach(() => {
  mocks.userData = fs.mkdtempSync(path.join(os.tmpdir(), 'samplerhub-backup-test-'));
  tempDirs.push(mocks.userData);
  mocks.backupDatabaseTo.mockReset();
  mocks.assertValidDatabaseFile.mockReset();
  mocks.resetDatabaseConnection.mockReset();
});

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('backup service', () => {
  it('does not stat or report success until the asynchronous SQLite backup finishes', async () => {
    mocks.backupDatabaseTo.mockImplementation(async (destination: string) => {
      await new Promise(resolve => setTimeout(resolve, 10));
      fs.writeFileSync(destination, Buffer.from('complete-backup'));
    });

    const result = await createBackup();

    expect(result.success).toBe(true);
    expect(result.size).toBe(Buffer.byteLength('complete-backup'));
    expect(result.path && fs.readFileSync(result.path, 'utf8')).toBe('complete-backup');
  });

  it('rejects restore path traversal before closing the live connection', async () => {
    const result = await restoreBackup('../outside.db');

    expect(result).toEqual({ success: false, error: 'Invalid backup file name' });
    expect(mocks.resetDatabaseConnection).not.toHaveBeenCalled();
  });

  it('restores a validated file and explicitly requires a restart', async () => {
    const backupDir = path.join(mocks.userData, 'backups');
    fs.mkdirSync(backupDir, { recursive: true });
    const backupName = 'database_2026-08-15T00-00-00-000Z.db';
    fs.writeFileSync(path.join(backupDir, backupName), Buffer.from('restored-database'));
    fs.writeFileSync(path.join(mocks.userData, 'samplerhub.db'), Buffer.from('old-database'));
    mocks.backupDatabaseTo.mockImplementation(async (destination: string) => {
      fs.writeFileSync(destination, Buffer.from('safety-backup'));
    });

    const result = await restoreBackup(backupName);

    expect(result).toEqual({ success: true, requiresRestart: true });
    expect(mocks.assertValidDatabaseFile).toHaveBeenCalledTimes(2);
    expect(mocks.resetDatabaseConnection).toHaveBeenCalledWith('Database backup restored');
    expect(fs.readFileSync(path.join(mocks.userData, 'samplerhub.db'), 'utf8')).toBe('restored-database');
  });

  it('lists manual database_* and scheduled samplerhub-* backups together, newest first', () => {
    const backupDir = path.join(mocks.userData, 'backups');
    fs.mkdirSync(backupDir, { recursive: true });
    const manual = path.join(backupDir, 'database_2026-08-15T00-00-00-000Z.db');
    const scheduled = path.join(backupDir, 'samplerhub-2026-09-01T12-30-45-500Z.db');
    const unrelated = path.join(backupDir, 'pre_optimize-20261224070007.db');
    fs.writeFileSync(manual, Buffer.from('old'));
    fs.writeFileSync(scheduled, Buffer.from('newer'));
    fs.writeFileSync(unrelated, Buffer.from('snapshot'));
    const t1 = new Date('2026-08-15T00:00:00Z');
    const t2 = new Date('2026-09-01T12:30:45Z');
    fs.utimesSync(manual, t1, t1);
    fs.utimesSync(scheduled, t2, t2);

    expect(listBackups()).toEqual([
      { name: 'samplerhub-2026-09-01T12-30-45-500Z.db', size: 5, createdAt: '2026-09-01T12:30:45.500Z' },
      { name: 'database_2026-08-15T00-00-00-000Z.db', size: 3, createdAt: '2026-08-15T00:00:00.000Z' },
    ]);
  });

  it('accepts restoring scheduled samplerhub-* backups while still rejecting path traversal', async () => {
    const backupDir = path.join(mocks.userData, 'backups');
    fs.mkdirSync(backupDir, { recursive: true });
    const name = 'samplerhub-2026-09-01T12-30-45-500Z.db';
    fs.writeFileSync(path.join(backupDir, name), Buffer.from('restored-scheduled'));
    fs.writeFileSync(path.join(mocks.userData, 'samplerhub.db'), Buffer.from('old-database'));
    mocks.backupDatabaseTo.mockResolvedValue(undefined);

    const ok = await restoreBackup(name);
    expect(ok).toEqual({ success: true, requiresRestart: true });
    expect(fs.readFileSync(path.join(mocks.userData, 'samplerhub.db'), 'utf8')).toBe('restored-scheduled');

    const bad = await restoreBackup('samplerhub-../evil.db');
    expect(bad.success).toBe(false);
  });

  it('prunes oldest backups across both prefixes keeping the latest 5, without touching migration snapshots', async () => {
    const backupDir = path.join(mocks.userData, 'backups');
    fs.mkdirSync(backupDir, { recursive: true });
    const baseTime = new Date('2026-01-01T00:00:00Z').getTime();
    for (let i = 0; i < 7; i++) {
      const prefix = i % 2 === 0 ? 'database_' : 'samplerhub-';
      const file = path.join(backupDir, `${prefix}2026-01-0${i + 1}T00-00-00-000Z.db`);
      fs.writeFileSync(file, Buffer.from(`backup-${i}`));
      const t = new Date(baseTime + i * 60_000);
      fs.utimesSync(file, t, t);
    }
    const snapshot = path.join(backupDir, 'pre-taxonomy-v2-20261224095658.db');
    fs.writeFileSync(snapshot, Buffer.from('snapshot'));

    mocks.backupDatabaseTo.mockImplementation(async (destination: string) => {
      fs.writeFileSync(destination, Buffer.from('fresh-backup'));
    });

    const created = await createBackup();
    expect(created.success).toBe(true);
    const names = listBackups().map(b => b.name);
    expect(names).toHaveLength(5);
    // 最旧的两个（1 月 1 日/2 日）应被清理
    expect(names.some(n => n.includes('2026-01-01'))).toBe(false);
    expect(names.some(n => n.includes('2026-01-02'))).toBe(false);
    expect(names.some(n => n.includes('2026-01-07'))).toBe(true);
    // 非 database_/samplerhub- 前缀的历史迁移快照必须原样保留
    expect(fs.existsSync(snapshot)).toBe(true);
  });
});

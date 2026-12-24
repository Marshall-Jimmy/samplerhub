import { createRequire } from 'node:module';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: {
    getPath: () => '',
    relaunch: vi.fn(),
    exit: vi.fn(),
  },
}));

import { ensureStandaloneFtsIndex } from '../../electron/main/services/database';
import { upsertFtsRow, deleteFtsRowsInTransaction } from '../../electron/main/services/ftsSync';
import { deleteSampleRowsInTransaction } from '../../electron/main/services/sampleDeletion';
import { getCleanPythonEnv, verifyDependencies } from '../../electron/main/services/pythonSetup';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');

const openDbs: any[] = [];
function makeDb(): any {
  const db = new Database(':memory:');
  openDbs.push(db);
  return db;
}

afterEach(() => {
  for (const db of openDbs.splice(0)) {
    try { db.close(); } catch { /* ignore */ }
  }
});

describe('standalone FTS5 index', () => {
  it('migrates an unpopulated external-content FTS5 table so search returns real hits', () => {
    const sqlite = makeDb();
    sqlite.exec(`
      CREATE TABLE samples (id INTEGER PRIMARY KEY, file_name TEXT, tags TEXT);
      CREATE VIRTUAL TABLE samples_fts USING fts5(file_name, tags, content='samples', content_rowid='id');
    `);
    const ins = sqlite.prepare('INSERT INTO samples (id, file_name, tags) VALUES (?, ?, ?)');
    for (let i = 0; i < 600; i++) {
      ins.run(i + 1, `Kick ${i % 10}_0${i}.wav`, i % 3 === 0 ? 'drums,kick' : 'drums');
    }
    // External-content table with an EMPTY index: COUNT(*) lies, docsize tells truth.
    expect(sqlite.prepare('SELECT COUNT(*) AS c FROM samples_fts_docsize').get().c).toBe(0);
    expect(sqlite.prepare("SELECT COUNT(*) AS c FROM samples_fts WHERE samples_fts MATCH 'kick'").get().c).toBe(0);

    ensureStandaloneFtsIndex(sqlite);

    const masterSql = sqlite.prepare("SELECT sql FROM sqlite_master WHERE name='samples_fts'").get().sql as string;
    expect(masterSql.toLowerCase()).not.toContain('content=');
    expect(sqlite.prepare('SELECT COUNT(*) AS c FROM samples_fts_docsize').get().c).toBe(600);
    expect(sqlite.prepare("SELECT COUNT(*) AS c FROM samples_fts WHERE samples_fts MATCH 'kick'").get().c).toBe(600);
    expect(sqlite.prepare("SELECT COUNT(*) AS c FROM samples_fts WHERE samples_fts MATCH 'drums'").get().c).toBe(600);
  });

  it('works before the tags column exists, self-heals drift, and stays in sync on upsert/delete', () => {
    const sqlite = makeDb();
    // Simulate a legacy DB before `tags` column migration has run.
    sqlite.exec('CREATE TABLE samples (id INTEGER PRIMARY KEY, file_name TEXT)');
    const ins = sqlite.prepare('INSERT INTO samples (id, file_name) VALUES (?, ?)');
    for (let i = 1; i <= 10; i++) ins.run(i, `Snare_Fill_${i}.wav`);

    expect(() => ensureStandaloneFtsIndex(sqlite)).not.toThrow();
    expect(sqlite.prepare('SELECT COUNT(*) AS c FROM samples_fts_docsize').get().c).toBe(10);

    sqlite.exec('ALTER TABLE samples ADD COLUMN tags TEXT');
    sqlite.exec("UPDATE samples SET tags = 'ambient,pad' WHERE id = 1");
    upsertFtsRow(sqlite, 1, 'Snare_Fill_1.wav', 'ambient,pad');
    expect(sqlite.prepare("SELECT COUNT(*) AS c FROM samples_fts WHERE samples_fts MATCH 'ambient'").get().c).toBe(1);

    // Simulate drift: an orphan FTS row (id=999) and a sample missing from FTS.
    sqlite.prepare("INSERT INTO samples_fts(rowid, file_name, tags) VALUES (999, 'ghost.wav', 'ghost')").run();
    sqlite.prepare('DELETE FROM samples WHERE id = 5').run();
    sqlite.prepare('DELETE FROM samples_fts WHERE rowid = 6').run();
    ensureStandaloneFtsIndex(sqlite);
    expect(sqlite.prepare('SELECT COUNT(*) AS c FROM samples_fts_docsize').get().c).toBe(9);
    expect(sqlite.prepare("SELECT COUNT(*) AS c FROM samples_fts WHERE samples_fts MATCH 'ghost'").get().c).toBe(0);
    expect(sqlite.prepare("SELECT COUNT(*) AS c FROM samples_fts WHERE samples_fts MATCH 'Snare_Fill_6'").get().c).toBe(1);

    // Incremental delete inside a transaction keeps both tables consistent.
    sqlite.exec('BEGIN IMMEDIATE');
    deleteFtsRowsInTransaction(sqlite, [1]);
    deleteSampleRowsInTransaction(sqlite, [1]);
    sqlite.exec('COMMIT');
    expect(sqlite.prepare("SELECT COUNT(*) AS c FROM samples_fts WHERE samples_fts MATCH 'ambient'").get().c).toBe(0);
    expect(sqlite.prepare('SELECT COUNT(*) AS c FROM samples').get().c).toBe(8);
  });
});

describe('pythonSetup environment hardening', () => {
  it('strips PYTHONPATH and PYTHONHOME without mutating host process.env', () => {
    const prevPath = process.env.PYTHONPATH;
    const prevHome = process.env.PYTHONHOME;
    process.env.PYTHONPATH = 'D:\\host\\sandbox-shim';
    process.env.PYTHONHOME = 'C:\\broken-python';
    try {
      const clean = getCleanPythonEnv();
      expect(clean.PYTHONPATH).toBeUndefined();
      expect(clean.PYTHONHOME).toBeUndefined();
      expect(clean.PYTHONIOENCODING).toBe('utf-8');
      expect(process.env.PYTHONPATH).toBe('D:\\host\\sandbox-shim');
    } finally {
      if (prevPath === undefined) delete process.env.PYTHONPATH; else process.env.PYTHONPATH = prevPath;
      if (prevHome === undefined) delete process.env.PYTHONHOME; else process.env.PYTHONHOME = prevHome;
    }
  });

  it('verifyDependencies returns false quickly on missing interpreter without spawning shells', async () => {
    const t0 = Date.now();
    const ok = await verifyDependencies('C:\\definitely\\not\\a\\python.exe');
    expect(ok).toBe(false);
    expect(Date.now() - t0).toBeLessThan(5000);
  });
});

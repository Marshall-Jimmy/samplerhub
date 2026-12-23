// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { deleteSampleRows } from '../../electron/main/services/sampleDeletion';
import {
  isEmbeddingModelCached,
  markEmbeddingModelReady,
  setEmbeddingCacheDirForTests,
} from '../../electron/main/services/embeddingModel';

function createDb(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(`
    CREATE TABLE samples (id INTEGER PRIMARY KEY AUTOINCREMENT, file_name TEXT NOT NULL);
    CREATE TABLE sample_tags (sample_id INTEGER NOT NULL REFERENCES samples(id), tag_id INTEGER NOT NULL);
    CREATE TABLE recent_samples (id INTEGER PRIMARY KEY AUTOINCREMENT, sample_id INTEGER NOT NULL REFERENCES samples(id), played_at INTEGER);
    CREATE TABLE playlist_items (playlist_id INTEGER, sample_id INTEGER NOT NULL REFERENCES samples(id));
    CREATE TABLE usage_stats (sample_id INTEGER PRIMARY KEY REFERENCES samples(id), play_count INTEGER);
    CREATE TABLE sample_categories (sample_id INTEGER NOT NULL, category_id INTEGER);
    CREATE TABLE audio_segments (id INTEGER PRIMARY KEY AUTOINCREMENT, sample_id INTEGER NOT NULL REFERENCES samples(id));
    CREATE TABLE sample_ucs_tags (sample_id INTEGER NOT NULL, ucs_cat_id INTEGER);
    CREATE TABLE game_metadata (sample_id INTEGER PRIMARY KEY REFERENCES samples(id));
  `);
  return db;
}

const tempDirs: string[] = [];
afterEach(() => {
  setEmbeddingCacheDirForTests(null);
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('deleteSampleRows', () => {
  it('deletes a sample that has tags, recent plays, playlists and stats without FK failures', () => {
    const db = createDb();
    db.prepare('INSERT INTO samples (file_name) VALUES (?)').run('a.wav');
    db.prepare('INSERT INTO samples (file_name) VALUES (?)').run('b.wav');
    db.prepare('INSERT INTO sample_tags (sample_id, tag_id) VALUES (1, 7)').run();
    db.prepare('INSERT INTO recent_samples (sample_id, played_at) VALUES (1, 100)').run();
    db.prepare('INSERT INTO playlist_items (playlist_id, sample_id) VALUES (3, 1)').run();
    db.prepare('INSERT INTO usage_stats (sample_id, play_count) VALUES (1, 5)').run();
    db.prepare('INSERT INTO sample_categories (sample_id, category_id) VALUES (1, 2)').run();
    db.prepare('INSERT INTO audio_segments (sample_id) VALUES (1)').run();
    db.prepare('INSERT INTO sample_ucs_tags (sample_id, ucs_cat_id) VALUES (1, 9)').run();
    db.prepare('INSERT INTO game_metadata (sample_id) VALUES (1)').run();

    // Prove the old approach fails: raw delete hits the missing cascade.
    expect(() => db.prepare('DELETE FROM samples WHERE id = 1').run()).toThrow(/FOREIGN KEY/);

    const deleted = deleteSampleRows(db, [1, 1, -5, 999]);
    expect(deleted).toBe(1);
    expect(db.prepare('SELECT COUNT(*) AS c FROM samples').get()).toEqual({ c: 1 });
    for (const table of ['sample_tags', 'recent_samples', 'playlist_items', 'usage_stats', 'sample_categories', 'audio_segments', 'sample_ucs_tags', 'game_metadata']) {
      const { c } = db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as { c: number };
      expect(c, table).toBe(0);
    }
    db.close();
  });

  it('handles more ids than the SQLite variable limit by chunking', () => {
    const db = createDb();
    const insert = db.prepare('INSERT INTO samples (file_name) VALUES (?)');
    const tx = db.transaction((n: number) => { for (let i = 0; i < n; i++) insert.run(`s${i}.wav`); });
    tx(1500);
    const ids = Array.from({ length: 1500 }, (_, i) => i + 1);
    expect(deleteSampleRows(db, ids)).toBe(1500);
    expect(db.prepare('SELECT COUNT(*) AS c FROM samples').get()).toEqual({ c: 0 });
    db.close();
  });
});

describe('embedding model ready marker', () => {
  it('only reports cached after a successful load wrote the marker', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'samplerhub-embed-'));
    tempDirs.push(dir);
    setEmbeddingCacheDirForTests(dir);
    expect(isEmbeddingModelCached()).toBe(false);
    markEmbeddingModelReady();
    expect(isEmbeddingModelCached()).toBe(true);
    expect(fs.existsSync(path.join(dir, 'all-MiniLM-L6-v2.ready'))).toBe(true);
  });
});

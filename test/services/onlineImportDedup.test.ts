// @vitest-environment node
import { describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import {
  applyImportedSampleMetadata,
  buildCandidateFileNames,
  findDuplicateSampleByHash,
  findExistingSampleByPathOrName,
} from '../../electron/main/services/onlineImportDedup';

function createDb(withCategoryLocked = true): Database.Database {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL
    );
    CREATE TABLE samples (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      file_path TEXT NOT NULL,
      file_name TEXT NOT NULL,
      file_hash TEXT NOT NULL DEFAULT '',
      category_id INTEGER,
      ${withCategoryLocked ? 'category_locked INTEGER DEFAULT 0,' : ''}
      is_favorite INTEGER DEFAULT 0
    );
    CREATE TABLE sample_categories (
      sample_id INTEGER NOT NULL,
      category_id INTEGER NOT NULL,
      is_primary INTEGER DEFAULT 0,
      PRIMARY KEY (sample_id, category_id)
    );
    CREATE TABLE tags (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE
    );
    CREATE TABLE sample_tags (
      sample_id INTEGER NOT NULL,
      tag_id INTEGER NOT NULL,
      PRIMARY KEY (sample_id, tag_id)
    );
  `);
  return db;
}

describe('onlineImportDedup', () => {
  it('builds candidate filenames for Splice wav/mp3 extension equivalence', () => {
    expect(buildCandidateFileNames('Kick_128.mp3', 'splice')).toEqual(
      expect.arrayContaining(['kick_128.mp3', 'kick_128.wav']),
    );
    expect(buildCandidateFileNames('Pad.ogg', 'freesound')).toEqual(['pad.ogg']);
    expect(buildCandidateFileNames('')).toEqual([]);
  });

  it('finds existing sample by path or candidate name and ignores missing files', () => {
    const db = createDb();
    db.prepare('INSERT INTO samples (file_path, file_name, file_hash) VALUES (?, ?, ?)').run(
      'D:/Lib/Tech_Loop.wav',
      'Tech_Loop.wav',
      'hash-1',
    );
    db.prepare('INSERT INTO samples (file_path, file_name, file_hash) VALUES (?, ?, ?)').run(
      'D:/Lib/Deleted.wav',
      'Deleted.wav',
      'hash-2',
    );

    const byPath = findExistingSampleByPathOrName(db, {
      targetPath: 'd:/lib/tech_loop.wav',
      fileName: 'Other.mp3',
      fileExists: (p) => p === 'D:/Lib/Tech_Loop.wav',
    });
    expect(byPath?.id).toBe(1);

    const bySpliceName = findExistingSampleByPathOrName(db, {
      fileName: 'Tech_Loop.mp3',
      source: 'splice',
      fileExists: (p) => p === 'D:/Lib/Tech_Loop.wav',
    });
    expect(bySpliceName?.id).toBe(1);

    const deletedSkipped = findExistingSampleByPathOrName(db, {
      fileName: 'Deleted.wav',
      fileExists: () => false,
    });
    expect(deletedSkipped).toBeNull();
  });

  it('finds duplicate sample by content hash excluding self', () => {
    const db = createDb();
    db.prepare('INSERT INTO samples (file_path, file_name, file_hash) VALUES (?, ?, ?)').run('D:/Lib/A.wav', 'A.wav', 'same-hash');
    db.prepare('INSERT INTO samples (file_path, file_name, file_hash) VALUES (?, ?, ?)').run('D:/Lib/B.wav', 'B.wav', 'same-hash');

    const dup = findDuplicateSampleByHash(db, {
      fileHash: 'same-hash',
      excludeId: 2,
      fileExists: () => true,
    });
    expect(dup?.id).toBe(1);

    const none = findDuplicateSampleByHash(db, {
      fileHash: 'missing-hash',
      excludeId: 2,
      fileExists: () => true,
    });
    expect(none).toBeNull();
  });

  it('applies category, tags, and favorite with and without category_locked column', () => {
    const dbLocked = createDb(true);
    dbLocked.prepare('INSERT INTO categories (name) VALUES (?)').run('Drums');
    dbLocked.prepare('INSERT INTO samples (file_path, file_name, file_hash) VALUES (?, ?, ?)').run('D:/Lib/K.wav', 'K.wav', 'h1');

    const res1 = applyImportedSampleMetadata(dbLocked, 1, {
      categoryId: 1,
      tagNames: ['Tech House', 'Punchy', 'Tech House'],
      markFavorite: true,
    });
    expect(res1).toEqual({ appliedCategoryId: 1, appliedTagCount: 2, markedFavorite: true });

    const row1 = dbLocked.prepare('SELECT category_id, category_locked, is_favorite FROM samples WHERE id = 1').get() as {
      category_id: number;
      category_locked: number;
      is_favorite: number;
    };
    expect(row1).toEqual({ category_id: 1, category_locked: 1, is_favorite: 1 });
    expect(dbLocked.prepare('SELECT COUNT(*) AS c FROM sample_categories WHERE sample_id = 1 AND is_primary = 1').get()).toEqual({ c: 1 });
    expect(dbLocked.prepare('SELECT COUNT(*) AS c FROM sample_tags WHERE sample_id = 1').get()).toEqual({ c: 2 });

    const dbLegacy = createDb(false);
    dbLegacy.prepare('INSERT INTO categories (name) VALUES (?)').run('Bass');
    dbLegacy.prepare('INSERT INTO samples (file_path, file_name, file_hash) VALUES (?, ?, ?)').run('D:/Lib/B.wav', 'B.wav', 'h2');

    const res2 = applyImportedSampleMetadata(dbLegacy, 1, {
      categoryId: 1,
      tagNames: ['Sub'],
      markFavorite: false,
    });
    expect(res2).toEqual({ appliedCategoryId: 1, appliedTagCount: 1, markedFavorite: false });
    const row2 = dbLegacy.prepare('SELECT category_id, is_favorite FROM samples WHERE id = 1').get() as {
      category_id: number;
      is_favorite: number;
    };
    expect(row2).toEqual({ category_id: 1, is_favorite: 0 });
  });
});

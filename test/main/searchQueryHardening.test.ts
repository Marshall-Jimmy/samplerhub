import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import {
  buildSynonymFtsQuery,
  expandQueryWithSynonyms,
} from '../../electron/main/services/semanticSearch';
import { sanitizeFtsQuery } from '../../electron/main/services/ipcValidation';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');

/**
 * Regression coverage for the FTS5 query builders used by samples:search.
 * Typing a bare double quote (or other FTS operator characters) in the search
 * box used to produce `""kick"*` -> SQLite `unterminated string`, failing the
 * whole search instead of returning results.
 */
describe('FTS5 query hardening', () => {
  function makeFtsDb() {
    const db = new Database(':memory:');
    db.exec('CREATE VIRTUAL TABLE samples_fts USING fts5(file_name, tags)');
    const insert = db.prepare('INSERT INTO samples_fts(rowid, file_name, tags) VALUES (?, ?, ?)');
    insert.run(1, 'Kick_808_Dark.wav', '');
    insert.run(2, 'Snare_Tight.wav', 'trap');
    insert.run(3, '底鼓_重击.wav', 'kick');
    return db;
  }

  function runMatch(db: any, query: string): number[] {
    return (db.prepare('SELECT rowid FROM samples_fts WHERE samples_fts MATCH ?').all(query) as Array<{ rowid: number }>)
      .map((r) => r.rowid);
  }

  it('keeps quote-prefixed input searchable instead of throwing unterminated string', () => {
    const db = makeFtsDb();
    try {
      const query = buildSynonymFtsQuery('"kick');
      expect(query).not.toContain('""');
      expect(query).toContain('"kick"*');
      expect(() => runMatch(db, query)).not.toThrow();
      expect(runMatch(db, query)).toContain(1);
    } finally {
      db.close();
    }
  });

  it('strips every FTS operator character from expanded terms', () => {
    const db = makeFtsDb();
    try {
      for (const raw of ['kick*', '(kick)', 'kick^2', 'ki:ck', '"kick"*', 'kick AND', '* * *', '"']) {
        const query = buildSynonymFtsQuery(raw);
        if (query.length > 0) {
          // Every OR-ed piece must be a well-formed quoted prefix token.
          for (const piece of query.split(' OR ')) {
            expect(piece).toMatch(/^"[^"()^:]+"\*$/);
          }
          expect(() => runMatch(db, query)).not.toThrow();
        }
      }
    } finally {
      db.close();
    }
  });

  it('returns an empty MATCH expression when nothing usable is left', () => {
    expect(buildSynonymFtsQuery('"')).toBe('');
    expect(buildSynonymFtsQuery('***')).toBe('');
    expect(buildSynonymFtsQuery('')).toBe('');
  });

  it('still expands synonyms for normal queries and survives non-string input', () => {
    expect(expandQueryWithSynonyms('Kick')).toContain('底鼓');
    expect(buildSynonymFtsQuery('kick')).toContain('"kick"*');
    expect(buildSynonymFtsQuery(undefined as unknown as string)).toBe('');
  });

  it('sanitizeFtsQuery output never produces invalid MATCH for quoted terms', () => {
    const db = makeFtsDb();
    try {
      const terms = sanitizeFtsQuery('"ki*ck"').split(/\s+/).filter(Boolean);
      const expr = terms.map((t) => `"${t}" *`).join(' AND ');
      expect(() => runMatch(db, expr)).not.toThrow();
    } finally {
      db.close();
    }
  });
});

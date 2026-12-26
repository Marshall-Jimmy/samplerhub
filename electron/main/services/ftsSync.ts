/**
 * Incremental FTS5 sync for standalone `samples_fts(file_name, tags)` table.
 *
 * Standalone FTS5 supports ordinary SQL `INSERT OR REPLACE` and `DELETE FROM`, so
 * per-row maintenance inside existing write transactions is trivially safe and
 * never requires full index rebuilds. Includes a circuit breaker that rebuilds
 * once and disables incremental maintenance if anything unexpected occurs.
 */
import { logger } from './logger';
import { rebuildFtsIndex } from './database';

let incrementalDisabled = false;

export function upsertFtsRow(sqlite: any, id: number, fileName: string, tags?: string | null): void {
  if (incrementalDisabled || !id) return;
  try {
    sqlite.prepare('INSERT OR REPLACE INTO samples_fts(rowid, file_name, tags) VALUES (?, ?, ?)').run(id, fileName, tags ?? '');
  } catch (err) {
    fallbackRebuild(err);
  }
}

export function ftsInsertNew(sqlite: any, id: number, fileName: string, tags?: string | null): void {
  upsertFtsRow(sqlite, id, fileName, tags);
}

export function deleteFtsRowsInTransaction(sqlite: any, ids: number[]): void {
  if (incrementalDisabled || !ids.length) return;
  try {
    for (let i = 0; i < ids.length; i += 400) {
      const part = ids.slice(i, i + 400);
      const placeholders = part.map(() => '?').join(',');
      sqlite.prepare(`DELETE FROM samples_fts WHERE rowid IN (${placeholders})`).run(...part);
    }
  } catch (err) {
    fallbackRebuild(err);
  }
}

function fallbackRebuild(err: unknown): void {
  if (incrementalDisabled) return;
  incrementalDisabled = true;
  logger.warn('[FTS] Incremental sync failed, rebuilding full index once:', (err as Error)?.message ?? err);
  try { rebuildFtsIndex(); } catch (e) { logger.error('[FTS] Fallback rebuild failed:', e); }
}

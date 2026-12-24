import { deleteWaveformFiles } from './waveformGenerator';

/** Tables that reference samples(id) without ON DELETE CASCADE. */
const DEPENDENT_SAMPLE_TABLES = [
  'sample_tags',
  'recent_samples',
  'playlist_items',
  'usage_stats',
  'sample_categories',
  'audio_segments',
  'sample_ucs_tags',
  'game_metadata',
];

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/**
 * Delete samples together with every dependent row in one transaction.
 *
 * The old code either relied on cascades that do not exist for
 * sample_tags/recent_samples (so deleting a tagged or recently played sample
 * failed with FOREIGN KEY constraint failed and was silently swallowed), or
 * built one huge `IN (...)` list that can exceed SQLite's variable limit.
 */
/**
 * Deletes sample rows inside an ALREADY OPEN transaction (no BEGIN/COMMIT of its
 * own), keeping dependent tables and the standalone FTS5 index in sync.
 */
export function deleteSampleRowsInTransaction(sqlite: any, ids: number[]): number {
  const unique = Array.from(new Set(ids.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0)));
  if (unique.length === 0) return 0;

  let deleted = 0;
  for (const part of chunk(unique, 400)) {
    const placeholders = part.map(() => '?').join(',');
    // Standalone FTS5 rows are keyed by rowid = samples.id; delete inside the
    // same transaction before removing `samples` rows.
    try {
      sqlite.prepare(`DELETE FROM samples_fts WHERE rowid IN (${placeholders})`).run(...part);
    } catch {
      // FTS table may not exist yet on a brand-new DB before init completes.
    }
    for (const table of DEPENDENT_SAMPLE_TABLES) {
      try {
        sqlite.prepare(`DELETE FROM ${table} WHERE sample_id IN (${placeholders})`).run(...part);
      } catch {
        // Optional/legacy table may not exist in older databases.
      }
    }
    deleted += sqlite.prepare(`DELETE FROM samples WHERE id IN (${placeholders})`).run(...part).changes;
  }
  return deleted;
}

export function deleteSampleRows(sqlite: any, ids: number[]): number {
  const unique = Array.from(new Set(ids.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0)));
  if (unique.length === 0) return 0;

  let deleted = 0;
  sqlite.exec('BEGIN IMMEDIATE');
  try {
    deleted = deleteSampleRowsInTransaction(sqlite, unique);
    sqlite.exec('COMMIT');
  } catch (err) {
    try { sqlite.exec('ROLLBACK'); } catch { /* ignore */ }
    throw err;
  }
  return deleted;
}

/** Delete sample rows and their waveform/peak cache files. */
export async function deleteSamplesAndArtifacts(sqlite: any, ids: number[]): Promise<number> {
  const unique = Array.from(new Set(ids.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0)));
  const deleted = deleteSampleRows(sqlite, unique);
  // Bounded concurrency: never fan out tens of thousands of concurrent file
  // deletes (that spikes OS file handles and disk queue depth).
  for (let i = 0; i < unique.length; i += 64) {
    await Promise.all(unique.slice(i, i + 64).map((id) => deleteWaveformFiles(id).catch(() => undefined)));
  }
  return deleted;
}

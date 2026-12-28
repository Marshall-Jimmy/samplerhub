/**
 * Pure, unit-testable helpers for online sample import auto-deduplication
 * and post-import category / tag / favorite assignment.
 */
import fs from 'node:fs';
import path from 'node:path';

export interface ExistingSampleMatch {
  id: number;
  file_path: string;
  file_name: string;
  file_hash: string;
}

export interface ImportedSampleMetadata {
  categoryId?: number | null;
  tagIds?: number[];
  tagNames?: string[];
  markFavorite?: boolean;
}

function sanitizeSegment(raw: string): string {
  return raw.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 120) || 'sample';
}

/**
 * Returns lower-case candidate filenames used to detect an already-imported copy
 * (handles extension differences between MP3 preview names and WAV Splice exports).
 */
export function buildCandidateFileNames(fileName: string, source?: string): string[] {
  const base = path.basename(fileName || '').trim();
  if (!base) return [];
  const candidates = new Set<string>();
  candidates.add(base.toLowerCase());

  if (source === 'splice') {
    const stem = base.replace(/\.[a-z0-9]{2,5}$/i, '');
    const cleanStem = sanitizeSegment(stem);
    if (cleanStem) {
      candidates.add(`${cleanStem}.wav`.toLowerCase());
      candidates.add(`${cleanStem}.mp3`.toLowerCase());
    }
    if (stem) {
      candidates.add(`${stem}.wav`.toLowerCase());
      candidates.add(`${stem}.mp3`.toLowerCase());
    }
  }
  return Array.from(candidates);
}

/**
 * Looks up an already-imported local sample by exact path (case-insensitive)
 * or candidate filenames, verifying the file still exists on disk.
 */
export function findExistingSampleByPathOrName(
  sqlite: any,
  params: {
    targetPath?: string;
    fileName: string;
    source?: string;
    fileExists?: (filePath: string) => boolean;
  },
): ExistingSampleMatch | null {
  const exists = params.fileExists ?? ((p: string) => fs.existsSync(p));

  if (params.targetPath) {
    const row = sqlite
      .prepare('SELECT id, file_path, file_name, file_hash FROM samples WHERE LOWER(file_path) = LOWER(?) LIMIT 1')
      .get(params.targetPath) as ExistingSampleMatch | undefined;
    if (row && exists(row.file_path)) {
      return row;
    }
  }

  const candidates = buildCandidateFileNames(params.fileName, params.source);
  if (candidates.length === 0) return null;

  const placeholders = candidates.map(() => '?').join(',');
  const rows = sqlite
    .prepare(`SELECT id, file_path, file_name, file_hash FROM samples WHERE LOWER(file_name) IN (${placeholders}) ORDER BY id ASC LIMIT 20`)
    .all(...candidates) as ExistingSampleMatch[];

  for (const row of rows) {
    if (row && exists(row.file_path)) {
      return row;
    }
  }
  return null;
}

/**
 * Looks up another existing sample row with the identical content hash.
 */
export function findDuplicateSampleByHash(
  sqlite: any,
  params: {
    fileHash: string;
    excludeId: number;
    fileExists?: (filePath: string) => boolean;
  },
): ExistingSampleMatch | null {
  const hash = (params.fileHash || '').trim();
  if (!hash) return null;
  const exists = params.fileExists ?? ((p: string) => fs.existsSync(p));

  const rows = sqlite
    .prepare('SELECT id, file_path, file_name, file_hash FROM samples WHERE file_hash = ? AND id != ? ORDER BY id ASC LIMIT 10')
    .all(hash, params.excludeId) as ExistingSampleMatch[];

  for (const row of rows) {
    if (row && exists(row.file_path)) {
      return row;
    }
  }
  return null;
}

function hasTableColumn(sqlite: any, tableName: string, columnName: string): boolean {
  try {
    const cols = sqlite.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{ name: string }>;
    return cols.some((c) => c.name === columnName);
  } catch {
    return false;
  }
}

/**
 * Applies optional category (with lock), tag IDs, tag names (auto-created if missing),
 * and favorite flag to an imported or deduplicated sample row.
 */
export function applyImportedSampleMetadata(
  sqlite: any,
  sampleId: number,
  meta: ImportedSampleMetadata,
): { appliedCategoryId?: number; appliedTagCount: number; markedFavorite: boolean } {
  let appliedCategoryId: number | undefined;
  let appliedTagCount = 0;
  let markedFavorite = false;

  if (!Number.isInteger(sampleId) || sampleId <= 0) {
    return { appliedTagCount: 0, markedFavorite: false };
  }

  if (meta.categoryId && Number.isInteger(meta.categoryId) && meta.categoryId > 0) {
    const cat = sqlite.prepare('SELECT id FROM categories WHERE id = ? LIMIT 1').get(meta.categoryId) as { id: number } | undefined;
    if (cat) {
      if (hasTableColumn(sqlite, 'samples', 'category_locked')) {
        sqlite.prepare('UPDATE samples SET category_id = ?, category_locked = 1 WHERE id = ?').run(cat.id, sampleId);
      } else {
        sqlite.prepare('UPDATE samples SET category_id = ? WHERE id = ?').run(cat.id, sampleId);
      }
      try {
        sqlite.prepare('DELETE FROM sample_categories WHERE sample_id = ? AND is_primary = 1').run(sampleId);
        sqlite.prepare('INSERT OR REPLACE INTO sample_categories (sample_id, category_id, is_primary) VALUES (?, ?, 1)').run(sampleId, cat.id);
      } catch {
        // Optional join table on legacy DBs
      }
      appliedCategoryId = cat.id;
    }
  }

  const resolvedTagIds = new Set<number>();
  if (Array.isArray(meta.tagIds)) {
    for (const rawId of meta.tagIds) {
      const id = Number(rawId);
      if (Number.isInteger(id) && id > 0) resolvedTagIds.add(id);
    }
  }

  if (Array.isArray(meta.tagNames)) {
    const insertTag = sqlite.prepare('INSERT OR IGNORE INTO tags (name) VALUES (?)');
    const getTag = sqlite.prepare('SELECT id FROM tags WHERE name = ? LIMIT 1');
    for (const rawName of meta.tagNames) {
      const name = String(rawName || '').trim().slice(0, 48);
      if (!name) continue;
      insertTag.run(name);
      const row = getTag.get(name) as { id: number } | undefined;
      if (row) resolvedTagIds.add(row.id);
    }
  }

  if (resolvedTagIds.size > 0) {
    const insertSampleTag = sqlite.prepare('INSERT OR IGNORE INTO sample_tags (sample_id, tag_id) VALUES (?, ?)');
    for (const tagId of resolvedTagIds) {
      try {
        const res = insertSampleTag.run(sampleId, tagId);
        if (res.changes > 0) appliedTagCount++;
      } catch {
        // Ignore invalid foreign key tag IDs
      }
    }
  }

  if (meta.markFavorite === true) {
    sqlite.prepare('UPDATE samples SET is_favorite = 1 WHERE id = ?').run(sampleId);
    markedFavorite = true;
  }

  return { appliedCategoryId, appliedTagCount, markedFavorite };
}

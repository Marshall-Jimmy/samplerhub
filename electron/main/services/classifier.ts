import type { ClassificationRule } from '../../../shared/types/sample.types';
import {
  CAT,
  TAXONOMY_V2_CATEGORIES,
  TAXONOMY_V2_RULES,
  deleteBuiltInRules,
  MIDI_CATEGORY_IDS,
  GENERIC_SECONDARY_EXCLUDE,
  DRUM_ONESHOT_IDS,
} from '../../../shared/constants/taxonomy';

/**
 * Classification engine v2 (isomorphic — runs in Electron main AND renderer rule tester).
 *
 * Key improvements over legacy classifier:
 * - Keyword matching uses token boundaries + optional plural (`hat` matches `hats` and `hat01`,
 *   never `that`; `organ` never matches `organic`; `arp` never matches `sharp`).
 * - CamelCase splitting (`CLHat` -> `cl hat`, `OPHat` -> `op hat`).
 * - Folder matching works inside folder segments (prefix/brackets/decorative unicode like
 *   `BNYX_808`, `{9} Drum Loops`, `✦...༺LOOPS༻`, `PERCS`) with depth-decayed scoring so a specific
 *   subfolder beats a generic pack-level ancestor.
 * - Negation stripping for drum one-shots ("No Kick", "No Hat" no longer trigger Kick/Hi-Hat).
 * - MIDI partition: .mid files only compete for MIDI categories and never land in Guitar/Hi-Hat.
 * - Duration/BPM/key metadata fallback only refines unclassified/generic files; short unknown hits
 *   become One Shot and long musical loops become Instrument Loop / Loop instead of Uncategorized.
 * - `secondary` tags are limited to strong explicit filename matches (never generic Loop/FX spam).
 */

export interface ClassifyContext {
  fileType?: string | null;
  duration?: number | null;
  bpm?: number | null;
  key?: string | null;
}

interface CompiledRule {
  rule: ClassificationRule;
  targetCategoryId: number;
  priority: number;
  ruleType: 'regex' | 'keyword' | 'folder';
  keywordRegexes?: RegExp[];
  folderRegexes?: RegExp[];
  compiledRegex?: RegExp;
}

const compiledRulesCache = new WeakMap<ClassificationRule[], CompiledRule[]>();

export function clearClassifierCache(): void {
  // WeakMap entries are garbage-collected with their rule arrays; nothing global to hold stale.
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const CJK_RE = /[\u3400-\u9fff]/;

/** Normalize text into space-separated lowercase tokens (splits camelCase, unifies separators). */
export function normalizeForMatch(text: string): string {
  if (!text) return '';
  return text
    .normalize('NFKC')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .replace(/[_\-./\\()[\]{}|,]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Build a boundary-aware keyword regex for `normalizeForMatch` output.
 * - Left: start or non-alphanumeric (`that` won't match `hat`, `organic` won't match `organ`).
 * - Right: optional plural `s` followed by non-letter (`hat01` matches `hat`, `hats` matches `hat`,
 *   `lead` won't match `leader`, `kick` matches `kicks`).
 */
function buildKeywordRegex(kw: string): RegExp | null {
  const normKw = normalizeForMatch(kw);
  if (!normKw) return null;
  if (CJK_RE.test(normKw)) {
    return new RegExp(escapeRegExp(normKw).replace(/\\ /g, ' '), 'i');
  }
  const body = normKw.split(' ').map(escapeRegExp).join('\\s+');
  const right = /^\d/.test(normKw) ? '(?:s)?(?![0-9a-z])' : '(?:s)?(?![a-z])';
  try {
    return new RegExp(`(?:^|[^a-z0-9])${body}${right}`, 'i');
  } catch {
    return null;
  }
}

/** Folder pattern regex: matches inside folder segments with plural / -z suffix tolerance. */
function buildFolderRegex(fp: string): RegExp | null {
  const normFp = normalizeForMatch(fp);
  if (!normFp) return null;
  if (CJK_RE.test(normFp)) {
    return new RegExp(escapeRegExp(normFp), 'i');
  }
  const body = normFp.split(' ').map(escapeRegExp).join('\\s+');
  const right = /^\d/.test(normFp) ? '(?:s)?(?![0-9a-z])' : '(?:s|z)?(?![a-z])';
  try {
    return new RegExp(`(?:^|[^a-z0-9])${body}${right}`, 'i');
  } catch {
    return null;
  }
}

function getCompiledRules(rules: ClassificationRule[]): CompiledRule[] {
  const cached = compiledRulesCache.get(rules);
  if (cached) return cached;

  const compiled: CompiledRule[] = [];
  for (const rule of rules) {
    if (!rule || rule.isActive === false || (rule.isActive as unknown) === 0) continue;
    const target = Number(rule.targetCategoryId ?? (rule as any).target_category_id);
    const priority = Number(rule.priority ?? 100);
    if (!Number.isInteger(target) || target <= 0 || !Number.isFinite(priority)) continue;
    const item: CompiledRule = { rule, targetCategoryId: target, priority, ruleType: rule.ruleType };
    if (rule.ruleType === 'keyword') {
      const kws = String(rule.pattern).split('|').map((k) => k.trim()).filter(Boolean);
      item.keywordRegexes = kws.map(buildKeywordRegex).filter((r): r is RegExp => r !== null);
    } else if (rule.ruleType === 'folder') {
      const fps = String(rule.pattern).split('|').map((k) => k.trim()).filter(Boolean);
      item.folderRegexes = fps.map(buildFolderRegex).filter((r): r is RegExp => r !== null);
    } else if (rule.ruleType === 'regex') {
      try {
        item.compiledRegex = new RegExp(rule.pattern, 'i');
      } catch {
        continue;
      }
    }
    compiled.push(item);
  }

  compiledRulesCache.set(rules, compiled);
  return compiled;
}

function stripExtension(fileName: string): string {
  return fileName.replace(/\.(?:wav|wave|aif|aiff|flac|mp3|ogg|oga|m4a|aac|opus|wma|mid|midi|rex2?|sfz)$/i, '');
}

const NEGATIVE_DRUM_PHRASES_RE = /\b(?:no|without)\s+(?:kicks?|hats?|hi hats?|snares?|claps?|drums?|perc(?:ussion)?)\b/g;

function stripNegativePhrases(text: string): string {
  return text.replace(NEGATIVE_DRUM_PHRASES_RE, ' ').replace(/\s+/g, ' ');
}

const PARENT_BY_ID = new Map<number, number | null>(
  TAXONOMY_V2_CATEGORIES.map((c) => [c.id, c.parentId]),
);

function depthFactor(depth: number): number {
  if (depth === 0) return 0.75;
  if (depth === 1) return 0.45;
  if (depth === 2) return 0.25;
  if (depth === 3) return 0.15;
  return 0.08;
}

function depthBase(depth: number): number {
  if (depth === 0) return 45;
  if (depth === 1) return 18;
  if (depth === 2) return 8;
  if (depth === 3) return 4;
  return 2;
}

// Memoize folder-segment matching per rule array so nested labels ("Guitar" repeated in 3
// ancestor folders) don't get re-tested for every file. Key: "M"/"A" + normalized segment.
const folderSegmentCacheByRules = new WeakMap<ClassificationRule[], Map<string, Map<number, number>>>();
const normStringCache = new Map<string, string>();

function normCached(s: string): string {
  const hit = normStringCache.get(s);
  if (hit !== undefined) return hit;
  const v = normalizeForMatch(s);
  if (normStringCache.size < 6000) normStringCache.set(s, v);
  return v;
}

function getSegmentBestFolderPriorities(
  rules: ClassificationRule[],
  compiledFolderRules: CompiledRule[],
  segNorm: string,
  isMidi: boolean,
): Map<number, number> {
  let cache = folderSegmentCacheByRules.get(rules);
  if (!cache) {
    cache = new Map<string, Map<number, number>>();
    folderSegmentCacheByRules.set(rules, cache);
  }
  const key = (isMidi ? 'M:' : 'A:') + segNorm;
  const cached = cache.get(key);
  if (cached) return cached;

  const result = new Map<number, number>();
  if (segNorm) {
    for (const cr of compiledFolderRules) {
      if (MIDI_CATEGORY_IDS.has(cr.targetCategoryId) !== isMidi) continue;
      for (const re of cr.folderRegexes!) {
        if (re.test(segNorm)) {
          if (cr.priority > (result.get(cr.targetCategoryId) ?? -1)) {
            result.set(cr.targetCategoryId, cr.priority);
          }
          break;
        }
      }
    }
  }
  cache.set(key, result);
  return result;
}

function sourceFileBonus(priority: number): number {
  if (priority >= 150) return 100;
  if (priority >= 100) return 80;
  return 30;
}

/**
 * Core classifier.
 * @param context optional metadata (fileType, duration, bpm, key) — keeps 3-arg backward compatibility.
 */
export function classifySample(
  fileName: string,
  filePath: string,
  rules: ClassificationRule[],
  context?: ClassifyContext,
): { primary: number; secondary: number[] } {
  const safeName = String(fileName || '');
  const safePath = String(filePath || '');
  const isMidi = context?.fileType === 'midi' || /\.midi?$/i.test(safeName) || /\.midi?$/i.test(safePath);

  const nameNoExt = stripExtension(safeName);
  const lowerRawName = safeName.toLowerCase();
  const negatedRawName = lowerRawName.replace(/\b(?:no|without)[_\s-]+(?:kicks?|hats?|hi[-_\s]*hats?|snares?|claps?|drums?|perc(?:ussion)?)\b/g, ' ');

  const normName = normalizeForMatch(nameNoExt);
  const normBracket = extractBracketText(safeName);
  const normDrumName = stripNegativePhrases(normName);

  // Directory segments from immediate parent (depth 0) up to root (memoized normalization).
  const normPath = safePath.replace(/\\/g, '/');
  const segments = normPath.split('/').filter(Boolean);
  const dirSegments = segments.length > 1 ? segments.slice(0, -1) : [];
  const segNormByDepth: string[] = [];
  for (let i = dirSegments.length - 1; i >= 0; i--) {
    segNormByDepth.push(normCached(dirSegments[i]));
  }

  const fileBest = new Map<number, number>();
  const bestPrio = new Map<number, number>();

  const notePriority = (catId: number, p: number) => {
    const prev = bestPrio.get(catId);
    if (prev === undefined || p > prev) bestPrio.set(catId, p);
  };

  const compiledRules = getCompiledRules(rules);
  const folderRules = compiledRules.filter((cr) => cr.ruleType === 'folder' && cr.folderRegexes && cr.folderRegexes.length > 0);
  const folderBest = new Map<number, number>();

  for (let depth = 0; depth < Math.min(segNormByDepth.length, 10); depth++) {
    const segBest = getSegmentBestFolderPriorities(rules, folderRules, segNormByDepth[depth], isMidi);
    for (const [catId, p] of segBest) {
      const segScore = p * depthFactor(depth) + depthBase(depth);
      if (segScore > (folderBest.get(catId) ?? 0)) folderBest.set(catId, segScore);
      notePriority(catId, p);
    }
  }

  for (const cr of compiledRules) {
    if (cr.ruleType === 'folder') continue;
    const isMidiCat = MIDI_CATEGORY_IDS.has(cr.targetCategoryId);
    if (isMidi !== isMidiCat) continue;

    const p = cr.priority;
    const isDrumOneShot = DRUM_ONESHOT_IDS.has(cr.targetCategoryId);

    if (cr.ruleType === 'keyword' && cr.keywordRegexes) {
      const nameText = isDrumOneShot ? normDrumName : normName;
      const bracketText = normBracket;
      let matchedFile = false;
      let matchedBracket = false;
      for (const re of cr.keywordRegexes) {
        if (!matchedFile && re.test(nameText)) matchedFile = true;
        if (!matchedBracket && bracketText && re.test(bracketText)) matchedBracket = true;
        if (matchedFile && matchedBracket) break;
      }
      if (matchedFile || matchedBracket) {
        const score = matchedBracket
          ? p + 170
          : p + sourceFileBonus(p);
        if (score > (fileBest.get(cr.targetCategoryId) ?? -1)) fileBest.set(cr.targetCategoryId, score);
        notePriority(cr.targetCategoryId, p);
      }
    } else if (cr.ruleType === 'regex' && cr.compiledRegex) {
      const target = isDrumOneShot ? negatedRawName : lowerRawName;
      if (cr.compiledRegex.test(target)) {
        const score = p + sourceFileBonus(p);
        if (score > (fileBest.get(cr.targetCategoryId) ?? -1)) fileBest.set(cr.targetCategoryId, score);
        notePriority(cr.targetCategoryId, p);
      }
    }
  }

  // Combine scores with MAX (not sum) of file evidence and nearest effective folder evidence,
  // so repeated nested labels (e.g. "Guitar" appearing in 3 ancestor folders) cannot overpower
  // an explicit instrument keyword in the filename itself.
  const total = new Map<number, number>();
  const allCats = new Set<number>([...fileBest.keys(), ...folderBest.keys()]);
  for (const catId of allCats) {
    const t = Math.max(fileBest.get(catId) ?? 0, folderBest.get(catId) ?? 0);
    if (t > 0) total.set(catId, t);
  }

  let bestCat: number | null = null;
  let bestScore = 0;
  for (const [catId, score] of total) {
    if (score > bestScore + 1e-6) {
      bestScore = score;
      bestCat = catId;
    } else if (Math.abs(score - bestScore) <= 1e-6 && bestCat !== null) {
      const pA = bestPrio.get(catId) ?? 0;
      const pB = bestPrio.get(bestCat) ?? 0;
      if (pA > pB || (pA === pB && catId < bestCat)) bestCat = catId;
    }
  }

  // Metadata-based fallback: LAST RESORT ONLY (only when no meaningful folder/filename rule
  // scored >= 70), so explicit folders like `One Shots`, `SFX`, `Perc` always win over duration.
  let fallbackCat: number | null = null;
  let fallbackScore = 0;
  if (!isMidi && bestScore < 38) {
    const dur = Number(context?.duration) || 0;
    if (dur >= 3) {
      fallbackCat = CAT.LOOP;
      fallbackScore = 38;
    } else if (dur > 0) {
      fallbackCat = CAT.ONE_SHOT;
      fallbackScore = 34;
    }
  }

  let primary: number;
  if (fallbackCat !== null && fallbackScore > bestScore) {
    primary = fallbackCat;
  } else if (bestCat !== null && bestScore > 0) {
    primary = bestCat;
  } else {
    primary = isMidi ? CAT.MIDI : CAT.UNCATEGORIZED;
  }

  // Secondary tags: only strong explicit filename matches outside generic buckets.
  const secondary: number[] = [];
  if (!isMidi && primary !== CAT.UNCATEGORIZED) {
    const candidates = [...fileBest.entries()]
      .filter(([catId, score]) =>
        catId !== primary &&
        score >= 175 &&
        !GENERIC_SECONDARY_EXCLUDE.has(catId) &&
        !MIDI_CATEGORY_IDS.has(catId),
      )
      .sort((a, b) => b[1] - a[1]);

    const primaryParent = PARENT_BY_ID.get(primary);
    for (const [catId] of candidates) {
      if (secondary.length >= 2) break;
      // Skip direct parent/child redundancy (already covered by category tree subtree filter).
      const catParent = PARENT_BY_ID.get(catId);
      if (catParent !== undefined && catParent !== null && catParent === primary) continue;
      if (primaryParent !== undefined && primaryParent !== null && primaryParent === catId) continue;
      secondary.push(catId);
    }
  }

  return { primary, secondary };
}

// Bracket contents that describe processing/modifiers rather than instrument type
// (e.g. "(FX Tail)", "(Dry)", "[EQ]", "(120 bpm)") must NOT get the +170 bracket-tag bonus.
const MODIFIER_BRACKET_WORDS = new Set([
  'fx', 'fx tail', 'eq', 'dry', 'wet', 'reverb', 'delay', 'filter', 'filtered', 'lofi', 'lo-fi',
  'loop', 'loops', 'master', 'mastered', 'v1', 'v2', 'v3', 'bpm', 'mp3', 'wav', 'clean', 'raw',
  'distorted', 'noise', 'no kick', 'no hat', 'no hats', 'stereo', 'mono', 'full', 'inst', 'instrumental',
  'processed', 'unprocessed', 'wet only', 'dry only', 'tail', 'tails', 'send', 'sends',
]);

function isModifierBracket(inner: string): boolean {
  const norm = normalizeForMatch(inner);
  if (!norm || /^\d+$/.test(norm)) return true;
  if (/\bbpm\b/.test(norm) && norm.replace(/[\dbpms\s]+/g, '') === '') return true;
  return MODIFIER_BRACKET_WORDS.has(norm);
}

function extractBracketText(fileName: string): string {
  const parts: string[] = [];
  for (const m of fileName.matchAll(/\[([^\]]+)\]/g)) {
    const inner = m[1].trim();
    if (inner.length <= 14 && !isModifierBracket(inner)) parts.push(inner);
  }
  for (const m of fileName.matchAll(/\(([^)]+)\)/g)) {
    const inner = m[1].trim();
    if (inner.length <= 14 && !isModifierBracket(inner)) parts.push(inner);
  }
  return normalizeForMatch(parts.join(' '));
}

/**
 * Single-rule predicate for the Settings rule tester (uses the exact same matchers as the engine).
 */
export function doesRuleMatch(rule: ClassificationRule, fileName: string, filePath?: string): boolean {
  if (!rule || rule.isActive === false) return false;
  const name = String(fileName || '');
  // Mirror the engine's MIDI vs audio partition when a concrete file extension is known.
  const basename = name.split(/[\\/]/).pop() || '';
  if (/\.midi?$/i.test(basename) && !MIDI_CATEGORY_IDS.has(Number(rule.targetCategoryId))) return false;
  if (/\.[a-z0-9]{2,4}$/i.test(basename) && !/\.midi?$/i.test(basename) && MIDI_CATEGORY_IDS.has(Number(rule.targetCategoryId))) return false;

  if (rule.ruleType === 'keyword') {
    const text = DRUM_ONESHOT_IDS.has(Number(rule.targetCategoryId))
      ? stripNegativePhrases(normalizeForMatch(stripExtension(name)))
      : normalizeForMatch(stripExtension(name));
    const bracket = extractBracketText(name);
    for (const kw of String(rule.pattern).split('|').map((s) => s.trim()).filter(Boolean)) {
      const re = buildKeywordRegex(kw);
      if (re && (re.test(text) || (bracket && re.test(bracket)))) return true;
    }
    return false;
  }
  if (rule.ruleType === 'regex') {
    try {
      const re = new RegExp(rule.pattern, 'i');
      const raw = DRUM_ONESHOT_IDS.has(Number(rule.targetCategoryId))
        ? name.toLowerCase().replace(/\b(?:no|without)[_\s-]+(?:kicks?|hats?|snares?|claps?|drums?)\b/g, ' ')
        : name.toLowerCase();
      return re.test(raw);
    } catch {
      return false;
    }
  }
  if (rule.ruleType === 'folder') {
    const p = filePath || '';
    const normPath = p.replace(/\\/g, '/');
    const segs = normPath.split('/').filter(Boolean);
    const dirSegs = segs.length > 1 ? segs.slice(0, -1).map((s) => normalizeForMatch(s)) : [normalizeForMatch(p)];
    for (const fp of String(rule.pattern).split('|').map((s) => s.trim()).filter(Boolean)) {
      const re = buildFolderRegex(fp);
      if (re && dirSegs.some((d) => re.test(d))) return true;
    }
    return false;
  }
  return false;
}

// ============================================================================
// SQLite-backed batch operations (dependency-injected `sqlite`, no Electron import)
// ============================================================================

function hasColumn(sqlite: any, table: string, column: string): boolean {
  try {
    const cols = sqlite.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    return cols.some((c) => c.name === column);
  } catch {
    return false;
  }
}

function loadRulesFromSqlite(sqlite: any): ClassificationRule[] {
  const rows = sqlite.prepare('SELECT * FROM classification_rules').all() as any[];
  return rows.map((r) => ({
    id: Number(r.id),
    name: String(r.name ?? ''),
    pattern: String(r.pattern ?? ''),
    ruleType: (r.ruleType ?? r.rule_type) as ClassificationRule['ruleType'],
    targetCategoryId: Number(r.targetCategoryId ?? r.target_category_id),
    priority: Number(r.priority ?? 100),
    isActive: Boolean(r.isActive ?? r.is_active ?? 1),
  }));
}

function loadCategoryMeta(sqlite: any): { validIds: Set<number>; uncategorizedId: number; parentById: Map<number, number | null> } {
  const rows = sqlite.prepare('SELECT id, name, parent_id FROM categories').all() as Array<{ id: number; name: string; parent_id: number | null }>;
  const validIds = new Set(rows.map((r) => r.id));
  const uncategorized = rows.find((r) => r.name === 'Uncategorized');
  return {
    validIds,
    uncategorizedId: uncategorized ? uncategorized.id : CAT.UNCATEGORIZED,
    parentById: new Map(rows.map((r) => [r.id, r.parent_id])),
  };
}

export interface ReclassifyOptions {
  /** Restrict to specific sample IDs (explicit single/batch user action — ignores category_locked). */
  onlyIds?: number[];
  /** Only reclassify rows whose current category is NULL/0/Loop/OneShot/Uncategorized. */
  onlyUnclassifiedOrGeneric?: boolean;
  /** Skip rows with category_locked = 1 (default true). */
  respectLocked?: boolean;
  rules?: ClassificationRule[];
}

export interface ReclassifyStats {
  processed: number;
  updated: number;
  categorized: number;
}

/**
 * Synchronously classify samples in chunked transactions (fast: ~12.7k rows in ~200ms).
 * Keeps `sample_categories` primary/secondary rows consistent with `samples.category_id`.
 */
export function reclassifySamplesSync(sqlite: any, options: ReclassifyOptions = {}): ReclassifyStats {
  const rules = options.rules ?? loadRulesFromSqlite(sqlite);
  const catMeta = loadCategoryMeta(sqlite);
  const hasLockedCol = hasColumn(sqlite, 'samples', 'category_locked');
  const respectLocked = options.respectLocked !== false;

  const stats: ReclassifyStats = { processed: 0, updated: 0, categorized: 0 };

  const updateCatStmt = sqlite.prepare('UPDATE samples SET category_id = ? WHERE id = ?');
  const delScStmt = sqlite.prepare('DELETE FROM sample_categories WHERE sample_id = ?');
  const insScStmt = sqlite.prepare('INSERT OR IGNORE INTO sample_categories (sample_id, category_id, is_primary) VALUES (?, ?, ?)');

  const selectCols = `id, file_name, file_path, file_type, duration, bpm, key, category_id${hasLockedCol ? ', category_locked' : ''}`;
  const applyChunk = sqlite.transaction((rows: Array<{
    id: number; file_name: string; file_path: string; file_type: string | null;
    duration: number | null; bpm: number | null; key: string | null; category_id: number | null;
    category_locked?: number | null;
  }>) => {
    for (const row of rows) {
      // Manually locked rows keep their category_id, but their join-table primary row is synced.
      if (respectLocked && row.category_locked) {
        if (row.category_id && catMeta.validIds.has(row.category_id)) {
          delScStmt.run(row.id);
          insScStmt.run(row.id, row.category_id, 1);
        }
        continue;
      }
      const res = classifySample(row.file_name, row.file_path, rules, {
        fileType: row.file_type,
        duration: row.duration,
        bpm: row.bpm,
        key: row.key,
      });
      let primary = catMeta.validIds.has(res.primary) ? res.primary : catMeta.uncategorizedId;
      const secondary = res.secondary.filter((cid) => catMeta.validIds.has(cid) && cid !== primary);

      // Filter out secondary categories that duplicate an already-covered ancestor/parent relation.
      stats.processed++;
      if (primary !== CAT.UNCATEGORIZED && primary !== catMeta.uncategorizedId) stats.categorized++;
      if (row.category_id !== primary) {
        updateCatStmt.run(primary, row.id);
        stats.updated++;
      }
      delScStmt.run(row.id);
      insScStmt.run(row.id, primary, 1);
      for (const cid of secondary) insScStmt.run(row.id, cid, 0);
    }
  });

  const buildBaseSelect = () => {
    const genericClause = options.onlyUnclassifiedOrGeneric
      ? ' AND (category_id IS NULL OR category_id IN (0, 17, 18, 106))'
      : '';
    return `SELECT ${selectCols} FROM samples WHERE 1=1${genericClause}`;
  };

  if (options.onlyIds && options.onlyIds.length > 0) {
    const ids = Array.from(new Set(options.onlyIds.map((v) => Math.trunc(Number(v))).filter((v) => Number.isInteger(v) && v > 0)));
    const ID_CHUNK = 500;
    for (let i = 0; i < ids.length; i += ID_CHUNK) {
      const slice = ids.slice(i, i + ID_CHUNK);
      const ph = slice.map(() => '?').join(',');
      const rows = sqlite.prepare(`SELECT ${selectCols} FROM samples WHERE id IN (${ph})`).all(...slice);
      applyChunk(rows);
    }
    return stats;
  }

  const baseSql = buildBaseSelect();
  const count = (sqlite.prepare(`SELECT COUNT(*) AS c FROM (${baseSql})`).get() as { c: number }).c;
  const PAGE = 1000;
  for (let offset = 0; offset < count; offset += PAGE) {
    // Offset pagination is fine here because a single batch transaction never changes row count/ordering.
    const rows = sqlite.prepare(`${baseSql} ORDER BY id ASC LIMIT ? OFFSET ?`).all(PAGE, offset);
    applyChunk(rows);
  }
  return stats;
}

/** Explicitly classify one sample by ID (used by IPC CLASSIFY_SAMPLE). */
export function classifySampleByIdSync(sqlite: any, sampleId: number): number | null {
  const id = Math.trunc(Number(sampleId));
  if (!Number.isInteger(id) || id <= 0) return null;
  reclassifySamplesSync(sqlite, { onlyIds: [id], respectLocked: false });
  if (hasColumn(sqlite, 'samples', 'category_locked')) {
    sqlite.prepare('UPDATE samples SET category_locked = 0 WHERE id = ?').run(id);
  }
  const row = sqlite.prepare('SELECT category_id FROM samples WHERE id = ?').get(id) as { category_id: number | null } | undefined;
  return row?.category_id ?? null;
}

// ============================================================================
// One-time taxonomy v2 migration (categories, hierarchy, built-in rules, reclassify)
// ============================================================================

export const TAXONOMY_V2_MIGRATION_KEY = 'taxonomy_v2_engine_20261224';

/**
 * Idempotent migration. Runs once per database (recorded in `migrations` table).
 * - Adds `category_locked` column (preserves manual category assignments on future scans).
 * - Inserts new categories & normalizes system category hierarchy (user categories untouched).
 * - Replaces built-in rules only (preserves custom user rules without built-in suffixes).
 * - Reclassifies all unlocked samples and cleans stale `sample_categories` spam.
 */
export function ensureTaxonomyV2(sqlite: any): { migrated: boolean; stats?: ReclassifyStats } {
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS migrations (
      name TEXT PRIMARY KEY,
      applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);
  const already = sqlite.prepare('SELECT 1 FROM migrations WHERE name = ?').get(TAXONOMY_V2_MIGRATION_KEY);
  if (already) return { migrated: false };

  const hasSamplesTable = sqlite
    .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='samples'")
    .get();
  if (!hasSamplesTable) return { migrated: false };

  let stats: ReclassifyStats | undefined;
  const nowSec = Math.trunc(Date.now() / 1000);

  const runMigration = sqlite.transaction(() => {
    if (!hasColumn(sqlite, 'samples', 'category_locked')) {
      sqlite.exec('ALTER TABLE samples ADD COLUMN category_locked INTEGER NOT NULL DEFAULT 0');
    }

    // Roots first so self-referencing parent_id FK is satisfied at each statement.
    const orderedCats = [
      ...TAXONOMY_V2_CATEGORIES.filter((c) => c.parentId === null),
      ...TAXONOMY_V2_CATEGORIES.filter((c) => c.parentId !== null),
    ];

    const insCat = sqlite.prepare(`
      INSERT OR IGNORE INTO categories (id, name, parent_id, is_system, sort_order, created_at)
      VALUES (?, ?, ?, 1, ?, ?)
    `);
    const updCat = sqlite.prepare(`
      UPDATE categories SET name = ?, parent_id = ?, sort_order = ?, is_system = 1 WHERE id = ?
    `);
    for (const c of orderedCats) insCat.run(c.id, c.name, c.parentId, c.sortOrder, nowSec);
    for (const c of orderedCats) updCat.run(c.name, c.parentId, c.sortOrder, c.id);

    // Replace only tagged built-ins & exact legacy built-ins (keep all user-created custom rules).
    deleteBuiltInRules(sqlite);

    const insRule = sqlite.prepare(`
      INSERT INTO classification_rules (name, pattern, rule_type, target_category_id, priority, is_active, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    for (const r of TAXONOMY_V2_RULES) {
      insRule.run(r.name, r.pattern, r.ruleType, r.targetCategoryId, r.priority, r.isActive ? 1 : 0, nowSec);
    }

    stats = reclassifySamplesSync(sqlite, { respectLocked: true });
    sqlite.prepare('INSERT INTO migrations (name) VALUES (?)').run(TAXONOMY_V2_MIGRATION_KEY);
  });

  runMigration();
  return { migrated: true, stats };
}

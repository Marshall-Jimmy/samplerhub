import type { Category, Tag } from '@shared/types/sample.types';

/**
 * Sample fields differ slightly per IPC endpoint:
 *  - list endpoints (sampleListFields) return `tags` as Tag[] and `category` as object
 *  - raw-row endpoints (detail / smart folders / legacy) may still return the DB
 *    `tags` column (comma-separated inferred tags) and numeric categoryId
 * These helpers normalize both shapes defensively so the UI never crashes on
 * `string.map is not a function` again.
 */
export function normalizeSampleTags(tags: unknown): Tag[] {
  if (Array.isArray(tags)) {
    return tags.filter((t): t is Tag => Boolean(t) && typeof t === 'object' && typeof (t as Tag).name === 'string');
  }
  if (typeof tags === 'string') {
    const trimmed = tags.trim();
    if (trimmed.startsWith('[')) {
      try {
        return normalizeSampleTags(JSON.parse(trimmed));
      } catch {
        return [];
      }
    }
  }
  return [];
}

export function getInferredTags(sample: { inferredTags?: string | null; tags?: unknown } | null | undefined): string | null {
  if (!sample) return null;
  if (typeof sample.inferredTags === 'string') return sample.inferredTags;
  if (sample.inferredTags === null) return null;
  // Raw-row endpoints: a `tags` string that is not a JSON tag array is the inferred tag list.
  if (typeof sample.tags === 'string' && sample.tags.trim() && !sample.tags.trim().startsWith('[')) {
    return sample.tags;
  }
  return null;
}

export function normalizeSampleCategory(category: unknown): Category | null {
  if (!category) return null;
  if (typeof category === 'string') {
    const trimmed = category.trim();
    if (!trimmed.startsWith('{')) return null;
    try {
      return normalizeSampleCategory(JSON.parse(trimmed));
    } catch {
      return null;
    }
  }
  if (typeof category === 'object' && typeof (category as Category).name === 'string') {
    return category as Category;
  }
  return null;
}

export function getSampleCategoryName(category: unknown, fallback: string): string {
  return normalizeSampleCategory(category)?.name || fallback;
}

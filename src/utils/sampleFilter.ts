/**
 * Sample Filter Utils - 共享的采样筛选工具
 *
 * 用于打击垫和音序器的采样选择，基于分类系统筛选。
 * 所有查询都使用 searchSamples（有 limit），避免加载全表。
 */
import { logger } from './logger';

import { ipcClient } from '../services/ipcClient';

/** 打击垫类型到分类名称的映射 */
export const PAD_TYPE_TO_CATEGORY: Record<string, string> = {
  'Kick': 'Kick',
  'Snare': 'Snare',
  'Hi-Hat C': 'Hi-Hat',
  'Hi-Hat O': 'Hi-Hat',
  'Crash': 'Cymbal',
  'Ride': 'Cymbal',
  'Tom Hi': 'Tom',
  'Tom Mid': 'Tom',
  'Tom Lo': 'Tom',
  // Sequencer default track names (previously missing -> fell back to random 500 library rows!)
  'Hi-Hat': 'Hi-Hat',
  'Clap': 'Clap',
  'Tom': 'Tom',
};

export interface SampleSearchHints {
  /** Category names to match in the library's categories table (case-insensitive). */
  categoryNames: string[];
  /** Filename keywords used as fallback when category has few/no samples. */
  keywords: string[];
  /** Short human-readable label for the recommendation tab. */
  label: string;
}

/**
 * Resolve search hints for a track/pad name. Understands both default names
 * (Kick, Hi-Hat, Clap, Tom, Crash...) and returns sensible keyword fallbacks so
 * the picker never dumps 500 unrelated samples.
 */
export function getSampleSearchHints(targetName: string, trackType?: 'drum' | 'loop'): SampleSearchHints {
  const n = targetName.trim().toLowerCase();
  if (trackType === 'loop') return { categoryNames: ['Drum Loop', 'Loop', 'Instrument Loop'], keywords: ['loop'], label: 'Loops' };
  if (/kick|bass drum|^bd$/.test(n)) return { categoryNames: ['Kick'], keywords: ['kick', 'bd'], label: 'Kick' };
  if (/snare|^sd$/.test(n)) return { categoryNames: ['Snare'], keywords: ['snare'], label: 'Snare' };
  if (/clap/.test(n)) return { categoryNames: ['Clap', 'Snare'], keywords: ['clap'], label: 'Clap' };
  if (/hi-?hat|open hat|closed/.test(n)) return { categoryNames: ['Hi-Hat', 'Open Hat'], keywords: ['hihat', 'hat'], label: 'Hi-Hat' };
  if (/crash/.test(n)) return { categoryNames: ['Crash', 'Cymbal'], keywords: ['crash', 'cymbal'], label: 'Crash' };
  if (/ride/.test(n)) return { categoryNames: ['Ride', 'Cymbal'], keywords: ['ride'], label: 'Ride' };
  if (/cymbal/.test(n)) return { categoryNames: ['Cymbal', 'Crash', 'Ride'], keywords: ['cymbal'], label: 'Cymbal' };
  if (/tom/.test(n)) return { categoryNames: ['Tom', 'Percussion'], keywords: ['tom'], label: 'Tom' };
  if (/808/.test(n)) return { categoryNames: ['808 Bass', 'Sub Bass'], keywords: ['808'], label: '808 / Bass' };
  if (/perc|shaker/.test(n)) return { categoryNames: ['Percussion', 'Shaker'], keywords: ['perc', 'shaker'], label: 'Percussion' };
  if (/rim/.test(n)) return { categoryNames: ['Rim', 'Percussion'], keywords: ['rim'], label: 'Rim' };
  // Custom track names: try matching a category of that name first, then filename keyword.
  const clean = targetName.trim();
  const short = clean.slice(0, 12);
  const catMap = PAD_TYPE_TO_CATEGORY[ clean ];
  if (catMap) return { categoryNames: [catMap], keywords: [clean.toLowerCase()], label: catMap };
  return { categoryNames: short ? [clean] : [], keywords: n ? [n] : [], label: short || '推荐' };
}

/** 分类名称缓存（带短 TTL，避免长时间会话里分类重建后映射一直过期） */
let categoryCache: Map<string, number> | null = null;
let categoryCacheAt = 0;
const CATEGORY_CACHE_TTL_MS = 30_000;

/** 获取分类名称到 ID 的映射 */
async function getCategoryMap(): Promise<Map<string, number>> {
  if (categoryCache && Date.now() - categoryCacheAt < CATEGORY_CACHE_TTL_MS) return categoryCache;

  const result = await ipcClient.getCategories();
  const map = new Map<string, number>();
  (result || []).forEach((cat) => {
    map.set(cat.name.toLowerCase(), cat.id);
    map.set(cat.name, cat.id);
  });
  categoryCache = map;
  categoryCacheAt = Date.now();
  return map;
}

/**
 * 根据打击垫类型获取筛选后的采样列表
 * 使用 searchSamples 接口（有 limit），避免加载全表
 */
export async function getSamplesForPad(padName: string): Promise<Array<{ id: number; fileName: string; filePath: string }>> {
  try {
    const categoryName = PAD_TYPE_TO_CATEGORY[padName];

    if (categoryName) {
      const categoryMap = await getCategoryMap();
      const categoryId = categoryMap.get(categoryName.toLowerCase()) || categoryMap.get(categoryName);

      if (categoryId) {
        const searchResult = await ipcClient.searchSamples({
          categoryId,
          fileType: 'audio',
          limit: 200,
        });
        return searchResult.items.map((s) => ({ id: s.id, fileName: s.fileName, filePath: s.filePath }));
      }
    }

    // 没有分类映射，使用分页接口获取音频采样
    return await getAllAudioSamples();
  } catch (err) {
    logger.error('[sampleFilter] Failed to get samples for pad:', padName, err);
    return [];
  }
}

/**
 * 获取所有音频采样（使用分页接口，避免加载全表）
 * 最多返回 500 条，对打击垫/音序器来说足够
 */
export async function getAllAudioSamples(): Promise<Array<{ id: number; fileName: string; filePath: string }>> {
  try {
    const result = await ipcClient.searchSamples({
      fileType: 'audio',
      limit: 500,
    });
    return result.items.map((s) => ({ id: s.id, fileName: s.fileName, filePath: s.filePath }));
  } catch (err) {
    logger.error('[sampleFilter] Failed to get all audio samples:', err);
    return [];
  }
}

/**
 * 清除分类缓存（在分类数据变更时调用）
 */
export function clearCategoryCache(): void {
  categoryCache = null;
  categoryCacheAt = 0;
}

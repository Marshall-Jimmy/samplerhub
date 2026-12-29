import { logger } from './logger';
import { ipcMain } from 'electron';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { IPC_CHANNELS } from '../../../shared/types/ipc.types';
import type { IpcContext } from './ipcTypes';
import { samples, categories, sampleTags, audioSegments } from '../../../drizzle/schema';
import { eq, and, sql, desc, asc, like, gte, lte, lt, inArray, notInArray, isNull } from 'drizzle-orm';
import type { SearchFilters } from '../../../shared/types/sample.types';
import { validatePath, validateString, validatePositiveInt, validateArray, sanitizeFtsQuery } from './ipcValidation';
import { cosineSimilarity } from './audioFeatureExtractor';
import { getFileIOService } from './fileIOService';
import { deleteSamplesAndArtifacts } from './sampleDeletion';
import { upsertFtsRow } from './ftsSync';
import { resolveAllowedMediaPath, ALLOWED_MEDIA_EXTENSIONS } from './audioRootWhitelist';

// ── CLAP Embedding 辅助函数（方案 C）─────────────────────────────────

/**
 * 将 base64 编码的 CLAP embedding 解码为 Float32Array
 */
function base64ToFloat32Array(base64: string): Float32Array {
  const buf = Buffer.from(base64, 'base64');
  return new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
}

/**
 * 计算两个 Float32Array 的余弦相似度
 */
function cosineSim(a: Float32Array, b: Float32Array): number {
  let dot = 0, normA = 0, normB = 0;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

function hashFileContents(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

import { resetDatabase, getSqlite } from './database';
import { handleFileAdd } from './fileWatcher';
import { canonicalizeLibraryPath, libraryPathKey, getDescendantPathRange } from './scanFileSystem';
import { isInternalDragImportPaths } from './internalDragState';

function collectCategorySubtreeIds(sqlite: any, rootIds: number[]): number[] {
  const out = new Set<number>();
  const all = sqlite.prepare('SELECT id, parent_id FROM categories').all() as Array<{ id: number; parent_id: number | null }>;
  const children = new Map<number | null, number[]>();
  for (const c of all) {
    const arr = children.get(c.parent_id) || [];
    arr.push(c.id);
    children.set(c.parent_id, arr);
  }
  const stack = [...rootIds];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (out.has(id)) continue;
    out.add(id);
    for (const childId of children.get(id) || []) stack.push(childId);
  }
  return Array.from(out);
}

export function registerSamplesHandlers(ctx: IpcContext): void {
  const { db, sqlite, sampleListFields } = ctx;

  // 获取采样列表
  ipcMain.handle(IPC_CHANNELS.GET_SAMPLES, async () => {
    try {
      const result = await db.select(sampleListFields).from(samples);
      return { success: true, data: result };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // 按 ID 获取单个采样（替代旧实现里拉全表再 find 的回退）
  ipcMain.handle(IPC_CHANNELS.GET_SAMPLE_BY_ID, async (_event, data: { id: number } | number) => {
    try {
      const id = typeof data === 'number' ? data : Number(data?.id);
      if (!Number.isInteger(id) || id <= 0) return { success: false, error: 'Invalid sample id' };
      const result = await db.select(sampleListFields).from(samples).where(eq(samples.id, id)).limit(1);
      return { success: true, data: result[0] ?? null };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // 更新单个采样信息（支持 (id, patch) 与 ({ id, ...patch }) 两种调用形式，MOD 文档使用前者）。
  // 同时同步独立 FTS 表的 file_name / tags。
  ipcMain.handle(IPC_CHANNELS.UPDATE_SAMPLE, async (_event, idOrData: number | Record<string, unknown>, maybePatch?: Record<string, unknown>) => {
    try {
      const id = typeof idOrData === 'number' ? idOrData : Number(idOrData?.id);
      if (!Number.isInteger(id) || id <= 0) return { success: false, error: 'Invalid sample id' };
      const rawPatch: Record<string, unknown> = maybePatch && typeof maybePatch === 'object'
        ? maybePatch
        : (idOrData && typeof idOrData === 'object' ? { ...idOrData } : {});
      delete rawPatch.id;

      const current = sqlite.prepare('SELECT id, file_name, tags FROM samples WHERE id = ?').get(id) as { id: number; file_name: string; tags: string | null } | undefined;
      if (!current) return { success: false, error: 'Sample not found' };

      const patch: Record<string, any> = {};
      const numFields = ['bpm', 'playCount', 'rating'] as const;
      for (const f of numFields) {
        if (rawPatch[f] !== undefined) {
          const n = Number(rawPatch[f]);
          if (Number.isFinite(n)) patch[f] = n;
        }
      }
      if (rawPatch.categoryId !== undefined) {
        if (rawPatch.categoryId === null || rawPatch.categoryId === '') {
          const uncat = sqlite.prepare("SELECT id FROM categories WHERE name = 'Uncategorized' LIMIT 1").get() as { id: number } | undefined;
          if (uncat) patch.categoryId = uncat.id;
        } else {
          const cid = Math.trunc(Number(rawPatch.categoryId));
          if (Number.isInteger(cid) && cid > 0) patch.categoryId = cid;
        }
      }
      if (rawPatch.key !== undefined) patch.key = rawPatch.key ? String(rawPatch.key).slice(0, 32) : null;
      if (rawPatch.notes !== undefined) patch.notes = rawPatch.notes ? String(rawPatch.notes).slice(0, 2000) : null;
      if (rawPatch.isFavorite !== undefined) patch.isFavorite = rawPatch.isFavorite ? 1 : 0;
      if (rawPatch.fileName !== undefined && typeof rawPatch.fileName === 'string' && rawPatch.fileName.trim()) {
        patch.fileName = rawPatch.fileName.trim().split(/[\\/]/).pop()!;
      }
      if (rawPatch.tags !== undefined) {
        patch.tags = Array.isArray(rawPatch.tags) ? rawPatch.tags.map(String).join(',') : (rawPatch.tags ? String(rawPatch.tags).slice(0, 500) : null);
      }
      if (Object.keys(patch).length === 0) return { success: true, data: null };

      db.update(samples).set(patch as any).where(eq(samples.id, id)).run();
      const nextFileName = (patch.fileName as string) ?? current.file_name;
      const nextTags = patch.tags !== undefined ? (patch.tags as string | null) : current.tags;
      if (patch.fileName !== undefined || patch.tags !== undefined) {
        upsertFtsRow(sqlite, id, nextFileName, nextTags ?? '');
      }
      // Manual category assignment: lock it against future auto-classification and sync join table.
      if (patch.categoryId !== undefined) {
        try { sqlite.prepare('UPDATE samples SET category_locked = 1 WHERE id = ?').run(id); } catch { /* older schema */ }
        sqlite.prepare('DELETE FROM sample_categories WHERE sample_id = ?').run(id);
        sqlite.prepare('INSERT OR IGNORE INTO sample_categories (sample_id, category_id, is_primary) VALUES (?, ?, 1)').run(id, patch.categoryId);
      }
      const updated = await db.select(sampleListFields).from(samples).where(eq(samples.id, id)).limit(1);
      return { success: true, data: updated[0] ?? null };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // 分页获取采样列表
  ipcMain.handle(IPC_CHANNELS.GET_SAMPLES_PAGINATED, async (_event, data: { offset?: number; limit?: number }) => {
    try {
      const rawOffset = Math.trunc(Number(data?.offset));
      const offset = Number.isFinite(rawOffset) && rawOffset > 0 ? rawOffset : 0;
      const rawLimit = Math.trunc(Number(data?.limit));
      const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 1000) : 200;

      const result = await db.select(sampleListFields).from(samples)
        .orderBy(desc(samples.playCount), samples.fileName)
        .limit(limit)
        .offset(offset);

      const [{ total }] = await db.select({ total: sql<number>`count(*)` }).from(samples);

      return { success: true, data: { items: result, total, offset, limit } };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // 搜索采样（FTS5 获取 ID + Drizzle ORM 查询，保证 camelCase 字段）
  ipcMain.handle(IPC_CHANNELS.SEARCH_SAMPLES, async (_event, filters: SearchFilters) => {
    try {
      const conditions = [];

      // FTS5 全文搜索 + 同义词扩展
      const rawQuery = typeof filters.query === 'string' ? filters.query : '';
      if (rawQuery) {
        const terms = sanitizeFtsQuery(rawQuery).split(/\s+/).filter(Boolean);
        if (terms.length === 0) {
          return { success: true, data: { items: [], total: 0, page: 1, pageSize: 0 } };
        }

        // ── 方案 A：同义词扩展搜索 ──
        // 使用 FTS 子查询而不是把所有命中 ID 拉回 JS 再 inArray(...)：
        // 宽泛查询在 10 万级库上会命中数万行，旧实现会撞 SQLite 变量上限
        // 并把整张 ID 列表交给 ORM，导致搜索直接失败。
        const { buildSynonymFtsQuery } = await import('./semanticSearch');
        const synonymFtsQuery = buildSynonymFtsQuery(rawQuery);
        const originalFtsQuery = terms.map(t => `"${t}"*`).join(' AND ');
        // A syntactically invalid MATCH expression (e.g. odd tokenizer edge cases)
        // must be treated as "no hit" so the LIKE fallback still serves results
        // instead of failing the entire search request.
        const hasFtsHit = (query: string): boolean => {
          if (!query) return false;
          try {
            return Boolean(sqlite.prepare('SELECT 1 AS hit FROM samples_fts WHERE samples_fts MATCH ? LIMIT 1').get(query));
          } catch {
            return false;
          }
        };
        const ftsCondition = (query: string) =>
          sql`${samples.id} IN (SELECT rowid FROM samples_fts WHERE samples_fts MATCH ${query})`;

        if (hasFtsHit(synonymFtsQuery)) {
          // 同义词扩展有结果 → 使用
          conditions.push(ftsCondition(synonymFtsQuery));
        } else if (hasFtsHit(originalFtsQuery)) {
          // 回退到原始精确查询
          conditions.push(ftsCondition(originalFtsQuery));
        } else {
          // FTS 未命中：回退文件名/标签 LIKE 子串匹配（兼容中文、特殊符号、未分词词根），
          // 保证只要文件名存在就能搜到；不再每次未命中都去拉 embedding 模型或 Python sidecar。
          const likePattern = `%${rawQuery.replace(/[%_]/g, '').trim().slice(0, 80)}%`;
          if (likePattern.length > 2) {
            conditions.push(sql`(${samples.fileName} LIKE ${likePattern} OR ${samples.tags} LIKE ${likePattern})`);
          } else {
            return { success: true, data: { items: [], total: 0, page: 1, pageSize: 0 } };
          }
        }
      }

      // 文件类型筛选（audio / midi）
      if (filters.fileType) {
        conditions.push(eq(samples.fileType, filters.fileType));
      }

      // 分类筛选：按主分类 + 所有后代子分类精确匹配（与侧边栏分类计数徽标严格一致）。
      // 历史版本叠加 OR sample_categories 导致点击 Loop 混入上千条副标签样本。
      if (filters.categoryId) {
        const catIds = collectCategorySubtreeIds(sqlite, [filters.categoryId]);
        const uncatRow = sqlite.prepare("SELECT id FROM categories WHERE name = 'Uncategorized'").get() as { id: number } | undefined;
        const includeNull = uncatRow ? catIds.includes(uncatRow.id) : false;
        const clause = inArray(samples.categoryId, catIds);
        conditions.push(includeNull ? sql`(${clause} OR ${isNull(samples.categoryId)})` : clause);
      }

      // 多分类筛选（选音色弹窗“推荐”标签一次查询多个相关分类）
      if (filters.categoryIds && filters.categoryIds.length > 0) {
        const rootIds = filters.categoryIds.map((v) => Math.trunc(Number(v))).filter((n) => Number.isInteger(n) && n > 0);
        const catIds = collectCategorySubtreeIds(sqlite, rootIds);
        if (catIds.length > 0) {
          conditions.push(inArray(samples.categoryId, catIds));
        }
      }

      // 时长范围
      if (filters.durationMin !== undefined) {
        conditions.push(gte(samples.duration, filters.durationMin));
      }
      if (filters.durationMax !== undefined) {
        conditions.push(lte(samples.duration, filters.durationMax));
      }

      // 采样率
      if (filters.sampleRate) {
        conditions.push(eq(samples.sampleRate, filters.sampleRate));
      }

      // 声道数
      if (filters.channels) {
        conditions.push(eq(samples.channels, filters.channels));
      }

      // BPM 范围
      if (filters.bpmMin !== undefined) {
        conditions.push(gte(samples.bpm, filters.bpmMin));
      }
      if (filters.bpmMax !== undefined) {
        conditions.push(lte(samples.bpm, filters.bpmMax));
      }

      // 调性
      if (filters.key) {
        conditions.push(like(samples.key, `${filters.key}%`));
      }

      // 收藏
      if (filters.isFavorite !== undefined) {
        conditions.push(eq(samples.isFavorite, filters.isFavorite));
      }

      if (filters.folderPath) {
        // Indexed prefix range on native file_path (uses idx_samples_file_path).
        const range = getDescendantPathRange(canonicalizeLibraryPath(filters.folderPath));
        conditions.push(gte(samples.filePath, range.start), lt(samples.filePath, range.end));
      }

      // 标签筛选：子查询保持在 SQL 内完成（命中上万行时不拼巨型 IN(...) 参数列表）
      if (filters.tagIds && filters.tagIds.length > 0) {
        const ids = filters.tagIds.map((v) => Math.trunc(Number(v))).filter((n) => Number.isInteger(n) && n > 0);
        if (ids.length === 0) {
          return { success: true, data: { items: [], total: 0, page: 1, pageSize: 0 } };
        }
        conditions.push(sql`${samples.id} IN (SELECT sample_id FROM sample_tags WHERE tag_id IN (${sql.raw(ids.join(','))}))`);
      }

      if (filters.isCorrupted !== undefined) {
        conditions.push(eq(samples.isCorrupted, filters.isCorrupted));
      }

      const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

      // 查总数
      const [{ total }] = await db.select({ total: sql<number>`count(*)` }).from(samples).where(whereClause);

      // 排序
      const sortableFields: Record<string, any> = {
        fileName: samples.fileName,
        duration: samples.duration,
        bpm: samples.bpm,
        key: samples.key,
        sampleRate: samples.sampleRate,
        fileSize: samples.fileSize,
        playCount: samples.playCount,
        isFavorite: samples.isFavorite,
        createdAt: samples.createdAt,
      };
      const sortKey = filters.sortField || 'playCount';
      const sortDir = filters.sortDirection === 'asc' || filters.sortDirection === 'desc' ? filters.sortDirection : (sortKey === 'fileName' ? 'asc' : 'desc');
      const sortCol = sortableFields[sortKey] ?? samples.playCount;
      const orderByClause = sortDir === 'asc'
        ? [asc(sortCol), samples.fileName]
        : [desc(sortCol), samples.fileName];
      // Filename matches rank ahead of FTS synonym/tag-only matches so searching
      // "snare" shows real *snare* filenames first instead of unrelated tag hits.
      if (rawQuery && rawQuery.trim().length > 0) {
        const cleanQ = rawQuery.replace(/[%_]/g, '').trim().slice(0, 80);
        if (cleanQ.length > 0) {
          const likePat = `%${cleanQ}%`;
          orderByClause.unshift(sql`CASE WHEN ${samples.fileName} LIKE ${likePat} THEN 0 ELSE 1 END ASC`);
        }
      }

      // 分页（限制在合理范围内，避免 limit=0/负数导致 page 计算出 Infinity/NaN）
      const rawOffset = Math.trunc(Number(filters.offset));
      const offset = Number.isFinite(rawOffset) && rawOffset > 0 ? rawOffset : 0;
      const rawLimit = Math.trunc(Number(filters.limit));
      const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 1000) : 200;

      // 查数据
      const result = await db.select(sampleListFields).from(samples).where(whereClause)
        .orderBy(...orderByClause)
        .limit(limit)
        .offset(offset);

      return { success: true, data: { items: result, total, page: Math.floor(offset / limit) + 1, pageSize: limit } };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // 获取分类（附带含子分类汇总的主分类样本计数，用于侧边栏徽标）
  ipcMain.handle(IPC_CHANNELS.GET_CATEGORIES, async () => {
    try {
      const result = await db.select().from(categories);
      const uncat = (result as Array<{ id: number; name: string }>).find((c) => c.name === 'Uncategorized');
      const fallbackUncatId = uncat ? uncat.id : 106;
      const direct = new Map<number, number>();
      for (const r of sqlite.prepare('SELECT COALESCE(category_id, ?) AS cid, COUNT(*) AS c FROM samples GROUP BY COALESCE(category_id, ?)').all(fallbackUncatId, fallbackUncatId) as Array<{ cid: number; c: number }>) {
        direct.set(r.cid, r.c);
      }
      const childMap = new Map<number | null, number[]>();
      for (const c of result as Array<{ id: number; parentId: number | null }>) {
        const arr = childMap.get(c.parentId) || [];
        arr.push(c.id);
        childMap.set(c.parentId, arr);
      }
      const subtreeCache = new Map<number, number>();
      const subtreeCount = (id: number): number => {
        const cached = subtreeCache.get(id);
        if (cached !== undefined) return cached;
        let sum = direct.get(id) || 0;
        for (const childId of childMap.get(id) || []) sum += subtreeCount(childId);
        subtreeCache.set(id, sum);
        return sum;
      };
      const withCounts = (result as any[]).map((c) => ({ ...c, sampleCount: subtreeCount(c.id) }));
      return { success: true, data: withCounts };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // 智能推荐：基于 CLAP embedding 的全库 cosine similarity 搜索
  ipcMain.handle(IPC_CHANNELS.GET_SIMILAR_SAMPLES, async (_event, data: { sampleId: number; limit?: number }) => {
    try {
      const sampleId = Math.trunc(Number(data?.sampleId));
      if (!Number.isInteger(sampleId) || sampleId <= 0) return { success: false, error: 'Invalid sample id' };
      const rawLimit = Math.trunc(Number(data?.limit));
      const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 200) : 20;

      // 1. 取目标采样的 clap_embedding
      const target = sqlite.prepare(
        'SELECT id, file_name, clap_embedding FROM samples WHERE id = ?'
      ).get(sampleId) as any;

      // 若目标无 CLAP embedding，回退到 BPM/Key/分类 匹配
      if (!target?.clap_embedding) {
        const sample = await db.select().from(samples).where(eq(samples.id, sampleId)).get();
        if (!sample) return { success: true, data: { sourceSample: null, similar: [] } };

        let result: any[] = [];

        if (sample.categoryId && sample.bpm && sample.key) {
          result = await db.select(sampleListFields).from(samples)
            .where(and(
              eq(samples.categoryId, sample.categoryId),
              gte(samples.bpm, sample.bpm - 5),
              lte(samples.bpm, sample.bpm + 5),
              eq(samples.key, sample.key),
              sql`${samples.id} != ${sampleId}`
            ))
            .limit(limit)
            .execute();
        }

        if (result.length < limit && sample.categoryId && sample.bpm) {
          const existingIds = result.map((r: any) => r.id).filter((id: unknown): id is number => typeof id === 'number');
          const more = await db.select(sampleListFields).from(samples)
            .where(and(
              eq(samples.categoryId, sample.categoryId),
              gte(samples.bpm, sample.bpm - 5),
              lte(samples.bpm, sample.bpm + 5),
              sql`${samples.id} != ${sampleId}`,
              ...(existingIds.length > 0 ? [notInArray(samples.id, existingIds)] : [])
            ))
            .limit(limit - result.length)
            .execute();
          result = [...result, ...more];
        }

        if (result.length < limit && sample.categoryId) {
          const existingIds = result.map((r: any) => r.id).filter((id: unknown): id is number => typeof id === 'number');
          const more = await db.select(sampleListFields).from(samples)
            .where(and(
              eq(samples.categoryId, sample.categoryId),
              sql`${samples.id} != ${sampleId}`,
              ...(existingIds.length > 0 ? [notInArray(samples.id, existingIds)] : [])
            ))
            .limit(limit - result.length)
            .execute();
          result = [...result, ...more];
        }

        return {
          success: true,
          data: {
            sourceSample: { id: sample.id, fileName: sample.fileName },
            similar: result,
          },
        };
      }

      const targetEmb = base64ToFloat32Array(target.clap_embedding);

      // 2. 从数据库中获取所有有 clap_embedding 的采样（排除自身），计算余弦相似度
      const rows = sqlite.prepare(`
        SELECT id, clap_embedding FROM samples
        WHERE clap_embedding IS NOT NULL AND id != ?
      `).all(sampleId) as Array<{ id: number; clap_embedding: string }>;

      // 3. 计算 cosine similarity 并排序取 Top-K
      const scored = rows
        .map(row => ({
          id: row.id,
          score: cosineSim(targetEmb, base64ToFloat32Array(row.clap_embedding)),
        }))
        .sort((a, b) => b.score - a.score)
        .slice(0, limit);

      // 4. 用 Drizzle ORM 获取完整采样数据（camelCase 字段，保持相似度排序）
      const topKIds = scored.map(s => s.id);
      const fullSamples = topKIds.length > 0
        ? await db.select(sampleListFields).from(samples).where(inArray(samples.id, topKIds))
        : [];

      const scoreMap = new Map(scored.map(s => [s.id, s.score]));
      const similar = fullSamples
        .map((s: any) => ({ ...s, score: scoreMap.get(s.id) ?? 0 }))
        .sort((a: any, b: any) => b.score - a.score);

      return {
        success: true,
        data: {
          sourceSample: { id: target.id, fileName: target.file_name },
          similar,
        },
      };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // 文本语义搜索：通过 CLAP text embedding 搜索相似音频采样
  ipcMain.handle(IPC_CHANNELS.TEXT_SIMILARITY_SEARCH, async (_event, data: { query: string; limit?: number }) => {
    try {
      const query = typeof data?.query === 'string' ? data.query.trim() : '';
      if (!query) return { success: false, error: 'Search query is required' };
      const rawLimit = Math.trunc(Number(data?.limit));
      const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 200) : 20;

      // 通过 Python sidecar 获取文本的 CLAP embedding
      const { analyzerSidecar } = await import('./analyzerSidecar');

      if (!analyzerSidecar.isReady) {
        await analyzerSidecar.start();
      }

      if (!analyzerSidecar.isReady) {
        return { success: false, error: 'CLAP Sidecar 不可用' };
      }

      const textResult = await analyzerSidecar.analyzeText(query);
      if (!textResult.success || !textResult.embedding_b64) {
        return { success: false, error: `文本嵌入失败: ${textResult.error || '未知错误'}` };
      }

      const textEmb = base64ToFloat32Array(textResult.embedding_b64);

      // 读取所有有 CLAP embedding 的采样
      const rows = sqlite.prepare(`
        SELECT id, clap_embedding FROM samples
        WHERE clap_embedding IS NOT NULL
      `).all() as Array<{ id: number; clap_embedding: string }>;

      // 计算余弦相似度并排序
      const scored = rows
        .map(row => ({
          id: row.id,
          score: cosineSim(textEmb, base64ToFloat32Array(row.clap_embedding)),
        }))
        .sort((a, b) => b.score - a.score)
        .slice(0, limit);

      // 用 Drizzle ORM 获取完整采样数据（camelCase 字段）
      const topKIds = scored.map(s => s.id);
      const fullSamples = topKIds.length > 0
        ? await db.select(sampleListFields).from(samples).where(inArray(samples.id, topKIds))
        : [];

      const scoreMap = new Map(scored.map(s => [s.id, s.score]));
      const result = fullSamples
        .map((s: any) => ({ ...s, score: scoreMap.get(s.id) ?? 0 }))
        .sort((a: any, b: any) => b.score - a.score);

      return { success: true, data: result };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // 重复检测按大小预筛，再按真实文件内容哈希；扫描期的 fileHash 只是快速变更指纹。
  ipcMain.handle(IPC_CHANNELS.GET_DUPLICATES, async () => {
    try {
      const candidates = sqlite.prepare(`
        SELECT id, file_path AS filePath, file_name AS fileName, file_size AS fileSize
        FROM samples
        WHERE file_size IN (
          SELECT file_size FROM samples WHERE file_size > 0 GROUP BY file_size HAVING COUNT(*) > 1
        )
        ORDER BY file_size, id
      `).all() as Array<{ id: number; filePath: string; fileName: string; fileSize: number }>;

      const hashes = new Map<string, typeof candidates>();
      let cursor = 0;
      const workers = Array.from({ length: Math.min(4, candidates.length) }, async () => {
        while (cursor < candidates.length) {
          const candidate = candidates[cursor++];
          try {
            const contentHash = await hashFileContents(candidate.filePath);
            const key = `${candidate.fileSize}:${contentHash}`;
            const group = hashes.get(key) ?? [];
            group.push(candidate);
            hashes.set(key, group);
          } catch {
            // 文件可能在扫描后被移动；缺失文件不应让整个重复检测失败。
          }
        }
      });
      await Promise.all(workers);

      const result = [...hashes.entries()]
        .filter(([, group]) => group.length > 1)
        .map(([key, group]) => ({
          hash: key.slice(key.indexOf(':') + 1),
          count: group.length,
          ids: group.map((item) => item.id).join(','),
          names: group.map((item) => item.fileName).join(','),
        }));
      return { success: true, data: result };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // 清理损坏文件记录
  ipcMain.handle(IPC_CHANNELS.CLEAN_CORRUPTED, async () => {
    try {
      const rows = sqlite.prepare('SELECT id FROM samples WHERE is_corrupted = 1').all() as Array<{ id: number }>;
      const ids = rows.map((row) => row.id);
      if (ids.length === 0) return { success: true, data: 0 };
      const deleted = await deleteSamplesAndArtifacts(sqlite, ids);
      return { success: true, data: deleted };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // 批量删除采样记录（返回被删除的数据用于撤销）
  ipcMain.handle(IPC_CHANNELS.DELETE_SAMPLES, async (_event, data: { ids: number[] }) => {
    try {
      const ids = validateArray<number>(data?.ids, 'ids', (item) => validatePositiveInt(item));
      if (ids.length === 0) return { success: false, error: 'No sample IDs provided' };

      // 先备份被删除的数据
      const deletedSamples = await db.select().from(samples).where(inArray(samples.id, ids));
      const deletedTags = await db.select().from(sampleTags).where(inArray(sampleTags.sampleId, ids));
      const deletedCategories = ids.length > 0 ? sqlite.prepare(`SELECT sample_id AS sampleId, category_id AS categoryId, is_primary AS isPrimary FROM sample_categories WHERE sample_id IN (${ids.map(() => '?').join(',')})`).all(...ids) : [];

      // 旧实现只清了 sample_categories：样本一旦被打标签 / 最近播放过，
      // 删除就会撞 sample_tags / recent_samples 外键约束而整批失败。
      // 现在统一清理全部关联表、波形缓存并刷新 FTS。
      await deleteSamplesAndArtifacts(sqlite, ids);
      return { success: true, data: { deletedSamples, deletedTags, deletedCategories } };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // 批量恢复采样（撤销删除）：单事务恢复样本行 + 标签 + 分类多标签 + FTS 索引
  ipcMain.handle('samples:restoreSamples', async (_event, data: { samples: any[]; tags: any[]; categories?: any[] }) => {
    try {
      const { samples: sampleData, tags } = data;
      const sampleCats = data.categories;
      if (!Array.isArray(sampleData) || sampleData.length === 0) return { success: false, error: 'No sample data provided' };

      const ftsInsertStmt = sqlite.prepare("INSERT OR REPLACE INTO samples_fts(rowid, file_name, tags) SELECT id, file_name, COALESCE(tags, '') FROM samples WHERE id = ?");

      sqlite.exec('BEGIN IMMEDIATE');
      try {
        // drizzle .run() is synchronous on better-sqlite3 → no interleaving inside tx
        for (const s of sampleData) {
          db.insert(samples).values(s).onConflictDoNothing().run();
        }
        if (Array.isArray(tags)) {
          for (const t of tags) db.insert(sampleTags).values(t).onConflictDoNothing().run();
        }
        if (Array.isArray(sampleCats)) {
          if (sampleCats.length > 0) { const ins = sqlite.prepare('INSERT OR IGNORE INTO sample_categories (sample_id, category_id, is_primary) VALUES (?, ?, ?)'); for (const c of sampleCats) ins.run(c.sampleId, c.categoryId, c.isPrimary ?? 0); }
        }
        for (const s of sampleData) {
          if (typeof s.id === 'number') ftsInsertStmt.run(s.id);
        }
        sqlite.exec('COMMIT');
      } catch (txErr) {
        sqlite.exec('ROLLBACK');
        throw txErr;
      }
      return { success: true };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // 批量更新分类（与单条更新语义一致：手动分类会被锁定，并同步 sample_categories 主分类行，
  // 否则下次自动分类会覆盖用户选择，按分类做 embedding 搜索也会漏掉这些样本）
  ipcMain.handle(IPC_CHANNELS.UPDATE_SAMPLES_CATEGORY, async (_event, data: { ids: number[]; categoryId: number }) => {
    try {
      const ids = Array.from(new Set(
        (Array.isArray(data?.ids) ? data.ids : [])
          .map((v) => Math.trunc(Number(v)))
          .filter((n) => Number.isInteger(n) && n > 0)
      ));
      const categoryId = Math.trunc(Number(data?.categoryId));
      if (!Number.isFinite(categoryId) || categoryId <= 0) return { success: false, error: 'Invalid category id' };
      if (ids.length === 0) return { success: true };

      const hasLockedCol = (sqlite.prepare('PRAGMA table_info(samples)').all() as Array<{ name: string }>)
        .some((c) => c.name === 'category_locked');
      const hasJoinTable = Boolean(sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sample_categories'").get());
      const setCategoryStmt = sqlite.prepare(hasLockedCol
        ? 'UPDATE samples SET category_id = ?, category_locked = 1 WHERE id = ?'
        : 'UPDATE samples SET category_id = ? WHERE id = ?');
      const clearJoinStmt = hasJoinTable ? sqlite.prepare('DELETE FROM sample_categories WHERE sample_id = ?') : null;
      const insertJoinStmt = hasJoinTable ? sqlite.prepare('INSERT OR IGNORE INTO sample_categories (sample_id, category_id, is_primary) VALUES (?, ?, 1)') : null;

      sqlite.exec('BEGIN IMMEDIATE');
      try {
        for (const id of ids) {
          setCategoryStmt.run(categoryId, id);
          if (clearJoinStmt) clearJoinStmt.run(id);
          if (insertJoinStmt) insertJoinStmt.run(id, categoryId);
        }
        sqlite.exec('COMMIT');
      } catch (e) {
        sqlite.exec('ROLLBACK');
        throw e;
      }
      return { success: true };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // 批量添加标签（优化：使用 INSERT OR IGNORE 批量处理）
  ipcMain.handle(IPC_CHANNELS.BATCH_ADD_TAG, async (_event, data: { sampleIds: number[]; tagId: number }) => {
    try {
      const values = data.sampleIds.map(sampleId => ({
        sampleId,
        tagId: data.tagId,
      }));

      // Chunked multi-row INSERT inside one transaction (safe above 10k selected rows).
      if (values.length > 0) {
        const insertStmt = sqlite.prepare('INSERT OR IGNORE INTO sample_tags (sample_id, tag_id) VALUES (?, ?)');
        const CHUNK = 1000;
        sqlite.exec('BEGIN IMMEDIATE');
        try {
          for (let i = 0; i < values.length; i += CHUNK) {
            for (const v of values.slice(i, i + CHUNK)) insertStmt.run(v.sampleId, v.tagId);
          }
          sqlite.exec('COMMIT');
        } catch (e) {
          sqlite.exec('ROLLBACK');
          throw e;
        }
      }

      return { success: true, count: values.length };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // 基于频谱特征的相似度搜索
  ipcMain.handle('samples:findSimilarByFeatures', async (_event, data: { sampleId: number; limit?: number }) => {
    try {
      const sampleId = Math.trunc(Number(data?.sampleId));
      if (!Number.isInteger(sampleId) || sampleId <= 0) return { success: false, error: 'Invalid sample id' };
      // 获取源采样的特征向量
      const source = await db.select({
        id: samples.id,
        featureVector: samples.featureVector,
      }).from(samples).where(eq(samples.id, sampleId)).get();

      if (!source || !source.featureVector) {
        return { success: false, error: 'Source sample has no feature vector' };
      }

      let sourceVector: number[];
      try {
        const parsed = JSON.parse(source.featureVector);
        if (!Array.isArray(parsed) || parsed.length === 0) throw new Error('invalid feature vector');
        sourceVector = parsed as number[];
      } catch {
        return { success: false, error: 'Source sample has an invalid feature vector' };
      }
      const rawLimit = Math.trunc(Number(data?.limit));
      const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 200) : 20;

      // 获取所有有特征向量的采样（限制查询范围以提高性能）
      // 优先查询同分类的采样
      const candidates = await db.select({
        id: samples.id,
        fileName: samples.fileName,
        filePath: samples.filePath,
        duration: samples.duration,
        categoryId: samples.categoryId,
        featureVector: samples.featureVector,
      }).from(samples)
        .where(sql`${samples.id} != ${sampleId} AND ${samples.featureVector} IS NOT NULL`)
        .limit(5000); // 限制候选集大小

      // 计算相似度并排序
      const scored = candidates
        .map((c: typeof candidates[0]) => {
          try {
            const vec = JSON.parse(c.featureVector!) as number[];
            const similarity = cosineSimilarity(sourceVector, vec);
            return { ...c, similarity };
          } catch {
            return { ...c, similarity: 0 };
          }
        })
        .filter((c: typeof candidates[0] & { similarity: number }) => c.similarity > 0.5)
        .sort((a: typeof candidates[0] & { similarity: number }, b: typeof candidates[0] & { similarity: number }) => b.similarity - a.similarity)
        .slice(0, limit);

      return { success: true, data: scored };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // 相似音检索（一等公民）：以库内采样或任意音频片段（录音 / 拖入文件）为种子，
  // 按 12 维频谱特征向量在本地曲库中做 cosine 相似度排序，完全离线、不依赖 Python/CLAP。
  ipcMain.handle('samples:findSimilarByAudio', async (_event, data: { sampleId?: number; audioBytes?: Uint8Array | ArrayBuffer; fileName?: string; limit?: number }) => {
    try {
      const rawLimit = Math.trunc(Number(data?.limit));
      const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 50) : 15;

      let sourceVector: number[] | null = null;
      let sourceName = '';
      let sourceSampleId: number | null = null;

      const sampleId = Math.trunc(Number(data?.sampleId));
      if (Number.isInteger(sampleId) && sampleId > 0) {
        const row = await db.select({
          id: samples.id,
          fileName: samples.fileName,
          featureVector: samples.featureVector,
        }).from(samples).where(eq(samples.id, sampleId)).get();
        if (!row) return { success: false, error: 'Sample not found' };
        sourceSampleId = row.id;
        sourceName = row.fileName;
        if (row.featureVector) {
          try {
            const parsed = JSON.parse(row.featureVector);
            if (Array.isArray(parsed) && parsed.length > 0) sourceVector = parsed as number[];
          } catch { /* invalid feature vector falls through */ }
        }
        if (!sourceVector) {
          return { success: false, error: '该采样尚未完成声音特征分析，请等待后台分析完成后再试' };
        }
      } else if (data?.audioBytes) {
        const bytes = data.audioBytes instanceof Uint8Array
          ? Buffer.from(data.audioBytes)
          : Buffer.from(new Uint8Array(data.audioBytes as ArrayBuffer));
        if (bytes.length === 0) return { success: false, error: '音频数据为空' };
        if (bytes.length > 100 * 1024 * 1024) return { success: false, error: '音频文件过大（上限 100MB）' };
        const rawName = typeof data.fileName === 'string' && data.fileName ? data.fileName : 'seed.wav';
        const extMatch = /\.[a-z0-9]{1,6}$/i.exec(rawName);
        const ext = (extMatch ? extMatch[0] : '.wav').toLowerCase();
        const tmpDir = await import('node:os').then((m) => m.tmpdir());
        const { randomUUID } = await import('node:crypto');
        const tmpPath = await import('node:path').then((m) => m.join(tmpDir, `samplerhub-similar-${randomUUID()}${ext}`));
        fs.writeFileSync(tmpPath, bytes);
        try {
          const { extractAudioFeatures } = await import('./audioFeatureExtractor');
          const feats = extractAudioFeatures(tmpPath);
          if (!feats) {
            return { success: false, error: '无法分析该音频：请尝试 WAV 文件，或安装 ffmpeg 以解析其它格式' };
          }
          sourceVector = feats.featureVector;
        } finally {
          try { fs.unlinkSync(tmpPath); } catch { /* best-effort cleanup */ }
        }
        sourceName = rawName;
      } else {
        return { success: false, error: 'No audio or sampleId provided' };
      }

      const candidates = await db.select({
        id: samples.id,
        featureVector: samples.featureVector,
      }).from(samples)
        .where(sourceSampleId
          ? and(sql`${samples.featureVector} IS NOT NULL`, sql`${samples.id} != ${sourceSampleId}`)
          : sql`${samples.featureVector} IS NOT NULL`)
        .limit(20000);

      if (candidates.length === 0) {
        return { success: true, data: { source: { sampleId: sourceSampleId, fileName: sourceName }, items: [] } };
      }

      const scored: Array<{ id: number; similarity: number }> = [];
      for (const c of candidates) {
        try {
          const vec = JSON.parse(c.featureVector!) as number[];
          scored.push({ id: c.id, similarity: cosineSimilarity(sourceVector!, vec) });
        } catch {
          // ignore malformed vectors
        }
      }
      scored.sort((a, b) => b.similarity - a.similarity);
      const top = scored.slice(0, limit);
      const ids = top.map((t) => t.id);
      if (ids.length === 0) {
        return { success: true, data: { source: { sampleId: sourceSampleId, fileName: sourceName }, items: [] } };
      }
      const rows = await db.select(sampleListFields).from(samples).where(inArray(samples.id, ids));
      const simMap = new Map(top.map((t) => [t.id, t.similarity]));
      const items = rows
        .map((r: any) => ({ ...r, similarity: simMap.get(r.id) ?? 0 }))
        .sort((a: any, b: any) => b.similarity - a.similarity);

      return { success: true, data: { source: { sampleId: sourceSampleId, fileName: sourceName }, items } };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // 语义搜索：基于 CLAP embedding 的向量相似度搜索
  ipcMain.handle('samples:semanticSearch', async (_event, data: { keywords: string[]; limit?: number }) => {
    try {
      const keywordList = Array.isArray(data?.keywords)
        ? data.keywords.map((k) => (typeof k === 'string' ? k.trim() : '')).filter(Boolean)
        : [];
      if (keywordList.length === 0) return { success: false, error: 'No keywords provided' };
      const text = keywordList.join(' ');
      const rawLimit = Math.trunc(Number(data?.limit));
      const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 200) : 50;

      // 1. 通过 sidecar 获取文本的 CLAP embedding
      const { analyzerSidecar } = await import('./analyzerSidecar');

      if (!analyzerSidecar.isReady) {
        await analyzerSidecar.start();
      }

      if (!analyzerSidecar.isReady) {
        // Sidecar 不可用，降级为标签关键词搜索
        logger.warn('[SemanticSearch] Sidecar 不可用，降级为关键词搜索');
        const keywords = keywordList.map(k => k.toLowerCase());
        const conditions = keywords.map(k => sql`LOWER(${samples.tags}) LIKE ${`%${k}%`}`);
        const whereClause = conditions.length > 1 ? sql.join(conditions, sql` OR `) : conditions[0];
        const results = await db.select({
          id: samples.id,
          fileName: samples.fileName,
          filePath: samples.filePath,
          duration: samples.duration,
          tags: samples.tags,
        }).from(samples)
          .where(and(sql`${samples.tags} IS NOT NULL`, whereClause))
          .limit(limit);
        return { success: true, data: results };
      }

      const textResult = await analyzerSidecar.analyzeText(text);
      if (!textResult.success || !textResult.embedding_b64) {
        return { success: false, error: `文本 embedding 失败: ${textResult.error}` };
      }

      // 2. 解码文本 embedding
      const textEmbedding = Buffer.from(textResult.embedding_b64, 'base64');
      const textVector = Array.from(new Float32Array(textEmbedding.buffer, textEmbedding.byteOffset, textEmbedding.byteLength / 4));

      // 3. 查询所有有 CLAP embedding 的采样
      const candidates = await db.select({
        id: samples.id,
        fileName: samples.fileName,
        filePath: samples.filePath,
        duration: samples.duration,
        tags: samples.tags,
        clapEmbedding: samples.clapEmbedding,
      }).from(samples)
        .where(sql`${samples.clapEmbedding} IS NOT NULL`)
        .limit(5000);

      if (candidates.length === 0) {
        return { success: true, data: [] };
      }

      // 4. 计算 cosine similarity
      const scored = candidates.map((c: typeof candidates[0]) => {
        if (!c.clapEmbedding) return { ...c, similarity: 0 };
        const emb = Buffer.from(c.clapEmbedding, 'base64');
        const vec = Array.from(new Float32Array(emb.buffer, emb.byteOffset, emb.byteLength / 4));
        const sim = cosineSimilarity(textVector, vec);
        return { ...c, similarity: sim };
      });

      // 5. 排序并取 top K
      scored.sort((a: typeof scored[0], b: typeof scored[0]) => b.similarity - a.similarity);
      const topResults = scored.slice(0, limit).map(({ similarity, clapEmbedding, ...rest }: typeof scored[0]) => rest);

      return { success: true, data: topResults };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // 重置数据库（初始化）
  ipcMain.handle('database:reset', async () => {
    try {
      resetDatabase();
      return { success: true };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // 拖放导入：接收文件路径列表，逐个导入到数据库
  ipcMain.handle('samples:importFiles', async (_event, data: { filePaths: string[] }) => {
    try {
      const rawPaths = validateArray<string>(data?.filePaths, 'filePaths', (item) => validatePath(item));
      if (rawPaths.length === 0) return { success: false, error: 'No file paths provided' };

      // 权威拦截：从库内拖出又落回本窗口的文件属于内部拖拽，绝不当作外部文件重复导入
      if (isInternalDragImportPaths(rawPaths)) {
        return { success: true, data: { imported: 0, skipped: rawPaths.length, internalIgnored: true } };
      }

      // 路径规范化 + 批次内去重（Windows 盘符/目录大小写不敏感）
      const filePaths: string[] = [];
      const seenBatch = new Set<string>();
      let skipped = 0;
      for (const p of rawPaths) {
        const canonical = canonicalizeLibraryPath(p);
        const key = libraryPathKey(canonical);
        if (seenBatch.has(key)) { skipped++; continue; }
        seenBatch.add(key);
        filePaths.push(canonical);
      }

      const exactStmt = sqlite.prepare('SELECT id FROM samples WHERE file_path = ?');
      const ciStmt = process.platform === 'win32'
        ? sqlite.prepare('SELECT id FROM samples WHERE file_path = ? COLLATE NOCASE')
        : exactStmt;
      const findExisting = (p: string) => ciStmt.get(p) as { id: number } | undefined;

      let imported = 0;
      for (const filePath of filePaths) {
        try {
          const existedBefore = findExisting(filePath);
          if (existedBefore) { skipped++; continue; } // 已在库中：不重复入队元数据、不虚报 imported

          await handleFileAdd(filePath);
          // 只有数据库里确实新增了这一行才算 imported（handleFileAdd 内部 ON CONFLICT DO NOTHING 时不会多算）
          const existsAfter = findExisting(filePath);
          if (existsAfter) imported++;
          else skipped++;
        } catch {
          skipped++;
        }
      }

      return { success: true, data: { imported, skipped } };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // 更新采样评分和备注
  ipcMain.handle('samples:updateRatingNotes', async (_event, data: { sampleId: number; rating?: number; notes?: string }) => {
    try {
      const sampleId = validatePositiveInt(data?.sampleId, 'sampleId');
      const updates: Record<string, any> = {};
      if (data.rating !== undefined) updates.rating = data.rating;
      if (data.notes !== undefined) updates.notes = data.notes;

      await db.update(samples).set(updates).where(eq(samples.id, sampleId));
      return { success: true };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // 获取采样的 PANNs 音频事件段
  ipcMain.handle('samples:getAudioSegments', async (_event, data: { sampleId: number }) => {
    try {
      const sampleId = validatePositiveInt(data?.sampleId, 'sampleId');
      const segments = await db
        .select()
        .from(audioSegments)
        .where(eq(audioSegments.sampleId, sampleId))
        .orderBy(audioSegments.startTime);
      return { success: true, data: segments };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });

  // 读取音频文件并返回 ArrayBuffer（绕过 file:// URL 特殊字符问题）
  ipcMain.handle('samples:getAudioBuffer', async (_event, data: { filePath: string }) => {
    try {
      const rawPath = typeof data?.filePath === 'string' ? data.filePath : '';
      if (rawPath.startsWith('online-preview://')) {
        const { getCachedPreview } = await import('./onlineSampleApi');
        const u = new URL(rawPath);
        const segs = (u.hostname ? `${u.hostname}${u.pathname}` : u.pathname).split('/').filter(Boolean);
        const key = decodeURIComponent(segs[segs.length - 1] || '');
        const cached = getCachedPreview(key);
        if (!cached) return { success: false, error: 'Preview cache expired' };
        return { success: true, data: cached.buffer };
      }
      const filePath = validateString(data?.filePath, 'filePath');
      const safePath = await resolveAllowedMediaPath(filePath, {
        allowedExts: ALLOWED_MEDIA_EXTENSIONS,
        includeAppAudioDirs: true,
      });
      const buffer = await getFileIOService().readFile(safePath);
      return { success: true, data: buffer };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  });
}

// ── UCS 分类查询 ──────────────────────────────────────────────
ipcMain.handle('ucs:getCategories', async () => {
  try {
    const s = getSqlite();
    const cats = s.prepare('SELECT * FROM ucs_categories ORDER BY sort_order').all() as Array<{
      id: number; cat_code: string; cat_name_zh: string; cat_name_en: string;
      clap_description: string; sort_order: number;
    }>;
    // 为每个分类获取子分类数量
    const countSubs = s.prepare('SELECT COUNT(*) as cnt FROM ucs_subcategories WHERE cat_id = ?');
    const result = cats.map(cat => ({
      ...cat,
      subCount: (countSubs.get(cat.id) as { cnt: number }).cnt,
    }));
    return { success: true, data: result };
  } catch (error) {
    return { success: false, error: (error as Error).message };
  }
});

ipcMain.handle('ucs:getSubcategories', async (_event, data: { catId: number }) => {
  try {
    const catId = data?.catId;
    if (!catId || typeof catId !== 'number') {
      return { success: false, error: 'catId is required' };
    }
    const s = getSqlite();
    const subs = s.prepare('SELECT * FROM ucs_subcategories WHERE cat_id = ? ORDER BY id').all(catId) as Array<{
      id: number; cat_id: number; code: string; name_zh: string; name_en: string; clap_description: string;
    }>;
    return { success: true, data: subs };
  } catch (error) {
    return { success: false, error: (error as Error).message };
  }
});

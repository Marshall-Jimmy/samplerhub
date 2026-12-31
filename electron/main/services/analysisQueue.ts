/**
 * 分析队列管理器
 *
 * 管理音频采样的后台分析任务（CLAP embedding、PANNs SED、Essentia 特征提取）。
 * 支持创建分析会话、暂停/恢复/取消、断点续传、进度追踪等功能。
 * 实际分析与入库在 processFile 中完成：CLAP / PANNs 走 Python sidecar（analyzerSidecar），
 * Essentia 走主进程 WebAudio/WASM 分析；任何启用的引擎不可用或分析失败都会把该队列项标记为 failed。
 */
import { logger } from './logger';
import { tr } from '../utils/i18n';

import { getDatabase, getSqlite } from './database';
import { samples, analysisSessions, analysisQueue, audioSegments } from '../../../drizzle/schema';
import { eq, and, sql, inArray } from 'drizzle-orm';
import { BrowserWindow } from 'electron';
import { analyzeAudioFile, initEssentia } from './audioAnalyzer';

// ── 分析配置接口 ──────────────────────────────────────────────────────

/** 分析配置：控制启用哪些分析工具及并发数 */
export interface AnalysisConfig {
  enableCLAP: boolean;      // CLAP 语义 embedding
  enablePANNs: boolean;     // PANNs 声音事件检测
  enableEssentia: boolean;   // Essentia 传统特征（BPM/频谱等）
  concurrency: number;       // 并发数 (1-4)
}

// ── 分析方案预设 ──────────────────────────────────────────────────────

/** 预定义的分析方案，用户也可选择自定义 */
export const ANALYSIS_PRESETS: Record<string, { label: string; config: AnalysisConfig; description: string }> = {
  quick: {
    label: 'Quick',
    config: { enableCLAP: true, enablePANNs: false, enableEssentia: false, concurrency: 2 },
    description: '仅 CLAP 语义 embedding，适合快速获得搜索能力',
  },
  balanced: {
    label: 'Balanced',
    config: { enableCLAP: true, enablePANNs: true, enableEssentia: false, concurrency: 2 },
    description: 'CLAP + PANNs，语义搜索 + 声音事件标签',
  },
  thorough: {
    label: 'Thorough',
    config: { enableCLAP: true, enablePANNs: true, enableEssentia: true, concurrency: 1 },
    description: '全部启用，最完整但最慢',
  },
  custom: {
    label: 'Custom',
    config: { enableCLAP: true, enablePANNs: true, enableEssentia: true, concurrency: 2 },
    description: '自定义方案',
  },
};

// ── 时间预估 ──────────────────────────────────────────────────────────

/** 每个工具的单文件平均耗时（毫秒） */
const AVG_TIME_MS = { clap: 800, panns: 1500, essentia: 200 };

/**
 * 根据文件数量和分析配置预估总耗时
 * @param fileCount 文件数量
 * @param config 分析配置
 * @returns 预估耗时（毫秒）
 */
/** 配置损坏/缺失时的回退（与 custom 预设一致） */
const DEFAULT_ANALYSIS_CONFIG: AnalysisConfig = {
  enableCLAP: true,
  enablePANNs: true,
  enableEssentia: true,
  concurrency: 2,
};

/** Coerce renderer-supplied config into a safe shape (booleans + concurrency 1..4). */
export function normalizeAnalysisConfig(input: unknown): AnalysisConfig {
  const cfg = (input && typeof input === 'object' ? input : {}) as Partial<AnalysisConfig>;
  const rawConc = Math.trunc(Number(cfg.concurrency));
  return {
    enableCLAP: Boolean(cfg.enableCLAP),
    enablePANNs: Boolean(cfg.enablePANNs),
    enableEssentia: Boolean(cfg.enableEssentia),
    concurrency: Number.isFinite(rawConc) && rawConc > 0
      ? Math.min(Math.max(rawConc, 1), 4)
      : DEFAULT_ANALYSIS_CONFIG.concurrency,
  };
}

/** Parse the JSON stored in analysis_sessions.config; corrupt payloads fall back to defaults. */
export function parseStoredAnalysisConfig(raw: unknown): AnalysisConfig {
  if (typeof raw !== 'string' || raw.length === 0) return { ...DEFAULT_ANALYSIS_CONFIG };
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') return normalizeAnalysisConfig(parsed);
  } catch { /* corrupt config -> defaults */ }
  return { ...DEFAULT_ANALYSIS_CONFIG };
}

export function estimateAnalysisTime(fileCount: number, config: AnalysisConfig): number {
  let perFile = 0;
  if (config.enableCLAP) perFile += AVG_TIME_MS.clap;
  if (config.enablePANNs) perFile += AVG_TIME_MS.panns;
  if (config.enableEssentia) perFile += AVG_TIME_MS.essentia;
  const rawConc = Math.trunc(Number(config.concurrency));
  const conc = Number.isFinite(rawConc) && rawConc > 0 ? rawConc : 1;
  return Math.ceil(fileCount * perFile / conc);
}

// ── 分析队列管理器 ────────────────────────────────────────────────────

export class AnalysisQueueManager {
  private currentSessionId: number | null = null;
  private isRunning = false;
  private isPaused = false;
  private startTime: number | null = null;
  private timerInterval: ReturnType<typeof setInterval> | null = null;
  private queueLoopPromise: Promise<void> | null = null;
  private recoveredInterruptedSessions = false;

  // ── 创建分析会话 ──────────────────────────────────────────────────

  /**
   * 创建一个新的分析会话，并为每个采样生成队列项
   * @param name 会话名称
   * @param sampleIds 待分析的采样 ID 列表
   * @param config 分析配置
   * @returns sessionId 和预估耗时
   */
  async createSession(
    name: string,
    sampleIds: number[],
    config: AnalysisConfig,
  ): Promise<{ sessionId: number; estimatedTimeMs: number }> {
    const db = getDatabase();
    const safeConfig = normalizeAnalysisConfig(config);

    // 1. 计算预估时间
    const estimatedTimeMs = estimateAnalysisTime(sampleIds.length, safeConfig);

    // 2. 创建 session 记录
    const [session] = await db.insert(analysisSessions).values({
      name,
      config: JSON.stringify(safeConfig),
      totalFiles: sampleIds.length,
      completedFiles: 0,
      failedFiles: 0,
      status: 'pending',
      estimatedTimeMs,
      elapsedTimeMs: 0,
    }).returning();

    const sessionId = session.id;

    // 3. 为每个 sampleId 创建 queue item（taskType 根据配置决定）
    const taskType = this.resolveTaskType(safeConfig);
    const queueItems = sampleIds.map((sampleId) => ({
      sessionId,
      sampleId,
      taskType,
      status: 'pending' as const,
    }));

    // 分批插入，避免单次 SQL 过长
    const BATCH_SIZE = 500;
    for (let i = 0; i < queueItems.length; i += BATCH_SIZE) {
      const batch = queueItems.slice(i, i + BATCH_SIZE);
      await db.insert(analysisQueue).values(batch);
    }

    return { sessionId, estimatedTimeMs };
  }

  // ── 开始分析 ──────────────────────────────────────────────────────

  /**
   * 启动分析会话，开始处理队列
   * @param sessionId 会话 ID
   */
  async startSession(sessionId: number): Promise<void> {
    const db = getDatabase();

    // 防止重复启动
    if (this.isRunning) {
      throw new Error(tr('已有分析任务正在运行，请先暂停或取消当前任务', 'An analysis job is already running — pause or cancel it first'));
    }

    // 1. 设置 session 状态为 running
    await db
      .update(analysisSessions)
      .set({
        status: 'running',
        startedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(analysisSessions.id, sessionId));

    this.currentSessionId = sessionId;
    this.isRunning = true;
    this.isPaused = false;
    this.startTime = Date.now();

    // 2. 启动定时器，每秒更新 elapsedTimeMs
    this.timerInterval = setInterval(() => {
      if (this.startTime && this.currentSessionId && !this.isPaused) {
        const elapsed = Date.now() - this.startTime;
        db.update(analysisSessions)
          .set({ elapsedTimeMs: elapsed, updatedAt: new Date() })
          .where(eq(analysisSessions.id, this.currentSessionId))
          .run();
      }
    }, 1000);

    // 3. 开始处理队列（不 await，让它在后台运行）
    this.runQueueInBackground();
  }

  // ── 暂停分析 ──────────────────────────────────────────────────────

  /**
   * 暂停当前分析会话
   * 设置 isPaused = true，当前正在处理的文件完成后停止
   */
  async pauseSession(_sessionId?: number): Promise<void> {
    if (!this.isRunning || !this.currentSessionId) {
      return;
    }
    // sessionId 参数保留用于兼容性，实际使用 currentSessionId

    const db = getDatabase();

    // 标记暂停
    this.isPaused = true;

    // 更新 session 状态
    await db
      .update(analysisSessions)
      .set({ status: 'paused', updatedAt: new Date() })
      .where(eq(analysisSessions.id, this.currentSessionId));
  }

  // ── 恢复分析（断点续传） ──────────────────────────────────────────

  /**
   * 恢复已暂停的分析会话
   * 从 status='pending' 的队列项继续处理
   * @param sessionId 会话 ID
   */
  async resumeSession(sessionId: number): Promise<void> {
    const db = getDatabase();

    const resumingCurrentSession =
      this.isRunning && this.isPaused && this.currentSessionId === sessionId;

    // 防止覆盖另一个正在运行的会话
    if (this.isRunning && !resumingCurrentSession) {
      throw new Error(tr('已有分析任务正在运行，请先暂停或取消当前任务', 'An analysis job is already running — pause or cancel it first'));
    }

    // 验证会话存在且为 paused 状态
    const [session] = await db
      .select()
      .from(analysisSessions)
      .where(eq(analysisSessions.id, sessionId))
      .limit(1);

    if (!session) {
      throw new Error(tr(`分析会话 ${sessionId} 不存在`, `Analysis session ${sessionId} does not exist`));
    }
    if (session.status !== 'paused') {
      throw new Error(tr(`会话状态为 ${session.status}，无法恢复`, `Session status is ${session.status} and cannot be resumed`));
    }

    // 更新 session 状态为 running
    await db
      .update(analysisSessions)
      .set({ status: 'running', updatedAt: new Date() })
      .where(eq(analysisSessions.id, sessionId));

    this.currentSessionId = sessionId;
    this.isRunning = true;
    this.isPaused = false;
    // 累加已用时间：startTime 设为当前时间减去已流逝的时间
    this.startTime = Date.now() - (session.elapsedTimeMs ?? 0);

    // 启动定时器
    if (!this.timerInterval) {
      this.timerInterval = setInterval(() => {
        if (this.startTime && this.currentSessionId && !this.isPaused) {
          const elapsed = Date.now() - this.startTime;
          db.update(analysisSessions)
            .set({ elapsedTimeMs: elapsed, updatedAt: new Date() })
            .where(eq(analysisSessions.id, this.currentSessionId))
            .run();
        }
      }, 1000);
    }

    // 从 pending 的队列项继续处理
    this.runQueueInBackground();
  }

  // ── 取消分析 ──────────────────────────────────────────────────────

  /**
   * 取消分析会话
   * 设置 session 和所有 pending items 为 cancelled
   * @param sessionId 会话 ID
   */
  async cancelSession(sessionId: number): Promise<void> {
    const db = getDatabase();

    // 如果取消的是当前正在运行的会话，先停止处理
    if (this.currentSessionId === sessionId) {
      this.isRunning = false;
      this.isPaused = false;
      this.stopTimer();
      this.currentSessionId = null;
      this.startTime = null;
    }

    // 将所有 pending 的队列项设为 skipped
    await db
      .update(analysisQueue)
      .set({ status: 'skipped' })
      .where(
        and(
          eq(analysisQueue.sessionId, sessionId),
          eq(analysisQueue.status, 'pending'),
        ),
      );

    // 更新 session 状态为 cancelled
    await db
      .update(analysisSessions)
      .set({
        status: 'cancelled',
        completedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(analysisSessions.id, sessionId));
  }

  // ── 获取当前进度 ──────────────────────────────────────────────────

  /**
   * 获取指定会话的分析进度
   * @param sessionId 会话 ID
   */
  async getProgress(sessionId: number): Promise<{
    status: string;
    totalFiles: number;
    completedFiles: number;
    failedFiles: number;
    estimatedTimeMs: number | null;
    elapsedTimeMs: number;
    currentFile: string | null; // 当前正在处理的文件名
  }> {
    const db = getDatabase();

    // 读取 session 信息
    const [session] = await db
      .select()
      .from(analysisSessions)
      .where(eq(analysisSessions.id, sessionId))
      .limit(1);

    if (!session) {
      throw new Error(tr(`分析会话 ${sessionId} 不存在`, `Analysis session ${sessionId} does not exist`));
    }

    // 查找当前正在处理的队列项（获取文件名）
    const [processingItem] = await db
      .select({ fileName: samples.fileName })
      .from(analysisQueue)
      .innerJoin(samples, eq(analysisQueue.sampleId, samples.id))
      .where(
        and(
          eq(analysisQueue.sessionId, sessionId),
          eq(analysisQueue.status, 'processing'),
        ),
      )
      .limit(1);

    return {
      status: session.status,
      totalFiles: session.totalFiles,
      completedFiles: session.completedFiles,
      failedFiles: session.failedFiles,
      estimatedTimeMs: session.estimatedTimeMs,
      elapsedTimeMs: session.elapsedTimeMs,
      currentFile: processingItem?.fileName ?? null,
    };
  }

  // ── 获取未完成的会话（启动时检查） ──────────────────────────────────

  /**
   * 获取所有未完成的会话（running 或 paused 状态）
   * 应用启动时调用，检测是否有中断的分析任务
   */
  async getIncompleteSessions(): Promise<Array<{
    id: number;
    name: string;
    totalFiles: number;
    completedFiles: number;
    failedFiles: number;
    config: string;
    status: string;
    createdAt: Date;
  }>> {
    const db = getDatabase();

    // A process exit can leave durable rows in running/processing. Recover
    // them once per launch so the normal Resume action can claim them again.
    if (!this.recoveredInterruptedSessions && !this.isRunning) {
      const sqlite = getSqlite();
      sqlite.transaction(() => {
        sqlite.prepare(`
          UPDATE analysis_queue
          SET status = 'pending', started_at = NULL
          WHERE status = 'processing'
            AND session_id IN (
              SELECT id FROM analysis_sessions WHERE status IN ('running', 'paused')
            )
        `).run();
        sqlite.prepare(`
          UPDATE analysis_sessions SET status = 'paused', updated_at = unixepoch()
          WHERE status = 'running'
        `).run();
      })();
      this.recoveredInterruptedSessions = true;
    }

    const rows = await db
      .select({
        id: analysisSessions.id,
        name: analysisSessions.name,
        totalFiles: analysisSessions.totalFiles,
        completedFiles: analysisSessions.completedFiles,
        failedFiles: analysisSessions.failedFiles,
        config: analysisSessions.config,
        status: analysisSessions.status,
        createdAt: analysisSessions.createdAt,
      })
      .from(analysisSessions)
      .where(
        inArray(analysisSessions.status, ['running', 'paused']),
      );

    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      totalFiles: row.totalFiles,
      completedFiles: row.completedFiles,
      failedFiles: row.failedFiles,
      config: row.config,
      status: row.status,
      createdAt: row.createdAt,
    }));
  }

  // ── 获取所有会话列表 ──────────────────────────────────────────────

  /**
   * 获取最近的分析会话列表（最多 20 条）
   */
  async getSessions(): Promise<Array<{
    id: number;
    name: string;
    status: string;
    totalFiles: number;
    completedFiles: number;
    failedFiles: number;
    createdAt: Date;
    completedAt: Date | null;
  }>> {
    const db = getDatabase();

    const rows = await db
      .select({
        id: analysisSessions.id,
        name: analysisSessions.name,
        status: analysisSessions.status,
        totalFiles: analysisSessions.totalFiles,
        completedFiles: analysisSessions.completedFiles,
        failedFiles: analysisSessions.failedFiles,
        createdAt: analysisSessions.createdAt,
        completedAt: analysisSessions.completedAt,
      })
      .from(analysisSessions)
      .orderBy(sql`${analysisSessions.createdAt} DESC`)
      .limit(20);

    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      status: row.status,
      totalFiles: row.totalFiles,
      completedFiles: row.completedFiles,
      failedFiles: row.failedFiles,
      createdAt: row.createdAt,
      completedAt: row.completedAt,
    }));
  }

  // ── 内部：处理队列 ────────────────────────────────────────────────

  /**
   * 循环处理 pending 的队列项
   * 根据 concurrency 配置控制并发数
   * 如果 isPaused 或 !isRunning 则退出循环
   */
  private async processQueue(): Promise<void> {
    const db = getDatabase();
    const sessionId = this.currentSessionId;
    if (!sessionId) return;

    // 读取会话配置以获取并发数
    const [session] = await db
      .select()
      .from(analysisSessions)
      .where(eq(analysisSessions.id, sessionId))
      .limit(1);

    if (!session) throw new Error(tr(`分析会话 ${sessionId} 不存在`, `Analysis session ${sessionId} does not exist`));

    const config = parseStoredAnalysisConfig(session.config);
    const concurrency = Math.min(Math.max(config.concurrency, 1), 4);

    // Set 会在任务 settled 时立即移除，避免 Promise.allSettled 把并发退化成批处理。
    const running = new Set<Promise<void>>();

    while (this.isRunning && !this.isPaused) {
      if (running.size >= concurrency) {
        await Promise.race(running);
        continue;
      }

      // 领取与置为 processing 在同一个同步事务内完成，杜绝并发重复领取。
      const queueItemId = this.claimNextQueueItem(sessionId);
      if (queueItemId === null) break;

      const task = this.processFile(queueItemId)
        .catch((error) => {
          logger.error('[AnalysisQueue] 任务执行异常:', error);
        })
        .finally(() => running.delete(task));
      running.add(task);
    }

    // 等待所有正在处理的任务完成
    await Promise.allSettled(running);

    // 如果不是因为暂停而退出，说明队列处理完毕
    const remaining = getSqlite().prepare(`
      SELECT COUNT(*) AS count
      FROM analysis_queue
      WHERE session_id = ? AND status IN ('pending', 'processing')
    `).get(sessionId) as { count: number };

    if (
      !this.isPaused &&
      this.isRunning &&
      this.currentSessionId === sessionId &&
      remaining.count === 0
    ) {
      await db
        .update(analysisSessions)
        .set({
          status: 'completed',
          completedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(analysisSessions.id, sessionId));

      // 发送最终进度
      this.sendProgress(sessionId);

      // 清理状态
      this.isRunning = false;
      this.stopTimer();
      this.currentSessionId = null;
      this.startTime = null;
    }
  }

  /** Persist a resumable state synchronously before the Electron process exits. */
  shutdown(): void {
    const sessionId = this.currentSessionId;
    this.isRunning = false;
    this.isPaused = true;
    this.stopTimer();
    if (!sessionId) return;

    try {
      const sqlite = getSqlite();
      sqlite.transaction(() => {
        sqlite.prepare(`
          UPDATE analysis_queue SET status = 'pending', started_at = NULL
          WHERE session_id = ? AND status = 'processing'
        `).run(sessionId);
        sqlite.prepare(`
          UPDATE analysis_sessions SET status = 'paused', updated_at = unixepoch()
          WHERE id = ? AND status = 'running'
        `).run(sessionId);
      })();
    } catch (error) {
      logger.warn('[AnalysisQueue] Failed to persist shutdown state:', error);
    }

    this.currentSessionId = null;
    this.startTime = null;
  }

  private claimNextQueueItem(sessionId: number): number | null {
    const sqlite = getSqlite();
    const claim = sqlite.transaction((targetSessionId: number) => {
      const row = sqlite.prepare(`
        SELECT id
        FROM analysis_queue
        WHERE session_id = ? AND status = 'pending'
        ORDER BY id
        LIMIT 1
      `).get(targetSessionId) as { id: number } | undefined;
      if (!row) return null;

      const result = sqlite.prepare(`
        UPDATE analysis_queue
        SET status = 'processing', started_at = unixepoch()
        WHERE id = ? AND status = 'pending'
      `).run(row.id);
      return result.changes === 1 ? row.id : null;
    });
    return claim(sessionId);
  }

  private runQueueInBackground(): void {
    if (this.queueLoopPromise) return;

    let failed = false;
    this.queueLoopPromise = this.processQueue()
      .catch(async (error) => {
        failed = true;
        logger.error('[AnalysisQueue] processQueue 错误:', error);
        const sessionId = this.currentSessionId;
        if (sessionId) {
          this.isPaused = true;
          await getDatabase()
            .update(analysisSessions)
            .set({ status: 'paused', updatedAt: new Date() })
            .where(eq(analysisSessions.id, sessionId));
        }
      })
      .finally(() => {
        this.queueLoopPromise = null;
        // 如果恢复动作恰好发生在旧循环退出期间，继续处理剩余队列。
        if (!failed && this.isRunning && !this.isPaused && this.currentSessionId) {
          this.runQueueInBackground();
        }
      });
  }

  // ── 内部：处理单个文件 ────────────────────────────────────────────

  /**
   * 处理单个文件的分析任务
   *
   * 失败语义：启用的引擎不可用（sidecar 未就绪）或分析返回失败时抛出异常，
   * 由外层 catch 将该队列项记为 failed 并累加 session.failedFiles，不虚报 completed。
   * @param queueItemId 队列项 ID
   */
  private async processFile(queueItemId: number): Promise<void> {
    const db = getDatabase();
    const sessionId = this.currentSessionId;
    if (!sessionId) return;

    let queueItem: { id: number; sampleId: number; taskType: string; sessionId: number } | undefined;
    let sample: { id: number; fileName: string; filePath: string; sampleRate: number | null } | undefined;

    try {
      // 1. 读取 queue item 获取 sampleId
      const items = await db
        .select()
        .from(analysisQueue)
        .where(eq(analysisQueue.id, queueItemId))
        .limit(1);

      queueItem = items[0];
      if (!queueItem) return;

      // 2. 读取 sample 获取 filePath
      const sampleRows = await db
        .select({ id: samples.id, fileName: samples.fileName, filePath: samples.filePath, sampleRate: samples.sampleRate })
        .from(samples)
        .where(eq(samples.id, queueItem.sampleId))
        .limit(1);

      sample = sampleRows[0];
      if (!sample) {
        // 采样不存在，标记为 skipped
        await db
          .update(analysisQueue)
          .set({ status: 'skipped', completedAt: new Date() })
          .where(eq(analysisQueue.id, queueItemId));
        return;
      }

      // 3. 根据配置执行分析
      const sessionRow = await db
        .select()
        .from(analysisSessions)
        .where(eq(analysisSessions.id, sessionId))
        .limit(1);

      if (!sessionRow) return;

      const config = parseStoredAnalysisConfig(sessionRow[0].config);
      const taskStart = Date.now();

      // 对接 Python sidecar 进行 CLAP 分析
      const { analyzerSidecar } = await import('./analyzerSidecar');
      let durationMs = 0;

      if (config.enableCLAP && (queueItem.taskType === 'clap' || queueItem.taskType === 'full')) {
        // 确保 sidecar 已启动；未就绪直接判失败（不静默跳过）
        if (!analyzerSidecar.isReady) {
          await analyzerSidecar.start();
        }
        if (!analyzerSidecar.isReady) {
          throw new Error(tr('CLAP 分析引擎（Python sidecar）不可用，请检查 Python 环境与依赖', 'CLAP analysis engine (Python sidecar) is unavailable — check your Python environment and dependencies'));
        }
        const result = await analyzerSidecar.analyzeClap(sample.filePath);
        if (!result.success || !result.embedding_b64) {
          throw new Error(tr(`CLAP 分析失败: ${result.error || '未返回 embedding'}`, `CLAP analysis failed: ${result.error || 'no embedding returned'}`));
        }
        // 将 CLAP embedding 写入 samples 表
        await db
          .update(samples)
          .set({ clapEmbedding: result.embedding_b64 })
          .where(eq(samples.id, sample.id));
      }

      // PANNs SED 分析
      if (config.enablePANNs && (queueItem.taskType === 'panns' || queueItem.taskType === 'full')) {
        if (!analyzerSidecar.isReady) {
          await analyzerSidecar.start();
        }
        if (!analyzerSidecar.isReady) {
          throw new Error(tr('PANNs 分析引擎（Python sidecar）不可用，请检查 Python 环境与依赖', 'PANNs analysis engine (Python sidecar) is unavailable — check your Python environment and dependencies'));
        }

        const pannsResult = await analyzerSidecar.analyzePanns(sample.filePath, {
          threshold: 0.3,
          minDuration: 0.25,
          maxSegments: 20,
        });
        if (!pannsResult.success) {
          throw new Error(tr(`PANNs 分析失败: ${pannsResult.error || '未知错误'}`, `PANNs analysis failed: ${pannsResult.error || 'unknown error'}`));
        }
        if (pannsResult.segments && pannsResult.segments.length > 0) {
          // 删除旧的事件段
          await db
            .delete(audioSegments)
            .where(eq(audioSegments.sampleId, sample.id));

          // 插入新的事件段
          const currentSampleId = sample.id;
          const segmentValues = pannsResult.segments.map((seg) => ({
            sampleId: currentSampleId,
            label: seg.label,
            displayLabel: seg.display_label,
            startTime: seg.start_time,
            endTime: seg.end_time,
            peakProb: seg.peak_prob,
            createdAt: new Date(),
          }));

          // 分批插入
          const INSERT_BATCH = 50;
          for (let i = 0; i < segmentValues.length; i += INSERT_BATCH) {
            await db.insert(audioSegments).values(segmentValues.slice(i, i + INSERT_BATCH));
          }
        }
      }

      // Essentia 分析（BPM/Key 信号分析）
      if (config.enableEssentia && (queueItem.taskType === 'essentia' || queueItem.taskType === 'full')) {
        try {
          await initEssentia();
          const essentiaResult = await analyzeAudioFile(sample.filePath, sample.sampleRate || undefined);
          if (essentiaResult.bpm !== null || essentiaResult.key !== null) {
            await db
              .update(samples)
              .set({
                bpm: essentiaResult.bpm,
                key: essentiaResult.key,
              })
              .where(eq(samples.id, sample.id));
          }
        } catch (err) {
          logger.warn(`[AnalysisQueue] Essentia 分析失败: ${(err as Error).message}`);
        }
      }

      durationMs = Date.now() - taskStart;

      // 取消会话后在途分析可以自然结束，但不得覆盖 cancelled 状态或进度。
      if (!this.isRunning || this.currentSessionId !== sessionId) {
        await db
          .update(analysisQueue)
          .set({ status: 'skipped', completedAt: new Date(), durationMs })
          .where(eq(analysisQueue.id, queueItemId));
        return;
      }

      // 4. 更新 queue item 状态为 completed
      await db
        .update(analysisQueue)
        .set({
          status: 'completed',
          completedAt: new Date(),
          durationMs,
        })
        .where(eq(analysisQueue.id, queueItemId));

      // 6. 更新 session 进度（completedFiles +1）
      await db
        .update(analysisSessions)
        .set({
          completedFiles: sql`${analysisSessions.completedFiles} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(analysisSessions.id, sessionId));

      // 7. 发送进度事件到渲染进程
      this.sendProgress(sessionId);
    } catch (error) {
      const errorMessage = (error as Error).message ?? String(error);

      logger.error(`[AnalysisQueue] 处理文件失败 (queueItemId=${queueItemId}):`, errorMessage);

      if (!this.isRunning || this.currentSessionId !== sessionId) {
        await db
          .update(analysisQueue)
          .set({ status: 'skipped', errorMessage, completedAt: new Date() })
          .where(eq(analysisQueue.id, queueItemId));
        return;
      }

      // 更新 queue item 状态为 failed
      await db
        .update(analysisQueue)
        .set({
          status: 'failed',
          errorMessage,
          completedAt: new Date(),
        })
        .where(eq(analysisQueue.id, queueItemId));

      // 更新 session 的 failedFiles 计数
      await db
        .update(analysisSessions)
        .set({
          failedFiles: sql`${analysisSessions.failedFiles} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(analysisSessions.id, sessionId));

      // 发送进度事件
      this.sendProgress(sessionId);
    }
  }

  // ── 内部：根据配置确定任务类型 ──────────────────────────────────────

  /**
   * 根据分析配置确定队列项的任务类型
   * 如果全部启用则为 'full'，否则根据启用的工具决定
   */
  private resolveTaskType(config: AnalysisConfig): 'clap' | 'panns' | 'essentia' | 'full' {
    const enabled = [config.enableCLAP, config.enablePANNs, config.enableEssentia];
    const enabledCount = enabled.filter(Boolean).length;

    // 全部启用或启用两个及以上，使用 full 模式
    if (enabledCount >= 2) return 'full';

    // 只启用一个
    if (config.enableCLAP) return 'clap';
    if (config.enablePANNs) return 'panns';
    if (config.enableEssentia) return 'essentia';

    // 默认 full
    return 'full';
  }

  // ── 内部：停止定时器 ──────────────────────────────────────────────

  /**
   * 停止 elapsedTimeMs 更新定时器
   */
  private stopTimer(): void {
    if (this.timerInterval) {
      clearInterval(this.timerInterval);
      this.timerInterval = null;
    }
  }

  // ── 发送进度事件到所有窗口 ──────────────────────────────────────────

  /**
   * 向所有渲染进程窗口发送分析进度事件
   * @param sessionId 会话 ID
   */
  private sendProgress(sessionId: number): void {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send('analysis:progress', { sessionId });
      }
    }
  }

  // ── 格式化时间显示 ──────────────────────────────────────────────────

  /**
   * 将毫秒数格式化为可读的时间字符串
   * @param ms 毫秒数
   * @returns 格式化后的时间字符串，如 "1h 23m"、"45s"、"< 1s"
   */
  formatTime(ms: number): string {
    if (ms < 1000) return '< 1s';
    const seconds = Math.floor(ms / 1000);
    if (seconds < 60) return `${seconds}s`;
    const minutes = Math.floor(seconds / 60);
    const remainingSeconds = seconds % 60;
    if (minutes < 60) return `${minutes}m ${remainingSeconds}s`;
    const hours = Math.floor(minutes / 60);
    const remainingMinutes = minutes % 60;
    return `${hours}h ${remainingMinutes}m`;
  }
}

// ── 单例导出 ──────────────────────────────────────────────────────────

/** 分析队列管理器单例 */
export const analysisQueueManager = new AnalysisQueueManager();

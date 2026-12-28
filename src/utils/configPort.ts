/**
 * 配置导入/导出（渲染进程侧快照采集与回写）
 *
 * 旧实现由主进程直接读写 userData/samplerhub-*.json，但各 zustand store 的 persist
 * 实际落在 Chromium localStorage（键名见 CONFIG_STORAGE_KEYS），因此导出永远为空、
 * 导入写了也无人读取。现在主进程只负责「选文件 + 读写 JSON 文件」，
 * 真正的快照采集与回写在这里完成，并且只接受已知 store 键、合法 JSON 与大小上限。
 */

export const CONFIG_STORAGE_KEYS = [
  'samplerhub-settings',
  'samplerhub-shortcuts',
  'samplerhub-pitches',
  'samplerhub-profile',
  'library-settings',
  'search-history',
  'samplerhub-stacks-v1',
] as const;

export type ConfigStorageKey = (typeof CONFIG_STORAGE_KEYS)[number];

/** 单个 store 快照上限（settings / stacks 实际均 < 300KB，2MB 已非常宽裕） */
const MAX_ENTRY_CHARS = 2 * 1024 * 1024;
/** 单次导入最多处理的键数（防超大对象枚举拖慢/占内存） */
const MAX_TOTAL_ENTRIES = 32;

export interface ConfigStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface ConfigExportPayload {
  version: 2;
  exportedAt: string;
  /** key → localStorage 原始 JSON 字符串（与 zustand persist 落盘格式一致） */
  configs: Record<string, string>;
}

export interface ConfigImportStats {
  imported: number;
  skipped: number;
}

function resolveStorage(storage?: ConfigStorage | null): ConfigStorage | null {
  if (storage !== undefined) return storage;
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

/**
 * 在导出或导入 samplerhub-settings 快照前剥离一切明文 API Key，
 * 避免历史遗留快照或外部手工 JSON 将凭据写进导出文件或 localStorage。
 */
function sanitizeSettingsSnapshot(raw: string): string {
  try {
    const parsed = JSON.parse(raw) as { state?: Record<string, unknown> };
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return raw;
    const state = parsed.state;
    if (!state || typeof state !== 'object' || Array.isArray(state)) return raw;
    let mutated = false;
    if (state.aiConfig && typeof state.aiConfig === 'object' && !Array.isArray(state.aiConfig)) {
      const ai = state.aiConfig as Record<string, unknown>;
      if (typeof ai.apiKey === 'string' && ai.apiKey.length > 0) {
        ai.apiKey = '';
        mutated = true;
      }
    }
    if (typeof state.freesoundApiKey === 'string' && state.freesoundApiKey.length > 0) {
      state.freesoundApiKey = '';
      mutated = true;
    }
    if (typeof state.pixabayApiKey === 'string' && state.pixabayApiKey.length > 0) {
      state.pixabayApiKey = '';
      mutated = true;
    }
    return mutated ? JSON.stringify(parsed) : raw;
  } catch {
    return raw;
  }
}

/** 采集当前配置快照（仅包含存在且未超限的已知 store 键，且剥离所有明文 API Key）。 */
export function buildConfigExport(storage?: ConfigStorage | null): ConfigExportPayload {
  const store = resolveStorage(storage);
  const configs: Record<string, string> = {};
  if (store) {
    for (const key of CONFIG_STORAGE_KEYS) {
      try {
        const raw = store.getItem(key);
        if (typeof raw === 'string' && raw.length > 0 && raw.length <= MAX_ENTRY_CHARS) {
          configs[key] = key === 'samplerhub-settings' ? sanitizeSettingsSnapshot(raw) : raw;
        }
      } catch {
        // 单个 key 读取失败不影响其余配置
      }
    }
  }
  return { version: 2, exportedAt: new Date().toISOString(), configs };
}

/**
 * 将导出载荷写回 localStorage。
 * 未知键、非法 JSON、超限值一律跳过并计入 skipped，绝不写入半损坏数据
 * （zustand persist 读到非法 JSON 会直接抛错，导致对应 store 初始化失败）。
 */
export function applyConfigImport(
  storage: ConfigStorage | null | undefined,
  payload: unknown,
): ConfigImportStats {
  const stats: ConfigImportStats = { imported: 0, skipped: 0 };
  const store = resolveStorage(storage);
  if (!store || !payload || typeof payload !== 'object') return stats;
  const configs = (payload as { configs?: unknown }).configs;
  if (!configs || typeof configs !== 'object' || Array.isArray(configs)) return stats;

  const entries = Object.entries(configs as Record<string, unknown>).slice(0, MAX_TOTAL_ENTRIES);
  for (const [key, value] of entries) {
    if (!(CONFIG_STORAGE_KEYS as readonly string[]).includes(key)) {
      stats.skipped++;
      continue;
    }
    let raw: string;
    if (typeof value === 'string') {
      raw = value;
    } else if (value && typeof value === 'object') {
      try {
        raw = JSON.stringify(value);
      } catch {
        stats.skipped++;
        continue;
      }
    } else {
      // 标量（数字/布尔/null）不是合法的 zustand persist 快照
      stats.skipped++;
      continue;
    }
    if (!raw || raw.length > MAX_ENTRY_CHARS) {
      stats.skipped++;
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      stats.skipped++;
      continue;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      stats.skipped++;
      continue;
    }
    try {
      const toWrite = key === 'samplerhub-settings' ? sanitizeSettingsSnapshot(raw) : raw;
      store.setItem(key, toWrite);
      stats.imported++;
    } catch {
      stats.skipped++;
    }
  }
  return stats;
}

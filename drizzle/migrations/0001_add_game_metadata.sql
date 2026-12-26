-- NOTE: 历史遗留的同前缀迁移（与 0001_add_ucs_and_game_meta.sql 并存，按文件名排序本文件先执行）。
-- 早期两个 0001_ 文件由不同批次加入，都只用 IF NOT EXISTS 建 UCS / game 表，因此幂等。
-- 本文件建表时不带外键；后续 0001_add_ucs_and_game_meta.sql（同名表已存在则跳过）与
-- 0003 迁移会把带外键的表重建并保留数据，新库/老库最终结构一致。
-- 重要：不要重命名或合并本文件 —— migrations 表按文件名记账，改名/合并会让已有库
-- 把它当作未执行的新迁移重跑（记录对不上）；保持文件名与幂等性即可。
-- UCS 分类表
CREATE TABLE IF NOT EXISTS ucs_categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cat_code TEXT NOT NULL UNIQUE,
  cat_name_zh TEXT NOT NULL,
  cat_name_en TEXT NOT NULL,
  clap_description TEXT NOT NULL,
  parent_id INTEGER,
  sort_order INTEGER DEFAULT 0
);

-- UCS 子分类表
CREATE TABLE IF NOT EXISTS ucs_subcategories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cat_id INTEGER NOT NULL,
  code TEXT NOT NULL UNIQUE,
  name_zh TEXT NOT NULL,
  name_en TEXT NOT NULL,
  clap_description TEXT NOT NULL
);

-- 采样-UCS 映射
CREATE TABLE IF NOT EXISTS sample_ucs_tags (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sample_id INTEGER NOT NULL,
  ucs_cat_id INTEGER,
  ucs_sub_id INTEGER,
  confidence REAL DEFAULT 0,
  is_confirmed INTEGER DEFAULT 0,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- 游戏技术元数据
CREATE TABLE IF NOT EXISTS game_metadata (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sample_id INTEGER NOT NULL UNIQUE,
  lufs_integrated REAL,
  is_loop INTEGER,
  loop_begin_sample INTEGER,
  loop_end_sample INTEGER,
  dc_offset REAL,
  leading_silence_sec REAL,
  trailing_silence_sec REAL,
  bit_depth INTEGER,
  suggest_mono INTEGER,
  suggest_resample INTEGER,
  analyzed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Migration 跟踪表
CREATE TABLE IF NOT EXISTS migrations (
  name TEXT PRIMARY KEY,
  applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- 索引
CREATE INDEX IF NOT EXISTS idx_sample_ucs_sample ON sample_ucs_tags(sample_id);
CREATE INDEX IF NOT EXISTS idx_sample_ucs_cat ON sample_ucs_tags(ucs_cat_id);
CREATE INDEX IF NOT EXISTS idx_game_metadata_sample ON game_metadata(sample_id);

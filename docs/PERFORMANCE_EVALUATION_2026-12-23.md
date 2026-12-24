# SamplerHub 全面评估 · 性能实测 · Rust 加速改造报告

> [!IMPORTANT]
> **历史归档文档 · 口径已过时** — 本文为 2026 年撰写的历史评估 / 计划快照；文中出现的 Obsidian 黑曜石、赛博朋克、6/15/18 套主题、珊瑚橙等配色，以及测试通过数量（如 106 项）均为**当时数据**，不代表当前实现。
> 当前软件仅保留 **浅色（glass-light）/ 深色（glass-dark）** 两套主题、单一系统蓝与中性表面 tint；判断视觉与主题口径请以 `src/styles/` 为准，测试数量与构建口径请以根目录 `README.md` 为准。

- 日期：2026-12-23
- 仓库：`https://github.com/Marshall-Jimmy/samplerhub`（commit `bf068bf`，浅克隆到 `samplerhub/`）
- 机器：AMD Ryzen 5 5600G（6 核 12 线程）/ 13.9 GB RAM / Windows 11
- 运行时：Node 22.23.4 / pnpm 11.5.0 / Electron 44.0.0（Node 24.18.1）/ Rust 1.100.1
- 验证方式：真实启动 Electron 生产构建，通过 CDP 驱动渲染进程调用 `window.electronAPI.invoke(...)`，测量 IPC 扫描、后台分析队列到 `metadata-job:complete`、数据库落库结果；数据库用 `better-sqlite3` 直接核对。

> **先说结论：仓库原本没有任何 Rust 代码（0 个 `.rs` / `Cargo.toml`）。** 所以“增强 Rust 侧”落地为：从零新增原生 Rust 核心 `rust-core/`（扫描 + 元数据 + 解码 + 波形/频谱特征 + BPM/调性），并接入主进程导入热路径，带完整 JS 回退与基准对比。

---

## 1. 实测结果总览

### 1.1 导入速度（300 个 2 秒 PCM WAV，真实解码 + 波形 + 特征 + 调性/标签 + 入库）

| 版本 | 扫描 IPC | 后台分析完成（含入库/FTS） | 速度 | key 落库 | feature_vector / tags |
|---|---|---|---|---|---|
| 原始基线 | 149 ms | **17 011 ms** | 17.6 文件/s | 0/300 | **0/300（全空）** |
| 仅修复 JS 管线（禁用 Rust） | 160 ms | 22 922 ms | 13.1 文件/s | 0/300 | 300/300（特征真正生效后更慢） |
| **Rust 加速（两次）** | 100 / 227 ms | **1 465 / 1 821 ms** | **165–205 文件/s** | **300/300** | **300/300** |

- 对比原始基线：**约 9–12×**；对比“修好特征提取后的 JS 管线”：**约 12.6–15.6×**，而且 Rust 路径还额外完成了原始版本完全没算出来的 BPM/调性/频谱特征。
- 进度 IPC 事件：**600 次 → 3 次**（原实现每个文件 2 次且 `current` 会超过 `total`）。

### 1.2 导入速度（10 000 个 WAV，40 目录）

| 指标 | 原始 JS | 优化后 JS（禁用 Rust） | Rust |
|---|---|---|---|
| 纯函数扫描基准 cold / first-visible / warm（vitest bench，10k 文件） | 417 / 491 / 742 ms | 341 / 406 / 420 ms | — |
| 独立 `samplerhub-core scan`（10k 文件，冷/温） | — | — | **306 ms（首次）/ 64–68 ms** |
| 应用内首次导入：扫描 IPC | — | — | **1 090 ms**（含 10k 行入库 + diff） |
| 应用内首次导入：总完成（含 10k 文件分析） | — | — | **12 494 ms**（≈800 文件/s） |
| 应用内温重扫（无变更） | — | — | **286 / 389 / 408 ms** |

### 1.3 Rust 分析吞吐（独立 CLI，rayon 默认 12 线程）

- 300 个 2 秒 WAV 全管线（lofty 元数据 + WAV 解码 + 200 点波形 + 4000 点峰值 + 12 维特征 + BPM + 调性）：**480 ms 总计，1.60 ms/文件，约 625 文件/s**。
- 正确性抽验：
  - 合成的 120 BPM / A 小调鼓点+和弦循环：`bpm = 120.1`，`key = Amin` ✅
  - 立体声 24-bit 440 Hz：`sampleRate=44100, channels=2, bitRate=2 116 800, duration=1, key=Amaj` ✅
  - `corrupt.wav`：`ok=false, corrupted=true, duration=0`，应用内落库 `is_corrupted=1` ✅
  - 2 秒 44.1 kHz 单声道：`duration=2, bitRate=705600, waveform=200, peaks=4000, featureVector=12` ✅
  - Rust `scan` 与 JS `collectSupportedFiles` 在测试目录上路径/大小/**MD5 指纹完全一致**（`test/main/rustCore.test.ts`）✅

### 1.4 启动速度（应用可交互 / 首屏）

| 指标 | 数值（多次采样） |
|---|---|
| `appStartup`（主进程 ready） | 163 / 209 / 170 ms（冷）；145 ms（温） |
| `pageLoad` | 380 / 401 / 393 ms（冷）；370 ms（温） |
| 进程启动 → CDP 可连到渲染页 | 452 / 472 / 452 ms（冷）；509 ms（温） |
| 渲染页 DOM 就绪 | 500–517 ms（冷）；568 ms（温） |
| 首次建库 DB 初始化 | 20–67 ms |

启动本身不是瓶颈（主进程 <250 ms、首屏 ~0.4 s），但**原生产构建直接启动崩溃**（见 2.1），修复后才拿到以上数据。

### 1.5 其它功能验证

| 检查 | 结果 |
|---|---|
| `pnpm typecheck` | 通过 |
| `pnpm test` | **106 tests / 16 files 全部通过**（含真实 MP3/FLAC/OGG/M4A 夹具回归） |
| `vite build`（渲染 + 主进程 + preload） | 通过 |
| 10k 库文件夹树 `folders:getTree` | 26 ms，41 个节点，结构正确 |
| 10k 库搜索 `samples:search("loop")` | 11 ms，命中 10 000，返回 50 条 |
| 300 库波形产物 | 600 个文件（200 点 `.wf` + 2000 点 `.peak`），与 300 行一一对应 |
| FTS 索引 | 10k/300 库 `samples_fts` 行数与 samples 一致 |
| 就地修改文件后重扫 | `updated=1`，元数据刷新（duration 1 s → 8 s，bpm → 120.1，key → Amin） |
| 启动不再自动 `pip install` | 日志：`Automatic pip install is disabled by default...` + `[Sidecar] Skipped`，无 Traceback |

---

## 2. 发现的 Bug（按严重级别，均已修复并验证）

### P0-1 生产构建主进程启动即崩溃（致命）
- 现象：`vite build` 后启动 `electron .` 直接抛
  `TypeError: Cannot set properties of undefined (setting 'maxSize')`，
  并伴随 `electron-log/renderer is loaded in the main process`。
- 根因：`vite-plugin-electron` 的主进程构建没有 external `electron-log`，Vite 按 `browser` 字段解析到了 renderer 入口并打进 `dist-electron/index-*.js`；`log.transports.file` 在 renderer 版里不存在。
- 修复：`vite.config.ts` 在 `electron({ main: { vite: { build: { rollupOptions: { external: [...] } } } } })` 中排除 `better-sqlite3 / essentia.js / electron-log / electron-updater`（只写在根 `build` 里对主进程无效）。
- 验证：重新构建后应用正常启动并完成建库、加载 essentia、渲染主界面。

### P0-2 频谱特征/自动标签对全部导入永久失效
- 现象：导入 300 个 WAV 后 `feature_vector`、`tags` 全为 `NULL`（0/300），相似度搜索、自动标签、特征雷达全部无数据。
- 根因：`audioFeatureExtractor.ts` 调用 `Meyda.extract({ sampleRate, bufferSize, features: [...] }, frame)`，而项目安装的是 meyda 5.6.3，其签名是 `extract(featureArray, signal)`；实际抛 `feature.reduce is not a function`，被外层 `try/catch` 静默吞掉返回 `null`。
- 修复：改为传入特征名数组。Node 直接复现确认修复后返回 `{ spectralCentroid, rms, ... }`。

### P0-3 导入进度超过 100%，且每文件广播 2 次 IPC
- 根因：`processMetadataBatch` 解析阶段已把 `current` 推到 `total`，随后逐文件处理阶段再 `current++`，每个 100 文件批次会超出 100；同时 `parsing` 与 `classifying` 各广播一次/文件。
- 修复：引入累计已处理计数 `metadataJobProcessed`，`current` 严格 ≤ `total`；进度事件按批合并。300 文件实测事件数 **600 → 3**。

### P1-1 损坏文件永远停留在 `duration=0 / is_corrupted=0`
- 根因：`parseMetadataParallel` 只把 `metadata.duration > 0` 的条目放进结果 Map，解析失败/损坏文件直接消失，后续循环既不会更新也不会标记 `isCorrupted`。
- 修复：保留 0 时长条目；Rust 路径直接按 `corrupted` 落库。验证 `corrupt.wav` → `is_corrupted=1`。

### P1-2 就地修改文件后元数据永久陈旧
- 根因：`doScanFolder` 的 `toUpdate` 只更新 `file_size/file_hash/modified_at` 并按文件名重跑分类，从不重新入队元数据分析；文件内容改了但 duration/BPM/波形/特征不变。
- 修复：`toUpdate` 也加入元数据队列。验证：把 1 秒 440 Hz 文件替换成 8 秒 120 BPM 文件后重扫，`duration 1→8`、`bpm→120.1`、`key→Amaj→Amin`。

### P1-3 Rust 之前：后台分析逐文件串行 + 逐条自动提交 + 整批预读
- 根因：`processMetadataBatch` 每文件 `await` essentia(10s 超时) → 波形(15s 超时) → meyda 特征(15s 超时) → 单独 `db.update`（自动提交）；开头 `preloadFiles` 把整批 100 个文件读进 500 MB LRU 缓存，大 WAV 会反复逐出/重读。
- 修复：Rust 一次进程调用并行分析整批 + 单事务批量 UPDATE（200/批）+ 16 并发写波形文件；JS 路径保留为回退。

### P1-4 文件夹树 O(n²) 且每次 IPC 全量重建
- 根因：`ipcFolders.ts` 的 `GET_FOLDER_TREE` 对每个节点遍历全部路径前缀匹配，每次调用都从 `SELECT file_path FROM samples` 重建。
- 修复：改写为 `Map` 建节点 + 父路径直接挂载的 O(n) 构建；10k 库实测 26 ms。

### P1-5 搜索/目录筛选在大库上会撞 SQLite 变量上限
- 根因：FTS 命中后把所有 rowid 拉回 JS 再 `inArray(samples.id, ids)`；文件夹筛选先 `SELECT id ... LIKE` 全表再 `inArray`。宽泛关键词（如 `loop` 命中 10k/100k）会产生数万参数。
- 修复：改为 `samples.id IN (SELECT rowid FROM samples_fts WHERE MATCH ?)` 子查询与 `REPLACE(file_path,'\\','/') LIKE ?` 直接条件；10k 库 `loop` 搜索 5–11 ms。

### P1-6 每次启动自动 `pip install` 数 GB 依赖 + 反复拉起崩溃的 sidecar
- 证据：全新 userData 启动 5 秒后日志开始 `pip install -r apps/analyzer/requirements.txt`，下载 torch/torchaudio/transformers，失败后 `dependenciesInstalled=false`，下次启动重试；sidecar 在依赖缺失时仍被启动，日志出现 `Traceback` 并退出。
- 修复：默认只检测不安装；显式 `SAMPLERHUB_AUTO_INSTALL_PYTHON=1`（或状态文件 `autoInstallApproved`）才自动 pip；依赖未安装时不再启动 sidecar。验证：日志输出禁用说明与 `[Sidecar] Skipped`，无 pip 子进程、无 Traceback。

### P1-7 自动更新发布者配置错误
- `electron-builder.json` 的 `publish.owner = "jimmma"`，实际仓库属主是 `Marshall-Jimmy`，`electron-updater` 会请求错误仓库。已改为 `Marshall-Jimmy`（未实际触发更新验证）。

### P2 其它修复
- `local-audio://` 协议：每次音频 Range 请求都查 `watched_folders` 并对每个目录 `realpath`；加 5 秒白名单缓存 (`getAllowedAudioRoots`)。
- `scanFileSystem.ts`：`libraryPathKey` 的 `toLocaleLowerCase('en-US')` 改为 `toLowerCase()`，绝对路径不再走 `path.resolve()`（cwd 查询）→ 10k 温重扫基准 742 ms → 420 ms。
- `.github/workflows/ci.yml`、`build.yml` 增加 `cargo build --release` 步骤（否则 `extraResources` 复制 Rust 二进制会失败、Rust 测试会被跳过）；`.gitignore` 忽略 `rust-core/target/`。

---

## 3. Rust 侧改造设计（`rust-core/`）

```
rust-core/
  Cargo.toml            serde / serde_json / rayon / md5 / lofty / symphonia
  src/main.rs           CLI: scan | analyze | version
  src/scan.rs           并行目录遍历 + stat + MD5(`${path}:${size}:${mtimeMs}`)
  src/wav.rs            WAV 直读解码（8/16/24/32-bit PCM、32/64-bit float、EXTENSIBLE）
  src/decode.rs         symphonia 解码 MP3/FLAC/OGG/AAC/MP4/AIFF
  src/dsp.rs            radix-2 FFT、Hann 窗、幅度谱
  src/analyze.rs        lofty 元数据 + 波形 200 点 + 峰值 2000 点 + 12 维特征
                        + BPM（谱通量起音包络 + 自相关 + 抛物线细化）
                        + 调性（Chromagram + Krumhansl 大小调模板）
  README.md
```

- **调用契约**：短生命周期 CLI，JSON stdin → JSON stdout；`scan` 输出 `{path,name,size,modifiedAtMs,hash}`；`analyze` 一次吃 100 个文件，输出元数据 + 波形 + 展平峰值数组 + 特征向量 + tagBpm/tagKey + 分析 bpm/key + corrupted。
- **主进程桥接** `electron/main/services/rustCore.ts`：路径解析（env → 打包 resources → 开发 `rust-core/target/release` → cwd）、超时（scan 120s / analyze 240s）、`AbortSignal` 取消、stdin 写入、输出大小上限；任何失败/缺失返回 `null` 并回退 JS。
- **扫描接入** `scanFileSystem.collectSupportedFiles()`：优先 Rust；带 `onConcurrencyChange` 诊断回调调用者走 JS 池（保持既有并发测试语义）。
- **分析接入** `fileScanner.processMetadataBatch()`：非 MIDI 批次优先 Rust；MIDI 批次或 Rust 失败回退旧 JS 管线。最终 BPM/Key 优先级保持原语义：标签元数据 → 文件名解析 → 音频分析结果。
- **打包**：`electron-builder.json` `extraResources` 复制 `rust-core/target/release/samplerhub-core*` 到 `resources/`。
- **回退开关**：`SAMPLERHUB_DISABLE_RUST=1`；`SAMPLERHUB_RUST_CORE` 可指定二进制路径。
- 发布二进制大小：约 **2.6 MB**（`lto = fat`、`panic = abort`、`strip = true`）。

### 基准可复现命令

```bash
pnpm rust:build
node scripts/bench/gen-fixtures.mjs <outDir> 300 2      # 300 × 2s WAV
node scripts/bench/gen-fixtures.mjs <outDir> 10000 0.05 # 10k 短 WAV
node scripts/bench/electron-bench.mjs --label baseline --fresh --fixture <outDir> --checks
SAMPLERHUB_DISABLE_RUST=1 node scripts/bench/electron-bench.mjs --label js-only --fresh --fixture <outDir>
pnpm exec vitest bench test/benchmarks/scanFileSystem.bench.ts --run
pnpm exec vitest run test/main/rustCore.test.ts
```

---

## 4. 仍存在的设计缺陷与建议（本次未改动或仅缓解）

| 优先级 | 问题 | 位置 / 证据 | 建议 |
|---|---|---|---|
| 高 | 导入完成后无条件触发文本 Embedding：动态加载 63.8 MB 主进程 chunk（onnxruntime+transformers），首次还会下载 ~50 MB 模型并全量推理，造成导入后 CPU/内存/网络尖峰 | `fileScanner.ts generateEmbeddingsInBackground`；`dist-electron/textEmbeddingSearch-*.js` 63.8 MB | 改为 idle 调度 + 仅对增量样本；放 utilityProcess/worker；模型已缓存才自动运行 |
| 高 | Python AI 依赖体积巨大且与 Python 3.13 兼容性差：`numpy>=1.24.0` 在 3.13 解析到 `numpy-1.26.4.tar.gz` 源码构建（缺 wheel），`pip install --user` 无超时/重试/进度取消 | `apps/analyzer/requirements.txt`；启动日志 | 固定 Python 3.11/3.12 + 锁版本 wheel，或 uv/内置便携运行时；在设置里显式开关 |
| 中 | FTS 每次队列结束全量 `INSERT INTO samples_fts VALUES('rebuild')`，O(全库)；增量导入 100 个文件也要重建 10 万行 | `database.ts rebuildFtsIndex` | 增量维护（新增/更新/删除对应 rowid 的触发器或批量 upsert）；或超过阈值才 rebuild |
| 中 | `AudioFileCache.touch()` 用 `indexOf/splice` O(n)；内存占用 >80% 时**每次 get** 都逐出 30% 缓存，造成抖动 | `fileIOService.ts` | 用 `Map` 迭代顺序做 O(1) LRU；高/低水位滞回（如 85% 触发、清到 70%） |
| 中 | 主窗口 `webPreferences` 未显式 `contextIsolation/sandbox/nodeIntegration`（工具窗口有），依赖 Electron 默认值 | `electron/main/index.ts createWindow` | 与工具窗口保持一致显式声明，避免未来默认值变化 |
| 中 | 删除文件只删 `samples` 行，不清理 `.wf/.peak` 波形文件；纯删除不重建 FTS，长库后 FTS 膨胀 | `fileWatcher.ts handleFileRemove` | 删除时清理波形缓存文件并按需刷新 FTS |
| 低 | 导入进度/波形写入仍经过主进程单线程事件循环；波形文件 3 个/样本（.wf/.peak 分开写入）可合并成单文件 | `fileScanner.ts` | 单文件包含 header+waveform+peaks；或由 Rust 直接写盘 |
| 低 | `GET_FOLDER_TREE` 仍每次全表读取路径并重建（现已 O(n) + 26 ms/10k） | `ipcFolders.ts` | 可加样本变更版本号缓存结果，渲染端按需刷新 |
| 低 | README 写 Electron 31，实际 `electron ^44.0.0` | `README.md` / `package.json` | 文档同步 |

---

## 5. 诚实标注：未覆盖 / 风险

1. **非 WAV 格式未用真实样本验证**：本机无 `ffmpeg`，也没有现成 MP3/FLAC/OGG 素材；`symphonia` 解码与 `lofty` 标签路径已编译并通过类型/逻辑检查，但仅 WAV 做了端到端数值验证（PCM 16/24-bit、单/双声道、损坏文件）。建议用真实 MP3/FLAC 回归一次并比对 `music-metadata` 结果。
2. **BPM/调性为自研 DSP**：合成 120 BPM/Amin 夹具结果正确（120.1 / Amin），但未在真实采样库上与 Essentia/CLAP 做大规模一致性评估；原始 essentia 路径在 300 个夹具上全部返回 null（日志 `BPM=null, Key=null, Confidence=0`），是否为其调用参数问题未深挖（essentia WASM 在 Node 外单独跑脚本无法加载，需 Electron 环境）。
3. **安装包未实际产出**：只验证了 `vite build` 与 `extraResources` 配置，没有在本机跑完整的 `electron-builder` NSIS 打包（需要下载签名/打包工具链）；`pnpm build` 前需先 `pnpm rust:build`（CI 已加步骤）。
4. **benchmark harness 会预写 `python-setup-status.json`** 来跳过自动 pip 干扰测量；Python 自动安装行为单独用 `--allow-python-setup` 验证过。


---

## 6. 第二轮：继续修复（后端收尾 + 前端逻辑）

在完成 Rust 加速后继续把剩余设计缺陷与前端逻辑问题逐项修掉，并用同一套 CDP 端到端测试回归。

### 6.1 端到端回归结果（最终冒烟）

| 检查 | 结果 |
|---|---|
| 300 个 WAV 首次导入（含后台分析） | 扫描 90–218 ms，后台分析完成 **1.19–1.38 s** |
| 渲染进程错误（`Runtime.exceptionThrown` / `console.error`） | **0 条**（修复前捕获到大量 `TypeError: ge.map is not a function`） |
| 界面实际渲染 | `hasSampleRows: true`、`errorBoundary: false`，中文界面正常显示“300 个采样”与列表行 |
| 最近播放去重（同一采样连续播放 2 次） | 最近列表仅 **1** 条 |
| 删除带关联数据的采样 | `success: true`，总数 300 → 299；波形缓存文件删除前存在、删除后不存在；最近播放不再包含该样本 |
| 10k 库文件夹树 / 搜索 | 8–13 ms / 8–10 ms（41 节点 / 10 000 命中） |
| `pnpm typecheck` / `pnpm test` | 通过 / **101 通过（15 文件）** |

### 6.2 本轮修复的 Bug（前后端）

#### 前端逻辑（全部为实际运行复现）

1. **[P0] 列表/详情一旦有推断标签就整页崩溃**：`sample.tags?.map(...)` 假定 `tags` 是 `Tag[]`，但后端 `sampleListFields` 返回的 `tags` 是逗号分隔字符串（“smooth,sustained,...”），触发 `TypeError: ge.map is not a function` 并被 `ErrorBoundary` 接管。第一轮修好 meyda 后标签开始有值，这个隐藏崩溃立即暴露。
   - 修复：后端 `sampleListFields` 改为返回 `inferredTags`（字符串）+ `tags`（`json_group_array` 子查询得到的 `Tag[]`）+ `category`（JSON 子查询对象）；新增 `src/utils/sampleFields.ts` 对列表/原始行两种形状做归一化（`normalizeSampleTags` / `getInferredTags` / `normalizeSampleCategory`），`LibraryPage`、`SampleDetailPanel`、`GridSampleCard`、`WaveformSampleRow`、`SimilarityRadar` 全部改走助手。
2. **分类名永远显示 unknown / Uncategorized**：列表字段里根本没有 `category`（`Sample` 类型却声明必须有）。随上一条的子查询一并修复，行、网格、详情、相似度雷达都能显示真实分类。
3. **推断标签区块永远不显示**：详情面板读取 `sample.inferredTags`，后端从未返回该字段。已由 `inferredTags` 别名修复。
4. **播放列表里点播放无反应 / 队列错误**：`handlePlay`/`handleSeek` 在 `samples`（当前搜索结果）里查找样本，而播放列表视图渲染的是 `displaySamples`（playlistSamples）；样本不在当前搜索结果中时直接 `return`，能播时队列也错成搜索结果。已改为统一使用 `displaySamples`。
5. **列表键盘操作全部双触发**：列表容器 `onKeyDown` 与 window 全局快捷键同时处理 ArrowUp/Down、Enter 等 → 按一下方向键跳两行，Enter 把同一采样播放两次（重复 `recordPlay`/`addRecent`）。已在列表处理器中对已处理按键 `preventDefault + stopPropagation`。
6. **键盘 Delete 删除失效 + 右键菜单“删除”空实现**：`handleBatchDelete` 闭包捕获旧 `selectedIds`，“先 toggleSelect 再 setTimeout 调用”拿到空集合；右键菜单删除回调是 `() => {}`。已改为从 store 读取最新选择并支持显式 ids 传入，两处入口都真正弹出确认框并执行删除；删除后刷新 samples/folderTree/categories/tags。
7. **最近播放出现重复条目**：`recent:add` 每次播放都 `INSERT` 新行，同一采样可占满 50 条上限。改为同事务 `DELETE + INSERT`（唯一保留最近一条）并原子更新播放计数。
8. **播放结束/预加载切换的播放器状态机问题**：`onend` 只 revoke Blob URL 却保留 `currentHowl`，再次点击同一采样会对已释放 URL 调用 `play()` 无声；`playNext` 提升预加载 Howl 后没有任何 `end/load` 回调，播完 `isPlaying` 永远为 true。已清理结束态、为提升的 Howl 绑定 `end/load` 处理器，并支持重新加载。
9. **进度 state 60fps 全量重渲染**：`useAudioPlayer` 每帧调用 `tick()`，`tick` 每帧 `set()`。改为 A-B 循环仍每帧检测，但进度 state 节流到 50ms（20fps）。同时修正页面初始不可见时 `isVisibleRef` 恒为 true 的问题。
10. **播放列表视图样本计数错误**：副标题用 `totalSamples || displaySamples.length`（搜索结果总数）而不是播放列表长度。已按视图区分。
11. **`library.scanComplete` 文案 key 缺失**：仅 ug.json 有，中文/英文等 10 个语言直接显示原始 key。已补齐 11 种语言的 `scanComplete`、`analyzingLibrary`、`generatingEmbeddings`，并接入后台分析进度展示（新监听 `metadata-job:progress` / `metadata-job:complete`，复用同一条进度条，完成后自动刷新 samples/folderTree/categories/tags，扫描结束不再提前恢复按钮/重复 toast）。
12. **删除样本外键失败（后端但直接决定前端删除功能可用性）**：`files:deleteSamples` 只清 `sample_categories`，样本一旦有 `sample_tags` 或 `recent_samples`（无 ON DELETE CASCADE）就整批抛 `FOREIGN KEY constraint failed`；`files:cleanCorrupted` 与文件监控 `handleFileRemove` 同样直接 `DELETE FROM samples`，失败被 catch 吞掉，**被删除的文件永远留在库里**。新增 `sampleDeletion.ts` 统一事务清理 8 张关联表 + 分块（400/批，避免 SQLite 变量上限）+ 清理 `.wf/.peak` 文件 + 刷新 FTS；`fileWatcher` 纯删除后也刷新 FTS。

#### 后端/性能收尾（对应原第 4 节遗留项）

13. **Embedding 静默下载模型**：模型缓存固定到 `userData/models`，成功加载后写 `all-MiniLM-L6-v2.ready` 标记；后台自动生成仅在标记存在时调度（延迟 3 秒、空闲执行、不再在 `finally` 里无条件触发），首次需要语义搜索时才按需下载。`search` 去掉每行 `Array.from(vec)` 分配，分类过滤支持子分类+多标签，批次写入加事务回滚。
14. **AudioFileCache 抖动**：重写为 `Map` O(1) LRU，内存检测最多 500ms 一次，高水位 85% → 清 30% → 5 秒冷却 + 低水位复位；并发加载同一路径不再重复持有内存。
15. **Python 依赖自动安装**：在默认 opt-in 的基础上增加版本门禁——Python 3.13+ 明确报错并跳过（`laion-clap/torch` 无 3.13 wheel，会退化到 numpy 1.26 源码构建），不再盲目 pip。
16. **主窗口安全边界**：`createWindow` 显式 `contextIsolation: true / nodeIntegration: false / sandbox: true`（与工具窗口一致），并在真实启动中验证 preload + 全部 IPC 正常。
17. **FTS 全量重建（结论修正）**：实测 10k 库 `rebuild` 仅 **11 ms**（300 库 1 ms），当前规模不是瓶颈，因此保留简单可靠的全量重建；同时补齐纯删除 / IPC 删除后的刷新，避免索引残留。若未来单库到 10 万级再改为增量维护。

### 6.3 仍未处理 / 需真实素材验证

- **MP3/FLAC/OGG 真实文件**：本机无 ffmpeg 与素材，symphonia 解码路径仍未做真实文件回读验证；WAV 全链路已验证。
- **Python AI sidecar 本身**：laion-clap/PANNs/torch 依赖仍未安装（需 Python 3.9–3.12 + 数 GB 下载），CLAP 语义搜索未实测；当前默认不自动安装，缺失时跳过启动。
- **打包安装包**：仍未实际执行 electron-builder NSIS 打包（仅验证 vite build + CI/extraResources 配置）。


---

## 7. 第三轮：真实压缩格式验证（MP3 / FLAC / OGG / M4A / AIFF）

用 npm 安装的便携 ffmpeg（`@ffmpeg-installer/win32-x64`，仅用于本地生成素材，不进入仓库）把 8 秒 120 BPM / A 小调鼓点循环与 1 秒立体声 24-bit 440 Hz 素材编码成 21 个真实文件，覆盖 CBR/VBR MP3、48 kHz 立体声带标签 MP3、FLAC（16/24-bit 立体声）、OGG Vorbis、AAC/M4A、AIFF、8/16/24-bit PCM 与 float32 WAV，以及截断/伪造/空文件。

### 7.1 验证过程中发现并修复的问题

1. **48 kHz 文件调性识别错误（A min → C# min）**：`estimate_key` 用 4096 点 FFT 做 chroma，48 kHz 下频点间隔 11.7 Hz，C4(261.6 Hz) 落在频点之间并向相邻半音泄漏。改为 4096 采样窗 + 16384 点零填充 FFT 后，44.1k / 48k 全部稳定识别为 `Amin`（立体声 440 Hz 为 `Amaj`）。
2. **截断的 MP3 未被标记损坏**：2048 字节的截断 MP3 因头部元数据可读，lofty 仍报告 8.046 s，旧逻辑判为正常。现在当解码得到的 PCM 时长不足声明时长 25% 时标记 `corrupted=true`（保留已读元数据），应用入库 `is_corrupted=1`。
3. **搜索未命中会卡 30 秒**：混合格式库首次搜索（如 `loop` 在 17 个 beat 文件中无 FTS 命中）耗时 **30 807 ms**。根因是搜索 fallback 无条件 `await analyzerSidecar.start()`，sidecar 的 `findPython` 又忽略了依赖校验，拉起必然 `ImportError` 的 Python 进程并空等 `_waitForStartup` 30 秒。修复：搜索只使用已就绪的 sidecar（不主动拉起）、`findPython` 只信任 `pythonSetup` 校验通过的 Python、子进程提前退出时立即失败。同一搜索实测 **30 807 ms → 245 ms**。
4. **标签调性写法未归一化**：ID3 `TKEY=Am` / Vorbis `INITIALKEY=Am` 直接存成 `Am`，与文件名/分析路径的 `Amin` 不一致。新增 `normalizeKeyName`（`Am → Amin`、`C → Cmaj`、`F#m → F#min`、`Bb → Bbmaj`），Rust 路径与 JS 回退路径统一应用；`tagged_beat.mp3/flac/ogg` 入库后 key 均为 `Amin`。

### 7.2 21 个真实文件的 Rust 分析结果

| 文件 | 结果 |
|---|---|
| beat_cbr192.mp3 / beat_vbr.mp3 | ok，8.046 s，192000 / 49000 bps，bpm 120.1 / 120.2，key Amin |
| tagged_beat.mp3（48 kHz 立体声 128k） | ok，8.04 s，48000 Hz，2ch，tagBpm 120，tagKey Am → 归一化 Amin，bpm 119.8，key Amin |
| beat.flac / tagged_beat.flac（16/24-bit） | ok，8.000 s，190 kbps，tagBpm/tagKey 正确（120/Am、118/Cmaj），bpm 120.1，key Amin |
| beat.ogg / tagged_beat.ogg | ok，8.000 s，96000 bps，tagBpm 120，tagKey Am，bpm 120.1，key Amin |
| beat.m4a / stereo24.mp3 / stereo24.flac / stereo24.aiff | 全部 ok，时长/采样率/声道/码率正确，立体声 440 Hz → Amaj（m4a 经 ffmpeg 写入时本身未携带 BPM/KEY 标签，故 tag 为空） |
| beat.aiff / beat16.wav / beat24.wav / beat_f32.wav / beat_u8.wav | 全部 ok，8.000 s，bitrate 分别为 706k / 705600 / 1058400 / 1411200 / 352800，bpm 120.1，key Amin |
| empty.mp3 / fake.mp3 / truncated.flac | ok=false，corrupted=true，duration=0 |
| truncated.mp3 | 元数据可读，corrupted=true，不产出波形/特征 |

21 个文件并行分析总耗时约 100–250 ms。

### 7.3 真实应用内混合格式库回归（17 个文件）

- Rust 路径：扫描 185–412 ms，后台分析完成 **495–702 ms**，入库 17 行；13 个可解码文件各生成 `.wf` + `.peak`（26 个文件，与样本一一对应），3 个损坏文件 `is_corrupted=1`，`truncated.mp3` 同样标记损坏且无波形。
- 渲染错误 0 条；删除带最近播放记录的样本成功，波形文件同步清理。
- 禁用 Rust 的纯 JS 回退路径同样能导入全部 17 个文件（元数据来自 music-metadata），无崩溃；非 WAV 的波形/特征/调性在该路径下因缺少 ffmpeg 不生成，属预期回退差异。

### 7.4 新增回归测试与夹具

- `test/fixtures/audio/`（约 172 KB）：`beat2s.mp3`、`beat2s_tagged.mp3`（ID3 BPM/TKEY）、`beat2s_tagged.flac`（Vorbis BPM/INITIALKEY）、`beat2s.ogg`、`beat2s.m4a`，全部由真实 ffmpeg 编码。
- `test/main/rustCore.test.ts` 增至 6 个用例：真实压缩格式解码/波形/特征/调性、ID3 与 Vorbis 标签读取、截断与伪造文件损坏标记。
- `test/main/bpmKeyParser.test.ts`：`normalizeKeyName` 用例。
- 总计 **115 tests / 18 files 全部通过**；`pnpm typecheck`、`vite build` 通过。

### 7.5 仍剩余的事项

- Python CLAP/PANNs sidecar 实际推理仍未安装运行（需要 Python 3.9–3.12 + torch 等数 GB 依赖）；现在默认不自动安装、依赖缺失时搜索/启动均不会再拉起崩溃进程或阻塞。
- 完整 electron-builder 安装包（NSIS）未在本机实际产出。


---

## 8. 第四轮：Splice 在线采样渠道、协议强制门禁与 GSAP 动效

### 8.1 Splice 渠道接入与协议强制同意

- 接入来源：本机 ServerHub 上运行的 Splice 检索代理 `https://splice.mahui.site`（源码参考 `ServerHub/apps/splice-web/src/main.py`，`POST /api/search`、`/api/audio/{id}` 试听、`/api/download/{id}` 下载、`/api/waveform/{id}` 波形）。渠道默认标注 `128 kbps preview · 仅限个人试听/评估`。
- 渠道常量与协议定义：`shared/constants/onlineChannels.ts`（协议版本 `2026-12-23-v1`）。
- 持久化与版本化同意：`electron/main/services/onlineChannelAgreements.ts`，保存在 userData 的 `channel-agreements.json`；协议版本过期需重新同意。
- 主进程强制门禁（不依赖前端隐藏）：
  - `online:search`（source 为 splice）→ 拒绝返回 `AGREEMENT_REQUIRED`；
  - `online:cachePreview`（source 为 splice 或 URL 属于 splice 代理域名）→ 拒绝；
  - `online:download`（source 为 splice 或 URL 属于 splice 代理域名）→ 拒绝；
  - `online:spliceWaveform` → 拒绝。
- UI 门禁：未同意时 Splice 标签带「需同意协议」徽标，内容区展示锁定面板（Splice 渠道已锁定 + 阅读并同意协议按钮）；协议弹窗采用玻璃拟态 + 3D 透视入场、条款分区、勾选确认后按钮才由 `locked` 变为 `ready`，未勾选点击会抖动并给出提示；支持撤销同意，撤销后后端立即重新拒绝、前端回到锁定态。
- 11 种语言文案补齐（`onlineSample.*`）。

### 8.2 在线面板体验与真实链路测试中发现并修复的问题

- 防抖输入（420ms）、BPM 输入防抖（480ms）、请求代次与来源切换竞态保护、分页/无限滚动、封面与波形批量懒加载（LRU 上限 400 条波形）、试听音量淡入淡出、切歌/停止淡出。
- **无限滚动与第 1 页搜索互斥 bug 修复**：原 `runSearch` 对翻页（`pageNum > 1`）请求也自增 `requestSeqRef.current`，导致哨兵元素在余量内自动翻页时，把刚发出的第 1 页新查询判为过期响应丢弃。现改为只有第 1 页搜索递增代次号，翻页只读取当前代次号；`loadingRef` 只标记第 1 页加载。
- **紧凑窗口高度下在线入口消失修复**：窗口高度 < 720px 进入 Sidebar compact 模式时，原先「快捷导航」（收藏/最近/MIDI/在线采样）被整体隐藏，导致非折叠侧栏下无法进入在线采样。现改为紧凑模式下显示横向图标条（带 Tooltip），所有入口始终可达。
- **试听自定义协议播放失败修复**：原 `online-preview://` 缺少 `stream: true` 权限、未返回 `Access-Control-Allow-Origin`、未处理 `Range` 请求，且缓存 key 含斜杠容易被 URL 规范化改写，导致 `<audio>` 报 MEDIA_ERR_SRC_NOT_SUPPORTED (code 4)。现改为：
  - scheme 权限增加 `stream: true`；
  - 缓存 key 改为 URL 的 SHA-256 十六进制 token（`online-preview://cache/<token>`）；
  - `protocol.handle` 支持完整 HTTP Range（206/416）、Content-Range、Content-Length 与 CORS 头；
  - Referer 按目标域名生成（不再写死 Pixabay），预览下载带 30s 超时，原文件下载带 90s 超时。
- **上游慢查询与 HTML 504 适配**：
  - 上游服务端 `GQL_LOCK` 串行化查询、GraphQL 超时约 30s，前置反向代理在 31–36s 慢请求时会返回 HTML 504 页面（非 JSON）。
  - `searchSplice` 客户端超时设为 40s（大于上游 30s，便于拿到服务端真实错误信息），对超时 / 502 / 503 / 504 / HTML 非 JSON 响应自动静默重试（最多 3 次尝试，退避 800ms/1600ms）。
  - 增加 60s 搜索内存缓存（上限 120 条，协议门禁在 IPC 层先校验，不会绕过门禁）。
  - Splice 上游 `SORTS` 只支持 `relevance / popularity / random`，且空查询 `popularity` 极易触发上游超时：前端排序下拉移除不被支持的 `recency`，客户端默认固定使用 `relevance`（`searchSplice` 内同样对非法 sort 强制收敛到 `relevance`）。

### 8.3 GSAP 全局动效

- 依赖新增 `gsap`，统一封装 `src/utils/motion.ts`（`motionEnabled()` 尊重系统 `prefers-reduced-motion`、`MOTION_EASE` 缓动约定、`fadeAudioVolume` 音量淡入淡出、`shake` 抖动反馈、GSAP context 自动清理避免内存泄漏与卸载残留）。
- 已接入区域：
  - Layout 背景氛围光晕动效；
  - Toolbar 均衡器律动条；
  - CategoryTree 激活指示与节点切换（含普通节点与收藏节点）；
  - LibraryPage 列表/网格卡片错峰入场；
  - PlayerBar 播放状态动效；
  - SampleDetailPanel 详情面板入场；
  - OnlineSampleBrowser 顶部控件入场、结果卡片错峰 `y/opacity/scale` 入场、播放波形进度点亮；
  - ChannelAgreementModal 背景淡入 + 卡片 3D 翻升入场 + 条款分区与底部按钮错峰入场。

### 8.4 真实 Electron 端到端验证（CDP，独立 userData）

脚本：`scripts/bench/electron-online-check.mjs`（真实走完引导页 → 设置开关开启在线采样 → 侧边栏进入在线采样 → 未同意拦截 → 弹窗勾选同意 → 搜索/波形/试听/打字防抖搜索/下载入库/重扫 → 撤销协议再次锁定）。

最终结果（`label=splice-e2e-v3`，全流程墙钟耗时 **22.85 s**，**rendererErrors = 0**）：
- 未同意时：search / cachePreview / spliceWaveform / download 四类后端 IPC **全部返回 `success: false, code: 'AGREEMENT_REQUIRED'`**。
- 锁定面板正常显示；协议弹窗未勾选时按钮为 `locked`，点击不关闭且显示提示；勾选后按钮为 `ready`，同意后弹窗关闭、`channel-agreements.json` 落盘持久化。
- 同意后自动检索加载 **30 张卡片**（带包名、ONE-SHOT/LOOP、时长、标签、封面、迷你波形），总记录约 353 万。
- 试听：点击卡片播放 → 成功进入 `data-playing=true`（实测进度 0.7s / 15.4s，波形进度条点亮），再次点击停止并淡出正常停止。
- 防抖搜索：输入 `amen break` → 首条变为 `TS_BD_136_amen_break_OG.wav`（136 BPM LOOP，14.2s），总数更新为 30,902。
- 下载：下载上述采样到监视文件夹 → `TS_BD_136_amen_break_OG.mp3`（226,533 字节）落盘 → 自动重扫入库，库内样本数 = 1。
- 撤销协议：调用 revoke 后切换标签，UI 重新显示锁定面板，后端 search 再次拒绝（`AGREEMENT_REQUIRED`）。
- 截图证据：`.testdata/screens/splice-e2e-v3-{locked,agreement,results,playing}.png`。

### 8.5 验证汇总与已知边界

- `corepack pnpm typecheck`：通过。
- `corepack pnpm test`：**111 tests / 17 files 全部通过**（含 `test/main/onlineChannelAgreements.test.ts` 5 个用例：持久化、版本过期、撤销等）。
- `corepack pnpm exec vite build`：通过（渲染层与主进程产物均重建）。
- 已知边界说明：
  - Splice 渠道提供的是 128 kbps 有损试听 MP3（非无损 WAV、不含工程文件），来自第三方代理 `splice.mahui.site`，与 Splice 官方无授权或背书关系；协议文本与渠道角标已明确提示用户仅用于个人试听与选购评估，用户需自行遵守来源网站服务条款与版权法规。
  - 本机默认 Python 缺少 fastapi 依赖，语义检索 sidecar 按预期优雅禁用（日志提示 Analyzer sidecar not available），不影响在线渠道或常规检索功能。
  - 上游 `popularity`（热度）排序在 Splice 侧本身很慢（实测空查询 30s 超时），UI 保留该选项但默认使用响应更快的 `相关度`。


---

## 9. 第五轮：改接 Splicerr 原生直连渠道（替换 splice.mahui.site 中转）+ 演示宣传视频

### 9.1 为什么此前是 128k 有损 MP3 且偶发超时，以及现在的直连架构

- 第四轮走的是本地 ServerHub 上的 `https://splice.mahui.site`（`splice-web` Python 中转服务）：
  - 检索经过服务端全局 `GQL_LOCK` 串行锁和前置反代，上游慢查询约 31–36s 时返回 HTML 504 页；`/api/download` 也直接返回 128 kbps 预览 MP3。
- 第五轮改为 **Splicerr（`Robert-K/splicerr`，MIT，tag app-v1.2.0 源码在本机 `ServerHub/output/splicerr-re/src`）原版协议链路 1:1 移植**（`electron/main/services/splicerrChannel.ts`）：
  - **直连检索**：主进程直接 `POST https://surfaces-graphql.splice.com/graphql`，头 `Origin/Referer: https://splice.com`，**请求体不带顶层 `operationName`**（模板从 Splicerr `src/lib/splice/api.ts` 逐字提取生成 `splicerrGraphql.ts`）。无需账号、Cookie、Token、API Key，不经过任何中转站。
  - **原生筛选能力全量支持**：8 种排序（`relevance/popularity/random/recency/name/duration/key/bpm`）、`ASC/DESC` 升降序切换（对应排序下显示切换按钮）、`random_seed` 随机种子与一键重摇、Loop/One-shot、根音 + 大小调（`key` + `chord_type`，37 个选项）、BPM 区间、`tag_summary` 聚合标签胶囊筛选（传 `tag_ids` UUID 数组）、`SoundsSearchAutocomplete` 搜索自动补全下拉（220ms 防抖 + 键盘上下/回车/点击选择）。
  - **去扰算法 1:1 移植**：`preview_mp3` S3 容器 28 字节头（`"sp"` + LE dataSize + 18 字节 XOR 块），对 `[0, dataSize)` 与 `[2*dataSize, 3*dataSize)` 两段循环异或（第二段密钥索引从 0 重置）。
  - **试听**：去扰后直接得到标准 MP3（Splicerr 客户端同样直接播放去扰 MP3），送入 `online-preview://` 播放（保留上一轮 `stream: true` + Range 206 支持），并做内存 LRU 缓存（最多 60 个），后续下载直接复用同一份去扰结果。
  - **导出 16-bit WAV（与 Splicerr `saveSample` + `export.rs` 一致）**：去扰 MP3 → Rust `samplerhub-core mp3-wav` 子命令（新增 `rust-core/src/mp3_wav.rs`，零新增 crate 依赖）用 symphonia 解码（关闭 gapless 自动裁剪）→ 裁掉编码延迟 1105 采样（576 LAME + 529 解码）→ **仅 Loop** 按 `exact_length_ms` 规则对齐整拍 BPM（`duration_ms` 与最近整数拍差值在 `[0,1)ms` 内则取整拍，否则取 `duration_ms + 1.0ms`）→ 手写标准 RIFF/WAVE 头编码 **16-bit 立体声/单声道 PCM**。保存到下载目录下的 `<包名>/<文件名>.wav`（重名文件按 Splicerr 规则直接复用），随后 `doScan` 自动重扫入库。Rust 不可用时回退保存去扰 MP3。
  - **波形**：`waveform` 文件直接从 S3 拉取，自动识别 gzip（魔数 `1f 8b`）/ zlib（`0x78`）/ 原始 JSON 解压（Node `zlib`），按 Splicerr `waveform.svelte` 的峰值算法降采样到 256 点并归一化，LRU 缓存 600 条。
  - 播放器内文件名与调性展示对齐 Splicerr：`item.key`（小写如 `c#`）+ `chord_type` 格式化为 `C# min` / `D maj`。
- 协议门禁保持主进程强制（版本升至 `2026-12-23-v2`，条款如实说明直连域名、预览源音质与 16-bit PCM 封装关系、S3 签名 6 小时时效）：
  - `online:search`、`online:cachePreview`、`online:download`、`online:spliceWaveform` 以及新增的 `online:spliceAutocomplete` 全部先校验 `hasAcceptedChannelAgreement('splice')`；
  - 对 `splice-direct://...` 内部资源 URL，即使调用方**故意不传 `source` 参数**也强制按 Splice 渠道拦截（防绕过）；
  - 下载目录仍沿用 watched folder / dialog approved 白名单与 realpath 防穿越检查。

### 9.2 直连 vs 中转实测对比

| 操作 | 旧中转 `splice.mahui.site` | 新 Splicerr 直连 | 提升 |
|---|---|---|---|
| 首次空查询检索出卡片 | 偶发 >30s（反代 HTML 504 后重试才恢复），最快 7s | **1.27 s**（应用内首搜墙钟，含渲染） | 约 5.5–20x 以上，且不再 504 |
| `popularity` 空查询 | 30.9s 504 超时 | **0.456 s**（Node 直连 200 OK） | ~68x |
| `recency` 排序 | 中转层不支持（静默丢弃） | **0.663 s** 原生支持 | 新增原生支持 |
| `key='C#', chord_type='minor'` + BPM 120–130 过滤 | 不支持大小调过滤 | **0.650 s**，精确返回 4,793 条 | 新增原生支持 |
| 标签 UUID 过滤 | 中转按字符串标签 | **0.709 s**，精确过滤 | 原生 `tag_ids` |
| 搜索自动补全 `lofi` | 无此功能 | 返回 7 条建议（与 Splicerr 逆向记录逐条一致），界面正常弹出 | 新增 |
| 试听点击到播放中 | 旧中转下载慢时 >15s 失败；修复缓存后可用 | **1.52 s** 进入 `data-playing="true"`（0 渲染错误） | 稳定秒开 |
| 下载导出 | 128 kbps 有损 `.mp3`（226 KB） | **2.81 s** 导出 **16-bit / 44.1kHz / 立体声 WAV**（3.56 MB，时长 **20.21s** 与卡片标注对齐），按包名子目录归档并自动入库 | 格式升级 + 时长对齐 |

### 9.3 验证与测试

- 新增 `test/main/splicerrChannel.test.ts`（4 个用例）：使用真实抓取的 Splice 混淆预览容器夹具（`test/fixtures/splice-preview-scrambled.bin`），验证我们 TS 去扰输出与 Splicerr 实测去扰产物的 **SHA-256 完全一致**（`8c539b5e...`）；另验证双段 XOR 区间与密钥索引重置边界、`formatKey` 与协议未同意拒绝。
- `corepack pnpm typecheck` 通过；`corepack pnpm test` **115 tests / 18 files 全部通过**；`vite build` 通过。
- 真实 Electron 端到端脚本：`scripts/bench/electron-splicerr-check.mjs`（label `splicerr-e2e-final`，全流程墙钟 **26.9s**，`rendererErrors: []`）全项通过：未同意 5 类门禁（含无 source 的 `splice-direct://` 绕过尝试）全拒 → 弹窗 v2 勾选同意持久化 → 30 卡片 + 8 排序 + 37 调性项 + 16 标签胶囊 + S3 波形渲染 → 文件名升序与标签过滤生效 → `lofi` 自动补全下拉 7 项 → 试听播放与淡出停止 → `amen break` 检索命中 30,902 条 → 16-bit WAV 落盘重扫入库 → 撤销后再次拦截。

### 9.4 演示宣传视频交付

- 文件：`SamplerHub-功能演示宣传.mp4`（位于工作区根目录）。
- 规格：**时长 2 分 08.73 秒**，**1280×720 (16:9)**，**30fps H.264 High (yuv420p)**，**AAC 立体声 44.1kHz 192kbps**，约 10.6 MB，`faststart`。
- 制作方式：真实 Electron 应用实机录制（CDP `Page.startScreencast` 合成器级抓帧平均 53.4fps，按时间轴重采样至 30fps CFR），注入平滑移动的光标与点击涟漪、左下角章节字幕卡（不遮挡右侧详情与右下角 toast）及片头片尾卡片；配乐为程序化合成的 120 BPM 电子律动（Am-F-C-G 进行、侧链压缩、贝斯与琶音），并将软件中实际点击播放的采样原声按精确时间戳混入（试听时自动侧链压低背景乐）。
- 内容章节：片头 → Rust 极速内核与多视图切换、现场实测 160 个新文件 **66ms** 增量扫描入库（库内 330→490）→ 毫秒级搜索高亮与 BPM 排序 → 播放器律动、收藏与交互式波形详情面板（点击波形跳转）→ 极光/赛博朋克主题切换 → Splicerr 直连协议锁定面板、v2 协议弹窗勾选、1.3s 直连检索、标签筛选、自动补全、`amen break` Loop 检索、试听点亮波形、下载导出 16-bit WAV（1.03s）并自动入库 → 片尾总结卡片。

### 9.5 边界与责任说明

- Splicerr 公开渠道本身只提供 128 kbps 预览编码（`preview_mp3`），**没有母带无损 WAV、整包下载或订阅权益**。我们导出的 16-bit WAV 是「预览音源去扰 + 去延迟对齐后的无损 PCM 封装」，不提升音源本身的采样信息，协议 v2 中已向用户如实说明。
- 预览 S3 签名链接有效期约 6 小时（模块对超过 5.5 小时的缓存资产提示重新搜索）；若直连偶发触发 Cloudflare `cf-mitigated: challenge`，会自动退避重试并在持续受限时给出明确提示。


---

## 10. 第六轮：去 emoji 全 SVG、试听串音修复、页面比例拖拽定制、2 分钟整宣传片

### 10.1 去掉界面 emoji，全部换成 SVG 图标

- 替换范围（经 Unicode emoji 正则全量扫描确认剩余数为 **0**）：
  - `OnlineSampleBrowser.tsx`：5 个渠道标签图标（`🎛/📷/🔊/🎵/🔔` → 自定义内联 SVG：粉波形条、青光圈、绿声波、紫黑胶、黄铃音），卡片包名旁的 `getSourceBadge` 同步改为返回 SVG ReactNode，锁定面板 `🔒` 改为线性锁 SVG（`stroke="currentColor"`）。
  - `ChannelAgreementModal.tsx`：`heroBadge` 的 `🎛` 改为白色盾牌勾选 SVG，`✕` 改为 AntD `<CloseOutlined />` SVG。
  - `Layout.tsx`：`ErrorBoundary` 的 `⚠️` 与关闭按钮 `✕` 去掉 emoji 化。
  - `LibraryPage.tsx`：空态 `🎵` 改为线性音符 SVG。
  - 顶栏新增「页面比例定制」入口也是纯 SVG 分栏图标；宣传片内注入的字幕徽标也去掉了 `⚡/✓` 等字符，全片零 emoji。
- 图标全部基于 `viewBox="0 0 24 24"` + `currentColor` 矢量路径，清晰、无重复 gradient ID 冲突、适配明暗主题。

### 10.2 修复在线试听与本地播放串音 + 磁盘缓存加速

- 问题：原在线试听使用独立的 `new Audio(previewUrl)`，只停止它自己的 `audioRef`，本地库播放器若正在播放不会暂停，两边会重叠发声。
- 修复：`handlePreview` 开始在线播放前调用 `usePlayerStore.getState()`，若 `isPlaying` 则立即 `pause()` 本地主播放器。
- 体验加速：去扰后的 MP3 现同时落盘持久化缓存到 `userData/online-preview-audio-cache/<sha256(splicerr-mp3:uuid)>.mp3`（5.5 小时时效校验 + MP3 魔数校验 + 自动 LRU 清理，最多保留 180 个文件），二次试听或下载直接读本地缓存，不再重新下载 S3。
- 这份磁盘缓存文件与 `<audio>` 播放的是同一字节内容，也为宣传片的「真原声混音」提供了精确依据。

### 10.3 页面比例与布局自定义（含可拖拽实时预览）

- 新增 `settingsStore` 持久化布局偏好（`LayoutPrefs` / `DEFAULT_LAYOUT_PREFS` / `setLayoutPrefs`（带范围钳制）/ `resetLayoutPrefs`）：
  - `uiScale`（80%–125%，原生 WebContents zoom：新增 `window:setZoomFactor` IPC + preload `setZoomFactor`，Layout `useEffect` 实时应用，所有 px 尺寸原生矢量缩放）；
  - `sidebarWidth`（180–360px，默认 256，`Layout` 侧栏直接读取，去掉 framer-motion 宽度补间，拖动零延迟跟手）；
  - `detailPanelWidth`（240–560px，默认 320；详情面板原本每次打开重置为 320 的本地 state 改为持久化 store，预览拖拽与详情面板自带边缘手柄共用同一数据源）；
  - `listRowHeight`（40–76px，默认 50；`LibraryPage` 列表 `itemSize` 与波形视图 `Math.round(listRowHeight * 1.28)` 读取，`SampleCard` 高度 `height:100%` 随卡片填充）；
  - `playerBarHeight`（56–96px，默认 72；`Layout` 底部 `playerWrapper` 高度绑定 store）；
  - `uiRadius`（2–20px；在 Layout 根节点内联覆盖 `--radius-md/--radius-lg/--radius-sm` CSS 变量，全局卡片/按钮/侧栏圆角联动）。
- 新组件 `src/components/layout/LayoutCustomizerModal.tsx` + `layout-customizer.module.css`：
  - 顶栏新增纯 SVG 入口按钮（`[data-open-layout-customizer]`）；GSAP 入场动效，`prefers-reduced-motion` 兼容。
  - 4 个快速预设（标准默认 / 紧凑高效 / 舒适宽屏 / 大屏高可读）+ 6 个滑块（带数值徽标）。
  - **可拖拽预览画布**：按 1280×800 参考工作区等比缩放绘制微缩界面（侧栏、5 行带迷你波形卡片、详情面板大波形、底部播放栏），提供 4 类拖拽手柄：侧栏右缘（`sidebarWidth`）、详情左缘（`detailPanelWidth`）、首行下缘（`listRowHeight`）、播放栏上缘（`playerBarHeight`）。Pointer 事件 + `window` 级 move/up 监听，拖动时实时写 `settingsStore`，预览与背后真实页面**同帧同步变化**。
  - 支持「取消 / Esc / 点遮罩」回滚到打开时的快照、「保存并应用」持久化、「恢复默认」一键还原（仍可点取消撤销还原）；11 语言文案补齐。
- E2E 实测（`scripts/bench/electron-layout-customizer-check.mjs`，真实 CDP 鼠标 press/move/release）：
  - 预览拖侧栏手柄后 store 256→345，同时真实 `.sidebarWrapper` DOM 宽度 256→345（`syncedLive: true`）；
  - 点击「取消」后 store 与真实 DOM 均回滚到 256（`restored: true`）；
  - 预设「舒适宽屏」保存后，刷新页面依然持久化为侧栏 280 / 播放栏 80（实测 DOM 宽 280、高 80）；
  - 宣传片录制中另验证行高手柄拖动 store 50→76 且真实列表行 DOM 高度 50→76（`realRowBefore: 50, realRowAfter: 76`）；
  - 在线锁定页与协议弹窗 emoji 正则检测结果均为 `[]`，SVG 图标数量与渲染正确，0 渲染错误。

### 10.4 重新制作的演示宣传视频（2 分钟整）

- 文件：`SamplerHub-功能演示宣传.mp4`（覆盖更新到工作区根目录）。
- 规格：**时长 00:02:00.03（整 2 分钟）**，1280×720 (16:9)，30fps H.264，AAC 立体声 192kbps，10.76 MB，`faststart`。
- 针对上一轮问题的修正：
  1. **在线试听原声修正**：去掉了旧版混入本地 `BASS` 低音的错误做法，改为在第 99.02–103.62s 窗口直接混入 `<audio>` 当时正在播放的同一份在线去扰 MP3（`online-preview-audio-cache/8aa6557fca…mp3`，来自样本 `uuid 5a5be9b6…` 的预览流）。已从成片解码第 100.5s 帧验证：画面正是 `TS_BD_136_amen_break_OG.wav` 在线卡片粉色进度条播放状态，声画严格一致。本地试听段同样混入各自点击的本地采样原声。
  2. **全片 0 emoji**：界面与字幕徽标全部纯 SVG/纯文字，实测抽帧确认。
  3. **新增「页面比例与布局定制」段落**（成片约第 57.5–70s）：用 CDP 真实鼠标事件拖动预览侧栏手柄、详情手柄、首行下缘手柄，左侧滑块数值与底部尺寸汇总实时变化，光标与粉色手柄高亮同步。
  4. **精确 120s 时间映射**：用分段线性映射重采样 5695 帧（源片平均 53fps）到精确 3600 帧（120s×30fps），对片头、定制拖拽、协议弹窗给予更充裕的展示时长；配乐按原生 120 BPM 重新合成并对齐映射后的片头/片尾边界，所有点击与试听原声时间戳经同一映射函数对齐。


---

## 11. 第七轮：在线采样进入全局底部播放栏 + 全场景拖入 DAW

### 11.1 在线播放栏显示与控制（统一进 playerStore / Howler 管线）

- 问题：此前在线试听用 `OnlineSampleBrowser` 内部独立的 `new Audio()`，底部 `PlayerBar` 完全不知情（仍显示“准备播放”或上一首本地歌）。
- 修复：`playerStore` 新增 `playExternal({ key, url, fileName, source })` 与状态 `currentOnlineKey / currentOnlineSource`：
  - 与本地播放完全同一套 `currentHowl`（Howler `html5: true`）与 `playGeneration` 防竞态机制：通过主进程 `samples:getAudioBuffer`（已支持 `online-preview://` 缓存字节读取）取字节 → Blob URL → Howl 播放。
  - `pause / resume / stop / seek / setVolume / toggleLoop / setPlaybackRate / tick` 全部原生驱动同一个 Howl，播放栏所有控件无需另写一套状态机即全部生效。
  - 本地 `play` / MIDI 播放 / `playNext` / `stop` 会清空 `currentOnlineKey`，播放本地曲自动接管并卸载在线 Howl，保证不重叠发声。
- `PlayerBar.tsx` 增强：
  - 在线曲目显示粉色「在线」徽标 + 文件名（`data-player-track-name="online"` 与 `data-player-song-name`），顶部 Toolbar 当前歌名同步显示；
  - 波形加载对 `online-preview://` 直接走 `decodeWithWebAudio`（调 `audio:getBuffer` 解码主进程缓存字节），在播放栏画出真实 200 点波形；
  - 上一首/下一首按钮对在线曲目禁用；曲目名与新增 `DragOutlined` 手柄支持直接拖入 DAW。
- `OnlineSampleBrowser` 改为订阅全局播放器状态渲染卡片 `data-playing`、进度点亮与 `0:xx / duration` 文本；切回本地库页面后在线音频在底部播放栏继续播放；在线界面点同一卡片为暂停/恢复切换。

### 11.2 全场景原生拖入 DAW

- 本地原有 `drag:start`（`ipcRenderer.send` 同步消息 → 主进程 `webContents.startDrag`）保持不变，新增启动成功日志用于 E2E 断言。补充详情面板大波形拖拽与「拖到 DAW」按钮明确提示（按住拖动而非点击）。
- **在线拖拽进 DAW**：
  - 新增 `electron/main/services/onlineDragExport.ts`：在 `userData/online-drag-cache` 私有暂存目录中准备真实本地音频文件。Splice 直连走 `exportSpliceDirectSample` 导出 **16-bit WAV**（复用内存/磁盘去扰 MP3 缓存，几十毫秒完成）；其他在线来源优先下载 `downloadUrl` 到暂存区（`.part` 原子写入后 rename，重名复用）。**拖拽暂存文件不触发 `doScan`，不会污染用户的本地库**。显式「下载」按钮仍按原逻辑下载入库。
  - 主进程维护**不可伪造的 token 白名单**（32 位 hex 随机 token → 已校验位于暂存根目录内的真实文件路径），`resolveDragToken` 拒绝任意路径注入。
  - `online:prepareDrag`（`ipcMain.handle`）生成并返回 token；`drag:start-prepared`（`ipcMain.on` 同步消息，preload `ALLOWED_SEND_CHANNELS` 白名单放行）在 `dragstart` 同一同步回合内调用 `event.sender.startDrag({ file, icon })`。
  - 协议门禁：`online:prepareDrag` 和 `prepareOnlineDragFile` 内部双层校验——Splice 未同意（包括只传 `splice-direct://` URL 不传 `source` 的绕过尝试）一律拒绝 `AGREEMENT_REQUIRED`。
  - 渲染层 `src/utils/onlineDrag.ts` 缓存 token 并合并并发请求；通过**悬停 200ms、左键按下、`dragstart` 即时触发、以及搜索后前 8 张卡片并发 3 路后台预取**，确保首次拖动就已就绪。在线卡片整卡（非按钮区域）与新增点阵 SVG 拖拽手柄（`HolderOutlined`）都可直接拖入 DAW，播放栏也有拖拽手柄。

### 11.3 验证结果

- 新增 `test/main/onlineDragExport.test.ts`（3 个用例：非法 token 拒绝、无 `source` 的 Splice URL 未同意拦截、非 Splice 暂存下载与 token 解析白名单范围）。
- `pnpm typecheck` 通过；`pnpm test` **118 tests / 19 files 全部通过**；`vite build` 通过。
- 真实 Electron E2E `scripts/bench/electron-playerbar-drag-check.mjs`（检查主进程 `startDrag` 日志与本地文件内容）全部通过、**0 渲染错误**：
  - 本地 6 类拖拽全部触发主进程 `startDrag`：列表（count=1）、**多选工具栏（count=2）**、网格、波形行、详情大波形、详情按钮，无失败日志；
  - 在线拖拽未同意时 `online:prepareDrag` 返回 `AGREEMENT_REQUIRED`；
  - 在线卡片播放后底部播放栏显示 `Uplifter.wav` + 「在线」标签，播放暂停图标亮起，真实波形画布绘制非空像素 7845 个，进度从 `1.84s` 推进；点播放栏暂停/恢复与在线卡片状态双向同步；**点播放栏波形 seek 从 `3.83s` 跳至 `9.57s`**；切回本地 `Bass` 列表后仍在播放栏继续播放（进度推进到 `11.15s`）；点击本地曲后播放栏干净切为 `local` 模式；
  - 在线卡片拖拽与底部播放栏拖拽手柄均触发主进程 `startDrag(online-prepared)`，导出文件实测为 **RIFF/WAVE 16-bit 立体声**（`NYC BOOM BAP/SO_NYC_kick_buff.wav`）；伪造的无效 token 被主进程拦截拒绝。

### 11.4 文档

- 重写并更新 `README.md`（修正 Electron 44 / TailwindCSS 4 徽标，补全 Rust 加速、在线播放栏、Splicerr 直连与门禁、全场景拖拽进 DAW、布局比例定制、测试脚本与版权边界说明），并将原为模板上游样板文的 `README.zh-CN.md` 替换为对应的中文说明文档；`rust-core/README.md` 补充 `mp3-wav` 子命令说明。


---

## 12. 第八轮：全站视觉与版式重构（Precision Audio 设计系统）+ 库乐队式紧凑步进音序器

### 12.1 设计系统与主题统一

- 默认旗舰主题改为 **Obsidian 黑曜石**（`settingsStore` 默认 `theme: 'obsidian'`；已持久化的老用户主题不受影响）：深墨底 `#0C0D10` / 面板 `#121419` / 抬升 `#181B22`，发丝边框 `rgba(255,255,255,0.055)`，主品牌色 **暖珊瑚朱橙 `#FF5A3C`** + 辅色 **琥珀金 `#FFB547`**。
- 全部组件样式去除硬编码 `#fa4c8c` 粉 / `#22d3ee` 青 / `#6366F1` 紫，统一改用 `var(--brand-primary)`、`var(--brand-soft)`、`var(--brand-border)`、`var(--brand-accent)` 与 `color-mix()`；浅色主题同步修正未播放波形透明度与边框对比度。
- 移除 `Layout` 三块大范围紫/青/粉“极光光团”漂移（改为极淡顶部品牌色环境光，不糊内容层）；`App.tsx` AntD `ConfigProvider` 背景/边框/文字全部改 CSS 变量驱动，深色下拉不再残留固定色。
- 新增矢量品牌 Logo（圆角渐变声波方块 SVG）替代 hue-rotate PNG 滤镜；全站纯 SVG 图标零 emoji（清扫了新手引导国旗与模式 emoji、游戏工具 `🔍📦✏️`、交付质检 `❌⚠️ℹ️`、MIDI `✕`、文档 `🎵🌊` 等所有残留）。

### 12.2 波形引擎三大根因修复（列表/网格/在线全面显示真波形）

- **列表查询不含 `waveformData`**，而旧 `waveformCache` 在拿不到 `rawData` 时只返回伪随机假波形并**写入 `sampleIdCache` 永久缓存**，且后台升级要等 **8 秒**才启动。改为立即调用主进程 `ipcClient.getWaveform(filePath)` 读取预计算 `.wf` / SQLite BLOB（**16 路并发、按路径去重**），占位数据绝不写入正式缓存；仅主进程返回伪波形时才回退 Web Audio 解码升级。
- 离屏 Canvas 缓存 key 原来只有 `waveform.length`（假波形与真波形长度都是 200 导致升级后仍画旧的），现加入 **waveDataVersion + 内容指纹采样哈希**，升级立即重绘。
- 统一 `drawWaveformToCanvas` 绘制器：按画布宽度自适应条数（不再只在 64px 内画前 21 个点），峰值重采样 + 邻域平滑，胶囊圆角镜像条、品牌色渐变已播放段 + 白色播放头、主题/浅色自适应颜色，离屏缓存上限扩至 600；新建共享 Hook `src/hooks/useSampleWaveform.ts`（IntersectionObserver 懒绘制 + 播放中 20fps 轻量进度刷新）。

### 12.3 在线波形并发加载修复 + 连续 SVG 包络

- 发现并修复旧在线波形 effect 的真 Bug：单个串行 `worker()` 逐个 `await` 10 条波形，且 `useEffect` 依赖 `waveforms` —— 第 1 条返回触发 `setWaveforms` 后立刻把剩下 9 条循环 `cancelled = true` 取消，而这些条目已被标记进 `requestedWavesRef` 不再重试，导致**每页只有第 1 张卡有波形**。改为 **8 路并发 worker + ref 去重 + 不随 setState 取消在途请求**。
- 后端 `downsampleWaveform` 增加 **首尾静音填充裁剪**（Splice 部分 S3 波形 800 点里后 570 点为静音 0 值，导致波形挤在左 29%）与 **峰值+均值能量混合（0.65 peak + 0.35 mean）+ 90 分位归一化**。
- 前端 `MiniWaveform` 改为与 Splicerr 原版一致的 **连续镜像面积 SVG path**（`preserveAspectRatio="none"`，96 点包络，邻域平滑 + `pow(v,0.34)` 对数域响度提升 + 渐变进度点亮），消除弱音细虚线，且把每张卡 88 个 DOM `<span>` 降为 1 个 `<path>`，大幅减少 DOM 节点。

### 12.4 步进音序器：Apple GarageBand 式紧凑叠排 + 连续刷格

- 原布局每行轨道头堆 3 行控件（名称按钮 + 步数/类型徽标 + 力度滑杆）使每行高达约 95px，步进格被隔成孤岛。重构为 **单行 32px 轨道头**（彩色图标名称按钮 + 紧凑步数 Select / LOOP 标 + 删除钮），步进格高 **30px**、纵向间距 **2px**（实测 `rowHeight: 32, pitch: 34`），速度调节在底部混音台通道推子中完整保留。
- 视觉采用**拍首细亮左刻度 + 按拍分组的明暗交替底色**，全宽弹性 `repeat(32, minmax(0, 1fr))` 列网格，轨道专属配色 `--track-color`。
- 新增 **Pointer 拖拽连续刷格**：`onPointerDown` 根据起始格状态决定本次笔画为刷入或擦除并立即生效，`onPointerEnter` 在按住左键进入新格时应用目标状态，用 `Set` 记录本笔画已处理格子避免重复翻转，`pointerup/blur` 自动结束；同时 `onClick` 带 `e.detail === 0` 分支兼容键盘与程序化点击。Pad 窗口内嵌小音序器同样支持紧凑叠排与拖拽刷格。
- 真实 CDP 鼠标端到端实测（`ui-visual-audit.mjs`）：从第 0 格按住拖到第 13 格一次点亮 **14 格**，再按住第 5 格拖到第 9 格精准擦除 5 格、剩余 **9 格**，0 错误。

### 12.5 启动体验与各子页面重构

- 删除 `electron/preload/index.ts` 中残留自 `vite-plugin-electron` 模板的 **5 秒灰底白块遮罩脚本**（`useLoading` 默认 4999ms 才兜底移除，且主进程从未给工具窗口发送 `removeLoading`，导致 Pad/音序器窗口每次启动都白看 5 秒灰屏）。现在窗口启动直接进入应用内容，仅保留原生 splash 与 400ms 的 React `AppLoader`。
- 重构本地列表（宽幅中央波形 + 像素对齐表头 + 状态左指示条）、网格卡片、波形行、详情面板（Hero 标题 + BPM/Key/时长三宫格 + 大波形刻度尺）、底部播放栏（品牌色播放钮、主题色波形、分组控制区）、侧栏（顶部主导入 CTA + 快捷导航上移，含新增「全部采样」导航项）、Toolbar（「打击垫 / 步进音序器」带文字入口组）、在线页（合并精简顶部信息、单行筛选与横向标签胶囊、锁定面板重设计）、协议弹窗（标题单行显示、4 张条款卡片）、设置中心（左侧导航 920px 弹窗 + 带显式 `data-settings-close` 关闭按钮 + 缩略窗口主题预览画廊 + `<kbd>` 键帽）、分类规则行单行排版、布局定制、帮助/文档弹窗（左侧导航）、Onboarding 居中向导卡片，以及 Pad（9 色按键 + 精简滑杆 + 折叠精调）与音序器窗口默认尺寸。

### 12.6 验证汇总

- `pnpm typecheck` 零错误；`pnpm test` **118 tests / 19 files 全部通过**；`vite build` 通过。
- 新增全页面视觉巡检脚本 `scripts/bench/ui-visual-audit.mjs`（覆盖库三视图/右键/详情/筛选/5 套主题/在线锁定与协议与搜索与补全与播放/设置各 Tab/布局定制/帮助文档/Pad/音序器，1440×900 真实 Electron 渲染，**0 运行时错误**）。
- 既有专项 E2E 全量回归通过：
  - 播放栏与拖拽 `electron-playerbar-drag-check.mjs`：本地 6 类拖拽（含多选 2 文件）、门禁 `AGREEMENT_REQUIRED`、播放栏 seek、跨页续播、卡片与播放栏拖拽导出 16-bit WAV、无效 token 拦截全部通过（`rendererErrors: 0`）。
  - 布局定制 `electron-layout-customizer-check.mjs`：预览拖拽实时同步（256→345）、取消回滚、保存与刷新持久化、零 emoji 全部通过。
  - Splicerr 直连 `electron-splicerr-check.mjs`：协议门禁与撤销、30 结果卡、标签筛选、自动补全、试听、`amen break` Loop 导出 16-bit WAV（20.21s 对齐）自动入库全部通过（`rendererErrors: []`）。

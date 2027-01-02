# 从 Electron 版迁移到 Rust 版

[English below](#moving-from-electron-to-rust)

## 先保留原库

1. 退出旧应用，保留原来的配置目录和素材。复制整个目录可同时保留 `samplerhub.db`、`waveforms/`、录音与可能存在的 SQLite 日志。不要把正在使用的数据库单独拷走。
2. 在原版 Stacks 里把需要的工程逐个导出为 JSON 配方。对于不可重新取得的录音和素材，额外保留原始文件或分轨包。配方只记录引用和参数。
3. 在新版打开**设置 → 曲库与备份**。已有新版曲库时先点**立即备份**，使用新的备份文件名。选择**导入原版曲库**，打开旧目录中的 `samplerhub.db`。
4. 核对导入数量、已有记录、波形、标签、收藏和播放列表。换盘或换电脑后，先检查原路径是否可用，再到曲库设置中定位新文件夹并扫描。导入数据库本身不会搬运音频文件。
5. 在 Stacks 的工程面板选择**导入配方**。原版 `samplerhub-stack` 版本 1 和原生工程 JSON 均可读取。先把需要的素材加入曲库，检查未关联的层，确认后另存。

| 平台 | Electron 版常见目录 | 原生版默认目录 |
| --- | --- | --- |
| macOS | `~/Library/Application Support/jima-samplerhub/` | `~/Library/Application Support/SamplerHub Rust/` |
| Windows | `%APPDATA%\jima-samplerhub\` | `%LOCALAPPDATA%\SamplerHub Rust\` |
| Linux | `~/.config/jima-samplerhub/` | `$XDG_DATA_HOME/SamplerHub Rust/`，未设置时为 `~/.local/share/SamplerHub Rust/` |

目录可能因安装方式、环境变量或 `--profile DIR` 而变。原生数据库为 `samplerhub-native.db`。需要退回原版时，退出原生版后启动保留的旧版本并打开原目录。两边不会自动同步后续编辑。

## 转移范围

- **曲库**。按文件路径合并，已有记录以新库为准。原库以只读方式打开并校验。支持路径、时间、音频和 MIDI 基本信息、BPM、调性、分类、标签、评分、备注、收藏、播放记录、已启用的监听目录、列表、兼容的智能筛选项、主分类和分类规则。迁移按优先级读取最多 512 条规则，保留关键词与目录规则中的多选项。旧库的附加分类关系未迁移。导入的监听目录会随新版监听设置生效。
- **分析**。可读取原库中的特征、文本与 CLAP 向量、UCS 标签、游戏元数据、声音事件，以及数据库内波形和相邻 `waveforms/` 中可用的缓存。缺少的文件或未生成的分析结果不会凭空补齐。新文件可做原生声学分析，下载本地 MiniLM 后可建立文本索引。旧版的 CLAP 和 PANNs 推理进程未随应用分发。
- **重复导入**。同一路径下的同一个旧库按原始列表 ID 识别，新成员追加到已导入列表。若变更原库所在路径会视作另一来源。原库后续的删除与修改不会覆盖新版记录。
- **Stacks**。保留名称、描述、BPM、目标调性、小节、轨道、音量、声像、独奏、静音、移调和显式触发拍位。支持最多八层、十六小节、总时长六十秒。配方先在已索引的可用音频中按路径查找，再尝试唯一同名项。找不到或同名冲突时保留空轨，需手动选择。不会根据配方下载音频或直接打开任意路径。旧版未写入配方的运行状态、默认触发规则和撤销记录无法恢复。
- **重新配置**。密钥、旧版浏览器本地存储、JavaScript 模组与旧在线协议不自动迁移。可用 [JSON 模组](../modding-guide.md) 重新保存筛选、布局和分类规则。在 **在线采样 → Splice** 重新确认使用说明，连接已有同步文件夹即可关联曲库。云端条目可在应用内直接试听低分辨率预览（128 kbps，非无损），授权与完整音质仍依赖官方页面或本地授权文件。Pixabay 和 SND.dev 可连接本地下载目录。打击垫与步进音序器以独立的原生系统窗口运行，带系统标题栏，可跨屏移动、缩放、置顶并记住位置和大小。

## 备份与恢复

**立即备份**通过 SQLite 生成可独立读取的 DB 文件，保留库记录、设置和原生工程。自动备份可选择每天启动时生成并保留 1 到 30 份。**恢复备份**只接受兼容的原生数据库，会先检查完整性和外键，并在 `backups/` 留下 `pre-restore-*.db`。外部素材、模型和 `Recordings/` 中的录音需要独立备份。请将备份保存在可信位置，文件中包含本机路径和项目资料。

---

## Moving from Electron to Rust

1. Close the old application before copying its **whole profile**. Keep `samplerhub.db`, the adjacent `waveforms` folder, any journals, recordings and original audio. See the directory table above. Both versions can coexist.
2. Export each Stacks project you want to keep as a JSON recipe in the old app. Keep stems and original files as well. A recipe does not contain audio.
3. Open **Settings → Library and backups**. Back up any existing native library to a new filename, choose **Import v1 library** and select the old `samplerhub.db`. The importer uses a read-only transaction and writes a separate `samplerhub-native.db`. It does not move the samples.
4. Check totals, tags, ratings, favorites, plays, folders, waveforms, playlists and smart filters. If paths changed, relink the library folders and rescan. Enabled watch folders are imported. The importer keeps the primary category and supported smart predicates. It reads up to 512 prioritized rules and preserves keyword alternatives. Secondary category links stay in the old database.
5. Import the exported files in the Stacks project panel. The reader accepts `samplerhub-stack` version 1 and native recipes. It preserves tempo, key, level, pan, pitch, mute, solo and explicit trigger offsets up to eight tracks, sixteen bars and sixty seconds. Only indexed, usable files can be linked by path or a unique title. Ambiguous or missing references appear as empty layers. No recipe URL is fetched. Check each layer before saving.

Repeating an import from the same location reuses list IDs and appends new members. An existing sample path keeps its native edits. Moving the source database changes its list identity. Deletions and later edits do not sync. Launch the old version with the old directory to return to it.

Cached waveforms, acoustic features, text and CLAP vectors, UCS tags, game metadata and existing sound events can be read where available. New acoustic features and optional MiniLM text vectors are calculated locally. The former CLAP and PANNs sidecars are absent. Old browser storage, keys, JavaScript mods and provider agreements do not transfer. Use [workflow modules](../modding-guide.md) for reusable settings. Re-enable the Splice catalog under **Online samples → Splice** and reconnect the local sync directory. Cloud results audition in the app as low-resolution previews (128 kbps, not lossless); licensing and full-quality playback stay on the official page and local licensed files.

Native backups include records, preferences and native projects. Restore verifies the database, checks foreign keys and writes a separate `backups/pre-restore-*.db` before replacing the current library. Back up the audio, local models and `Recordings/` separately. Keep backups private because they contain local paths.

<div align="center">

<img src="public/appIcon_256.png" width="120" alt="SamplerHub Logo">

# Jima's SamplerHub

**AI-powered sample management workstation for music producers**

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Electron](https://img.shields.io/badge/Electron-44-47848F?logo=electron)](https://electronjs.org)
[![React](https://img.shields.io/badge/React-18-61DAFB?logo=react)](https://react.dev)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.4-3178C6?logo=typescript)](https://typescriptlang.org)
[![TailwindCSS](https://img.shields.io/badge/TailwindCSS-4-06B6D4?logo=tailwindcss)](https://tailwindcss.com)

[English](#english) · [中文](#中文) · [中文独立文档](README.zh-CN.md)

</div>

---

<a id="english"></a>
## English

### What is SamplerHub?

SamplerHub is an intelligent sample management workstation built for music producers. It bridges the gap between scattered local sample libraries, online sample discovery, and the DAW, combining a native **Rust** analysis engine with instant preview, global playback, layout customization, and native drag-and-drop.

### Highlights

**Native Rust Accelerator**
- Parallel directory scanning, hashing, decoding, waveform/peak generation, spectral features, BPM & key extraction
- Supports real-world formats: WAV (8/16/24/32-bit), MP3 (CBR/VBR), FLAC (16/24-bit), OGG, M4A, AIFF — with ID3 / Vorbis tag parsing (BPM, TKEY) and key normalization (`Am` → `Amin`)
- Corrupted / truncated files are flagged (`is_corrupted`) instead of crashing scans
- Transparent TypeScript fallback when the binary is unavailable

**Smart Sample Management**
- Auto-scan & index local sample libraries with real-time folder monitoring
- Classification into 40+ categories (Drums, Bass, Synths, FX, etc.)
- Duplicate detection, smart tags, favorites, recent history, playlists & smart folders
- Multi-view browsing: **List / Grid / Waveform rows**, instant search highlighting, column sorting (BPM / Key / Duration)

**Global PlayerBar for Local & Online Audio**
- Online samples play directly through the **bottom global PlayerBar**, showing the online badge, track name, equalizer, **real decoded waveform**, and live progress
- Full transport control from the bar: play/pause, click-waveform seeking, volume, playback rate, loop, and A-B loop
- **Keeps playing when you switch back to your local library**, and cleanly hands over to local playback when you play a local sample (no overlapping audio)
- Generation-based request guards and automatic cleanup of stale audio instances

**Online Sample Discovery (with Mandatory Agreement Gate)**
- **Splice channel (Splicerr native direct pipeline)**: connects directly to Splice's public search GraphQL endpoint (`surfaces-graphql.splice.com`) with no account, token, or middleman relay
- Full native filters: **8 sort types** (relevance, popularity, random, recency, name, duration, key, BPM), ASC/DESC order, random seed shuffle, loop/one-shot, **key + major/minor** (37 options), BPM range, `tag_summary` tag chips, and search **autocomplete**
- Real cover art & S3 gzip/zlib waveform blobs decompressed in the main process (256 peak points, LRU cache)
- Descrambled preview MP3 playback (cached in memory and on disk for instant replay); **drag or download exports delay-trimmed (1105-sample LAME/decoder delay), BPM-aligned 16-bit PCM WAV** in `<PackName>/<SampleName>.wav`
- Also integrates free sources: **Freesound, Pixabay, SND.dev, Lotsofsounds** (Freesound/Pixabay require user-supplied API keys)
- **Enforced agreement gate**: searching, previewing, waveforms, dragging, and downloading the Splice channel are all blocked in the **main process** (`AGREEMENT_REQUIRED`) until the user explicitly checks and accepts the versioned agreement; consent is stored locally, versioned, and revocable at any time

**DAW Integration — Drag Everything Into Your DAW**
- Native OS file drag (`webContents.startDrag`) works from **every local view**: List rows, Grid cards, Waveform rows, Sample Detail waveform & "Drag to DAW" button, and **multi-select batch drag** (drag N selected files at once)
- **Online samples are draggable too**: drag directly from online cards (dedicated drag grip or anywhere non-button on the card) or from the **PlayerBar drag handle** while an online track plays
- Drag-staging is automatic: files are pre-fetched and converted into real local files (`userData/online-drag-cache`) ahead of time so dragging into a DAW works smoothly on the first try; Splice items are exported as **16-bit WAV**
- Local files keep their **original audio format** with zero re-encoding
- Secure by design: online drags use **opaque main-process tokens** (`drag:start-prepared`), never raw renderer-supplied paths, and enforce the Splice agreement gate
- **Compatible with**: Ableton Live, FL Studio, Logic Pro, Cubase, Studio One, Reaper, Bitwig, and any DAW accepting file drops

**Page Scale & Layout Customizer (Interactive Drag Preview)**
- Open via the **layout icon** in the top toolbar
- Customize **UI scale** (80%–125%, native zoom), **sidebar width**, **detail panel width**, **list row height / density**, **player bar height**, and **corner radius**
- **Drag handles directly on the live preview canvas** (sidebar edge, detail panel edge, first row bottom edge, player bar top edge) — the preview and the real app update **together in real time**
- 4 quick presets (Standard, Compact, Comfort Wide, Large Screen), **Reset to Default**, **Cancel** (rolls back to snapshot), and **Save & Apply** (persisted across restarts)

**Motion & UI Polish**
- GSAP choreography across the app (card stagger, 3D modal entrance, wave bars, ambient glow) respecting `prefers-reduced-motion`, plus Framer Motion transitions
- Crisp **inline SVG icons** throughout the online UI (no emoji icons)
- **11 languages**: English, Chinese, Japanese, Korean, German, French, Spanish, Italian, Portuguese, Russian, Uyghur

### Screenshots

<div align="center">

| Main Library | Category Tree |
|:---:|:---:|
| <img src="screenshots/main-library.png" width="400"> | <img src="screenshots/category-tree.png" width="200"> |

| Drum Pad | Step Sequencer |
|:---:|:---:|
| <img src="screenshots/drum-pad.png" width="400"> | <img src="screenshots/step-sequencer.png" width="400"> |

</div>

### System Requirements

| Platform | Version | Architecture |
|----------|---------|-------------|
| Windows | 10 / 11 | x64 |
| macOS | 12+ | Intel / Apple Silicon |

- **RAM**: 4GB minimum, 8GB recommended
- **Storage**: 500MB for the app, plus space for sample libraries
- **Optional Python (3.9–3.12)**: only needed for local CLAP/PANNs semantic sidecar inference; the app never auto-installs packages or blocks startup when Python/fastapi are absent

### Installation

**Download Pre-built Binaries**

1. Go to [Releases](https://github.com/Marshall-Jimmy/samplerhub/releases)
2. Download for your platform:
   - Windows: `Jima's SamplerHub_1.0.0_Setup.exe`
   - macOS: `Jima's SamplerHub_1.0.0.dmg`
3. Run the installer

**Build from Source**

```bash
git clone https://github.com/Marshall-Jimmy/samplerhub.git
cd samplerhub
pnpm install
pnpm rust:build   # optional but recommended: native Rust scan/analyze/mp3-wav accelerator
pnpm dev          # development
pnpm build        # production build (vite + electron-builder)
```

The Rust accelerator lives in `rust-core/` (see `rust-core/README.md`). If it is not built, or `SAMPLERHUB_DISABLE_RUST=1` is set, library scanning/analysis transparently falls back to the TypeScript path (Splice WAV export falls back to saving descrambled MP3 when Rust is unavailable).

### Testing & Benchmarks

```bash
pnpm typecheck   # TypeScript check
pnpm test        # Vitest unit tests (118 tests)
```

Real Electron CDP benchmark & end-to-end scripts live in `scripts/bench/`:
- `electron-bench.mjs` — import / scan / startup benchmarks
- `electron-splicerr-check.mjs` — Splicerr direct channel agreement gate, search, preview, WAV export & revocation
- `electron-playerbar-drag-check.mjs` — online playback in the global PlayerBar and native drag-to-DAW across all views

See `docs/PERFORMANCE_EVALUATION_2026-12-23.md` for detailed measured benchmarks and regression logs.

### Keyboard Shortcuts

| Shortcut | Action |
|----------|--------|
| `Space` | Play / Pause |
| `Right Arrow` | Next sample |
| `Left Arrow` | Previous sample |
| `F` | Toggle favorite |
| `Ctrl + F` | Focus search |
| `Ctrl + 1~5` | Switch view mode |
| `Ctrl + ,` | Open settings |
| `Ctrl + Q` | Quit application |

### Tech Stack

- **Frontend**: React 18 + TypeScript 5.4 + TailwindCSS v4 + Ant Design
- **Desktop**: Electron 44 with context-isolated preload bridge
- **Database**: SQLite (better-sqlite3) + Drizzle ORM
- **Audio Playback**: Howler (HTML5 Audio) unified state machine + Web Audio API decoding
- **Native Accelerator**: Rust CLI (`rust-core/`) for parallel scanning, multi-format decoding, waveform/spectral features, BPM & key, and Splicerr `mp3-wav` delay-trimmed 16-bit WAV encoding
- **Animations**: GSAP + Framer Motion
- **AI/ML (Optional)**: Python sidecar with CLAP embeddings + PANNs classification
- **Build**: Vite + electron-builder

### Architecture Highlights

- **Unified Player Store**: Online preview audio is loaded via cached bytes into Howler (`html5: true`), so the PlayerBar, progress ticker, seek, volume, rate, and loop controls work identically for local and online tracks
- **Secure IPC Bridge**: Channel allowlists in preload; native drag accepts DB IDs for local files and opaque tokens for staged online files (`drag:start`, `drag:start-prepared`)
- **Custom Protocols**: `local-audio://` (whitelist-restricted local playback) and `online-preview://` (in-memory cache with HTTP `Range` / `206` support and `stream` privileges)
- **Main-Process Agreement Gate**: Versioned consent persisted in `userData/channel-agreements.json`; even `splice-direct://` resource URLs without a `source` hint are blocked before consent
- **Mod System**: JavaScript plugin API for extensibility

### Important Note on Online Audio Quality & Licensing

- The Splice direct channel retrieves Splice's public **128 kbps preview encodings** (`preview_mp3`). Playback plays the descrambled preview MP3; downloads/drag exports produce **delay-trimmed, BPM-aligned 16-bit PCM WAV containers** of that preview audio — **not master lossless WAV files**. It does not provide subscription credits, master WAVs, or pack downloads.
- Samples remain the property of their original creators and rights holders. Use the online preview channel for personal auditioning, learning, and purchase evaluation, and obtain proper licenses from Splice or the rights holders before commercial use or public release. By using this channel you agree to the in-app agreement.

### License

Distributed under the MIT License. See [LICENSE](LICENSE) for details.

---

<a id="中文"></a>
## 中文

### SamplerHub 是什么？

SamplerHub 是一款专为音乐制作人打造的智能采样管理工作站。它把分散的本地采样库、在线采样发现与 DAW 创作流程连成一体，内置原生 **Rust** 分析引擎、全局播放栏、页面比例定制和全场景原生拖拽。

### 功能亮点

**原生 Rust 加速引擎**
- 并行目录扫描、MD5 指纹、音频解码、波形/峰值生成、频谱特征与 BPM / 调性提取
- 覆盖真实多格式：WAV（8/16/24/32-bit）、MP3（CBR/VBR）、FLAC（16/24-bit）、OGG、M4A、AIFF，支持 ID3 / Vorbis 标签（BPM、TKEY）读取与调性归一化（`Am` → `Amin`）
- 损坏 / 截断文件自动标记 `is_corrupted`，不再卡死或中断扫描
- 未编译 Rust 二进制时自动回退 TypeScript 扫描/分析路径

**智能采样管理**
- 本地采样库自动扫描入库与文件夹实时监听同步
- 40+ 智能分类（鼓组、贝斯、合成器、音效等），支持标签、收藏、最近播放、播放列表与智能文件夹
- **列表 / 网格 / 波形行**三种视图，搜索关键词实时高亮，按 BPM / 调性 / 时长列头排序

**本地与在线共用的底部全局播放栏**
- 在线采样播放时，**底部播放栏直接显示「在线」粉色徽标、歌名、律动均衡器、真实解码波形与实时进度**
- 播放栏全套控件对在线采样同样有效：**播放/暂停、点击波形任意位置跳转、音量、倍速、循环与 A-B 循环**
- **切回本地采样库页面后继续播放**；点击本地歌曲播放时自动接管并停止在线音频（两者互斥，绝不重叠串音）

**在线采样检索与强制协议门禁**
- **Splice 直连渠道（Splicerr 原生协议链路）**：直连公开检索接口 `surfaces-graphql.splice.com`，无需账号、Token 或中转站
- 原生完整筛选：**8 种排序**（相关度、热度、随机、最新、文件名、时长、调性、BPM）、升/降序切换、随机种子重摇、Loop / One-shot、**调性 + 大小调**（37 项）、BPM 区间、`tag_summary` **标签聚合胶囊**、**搜索自动补全**（键盘上下/回车/鼠标点击）
- 封面直显，S3 波形（gzip/zlib/JSON）在主进程自动解压并做峰值降采样，LRU 缓存
- 去扰预览 MP3 即时试听（内存 + 磁盘双缓存）；**下载或拖拽导出经去扰、裁掉 1105 采样编码延迟、Loop 按 BPM 整拍对齐的 16-bit PCM WAV**，按 `<包名>/<文件名>.wav` 归档
- 同时集成免费来源：**Freesound、Pixabay、SND.dev、Lotsofsounds**（Freesound / Pixabay 需用户自行填写 API Key）
- **强制协议门禁**：未勾选并同意版本化协议前，Splice 渠道的搜索、试听、波形、拖拽与下载在**主进程**全部强制拦截（`AGREEMENT_REQUIRED`）；同意记录本地持久化并与版本绑定，支持随时撤销，撤销后立即恢复锁定

**DAW 集成 — 全部东西都能拖进 DAW**
- 原生系统级文件拖拽（`webContents.startDrag`）覆盖**所有本地视图**：列表行、网格卡片、波形行、详情面板的大波形与「拖到 DAW」按钮、以及**多选批量拖拽**（选中 N 个一次拖入 N 个文件）
- **在线采样同样可直接拖入 DAW**：直接按住在线卡片（卡片上的点阵拖拽手柄或非按钮区域均可拖动），或按住**底部播放栏的拖拽手柄**拖动
- 后台提前把在线音频准备为本地真实文件（`userData/online-drag-cache` 缓存区），拖动发起时已就绪、即拖即用；Splice 自动导出 **16-bit WAV**，本地采样保持**原始格式不重编码**
- 安全设计：在线拖拽只向渲染层返回**不可伪造的 token**（`drag:start-prepared` 在主进程解析路径），不接受任意路径，并同样强制校验协议门禁
- 兼容 Ableton Live、FL Studio、Logic Pro、Cubase、Studio One、Reaper 等所有支持文件拖放的 DAW

**页面比例与布局自定义（拖拽实时预览）**
- 点击顶部工具栏的**分栏布局图标**打开
- 支持调节：**界面缩放比例**（80%–125% 原生缩放）、**侧边栏宽度**、**详情面板宽度**、**列表行高/密度**、**播放栏高度**、**圆角大小**
- **在右侧预览画布上直接拖动彩色手柄**（侧栏右缘、详情左缘、首行下缘、播放栏上缘），预览和背后的真实页面**同步实时变化**
- 4 套快速预设（标准默认 / 紧凑高效 / 舒适宽屏 / 大屏高可读），支持**恢复默认**、**取消回滚**（完整还原打开前快照）与**保存应用**（跨重启持久化）

**动效与界面细节**
- GSAP 全局动效（卡片错峰入场、弹窗 3D 入场、波形律动、背景氛围光），尊重系统 `prefers-reduced-motion`，配合 Framer Motion 过渡
- 在线界面图标全部为**内联 SVG**（无 emoji 图标）
- **11 种语言**：中文、英语、日语、韩语、德语、法语、西班牙语、意大利语、葡萄牙语、俄语、维吾尔语

### 系统要求

| 平台 | 版本 | 架构 |
|------|------|------|
| Windows | 10 / 11 | x64 |
| macOS | 12+ | Intel / Apple Silicon |

- **内存**：最低 4GB，推荐 8GB
- **存储**：应用约 500MB，采样库需额外空间
- **可选 Python（3.9–3.12）**：仅本地 CLAP/PANNs 语义推理需要；缺少 Python 或 fastapi 时语义功能自动禁用，绝不自动 pip 安装或阻塞启动

### 安装与源码构建

**下载预构建版本**：前往 [Releases](https://github.com/Marshall-Jimmy/samplerhub/releases) 下载安装包。

**从源码构建**

```bash
git clone https://github.com/Marshall-Jimmy/samplerhub.git
cd samplerhub
pnpm install
pnpm rust:build   # 可选但推荐：编译 Rust 扫描/分析/mp3-wav 加速器
pnpm dev          # 开发模式
pnpm build        # 生产打包
```

### 测试与基准

```bash
pnpm typecheck   # 类型检查
pnpm test        # Vitest 单元测试（118 项）
```

`scripts/bench/` 内提供真实 Electron 基准与端到端回归脚本（导入速度、Splicerr 直连门禁与导出、全局播放栏与拖拽进 DAW），详细实测数据见 `docs/PERFORMANCE_EVALUATION_2026-12-23.md`。

### 技术栈

- **前端**：React 18 + TypeScript 5.4 + TailwindCSS v4 + Ant Design
- **桌面端**：Electron 44（contextIsolation 预加载桥接）
- **数据库**：SQLite (better-sqlite3) + Drizzle ORM
- **播放引擎**：Howler（HTML5 Audio）统一状态机 + Web Audio 解码
- **原生加速**：Rust CLI（`rust-core/`：`scan` / `analyze` / `mp3-wav`）
- **动效**：GSAP + Framer Motion
- **构建**：Vite + electron-builder

### 在线音质与版权边界说明

- Splice 直连渠道获取的是 Splice 公开的 **128 kbps 预览编码**（`preview_mp3`）。试听播放去扰后的预览 MP3；下载与拖拽导出的是该预览音频经过去延迟与节拍对齐后的 **16-bit PCM WAV 封装**，**并非母带无损 WAV**，也不提供订阅权益、母带文件或整包下载。
- 采样版权归原创作者与版权方所有。在线预览渠道仅用于个人试听、学习与选购评估；商业使用或正式发行前，请自行向 Splice 或版权方取得合法授权。

### 开源协议

基于 MIT 协议发布。详见 [LICENSE](LICENSE)。

---

<div align="center">

Made with passion by <a href="https://github.com/Marshall-Jimmy">Marshall-Jimmy</a>

</div>

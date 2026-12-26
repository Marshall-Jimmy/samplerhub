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

**Stacks Loop Layering & Online AI Sample Finder**
- **Online channels in AI Sample Finder**: switch source between **Local Library / Online / Local + Online** across Splice (direct, behind the agreement gate), LotsOfSounds, Freesound and Pixabay; online cards can be auditioned, dragged to your DAW, downloaded to the library, or added straight to Stacks via `+ Stacks`
- **Minimal, Splice-inspired editor**: an empty project shows only genre segmented tabs, a one-line prompt input and a local-loop drop zone (channel, layer count and harmonic-first options stay tucked under an expandable settings link). A generated Stack is an **8-row compact layer list that fits on one screen** — role tag, system-blue / neutral waveform, the **same VolumeControl as the PlayerBar** (speaker icon mutes), plus Solo (`S`), swap, delete and seed-lock buttons. BPM and key live in top-bar popovers; Add Layer, Export, Saved Stacks and natural-language edit are on-demand modals and menus
- **Seamless loops & official feel rules**: beat-grid phase-locked warping with fold-back crossfades keeps cycle seams gap-free; seed layer locked by default against accidental swaps (unlockable), single exclusive Solo (Mute disabled while Soloed), volume-to-zero auto-mutes, one BPM drag session = one Undo step, non-seed layers default to ×0.5 linear mix balance
- **Browse while playing, self-healing sources & recording**: a floating mini control bar stays when you leave the page mid-playback; enabling synced preview in the online browser auditions compatible loops in the current BPM/key on top of the Stack, while regular playback cleanly pauses the Stack (no overlapping audio); microphone recording by bars stacks in as a new layer. Splice preview sources **self-heal across app restarts** via a persistent asset index and filename re-lookup (refreshing expired signed URLs and retrying 403/401 automatically), with per-layer retry on failure
- **Free local export (no subscription / credits)**: Stems ZIP (BPM/key-aligned, with manifest and license notes), Original samples ZIP, or Stereo Mix 16-bit 48 kHz WAV (guarded below 60 BPM); local multi-Stack saves and `.json` recipe import/export


**Native Rust Accelerator**
- Parallel directory scanning, hashing, decoding, waveform/peak generation, spectral features, BPM & key extraction
- Supports real-world formats: WAV (8/16/24/32-bit), MP3 (CBR/VBR), FLAC (16/24-bit), OGG, M4A, AIFF — with ID3 / Vorbis tag parsing (BPM, TKEY) and key normalization (`Am` → `Amin`)
- Corrupted / truncated files are flagged (`is_corrupted`) instead of crashing scans
- Transparent TypeScript fallback when the binary is unavailable

**Smart Sample Management**
- Auto-scan & index local sample libraries with real-time folder monitoring
- Classification into 40+ categories (Drums, Bass, Synths, FX, etc.)
- Duplicate detection, smart tags, favorites, recent history, playlists & smart folders
- Multi-view browsing: **List / Grid / Waveform rows**, instant search highlighting, **pixel-aligned column headers** (Name / Waveform / BPM / Key / Duration)
- **Rich real waveforms on every row & card** loaded straight from precomputed analyzer data (never fake placeholders), played portion lit in brand color, **click any waveform to seek**
- Detail inspector with **BPM / Key / Duration stat tiles**, large interactive waveform (click to seek, drag to DAW), tags, inferred audio features, similar-sample radar

**Global PlayerBar for Local & Online Audio**
- Online samples play directly through the **bottom global PlayerBar**, showing the online badge, track name, equalizer, **real decoded waveform**, and live progress
- Full transport control from the bar: play/pause, click-waveform seeking, volume, playback rate, and loop toggle (the A-B loop state machine intentionally stays in the `playerStore` engine and mod `track` state contract for interval jumping, MIDI loop sync and mod extensions; the bar itself exposes a single loop toggle)
- **Keeps playing when you switch back to your local library**, and cleanly hands over to local playback when you play a local sample (no overlapping audio)
- Generation-based request guards and automatic cleanup of stale audio instances

**Online Sample Discovery (with Mandatory Agreement Gate)**
- **Splice channel (Splicerr native direct pipeline)**: connects directly to Splice's public search GraphQL endpoint (`surfaces-graphql.splice.com`) with no account, token, or middleman relay
- Full native filters: **8 sort types** (relevance, popularity, random, recency, name, duration, key, BPM), ASC/DESC order, random seed shuffle, loop/one-shot, **key + major/minor** (37 options), BPM range, `tag_summary` tag chips, and search **autocomplete**
- Real cover art & S3 gzip/zlib waveform blobs decompressed in the main process (**silence-padding trimmed**, energy-blended peak/mean bins, LRU cache), rendered as **continuous SVG envelope waveforms** (Splice-style), fetched **8-at-a-time in parallel**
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

**Precision Audio Workstation Design System**
- Cohesive **theme-token-driven surfaces**: hairline translucent borders, layered elevation (no muddy background blobs), subtle ambient top tint, unified focus rings
- Native frosted-glass appearance in **Light** and **Dark** only (Apple-inspired desktop design language): 52px translucent window chrome with traffic-light window controls, vibrancy source-list sidebar, segmented view switchers, AppKit-style bezel buttons & white-knob sliders, monochrome transport controls, neutral waveforms that fill with Apple blue (`#007AFF`) when playing — switch between the two modes in Settings
- Crisp vector brand mark, tabular monospace BPM/Key/time readouts, `<kbd>` keycap chips, styled faders, and **inline SVG icons everywhere** (zero emoji icons)
- Redesigned shell: labeled **Studio tools** entry (Drum Pad & Step Sequencer) in the top bar, quick navigation at top of sidebar, full-width search & aligned lists
- **Settings dialog** with left navigation rail, **mini-window preview theme gallery**, clean rule editor; redesigned **Agreement**, **Help**, **Docs**, **Context Menu**, and **Onboarding** wizard card

**GarageBand-style Step Sequencer & Tactile Drum Pad**
- **Compact stacked step matrix inspired by Apple GarageBand**: 30px cells with just 2px vertical gaps (~32px row pitch), single-line track headers, beat-start ticks and alternating beat-group shading so bars are effortless to count in a tight grid
- **Continuous drag painting & erasing**: press on an empty cell and drag across the grid to draw notes, or press on an active cell and drag to erase — each cell toggles at most once per stroke; click and keyboard (Enter/Space) also work
- **Per-track accent palette**, clean transport bar, velocity / step-count controls, loop tracks with waveforms, and docked mixer drawer
- **9-pad tactile Drum Pad** (`Q W E` / `A S D` / `Z X C`): color-coded velocity pads with physical press feedback, compact core **VOL / PAN** faders plus an expandable **Pitch / Delay / Reverb** tuning drawer, collapsible pattern sequencer, so **all 9 pads fit on one screen**
- **11 languages**: English, Chinese, Japanese, Korean, German, French, Spanish, Italian, Portuguese, Russian, Uyghur — all 11 locales carry the full 675-key set (enforced by a locale integrity test)

### Screenshots

<div align="center">

| Main Library & Inspector | Sidebar Navigation |
|:---:|:---:|
| <img src="screenshots/main-library.png" width="480"> | <img src="screenshots/category-tree.png" width="170"> |

| Online Samples (Splice Direct) | Settings & Theme Gallery |
|:---:|:---:|
| <img src="screenshots/online-samples.png" width="480"> | <img src="screenshots/settings-themes.png" width="480"> |

| Drum Pad | Step Sequencer (Compact Drag-Paint Grid) |
|:---:|:---:|
| <img src="screenshots/drum-pad.png" width="480"> | <img src="screenshots/step-sequencer.png" width="480"> |

| Stacks Loop Layering (Compact Layer Editor) | AI Sample Finder (Online Sources) |
|:---:|:---:|
| <img src="screenshots/stacks-editor.png" width="480"> | <img src="screenshots/ai-online-finder.png" width="480"> |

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
pnpm test        # Vitest unit tests (354 tests)
pnpm test:coverage # Vitest unit tests with v8 coverage report (./coverage)
pnpm test:e2e    # Playwright Electron E2E tests (run after `pnpm exec vite build`)
```

Real Electron CDP benchmark & end-to-end scripts live in `scripts/bench/`:
- `electron-bench.mjs` — import / scan / startup benchmarks
- `electron-splicerr-check.mjs` — Splicerr direct channel agreement gate, search, preview, WAV export & revocation
- `electron-playerbar-drag-check.mjs` — online playback in the global PlayerBar and native drag-to-DAW across all views

See `docs/PERFORMANCE_EVALUATION_2026-12-23.md` for historical measured benchmarks and regression logs (archived snapshot — test counts and theme descriptions there reflect that point in time, not the current codebase).

### Keyboard Shortcuts

| Shortcut | Action |
|----------|--------|
| `Space` | Play / Pause |
| `Up Arrow` / `Down Arrow` | Move list selection up / down |
| `Enter` | Play selected sample |
| `F` | Toggle favorite |
| `Ctrl + K` (or `Ctrl + F`) | Focus search |
| `Ctrl + Shift + F` | Toggle filter panel |
| `Ctrl + A` | Select all |
| `Escape` | Close overlay / clear selection |
| `Ctrl + ←` / `Ctrl + →` | Previous / next sample |
| `Ctrl + ↑` / `Ctrl + ↓` | Volume up / down |
| `Ctrl + Z` / `Ctrl + Shift + Z` (or `Ctrl + Y`) | Undo / Redo |

All bindings except the built-in `Ctrl + F` / `Ctrl + ←→` / `Ctrl + ↑↓` navigation keys can be remapped in **Settings → Shortcuts**.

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
- **Mod System**: JavaScript plugin API for extensibility. Renderer mods are loaded as native ES modules (Blob URL import, no `new Function` / `eval`) inside a lexical sandbox with shadowed globals (`window` facade, read-only DOM query, tracked timers/listeners, blocked `electronAPI`/`fetch`/`localStorage`/`AudioContext`); the production CSP has neither `'unsafe-eval'` nor `'unsafe-inline'` (`blob:` allowed for mod modules), and mod storage/network/files run through main-process permission checks plus a per-activation capability token (`mod:kv:*` writes `<userData>/mods-data/<modId>/kv.json`)
- **AI Credentials & Endpoint Policy**: AI API keys are encrypted at rest with the OS keystore (Electron `safeStorage` → Windows DPAPI / macOS Keychain / Linux libsecret) and never written to localStorage or exported config; chat requests are rejected for private, link-local or CGNAT base URLs (only public hosts and loopback such as `localhost` for local models are allowed), then DNS is resolved and validated so the connection is pinned to a verified IP (anti DNS rebinding / SSRF)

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

**Stacks 灵感叠层（面向在线采样的 Loop 叠层） & AI 在线选样**
- **AI 选样支持在线采样**：来源可切「本地曲库 / 在线采样 / 本地 + 在线」，渠道支持 Splice（直连且受协议门禁保护）/ LotsOfSounds / Freesound / Pixabay；在线卡片可直接试听、拖入 DAW、下载入库，或点 `+ Stacks` 一键加入叠层
- **对齐 Splice 哲学的极简编辑器**：空状态只有「曲风分段选项卡 + 一句描述输入框 + 本地 Loop 拖放框」（渠道、层数与调性优先收在可展开的「渠道与层数设置」里）；生成后是**一屏看全的 8 行紧凑层列表**——角色 Tag、系统蓝/中性色波形、**与底部播放栏完全一致的音量控件**（点喇叭即静音），以及 Solo（`S`）、换层、删除与种子锁按钮。BPM 与调性收在顶部浮层，加层 / 导出 / 我的 Stacks / 一句话改栈全部按需弹窗或菜单触发，不堆面板
- **无缝接缝与官方手感规则**：整拍相位锁定变调 + 折返交叉淡化，循环接缝无空白；种子层默认锁定防误换（可解锁）、单 Solo 排他且 Solo 时禁 Mute、音量归零自动静音、BPM 一次拖动会话只记一步撤销、非种子层默认 ×0.5 线性混音平衡
- **边放边逛 + 重启自愈 + 录音叠层**：Stack 播放中离开页面有浮动迷你控制条；在线库的「同步试听」开启时可按当前 BPM/调性把兼容 Loop 叠进来试听，普通播放/试听则自动暂停 Stack（互不串音）；支持麦克风按小节自动录音叠成新层。Splice 预览源**跨重启自愈**（持久化资产索引 + 按文件名回查刷新过期签名 URL，403/401 自动重取重下），单层加载失败也可一键重试
- **本地免费导出**（无需订阅 / credits）：Stems 分轨 ZIP（已对齐 BPM/调性、带清单与授权说明）/ Original 原始采样 / Stereo Mix 立体声混音（16-bit / 48 kHz WAV，低于 60 BPM 保护不导出）；支持本地多 Stack 保存与 `.json` 分享配方导入导出

**原生 Rust 加速引擎**
- 并行目录扫描、MD5 指纹、音频解码、波形/峰值生成、频谱特征与 BPM / 调性提取
- 覆盖真实多格式：WAV（8/16/24/32-bit）、MP3（CBR/VBR）、FLAC（16/24-bit）、OGG、M4A、AIFF，支持 ID3 / Vorbis 标签（BPM、TKEY）读取与调性归一化（`Am` → `Amin`）
- 损坏 / 截断文件自动标记 `is_corrupted`，不再卡死或中断扫描
- 未编译 Rust 二进制时自动回退 TypeScript 扫描/分析路径

**智能采样管理**
- 本地采样库自动扫描入库与文件夹实时监听同步
- 40+ 智能分类（鼓组、贝斯、合成器、音效等），支持标签、收藏、最近播放、播放列表与智能文件夹
- **列表 / 网格 / 波形行**三种视图，搜索关键词实时高亮，**与卡片列像素级对齐的排序表头**（名称 / 波形 / BPM / 调性 / 时长）
- **每行每卡都有饱满的真实波形**（直接读取预计算波形，不再显示假波形），已播放部分用主题品牌色点亮，**点击波形任意位置直接跳转试听**
- 详情面板带 **BPM / 调性 / 时长仪表卡**、可交互大波形（点击跳转、按住拖进 DAW）、标签、频谱特征与相似推荐

**本地与在线共用的底部全局播放栏**
- 在线采样播放时，**底部播放栏直接显示品牌蓝「在线」徽标、歌名、律动均衡器、真实解码波形与实时进度**
- 播放栏全套控件对在线采样同样有效：**播放/暂停、点击波形任意位置跳转、音量、倍速与循环开关**（A-B 区间状态机有意保留在引擎层 `playerStore` 与模组 `track` 状态契约中，供区间跳转、MIDI 循环同步与模组扩展使用；播放栏只暴露一键循环开关）
- **切回本地采样库页面后继续播放**；点击本地歌曲播放时自动接管并停止在线音频（两者互斥，绝不重叠串音）

**在线采样检索与强制协议门禁**
- **Splice 直连渠道（Splicerr 原生协议链路）**：直连公开检索接口 `surfaces-graphql.splice.com`，无需账号、Token 或中转站
- 原生完整筛选：**8 种排序**（相关度、热度、随机、最新、文件名、时长、调性、BPM）、升/降序切换、随机种子重摇、Loop / One-shot、**调性 + 大小调**（37 项）、BPM 区间、`tag_summary` **标签聚合胶囊**、**搜索自动补全**（键盘上下/回车/鼠标点击）
- 封面直显，S3 波形在主进程解压并做**首尾静音裁剪 + 能量包络降采样**（LRU 缓存），前端绘制 **Splice 式连续 SVG 包络波形**，**8 路并发拉取**秒级全部点亮
- 去扰预览 MP3 即时试听（内存 + 磁盘双缓存）；**下载或拖拽导出经去扰、裁掉 1105 采样编码延迟、Loop 按 BPM 整拍对齐的 16-bit PCM WAV**，按 `<包名>/<文件名>.wav` 归档
- 同时集成免费来源：**Freesound、Pixabay、SND.dev、Lotsofsounds**（Freesound / Pixabay 需用户自行填写 API Key）
- **强制协议门禁**：未勾选并同意版本化协议前，Splice 渠道的搜索、试听、波形、拖拽与下载在**主进程**全部强制拦截（`AGREEMENT_REQUIRED`）；同意记录本地持久化并与版本绑定，支持随时撤销，撤销后立即恢复锁定

**DAW 集成 — 全部东西都能拖进 DAW**
- 原生系统级文件拖拽（`webContents.startDrag`）覆盖**所有本地视图**：列表行、网格卡片、波形行、详情面板的大波形与「拖到 DAW」按钮、以及**多选批量拖拽**（选中 N 个一次拖入 N 个文件）
- **在线采样同样可直接拖入 DAW**：直接按住在线卡片（卡片上的点阵拖拽手柄或非按钮区域均可拖动），或按住**底部播放栏的拖拽手柄**拖动
- 后台提前把在线音频准备为本地真实文件（`userData/online-drag-cache` 缓存区），拖动发起时已就绪、即拖即用；Splice 自动导出 **16-bit WAV**，本地采样保持**原始格式不重编码**
- 安全设计：在线拖拽只向渲染层返回**不可伪造的 token**（`drag:start-prepared` 在主进程解析路径），不接受任意路径，并同样强制校验协议门禁
- AI 配置安全：AI API Key 仅以系统级加密（Electron `safeStorage` → Windows DPAPI / macOS 钥匙串 / Linux libsecret）保存在本机，不写入 localStorage 或导出配置；接口地址拒绝内网 / 链路本地 / CGNAT 网段（仅允许公网地址，以及 `localhost` 等本机回环供本地模型使用），并在发起请求前解析 DNS 校验全部 IP 且将连接钉在已校验 IP（防 DNS rebinding / SSRF）
- 模组沙箱：渲染层模组以原生 ES 模块加载（Blob URL `import()`，不再使用 `new Function` / `eval`），生产 CSP 已移除 `'unsafe-eval'` 与 `'unsafe-inline'`（仅放行 `blob:` 供模组原生 ESM 加载）；模组全局被收窄为受控门面（`window` 门面、只读 DOM 快照、净化事件对象、自动追踪的定时器/事件监听，直接访问 `electronAPI` / `fetch` / `localStorage` / `AudioContext` 会被拒绝），存储、网络与文件均经主进程按磁盘 manifest 权限与一次性能力令牌二次校验（`api.storage` 由主进程写入 `<userData>/mods-data/<modId>/kv.json`）
- 兼容 Ableton Live、FL Studio、Logic Pro、Cubase、Studio One、Reaper 等所有支持文件拖放的 DAW

**页面比例与布局自定义（拖拽实时预览）**
- 点击顶部工具栏的**分栏布局图标**打开
- 支持调节：**界面缩放比例**（80%–125% 原生缩放）、**侧边栏宽度**、**详情面板宽度**、**列表行高/密度**、**播放栏高度**、**圆角大小**
- **在右侧预览画布上直接拖动彩色手柄**（侧栏右缘、详情左缘、首行下缘、播放栏上缘），预览和背后的真实页面**同步实时变化**
- 4 套快速预设（标准默认 / 紧凑高效 / 舒适宽屏 / 大屏高可读），支持**恢复默认**、**取消回滚**（完整还原打开前快照）与**保存应用**（跨重启持久化）

**Precision Audio 精密音频工作站设计系统**
- 全局统一走**主题令牌与 CSS 变量**：半透明发丝边框、清晰的四阶表面层级（去除脏乱的彩色大光团）、统一聚焦光圈
- 仅保留 **浅色 / 深色** 两种原生磨砂玻璃模式，默认浅色，遵循「单一系统蓝、一个表面一个 tint」的克制原则（系统蓝 `#007AFF` / `#0A84FF`、单一中性表面底色，无彩色大光团），Ant Design 组件跟随主题变量同步换肤
- 矢量品牌 Logo、等宽对齐的 BPM / 调性 / 时间数字、`<kbd>` 立体键帽、统一推子滑块，**全软件纯内联 SVG 图标（零 emoji）**
- 重构顶栏（新增带文字的「打击垫 / 步进音序器」工作室入口）、侧栏（顶部快捷导航 + 主导入按钮）、**左侧导航栏式设置中心（缩略窗口主题预览画廊）**、规则编辑器、协议弹窗、帮助/文档与新手引导卡片

**库乐队式紧凑步进音序器与手感打击垫**
- **致敬 Apple GarageBand 的紧凑叠排矩阵**：30px 步进格、行间距仅 2px（约 32px 行距），单行紧凑轨道头，拍首刻度线 + 小节明暗交替底色，格子挨得紧也能一眼数清拍子
- **按住拖动连续刷格**：在空格上按住左键拖动连续**刷入音符**，在亮格上按住左键拖动连续**擦除**（一次笔画同一格只翻转一次），同样支持单击与键盘回车/空格操作
- 轨道专属配色、全宽弹性列宽、Loop 轨道波形与底部混音台抽屉
- **9 键彩色触觉打击垫**（`QWE / ASD / ZXC`）：物理按压反馈、默认只显示精简 **VOL / PAN** 推子、一键展开 **Pitch / Delay / Reverb** 精调抽屉，折叠步进音序器，**9 个垫一屏完整呈现**
- **11 种语言**：中文、英语、日语、韩语、德语、法语、西班牙语、意大利语、葡萄牙语、俄语、维吾尔语 —— 11 种语言均为完整 675 键（由语言键一致性测试守护）

### 界面截图

<div align="center">

| 主曲库与详情面板 | 侧栏分类导航 |
|:---:|:---:|
| <img src="screenshots/main-library.png" width="480"> | <img src="screenshots/category-tree.png" width="170"> |

| 在线采样（Splice 直连） | 设置与主题预览 |
|:---:|:---:|
| <img src="screenshots/online-samples.png" width="480"> | <img src="screenshots/settings-themes.png" width="480"> |

| 手感打击垫 | 紧凑步进音序器（按住刷格） |
|:---:|:---:|
| <img src="screenshots/drum-pad.png" width="480"> | <img src="screenshots/step-sequencer.png" width="480"> |

| Stacks 灵感叠层（紧凑层编辑器） | AI 选样（在线来源） |
|:---:|:---:|
| <img src="screenshots/stacks-editor.png" width="480"> | <img src="screenshots/ai-online-finder.png" width="480"> |

</div>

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
pnpm test        # Vitest 单元测试（354 项）
pnpm test:coverage # Vitest 单元测试并生成 v8 覆盖率报告（./coverage）
pnpm test:e2e    # Playwright Electron 端到端测试（需先执行 `pnpm exec vite build`）
```

`scripts/bench/` 内提供真实 Electron 基准与端到端回归脚本（导入速度、Splicerr 直连门禁与导出、全局播放栏与拖拽进 DAW），历史实测数据见 `docs/PERFORMANCE_EVALUATION_2026-12-23.md`（归档快照，其中的测试数量与主题口径为当时数据，请以本文为准）。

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

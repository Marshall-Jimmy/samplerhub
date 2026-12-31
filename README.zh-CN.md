<!-- markdownlint-disable MD033 MD041 -->
<a id="top"></a>

<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/hero-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/readme/hero-light.svg" />
  <img src="docs/assets/readme/hero-dark.svg" width="100%" alt="Jima's SamplerHub — 面向音乐制作人的 AI 智能采样管理与 Loop 叠层工作站" />
</picture>

<br /><br />

<p>
  <a href="CHANGELOG.md"><img src="https://img.shields.io/badge/Release-v1.2.0-0A84FF?style=flat-square&logo=github&logoColor=white" alt="Release v1.2.0" /></a>
  <a href="https://github.com/Marshall-Jimmy/samplerhub/stargazers"><img src="https://img.shields.io/github/stars/Marshall-Jimmy/samplerhub?style=flat-square&color=0D9488&label=Stars" alt="GitHub Stars" /></a>
  <a href="https://github.com/Marshall-Jimmy/samplerhub/actions/workflows/ci.yml"><img src="https://github.com/Marshall-Jimmy/samplerhub/actions/workflows/ci.yml/badge.svg" alt="CI Status" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-34D399?style=flat-square" alt="License MIT" /></a>
  <a href="https://github.com/Marshall-Jimmy/samplerhub/releases"><img src="https://img.shields.io/badge/Platform-Windows%20%7C%20macOS-1E293B?style=flat-square" alt="Platforms" /></a>
</p>

<p>
  <a href="https://electronjs.org"><img src="https://img.shields.io/badge/Electron-44-47848F?style=flat-square&logo=electron&logoColor=white" alt="Electron 44" /></a>
  <a href="rust-core/"><img src="https://img.shields.io/badge/Rust-Core%20Engine-0F172A?style=flat-square&logo=rust&logoColor=white" alt="Rust Core" /></a>
  <a href="https://react.dev"><img src="https://img.shields.io/badge/React-18-61DAFB?style=flat-square&logo=react&logoColor=black" alt="React 18" /></a>
  <a href="https://typescriptlang.org"><img src="https://img.shields.io/badge/TypeScript-5.4-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript 5.4" /></a>
  <a href="#测试与质量门禁"><img src="https://img.shields.io/badge/Tests-412%20Passed-059669?style=flat-square&logo=vitest&logoColor=white" alt="412 Tests Passed" /></a>
  <a href="src/i18n/locales/"><img src="https://img.shields.io/badge/i18n-11%20语言-0284C7?style=flat-square" alt="11 Languages" /></a>
</p>

<p>
  <a href="README.md">English</a> · <strong>简体中文</strong>
  &nbsp;&nbsp;|&nbsp;&nbsp;
  <a href="#核心亮点">核心亮点</a> · <a href="#界面预览">界面预览</a> · <a href="#架构与信号链路">架构</a> · <a href="#快速开始">快速开始</a> · <a href="#快捷键">快捷键</a> · <a href="CHANGELOG.md">更新日志</a> · <a href="docs/modding-guide.md">模组开发指南</a>
</p>

<br />

<img src="screenshots/main-library.png" width="920" alt="Jima's SamplerHub 主曲库工作台" />

<sub><em>在 Apple HIG 磨砂玻璃桌面工作台中，将本地智能曲库、真实预计算波形、即时筛选与原生拖进 DAW 融为一体。</em></sub>

</div>

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/divider-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/readme/divider-light.svg" />
  <img src="docs/assets/readme/divider-dark.svg" width="100%" alt="" />
</picture>

<a id="核心亮点"></a>

## 为什么做 SamplerHub？

多数采样管理工具止步于文件夹浏览器。**Jima's SamplerHub** 把高速本地索引、Splice 优先的在线选样、整拍锁相 **8 层 Stacks 灵感叠层** 与全场景 **原生拖进 DAW** 整合进同一个桌面工作站，并由 **Rust 原生音频分析引擎** 驱动。

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>Stacks 8 层灵感叠层引擎</h3>
      <p>从一句灵感描述、曲风模板或拖入本地 Loop 出发，在一屏内快速搭出整拍锁相编曲。</p>
      <ul>
        <li><strong>单层锁定与解锁重摇</strong> — 锁住好听的轨，一键换掉其余层</li>
        <li><strong>可停靠选样抽屉</strong> — 不离开 Stacks 即可浏览 Splice 与本地 Loop</li>
        <li><strong>行内微混音台与电平表</strong> — 静音、排他 Solo、推子与实时电平</li>
        <li><strong>可点击小节时间线</strong> — BPM <code>±1</code> 微调、12 根音大小调选择器、主音量</li>
        <li><strong>按小节录音与免费导出</strong> — Stems ZIP 或 16-bit 48 kHz 混音 WAV</li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <h3>在线采样发现与自动去重入库</h3>
      <p>像翻本地唱片箱一样逛在线采样，跨源收藏，一键落盘到本地曲库并自动去重。</p>
      <ul>
        <li><strong>需手动开启的实验性 Splice 直连渠道</strong> — 默认关闭，需在「设置 → 通用」手动开启，并经过主进程版本化协议门禁</li>
        <li><strong>免费多源聚合</strong>：Freesound、Pixabay、SND.dev、LotsOfSounds</li>
        <li><strong>跨源收藏夹</strong> + 一键<strong>自动去重</strong>入库（<code>onlineImportDedup</code>）</li>
        <li><strong>搜索历史与筛选预设</strong> — 一键复用 BPM / 调性 / 曲风组合</li>
        <li><strong>Stacks 实时联动横幅</strong> — 在线 Loop 直接送进当前 Stack 同步试听</li>
      </ul>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>原生 Rust 音频核心引擎</h3>
      <p><code>rust-core/</code> 提供并行扫描与稳健解码，大曲库入库不卡顿界面。</p>
      <ul>
        <li><strong>并行目录扫描</strong>（<code>rayon</code>）与 MD5 去重指纹计算</li>
        <li><strong>多格式解码</strong>（<code>symphonia</code>）：WAV、MP3、FLAC、OGG、M4A、AIFF</li>
        <li><strong>标签与特征提取</strong>：<code>lofty</code> 元数据、波形峰值、BPM 与调性估算</li>
        <li><strong>去延迟 16-bit WAV</strong> 编码（<code>mp3-wav</code>），整拍对齐无前导静音</li>
        <li><strong><code>catch_unwind</code> 故障隔离</strong> + 无缝 TypeScript 自动回退</li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <h3>工作室套件与原生拖进 DAW</h3>
      <p>所有页面统一采用 Apple HIG 浅/深磨砂玻璃设计系统，按专业音频软件标准打磨。</p>
      <ul>
        <li><strong>全场景原生系统拖拽</strong>直入 Ableton、FL Studio、Logic、Cubase、Reaper、Bitwig</li>
        <li><strong>AI 智能选样</strong>支持本地曲库、在线采样或混合检索</li>
        <li><strong>按住刷格步进音序器</strong>与一屏 <strong>9 键手感打击垫</strong></li>
        <li><strong>音高移调器</strong>与拖拽实时预览<strong>布局定制器</strong></li>
        <li><strong>原生 ESM 模组沙箱</strong>，严格 CSP 与主进程能力令牌隔离</li>
      </ul>
    </td>
  </tr>
</table>

---

## 核心功能详解

### Stacks 专业工作流（重构升级）
- **无缝整拍变速变调**：独立 Web Worker 离主线程执行 WSOLA 变速变调与折返交叉淡化，单次 BPM 拖动只记一步撤销，非种子层默认 `0.5x` 线性混音平衡。
- **跨页不中断灵感**：播放中切页显示可关闭浮动迷你控制条；在线库开启「同步试听」即可把兼容 Loop 按当前 BPM/调性叠进来试听，普通试听自动暂停 Stack 绝不串音。
- **在线源跨重启自愈**：持久化资产索引 + 按文件名回查，过期签名 URL 与 `403`/`401` 自动刷新重试。
- **完全免费的本地导出**：BPM/调性对齐的分轨 Stems ZIP（附清单与授权说明）、原始采样 ZIP、16-bit 48 kHz 立体声混音 WAV（低于 60 BPM 保护），支持多 Stack 本地保存与 `.json` 配方导入导出。

### 智能曲库、全局播放栏与在线浏览
- **智能曲库**：文件夹实时监听、重复检测、40+ 分类体系、智能文件夹、播放列表、标签、可排序表头、每行每卡真实可点击跳转波形，以及带 BPM/调性/时长仪表卡与相似采样雷达的详情面板。
- **在线采样浏览（Splice 为需手动开启的实验性渠道）**：8 种排序、37 项调性+大小调、BPM 区间、标签胶囊、搜索自动补全、8 路并发 SVG 包络波形，以及去 1105 采样延迟并按 BPM 整拍对齐的 16-bit WAV 导出；Splice 直连默认关闭，需在「设置 → 通用」开启并在应用内同意协议后才可使用——配合跨源收藏、筛选预设与基于内容哈希的自动去重入库。
- **统一音频状态机**：本地与在线共用底部播放栏（Howler / Web Audio），支持点击波形跳转、音量、倍速、循环开关与严格互斥播放。

### Apple HIG 视觉体系、创作工具与多语言
- **磨砂玻璃浅/深双主题**：统一语义令牌（`--status-*`、`--ui-*`）、全站一致的 `<LineIcon>` 图标语言与收敛统一的 `feedback` 提示/确认交互层（由自动化测试长期守卫）。
- **工作室工具**：库乐队式按住刷格**步进音序器**（30px 步进格、2px 间距、底部混音抽屉）、**9 键触觉打击垫**（`QWE / ASD / ZXC`，含 Pitch/Delay/Reverb 抽屉）以及**实时布局定制器**（80%–125% 缩放、侧栏/详情宽、行高、圆角，内置 4 套预设并支持回滚）。
- **11 种完整语言（各 1,512 键）**：简体中文、英语、日语、韩语、德语、法语、西班牙语、意大利语、葡萄牙语（巴西）、俄语、维吾尔语 —— 由自动化测试保证零缺键。

---

<a id="界面预览"></a>

## 界面预览

<div align="center">

<table>
  <tr>
    <td width="50%" align="center">
      <img src="screenshots/stacks-editor.png" width="440" alt="Stacks 灵感叠层编辑器" />
      <br /><strong>Stacks 灵感叠层</strong><br />
      <sub>8 层整拍锁相编辑器，含锁定、微混音台与小节时间线</sub>
    </td>
    <td width="50%" align="center">
      <img src="screenshots/online-samples.png" width="440" alt="在线采样浏览" />
      <br /><strong>在线采样（Splice 直连）</strong><br />
      <sub>筛选预设、跨源收藏、自动去重与 Stacks 联动试听</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="screenshots/ai-online-finder.png" width="440" alt="AI 智能选样" />
      <br /><strong>AI 智能选样</strong><br />
      <sub>按氛围检索本地曲库、在线采样或混合来源</sub>
    </td>
    <td width="50%" align="center">
      <img src="screenshots/settings-themes.png" width="440" alt="设置与主题预览" />
      <br /><strong>设置中心与主题画廊</strong><br />
      <sub>Glass 浅/深主题、实时布局定制器与快捷键映射</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="screenshots/drum-pad.png" width="440" alt="手感打击垫" />
      <br /><strong>9 键触觉打击垫</strong><br />
      <sub>一屏彩色力度垫，含 VOL/PAN 推子与效果器抽屉</sub>
    </td>
    <td width="50%" align="center">
      <img src="screenshots/step-sequencer.png" width="440" alt="紧凑步进音序器" />
      <br /><strong>按住刷格步进音序器</strong><br />
      <sub>30px 紧凑格、拖动连续刷写/擦除与 Loop 轨道</sub>
    </td>
  </tr>
</table>

<details>
<summary><strong>查看更多界面（分类树与曲库统计分析）</strong></summary>
<br />
<table>
  <tr>
    <td width="50%" align="center">
      <img src="screenshots/category-tree.png" width="440" alt="采样分类树" />
      <br /><strong>40+ 智能分类体系</strong><br />
      <sub>自动分类树、智能文件夹与标签管理</sub>
    </td>
    <td width="50%" align="center">
      <img src="screenshots/sample-stats.png" width="440" alt="采样统计分析" />
      <br /><strong>曲库统计与洞察</strong><br />
      <sub>格式、BPM 与调性分布一览</sub>
    </td>
  </tr>
</table>
</details>

</div>

---

<a id="架构与信号链路"></a>

## 架构与信号链路

```mermaid
flowchart LR
  subgraph Sources["采样来源"]
    L["本地监视文件夹"]
    O["在线渠道 (Splice / 免费源)"]
  end

  subgraph Core["主进程与原生核心"]
    R["Rust 核心 (rayon / symphonia / lofty)"]
    DB["SQLite + FTS5 + 自动去重"]
    G["协议门禁 & safeStorage"]
  end

  subgraph Studio["渲染层工作站"]
    LIB["智能曲库 & AI 选样"]
    STK["Stacks 引擎 (WSOLA Worker)"]
    PL["全局播放栏 (Howler / Web Audio)"]
  end

  subgraph Out["输出与协作"]
    DAW["原生系统拖进 DAW"]
    EXP["Stems ZIP / 48 kHz WAV"]
  end

  L --> R --> DB --> LIB
  O --> G --> DB
  G --> LIB
  LIB --> STK
  LIB --> PL
  STK --> PL
  LIB --> DAW
  STK --> DAW
  STK --> EXP
```

### 技术栈

| 层级 | 技术选型 |
| :--- | :--- |
| **桌面容器** | Electron 44（`contextIsolation`、`sandbox`、白名单预加载 IPC） |
| **前端与视觉** | React 18 · TypeScript 5.4 · TailwindCSS v4 · Ant Design 5 · Apple HIG Glass CSS Modules |
| **状态与数据** | Zustand · TanStack React Query · SQLite（`better-sqlite3` + Drizzle ORM + FTS5） |
| **音频引擎** | Howler · Web Audio API · Tone.js · Meyda · Essentia.js · Web Worker WSOLA |
| **原生核心** | Rust（`rust-core/`）：`rayon` · `symphonia` · `lofty` |
| **测试与工程化** | Vitest（412 项测试）· Playwright E2E · ESLint（`--max-warnings 0`）· `cargo clippy` · Ruff |

<details>
<summary><strong>安全、隐私与沙箱工程保障</strong></summary>

- **系统级凭据加密**：AI、Freesound、Pixabay API Key 全部走操作系统加密存储（Electron `safeStorage` -> Windows DPAPI / macOS Keychain / Linux libsecret），不写入 `localStorage`，配置导入/导出自动脱敏。
- **防 SSRF / DNS Rebinding**：AI 接口拒绝内网、链路本地与 CGNAT 网段（允许公网地址及 `localhost` 本地模型），请求前解析 DNS 校验并将连接钉在已验证 IP 上。
- **原生 ESM 模组沙箱**：模组以原生 ES 模块（`blob:`，零 `eval`/`new Function`）运行在受控词法作用域内，配备只读 DOM 快照、净化事件对象、主进程一次性能力令牌与主进程 KV 存储。生产 CSP 已移除 `'unsafe-eval'` 与 `'unsafe-inline'`。详见 [模组开发指南](docs/modding-guide.md)。
- **协议安全边界**：`local-audio://` 强制 `realpath` 校验监视目录白名单；`online-preview://` 提供带 HTTP `Range`/`206` 的受控预览流。
- **静态回归守卫**：`test/utils/feedback.test.ts` 长期阻止越权直调 `sonner` 与 `Modal.confirm`；`test/styles/styleArchitecture.test.ts` 守卫样式分层架构。

</details>

---

<a id="快速开始"></a>

## 快速开始

### 方式一：下载预构建安装包

1. 前往 [GitHub Releases](https://github.com/Marshall-Jimmy/samplerhub/releases)。
2. 下载对应平台安装包：
   - **Windows (x64)**：`Jima's SamplerHub_<version>_Setup.exe` 或绿色便携版 `Portable.exe`
   - **macOS (Apple Silicon / Intel，macOS 12+)**：`Jima's SamplerHub_<version>.dmg`
3. 启动并添加你的本地采样文件夹即可开始使用。

> [!NOTE]
> **系统要求**：Windows 10/11 (x64) 或 macOS 12+，最低 4 GB 内存（推荐 8 GB），约 500 MB 磁盘空间。可选 Python 3.9–3.12 仅在使用本地 CLAP/PANNs 语义推理时需要，缺省时优雅降级且绝不自动安装依赖。

### 方式二：从源码构建

```bash
git clone https://github.com/Marshall-Jimmy/samplerhub.git
cd samplerhub
pnpm install
pnpm rust:build   # 可选但推荐：编译 Rust 原生加速器
pnpm dev          # 开发模式启动
pnpm build        # 生产构建并打包安装程序
```

---

<a id="测试与质量门禁"></a>

## 真实环境实测对比

2026-12-31，同一台 Windows 11 笔记本（Intel Core i7-14700HX，20 核 28 线程，15.8 GB 内存），用同一组本地真实采样文件夹 `D:/BaiduNetdiskDownload` 与 `D:/Samples` 同场对比。对照组：**ADSR Sample Manager 1.5.1**（官方免费版，ADSR LTD Authenticode 签名；新版已改为付费分发）。

| 项目 | Jima's SamplerHub | ADSR Sample Manager 1.5.1 |
| :--- | :--- | :--- |
| 入库文件数 | 12,946 | 13,886 |
| 冷扫描 + 入库 | **合计 3.94 秒**（3,971 个用 1.66 秒 + 8,975 个用 2.28 秒） | **4 分 03 秒**（首个库 5,109 个，空库）；**约 35 秒**（第二库 8,776 个，热库，含应用启动） |
| 扫描完成即可用 | **23 毫秒**出首屏行，`kick` 立即可搜（1,009 条） | 必须等整个入库进度条走完 |
| 搜索 `kick` | **中位数 11.3 毫秒**（IPC 往返，返回 200 条，FTS5） | 首次 **136 毫秒**（`Count Took 72` + `Search Took 64`，556 条）/ 再次 **54 毫秒**（`7 + 47`） |
| 元数据分析（BPM / 调性 / 波形） | **106.7 秒**分析完全部 12,946 个（Rust 并行，约 121 个/秒） | 扫描后剩余 11,952 个再用 **18 分 27 秒**（单分析线程，约 10.8 个/秒） |
| 无变更热重扫 | **325 毫秒**（8,975 个） | 启动时刷新任务（未单独隔离同口径数字） |
| 内存 | 主进程峰值 266 MB（Electron） | 工作集约 119 MB（原生应用） |

**测量口径**
- SamplerHub：由 `scripts/bench/real-world-bench.mjs --fresh` 在隔离的 `userData` 目录下驱动 Electron 构建版实测。入库 = `scan:start` IPC 到 DB 落库；搜索 = 5 次 `samples:search` IPC 往返中位数；元数据 = BPM/调性/波形任务全部完成。
- ADSR：取其自身日志（`%APPDATA%\ADSR\SampleManager_*.txt` 的 `AddLibrary` 事件与 `LocalSearchService:: Count/Search Took`）并每 2 秒轮询 `adsr.db3`。其 `kick` 为应用内部 SQL 耗时（不含界面绘制）；SamplerHub 的 11.3 ms 为渲染层→主进程完整 IPC 往返（含 SQL）。
- 收录数略有差异源于两工具支持的容器与边缘文件不同：SamplerHub 支持 WAV/MP3/FLAC/OGG/AIFF/M4A/MIDI（跳过了 Waves 安装器内的 `.previews/*.nksf.ogg` 与 311 个 `.aif`），ADSR 只索引 WAV/OGG/MP3/AIFF。另外 ADSR 的 `kick` 只匹配文件名（556 条），SamplerHub FTS 同时匹配文件名与标签（1,009 条）。

**结论**：同样的两个真实采样文件夹，SamplerHub 冷扫描入库比 ADSR 1.5.1 快一个数量级以上（两库合计 **3.94 秒** vs ADSR 首库就要 **4 分 03 秒**），扫描后 **23 毫秒**即可搜索，搜索快 **4.8–12 倍**，全量 BPM/调性分析快约 **10 倍**；代价是 Electron 架构内存更高（266 MB vs 119 MB）。

## 测试与质量门禁

| 命令 | 说明 |
| :--- | :--- |
| `pnpm typecheck` | TypeScript 严格类型检查（`tsc --noEmit`） |
| `pnpm lint` | ESLint 静态检查（`src`、`electron`、`shared`，加上 `test`、`drizzle`、`mods`、`scripts` 与配置文件，**`--max-warnings 0`**） |
| `pnpm test` | Vitest 单元测试（**69 文件 / 412 项测试通过**） |
| `pnpm test:coverage` | 生成 v8 覆盖率报告（`./coverage`） |
| `pnpm rust:test` | Rust 原生引擎单元测试（BPM / 调性 / 静音检测） |
| `pnpm rust:lint` | `cargo clippy --all-targets -- -D warnings` |
| `pnpm test:e2e` | Playwright Electron 端到端测试（需先 `pnpm exec vite build`） |

真实 Electron CDP 基准测试位于 `scripts/bench/`，历史实测快照归档于 [docs/archive/PERFORMANCE_EVALUATION_2026-12-23.md](docs/archive/PERFORMANCE_EVALUATION_2026-12-23.md)。

---

<a id="快捷键"></a>

<details>
<summary><strong>常用快捷键（可在「设置 → 快捷键」自定义）</strong></summary>

| 快捷键 | 功能 |
| :--- | :--- |
| `Space` | 播放 / 暂停 |
| `Up` / `Down` | 上下移动选中项 |
| `Enter` | 播放选中采样 |
| `F` | 收藏 / 取消收藏 |
| `Ctrl + K` / `Ctrl + F` | 聚焦搜索框 |
| `Ctrl + Shift + F` | 展开 / 收起筛选面板 |
| `Ctrl + A` | 全选 |
| `Ctrl + Left` / `Ctrl + Right` | 上一条 / 下一条采样 |
| `Ctrl + Up` / `Ctrl + Down` | 音量加 / 减 |
| `Ctrl + Z` / `Ctrl + Shift + Z` | 撤销 / 重做 |
| `Escape` | 关闭弹窗 / 清除选中 |

</details>

<details>
<summary><strong>仓库目录结构</strong></summary>

```text
samplerhub/
├── src/                  # React 渲染层：页面、组件、状态库、服务、Glass 样式与 11 种语言包
├── electron/             # 主进程、预加载桥、IPC 处理器、自动去重入库与自定义协议
├── rust-core/            # 原生 Rust 并行扫描、解码、BPM/调性与波形分析核心
├── shared/               # 跨进程共享 TypeScript 类型与 IPC 契约
├── mods/                 # 内置与示例沙箱化 ES 模块模组
├── test/                 # Vitest 单元测试与静态回归守卫（69 文件 / 412 项）
├── docs/                 # 模组开发指南、README 自适应 SVG 素材与架构文档
└── scripts/bench/        # Electron CDP 性能基准测试脚本
```

</details>

---

> [!IMPORTANT]
> **Splice 实验性渠道、在线音质与版权边界说明**
>
> - **Splice 直连是默认关闭的实验性功能**，仅限个人试听、学习与选购评估。需在「设置 → 通用 → 实验性功能：Splice 直连」手动开启，并在应用内阅读、同意带版本号的协议后才能使用。该渠道直连 Splice 的公开检索接口，与 Splice 没有任何合作、授权或背书关系；使用它可能违反 Splice 服务条款，存在账号被限制或封停、接口随时变更或失效、版权争议等风险，请自行评估并承担，不要将其用于任何生产流程。
> - 该渠道获取的是 Splice 公开的 **128 kbps 预览编码**（`preview_mp3`）。下载与拖拽导出的是该预览音频去延迟并按整拍对齐后的 **16-bit PCM WAV 封装**，**并非母带无损 WAV**，不提供任何订阅权益、积分或整包下载。
> - 采样版权归原创作者与版权方所有。在线预览渠道仅用于个人试听、学习与选购评估；商业使用或正式发行前，请自行向 Splice 或版权方取得合法授权。免费渠道（Freesound、Pixabay、SND.dev、LotsOfSounds）是始终可用的合法替代方案。

---

<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/divider-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/readme/divider-light.svg" />
  <img src="docs/assets/readme/divider-dark.svg" width="100%" alt="" />
</picture>

<br />

<p>
  <a href="LICENSE">MIT License</a> ·
  <a href="CHANGELOG.md">更新日志</a> ·
  <a href="PRIVACY.md">隐私说明</a> ·
  <a href="THIRD_PARTY_NOTICES.md">第三方声明</a> ·
  <a href="SECURITY.md">安全策略</a> ·
  <a href="docs/modding-guide.md">模组开发指南</a> ·
  <a href=".github/CONTRIBUTING.md">参与贡献</a>
</p>

<p><sub>Made with precision and passion by <a href="https://github.com/Marshall-Jimmy">Marshall-Jimmy</a></sub></p>

<p><a href="#top">↑ 返回顶部</a></p>

</div>

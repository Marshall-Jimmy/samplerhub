<!-- markdownlint-disable MD033 MD041 -->
<div align="center">

<img src="public/appIcon_256.png" width="112" alt="SamplerHub Logo" />

# Jima's SamplerHub

> 面向音乐制作人的 AI 智能采样管理与 Loop 叠层工作站

[![Release](https://img.shields.io/badge/Release-v1.1.0-007AFF?style=flat-square)](CHANGELOG.md)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg?style=flat-square)](LICENSE)
[![CI](https://github.com/Marshall-Jimmy/samplerhub/actions/workflows/ci.yml/badge.svg)](https://github.com/Marshall-Jimmy/samplerhub/actions/workflows/ci.yml)
[![Electron](https://img.shields.io/badge/Electron-44-47848F?style=flat-square&logo=electron&logoColor=white)](https://electronjs.org)
[![Rust](https://img.shields.io/badge/Rust-Core_Engine-000000?style=flat-square&logo=rust&logoColor=white)](rust-core/)
[![React](https://img.shields.io/badge/React-18-61DAFB?style=flat-square&logo=react&logoColor=black)](https://react.dev)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.4-3178C6?style=flat-square&logo=typescript&logoColor=white)](https://typescriptlang.org)

[English](README.md) · **简体中文** · [更新日志](CHANGELOG.md) · [模组开发指南](docs/modding-guide.md)

<br />

<img src="screenshots/main-library.png" width="880" alt="Jima's SamplerHub 主曲库界面" />

</div>

---

## 为什么做 SamplerHub？

多数采样管理工具止步于文件夹浏览器。**Jima's SamplerHub** 把本地采样库、在线采样发现、整拍锁相 Loop 叠层（**Stacks**）与全场景 **原生拖进 DAW** 整合进同一个桌面工作站，并由 **Rust 原生音频分析引擎** 驱动。

- **找样极快**：Rust 并行扫描 + SQLite FTS5 全文检索 + 40+ 智能分类体系 + 可选本地语义搜索（CLAP/PANNs 或 ONNX 文本向量）。
- **当场叠出灵感**：内置 8 层紧凑 **Stacks 灵感叠层**，整拍锁相变速变调、边放边逛同步试听、麦克风按小节录音叠层，本地免费导出 Stems ZIP 与 48 kHz 混音 WAV。
- **万物皆可拖进 DAW**：列表、网格、波形行、详情面板、多选批量、在线卡片和底部播放栏全部支持原生系统拖拽，直入 Ableton Live、FL Studio、Logic Pro、Cubase、Studio One、Reaper、Bitwig。
- **真正按音频软件标准打磨**：浅/深两套磨砂玻璃 Precision Audio 设计系统、全站真实预计算波形、库乐队式按住刷格步进音序器、一屏 9 键手感打击垫、原生 ESM 模组沙箱与系统级加密凭据存储。

---

## 核心功能

### Stacks 灵感叠层 & AI 在线选样

- **一屏看全的极简 8 层编辑器**：空状态只有曲风选项卡、一句描述输入框与本地 Loop 拖放区；生成后一屏展示最多 8 层——角色标签、真实波形、与底部播放栏一致的 `VolumeControl`、排他 Solo（`S`）、换层、删除与默认种子锁。
- **无缝接缝与专业手感规则**：独立 Web Worker 离主线程 WSOLA 变速变调 + 折返交叉淡化；单次 BPM 拖动只记一步撤销，非种子层默认 `0.5x` 线性混音平衡，音量归零自动静音。
- **边放边逛 + 录音叠层**：播放中切页显示可关闭浮动迷你控制条；在线库开启「同步试听」即可把兼容 Loop 按当前 BPM/调性叠进来试听，普通试听自动暂停 Stack 绝不串音；支持麦克风按小节录音叠成新层。
- **在线源跨重启自愈**：持久化资产索引 + 按文件名匿名回查，过期签名 URL 和 403/401 自动刷新重试。
- **本地免费导出（无需订阅/积分）**：BPM/调性对齐的分轨 Stems ZIP（附清单与授权说明）、原始采样 ZIP、16-bit 48 kHz 立体声混音 WAV（低于 60 BPM 保护），支持本地多 Stack 保存与 `.json` 配方导入导出。
- **多来源 AI 选样**：可在「本地曲库 / 在线采样 / 本地 + 在线」间自由切换，聚合 Splice（受主进程协议门禁保护）、LotsOfSounds、Freesound 与 Pixabay。

### 原生 Rust 加速引擎（`rust-core/`）

- 并行目录扫描（`rayon`）、MD5 去重指纹、多格式解码（`symphonia`：WAV 8/16/24/32-bit、MP3 CBR/VBR、FLAC 16/24-bit、OGG、M4A、AIFF）、ID3/Vorbis 标签解析（`lofty`）、波形/峰值生成、频谱特征、BPM/调性估算（`Am` -> `Amin`）以及去延迟 16-bit WAV 编码（`mp3-wav`）。
- 单文件 `catch_unwind` 隔离损坏或截断音频（标记 `is_corrupted`），绝不拖垮整批扫描。
- 未编译二进制或设置 `SAMPLERHUB_DISABLE_RUST=1` 时自动无缝回退到 TypeScript 路径。

### 智能曲库、全局播放栏与原生拖进 DAW

- **智能采样库**：文件夹实时监听同步、重复检测、40+ 分类、智能文件夹、播放列表、标签、像素级对齐排序表头、每行每卡真实可点击跳转波形，以及带 BPM/调性/时长仪表卡与相似采样雷达的详情面板。
- **本地与在线共用的底部播放栏**：统一 Howler / Web Audio 状态机，完整支持播放/暂停、点波形跳转、音量、倍速、循环开关，切回本地库不中断播放，点击本地采样自动互斥接管。
- **全场景原生拖进 DAW**：`webContents.startDrag` 覆盖所有本地视图（保持原格式零重编码）、多选批量拖拽、在线卡片与播放栏拖拽手柄（后台预备本地文件 + 主进程不可伪造 token）。

### 在线采样发现与强制协议门禁

- **Splice 直连渠道**：直连公开检索接口，支持 8 种排序、37 项调性+大小调、BPM 区间、标签胶囊、搜索自动补全、8 路并发 SVG 包络波形，以及去 1105 采样编码延迟并按 BPM 整拍对齐的 16-bit WAV 预览导出。
- **免费来源**：集成 Freesound、Pixabay、SND.dev、LotsOfSounds（Freesound / Pixabay API Key 走系统加密存储）。
- **主进程强制协议门禁**：未显式勾选同意版本化协议前，Splice 检索、试听、波形、拖拽与下载全部在主进程拦截（`AGREEMENT_REQUIRED`），同意记录支持随时撤销。

### 工作室工具、实时布局定制与多语言

- **库乐队式紧凑步进音序器**：30px 步进格、2px 紧贴行距、拍首刻度线，按住鼠标左键拖动即可连续刷入或擦除音符，配 Loop 轨与底部混音台抽屉。
- **9 键触觉打击垫**（`QWE / ASD / ZXC`）：一屏完整呈现 9 个彩色力度垫，精简 VOL/PAN 推子 + 可展开 Pitch/Delay/Reverb 精调抽屉。
- **拖拽实时预览布局定制**：在实时预览画布上直接拖动彩色手柄，同步调节界面缩放（80%–125%）、侧栏宽度、详情宽度、行高、播放栏高度与圆角，内置 4 套预设并支持取消回滚。
- **11 种完整语言**：简体中文、英语、日语、韩语、德语、法语、西班牙语、意大利语、葡萄牙语、俄语、维吾尔语 —— 全部对齐完整 675 键并由自动化测试守护。

---

## 界面截图

<div align="center">

| Stacks 灵感叠层 | 在线采样（Splice 直连） |
| :---: | :---: |
| <img src="screenshots/stacks-editor.png" width="440" alt="Stacks 灵感叠层编辑器" /> | <img src="screenshots/online-samples.png" width="440" alt="在线采样浏览" /> |

| AI 选样（在线来源） | 设置中心与主题预览 |
| :---: | :---: |
| <img src="screenshots/ai-online-finder.png" width="440" alt="AI 选样" /> | <img src="screenshots/settings-themes.png" width="440" alt="设置与主题预览" /> |

| 手感打击垫 | 紧凑步进音序器（按住刷格） |
| :---: | :---: |
| <img src="screenshots/drum-pad.png" width="440" alt="手感打击垫" /> | <img src="screenshots/step-sequencer.png" width="440" alt="紧凑步进音序器" /> |

</div>

---

## 安装与构建

### 下载预构建安装包

1. 前往 [GitHub Releases](https://github.com/Marshall-Jimmy/samplerhub/releases)。
2. 下载对应平台安装包：
   - **Windows (x64)**：`Jima's SamplerHub_<version>_Setup.exe` 或绿色便携版 `Portable.exe`
   - **macOS (Apple Silicon / Intel，macOS 12+)**：`Jima's SamplerHub_<version>.dmg`

> **系统要求**：Windows 10/11 (x64) 或 macOS 12+，最低 4 GB 内存（推荐 8 GB），应用占用约 500 MB。可选 Python 3.9–3.12 仅在使用本地 CLAP/PANNs 语义推理时需要，缺省时优雅降级且绝不自动安装依赖。

### 从源码构建

```bash
git clone https://github.com/Marshall-Jimmy/samplerhub.git
cd samplerhub
pnpm install
pnpm rust:build   # 可选但推荐：编译 Rust 原生加速器
pnpm dev          # 开发模式
pnpm build        # 生产构建并打包安装程序
```

---

## 测试与质量保障

```bash
pnpm typecheck      # TypeScript 类型检查
pnpm test           # Vitest 单元测试（61 文件 / 352 项测试）
pnpm test:coverage  # 生成 v8 覆盖率报告（./coverage）
pnpm rust:test      # Rust 原生引擎单元测试（BPM / 调性 / 静音检测）
pnpm test:e2e       # Playwright Electron 端到端测试（需先 `pnpm exec vite build`）
```

真实 Electron CDP 基准与回归脚本位于 `scripts/bench/`，历史实测快照归档于 `docs/PERFORMANCE_EVALUATION_2026-12-23.md`。

---

## 架构与安全

- **技术栈**：Electron 44（`contextIsolation`、`sandbox`、白名单预加载 IPC）· React 18 · TypeScript 5.4 · TailwindCSS v4 · Ant Design · SQLite（`better-sqlite3` + Drizzle ORM + 独立 FTS5）· Howler + Web Audio API · Rust CLI（`rust-core/`）。
- **系统级凭据加密**：AI、Freesound、Pixabay API Key 全部走操作系统加密存储（Electron `safeStorage` -> Windows DPAPI / macOS Keychain / Linux libsecret），不写入 `localStorage`，并在配置导入/导出时自动脱敏清理。
- **防 SSRF / DNS Rebinding**：AI 接口拒绝内网、链路本地与 CGNAT 网段（允许公网地址及 `localhost` 本地模型），请求前解析 DNS 校验并将连接钉在已验证 IP 上。
- **原生 ESM 模组沙箱**：渲染层模组以原生 ES 模块（`blob:`）加载，移除生产 CSP 中的 `'unsafe-eval'` 与 `'unsafe-inline'`，通过受控门面、只读 DOM 快照、净化事件对象、主进程一次性能力令牌与主进程 KV 存储隔离风险。详见 [模组开发指南](docs/modding-guide.md)。
- **协议安全边界**：`local-audio://` 强制 `realpath` 校验监视目录白名单；`online-preview://` 提供带 HTTP `Range`/`206` 的受控预览流。

---

## 在线音质与版权边界说明

- Splice 直连渠道获取的是 Splice 公开的 **128 kbps 预览编码**（`preview_mp3`）。下载与拖拽导出的是该预览音频去延迟与整拍对齐后的 **16-bit PCM WAV 封装**，**并非母带无损 WAV**，不提供任何订阅权益、积分或整包下载。
- 采样版权归原创作者与版权方所有。在线预览渠道仅用于个人试听、学习与选购评估；商业使用或正式发行前，请自行向 Splice 或版权方取得合法授权。

---

## 开源协议

基于 [MIT License](LICENSE) 开源。

Made with passion by [Marshall-Jimmy](https://github.com/Marshall-Jimmy).

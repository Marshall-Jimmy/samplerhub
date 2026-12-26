<div align="center">

<img src="public/appIcon_256.png" width="120" alt="SamplerHub Logo">

# Jima's SamplerHub（中文说明）

**为音乐制作人打造的 AI 智能采样管理工作站**

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Electron](https://img.shields.io/badge/Electron-44-47848F?logo=electron)](https://electronjs.org)
[![React](https://img.shields.io/badge/React-18-61DAFB?logo=react)](https://react.dev)

[English](README.md) · 简体中文

</div>

## 核心特性

### 1. 原生 Rust 加速引擎
- 并行目录扫描、MD5 指纹、解码与特征分析一体化，支持 WAV（8/16/24/32-bit）、MP3（CBR/VBR）、FLAC、OGG、M4A、AIFF。
- 读取 ID3 / Vorbis 标签中的 BPM 与调性并归一化调性名（如 `Am` → `Amin`），损坏或截断文件自动标记不崩溃。
- 通过 `pnpm rust:build` 编译；未编译或设置 `SAMPLERHUB_DISABLE_RUST=1` 时自动回退 TypeScript 实现。

### 2. 本地与在线共用的底部全局播放栏
- 在线采样（Splice / Freesound / Pixabay / Lotsofsounds / SND.dev）播放时，**底部播放栏直接显示「在线」徽标、文件名、均衡器律动、真实解码波形与播放进度**。
- 播放栏播放/暂停、点击波形跳转（seek）、音量、倍速、循环、A-B 循环对在线音频完全可用。
- 从在线页面切回本地采样库后音乐**继续在底部播放栏播放**；点击本地采样播放时自动停止在线音频并接管播放栏，不会重叠发声。

### 3. Splice 直连采样渠道（Splicerr 协议 + 强制协议门禁）
- 直连公开检索接口 `surfaces-graphql.splice.com`，无需账号或 Token；支持 **8 种排序**、升降序、随机重摇、**调性 + 大小调（37 项）**、BPM 区间、**标签聚合筛选**和**搜索自动补全**。
- 在线去扰即时试听（内存 + 磁盘缓存加速二次试听）；下载与拖拽导出 **裁掉 1105 采样编码延迟、Loop 按 BPM 整拍对齐的 16-bit PCM WAV**，按包名子目录归档并自动重扫入库。
- **协议强制门禁**：未勾选同意前，主进程拒绝该渠道的搜索、试听、波形、拖拽准备与下载请求（`AGREEMENT_REQUIRED`）。协议版本更新需重新同意，可随时撤销。

### 4. 全场景原生拖拽进 DAW
- **本地**：列表、网格、波形行、详情面板大波形与「拖到 DAW」按钮、多选批量拖拽均可直接拖入 DAW（保持原格式不重编码）。
- **在线**：直接按住在线卡片（点阵手柄或非按钮区域）或底部播放栏的拖拽手柄，即可把在线音频拖进 Ableton Live、FL Studio、Logic Pro、Cubase 等 DAW。
- 应用会提前把在线音频准备成本地文件（`userData/online-drag-cache`）；渲染进程仅通过 token 触发系统拖拽（`drag:start-prepared`），主进程负责校验路径和协议。

### 5. 页面比例与布局自定义（拖拽实时预览）
- 顶栏点击分栏布局图标，可调节界面缩放（80%–125%）、侧栏宽度、详情面板宽度、列表行高、播放栏高度与圆角。
- 在预览画布中直接拖动彩色分隔手柄，预览与真实界面同步变化；支持 4 套预设、恢复默认、取消回滚与持久化保存。

### 6. 库乐队式紧凑步进音序器与打击垫
- **Apple GarageBand 式紧凑步进矩阵**：30px 格子上下紧贴（行距 2px、行高约 32px），单行轨道头，拍首刻度与小节明暗交替底色；左键按住拖动可**连续刷入或擦除步进**，编辑节奏飞快。
- **9 键彩色打击垫**（`QWE/ASD/ZXC`）：低饱和彩色触感大按键，精简 VOL/PAN 推子 + 折叠精调面板（Pitch/Delay/Reverb），9 垫一屏看全；附折叠音序器与底部混音台。

### 7. 全站视觉重构：Precision Audio 设计系统
- **主题令牌统一**：全部按钮、选中态、进度、聚焦环由 CSS 变量驱动；仅保留**浅色 / 深色**两种原生磨砂玻璃模式（默认浅色，52px 半透明窗口顶栏 + 三色窗口键、毛玻璃侧栏与灰色胶囊选中、分段视图切换器、白圆钮滑块、单色播放控制键与播放蓝波形），遵循「单一系统蓝、一个表面一个 tint」的克制原则，无彩色大光团。
- **真实波形全面点亮**：本地列表/网格/详情直接读预计算波形、像素对齐表头、点击波形跳转；在线卡片使用 8 路并发加载的连续 SVG 包络（带首尾静音裁剪与能量归一化）。
- **纯 SVG 图标零 emoji**：包括新手引导（语言代码徽章与居中外壳卡片）、设置中心（左侧导航 + `<kbd>` 键帽）、协议弹窗、帮助/文档、右键菜单、分类规则与游戏工具面板。
- 保留页面比例拖拽实时预览、11 种语言（均为完整翻译，由语言键一致性测试守护）、GSAP 与 Framer Motion 微交互。

## 构建与测试

```bash
pnpm install
pnpm rust:build   # 可选：编译 Rust 加速器（rust-core/）
pnpm dev          # 开发模式
pnpm typecheck    # TypeScript 类型检查
pnpm test         # Vitest 单元测试
pnpm build        # 生产打包（electron-builder）
```

## 安全与架构说明

- 启用 `contextIsolation` 的沙箱化预加载桥接；`ipcRenderer.invoke` / `send` / `on` 均有白名单校验。
- 自定义音频协议：`local-audio://`（限制在监视目录白名单内）与 `online-preview://`（预览内存缓存，支持 HTTP Range 206 流式播放）。
- 可选的 Python 语义 sidecar 不会自动 pip 安装依赖；缺少依赖时优雅禁用语义搜索，不影响其他功能。
- AI API Key 以系统级加密（Electron `safeStorage`）保存在本机，不写入 localStorage 或导出配置；AI 接口地址拒绝内网 / 链路本地网段，仅支持公网地址与 `localhost` 等本机回环地址；请求前解析 DNS 校验并钉住已验证 IP，防止 DNS rebinding / SSRF。

## 在线音频质量与版权边界

在线 Splice 渠道获取的是 Splice 公开的 **128 kbps 预览编码**，导出的是该预览音频去延迟/对齐后的 **16-bit PCM WAV**，并非母带无损 WAV，不含任何官方授权或订阅权益。版权归原始创作者所有，请仅用于个人试听与选购评估，商用或发行前请向版权方取得授权。

## 开源协议

基于 [MIT License](LICENSE) 开源。

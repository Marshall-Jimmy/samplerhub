# Third-Party Notices / 第三方版权与许可声明

Jima's SamplerHub 的部分代码与运行时依赖来自第三方开源项目。本文件记录上游版权与许可信息；本项目原创代码见 [LICENSE](LICENSE)（MIT，Copyright (c) 2024-2026 jimmma）。

## 1. Splicerr（MIT）— 逐字 / 1:1 移植的上游代码

- **上游项目**：[Robert-K/splicerr](https://github.com/Robert-K/splicerr) — "A custom frontend for the Splice sample library, built with Svelte + Tauri"
- **上游作者 / 版权持有人**：Robert Kossessa (`github@kosro.de`)
- **许可**：MIT（上游 `package.json` 中声明 `"license": "MIT"`；上游仓库根目录未附带单独的 LICENSE 文件）
- **移植版本**：tag `app-v1.2.0`（commit `995b6e7`，2026-12-04 16:02 UTC；release 2026-12-04 16:11 UTC）
- **本项目中的对应文件**：
  - `electron/main/services/splicerrGraphql.ts` — 从上游 `src/lib/splice/api.ts` 逐字提取的 GraphQL 查询模板（`SamplesSearch` / `SoundsSearchAutocomplete` 及其 fragment）
  - `electron/main/services/splicerrChannel.ts` — 1:1 协议移植，对应上游 `src/lib/splice/api.ts`、`src/lib/splice/descrambler.ts`、`src/lib/components/waveform.svelte`、`src/lib/shared/files.svelte.ts` 及 `src-tauri/src/export.rs` 的检索、去扰、波形降采样与 `saveSample` 导出流程；协议门禁与本地化为本项目的增量改动
  - `rust-core/src/mp3_wav.rs` — 按上游 `src-tauri/src/export.rs` 的延迟裁剪与整拍对齐规则实现的 Rust 子命令

上游 MIT 许可全文：

```text
MIT License

Copyright (c) 2025-2026 Robert Kossessa

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

> Splicerr 与 Splice 无官方关联；Splice 直连渠道仅限个人学习与试听评估，须先在应用内同意渠道协议并遵守第三方服务条款。

## 2. 可选下载的开放模型权重

这些模型不会随安装包分发，仅在用户主动启用对应功能时下载到本机缓存，分析均在本地完成：

| 模型 | 来源 | 用途 | 许可 |
| --- | --- | --- | --- |
| `Xenova/all-MiniLM-L6-v2` | Hugging Face（`@huggingface/transformers`） | 本地文本语义检索 | 以上游模型卡声明为准（Apache-2.0 系列） |
| `HTSAT-base` / `HTSAT-fused` (`laion_clap`) | [LAION-AI/CLAP](https://github.com/LAION-AI/CLAP) | Python sidecar CLAP 音频/文本 embedding | CC0-1.0 |
| `Cnn14_DecisionLevelMax` | [qiuqiangkong/audioset_tagging_cnn](https://github.com/qiuqiangkong/audioset_tagging_cnn) | Python sidecar PANNs 声音事件检测 | MIT |

## 3. 运行时依赖

下表依据 `package.json` 与已安装依赖的 `package.json` 声明整理；完整许可文本以各依赖包内附文件为准。

| 包 | 版本 | 许可 | 主页 |
| --- | --- | --- | --- |
| `@ant-design/icons` | 6.3.2 | MIT | https://ant.design/components/icon |
| `@fontsource/inter` | 5.3.0 | OFL-1.1 | https://fontsource.org/fonts/inter |
| `@huggingface/transformers` | 4.2.0 | Apache-2.0 | https://github.com/huggingface/transformers.js |
| `@tanstack/react-query` | 5.101.4 | MIT | https://tanstack.com/query |
| `@tonejs/midi` | 2.0.28 | MIT | https://tonejs.github.io/Midi/ |
| `antd` | 5.29.3 | MIT | https://ant.design |
| `better-sqlite3` | 13.0.3 | MIT | https://github.com/WiseLibs/better-sqlite3 |
| `chokidar` | 3.6.0 | MIT | https://github.com/paulmillr/chokidar |
| `drizzle-orm` | 0.29.0 | Apache-2.0 | https://github.com/drizzle-team/drizzle-orm |
| `electron-log` | 5.4.4 | MIT | https://github.com/megahertz/electron-log |
| `electron-updater` | 6.8.9 | MIT | https://github.com/electron-userland/electron-builder |
| `essentia.js` | 0.1.3 | AGPL-3.0 | https://mtg.github.io/essentia.js/ |
| `framer-motion` | 13.5.1 | MIT | https://www.framer.com/motion/ |
| `gsap` | 3.15.1 | GSAP Standard "no charge" license | https://gsap.com/standard-license/ |
| `howler` | 2.2.4 | MIT | https://howlerjs.com |
| `i18next` | 26.7.2 | MIT | https://www.i18next.com |
| `i18next-browser-languagedetector` | 8.2.1 | MIT | https://github.com/i18next/i18next-browser-languageDetector |
| `jszip` | 3.10.2 | MIT OR GPL-3.0-or-later | https://stuk.github.io/jszip/ |
| `meyda` | 5.6.3 | MIT | https://github.com/meyda/meyda |
| `music-metadata` | 8.3.0 | MIT | https://github.com/Borewit/music-metadata |
| `react` / `react-dom` | 18.2.0 | MIT | https://react.dev |
| `react-i18next` | 17.1.13 | MIT | https://react.i18next.com |
| `react-virtualized-auto-sizer` | 1.0.24 | MIT | https://github.com/bvaughn/react-virtualized-auto-sizer |
| `react-window` | 1.8.10 | MIT | https://github.com/bvaughn/react-window |
| `sonner` | 2.0.8 | MIT | https://sonner.emilkowal.ski |
| `tone` | 15.5.36 | MIT | https://tonejs.github.io |
| `zustand` | 4.5.0 | MIT | https://github.com/pmndrs/zustand |

> 注意：`essentia.js` 为 AGPL-3.0，仅在 Rust 音频核心不可用且用户启用 Essentia 分析时按需加载；再分发含该模块的版本时须遵守 AGPL-3.0 的相应义务。

最后更新：2026-12-31

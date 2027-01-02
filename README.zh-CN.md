<div align="center">
  <img src="assets/icon_256.png" width="80" height="80" alt="">
  <h1>Jima's SamplerHub</h1>
  <p>从几万条采样里找到合适的声音，跟着节拍试听，再拖进 DAW。</p>
  <p><a href="README.md">English</a> · <strong>简体中文</strong> · <a href="docs/native/migration.md">旧版迁移</a> · <a href="docs/native/performance.md">性能实测</a></p>
  <a href="https://github.com/Marshall-Jimmy/samplerhub/actions/workflows/ci.yml"><img alt="自动检查" src="https://github.com/Marshall-Jimmy/samplerhub/actions/workflows/ci.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="MIT 许可" src="https://img.shields.io/badge/license-MIT-109985"></a>
</div>

![原生采样库，显示类别、调性、速度与可点击的波形](screenshots/library-zh.png)

SamplerHub 集成本地采样库、MIDI 管理、九键打击垫、步进音序器、八层 Stacks 和影视场景编辑。桌面界面、音频处理、命令行工具、测试和打包工具均使用 Rust 编写。桌面端不再依赖 Node.js、Electron 或 Python 环境。

## 第一次使用

1. 在 [Releases](https://github.com/Marshall-Jimmy/samplerhub/releases) 中选择文件名带 **Rust** 的对应平台压缩包。早期发布的 v1.2.0 等安装包仍为 Electron 版。未发布时可以使用 [构建工作流](https://github.com/Marshall-Jimmy/samplerhub/actions/workflows/build.yml) 的成功产物，或自行编译。
2. 解压整个文件夹，macOS 打开 `SamplerHub.app`，Windows 打开 `SamplerHub.exe`，Linux 运行 `SamplerHub`。构建工作流生成便携压缩包，Mac 使用本地临时签名，Windows 未签名。
3. 点击**添加文件夹**或拖入音频、MIDI 文件。旧版用户可在**设置 → 曲库与备份 → 导入原版曲库**中选择 `samplerhub.db`。新版使用独立目录，详见[迁移与备份](docs/native/migration.md)。
4. 点击波形跳转，**空格**播放或暂停，**I** 打开详情，**F** 切换收藏。Mac 和 Windows 支持将本地文件拖入 DAW，Linux 可定位到所在文件夹。

界面默认使用简体中文，保留了 11 套语言字典。新增控件缺少本地翻译时会尽量显示英文，部分动态提示和报错仍为中文。

## 主要工作流

| 目标 | 操作 |
| --- | --- |
| 整理曲库 | 监听文件夹变动，检查重复、缺失和损坏文件，批量编辑标签、评分、播放列表和智能文件夹。列表、网格和波形视图只绘制可见内容。 |
| 寻找相似音 | 选中采样、拖入外部音频或录制最多 5 秒声音，在全库已有音频特征中查找。还可启用本地 MiniLM，按文件名、标签和类别的含义搜索。 |
| 听声自动标注 | 本地听感层用富声学特征（106 维 MFCC/log-mel/起音/谐波等）、同文件夹样本与内置冷启动分类器补全未分类文件，并生成带置信度的自动标签（单次/循环、打击/持续、明亮/低沉、噪声感、低频为主、超低频、有音高、上滑/渐强、多击）；低置信候选会变成可审阅的“疑似分类”，手动标签会向相似声音传播并记住拒绝结果。手动分类与标签永不被覆盖，自动标签进入搜索与文本索引。 |
| 对拍试听 | 独立设置速度、移调和循环区间，播放 Stacks 时可同步试听下一条素材。 |
| 试鼓和编排 | 用 **QWE / ASD / ZXC** 敲击打击垫，把鼓组送入音序器，拖动刷格、调力度、摇摆和轨道循环长度。可导出 MIDI，或追加有声轨到 Stacks。 |
| 叠层与交付 | 锁定喜欢的层，联动 BPM 和调性，独奏、混音、按小节录音。导出立体声 WAV、分轨包、原始素材包或 JSON 配方。 |
| 影视与游戏音效 | 按帧定位声音，按场景和角色混音。检查响度、真峰值及素材分类，生成 Unity、Unreal 或 Godot 可用的目录。 |
| 在线采样 | 可直接搜索 Splice、Lots of Sounds 和 Freesound。Freesound 使用会话密钥。可连接 Splice、Pixabay 和 SND.dev 的本地授权文件夹。 |
| 复用设置 | 通过 [JSON 工作流模组](docs/modding-guide.md) 保存和交换筛选、布局与分类规则。 |

<table>
  <tr><td><img src="screenshots/stacks-editor.png" alt="Stacks 叠层"></td><td><img src="screenshots/step-sequencer.png" alt="步进音序器"></td></tr>
  <tr><td><img src="screenshots/drum-pad.png" alt="九键打击垫"></td><td><img src="screenshots/scene-editor.png" alt="影视场景"></td></tr>
</table>

## 使用 Splice

1. 选择 **在线采样 → Splice → 同意并启用**。支持搜索联想、标签、速度、调性、排序和收藏。AI 选样和 Stacks 的采样面板也可切换至 Splice。
2. 点击云端结果即可直接试听低分辨率预览（128 kbps MP3，仅供评估，非无损）。点击 **在官网获取 / 登录**，在浏览器中登录或获取授权；之后连接同步目录或关联已授权文件即可无损播放。
3. 点击文件夹图标，连接 Splice 同步目录。名称唯一且时长相符的采样会关联本地文件，遇到重名时可以手动选文件。关联后可直接播放、加入 Stacks，或拖到工作站。可在 **设置 → 常规** 中关闭在线检索。

## 升级前先看

原生版只读导入旧库，使用新的 SQLite 数据库。可以读取已有 CLAP 向量和声音事件标注。旧版 Python 推理服务和 JavaScript 模组已移除。Splice 云端条目可在应用内直接试听低分辨率预览，授权与无损播放仍由官方页面和本地授权文件提供。打击垫与步进音序器以独立的原生系统窗口运行，可自由移动到桌面任意位置并置顶，Stacks 与影视场景在主工作区打开；密钥仅在当前会话有效。更多差异见[兼容说明](docs/native/migration.md)。

在 Apple M5 上，用 25,000 条合成记录做了三轮配对测试。**每轮 132 次曲库调用**的总耗时中位数从 **3,467.3 毫秒降到 98.0 毫秒**，六项操作合计 396 次的结果数量与 ID 顺序全部一致。该组调用提速 35.37 倍，计时不含输入等待、界面绘制或音频播放。独立的音频分析测试提速 1.95 倍。详见[数据、排除项和复测命令](docs/native/performance.md)。

## 编译和验证

使用稳定版 Rust 和对应平台工具链。macOS 使用 Xcode 命令行工具。Windows 使用 MSVC Rust 工具链、Windows SDK 和 Visual Studio C++ 生成工具。Ubuntu 需安装 `pkg-config libasound2-dev libx11-dev libwayland-dev libxkbcommon-dev fonts-noto-cjk`。

```sh
cargo build --release --locked --bins
cargo run --release --locked --bin samplerhub -- --demo
```

第二条命令会打开临时演示曲库。下列检查全部离屏进行，不需要桌面和音频设备。

```sh
cargo fmt --all -- --check
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked --all-targets
cargo run --locked --example audit -- docs/native/benchmarks
cargo run --locked --bin samplerhub -- --offscreen --density 1 --verify target/verification.json
```

扫描与分析命令见 `samplerhub-core --help` 和[开发说明](https://github.com/Marshall-Jimmy/samplerhub/blob/master/.github/CONTRIBUTING.md)。本地播放和曲库可离线使用，联网时机及文件位置见[隐私说明](PRIVACY.md)。

[更新记录](CHANGELOG.md) · [安全策略](SECURITY.md) · [第三方许可](THIRD_PARTY_NOTICES.md) · [MIT 许可](LICENSE)

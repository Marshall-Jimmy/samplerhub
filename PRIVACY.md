# 隐私政策

Jima's SamplerHub 尊重并保护您的隐私。本政策按**当前代码的实际行为**说明我们如何收集、使用和保护您的信息；上游第三方代码与依赖的版权声明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

## 本地数据（默认，全部留在本机）

- **采样文件信息**：文件路径、名称、大小、时长、BPM、调性、分类、波形与本地分析特征（SQLite，仅本地存储）
- **使用统计**：播放次数、最近播放时间（仅本地存储）
- **应用设置**：偏好设置、布局、快捷键、步进与 Stacks 工程、跨源收藏与筛选历史（仅本地存储）
- **API Key**：Freesound、Pixabay 及用户配置的 AI 接口密钥经 Electron `safeStorage`（Windows DPAPI / macOS 钥匙串 / Linux 密钥环）加密保存在本机，绝不写入明文配置或导出文件

## 崩溃报告与遥测（当前不发送）

- 代码中的 `electron/main/services/sentry.ts` 是**未启用的 mock**：DSN 为空字符串，未安装 `@sentry/electron`，`initSentry()` 也没有被调用。
- 因此**不会向 Sentry 或任何服务器发送匿名崩溃报告、使用统计或遥测数据**；错误仅写入本机日志。

## 可选在线服务（仅在您主动开启/配置时发起请求）

所有在线请求均由主进程发出，并受协议门禁、SSRF/DNS 钉扎与密钥校验约束：

| 服务 | 请求目标 | 发送内容 | 前置条件 |
| --- | --- | --- | --- |
| **Splice 直连（Splicerr 协议）** | `POST https://surfaces-graphql.splice.com/graphql`（`Origin/Referer: https://splice.com`）；预览 MP3 与波形从 Splice S3 CDN 拉取 | 匿名检索词、筛选参数（BPM/调性/标签/排序）；**不发送账号、Cookie、Token 或 API Key**，不经过任何中转站 | 需在「设置 → 通用」开启实验性 Splice 直连，并阅读同意渠道协议；仅公开 128 kbps 预览流，16-bit WAV 导出在本机由 Rust 核心完成 |
| **Freesound** | `https://freesound.org/apiv2` | 检索词、您填写的 API Key | 需用户自行配置 API Key |
| **Pixabay** | `https://pixabay.com/api/`（含视频回退） | 检索词、您填写的 API Key | 需用户自行配置 API Key |
| **LotsOfSounds** | `https://api.lotsofsounds.com/api/v1` | 检索词与筛选参数 | 用户切换到该渠道 |
| **SND.dev** | `https://cdn.snd.dev` | 分类/检索请求 | 用户切换到该渠道 |
| **AI 风格分析** | 您配置的 OpenAI 兼容接口（如 OpenAI / DeepSeek / Kimi / 通义千问 / 智谱 / 本机 Ollama） | 仅发送您的风格描述文本与 JSON 方案请求；**不上传音频文件或曲库内容**；内网/链路本地地址默认被拒绝（回环仅用于本机模型） | 需用户主动配置接口地址与模型 |

## 自动更新检查（打包版默认启用）

- 在已打包安装版且安装包内含 `app-update.yml` 时，`electron/main/services/updater.ts` 会在启动 **30 秒后**首次、之后**每小时**调用 `electron-updater` 的 `checkForUpdates()`，向 GitHub Releases（`Marshall-Jimmy/samplerhub` 的 `latest*.yml`）查询新版本；**目前没有设置开关可关闭这一检查**。
- 检查只按当前版本与平台拉取更新清单，不上传音频或曲库内容；`autoDownload = false`，不会自动下载安装包，只有您在界面确认后才会下载并在退出时安装（`autoInstallOnAppQuit = true`）。开发模式或安装包未附带 `app-update.yml` 时不发起后台检查。

## 可选模型下载（本地推理，音频不上传）

以下模型**不随安装包附带**，仅在您主动启用对应功能时下载到本机 `userData/models` 或 Python sidecar 缓存；导入采样时不会静默下载约 50 MB 的嵌入模型：

- **文本语义检索**：`@huggingface/transformers` 从 Hugging Face 下载 `Xenova/all-MiniLM-L6-v2`（ONNX，约 50 MB），缓存于 `userData/models`，仅在本地生成文本 embedding。
- **CLAP 语义分析**：可选 Python sidecar 通过 `laion_clap` 加载 `HTSAT-base` / `HTSAT-fused` 权重（首次启用时下载），用于本机音频 embedding。
- **PANNs 声音事件检测**：可选 Python sidecar 通过 `torch.hub.load("qiuqiangkong/audioset_tagging_cnn", "Cnn14_DecisionLevelMax")` 加载预训练权重，用于本机声音事件标注。

## 我们不收集的信息

- **不会上传您的本地音频文件或录音到任何服务器**（相似音搜索基于本机特征向量完成）
- 不要求注册账号，不收集个人身份信息，不追踪您的浏览历史
- 不发送崩溃报告或遥测（见上文）

## 数据存储位置

所有本地数据均存储在您的设备上：

- Windows: `%APPDATA%/jima-samplerhub/`（应用数据与 SQLite 数据库）、`%LOCALAPPDATA%/Programs/Jima SamplerHub/`（程序文件）
- macOS: `~/Library/Application Support/jima-samplerhub/`

## 您的权利

您可以随时：
- 删除本地数据库与缓存的模型文件
- 清除已保存的 API Key、在线收藏与搜索历史
- 禁用在线功能、实验性 Splice 直连及模型下载，离线使用曲库与 Stacks（自动更新检查仍会发起网络请求）

## 联系我们

如有隐私相关问题，请通过 GitHub Issues 联系我们。

最后更新：2026-12-31

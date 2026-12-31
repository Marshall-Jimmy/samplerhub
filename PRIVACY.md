# 隐私说明 / Privacy

适用于本仓库的 Rust 桌面版。旧版请查阅[发布时的说明](https://github.com/Marshall-Jimmy/samplerhub/blob/f8a41a4c2a690fc3295aaaec597265eebb27dd85/PRIVACY.md)。

## 本机数据

曲库、播放、声学分析、叠层及工程编辑可离线使用。应用没有自动更新检查、使用统计或崩溃上传服务。应用使用本机账户的文件权限，数据库和备份未加密。

- `samplerhub-native.db` 保存索引、文件路径、音频特征、分类、标签、列表、播放与检索历史、在线收藏、来源记录、工程、偏好、模型名和服务地址。目录见[迁移指南](docs/native/migration.md)。密钥输入框的值仅用于本次会话。请勿在地址或提示词中填写密钥。
- 原始音频保留在素材目录。下载默认写入第一个可用曲库根目录或配置目录下的 `SamplerHub Downloads/`，也可手动指定。在线试听可能保留 `Preview Cache/`。应用通过系统接口监听已配置的文件夹，可从设置关闭。
- 点击录制后才会打开输入设备。相似音检索最多录 5 秒，在内存中计算特征后丢弃原始采样。录入工程的片段保存在 `Recordings/`。自动备份和恢复前副本位于 `backups/`，不含音频原文件。
- 导出的工程、模组、列表、素材包及日志可能带有文件名、目录或来源信息。分享前请检查内容。删除库记录不会删除原文件。清理配置目录前先备份录音、下载和需要的工程。

## 可选联网操作

| 操作 | 接收方与数据 |
| --- | --- |
| 在线采样、在线选样 | Lots of Sounds 或 Freesound 接收检索词、页码等参数。Freesound 使用本次会话的 API Key。试听、自动预览及保存会从相应服务下载音频。 |
| 启用 Splice | 检索和联想会将搜索词、输入中的部分文字、标签、速度和调性筛选、排序和页码发送给 Splice。可见条目的封面和波形数据来自对应的图片与波形服务。采样关联在本机完成，曲库路径和文件不随检索上传。可在设置中关闭。 |
| Splice 云端试听 | 用户点击后打开官方页面，站点会接收条目标识及网页请求。macOS 和 Windows 使用独立访客视图，登录和获取授权由系统浏览器处理。应用不保存 Splice 账号和密码。 |
| 前往来源官网 | 系统浏览器打开所选站点，可能在网址中携带搜索词。浏览器使用自己的登录和隐私设置。 |
| 安装离线模型 | 从 Hugging Face 及其文件分发服务获取固定版本的 MiniLM 词表和权重。加载前校验大小和 SHA-256。推理在本地执行。也可选择已下载的模型目录。 |
| 开启模型辅助解析 | 将输入的提示词、模型名和解析指令发送给你配置的兼容接口。设置密钥时随请求发送。代码不会自动附加曲库、文件路径、音频或录音。可使用本机回环服务。 |

在线服务和所访问的网站可以获知网络地址与请求时间。使用前请查看相应服务的条款。隐私问题可通过 [GitHub Issues](https://github.com/Marshall-Jimmy/samplerhub/issues) 反馈，请勿在公开问题中上传密钥或个人数据库。安全问题见 [SECURITY.md](SECURITY.md)。

## English summary

The native library, audio analysis, playback and project workflows work offline. There is no telemetry, crash upload or update polling. The local SQLite profile and backups are unencrypted. They include paths, metadata, history, projects, online favorites, service addresses and preferences. API keys entered in the dedicated fields stay in memory for the current session. Exported recipes and playlists may include local paths.

Audio input starts on request. A similarity recording is limited to five seconds and discarded after local feature extraction. Studio recordings are files in `Recordings/`. Downloads, preview cache, models and audio require separate management. Removing an index entry leaves the audio intact.

Online and mixed searches send query terms and pagination to the selected service. Lots of Sounds and Freesound previews and imports download files. Splice is opt-in. Search and autocomplete send partial terms and active filters to Splice. Visible rows may request cover art and waveform data from its media services. Cloud previews open an official page in a guest view or browser. Sign-in and licensing use your browser. Folder and file matching run locally. Disable Splice in Settings to stop new catalog requests. Web links may include the query and open in your browser. Optional MiniLM installation downloads the pinned model from Hugging Face. Inference runs locally. An explicitly enabled model parser receives the prompt, model ID, instructions and configured credentials. No audio or library paths are automatically attached. Refer to [storage and migration](docs/native/migration.md) and [private reporting](SECURITY.md).

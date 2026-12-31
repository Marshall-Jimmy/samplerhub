# Workflow modules / 工作流模组

Save a reusable library view from **Settings → Modules**. A module is a UTF-8 JSON file containing a named filter, optional layout and classification rules. The application reads data only. Earlier JavaScript or ES module entry points are unsupported.

在**设置 → 模组**中选择**保存当前配置**，即可导出。导入后再点**应用**，会打开采样库、应用筛选，并替换当前分类规则。建议先导出现有设置，方便恢复。没有 `layout` 时保留当前布局。没有 `rules` 时规则列表为空。

```json
{
  "name": "Kick · 100–132 BPM",
  "description": "Short kick samples",
  "filter": {
    "category": 1,
    "bpm_min": 100,
    "bpm_max": 132,
    "duration_max": 2.5,
    "exclude_broken": true,
    "sort": "Bpm",
    "desc": false
  },
  "layout": { "scale": 1.0, "row": 48, "sidebar": 245, "detail": 320 },
  "rules": [
    { "pattern": "(^|[_ -])(kick|bd)([_ .-]|$)", "category": 1, "directory": false, "enabled": true }
  ]
}
```

- **Filter**. The `filter` object is required. An empty object uses the default library view. Common keys include `text`, `favorite`, `rating`, `tag`, `tags_any`, `category`, `bpm_min`, `bpm_max`, `duration_min`, `duration_max`, `key`, `extension` and `sort`. Durations are in seconds. Sort names are case-sensitive, for example `Name`, `Bpm`, `Duration` and `Plays`.
- **Layout**. Scale is 0.8–1.25, row height 40–80, sidebar width 190–360 and detail width 265–480. A partial layout fills missing values with defaults.
- **Rules**. Rules run in order. The first enabled case-insensitive regular expression that matches a filename or its parent folder wins. Use `directory: true` for folder matching. Set `keywords: true` for normalized terms separated by `|`, such as `kick|bd`. Rules targeting MIDI categories apply only to MIDI files. Applying rules changes how files are classified on subsequent analysis. An empty or omitted list clears the current custom rules.
- **Sharing**. Choose **Import module** and then **Apply** to switch workflows. Save your previous configuration first. Folder paths and playlist IDs are local to a library. Inspect exported files before sharing them. Do not include secrets.

单个文件最大 1 MiB，名称不能为空且少于 200 个 UTF-8 字节，最多包含 512 条规则。分类编号见 [catalog.rs](https://github.com/Marshall-Jimmy/samplerhub/blob/master/src/catalog.rs)，字段定义见 [Filter](https://github.com/Marshall-Jimmy/samplerhub/blob/master/src/library.rs) 和 [Module](https://github.com/Marshall-Jimmy/samplerhub/blob/master/src/prefs.rs)。

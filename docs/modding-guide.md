# SamplerHub 模组开发指南（Mod API v1.0）

> 适用于 SamplerHub 1.0+。本文与当前代码实现（`src/mods/*`、`electron/main/services/modHost.ts`）逐条对齐，所有示例均可直接运行。
> 应用内「设置 → 模组 → 安装官方示例」可一键安装 4 个官方示例（波表合成器、音阶键盘、AI 描述生成器、模组测试套件）。

## 1. 快速开始

### 1.1 三种模组形态

| 形态 | 文件格式 | 适用场景 |
|------|----------|----------|
| 单文件渲染模组 | `xxx.mod.js` | 绝大多数 UI / 音频 / 自动化模组 |
| ZIP 渲染模组 | `xxx.zip`（含 `manifest.json` + `renderer.js`，可选 `styles.css`、`main.js`） | 多文件、带样式或资源、声明式 manifest |
| ZIP 双进程模组 | `xxx.zip`（额外含 `main.js` 并在 `entry.main` 声明） | 需要主进程持久 RPC 服务、后台定时任务、Node `vm` 隔离逻辑 |

### 1.2 最简单的模组（`hello.mod.js`）

```javascript
export default {
  id: 'com.example.hello',
  name: 'Hello Mod',
  version: '1.0.0',
  apiVersion: '1.0.0',
  author: 'Your Name',
  description: '我的第一个 SamplerHub 模组',
  permissions: ['ui:inject'],

  activate(api) {
    api.logger.info('Hello, SamplerHub!');
    api.ui.toolbar.addButton('hello-btn', {
      icon: 'sparkles',
      label: 'Hi',
      tooltip: '打个招呼',
      onClick: () => api.notifications.show('success', 'Hello!', '来自模组的消息'),
    });
  },

  deactivate(api) {
    api.ui.toolbar.removeButton('hello-btn');
  },
};
```

也兼容以下写法（框架会自动识别）：

```javascript
export default { id: 'com.example.hybrid', name: 'Hybrid', permissions: ['ui:inject'] };
export async function activate(api) { /* ... */ }
export function deactivate(api) { /* ... */ }
```

### 1.3 安装与管理

- **全局拖拽安装**：直接把 `.mod.js` 或 `.zip` 文件拖到主窗口任意位置即可安装并启用（只拦截模组扩展名，`.wav` 等音频拖放不受影响）。
- **模组管理器**：设置 → 模组 →「安装模组」选择文件（支持一次多选）。
- **官方示例**：设置 → 模组 →「安装官方示例」，一键补齐 4 个内置示例。
- **持久化位置**：模组包保存在 `<userData>/mods/<id>/`（`manifest.json`、`renderer.js`、`styles.css`、`main.js`），启用状态保存在 `<userData>/mods/state.json`，跨重启自动恢复（不再占用 localStorage 配额）。
- **旧数据迁移**：首次启动会自动把旧版 `localStorage['samplerhub-mods']` 中的模组迁移到磁盘并清除旧键。

---

## 2. ZIP 目录结构与 Manifest

```
my-mod/
├── manifest.json      # 必需：模组元数据与权限声明
├── renderer.js        # 渲染进程入口（默认 renderer.js，可用 entry.renderer 修改）
├── main.js            # 主进程入口（可选，默认 main.js 或在 entry.main 声明）
└── styles.css         # 自定义 CSS（可选，启用时注入 <style data-mod-style>，禁用时移除）
```

打包时 `manifest.json` 放在 zip 根目录，或外层只套一层同名目录均可识别。

```json
{
  "id": "com.example.mymod",
  "name": "My Awesome Mod",
  "version": "1.0.0",
  "apiVersion": "1.0.0",
  "minAppVersion": "1.0.0",
  "author": "Your Name",
  "description": "模组描述",
  "homepage": "https://example.com/mymod",
  "permissions": ["audio:engine", "ui:inject", "storage:read", "storage:write", "library:read"],
  "entry": { "main": "main.js", "renderer": "renderer.js" },
  "hooks": { "pad:beforeTrigger": true, "player:play": true }
}
```

`id` 规则：字母或数字开头，仅含字母/数字/`.`/`_`/`-`（长度 ≤ 128，不能包含 `..`）。

### 模组图标规范（禁用 emoji）

所有模组注册的图标（工具栏按钮、面板标题、设置页签）**禁止使用 emoji**。界面由内置 `ModIcon` 组件统一渲染 24×24 viewBox、圆角线性描边的 SVG 图标（自动适配明暗主题）。

- **推荐**：直接传内置图标名（大小写不敏感）：
  `synth`（波表/合成器）、`keyboard`（MIDI 键盘/音阶）、`sparkles`（AI/智能）、`flask`（测试）、`puzzle`（通用模组）、`waveform`（波形/音频）、`sliders`（旋钮/均衡/设置）、`drum`（鼓组）、`fx`（效果踏板）、`midi`（MIDI 接口）、`palette`（主题/颜色）、`globe`（网络）、`bell`（通知）、`folder`（文件夹）、`save`（保存）、`headphones`（监听）、`fileText`（文档/日志）、`link`（钩子/连接）、`database`（数据库）、`zap`（能量/快捷）、`heart`、`clock`、`cloud`、`code`、`star`、`metronome`（节拍器）、`music`。
- **自定义 SVG**：可传 `<svg viewBox="0 0 24 24">...</svg>` 字符串，宿主会剥离 `<script>`、事件属性（`on*`）和危险 `href`，并强制约束在按钮尺寸内。
- **兼容旧模组**：若旧模组传了 `🎹`、`🧪` 或 `'W'` 这类 emoji / 字母，宿主会按 emoji 映射表或 `id/label/tooltip` 关键词自动推断为内置 SVG 图标（绝不在按钮上显示 emoji 或裸字母）。
- **防重叠与收纳**：工具栏模组按钮统一放在独立的胶囊组内（不显示文字 label，避免文字互挤），窗口宽度有限或按钮数量过多时自动把多出的按钮收进末尾的「⋯ 更多模组」下拉菜单，任何数量都不会与系统按钮重叠。

### 权限一览与权威校验

权限在**渲染进程前置检查**（给出友好中文报错）与**主进程 modHost 二次权威校验**（依据磁盘 `manifest.json` 的 `permissions`）双重执行。未声明权限的敏感 API 会抛出 `Error: Permission denied: ...`，而不是返回 `undefined`。

| 权限 | 解锁的能力 |
|------|-----------|
| `audio:engine` | `api.audio.getContext()`、`insertEffect`/`removeEffect`、`setParam`、`onPadTrigger`，以及 `audio:analyzeFile`、`midi:parse`、`midi:getPreview` 等 IPC |
| `audio:midi` | `api.audio.midi.play/stop/isPlaying/onStateChange`（拥有 `audio:engine` 也可使用） |
| `audio:mixer` | 混音台相关保留权限（混音旋钮 UI 注册使用 `ui:inject`） |
| `ui:inject` | `toolbar.addButton`、`panel.register`、`settings.addTab`、`mixer.addKnob`、`ui.inject` |
| `ui:theme` | `ui.theme.register` / `activate` / `unregister` |
| `storage:read` | `storage.get/keys`（拥有 `storage:write` 也可读）、`fs.readFile`/`fs.list` |
| `storage:write` | `storage.set/remove/clear`、`fs.writeFile` |
| `ipc:invoke` | 通用自定义 IPC 调用权限声明（内置 App 白名单通道按具体权限校验；调用本模组 `main.js` 的 RPC 无需额外权限） |
| `library:read` | `db.query`（仅 SELECT）、`categories:get`、`samples:*` 读取、`tags:get`、`ucs:getCategories`、`perf:getMetrics` 等只读通道 |
| `library:write` | `db.insert`、主进程 `classifier.registerRule`，以及 `favorites:toggle`、`tags:create`、`rules:create/delete`、`samples:updateRatingNotes`、`backup:create` |
| `network` | `api.network.get/post/put/delete/fetch/jsonp` |

---

## 3. 生命周期与自动清理（Scope）保证

1. **同步解析、立即激活**：`enableMod` 不会等 `requestIdleCallback` 才编译代码。每次启用都会重新实例化模块词法作用域（顶层 `let`/`const`、对象上的 `_nodes` 等可变状态全新生成，`this` 绑定为该模组实例）。
2. **主进程入口先就绪**：若 zip 包含 `main.js`，框架先通过 IPC 通知主进程激活 `main.js` 并注册好 `api.ipc.handle` 处理器，**然后**再调用渲染进程的 `activate(api)`，避免一启动 `invoke` 找不到 handler。
3. **启用失败自动回滚**：若 `activate` 抛错，`lastError` 会记录在模组卡片上，已注册的一半 UI/定时器/音频节点会被全部清理，启用状态回写为 `false`。
4. **禁用零残留（关键特性）**：即使模组 `deactivate` 抛错、超时（2s 上限）或忘记写清理逻辑，`ModLoader` 也会强制执行作用域清理，移除：
   - 模组添加的全部工具栏按钮、面板（含正在打开的面板）、设置 Tab、混音旋钮、主题（若主题正在使用会自动回退到浅色主题）
   - `<style data-mod-style>` 样式表
   - `api.hooks.register` 注册的监听器、`api.stores.*.subscribe` 订阅、`api.audio.onPadTrigger` / `midi.onStateChange`
   - 模组沙箱内的 `setTimeout` / `setInterval` 所有未到期定时器
   - `api.audio.insertEffect` 插入母线的效果器
   - 通过 `api.audio.getContext()` 创建的所有 `AudioNode` 与播放源（自动 `stop()` + `disconnect()`）
   - 主进程 `main.js` 注册的 RPC handler、定时器、以及通过 `classifier.registerRule` 插入数据库的分类规则

> 推荐做法：仍建议在 `deactivate(api)` 中显式调用清理接口（幂等，安全），Scope 作为可靠兜底。

---

## 4. 渲染进程 API 参考

### 4.1 Logger

```js
api.logger.info(...args)   // 自动加 [Mod:<modId>] 前缀
api.logger.warn(...args)
api.logger.error(...args)
```

### 4.2 Notifications（双签名）

```js
api.notifications.show('info' | 'success' | 'warning' | 'error', '标题', '正文') // 3 参数
api.notifications.show('标题', { body: '正文', type: 'success' })                 // 2 参数对象
api.notifications.show('标题', '正文')                                            // 2 参数文本
```

### 4.3 Storage（按模组隔离 KV · 主进程权威校验）

数据由主进程写入 `<userData>/mods-data/<modId>/kv.json`（原子替换，单值上限 512 KB、单模组总量上限 5 MB），
每次读写都会按磁盘 manifest 的 `storage:read` / `storage:write` 权限二次校验。API 全部为**异步**，不同模组按 `modId` 分目录隔离。

```js
await api.storage.set('preset', { cutoff: 1200 }); // storage:write
await api.storage.get('preset');                   // { cutoff: 1200 } 或 undefined（storage:read）
await api.storage.keys();                          // ['preset']
await api.storage.remove('preset');                // storage:write
await api.storage.clear();                         // 仅清空本模组的键
```

### 4.4 FS（沙箱文件系统）

根目录为 `<userData>/mods-data/<modId>/`，主进程用 `path.resolve` + 前缀校验严格阻止 `../` 目录逃逸；单文件最大 10MB。

```js
await api.fs.writeFile('presets/a.json', JSON.stringify({ a: 1 })); // 自动建目录；需 storage:write
const text = await api.fs.readFile('presets/a.json');              // 需 storage:read
const entries = await api.fs.list('presets');                      // [{ name: 'a.json', isDirectory: false }]
```

### 4.5 Audio（共享上下文与母线效果机架）

所有 Web Audio 声音（内置 MIDI 合成器、模组通过 `getContext` 创建的合成器与音源）共用同一个 `AudioContext` 与同一条串联母线（采样列表的 WAV/MP3 为节省内存走 Howler HTML5 流式播放，不经由此 Web Audio 机架）：

`各声源 → rackInput → [模组效果器 1 → 模组效果器 2 → ...] → 母线限幅压缩 → destination`

```js
const ctx = api.audio.getContext(); // audio:engine
```

**安全代理保护**：
- `ctx.close()` / `ctx.suspend()` **不会**关闭或挂起全应用音频！调用它们只会清理当前模组自己创建的音频节点并返回 resolved Promise。
- `ctx.resume()`、`ctx.createOscillator()`、`ctx.currentTime`、`ctx.destination` 等原生属性与方法正常绑定真实上下文（不会出现 `Illegal invocation`）。
- 通过 `ctx.create*` 创建的节点会被自动登记，模组禁用时自动停止并断开连接。

**效果器插入**（`audio:engine`）：

```js
// 方式 A：传入真实 AudioNode
const filter = ctx.createBiquadFilter();
filter.type = 'lowpass';
filter.frequency.value = 3000;
api.audio.insertEffect('lp-filter', filter); // 返回实际插入的 AudioNode

// 方式 B：配置对象自动构造节点
api.audio.insertEffect('warm-gain', { gain: 0.8 });                       // 构造 GainNode
api.audio.insertEffect('lp-auto', { type: 'lowpass', frequency: 1200 });  // 构造 BiquadFilterNode

// 移除：支持按节点或按 id，返回 boolean（重复移除返回 false）
api.audio.removeEffect(filter);
api.audio.removeEffect('lp-auto');
```

> 注意：机架为**串联**结构，插入的节点应有直通输出（如 GainNode、BiquadFilterNode、WaveShaperNode）。不要把 100% wet 的纯 DelayNode 直接串联进去当总线效果。

**参数与 Pad 事件**：
```js
api.audio.getParam('master.volume'); // number (0~1)
api.audio.setParam('master.volume', 0.8);
const unsub = api.audio.onPadTrigger((padId, options) => { ... }); // 需 audio:engine
```

**MIDI 控制**（需 `audio:midi` 或 `audio:engine`）：
```js
await api.audio.midi.play('C:/loops/melody.mid');
api.audio.midi.isPlaying('C:/loops/melody.mid'); // boolean
api.audio.midi.stop();
const off = api.audio.midi.onStateChange((filePathOrNull, playing) => { ... });
```

### 4.6 Stores（只读快照 + 直接属性）

可访问：`player`、`library`、`settings`、`profile`、`pad`。

```js
// 两种等价读取方式都支持：
api.stores.player.isPlaying;
api.stores.player.volume;
api.stores.player.getState().currentSample?.fileName;

// 订阅返回退订函数，模组禁用时也会自动退订
const unsub = api.stores.player.subscribe((s) => console.log(s.isPlaying, s.currentTime));

// library 提供常用筛选状态与自动预热的分类/采样镜像：
api.stores.library.categories; // Category[]
api.stores.library.samples;    // Sample[]（最多前 1000 条镜像）
api.stores.library.viewMode;
api.stores.profile.appMode;
```
注意：通过 `api.stores` 只能读取数据（`getState()` 返回的快照剔除了方法），不能调用 store 的修改函数。

### 4.7 Hooks（事件总线）

`api.hooks.register` 返回退订函数；`api.hooks.unregister(name, cb)` 也可手动移除指定回调；`api.hooks.emit` 返回**所有监听器返回值的数组**（同步派发）。

| 事件名 | 回调参数 | 说明 |
|--------|----------|------|
| `player:beforePlay` | `{ sampleId, filePath, fileName }` | 播放前触发 |
| `player:play` | `{ sampleId, filePath, fileName }` | 开始播放（含 MIDI） |
| `player:stop` | `{ sampleId?, filePath? }` | 停止播放 |
| `pad:beforeTrigger` | `(padId, options)` | 返回对象可覆盖 `velocity / volume / pan / pitch` 等参数 |
| `pad:trigger` | `(padId, options)` | Pad 已触发（同窗口内） |
| `scan:complete` / `library:afterScan` | `result` | 扫描完成 |
| `profile:modeChange` | `mode` | 应用模式切换 |

```js
const unsub = api.hooks.register('pad:beforeTrigger', (padId, opts) => {
  return { ...opts, velocity: Math.min(1, opts.velocity * 1.2) };
});
```

> 跨窗口说明：事件总线基于当前渲染进程的 `window.__modEventBus`。独立 Pad 子窗口内触发的 Pad 事件仅在该子窗口总线派发；主窗口的 `player:*`、`scan:*`、`profile:*` 事件在主窗口监听即可。

### 4.8 IPC 与 DB

`api.ipc.invoke(channel, ...args)` 返回的 Promise **直接 resolve 业务数据本身**（`{ success, data }` 已由框架解包）；若主进程返回 `success: false`，Promise 会 reject 并携带真实 `error` 消息。

内置白名单 App 通道（主进程 `invokeAppInternal` 按权限放行）：

- **只读（`library:read`）**：`categories:get`、`tags:get`、`folders:get`/`folders:getTree`、`playlists:get`、`smartFolders:get`、`ucs:getCategories`、`ucs:getSubcategories`、`favorites:get`、`recent:get`、`samples:get`、`samples:getPaginated`（参数 `{ limit, offset }`）、`samples:getById`、`samples:search`、`classify:rules`/`rules:get`、`usage:getStats`、`perf:getMetrics`、`backup:list`。
- **音频/分析（`audio:engine` 或注明）**：`midi:parse`、`midi:getPreview`、`audio:analyzeFile`（参数 `{ filePath }`）、`samples:getAudioSegments` / `getAudioSegments`（`audio:engine` 或 `library:read`）、`samples:semanticSearch`（`library:read` 或 `audio:engine`）。
- **写入（`library:write`）**：`favorites:toggle`、`tags:create`、`rules:create`、`rules:delete`、`samples:updateRatingNotes`（`{ sampleId, rating?, notes? }`）、`backup:create`。

不在白名单且未在自身 `main.js` 注册 handler 的通道会返回明确错误：`IPC channel '<name>' is not allowed for mods`。

**数据库**：
```js
// 仅允许 SELECT（主进程通过 better-sqlite3 stmt.readonly 硬校验，DELETE/UPDATE/PRAGMA 写操作一律拒绝）
const rows = await api.db.query('SELECT id, file_name FROM samples WHERE bpm > ? LIMIT ?', [128, 20]); // library:read

// 参数化 INSERT：表名正则校验、列名按 PRAGMA table_info 过滤白名单；保护 samples/migrations/sqlite_* 核心表
const res = await api.db.insert('classification_rules', {
  name: 'My Rule', pattern: 'lofi', rule_type: 'keyword', target_category_id: 3, priority: 10, is_active: 1,
}); // 返回 { changes, lastInsertRowid }；需 library:write
```
提示：新增标签优先用 `api.ipc.invoke('tags:create', { name, color })` 以避免重复名称冲突。

### 4.9 Network（主进程免 CORS 代理）

所有 HTTP 请求通过 Electron 主进程 `net.fetch` 发出（主进程校验 `network` 权限，强制只允许 `http:` / `https:`，不受渲染进程 CORS 限制）：

```js
// get 支持三种写法：
await api.network.get(url, { params: { q: 'kick' }, timeout: 10000, responseType: 'json' });
await api.network.get(url, { q: 'kick' });                    // 第二个参数视为 params
await api.network.get(url, { q: 'kick' }, { timeout: 5000 }); // 三参数

await api.network.post(url, { name: 'test' }, { headers: { 'X-Token': '...' } });
await api.network.put(url, data);
await api.network.delete(url, { params: { id: '1' } });
await api.network.fetch(url, { method: 'POST', body: JSON.stringify({ a: 1 }), timeout: 8000 });
await api.network.jsonp(url, 'callback', 10000); // 渲染端 script JSONP
```

返回值统一为 `{ ok, status, statusText, headers, data, url }`（`responseType` 为 `'json'` 时自动尝试 JSON.parse，失败则保留文本）。

### 4.10 UI 扩展点（双签名 + 自动清理）

所有 UI 注册接口同时接受 `method(configObj)` 与 `method(id, configObj)` 两种写法（`mixer.addKnob` 主要用单对象）。位置参数兼容旧写法 `'right'`（映射为 `'floating'`）和 `'left'`（映射为 `'sidebar'`）。

```js
// 1) 顶栏按钮（显示在右上角模组胶囊组：统一 28×28 SVG 图标，严禁 emoji，超量自动收进「⋯」菜单）
// icon 支持内置 SVG 名或自定义 <svg> 字符串；即使传了 emoji 也会被自动替换为内置 SVG，绝不渲染 emoji。
// label 用于「更多模组」菜单文字及悬停提示（悬停会显示 label — tooltip）。
api.ui.toolbar.addButton('my-btn', { icon: 'sliders', label: '控制台', tooltip: '打开控制台', onClick() {} });
api.ui.toolbar.removeButton('my-btn');

// 2) 面板：支持 component 或 render() 函数
//    position: 'floating'（默认，可拖动浮窗，带统一弹出动画）| 'modal'（居中模态框，带遮罩与 Esc 关闭）| 'sidebar'（左侧停靠面板）
api.ui.panel.register('my-panel', {
  title: '我的面板', icon: 'sparkles', position: 'floating',
  render: () => window.React.createElement('div', null, 'Hello Panel'),
});
api.ui.panel.open('my-panel');
api.ui.panel.close('my-panel');
api.ui.panel.unregister('my-panel');

// 3) 设置页选项卡（出现在 设置 → 模组扩展 分组）
api.ui.settings.addTab('my-tab', { title: '我的设置', icon: 'sliders', component: MySettingsComponent });
api.ui.settings.removeTab('my-tab');
api.ui.settings.getAll(); // 当前 settings 状态只读快照

// 4) 混音台扩展旋钮（出现在 混音台 →「模组控制」卡片）
api.ui.mixer.addKnob({ id: 'my-knob', label: '量', min: 0, max: 1, value: 0.5, defaultValue: 0.5, onChange(v) {} });
api.ui.mixer.removeKnob('my-knob');

// 5) 自定义主题（出现在 设置 → 通用 → 主题 列表中）
api.ui.theme.register({
  id: 'cyber', name: 'Cyber Teal',
  variables: {
    '--bg-base': '#0B1220', '--bg-surface': '#111C2E', '--bg-elevated': '#17263D',
    '--text-primary': '#E0F2FE', '--brand-primary': '#38BDF8',
  },
});
api.ui.theme.activate('cyber'); // 内部映射为 custom-mod-cyber

// 6) 旧版别名
api.ui.inject('my-panel-2', { title: '面板', render: () => el }); // 等价于 panel.register
```

可用主题 CSS 变量键：`--bg-base`、`--bg-surface`、`--bg-elevated`、`--bg-hover`、`--bg-active`、`--border-subtle`、`--border-default`、`--border-strong`、`--text-primary`、`--text-secondary`、`--text-tertiary`、`--text-disabled`、`--brand-primary`、`--brand-primary-hover`、`--brand-accent`。

---

## 5. 主进程模组入口（`main.js`）

`main.js` 运行在 Node `vm` 隔离沙箱中（同步脚本 2s 超时，`activate` 8s 超时；不暴露原生 `require`、`process` 或任意 Node API），由主进程宿主传入受限的 `api`：

| 主进程 API | 说明 |
|-----------|------|
| `api.logger.info/warn/error` | 带 `[ModMain:<modId>]` 前缀输出到主进程控制台 |
| `api.ipc.handle(channel, handler)` | 注册 RPC 处理器供本模组渲染端 `api.ipc.invoke` 调用（参数透传，支持返回 Promise，自动解包回传）；禁用时自动注销 |
| `api.ipc.invoke(channel, ...args)` | 调用本模组 handler 或内置 App 白名单通道 |
| `api.db.query(sql, params)` | 参数化只读查询（强制 `library:read` 权限与 `stmt.readonly`） |
| `api.db.insert(table, data)` | 参数化写入（强制 `library:write` 权限、表与列白名单） |
| `api.fs.readFile/writeFile/list` | 沙箱文件读写（`<userData>/mods-data/<modId>/`），自动创建父目录，`list` 返回 `[{ name, isDirectory }]` |
| `api.storage.get/set/remove` | 磁盘持久 KV（保存在模组沙箱目录 `kv.json`，重启不丢；主进程侧同样按 `manifest.permissions` 执行敏感操作校验） |
| `api.classifier.registerRule(rule)` | 插入分类规则（需 `library:write`；支持 `{ name, pattern, targetCategoryId 或 category, priority, ruleType }`；模组禁用时**自动删除这些规则**） |
| `api.notifications.show(title, opts)` | 系统原生桌面通知（Electron Notification） |

```javascript
// main.js
export default {
  activate(api) {
    api.logger.info('main.js started');
    api.ipc.handle('math:sum', (a, b) => Number(a) + Number(b));
  },
};
// renderer.js 中：const sum = await api.ipc.invoke('math:sum', 20, 22); // sum === 42
```

> 注意：主进程 `api.ipc.handle` 与本模组渲染端 `api.ipc.invoke` 是绑定的（按 `modId` 隔离命名空间），A 模组不能直接调用 B 模组的私有 handler。主进程沙箱未暴露 `require`/`process`，所有数据访问请走 `api.db` / `api.fs` / `api.ipc`。

---

## 6. 沙箱与动态模块规则（渲染端）

渲染端模组代码不再用 `new Function` 编译，而是包装成**原生 ES 模块**由浏览器 `import()` 加载
（渲染页 CSP 已移除 `'unsafe-eval'`，与主进程 `vm` 的 `codeGeneration: { strings: false, wasm: false }` 对齐）。
每次启用都会重新实例化独立的模块作用域与受控全局门面：

- `export default`、顶层 `function activate` / `export function activate` 均被支持。
- 顶层静态 `import ... from '...'` 会被剥离为注释（请勿在模组内写裸 import 第三方包）。
- 动态 `import('sonner')`、`import('react')`、`import('tone')` 会被重写为受控的 `__modImport` 并真实返回对应模块：
  ```javascript
  const { toast } = await import('sonner'); // 可用！
  const Tone = window.Tone;                  // 应用已预加载 Tone.js 到 window.Tone，推荐直接用
  const React = window.React;                // 也可用 window.useState / window.useEffect 等 hooks
  ```
- 其他模块名的动态 `import(...)` 会 reject 并报错：`模组沙箱不允许动态导入模块: "..."`。

### 6.1 渲染端可用全局（收窄后的门面）

模组函数体内的全局名被参数遮蔽为受控门面，**不再直接暴露真实 `window` / `electronAPI`**：

| 能力 | 模组可见形式 | 说明 |
|---|---|---|
| React / Tone | `window.React`、`window.Tone`、hooks | 只读代理，禁止改写共享模块 |
| 定时器 / 动画帧 | `setTimeout`、`setInterval`、`requestAnimationFrame` | 自动追踪，模组停用时统一清理 |
| window 事件 | `window.addEventListener / removeEventListener` | 启用期间监听，停用时自动移除 |
| DOM 查询 | `document.querySelector / querySelectorAll / getElementById` 等只读方法 | 只读；写 DOM 请走 `api.ui` |
| 剪贴板 | `navigator.clipboard.writeText` | 只开放写入；其余 `navigator.*` 会抛错 |
| 扩展属性 | `window.xxx = ...` | 写入每个模组独立的沙箱存储对象，不污染真实 `window` |
| 线程/音频上下文 | 无 | 新增 AudioContext 请用 `api.audio.getContext()`（需要 `audio:engine`） |
| 网络 | 仅 `api.network`（主进程 `net.fetch` + `network` 权限校验） | 直接 `fetch` / `XMLHttpRequest` / `WebSocket` / `EventSource` 会抛错 |
| 存储 | 仅 `api.storage`（主进程 KV + `storage:read/write` 权限校验） | 直接 `localStorage` / `sessionStorage` / `indexedDB` 会抛错 |
| 主进程桥接 | 仅 `api.ipc` / `api.db` / `api.fs`（均需对应权限） | `window.electronAPI`、`require`、`process` 访问直接抛错 |
| 动态代码 | 无 | `new Function` / `eval` 被 CSP 与遮蔽拦截；CSP 缺失时仍有门面拦截 `Function` |

> 说明：这是与主进程权限校验配套的纵深防御，不是独立安全边界——只安装可信来源的模组；主进程仍是所有
> 数据/文件/网络请求的权威校验点。每次启用模组时主进程签发一次性能力令牌，仅放入该模组的 `api` 闭包，
> 所有 `mod:*` 数据/文件/网络/KV 通道都会校验令牌与磁盘 manifest 权限；生产构建的 CSP 不含 `'unsafe-eval'`
> 与 `'unsafe-inline'`，仅放行 `blob:` 供模组原生 ESM 加载。模组内 `console.*` 已统一转发到应用日志（带 `[Mod:<id>]` 前缀）。

---

## 7. 完整示例：母线 DJ 滤波器 + 混音旋钮

```javascript
// dj-filter.mod.js —— 直接保存后拖入主窗口即可听到效果
export default {
  id: 'com.example.dj-filter',
  name: 'DJ Lowpass Filter',
  version: '1.0.0',
  permissions: ['audio:engine', 'ui:inject'],
  activate(api) {
    const ctx = api.audio.getContext();
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 20000;
    filter.Q.value = 1.2;
    api.audio.insertEffect('dj-lp', filter);

    api.ui.mixer.addKnob({
      id: 'dj-lp-knob', label: '截止频率', min: 200, max: 20000, value: 20000, defaultValue: 20000,
      onChange(v) { filter.frequency.setTargetAtTime(v, ctx.currentTime, 0.02); },
    });
    api.ui.toolbar.addButton('dj-lp-reset', {
      icon: 'sliders', label: '滤波复位',
      onClick: () => filter.frequency.setTargetAtTime(20000, ctx.currentTime, 0.05),
    });
  },
  // deactivate 可省略：滤波器、旋钮、按钮全部会被框架自动移除
};
```

---

## 8. 调试与自检

1. **使用官方「模组测试套件」自检**：设置 → 模组 →「安装官方示例」启用「模组测试套件」→ 点击顶部工具栏「🧪 测试」→「▶ 全部测试」。48 项硬断言全部变绿即说明当前环境的存储、IPC、数据库、沙箱、音频、MIDI、网络与 UI 扩展全部正常。
2. **开启开发者工具**：查看以 `[Mod:<modId>]` 与 `[ModMain:<modId>]` 开头的日志。
3. **常见报错对照**：
   - `Permission denied: 模组需要权限 "xxx"` → 在 `manifest.permissions`（或单文件 `permissions` 数组）中补上对应权限并重新安装。
   - `无效的模组：缺少合法的 id` → 检查 `id` 是否符合命名规则且不是纯中文/特殊符号。
   - `API incompatible: 模组需要 API vX...` → 模组声明的 `apiVersion` 主版本高于当前应用（当前为 `1.0.0`）。
   - `db.query 仅允许只读 SELECT 查询` → 写数据请改用 `db.insert` 或白名单写入 IPC。

---

## 9. 常见问题

**Q: 模组可以访问 Node.js 原生 API（require('fs') 等）吗？**
A: 不可以。主进程 `main.js` 运行在 Node `vm` 隔离沙箱中，不注入 `require`/`process`；渲染端同样不暴露 `require`/`process`/`electronAPI`。请使用 `api.fs`（沙箱文件系统）、`api.db`（受控数据库）、`api.storage`、`api.network` 与 `api.ipc`。

**Q: 模组里直接写 `fetch()` / `localStorage` / `new AudioContext()` 为什么会报错？**
A: 渲染端全局门面只开放受控能力：网络走 `api.network`（需要 `network` 权限，由主进程代理并校验），存储走 `api.storage`（主进程 `kv.json` + 权限校验），音频上下文走 `api.audio.getContext()`（需要 `audio:engine`）。这样每项敏感能力都会在主进程按 manifest 权限再次校验。

**Q: 多个模组注册同名按钮/面板怎么办？**
A: UI 注册表以 `id` 为键，后注册的同 `id` 会覆盖先注册的。请使用带模组前缀的 id（如 `com.myname.my-feature-btn`）避免冲突。

**Q: 如何更新已安装的模组？**
A: 修改代码后重新拖入或从模组管理器安装同 `id` 的文件即可。框架会先卸载旧实例并清理其作用域，再安装启用新版本。模组配置保存在 `api.storage` 中不会因更新丢失。

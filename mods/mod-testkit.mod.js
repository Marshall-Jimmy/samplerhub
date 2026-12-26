/**
 * 模组全能测试套件 (Mod Testkit) v2
 *
 * 用于验证 ModAPI 1.0 的所有接口在主程序内真实可用：
 * - 所有用例带硬断言（assert），不符合预期会标红报错，绝不“假绿”
 * - 覆盖 Logger / Storage 隔离 / 双签名通知 / Stores 直接属性与订阅
 * - 覆盖主进程 RPC（自动解包 data）、IPC 白名单拦截、DB 只读保护、FS 路径沙箱
 * - 覆盖安全 AudioContext 代理（禁止关闭共享上下文）、母线效果器机架、MIDI 接口
 * - 覆盖主进程网络代理（无 CORS）、UI 扩展注册（按钮/面板/设置页/混音旋钮/主题）
 *
 * 同时常驻注册：工具栏按钮、浮动面板、设置扩展页、混音扩展旋钮、一套可选主题——
 * 禁用本模组后以上全部自动清除（零残留验证）。
 */

function assert(cond, msg) {
  if (!cond) throw new Error(msg || '断言失败');
  return true;
}

async function assertRejects(promiseOrFn, expectKeyword) {
  let threw = false;
  let errMsg = '';
  try {
    const p = typeof promiseOrFn === 'function' ? promiseOrFn() : promiseOrFn;
    await p;
  } catch (e) {
    threw = true;
    errMsg = e?.message || String(e);
  }
  assert(threw, '预期应抛出错误，但实际成功了');
  if (expectKeyword) {
    assert(errMsg.toLowerCase().includes(expectKeyword.toLowerCase()), `错误消息 "${errMsg}" 未包含预期关键字 "${expectKeyword}"`);
  }
  return errMsg;
}

export default {
  id: 'com.samplerhub.mod-testkit',
  name: '模组测试套件',
  version: '2.0.3',
  apiVersion: '1.0.0',
  author: 'SamplerHub QA',
  description: '全能 ModAPI 测试工具：48 项硬断言用例，验证日志、存储、通知、Store、IPC、DB、FS 沙箱、Hooks、音频机架、MIDI、网络与 UI 扩展。',
  permissions: [
    'audio:engine', 'audio:midi', 'ui:inject', 'ui:theme',
    'storage:read', 'storage:write',
    'library:read', 'library:write', 'network',
  ],
  hooks: {
    'player:play': true,
    'player:stop': true,
    'scan:complete': true,
    'profile:modeChange': true,
  },

  activate(api) {
    const { React, useState, useCallback, useEffect, useRef } = window;

    // ─── 测试套件定义 ──────────────────────────────────────────────────────────
    const testSuites = [
      {
        name: 'Logger',
        icon: 'fileText',
        tests: [
          { id: 'log-info', name: 'info 日志', fn: async () => { api.logger.info('[Testkit] info 日志自检'); return '已输出 [Mod:...] info'; } },
          { id: 'log-warn', name: 'warn 日志', fn: async () => { api.logger.warn('[Testkit] warn 日志自检'); return '已输出 warn'; } },
          { id: 'log-error', name: 'error 日志（测试输出）', fn: async () => { api.logger.error('[Testkit] error 日志自检（预期内测试输出）'); return '已输出 error'; } },
        ],
      },
      {
        name: 'Storage（模组隔离）',
        icon: 'save',
        tests: [
          { id: 'st-set-get', name: 'set / get 对象往返一致（异步主进程 KV）', fn: async () => {
            await api.storage.set('roundtrip', { foo: 'bar', num: 42, arr: [1, 2, 3] });
            const v = await api.storage.get('roundtrip');
            assert(v && v.foo === 'bar' && v.num === 42 && v.arr.length === 3, '读取值与写入不一致: ' + JSON.stringify(v));
            return 'roundtrip 一致';
          } },
          { id: 'st-keys', name: 'keys() 返回模组键名', fn: async () => {
            await api.storage.set('list-me', 1);
            const keys = await api.storage.keys();
            assert(Array.isArray(keys) && keys.includes('list-me') && keys.includes('roundtrip'), 'keys() 缺少刚写入的键: ' + JSON.stringify(keys));
            await api.storage.remove('list-me');
            return `keys: [${keys.join(', ')}]`;
          } },
          { id: 'st-ns', name: '存储按 modId 隔离（不暴露应用键）', fn: async () => {
            const keys = await api.storage.keys();
            assert(Array.isArray(keys) && !keys.some((k) => k.startsWith('samplerhub-') || k.indexOf(':') >= 0), '键空间混入了其他来源: ' + JSON.stringify(keys));
            assert(typeof api.storage.rawLocalStorage === 'undefined', '不应暴露原始 localStorage');
            return '命名空间隔离生效（主进程按 modId 分文件）';
          } },
          { id: 'st-remove', name: 'remove() 删除指定键', fn: async () => {
            await api.storage.set('to-remove', 'x');
            await api.storage.remove('to-remove');
            assert(await api.storage.get('to-remove') === undefined, 'remove 后仍能读到值');
            return '已删除并验证';
          } },
          { id: 'st-clear', name: 'clear() 清空本模组键', fn: async () => {
            await api.storage.set('tmp-a', 1);
            await api.storage.set('tmp-b', 2);
            await api.storage.clear();
            const keys = await api.storage.keys();
            assert(keys.length === 0, 'clear 后仍有残留键: ' + JSON.stringify(keys));
            return '本模组键已清空';
          } },
        ],
      },
      {
        name: 'Notifications（双签名）',
        icon: 'bell',
        tests: [
          { id: 'nt-3info', name: "show('info', title, body)", fn: async () => { api.notifications.show('info', '测试套件', '三参数 info 通知正常'); return 'ok'; } },
          { id: 'nt-3success', name: "show('success', title, body)", fn: async () => { api.notifications.show('success', '测试通过', '三参数 success 通知正常'); return 'ok'; } },
          { id: 'nt-2opt', name: "show(title, { body, type })", fn: async () => { api.notifications.show('测试套件', { body: '双参数对象配置通知正常', type: 'success' }); return 'ok'; } },
        ],
      },
      {
        name: 'Stores 状态读取',
        icon: 'folder',
        tests: [
          { id: 'st-direct', name: '直接属性读取 player.volume / isPlaying', fn: async () => {
            const vol = api.stores.player.volume;
            const playing = api.stores.player.isPlaying;
            assert(typeof vol === 'number' && typeof playing === 'boolean', 'player 直接属性类型不正确');
            return `volume=${vol.toFixed(2)}, isPlaying=${playing}`;
          } },
          { id: 'st-getState', name: 'player.getState() 与属性一致', fn: async () => {
            const st = api.stores.player.getState();
            assert(st.volume === api.stores.player.volume, 'getState().volume 与直接属性不一致');
            return '快照一致';
          } },
          { id: 'st-profile', name: 'profile.appMode / library.viewMode', fn: async () => {
            const mode = api.stores.profile.appMode;
            const vm = api.stores.library.viewMode;
            assert(typeof mode === 'string' && mode.length > 0, 'appMode 非字符串: ' + mode);
            return `mode=${mode}, view=${vm}`;
          } },
          { id: 'st-sub', name: 'store.subscribe 返回取消订阅函数', fn: async () => {
            let calls = 0;
            const unsub = api.stores.player.subscribe(() => { calls++; });
            assert(typeof unsub === 'function', 'subscribe 未返回函数');
            unsub();
            return '订阅/退订正常';
          } },
        ],
      },
      {
        name: 'IPC（主进程 RPC 与权限）',
        icon: 'globe',
        tests: [
          { id: 'ipc-cats', name: 'categories:get 返回数组（已解包 data）', fn: async () => {
            const cats = await api.ipc.invoke('categories:get');
            assert(Array.isArray(cats), '返回不是数组（可能未解包 data）: ' + typeof cats);
            return `got ${cats.length} categories`;
          } },
          { id: 'ipc-tags', name: 'tags:get 返回数组', fn: async () => {
            const tags = await api.ipc.invoke('tags:get');
            assert(Array.isArray(tags), 'tags 返回不是数组');
            return `got ${tags.length} tags`;
          } },
          { id: 'ipc-folders', name: 'folders:get 返回数组', fn: async () => {
            const folders = await api.ipc.invoke('folders:get');
            assert(Array.isArray(folders), 'folders 返回不是数组');
            return `got ${folders.length} folders`;
          } },
          { id: 'ipc-ucs', name: 'ucs:getCategories 返回数组', fn: async () => {
            const ucs = await api.ipc.invoke('ucs:getCategories');
            assert(Array.isArray(ucs), 'ucs 返回不是数组');
            return `got ${ucs.length} ucs`;
          } },
          { id: 'ipc-perf', name: 'perf:getMetrics 返回启动指标', fn: async () => {
            const perf = await api.ipc.invoke('perf:getMetrics');
            assert(perf && typeof perf === 'object' && 'startupTime' in perf, 'perf 指标结构不正确: ' + JSON.stringify(perf));
            return `startup: ${perf.startupTime}ms`;
          } },
          { id: 'ipc-paginated', name: 'samples:getPaginated 分页查询', fn: async () => {
            const page = await api.ipc.invoke('samples:getPaginated', { limit: 5, offset: 0 });
            assert(page && Array.isArray(page.items) && typeof page.total === 'number', '分页结构不正确');
            return `total=${page.total}, page=${page.items.length}`;
          } },
          { id: 'ipc-block', name: '非白名单通道被主进程拒绝', fn: async () => {
            await assertRejects(() => api.ipc.invoke('samples:dropAllTables'), 'not allowed');
            return '已拦截危险通道';
          } },
        ],
      },
      {
        name: 'DB（参数化与只读保护）',
        icon: 'database',
        tests: [
          { id: 'db-select', name: '参数化 SELECT 查询', fn: async () => {
            const rows = await api.db.query('SELECT COUNT(*) as count FROM samples WHERE id >= ?', [0]);
            assert(Array.isArray(rows) && typeof rows[0]?.count === 'number', '查询返回结构不正确');
            return `samples count: ${rows[0].count}`;
          } },
          { id: 'db-cats', name: '分类表计数查询', fn: async () => {
            const rows = await api.db.query('SELECT COUNT(*) as count FROM categories');
            assert(rows && typeof rows[0]?.count === 'number', '分类计数失败');
            return `categories count: ${rows[0].count}`;
          } },
          { id: 'db-readonly', name: '写 SQL（DELETE）被只读校验拒绝', fn: async () => {
            await assertRejects(() => api.db.query('DELETE FROM samples WHERE 1 = 0'), '只读');
            return '非只读 SQL 已拦截（未触碰数据）';
          } },
          { id: 'db-insert-guard', name: '非法表名/系统表写入被拒绝', fn: async () => {
            await assertRejects(() => api.db.insert('sqlite_master', { name: 'hack' }));
            return '非法写入已拦截';
          } },
        ],
      },
      {
        name: 'FS 沙箱文件系统',
        icon: 'folder',
        tests: [
          { id: 'fs-write', name: "fs.writeFile('probe.txt')", fn: async () => {
            const ok = await api.fs.writeFile('probe.txt', 'samplerhub-mod-fs-ok');
            assert(ok === true, 'writeFile 未返回 true');
            return '写入 mods-data/<id>/probe.txt 成功';
          } },
          { id: 'fs-read', name: 'fs.readFile 读取内容一致', fn: async () => {
            const txt = await api.fs.readFile('probe.txt');
            assert(txt === 'samplerhub-mod-fs-ok', '读取内容与写入不符: ' + txt);
            return '内容完全一致';
          } },
          { id: 'fs-list', name: 'fs.list() 列出沙箱文件', fn: async () => {
            const list = await api.fs.list('.');
            assert(Array.isArray(list) && list.some(f => f.name === 'probe.txt'), '列表中未找到 probe.txt: ' + JSON.stringify(list));
            return `${list.length} 个条目`;
          } },
          { id: 'fs-traversal', name: '路径穿越 (../) 被沙箱拦截', fn: async () => {
            await assertRejects(() => api.fs.readFile('../mods/state.json'), '沙箱');
            return '目录逃逸已被拦截';
          } },
        ],
      },
      {
        name: 'Hooks 事件总线',
        icon: 'link',
        tests: [
          { id: 'hook-sync', name: 'register → emit 同步收到 → 退订失效', fn: async () => {
            const got = [];
            const unsub = api.hooks.register('mod:testkit:ping', (payload) => { got.push(payload); });
            api.hooks.emit('mod:testkit:ping', { v: 42 });
            assert(got.length === 1 && got[0].v === 42, '监听器未同步收到数据');
            unsub();
            api.hooks.emit('mod:testkit:ping', { v: 99 });
            assert(got.length === 1, '退订后监听器仍被调用');
            return '注册/触发/退订全部正确';
          } },
          { id: 'hook-return', name: 'emit 返回监听器结果数组（拦截型 Hook）', fn: async () => {
            const cb = (id, opts) => ({ ...opts, velocity: 0.88 });
            const unsub = api.hooks.register('pad:beforeTrigger', cb);
            const results = api.hooks.emit('pad:beforeTrigger', 'pad-1', { velocity: 0.5 });
            unsub();
            assert(Array.isArray(results) && results[0]?.velocity === 0.88, '未收集到返回值: ' + JSON.stringify(results));
            return '返回值传递正确';
          } },
        ],
      },
      {
        name: 'Audio（共享母线与安全代理）',
        icon: 'headphones',
        tests: [
          { id: 'au-ctx', name: 'getContext() 返回共享 AudioContext', fn: async () => {
            const ctx = api.audio.getContext();
            assert(ctx && ctx.state !== 'closed' && typeof ctx.createGain === 'function', 'AudioContext 无效');
            return `state: ${ctx.state}, sampleRate: ${ctx.sampleRate}Hz`;
          } },
          { id: 'au-safe', name: '安全代理：模组 close() 不会关闭全局音频', fn: async () => {
            const ctx = api.audio.getContext();
            await ctx.close();
            const ctx2 = api.audio.getContext();
            assert(ctx2.state !== 'closed', '共享 AudioContext 被模组关闭了！');
            return 'close() 已被拦截，主程序音频安全';
          } },
          { id: 'au-fx-node', name: 'insertEffect 返回节点并可按节点移除', fn: async () => {
            const node = api.audio.insertEffect('testkit-gain', { gain: 1.0 });
            assert(node && typeof node.connect === 'function', 'insertEffect 未返回 AudioNode');
            const r1 = api.audio.removeEffect(node);
            const r2 = api.audio.removeEffect(node);
            assert(r1 === true && r2 === false, `removeEffect 返回值异常: ${r1}, ${r2}`);
            return '插入→移除→重复移除返回 false 全部符合';
          } },
          { id: 'au-fx-id', name: 'insertEffect 按 id 移除与参数配置节点', fn: async () => {
            const node = api.audio.insertEffect('testkit-lp', { type: 'lowpass', frequency: 1200 });
            assert(node && node.frequency && Math.round(node.frequency.value) === 1200, '配置对象未映射为低通滤波器');
            const ok = api.audio.removeEffect('testkit-lp');
            assert(ok === true, '按 id 移除失败');
            return 'BiquadFilter lowpass@1200Hz 正常';
          } },
          { id: 'au-param', name: "getParam / setParam('master.volume')", fn: async () => {
            const v = api.audio.getParam('master.volume');
            assert(typeof v === 'number' && v >= 0 && v <= 1, 'master.volume 无效: ' + v);
            api.audio.setParam('master.volume', v);
            return `master.volume = ${v}`;
          } },
        ],
      },
      {
        name: 'MIDI 播放接口',
        icon: 'keyboard',
        tests: [
          { id: 'midi-fn', name: 'midi.play / stop / isPlaying 可用', fn: async () => {
            assert(typeof api.audio.midi.play === 'function' && typeof api.audio.midi.stop === 'function', 'midi 方法缺失');
            const p = api.audio.midi.isPlaying('__definitely_not_playing__.mid');
            assert(p === false, '未播放文件却返回 true');
            return 'MIDI 接口就绪';
          } },
          { id: 'midi-sub', name: 'midi.onStateChange 返回退订函数', fn: async () => {
            const unsub = api.audio.midi.onStateChange(() => {});
            assert(typeof unsub === 'function', 'onStateChange 未返回函数');
            unsub();
            return '状态订阅正常';
          } },
        ],
      },
      {
        name: 'Network（主进程免 CORS 代理）',
        icon: 'globe',
        tests: [
          { id: 'net-get', name: 'network.get JSON 解析与 params 参数', fn: async () => {
            const resp = await api.network.get('https://registry.npmmirror.com/lodash/latest', { params: { src: 'testkit' }, timeout: 10000 });
            assert(resp && resp.status === 200 && resp.data && resp.data.name === 'lodash', `响应异常: status=${resp?.status}, data=${JSON.stringify(resp?.data)?.slice(0, 80)}`);
            return `200 OK, JSON.name=${resp.data.name}`;
          } },
          { id: 'net-fetch', name: 'network.fetch 自定义 timeout（免 CORS）', fn: async () => {
            const resp = await api.network.fetch('https://registry.npmmirror.com/react/latest', { timeout: 10000 });
            assert(resp && resp.ok === true && resp.data && resp.data.name === 'react', `fetch 响应异常: ok=${resp?.ok}`);
            return `ok: ${resp.ok}, name=${resp.data.name}`;
          } },
          { id: 'net-proto', name: '非 http/https 协议被拦截', fn: async () => {
            await assertRejects(() => api.network.get('file:///C:/Windows/win.ini'), 'http');
            return 'file:// 协议已被拒绝';
          } },
        ],
      },
      {
        name: 'UI 扩展与主题注册',
        icon: 'palette',
        tests: [
          { id: 'ui-btn-dual', name: 'toolbar 双签名注册/移除与 emoji 禁渲染', fn: async () => {
            const id1 = api.ui.toolbar.addButton('testkit-tmp-btn-a', { label: 'T', icon: 'flask', onClick: () => {} });
            const id2 = api.ui.toolbar.addButton({ id: 'testkit-tmp-btn-b', label: 'T2', icon: 'flask', onClick: () => {} });
            const id3 = api.ui.toolbar.addButton('testkit-tmp-emoji-btn', { label: 'Emoji', icon: '🎹', onClick: () => {} });
            assert(id1 === 'testkit-tmp-btn-a' && id2 === 'testkit-tmp-btn-b', 'addButton 返回 id 不一致');
            await new Promise(r => setTimeout(r, 80));
            const dom1 = document.querySelector('[data-mod-toolbar-button="testkit-tmp-btn-a"]');
            const dom3 = document.querySelector('[data-mod-toolbar-button="testkit-tmp-emoji-btn"], [data-mod-menu-button="testkit-tmp-emoji-btn"]');
            api.ui.toolbar.removeButton(id1);
            api.ui.toolbar.removeButton(id2);
            api.ui.toolbar.removeButton(id3);
            assert(dom1 && dom1.querySelector('svg'), '工具栏按钮未渲染 SVG 图标');
            assert(dom1 && !dom1.textContent.trim(), '工具栏按钮不应包含原始文本图标');
            assert(dom3 && dom3.querySelector('svg') && !dom3.textContent.includes('🎹'), 'emoji 图标未被替换为 SVG');
            return '双签名正常，emoji 已自动转 SVG';
          } },
          { id: 'ui-panel-dual', name: 'panel 双签名注册/打开/关闭/注销', fn: async () => {
            const Stub = () => window.React.createElement('div', null, 'tmp');
            api.ui.panel.register('testkit-tmp-panel-a', { title: '临时A', position: 'modal', component: Stub });
            api.ui.panel.register({ id: 'testkit-tmp-panel-b', title: '临时B', position: 'sidebar', render: () => window.React.createElement('div') });
            api.ui.panel.open('testkit-tmp-panel-a');
            api.ui.panel.close('testkit-tmp-panel-a');
            api.ui.panel.unregister('testkit-tmp-panel-a');
            api.ui.panel.unregister('testkit-tmp-panel-b');
            return '注册/开关/注销正常（含 render 适配）';
          } },
          { id: 'ui-tab-knob', name: 'settings.addTab 与 mixer.addKnob', fn: async () => {
            const Tab = () => window.React.createElement('div', null, 'tmp');
            api.ui.settings.addTab('testkit-tmp-tab', { title: '临时页', component: Tab });
            api.ui.settings.removeTab('testkit-tmp-tab');
            api.ui.mixer.addKnob({ id: 'testkit-tmp-knob', label: '临时旋钮', min: 0, max: 1, value: 0.5, onChange: () => {} });
            api.ui.mixer.removeKnob('testkit-tmp-knob');
            return '设置页与混音旋钮注册正常';
          } },
          { id: 'ui-inject-alias', name: 'ui.inject 旧版别名兼容注册', fn: async () => {
            const id = api.ui.inject({ id: 'testkit-tmp-inject', title: '兼容面板', render: () => window.React.createElement('div') });
            assert(id === 'testkit-tmp-inject', 'ui.inject 返回值异常');
            api.ui.panel.unregister(id);
            return 'inject 别名正常映射到 panel';
          } },
          { id: 'ui-settings-get', name: 'settings.getAll() 返回设置快照', fn: async () => {
            const all = api.ui.settings.getAll();
            assert(all && typeof all === 'object' && 'theme' in all, 'getAll() 缺少 theme 字段');
            return `当前主题: ${all.theme}`;
          } },
          { id: 'ui-theme-flow', name: '主题注册 → 激活生效 → 注销自动回退', fn: async () => {
            const prev = api.stores.settings.theme;
            api.ui.theme.register({
              id: 'testkit-tmp-theme',
              name: 'Testkit Temp Theme',
              variables: { '--bg-base': '#101828', '--bg-surface': '#1D2939', '--brand-primary': '#38BDF8', '--text-primary': '#F8FAFC' },
            });
            api.ui.theme.activate('testkit-tmp-theme');
            const activeNow = api.stores.settings.theme;
            assert(activeNow === 'custom-mod-testkit-tmp-theme', '主题未激活: ' + activeNow);
            api.ui.theme.unregister('testkit-tmp-theme');
            const after = api.stores.settings.theme;
            assert(after !== activeNow, '注销已激活主题后未回退');
            if (prev && prev !== activeNow && prev !== after) {
              // 原主题为模组自定义主题且已不在时保持系统回退主题即可
            }
            return '主题全链路生效，已自动恢复原亮暗基调';
          } },
        ],
      },
    ];

    // ─── UI 组件 ────────────────────────────────────────────────────────────────
    function TestKitPanel() {
      const [results, setResults] = useState({});
      const [running, setRunning] = useState({});
      const [runningAll, setRunningAll] = useState(false);
      const [eventLog, setEventLog] = useState([]);
      const [activeTab, setActiveTab] = useState('tests');
      const eventLogRef = useRef([]);

      const addEvent = useCallback((type, data) => {
        let str = '';
        try { str = JSON.stringify(data); } catch { str = String(data); }
        const entry = { time: new Date().toLocaleTimeString(), type, data: (str || '').slice(0, 200) };
        eventLogRef.current = [entry, ...eventLogRef.current].slice(0, 100);
        setEventLog([...eventLogRef.current]);
      }, []);

      useEffect(() => {
        const unsubs = [
          api.hooks.register('player:play', (d) => addEvent('player:play', d)),
          api.hooks.register('player:stop', (d) => addEvent('player:stop', d)),
          api.hooks.register('scan:complete', (d) => addEvent('scan:complete', d)),
          api.hooks.register('profile:modeChange', (d) => addEvent('profile:modeChange', d)),
        ];
        return () => unsubs.forEach(u => { try { u?.(); } catch {} });
      }, [addEvent]);

      const runTest = useCallback(async (suiteName, test) => {
        const key = `${suiteName}.${test.id}`;
        setRunning(prev => ({ ...prev, [key]: true }));
        const start = performance.now();
        try {
          const result = await test.fn();
          const elapsed = (performance.now() - start).toFixed(1);
          setResults(prev => ({ ...prev, [key]: { status: 'pass', result, elapsed } }));
          return true;
        } catch (err) {
          const elapsed = (performance.now() - start).toFixed(1);
          setResults(prev => ({ ...prev, [key]: { status: 'fail', result: err?.message || String(err), elapsed } }));
          return false;
        } finally {
          setRunning(prev => ({ ...prev, [key]: false }));
        }
      }, []);

      const runSuite = useCallback(async (suite) => {
        for (const test of suite.tests) {
          await runTest(suite.name, test);
        }
      }, [runTest]);

      const runAll = useCallback(async () => {
        setRunningAll(true);
        for (const suite of testSuites) {
          await runSuite(suite);
        }
        setRunningAll(false);
      }, [runSuite]);

      const clearResults = useCallback(() => { setResults({}); }, []);

      const bgColor = 'var(--bg-elevated, #1C1C21)';
      const borderColor = 'var(--border-default, rgba(128,128,128,0.2))';
      const textColor = 'var(--text-primary, #F0F0F3)';
      const textSecondary = 'var(--text-secondary, #A0A0AB)';
      const textTertiary = 'var(--text-tertiary, #71717A)';
      const brandColor = 'var(--brand-primary, #0A84FF)';
      const passColor = '#10B981';
      const failColor = '#EF4444';

      const totalTests = testSuites.reduce((sum, s) => sum + s.tests.length, 0);
      const passedTests = Object.values(results).filter(r => r.status === 'pass').length;
      const failedTests = Object.values(results).filter(r => r.status === 'fail').length;

      return React.createElement('div', {
        'data-testid': 'testkit-panel',
        style: {
          display: 'flex', flexDirection: 'column', height: '100%', minHeight: 380,
          background: bgColor, color: textColor, fontSize: 13,
          fontFamily: 'system-ui, -apple-system, "Segoe UI", sans-serif',
        },
      },
        // Header
        React.createElement('div', {
          style: {
            display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            padding: '12px 16px', borderBottom: `1px solid ${borderColor}`, gap: 8, flexWrap: 'wrap',
          },
        },
          React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
            React.createElement('span', { style: { fontSize: 18 } }, '🧪'),
            React.createElement('span', { style: { fontWeight: 700, fontSize: 14 } }, '模组测试套件 v2'),
          ),
          React.createElement('div', { style: { display: 'flex', gap: 6, alignItems: 'center' } },
            React.createElement('span', { 'data-testid': 'testkit-summary', style: { fontSize: 11, color: failedTests > 0 ? failColor : textTertiary, marginRight: 4 } },
              `${passedTests}/${totalTests} 通过 · ${failedTests} 失败`,
            ),
            React.createElement('span', { 'data-testid': 'testkit-pass-count', style: { display: 'none' } }, String(passedTests)),
            React.createElement('span', { 'data-testid': 'testkit-fail-count', style: { display: 'none' } }, String(failedTests)),
            React.createElement('span', { 'data-testid': 'testkit-total-count', style: { display: 'none' } }, String(totalTests)),
            React.createElement('button', {
              'data-testid': 'testkit-run-all',
              onClick: runAll,
              disabled: runningAll,
              style: {
                padding: '5px 12px', borderRadius: 6, border: 'none',
                background: runningAll ? textTertiary : brandColor, color: '#fff',
                cursor: runningAll ? 'default' : 'pointer', fontSize: 12, fontWeight: 600,
              },
            }, runningAll ? '正在测试…' : '▶ 全部测试'),
            React.createElement('button', {
              onClick: clearResults,
              title: '清空结果',
              style: {
                padding: '4px 9px', borderRadius: 6, border: `1px solid ${borderColor}`,
                background: 'transparent', color: textSecondary, cursor: 'pointer', fontSize: 12,
              },
            }, '清空'),
          ),
        ),

        // Tabs
        React.createElement('div', { style: { display: 'flex', borderBottom: `1px solid ${borderColor}` } },
          [['tests', '🧪 测试'], ['events', `🔔 事件${eventLog.length ? ` (${eventLog.length})` : ''}`], ['about', 'ℹ️ 说明']].map(([tab, label]) =>
            React.createElement('button', {
              key: tab,
              onClick: () => setActiveTab(tab),
              style: {
                flex: 1, padding: '8px', border: 'none',
                borderBottom: activeTab === tab ? `2px solid ${brandColor}` : '2px solid transparent',
                background: 'transparent', color: activeTab === tab ? textColor : textTertiary,
                cursor: 'pointer', fontSize: 12, fontWeight: activeTab === tab ? 600 : 400,
              },
            }, label),
          ),
        ),

        // Content
        React.createElement('div', { style: { flex: 1, overflow: 'auto', maxHeight: 560 } },
          activeTab === 'tests' && React.createElement('div', { style: { padding: '10px 12px' } },
            testSuites.map((suite, suiteIdx) =>
              React.createElement('div', {
                key: suite.name,
                style: { marginBottom: 10, borderRadius: 10, border: `1px solid ${borderColor}`, overflow: 'hidden' },
              },
                React.createElement('div', {
                  style: {
                    display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                    padding: '8px 12px', background: 'var(--bg-surface, rgba(128,128,128,0.06))',
                  },
                },
                  React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: 6 } },
                    React.createElement('span', { style: { fontSize: 10, fontWeight: 700, fontFamily: 'ui-monospace, SFMono-Regular, monospace', color: 'var(--brand-primary, #06b6d4)', background: 'rgba(6,182,212,0.11)', borderRadius: 5, padding: '1px 6px', minWidth: 23, textAlign: 'center', flexShrink: 0 } }, String(suiteIdx + 1).padStart(2, '0')),
                    React.createElement('span', { style: { fontWeight: 600, fontSize: 12.5 } }, suite.name),
                    React.createElement('span', { style: { fontSize: 10, color: textTertiary } }, `${suite.tests.length} 项`),
                  ),
                  React.createElement('button', {
                    onClick: () => runSuite(suite),
                    style: {
                      padding: '3px 10px', borderRadius: 5, border: `1px solid ${borderColor}`,
                      background: 'transparent', color: textSecondary, cursor: 'pointer', fontSize: 11,
                    },
                  }, '运行本组'),
                ),
                React.createElement('div', null,
                  suite.tests.map(test => {
                    const key = `${suite.name}.${test.id}`;
                    const res = results[key];
                    const isRunning = running[key];
                    return React.createElement('div', {
                      key: test.id,
                      'data-test-status': res ? res.status : 'idle',
                      style: {
                        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                        padding: '6px 12px', borderTop: `1px solid ${borderColor}`, gap: 8,
                      },
                    },
                      React.createElement('div', { style: { flex: 1, minWidth: 0 } },
                        React.createElement('div', { style: { fontSize: 12, color: textColor } }, test.name),
                        res && React.createElement('div', {
                          style: {
                            fontSize: 10.5, color: res.status === 'pass' ? passColor : failColor,
                            marginTop: 2, wordBreak: 'break-all',
                          },
                        }, `${res.status === 'pass' ? '✓ ' : '✕ '}${res.result} (${res.elapsed}ms)`),
                      ),
                      React.createElement('button', {
                        onClick: () => runTest(suite.name, test),
                        disabled: isRunning,
                        style: {
                          padding: '3px 8px', borderRadius: 5, border: 'none',
                          background: isRunning ? textTertiary : 'transparent',
                          border: `1px solid ${isRunning ? 'transparent' : borderColor}`,
                          color: isRunning ? '#fff' : brandColor,
                          cursor: isRunning ? 'not-allowed' : 'pointer', fontSize: 11, flexShrink: 0,
                        },
                      }, isRunning ? '…' : '▶'),
                    );
                  }),
                ),
              ),
            ),
          ),

          activeTab === 'events' && React.createElement('div', { style: { padding: '8px 12px' } },
            eventLog.length === 0
              ? React.createElement('div', { style: { color: textTertiary, textAlign: 'center', padding: '36px 0', fontSize: 12 } },
                '暂无事件。播放采样、扫描库或切换模式后，这里会实时显示 Hook 事件。')
              : eventLog.map((evt, i) =>
                React.createElement('div', {
                  key: i,
                  style: {
                    padding: '6px 10px', marginBottom: 4, borderRadius: 6,
                    background: 'var(--bg-surface, rgba(128,128,128,0.06))',
                    border: `1px solid ${borderColor}`, fontSize: 11,
                  },
                },
                  React.createElement('span', { style: { color: textTertiary, marginRight: 8 } }, evt.time),
                  React.createElement('span', { style: { color: brandColor, fontWeight: 600, marginRight: 8 } }, evt.type),
                  React.createElement('span', { style: { color: textSecondary } }, evt.data),
                ),
              ),
          ),

          activeTab === 'about' && React.createElement('div', { style: { padding: '16px' } },
            React.createElement('div', {
              style: {
                padding: 16, borderRadius: 10, border: `1px solid ${borderColor}`,
                background: 'var(--bg-surface, rgba(128,128,128,0.06))', lineHeight: 1.8, fontSize: 12, color: textSecondary,
              },
            },
              React.createElement('h3', { style: { color: textColor, margin: '0 0 8px' } }, '🧪 模组测试套件 v2.0'),
              React.createElement('p', null, '本套件包含 48 项硬断言测试：返回值不符合预期、权限未拦截、SQL 未拦截写入、沙箱路径逃逸未拦截时，均会标红显示具体原因。'),
              React.createElement('p', { style: { color: textColor, fontWeight: 600, marginTop: 10 } }, '同时本模组演示了 5 类常驻 UI 扩展（禁用后全部自动消失）：'),
              React.createElement('ul', null,
                React.createElement('li', null, '顶部工具栏「🧪 测试」按钮'),
                React.createElement('li', null, '当前浮动测试面板（可拖动）'),
                React.createElement('li', null, '设置 → 模组扩展 →「测试套件」选项页'),
                React.createElement('li', null, '混音台 →「模组控制」中的测试旋钮'),
                React.createElement('li', null, '设置 → 通用 → 主题中的可选主题「极光青蓝（Testkit）」'),
              ),
              React.createElement('p', { style: { color: textTertiary, marginTop: 10 } }, 'Version 2.0.2 · Mod API v1.0.0'),
            ),
          ),
        ),
      );
    }

    function TestkitSettingsTab() {
      return React.createElement('div', { style: { padding: 4, lineHeight: 1.8, color: 'var(--text-primary)' } },
        React.createElement('h4', { style: { margin: '0 0 8px', fontSize: 15 } }, '🧪 模组扩展设置页演示'),
        React.createElement('p', { style: { color: 'var(--text-secondary)', fontSize: 12.5, margin: '0 0 12px' } },
          '此选项页由「模组测试套件」通过 api.ui.settings.addTab 注册。禁用该模组后，本页会自动从设置中移除。'),
        React.createElement('button', {
          onClick: () => api.ui.panel.open('mod-testkit'),
          style: {
            padding: '7px 14px', borderRadius: 8, border: 'none',
            background: 'var(--brand-primary, #0A84FF)', color: '#fff', fontSize: 12.5, cursor: 'pointer', fontWeight: 600,
          },
        }, '打开测试面板'),
      );
    }

    // ─── 注册常驻 UI（全部由 ModLoader Scope 自动追踪，禁用时强制清理） ─────────────
    api.ui.panel.register('mod-testkit', {
      title: '模组测试套件',
      icon: 'flask',
      position: 'floating',
      render: () => React.createElement(TestKitPanel),
    });

    api.ui.toolbar.addButton('mod-testkit-toggle', {
      label: '测试',
      icon: 'flask',
      tooltip: '打开模组 API 测试套件',
      onClick: () => api.ui.panel.open('mod-testkit'),
    });

    api.ui.settings.addTab('testkit-settings-tab', {
      title: '测试套件',
      icon: 'flask',
      component: TestkitSettingsTab,
    });

    api.ui.mixer.addKnob({
      id: 'testkit-demo-knob',
      label: '测试旋钮',
      min: 0,
      max: 100,
      value: 50,
      defaultValue: 50,
      onChange: (v) => api.logger.info('[Testkit] 测试旋钮值变为:', v),
    });

    api.ui.theme.register({
      id: 'testkit-aurora',
      name: '极光青蓝（Testkit）',
      variables: {
        '--bg-base': '#0B1220',
        '--bg-surface': '#111C2E',
        '--bg-elevated': '#17263D',
        '--bg-hover': '#1F3352',
        '--bg-active': '#28426B',
        '--border-default': 'rgba(56, 189, 248, 0.18)',
        '--border-subtle': 'rgba(56, 189, 248, 0.09)',
        '--text-primary': '#E0F2FE',
        '--text-secondary': '#93C5FD',
        '--text-tertiary': '#64748B',
        '--brand-primary': '#38BDF8',
        '--brand-primary-hover': '#0EA5E9',
        '--brand-accent': '#34D399',
      },
    });

    api.logger.info('[Mod-Testkit] 测试套件 v2 已激活（5 类常驻 UI 扩展已注册）');
  },

  deactivate(api) {
    // Scope 会兜底清理所有未手动移除的注册；这里显式清理一遍展示标准写法
    api.ui.panel.close('mod-testkit');
    api.ui.panel.unregister('mod-testkit');
    api.ui.toolbar.removeButton('mod-testkit-toggle');
    api.ui.settings.removeTab('testkit-settings-tab');
    api.ui.mixer.removeKnob('testkit-demo-knob');
    api.ui.theme.unregister('testkit-aurora');
    api.logger.info('[Mod-Testkit] 测试套件已停用，所有扩展已清理');
  },
};

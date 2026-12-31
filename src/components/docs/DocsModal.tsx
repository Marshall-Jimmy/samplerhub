import { uiClassTokens } from '../../utils/uiClassTokens'
import { tr } from '../../i18n/uiLang';
import React, { useState } from 'react';
import { Modal, Divider } from 'antd';
import {
  BookOutlined,
  AppstoreOutlined,
  SoundOutlined,
  CustomerServiceOutlined,
  ControlOutlined,
  ApiOutlined,
  CodeOutlined,
  SafetyOutlined,
  GlobalOutlined,
  DatabaseOutlined,
  BulbOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import sInline from './DocsModal.module.css';

interface DocsModalProps {
  open: boolean;
  onClose: () => void;
  initialTab?: string;
}

type DocSection = 'tutorial' | 'mod-api' | 'mod-examples' | 'mod-permissions';

const DocsModal: React.FC<DocsModalProps> = ({ open, onClose, initialTab = 'tutorial' }) => {
  const { t } = useTranslation();
  const [activeSection, setActiveSection] = useState<DocSection>(initialTab as DocSection);

  const sections: { key: DocSection; icon: React.ReactNode; label: string }[] = [
    { key: 'tutorial', icon: <BookOutlined />, label: t('docs.tutorial') },
    { key: 'mod-api', icon: <ApiOutlined />, label: t('docs.modApi') },
    { key: 'mod-examples', icon: <CodeOutlined />, label: t('docs.modExamples') },
    { key: 'mod-permissions', icon: <SafetyOutlined />, label: t('docs.modPermissions') },
  ];

  const headingStyle: React.CSSProperties = {
    fontSize: 13, fontWeight: 600, color: 'var(--text-primary)', marginBottom: 8, marginTop: 16,
  };

  const codeStyle: React.CSSProperties = {
    background: 'var(--bg-base)',
    border: '1px solid var(--border-subtle)',
    borderRadius: 9,
    padding: '10px 14px',
    fontSize: 12,
    fontFamily: 'var(--font-mono)',
    color: 'var(--text-secondary)',
    overflowX: 'auto',
    whiteSpace: 'pre-wrap',
    margin: '4px 0',
  };

  const descStyle: React.CSSProperties = {
    fontSize: 12, color: 'var(--text-secondary)', margin: '2px 0 0', lineHeight: 1.6,
  };

  const apiTableStyle: React.CSSProperties = {
    width: '100%', borderCollapse: 'collapse', fontSize: 12,
  };

  const renderTutorial = () => (
    <div className={sInline.c1} data-ui={uiClassTokens([sInline], (sInline.c1))}>
      <h3 style={{ ...headingStyle, marginTop: 0 }}>{t('docs.gettingStarted')}</h3>

      <div className={sInline.c2} data-ui={uiClassTokens([sInline], (sInline.c2))}>
        <span className={sInline.c3} data-ui={uiClassTokens([sInline], (sInline.c3))}><SoundOutlined /></span>
        <div>
          <p className={sInline.c4} data-ui={uiClassTokens([sInline], (sInline.c4))}>{t('docs.tutAddFolder')}</p>
          <p style={descStyle}>{t('docs.tutAddFolderDesc')}</p>
        </div>
      </div>

      <div className={sInline.c2} data-ui={uiClassTokens([sInline], (sInline.c2))}>
        <span className={sInline.c3} data-ui={uiClassTokens([sInline], (sInline.c3))}><AppstoreOutlined /></span>
        <div>
          <p className={sInline.c4} data-ui={uiClassTokens([sInline], (sInline.c4))}>{t('docs.tutPadWindow')}</p>
          <p style={descStyle}>{t('docs.tutPadWindowDesc')}</p>
        </div>
      </div>

      <div className={sInline.c2} data-ui={uiClassTokens([sInline], (sInline.c2))}>
        <span className={sInline.c3} data-ui={uiClassTokens([sInline], (sInline.c3))}><CustomerServiceOutlined /></span>
        <div>
          <p className={sInline.c4} data-ui={uiClassTokens([sInline], (sInline.c4))}>{t('docs.tutSequencer')}</p>
          <p style={descStyle}>{t('docs.tutSequencerDesc')}</p>
        </div>
      </div>

      <div className={sInline.c2} data-ui={uiClassTokens([sInline], (sInline.c2))}>
        <span className={sInline.c3} data-ui={uiClassTokens([sInline], (sInline.c3))}><ControlOutlined /></span>
        <div>
          <p className={sInline.c4} data-ui={uiClassTokens([sInline], (sInline.c4))}>{t('docs.tutMixer')}</p>
          <p style={descStyle}>{t('docs.tutMixerDesc')}</p>
        </div>
      </div>

      <Divider style={{ margin: '12px 0', borderColor: 'var(--glass-hairline-soft, var(--border-subtle))' }} />

      <h3 style={headingStyle}>{t('docs.tutEffects')}</h3>
      <p style={descStyle}>{t('docs.tutEffectsDesc')}</p>

      <div className={sInline.c2} data-ui={uiClassTokens([sInline], (sInline.c2))}>
        <span className={sInline.c5} data-ui={uiClassTokens([sInline], (sInline.c5))}><SoundOutlined /></span>
        <div>
          <p className={sInline.c4} data-ui={uiClassTokens([sInline], (sInline.c4))}>{t('docs.tutDelay')}</p>
          <p style={descStyle}>{t('docs.tutDelayDesc')}</p>
        </div>
      </div>

      <div className={sInline.c2} data-ui={uiClassTokens([sInline], (sInline.c2))}>
        <span className={sInline.c5} data-ui={uiClassTokens([sInline], (sInline.c5))}><SoundOutlined /></span>
        <div>
          <p className={sInline.c4} data-ui={uiClassTokens([sInline], (sInline.c4))}>{t('docs.tutReverb')}</p>
          <p style={descStyle}>{t('docs.tutReverbDesc')}</p>
        </div>
      </div>

      <Divider style={{ margin: '12px 0', borderColor: 'var(--glass-hairline-soft, var(--border-subtle))' }} />

      <h3 style={headingStyle}>{t('docs.tutMods')}</h3>
      <p style={descStyle}>{t('docs.tutModsDesc')}</p>
    </div>
  );

  const renderModApi = () => (
    <div className={sInline.c1} data-ui={uiClassTokens([sInline], (sInline.c1))}>
      <h3 style={{ ...headingStyle, marginTop: 0 }}>{t('docs.apiLifecycle')}</h3>
      <div style={codeStyle}>{`// 单文件：保存为 my-mod.mod.js 直接拖入主窗口或从「设置 → 模组」安装
// 也支持顶层 async function activate(api) {} + export default { id, ...元数据 }
export default {
  id: 'com.example.mymod',
  name: 'My Mod',
  version: '1.0.0',
  apiVersion: '1.0.0',
  author: 'Author',
  description: 'Description',
  permissions: ['ui:inject', 'library:read', 'storage:read', 'storage:write'],

  async activate(api) {
    // 模组激活时调用（同步解析立即执行，无空闲回调竞态）
  },
  async deactivate(api) {
    // 可选：即使这里抛错，框架也会强制清理全部副作用
  }
};

// 框架自动清理保证（Scope）：
// 禁用时自动移除：工具栏按钮、面板（含已打开面板）、设置 Tab、混音旋钮、主题、
// <style data-mod-style>、hooks、store 订阅、setTimeout/setInterval、效果器、
// 以及通过 api.audio.getContext() 创建的所有 AudioNode。`}</div>

      <Divider style={{ margin: '12px 0', borderColor: 'var(--glass-hairline-soft, var(--border-subtle))' }} />

      <h3 style={headingStyle}>{t('docs.apiLogger')}</h3>
      <div style={codeStyle}>{`api.logger.info('message')   // 自动带 [Mod:<id>] 前缀
api.logger.warn('message')
api.logger.error('message')`}</div>

      <h3 style={headingStyle}>{t('docs.apiNotifications')}</h3>
      <div style={codeStyle}>{`// 支持 3 参数与 2 参数两种写法，type: 'info' | 'success' | 'warning' | 'error'
api.notifications.show('success', 'Title', 'Content')
api.notifications.show('Title', { body: 'Content', type: 'success' })
api.notifications.show('Title', 'Content')`}</div>

      <h3 style={headingStyle}>{t('docs.apiStorage')}</h3>
      <div style={codeStyle}>{`// 每个模组独立命名空间（localStorage: mod:data:<modId>:<key>），互不污染
// 读需 storage:read，写需 storage:write
await api.storage.get('key')
await api.storage.set('key', { any: 'json' })
await api.storage.remove('key')
await api.storage.keys()   // string[]
await api.storage.clear()  // 只清空本模组的键（主进程 kv.json，按权限校验）

// 沙箱文件系统（严格限制在 <userData>/mods-data/<modId>/ 内，禁止 ../ 逃逸）
await api.fs.writeFile('data/config.json', JSON.stringify({ ok: 1 })) // storage:write
await api.fs.readFile('data/config.json')                             // storage:read
await api.fs.list('.') // [{ name, isDirectory }]`}</div>

      <h3 style={headingStyle}>{t('docs.apiAudio')}</h3>
      <div style={codeStyle}>{`// 与内置 MIDI 合成器、模组音频共享同一个 AudioContext 和母线效果机架（WAV 采样走流式播放）
const ctx = api.audio.getContext()  // audio:engine；安全代理拦截 close()/suspend()

// 插入到主输出串联机架（对 WAV、MIDI、模组声音全部实时生效）
const node = ctx.createBiquadFilter()
node.type = 'lowpass'
node.frequency.value = 2000
api.audio.insertEffect('my-filter', node)          // 返回实际插入的 AudioNode
// 配置对象也会自动转成真实节点：insertEffect('g', { gain: 0.5 }) / { type:'lowpass', frequency:800 }

api.audio.removeEffect(node)        // 按节点或 id 移除，返回 boolean
api.audio.removeEffect('my-filter')
api.audio.onPadTrigger((padId, options) => { })
api.audio.getParam('master.volume')
api.audio.setParam('master.volume', 0.8)

// MIDI 播放控制（需 audio:midi 或 audio:engine）
await api.audio.midi.play('/path/to/loop.mid')
api.audio.midi.isPlaying('/path/to/loop.mid')
api.audio.midi.stop()
const unsubMidi = api.audio.midi.onStateChange((filePath, playing) => {})`}</div>

      <h3 style={headingStyle}>{t('docs.apiStores')}</h3>
      <div style={codeStyle}>{`// 支持 player / library / settings / profile / pad（只读）
api.stores.player.isPlaying          // 直接属性读取
api.stores.player.getState()         // 快照
api.stores.library.categories        // 分类镜像（自动预热）
api.stores.library.samples           // 采样镜像（前 1000 条）
const unsubscribe = api.stores.library.subscribe((s) => { })`}</div>

      <h3 style={headingStyle}>{tr('IPC 与主进程 RPC（zip 包 entry.main）', 'IPC & Main-Process RPC (zip entry.main)')}</h3>
      <div style={codeStyle}>{`// 1) 调用内置 App 通道：直接返回业务数据（已自动解包 { success, data }），失败抛 Error
const categories = await api.ipc.invoke('categories:get')   // 数组，需 library:read
const page = await api.ipc.invoke('samples:getPaginated', { limit: 50, offset: 0 })
const preview = await api.ipc.invoke('midi:getPreview', { filePath }) // 需 audio:engine

// 2) 调用本模组 main.js 中注册的自定义主进程处理器（无需 ipc:invoke 权限）
//    renderer: const r = await api.ipc.invoke('my-rpc', 21, 21)
//    main.js : api.ipc.handle('my-rpc', (a, b) => a + b)

// 3) 数据库（主进程校验 library:read / library:write，参数化防注入）
const rows = await api.db.query('SELECT COUNT(*) as c FROM samples WHERE bpm > ?', [120])
// 仅允许 SELECT（better-sqlite3 stmt.readonly 强制只读）
await api.db.insert('classification_rules', { ... }) // 白名单表与字段（保护 samples 核心表）`}</div>

      <h3 style={headingStyle}>{t('docs.apiHooks')}</h3>
      <div style={codeStyle}>{`// 返回对象可覆盖触发参数（beforeTrigger 类 Hook）
const unsub = api.hooks.register('pad:beforeTrigger', (padId, opts) => {
  return { ...opts, velocity: Math.min(1, opts.velocity * 1.2) }
})
api.hooks.emit('my:customEvent', { hello: 1 }) // 返回所有监听器返回值数组`}</div>

      <h3 style={headingStyle}>{t('docs.apiNetwork')}</h3>
      <div style={codeStyle}>{`// 走主进程 net.fetch 代理：无浏览器 CORS 限制，需 network 权限，强制 http/https
const res = await api.network.get('https://api.example.com/data') // res.data / res.status / res.ok

// 兼容 (url, options)、(url, paramsObj)、(url, params, options)
const res2 = await api.network.get('https://api.example.com/search', {
  params: { q: 'kick' }, timeout: 10000, responseType: 'json' // 'json'|'text'|'arraybuffer'
})

await api.network.post('https://api.example.com/save', { name: 'test' })
await api.network.put('https://api.example.com/update/1', { name: 'updated' })
await api.network.delete('https://api.example.com/delete/1')
const res3 = await api.network.fetch('https://example.com/api', { method: 'GET', timeout: 8000 })
// api.network.jsonp 已因安全策略禁用，请统一使用 api.network.get`}</div>

      <h3 style={headingStyle}>{t('docs.apiUI')}</h3>
      <div style={codeStyle}>{`// 工具栏按钮（对象或 (id, config) 双签名；统一 28×28 SVG 图标胶囊，严禁 emoji！
// icon 传内置 SVG 名（推荐）或消毒后的 <svg> 字符串；传 emoji 会被自动映射为内置 SVG 而不显示 emoji。
// 内置图标：synth, keyboard, sparkles, flask, puzzle, waveform, sliders, drum, fx, midi, palette, globe,
//           bell, folder, save, headphones, fileText, link, database, zap, heart, clock, cloud, code, star, metronome, music
// 超量按钮自动收进顶栏「⋯ 更多模组」菜单；label 用于菜单文字与悬停提示。
api.ui.toolbar.addButton({ id: 'my-btn', icon: 'keyboard', label: 'Scale Tool', tooltip: 'Open Scale Tool', onClick() {} })
api.ui.toolbar.addButton('my-btn-2', { icon: 'sliders', onClick() {} })

// 面板：支持 component 组件或 render() 函数；位置 'floating' | 'modal' | 'sidebar'（'right'→floating）
api.ui.panel.register('my-panel', { title: 'My Panel', position: 'floating', render: () => el })
api.ui.panel.open('my-panel')
api.ui.panel.close('my-panel')

// 设置页扩展选项卡（出现在 设置 → 模组扩展）
api.ui.settings.addTab('my-settings', { title: 'My Settings', component: MySettingsComponent })

// 混音台扩展旋钮（出现在 混音台 → 模组控制）
api.ui.mixer.addKnob({ id: 'my-knob', label: 'Wet', min: 0, max: 100, value: 30, onChange(v) {} })

// 自定义主题（注册进 设置 → 通用 → 主题）
api.ui.theme.register({
  id: 'my-theme', name: 'My Theme',
  variables: { '--bg-base': '#0a0a1a', '--bg-surface': '#141428', '--brand-primary': '#ff00ff', '--text-primary': '#f0f0ff' }
})
api.ui.theme.activate('my-theme')`}</div>

      <h3 style={headingStyle}>{t('docs.apiHooksList')}</h3>
      <table style={apiTableStyle}>
        <thead>
          <tr className={sInline.c6} data-ui={uiClassTokens([sInline], (sInline.c6))}>
            <th style={{ ...{ textAlign: 'left', padding: '4px 8px', color: 'var(--text-tertiary)', fontWeight: 600 } }}>{t('docs.hookName')}</th>
            <th style={{ ...{ textAlign: 'left', padding: '4px 8px', color: 'var(--text-tertiary)', fontWeight: 600 } }}>{t('docs.hookParams')}</th>
          </tr>
        </thead>
        <tbody>
          {[
            ['player:beforePlay', '{ sampleId, filePath, fileName }'],
            ['player:play', '{ sampleId, filePath, fileName }'],
            ['player:stop', '{ sampleId?, filePath? }'],
            ['pad:beforeTrigger', tr('(padId, options) — 返回对象可覆盖参数', '(padId, options) — return an object to override parameters')],
            ['pad:trigger', '(padId, options)'],
            ['scan:complete / library:afterScan', 'result'],
            ['profile:modeChange', tr('mode 字符串', 'mode string')],
          ].map(([name, params]) => (
            <tr key={name} className={sInline.c6} data-ui={uiClassTokens([sInline], (sInline.c6))}>
              <td className={sInline.c7} data-ui={uiClassTokens([sInline], (sInline.c7))}>{name}</td>
              <td className={sInline.c8} data-ui={uiClassTokens([sInline], (sInline.c8))}>{params}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

  const renderModExamples = () => (
    <div className={sInline.c1} data-ui={uiClassTokens([sInline], (sInline.c1))}>
      <h3 style={{ ...headingStyle, marginTop: 0 }}>{t('docs.exampleHelloWorld')}</h3>
      <div style={codeStyle}>{`export default {
  id: 'com.example.hello',
  name: 'Hello World',
  version: '1.0.0',
  author: 'Your Name',
  permissions: ['ui:inject'],
  activate(api) {
    api.ui.toolbar.addButton('hello-btn', {
      icon: 'sparkles', label: 'Hi',
      onClick: () => api.notifications.show('success', 'Hello!', tr('来自模组的消息', 'Message from a mod'))
    })
  }
};`}</div>

      <Divider style={{ margin: '12px 0', borderColor: 'var(--glass-hairline-soft, var(--border-subtle))' }} />

      <h3 style={headingStyle}>{t('docs.exampleDelayEffect')}</h3>
      <div style={codeStyle}>{`// 真实作用于全局主输出的低通滤波效果（串联机架，配合混音旋钮实时调节截止频率）
export default {
  id: 'com.example.master-lp',
  name: 'Master Lowpass DJ Filter',
  version: '1.0.0',
  permissions: ['audio:engine', 'ui:inject'],
  activate(api) {
    const ctx = api.audio.getContext()
    const filter = ctx.createBiquadFilter()
    filter.type = 'lowpass'
    filter.frequency.value = 20000
    filter.Q.value = 0.7
    api.audio.insertEffect('master-lp', filter)
    api.ui.mixer.addKnob({
      id: 'master-lp-knob', label: tr('低通频率', 'Low-pass frequency'), min: 200, max: 20000, value: 20000,
      onChange(v) { filter.frequency.setTargetAtTime(v, ctx.currentTime, 0.02) }
    })
  }
  // 禁用模组时滤波器和旋钮由框架自动移除
};`}</div>

      <Divider style={{ margin: '12px 0', borderColor: 'var(--glass-hairline-soft, var(--border-subtle))' }} />

      <h3 style={headingStyle}>{t('docs.exampleTheme')}</h3>
      <div style={codeStyle}>{`export default {
  id: 'com.example.neon-theme',
  name: 'Neon Nights',
  version: '1.0.0',
  permissions: ['ui:theme'],
  activate(api) {
    api.ui.theme.register({
      id: 'neon', name: 'Neon Nights',
      variables: {
        '--brand-primary': '#ff2bd6',
        '--bg-base': '#0a0a1a',
        '--bg-surface': '#15152e',
        '--text-primary': '#f0e6ff',
      }
    })
    api.ui.theme.activate('neon') // 禁用模组会自动卸载并回到浅色主题
  }
};`}</div>

      <Divider style={{ margin: '12px 0', borderColor: 'var(--glass-hairline-soft, var(--border-subtle))' }} />

      <h3 style={headingStyle}>{tr('ZIP 双进程模组（main.js 沙箱 + renderer.js）', 'ZIP Two-Process Mods (main.js sandbox + renderer.js)')}</h3>
      <div style={codeStyle}>{`// manifest.json
// { "id": "com.example.rpc-demo", "name": "RPC Demo", "version": "1.0.0",
//   "permissions": ["ui:inject", "library:read"],
//   "entry": { "main": "main.js", "renderer": "renderer.js" } }

// ── main.js（Node vm 隔离沙箱；2s 同步脚本超时；提供受限 api） ──
export default {
  activate(api) {
    api.ipc.handle('stats:summary', () => {
      return api.db.query('SELECT COUNT(*) AS c FROM samples') // 返回 Promise
    })
  }
}

// ── renderer.js ──
export default {
  id: 'com.example.rpc-demo', name: 'RPC Demo', version: '1.0.0',
  permissions: ['ui:inject', 'library:read'],
  async activate(api) {
    const rows = await api.ipc.invoke('stats:summary')
    api.notifications.show(tr('样本总数', 'Total samples'), String(rows[0]?.c ?? 0))
  }
}

// 另外支持单文件顶层 main 写法：
// export default { id, ... } + export function activateMain(api) {}（在 main.js 内）`}</div>

      <Divider style={{ margin: '12px 0', borderColor: 'var(--glass-hairline-soft, var(--border-subtle))' }} />

      <h3 style={headingStyle}>{t('docs.exampleNetwork')}</h3>
      <div style={codeStyle}>{`export default {
  id: 'com.example.online-fetch',
  name: 'Online Fetch',
  version: '1.0.0',
  permissions: ['network'],
  async activate(api) {
    try {
      const res = await api.network.get('https://registry.npmmirror.com/lodash/latest', { timeout: 10000 })
      if (res.ok) api.notifications.show('Fetch OK', \`lodash \${res.data.name}@\${res.data.version}\`)
    } catch (err) {
      api.logger.error('Fetch failed:', err)
    }
  }
};`}</div>
    </div>
  );

  const renderModPermissions = () => (
    <div className={sInline.c1} data-ui={uiClassTokens([sInline], (sInline.c1))}>
      <h3 style={{ ...headingStyle, marginTop: 0 }}>{t('docs.permissionsList')}</h3>
      <table style={apiTableStyle}>
        <thead>
          <tr className={sInline.c6} data-ui={uiClassTokens([sInline], (sInline.c6))}>
            <th className={sInline.c9} data-ui={uiClassTokens([sInline], (sInline.c9))}>{t('docs.permName')}</th>
            <th className={sInline.c10} data-ui={uiClassTokens([sInline], (sInline.c10))}>{t('docs.permDesc')}</th>
          </tr>
        </thead>
        <tbody>
          {[
            ['audio:engine', t('docs.permAudioEngine'), <SoundOutlined />],
            ['audio:midi', tr('播放/停止/查询 MIDI 与监听 MIDI 播放状态', 'Play/stop/query MIDI & listen to playback state'), <SoundOutlined />],
            ['audio:mixer', t('docs.permAudioMixer'), <ControlOutlined />],
            ['ui:inject', t('docs.permUiInject'), <AppstoreOutlined />],
            ['ui:theme', t('docs.permUiTheme'), <BulbOutlined />],
            ['storage:read', t('docs.permStorageRead'), <DatabaseOutlined />],
            ['storage:write', t('docs.permStorageWrite'), <DatabaseOutlined />],
            ['ipc:invoke', t('docs.permIpc'), <ApiOutlined />],
            ['library:read', t('docs.permLibraryRead'), <GlobalOutlined />],
            ['library:write', t('docs.permLibraryWrite'), <GlobalOutlined />],
            ['network', t('docs.permNetwork'), <GlobalOutlined />],
          ].map(([name, desc, icon]) => (
            <tr key={name as string} className={sInline.c6} data-ui={uiClassTokens([sInline], (sInline.c6))}>
              <td className={sInline.c11} data-ui={uiClassTokens([sInline], (sInline.c11))}>
                <div className={sInline.c12} data-ui={uiClassTokens([sInline], (sInline.c12))}>
                  <span className={sInline.c13} data-ui={uiClassTokens([sInline], (sInline.c13))}>{icon}</span>
                  <code className={sInline.c14} data-ui={uiClassTokens([sInline], (sInline.c14))}>{name as string}</code>
                </div>
              </td>
              <td className={sInline.c15} data-ui={uiClassTokens([sInline], (sInline.c15))}>{desc}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <Divider style={{ margin: '12px 0', borderColor: 'var(--glass-hairline-soft, var(--border-subtle))' }} />

      <h3 style={headingStyle}>{t('docs.permNetworkDetail')}</h3>
      <p style={descStyle}>{t('docs.permNetworkDesc')}{tr('（当前版本网络请求统一经主进程 net.fetch 代理发出，不受浏览器 CORS 限制，主进程会按磁盘 manifest.json 中的 permissions 做权威二次校验；内置白名单 App 通道会自动按上表所需权限放行或拒绝。）', ' (In this version all network requests go through the main-process net.fetch proxy, bypassing browser CORS; the main process authoritatively re-checks permissions from manifest.json on disk, and built-in whitelisted App channels are allowed or denied according to the required permissions above.)')}</p>

      <h3 style={headingStyle}>{t('docs.permNetworkResponse')}</h3>
      <div style={codeStyle}>{`interface ModResponse {
  ok: boolean         // 请求是否成功
  status: number      // HTTP 状态码
  statusText: string  // 状态文本
  headers: Record<string, string>  // 响应头
  data: any           // 响应数据
  url: string         // 最终 URL
}`}</div>

      <h3 style={headingStyle}>{t('docs.permNetworkOptions')}</h3>
      <div style={codeStyle}>{`interface ModRequestOptions {
  headers?: Record<string, string>     // 自定义请求头
  params?: Record<string, string>      // URL 查询参数
  timeout?: number                     // 超时时间（ms，默认 30000）
  responseType?: 'json' | 'text' | 'blob' | 'arraybuffer'  // 响应数据格式
}`}</div>
    </div>
  );

  const renderContent = () => {
    switch (activeSection) {
      case 'tutorial': return renderTutorial();
      case 'mod-api': return renderModApi();
      case 'mod-examples': return renderModExamples();
      case 'mod-permissions': return renderModPermissions();
    }
  };

  return (
    <Modal
      open={open}
      onCancel={onClose}
      footer={null}
      closable={false}
      width={880}
      title={null}
      styles={{
        body: { background: 'var(--bg-surface)' },
      }}
    >
      <div className={sInline.c16} data-ui={uiClassTokens([sInline], (sInline.c16))}>
        <div className={sInline.c17} data-ui={uiClassTokens([sInline], (sInline.c17))}>
          <div className={sInline.c18} data-ui={uiClassTokens([sInline], (sInline.c18))}><BookOutlined /></div>
          <span className={sInline.c19} data-ui={uiClassTokens([sInline], (sInline.c19))}>{t('docs.title')}</span>
        </div>
        <button onClick={onClose} aria-label="Close" className={sInline.c20} data-ui={uiClassTokens([sInline], (sInline.c20))}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M18 6L6 18M6 6l12 12"/></svg>
        </button>
      </div>

      <div className={sInline.c21} data-ui={uiClassTokens([sInline], (sInline.c21))}>
        <div className={sInline.c22} data-ui={uiClassTokens([sInline], (sInline.c22))}>
          {sections.map((section) => {
            const active = activeSection === section.key;
            return (
              <button
                key={section.key}
                onClick={() => setActiveSection(section.key)}
                className={sInline.p1} style={{ fontWeight: active ? 600 : 500, background: active ? 'var(--brand-soft)' : 'transparent', color: active ? 'var(--brand-primary)' : 'var(--text-secondary)' }}
               data-ui={uiClassTokens([sInline], (sInline.p1))}>
                <span className={sInline.c23} data-ui={uiClassTokens([sInline], (sInline.c23))}>{section.icon}</span>
                <span>{section.label}</span>
              </button>
            );
          })}
        </div>
        <div className={sInline.c24} data-ui={uiClassTokens([sInline], (sInline.c24))}>
          {renderContent()}
        </div>
      </div>
    </Modal>
  );
};

export default DocsModal;

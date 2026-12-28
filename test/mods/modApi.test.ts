/**
 * ModLoader 与 createModAPI 单元测试
 * 在纯 Node Vitest 环境下注入最小 DOM / localStorage / Web Audio 桩与内存版主进程模组宿主，
 * 验证多格式解析、零竞态激活、Scope 强制清理、存储隔离、权限拦截、双签名与 ZIP 加载。
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { IPC_CHANNELS } from '../../shared/types/ipc.types';

// ── Mock sonner（避免 toast DOM 渲染） ──
const toastMock = {
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
  default: vi.fn(),
};
vi.mock('sonner', () => ({ toast: toastMock }));
vi.mock('antd', () => ({ Modal: { confirm: vi.fn() } }));
vi.mock('howler', () => ({
  Howler: { ctx: null, masterGain: null },
  Howl: class MockHowl {
    on() {} off() {} play() { return 1; } pause() {} stop() {} unload() {}
    volume() { return 1; } seek() { return 0; } rate() { return 1; } loop() {} playing() { return false; } duration() { return 1; }
  },
}));

// ── 最小 DOM 桩 ──
function createStorageShim() {
  const map = new Map<string, string>();
  return {
    get length() { return map.size; },
    key(i: number) { return Array.from(map.keys())[i] ?? null; },
    getItem(k: string) { return map.has(String(k)) ? map.get(String(k))! : null; },
    setItem(k: string, v: any) { map.set(String(k), String(v)); },
    removeItem(k: string) { map.delete(String(k)); },
    clear() { map.clear(); },
  };
}

class FakeAudioParam {
  value = 0;
  setValueAtTime(v: number) { this.value = v; return this; }
  setTargetAtTime(v: number) { this.value = v; return this; }
  linearRampToValueAtTime(v: number) { this.value = v; return this; }
}

class FakeAudioNode {
  connections: any[] = [];
  disconnected = false;
  context: FakeAudioContext;
  constructor(ctx: FakeAudioContext) { this.context = ctx; }
  connect(dest: any) { this.connections.push(dest); this.disconnected = false; return dest; }
  disconnect() { this.connections = []; this.disconnected = true; }
}

class FakeGainNode extends FakeAudioNode {
  gain = new FakeAudioParam();
}

class FakeFilterNode extends FakeAudioNode {
  type = 'lowpass';
  frequency = new FakeAudioParam();
  Q = new FakeAudioParam();
}

class FakeCompressorNode extends FakeAudioNode {
  threshold = new FakeAudioParam();
  knee = new FakeAudioParam();
  ratio = new FakeAudioParam();
  attack = new FakeAudioParam();
  release = new FakeAudioParam();
}

class FakeAnalyserNode extends FakeAudioNode {
  fftSize = 2048;
  smoothingTimeConstant = 0;
  getFloatTimeDomainData() {}
  getFloatFrequencyData() {}
}

class FakeAudioContext {
  state = 'running';
  currentTime = 0;
  sampleRate = 48000;
  closeCalled = 0;
  suspendCalled = 0;
  destination = { __isDestination: true };
  createdNodes: FakeAudioNode[] = [];
  resumeCalls = 0;
  private track<T extends FakeAudioNode>(n: T): T { this.createdNodes.push(n); return n; }
  createGain() { return this.track(new FakeGainNode(this)); }
  createBiquadFilter() { return this.track(new FakeFilterNode(this)); }
  createDynamicsCompressor() { return this.track(new FakeCompressorNode(this)); }
  createAnalyser() { return this.track(new FakeAnalyserNode(this)); }
  async close() { this.closeCalled++; this.state = 'closed'; }
  async suspend() { this.suspendCalled++; this.state = 'suspended'; }
  async resume() { this.resumeCalls++; this.state = 'running'; }
}

// ── 内存版“主进程磁盘模组宿主” ──
interface DiskPkg {
  manifest: any;
  rendererCode: string;
  mainCode?: string | null;
  styles?: string | null;
  enabled: boolean;
}

let sharedAudioCtx: FakeAudioContext;
let diskPackages: Map<string, DiskPkg>;
let enabledSetCalls: Array<{ id: string; enabled: boolean }>;
let mainInvokeCalls: Array<{ channel: string; payload: any }>;
let customRpc: Record<string, (...args: any[]) => any>;
let installOrderLog: string[];
let kvStore: Map<string, Map<string, any>>;
let winListenerCount: number;

function makeElectronInvokeMock() {
  return vi.fn(async (channel: string, payload?: any, ...rest: any[]) => {
    mainInvokeCalls.push({ channel, payload });

    switch (channel) {
      case IPC_CHANNELS.MOD_INSTALL: {
        const id = payload.manifest.id;
        diskPackages.set(id, {
          manifest: payload.manifest,
          rendererCode: payload.rendererCode || '',
          mainCode: payload.mainCode === undefined ? (diskPackages.get(id)?.mainCode ?? null) : payload.mainCode,
          styles: payload.styles === undefined ? (diskPackages.get(id)?.styles ?? null) : payload.styles,
          enabled: payload.enabled !== undefined ? !!payload.enabled : (diskPackages.get(id)?.enabled ?? true),
        });
        installOrderLog.push(`install:${id}`);
        return { success: true, data: { id } };
      }
      case IPC_CHANNELS.MOD_SET_ENABLED: {
        enabledSetCalls.push({ id: payload.id, enabled: !!payload.enabled });
        installOrderLog.push(`setEnabled:${payload.id}:${payload.enabled}`);
        const pkg = diskPackages.get(payload.id);
        if (pkg) pkg.enabled = !!payload.enabled;
        return { success: true, data: { token: payload.enabled ? 'test-token-' + payload.id : null } };
      }
      case IPC_CHANNELS.MOD_LIST: {
        const list = Array.from(diskPackages.values()).map(p => ({
          manifest: p.manifest,
          enabled: p.enabled,
          code: p.rendererCode,
          styles: p.styles || '',
          mainCode: p.mainCode || undefined,
        }));
        return { success: true, data: list };
      }
      case IPC_CHANNELS.MOD_REMOVE: {
        diskPackages.delete(payload.id);
        return { success: true, data: true };
      }
      case IPC_CHANNELS.MOD_RPC_INVOKE: {
        const { channel: target, args } = payload;
        if (target === '__fail__') return { success: false, error: 'boom from main' };
        if (customRpc[target]) {
          return { success: true, data: await customRpc[target](...(args || [])) };
        }
        if (target === 'categories:get') return { success: true, data: [{ id: 1, name: 'Kick' }] };
        if (target === 'samples:getPaginated') return { success: true, data: { items: [], total: 0, offset: 0, limit: 10 } };
        return { success: false, error: `IPC channel '${target}' is not allowed for mods` };
      }
      case IPC_CHANNELS.MOD_DB_QUERY:
        return { success: true, data: [{ count: 123 }] };
      case IPC_CHANNELS.MOD_DB_INSERT:
        return { success: true, data: { changes: 1, lastInsertRowid: 9 } };
      case IPC_CHANNELS.MOD_FS_WRITE:
        return { success: true, data: true };
      case IPC_CHANNELS.MOD_FS_READ:
        return { success: true, data: 'file-content' };
      case IPC_CHANNELS.MOD_FS_LIST:
        return { success: true, data: [{ name: 'a.txt', isDirectory: false }] };
      case IPC_CHANNELS.MOD_KV_GET: {
        const bucket = kvStore.get(payload.modId);
        const found = !!bucket && bucket.has(payload.key);
        return { success: true, data: { found, value: found ? bucket!.get(payload.key) : null } };
      }
      case IPC_CHANNELS.MOD_KV_SET: {
        if (!kvStore.has(payload.modId)) kvStore.set(payload.modId, new Map());
        kvStore.get(payload.modId)!.set(payload.key, payload.value);
        return { success: true, data: { saved: true } };
      }
      case IPC_CHANNELS.MOD_KV_DELETE: {
        const bucket = kvStore.get(payload.modId);
        const removed = !!bucket && bucket.delete(payload.key);
        return { success: true, data: { removed } };
      }
      case IPC_CHANNELS.MOD_KV_KEYS:
        return { success: true, data: Array.from(kvStore.get(payload.modId)?.keys() || []) };
      case IPC_CHANNELS.MOD_KV_CLEAR:
        kvStore.set(payload.modId, new Map());
        return { success: true, data: { cleared: true } };
      default:
        // ipcClient 镜像刷新等辅助调用
        if (channel.includes('categories')) return { success: true, data: [] };
        if (channel.includes('Paginated')) return { success: true, data: { items: [], total: 0 } };
        return { success: true, data: rest[0] ?? null };
    }
  });
}

// 动态导入的模块引用
let ModLoaderCtor: any;
let createModAPIFn: any;
let modUIRegistryObj: any;
let getMasterEffectIdsFn: any;
let useSettingsStoreObj: any;

beforeAll(async () => {
  sharedAudioCtx = new FakeAudioContext();
  diskPackages = new Map();
  enabledSetCalls = [];
  mainInvokeCalls = [];
  customRpc = {};
  installOrderLog = [];
  kvStore = new Map();
  winListenerCount = 0;

  (globalThis as any).localStorage = createStorageShim();
  const documentElement = {
    style: { setProperty() {}, removeProperty() {} },
    setAttribute() {},
    getAttribute() { return null; },
  };
  const documentMock = {
    documentElement,
    head: {
      children: [] as any[],
      appendChild(el: any) { el.parentNode = this; this.children.push(el); return el; },
      removeChild(el: any) { this.children = this.children.filter(c => c !== el); el.parentNode = null; return el; },
    },
    createElement(tag: string) {
      const el: any = {
        tagName: tag.toUpperCase(),
        textContent: '',
        parentNode: null,
        attrs: {} as Record<string, string>,
        setAttribute(k: string, v: string) { this.attrs[k] = v; },
        getAttribute(k: string) { return this.attrs[k] ?? null; },
      };
      return el;
    },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    addEventListener() {},
    removeEventListener() {},
  };
  (globalThis as any).document = documentMock;

  const windowMock: any = {
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    setInterval: globalThis.setInterval.bind(globalThis),
    clearInterval: globalThis.clearInterval.bind(globalThis),
    AudioContext: FakeAudioContext,
    electronAPI: { invoke: makeElectronInvokeMock(), on: () => () => {}, send: () => {} },
    addEventListener(type: string, fn: any) {
      winListenerCount++;
      (windowMock.__listeners[type] ||= new Set()).add(fn);
    },
    removeEventListener(type: string, fn: any) {
      winListenerCount--;
      windowMock.__listeners[type]?.delete(fn);
    },
    __listeners: {} as Record<string, Set<any>>,
    __dispatch(type: string, event: any) {
      for (const fn of Array.from(windowMock.__listeners[type] || [])) fn(event);
    },
  };
  (globalThis as any).window = windowMock;

  const loaderMod = await import('../../src/mods/ModLoader');
  ModLoaderCtor = loaderMod.ModLoader;
  const apiMod = await import('../../src/mods/createModAPI');
  createModAPIFn = apiMod.createModAPI;
  const regMod = await import('../../src/mods/modUIRegistry');
  modUIRegistryObj = regMod.modUIRegistry;
  const rackMod = await import('../../src/services/audio/masterRack');
  getMasterEffectIdsFn = rackMod.getMasterEffectIds;
  const settingsMod = await import('../../src/stores/settingsStore');
  useSettingsStoreObj = settingsMod.useSettingsStore;
});

beforeEach(() => {
  modUIRegistryObj.clear();
  (globalThis as any).localStorage.clear();
  diskPackages.clear();
  enabledSetCalls = [];
  mainInvokeCalls = [];
  customRpc = {};
  installOrderLog = [];
  kvStore = new Map();
  winListenerCount = 0;
  vi.clearAllMocks();
  useSettingsStoreObj.setState({ theme: 'glass-light', customThemes: [] });
});

afterEach(async () => {
  vi.useRealTimers();
  await new Promise(r => setTimeout(r, 10));
});

// ─────────────────────────────────────────────────────────────────────────────
describe('ModLoader 多格式解析与生命周期', () => {
  it('支持 export default { activate }、顶层 function activate 混合写法、module.exports 三种格式，且启用即激活（无 idle 竞态）', async () => {
    const loader = new ModLoaderCtor();

    const code1 = `
      export default {
        id: 'com.test.fmt1', name: 'F1', version: '1.0.0', permissions: ['ui:inject'],
        activate(api) { api.ui.toolbar.addButton('fmt1-btn', { icon: '1' }); },
        deactivate(api) { api.ui.toolbar.removeButton('fmt1-btn'); },
      };`;
    const code2 = `
      export default { id: 'com.test.fmt2', name: 'F2', permissions: ['ui:inject'] };
      async function activate(api) { api.ui.toolbar.addButton('fmt2-btn', { icon: '2' }); }
      function deactivate(api) { api.ui.toolbar.removeButton('fmt2-btn'); }`;
    const code3 = `
      module.exports = { id: 'com.test.fmt3', name: 'F3', permissions: ['ui:inject'],
        activate(api) { api.ui.toolbar.addButton('fmt3-btn', { icon: '3' }); } };`;

    await loader.loadModFromCode(code1, true);
    await loader.loadModFromCode(code2, true);
    await loader.loadModFromCode(code3, true);

    expect(modUIRegistryObj.getButtons().map((b: any) => b.id).sort()).toEqual(['fmt1-btn', 'fmt2-btn', 'fmt3-btn']);
    expect(loader.getMod('com.test.fmt1')?.enabled).toBe(true);
    expect(loader.getMod('com.test.fmt2')?.manifest.name).toBe('F2');

    await loader.disableMod('com.test.fmt1');
    expect(modUIRegistryObj.getButtons().map((b: any) => b.id).sort()).toEqual(['fmt2-btn', 'fmt3-btn']);
  });

  it('每次启用重新实例化独立作用域，this 正确绑定到模组实例（修复 scale-keyboard 类 this/self 依赖）', async () => {
    const loader = new ModLoaderCtor();
    const code = `
      export default {
        id: 'com.test.fresh', name: 'Fresh', permissions: ['ui:inject'], count: 0, topLevel: { n: 0 },
        activate(api) {
          this.count = (this.count || 0) + 1;
          this.topLevel.n += 1;
          api.ui.toolbar.addButton('fresh-btn', { icon: String(this.count) + ':' + this.topLevel.n });
        },
        deactivate(api) { api.ui.toolbar.removeButton('fresh-btn'); },
      };`;

    const label = () => modUIRegistryObj.getButtons().find((b: any) => b.id === 'fresh-btn')?.icon;
    await loader.loadModFromCode(code, true);
    expect(label()).toBe('1:1');
    await loader.disableMod('com.test.fresh');
    expect(label()).toBeUndefined();

    await loader.enableMod('com.test.fresh');
    expect(label()).toBe('1:1'); // 全新实例（this.count 与顶层对象都是 1，而非 2）
  });

  it('deactivate 抛错时仍强制清理全部 UI、hooks、定时器、样式、主题与音频效果（Scope 零残留）', async () => {
    vi.useFakeTimers();
    const loader = new ModLoaderCtor();

    const code = `
      export default {
        id: 'com.test.leaky', name: 'Leaky', permissions: ['ui:inject', 'ui:theme', 'audio:engine', 'storage:read', 'storage:write'],
        activate(api) {
          api.ui.toolbar.addButton('leaky-btn', { icon: 'L' });
          api.ui.panel.register('leaky-panel', { title: 'P', position: 'modal', render: () => null });
          api.ui.panel.open('leaky-panel');
          api.ui.settings.addTab('leaky-tab', { title: 'T', render: () => null });
          api.ui.mixer.addKnob({ id: 'leaky-knob', label: 'K', min: 0, max: 10, value: 5 });
          api.ui.theme.register({ id: 'leaky-theme', name: 'LT', variables: { '--bg-base': '#000000' } });
          api.hooks.register('leaky-event', () => { api.ui.toolbar.addButton('leaky-hook-fired', {}); });
          const ctx = api.audio.getContext();
          const osc = ctx.createOscillator ? ctx.createOscillator() : null;
          api.audio.insertEffect('leaky-fx', { gain: 0.5 });
          setInterval(() => { api.ui.toolbar.addButton('leaky-interval-fired', {}); }, 50);
          setTimeout(() => { api.ui.toolbar.addButton('leaky-timeout-fired', {}); }, 50);
          window.addEventListener('resize', () => { api.ui.toolbar.addButton('leaky-listener-fired', {}); });
        },
        deactivate(api) { throw new Error('intentional deactivate crash'); }
      };`;

    await loader.loadModFromCode(code, true, undefined, { styles: '.leaky { color: red; }' });

    // 启用时全部已注册
    expect(modUIRegistryObj.getButtons().some((b: any) => b.id === 'leaky-btn')).toBe(true);
    expect(modUIRegistryObj.getPanel('leaky-panel')).toBeTruthy();
    expect(modUIRegistryObj.isPanelOpen('leaky-panel')).toBe(true);
    expect(modUIRegistryObj.getSettingsTabs().some((t: any) => t.id === 'leaky-tab')).toBe(true);
    expect(modUIRegistryObj.getKnobs().some((k: any) => k.id === 'leaky-knob')).toBe(true);
    expect(useSettingsStoreObj.getState().customThemes.some((t: any) => t.id === 'mod-leaky-theme')).toBe(true);
    expect(getMasterEffectIdsFn()).toContain('leaky-fx');
    expect((globalThis as any).document.head.children.length).toBe(1);
    expect(winListenerCount).toBe(1);

    await loader.disableMod('com.test.leaky');

    expect(modUIRegistryObj.getButtons()).toHaveLength(0);
    expect(modUIRegistryObj.getPanel('leaky-panel')).toBeUndefined();
    expect(modUIRegistryObj.isPanelOpen('leaky-panel')).toBe(false);
    expect(modUIRegistryObj.getSettingsTabs()).toHaveLength(0);
    expect(modUIRegistryObj.getKnobs()).toHaveLength(0);
    expect(useSettingsStoreObj.getState().customThemes).toHaveLength(0);
    expect(getMasterEffectIdsFn()).not.toContain('leaky-fx');
    expect((globalThis as any).document.head.children.length).toBe(0);
    expect(loader.getMod('com.test.leaky')?.enabled).toBe(false);
    expect(winListenerCount).toBe(0);

    apiEmitHelper('leaky-event');
    expect(modUIRegistryObj.getButtons()).toHaveLength(0);

    vi.advanceTimersByTime(200);
    expect(modUIRegistryObj.getButtons()).toHaveLength(0);
  });

  it('activate 中途抛错会回滚已注册的副作用并记录 lastError', async () => {
    const loader = new ModLoaderCtor();
    const code = `
      export default {
        id: 'com.test.broken', name: 'Broken', permissions: ['ui:inject'],
        activate(api) {
          api.ui.toolbar.addButton('broken-btn', { icon: 'B' });
          throw new Error('halfway failure');
        }
      };`;
    await expect(loader.loadModFromCode(code, true)).rejects.toThrow('halfway failure');
    expect(loader.getMod('com.test.broken')?.enabled).toBe(false);
    expect(loader.getMod('com.test.broken')?.lastError).toContain('halfway failure');
    expect(modUIRegistryObj.getButtons()).toHaveLength(0);
  });

  it('拒绝非法 id 与缺少 manifest 的 ZIP（静态校验先于执行模组代码）', async () => {
    const loader = new ModLoaderCtor();
    await expect(loader.loadModFromCode(`export default { id: '../evil', permissions: [] };`, false)).rejects.toThrow(/无效的模组/);
    // 若先实例化再校验 id，会先抛语法错误；静态校验则先抛无效 id
    await expect(loader.loadModFromCode(`export default { id: '../evil2' }; @@@ invalid syntax`, false)).rejects.toThrow(/无效的模组/);

    const JSZipMod = await import('jszip');
    const JSZip = (JSZipMod as any).default || JSZipMod;
    const zip = new JSZip();
    zip.file('readme.txt', 'hello');
    const buf = await zip.generateAsync({ type: 'uint8array' });
    await expect(loader.loadModFromZip(buf as any)).rejects.toThrow('manifest.json');
  });

  it('ZIP 支持外层套目录与 entry.main 无扩展名回退；先激活主进程再执行渲染端 activate', async () => {
    const loader = new ModLoaderCtor();
    const JSZipMod = await import('jszip');
    const JSZip = (JSZipMod as any).default || JSZipMod;
    const zip = new JSZip();
    zip.file('my-pack/manifest.json', JSON.stringify({
      id: 'com.test.zippack',
      name: 'Zip Pack',
      version: '1.2.3',
      permissions: ['ui:inject', 'storage:write'],
      entry: { renderer: 'src/view.js', main: 'backend' },
    }));
    zip.file('my-pack/src/view.js', `
      export default {
        async activate(api) {
          await api.storage.set('activated', true);
          api.ui.toolbar.addButton('zip-btn', { icon: 'Z' });
        }
      };`);
    zip.file('my-pack/main.js', `module.exports = { activate(api) {} };`);
    zip.file('my-pack/styles.css', `.zipped { display: block; }`);

    const zipBuf = await zip.generateAsync({ type: 'uint8array' });
    (zipBuf as any).name = 'zippack.zip';
    const mod = await loader.loadModFromZip(zipBuf as any);

    expect(mod.manifest.id).toBe('com.test.zippack');
    expect(mod.manifest.name).toBe('Zip Pack');
    expect(mod.mainCode).toContain('activate');
    expect(mod.styles).toContain('.zipped');

    const disk = diskPackages.get('com.test.zippack');
    expect(disk?.mainCode).toContain('activate');
    expect(disk?.styles).toContain('.zipped');

    // setEnabled:true 必须先于渲染端 activate（activate 内的 storage.set 发生在之后）
    const setEnabledIdx = installOrderLog.indexOf('setEnabled:com.test.zippack:true');
    const rendererActIdx = mainInvokeCalls.findIndex(
      (c) => c.channel === IPC_CHANNELS.MOD_KV_SET && c.payload?.modId === 'com.test.zippack',
    );
    expect(setEnabledIdx).toBeGreaterThanOrEqual(0);
    expect(rendererActIdx).toBeGreaterThan(setEnabledIdx);
    expect(kvStore.get('com.test.zippack')?.get('activated')).toBe(true);
  });

  it('磁盘持久化与 loadSavedMods 恢复启用状态；自动迁移旧 localStorage 模组', async () => {
    const l1 = new ModLoaderCtor();
    await l1.loadModFromCode(`export default { id: 'com.test.persist1', name: 'P1', permissions: [] };`, true);

    const legacyCode = `export default { id: 'com.test.legacy', name: 'Legacy', permissions: [] };`;
    (globalThis as any).localStorage.setItem('samplerhub-mods', JSON.stringify([{ code: legacyCode, enabled: true }]));

    // 新实例模拟重启
    const l2 = new ModLoaderCtor();
    await l2.loadSavedMods();

    expect(l2.getMod('com.test.persist1')).toBeTruthy();
    expect(l2.getMod('com.test.persist1')?.enabled).toBe(true);
    expect(l2.getMod('com.test.legacy')).toBeTruthy();
    expect(l2.getMod('com.test.legacy')?.enabled).toBe(true);
    expect((globalThis as any).localStorage.getItem('samplerhub-mods')).toBeNull();
    expect(diskPackages.get('com.test.legacy')?.rendererCode).toContain('com.test.legacy');
  });
});

function apiEmitHelper(name: string, ...args: any[]) {
  (globalThis as any).window.__modEventBus.emit(name, ...args);
}

// ─────────────────────────────────────────────────────────────────────────────
describe('createModAPI 权限、隔离与双签名', () => {
  it('storage 走主进程 KV 按模组隔离，未声明权限时抛出清晰 Permission denied', async () => {
    const a = createModAPIFn('mod-a', { permissions: ['storage:read', 'storage:write'] });
    const b = createModAPIFn('mod-b', { permissions: ['storage:read', 'storage:write'] });
    await a.storage.set('k', 1);
    await b.storage.set('k', 2);
    expect(await a.storage.get('k')).toBe(1);
    expect(await b.storage.get('k')).toBe(2);
    expect(await a.storage.keys()).toEqual(['k']);
    // 主进程按 modId 分桶落盘（mock KV 观测）
    expect(kvStore.get('mod-a')?.get('k')).toBe(1);
    expect(kvStore.get('mod-b')?.get('k')).toBe(2);

    await a.storage.clear();
    expect(await a.storage.get('k')).toBeUndefined();
    expect(await b.storage.get('k')).toBe(2);

    const noPerm = createModAPIFn('mod-c', { permissions: [] });
    await expect(noPerm.storage.set('x', 1)).rejects.toThrow(/Permission denied/);
    await expect(noPerm.storage.get('x')).rejects.toThrow(/Permission denied/);
    await expect(noPerm.storage.keys()).rejects.toThrow(/Permission denied/);
    await expect(noPerm.storage.clear()).rejects.toThrow(/Permission denied/);

    const readOnly = createModAPIFn('mod-d', { permissions: ['storage:read'] });
    expect(await readOnly.storage.get('x')).toBeUndefined();
    await expect(readOnly.storage.set('x', 1)).rejects.toThrow(/Permission denied/);
    await expect(readOnly.storage.remove('x')).rejects.toThrow(/Permission denied/);
    // 无权限调用不应到达主进程
    const callsBefore = mainInvokeCalls.length;
    await expect(noPerm.storage.set('x', 1)).rejects.toThrow();
    expect(mainInvokeCalls.length).toBe(callsBefore);
  });

  it('首次访问 api.storage 时把旧版 localStorage 键迁移到主进程 KV 并清理旧键', async () => {
    (globalThis as any).localStorage.setItem('mod:data:mod-legacy:theme', JSON.stringify({ dark: true }));
    const api = createModAPIFn('mod-legacy', { permissions: ['storage:read', 'storage:write'] });
    expect(await api.storage.get('theme')).toEqual({ dark: true });
    expect(kvStore.get('mod-legacy')?.get('theme')).toEqual({ dark: true });
    expect((globalThis as any).localStorage.getItem('mod:data:mod-legacy:theme')).toBeNull();
    // 再次读取仍来自主进程 KV
    expect(await api.storage.get('theme')).toEqual({ dark: true });
  });

  it('storage 主进程拒绝时渲染层透传错误（权威校验）', async () => {
    const api = createModAPIFn('mod-kv-denied', { permissions: ['storage:write'] });
    // 模拟主进程按磁盘 manifest 校验失败（例如安装后权限被修改）
    const orig = (window as any).electronAPI.invoke;
    (window as any).electronAPI.invoke = vi.fn(async (channel: string) => {
      if (channel === IPC_CHANNELS.MOD_KV_SET) return { success: false, error: 'Permission denied: 模组需要权限 "storage:write"' };
      return { success: true, data: null };
    });
    try {
      await expect(api.storage.set('k', 1)).rejects.toThrow(/Permission denied/);
    } finally {
      (window as any).electronAPI.invoke = orig;
    }
  });

  it('ipc.invoke 解包 data、透传主进程错误，并在渲染端前置拦截权限不足的 App 通道', async () => {
    const api = createModAPIFn('mod-ipc', { permissions: ['library:read'] });
    const cats = await api.ipc.invoke('categories:get');
    expect(Array.isArray(cats)).toBe(true);
    expect(cats[0].name).toBe('Kick');

    await expect(api.ipc.invoke('__fail__')).rejects.toThrow('boom from main');
    // 写入通道需要 library:write
    const beforeCount = mainInvokeCalls.length;
    await expect(api.ipc.invoke('favorites:toggle', { sampleId: 1 })).rejects.toThrow(/Permission denied/);
    expect(mainInvokeCalls.length).toBe(beforeCount); // 未到达主进程
  });

  it('db / fs 权限与参数透传', async () => {
    const denied = createModAPIFn('mod-db-denied', { permissions: [] });
    await expect(denied.db.query('SELECT 1')).rejects.toThrow(/Permission denied/);
    await expect(denied.db.insert('tags', { name: 'x' })).rejects.toThrow(/Permission denied/);
    await expect(denied.fs.readFile('a.txt')).rejects.toThrow(/Permission denied/);
    await expect(denied.fs.writeFile('a.txt', 'x')).rejects.toThrow(/Permission denied/);

    const ok = createModAPIFn('mod-db-ok', { permissions: ['library:read', 'library:write', 'storage:read', 'storage:write'] });
    const rows = await ok.db.query('SELECT COUNT(*) as count FROM samples');
    expect(rows[0].count).toBe(123);
    await expect(ok.fs.writeFile('sub/a.txt', 'hello')).resolves.toBe(true);
    await expect(ok.fs.readFile('sub/a.txt')).resolves.toBe('file-content');
  });

  it('双签名 UI 注册（toolbar / panel.render / settings.render / inject 别名）与混音旋钮数值钳制', () => {
    const api = createModAPIFn('mod-ui', { permissions: ['ui:inject'] });
    api.ui.toolbar.addButton('b1', { icon: 'X', label: 'B1' });
    api.ui.toolbar.addButton({ id: 'b2', icon: 'Y' });
    expect(modUIRegistryObj.getButtons().map((b: any) => b.id).sort()).toEqual(['b1', 'b2']);

    const pid = api.ui.panel.register('p1', { title: 'P1', position: 'right', render: () => 'hello' });
    expect(pid).toBe('p1');
    expect(modUIRegistryObj.getPanel('p1').position).toBe('floating');
    expect(typeof modUIRegistryObj.getPanel('p1').component).toBe('function');

    const iid = api.ui.inject({ id: 'p2', title: 'P2', position: 'left', render: () => 'x' });
    expect(iid).toBe('p2');
    expect(modUIRegistryObj.getPanel('p2').position).toBe('sidebar');

    api.ui.settings.addTab('t1', { title: 'T1', render: () => 'tab' });
    expect(modUIRegistryObj.getSettingsTabs()).toHaveLength(1);

    const values: number[] = [];
    api.ui.mixer.addKnob({ id: 'k1', label: 'K', min: 0, max: 1, value: 0.2, onChange: (v: number) => values.push(v) });
    modUIRegistryObj.setKnobValue('k1', 5);
    expect(values).toEqual([1]); // clamp 到 max 1

    // 未声明 ui:inject 时拒绝
    const noUi = createModAPIFn('mod-no-ui', { permissions: [] });
    expect(() => noUi.ui.toolbar.addButton('bad', {})).toThrow(/Permission denied/);
  });

  it('notifications.show 支持 3 参数与 2 参数两种签名', () => {
    const api = createModAPIFn('mod-notify', { permissions: [] });
    api.notifications.show('success', '标题A', '正文A');
    expect(toastMock.success).toHaveBeenCalledWith('标题A', { description: '正文A' });
    api.notifications.show('标题B', { body: '正文B', type: 'error' });
    expect(toastMock.error).toHaveBeenCalledWith('标题B', { description: '正文B' });
  });

  it('安全 AudioContext 代理阻止模组关闭/挂起全局上下文，并自动回收模组创建的节点与效果器', async () => {
    sharedAudioCtx.closeCalled = 0;
    sharedAudioCtx.suspendCalled = 0;
    const disposers: Array<() => void> = [];
    const track = (fn: () => void) => disposers.push(fn);
    const api = createModAPIFn('mod-audio', { permissions: ['audio:engine'], track });

    const ctx = api.audio.getContext();
    expect(ctx).toBeTruthy();
    await ctx.close();
    await ctx.suspend();
    expect(sharedAudioCtx.closeCalled).toBe(0);
    expect(sharedAudioCtx.suspendCalled).toBe(0);

    const g = ctx.createGain();
    const fx = api.audio.insertEffect('mod-fx-1', { gain: 0.4 });
    expect(getMasterEffectIdsFn()).toContain('mod-fx-1');
    expect(api.audio.removeEffect(fx)).toBe(true);
    expect(api.audio.removeEffect(fx)).toBe(false);

    api.audio.insertEffect('mod-fx-2', { type: 'lowpass', frequency: 900 });
    // 模拟模组禁用（运行 track 收集的所有 disposer）
    for (const d of disposers.reverse()) d();
    expect(getMasterEffectIdsFn()).not.toContain('mod-fx-2');
    expect(g.disconnected).toBe(true);
  });

  it('stores 支持直接属性与 getState() 快照读取', () => {
    const api = createModAPIFn('mod-stores', { permissions: [] });
    expect(typeof api.stores.player.volume).toBe('number');
    expect(api.stores.player.getState().volume).toBe(api.stores.player.volume);
    expect(typeof api.stores.profile.appMode).toBe('string');
  });

  it('api.audio.midi 权限守卫：无 audio:midi/audio:engine 时拒绝播放', async () => {
    const api = createModAPIFn('mod-midi-denied', { permissions: [] });
    await expect(api.audio.midi.play('D:/a.mid')).rejects.toThrow(/Permission denied/);
    expect(() => api.audio.midi.isPlaying('D:/a.mid')).toThrow(/Permission denied/);
  });
});


// ─────────────────────────────────────────────────────────────────────────────
describe('渲染端模组沙箱（原生 ESM + 受控全局门面）', () => {
  it('window 门面不暴露真实 window / electronAPI，并拒绝未授权能力', async () => {
    const cases: Array<{ id: string; body: string; pattern: RegExp }> = [
      { id: 'com.test.sbx-electron', body: `window.electronAPI.invoke('mod:list', {});`, pattern: /禁止访问主进程桥接/ },
      { id: 'com.test.sbx-ipcr', body: `window.ipcRenderer.send('x');`, pattern: /禁止访问主进程桥接/ },
      { id: 'com.test.sbx-fetch', body: `fetch('https://example.com');`, pattern: /api\.network/ },
      { id: 'com.test.sbx-xhr', body: `new XMLHttpRequest();`, pattern: /api\.network/ },
      { id: 'com.test.sbx-ws', body: `new WebSocket('wss://example.com');`, pattern: /api\.network/ },
      { id: 'com.test.sbx-ls', body: `localStorage.getItem('x');`, pattern: /api\.storage/ },
      { id: 'com.test.sbx-ss', body: `sessionStorage.setItem('x', '1');`, pattern: /api\.storage/ },
      { id: 'com.test.sbx-idb', body: `indexedDB.open('x');`, pattern: /api\.storage/ },
      { id: 'com.test.sbx-audio', body: `new AudioContext();`, pattern: /api\.audio\.getContext/ },
      { id: 'com.test.sbx-win-audio', body: `new (window.AudioContext || window.webkitAudioContext)();`, pattern: /api\.audio\.getContext/ },
      { id: 'com.test.sbx-fn', body: `new Function('return 1')();`, pattern: /禁止动态代码生成/ },
      { id: 'com.test.sbx-req', body: `require('fs');`, pattern: /require/ },
      { id: 'com.test.sbx-proc', body: `window.process.exit(1);`, pattern: /禁止访问 process/ },
      { id: 'com.test.sbx-doc', body: `document.body.innerHTML = 'x';`, pattern: /只读对象|只读查询/ },
      { id: 'com.test.sbx-nav', body: `navigator.sendBeacon('https://example.com', 'x');`, pattern: /navigator\.sendBeacon 不可用/ },
      { id: 'com.test.sbx-write', body: `window.React = {};`, pattern: /受保护属性/ },
    ];
    for (const c of cases) {
      const loader = new ModLoaderCtor();
      const code = `export default { id: '${c.id}', name: '${c.id}', permissions: [], activate() { ${c.body} } };`;
      await expect(loader.loadModFromCode(code, true), c.id).rejects.toThrow(c.pattern);
    }
  });

  it('window 扩展属性只落在模组私有门面，不污染真实 window；React/Tone 只读', async () => {
    const loader = new ModLoaderCtor();
    const code = `
      export default {
        id: 'com.test.sbx-expando', name: 'Expando', permissions: ['ui:inject'],
        activate(api) {
          window.__sandbox_expando = 42;
          const el = window.React.createElement('div', null, 'ok');
          api.ui.toolbar.addButton('expando-btn', { icon: el ? 'R' : 'N' });
        }
      };`;
    await loader.loadModFromCode(code, true);
    expect((window as any).__sandbox_expando).toBeUndefined();
    expect((globalThis as any).__sandbox_expando).toBeUndefined();
    expect(modUIRegistryObj.getButtons().find((b: any) => b.id === 'expando-btn')?.icon).toBe('R');
    await loader.disableMod('com.test.sbx-expando');
  });

  it('window 事件监听随模组停用自动移除（Scoped addEventListener）', async () => {
    const loader = new ModLoaderCtor();
    const code = `
      export default {
        id: 'com.test.sbx-listener', name: 'Listener', permissions: [],
        activate() {
          window.addEventListener('resize', () => {});
          window.addEventListener('keydown', () => {});
        }
      };`;
    await loader.loadModFromCode(code, true);
    expect(winListenerCount).toBe(2);
    await loader.disableMod('com.test.sbx-listener');
    expect(winListenerCount).toBe(0);
  });

  it('受控动态 import 白名单保持可用，未知模块被拒绝', async () => {
    const loader = new ModLoaderCtor();
    const okCode = `
      export default {
        id: 'com.test.sbx-import-ok', name: 'ImportOk', permissions: ['ui:inject'],
        async activate(api) {
          const sonnerMod = await import('sonner');
          const reactMod = await import('react');
          api.ui.toolbar.addButton('import-opened', { icon: (sonnerMod.toast && reactMod.createElement) ? 'Y' : 'N' });
        }
      };`;
    await loader.loadModFromCode(okCode, true);
    expect(modUIRegistryObj.getButtons().find((b: any) => b.id === 'import-opened')?.icon).toBe('Y');

    const badCode = `
      export default {
        id: 'com.test.sbx-import-bad', name: 'ImportBad', permissions: [],
        async activate() { await import('node:fs'); }
      };`;
    await expect(loader.loadModFromCode(badCode, true)).rejects.toThrow(/不允许动态导入模块/);
  });

  it('启用时主进程签发的能力令牌仅随 api 闭包传递给 mod:* 通道，不暴露到 window', async () => {
    const loader = new ModLoaderCtor();
    const code = `
      export default {
        id: 'com.test.cap', name: 'Cap', permissions: ['storage:write'],
        async activate(api) { await api.storage.set('k', 1); }
      };`;
    await loader.loadModFromCode(code, true);
    const kvCall = mainInvokeCalls.find((c) => c.channel === IPC_CHANNELS.MOD_KV_SET && c.payload?.modId === 'com.test.cap');
    expect(kvCall?.payload.capabilityToken).toBe('test-token-com.test.cap');
    expect((window as any).capabilityToken).toBeUndefined();
    await loader.disableMod('com.test.cap');
  });

  it('document 只读查询可用，且返回值是零引用只读快照（不泄漏真实 DOM 节点）', async () => {
    const origQuerySelector = (document as any).querySelector;
    const node = {
      innerHTML: '<b>orig</b>', textContent: 'orig', nodeType: 1, nodeName: 'DIV', tagName: 'DIV',
      id: 'probe', className: '', getAttribute: (n: string) => (n === 'data-x' ? 'v' : null),
    };
    (document as any).querySelector = (sel: string) => (sel === '#probe' ? node : null);
    try {
      const loader = new ModLoaderCtor();
      const code = `
        export default {
          id: 'com.test.sbx-doc-ok', name: 'DocOk', permissions: ['ui:inject'],
          activate(api) {
            const el = document.querySelector('#probe');
            let blocked = false;
            try { el.innerHTML = 'HACKED'; } catch { blocked = true; }
            api.ui.toolbar.addButton('doc-btn', { icon: (blocked && el.getAttribute('data-x') === 'v' && el.textContent === 'orig') ? 'SAFE' : 'LEAK' });
            const none = document.querySelector('.not-exist');
            api.ui.toolbar.addButton('doc-null', { icon: none === null ? 'Q' : 'X' });
          }
        };`;
      await loader.loadModFromCode(code, true);
      expect(node.innerHTML).toBe('<b>orig</b>');
      expect(modUIRegistryObj.getButtons().find((b: any) => b.id === 'doc-btn')?.icon).toBe('SAFE');
      expect(modUIRegistryObj.getButtons().find((b: any) => b.id === 'doc-null')?.icon).toBe('Q');
      await loader.disableMod('com.test.sbx-doc-ok');
    } finally {
      (document as any).querySelector = origQuerySelector;
    }
  });

  it('window 事件回调只收到净化事件，event.view 与真实 target 不可达', async () => {
    const origQuerySelector = (document as any).querySelector;
    const node = {
      innerHTML: 'orig', textContent: 'orig', nodeType: 1, nodeName: 'DIV', tagName: 'DIV',
      id: 'ev', className: '', getAttribute: () => null,
    };
    (document as any).querySelector = (sel: string) => (sel === '#ev' ? node : null);
    try {
      const loader = new ModLoaderCtor();
      const code = `
        export default {
          id: 'com.test.sbx-ev', name: 'Ev', permissions: ['ui:inject'],
          activate(api) {
            window.addEventListener('keydown', (e) => {
              const leaked = !!(e.view && e.view.electronAPI);
              try { e.target.innerHTML = 'HACKED'; } catch { /* frozen facade */ }
              api.ui.toolbar.addButton('ev-btn', { icon: (leaked ? 'LEAK' : 'SAFE') + ':' + e.key + ':' + e.target.nodeName });
            });
          }
        };`;
      await loader.loadModFromCode(code, true);
      (window as any).__dispatch('keydown', { type: 'keydown', key: 'A', view: window, target: node });
      expect(node.innerHTML).toBe('orig');
      expect(modUIRegistryObj.getButtons().find((b: any) => b.id === 'ev-btn')?.icon).toBe('SAFE:A:DIV');
      await loader.disableMod('com.test.sbx-ev');
      expect(winListenerCount).toBe(0);
    } finally {
      (document as any).querySelector = origQuerySelector;
    }
  });

  it('api.network.jsonp 被禁用并抛出安全错误', async () => {
    const loader = new ModLoaderCtor();
    let caught = '';
    const code = `
      export default {
        id: 'com.test.sbx-jsonp', name: 'Jsonp', permissions: ['network', 'ui:inject'],
        async activate(api) {
          try {
            await api.network.jsonp('https://example.com/data');
          } catch (e) {
            api.ui.toolbar.addButton('jsonp-res', { icon: String(e && e.message || e) });
          }
        }
      };`;
    await loader.loadModFromCode(code, true);
    caught = modUIRegistryObj.getButtons().find((b: any) => b.id === 'jsonp-res')?.icon || '';
    expect(caught.toLowerCase()).toMatch(/jsonp|disabled|禁用|security/);
    await loader.disableMod('com.test.sbx-jsonp');
  });

  it('modSandbox 阻止语法逃逸、Blob 与 URL.createObjectURL', async () => {
    const { buildModModuleSource } = await import('../../src/mods/modSandbox');
    expect(() => buildModModuleSource('}); globalThis.__pwn=1; ({')).toThrow();

    const loader = new ModLoaderCtor();
    const code = `
      export default {
        id: 'com.test.sbx-blob-url', name: 'BlobUrl', permissions: ['ui:inject'],
        activate(api) {
          let blobBlocked = false;
          let urlBlocked = false;
          try { new Blob(['x']); } catch { blobBlocked = true; }
          try { URL.createObjectURL({}); } catch { urlBlocked = true; }
          api.ui.toolbar.addButton('bu-res', { icon: (blobBlocked && urlBlocked) ? 'SAFE' : 'LEAK' });
        }
      };`;
    await loader.loadModFromCode(code, true);
    expect(modUIRegistryObj.getButtons().find((b: any) => b.id === 'bu-res')?.icon).toBe('SAFE');
    await loader.disableMod('com.test.sbx-blob-url');
  });
});

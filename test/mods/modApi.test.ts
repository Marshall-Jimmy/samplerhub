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
        return { success: true, data: true };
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
    addEventListener() {},
    removeEventListener() {},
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
  vi.clearAllMocks();
  useSettingsStoreObj.setState({ theme: 'glass-light', customThemes: [] });
});

afterEach(async () => {
  vi.useRealTimers();
  await new Promise(r => setTimeout(r, 10));
});

// ─────────────────────────────────────────────────────────────────────────────
describe('ModLoader 多格式解析与生命周期', () => {
  it('支持 export default { activate }、顶层 function activate 混合写法、module.exports 三种格式，且立即同步激活（无 idle 竞态）', async () => {
    const loader = new ModLoaderCtor();
    const calls: string[] = [];
    (window as any).__modTestCalls = calls;

    const code1 = `
      export default {
        id: 'com.test.fmt1', name: 'F1', version: '1.0.0', permissions: ['ui:inject'],
        activate(api) { window.__modTestCalls.push('fmt1:' + api.ui.toolbar.addButton('b1', { icon: '1' })); },
        deactivate(api) { window.__modTestCalls.push('fmt1:bye'); },
      };`;
    const code2 = `
      export default { id: 'com.test.fmt2', name: 'F2', permissions: ['ui:inject'] };
      async function activate(api) { window.__modTestCalls.push('fmt2:start'); }
      function deactivate(api) { window.__modTestCalls.push('fmt2:bye'); }`;
    const code3 = `
      module.exports = { id: 'com.test.fmt3', name: 'F3', permissions: [],
        activate(api) { window.__modTestCalls.push('fmt3'); } };`;

    await loader.loadModFromCode(code1, true);
    await loader.loadModFromCode(code2, true);
    await loader.loadModFromCode(code3, true);

    expect(calls).toEqual(['fmt1:b1', 'fmt2:start', 'fmt3']);
    expect(loader.getMod('com.test.fmt1')?.enabled).toBe(true);
    expect(loader.getMod('com.test.fmt2')?.manifest.name).toBe('F2');

    await loader.disableMod('com.test.fmt1');
    expect(calls).toContain('fmt1:bye');
  });

  it('每次启用重新实例化独立作用域，this 正确绑定到模组实例（修复 scale-keyboard 类 this/self 依赖）', async () => {
    const loader = new ModLoaderCtor();
    (window as any).__actCounts = [];
    (window as any).__deactCounts = [];
    const code = `
      export default {
        id: 'com.test.fresh', name: 'Fresh', permissions: [], count: 0,
        activate(api) { this.count = (this.count || 0) + 1; window.__actCounts.push(this.count); },
        deactivate(api) { window.__deactCounts.push(this.count); },
      };`;

    await loader.loadModFromCode(code, true);
    expect((window as any).__actCounts).toEqual([1]);
    await loader.disableMod('com.test.fresh');
    expect((window as any).__deactCounts).toEqual([1]);

    await loader.enableMod('com.test.fresh');
    expect((window as any).__actCounts).toEqual([1, 1]); // 全新实例，而非 2
  });

  it('deactivate 抛错时仍强制清理全部 UI、hooks、定时器、样式、主题与音频效果（Scope 零残留）', async () => {
    vi.useFakeTimers();
    const loader = new ModLoaderCtor();
    const disposablesRan: string[] = [];
    (globalThis as any).__disposablesRan = disposablesRan;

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
          api.hooks.register('leaky-event', () => { globalThis.__hookCalled = true; });
          const ctx = api.audio.getContext();
          const osc = ctx.createOscillator ? ctx.createOscillator() : null;
          api.audio.insertEffect('leaky-fx', { gain: 0.5 });
          setInterval(() => { globalThis.__intervalRan = (globalThis.__intervalRan || 0) + 1; }, 50);
          setTimeout(() => { globalThis.__timeoutRan = true; }, 50);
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

    (globalThis as any).__hookCalled = false;
    apiEmitHelper('leaky-event');
    expect((globalThis as any).__hookCalled).toBe(false);

    vi.advanceTimersByTime(200);
    expect((globalThis as any).__intervalRan || 0).toBe(0);
    expect((globalThis as any).__timeoutRan || false).toBe(false);
    void disposablesRan;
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

  it('拒绝非法 id 与缺少 manifest 的 ZIP', async () => {
    const loader = new ModLoaderCtor();
    await expect(loader.loadModFromCode(`export default { id: '../evil', permissions: [] };`, false)).rejects.toThrow();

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
      permissions: ['ui:inject'],
      entry: { renderer: 'src/view.js', main: 'backend' },
    }));
    zip.file('my-pack/src/view.js', `
      export default {
        activate(api) {
          (window.__orderLog || []).push('renderer:activate');
        }
      };`);
    zip.file('my-pack/main.js', `module.exports = { activate(api) {} };`);
    zip.file('my-pack/styles.css', `.zipped { display: block; }`);

    (window as any).__orderLog = installOrderLog;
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

    // setEnabled:true 必须先于 renderer:activate
    const setEnabledIdx = installOrderLog.indexOf('setEnabled:com.test.zippack:true');
    const rendererActIdx = installOrderLog.indexOf('renderer:activate');
    expect(setEnabledIdx).toBeGreaterThanOrEqual(0);
    expect(rendererActIdx).toBeGreaterThan(setEnabledIdx);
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
  it('storage 按模组隔离，未声明权限时抛出清晰 Permission denied', () => {
    const a = createModAPIFn('mod-a', { permissions: ['storage:read', 'storage:write'] });
    const b = createModAPIFn('mod-b', { permissions: ['storage:read', 'storage:write'] });
    a.storage.set('k', 1);
    b.storage.set('k', 2);
    expect(a.storage.get('k')).toBe(1);
    expect(b.storage.get('k')).toBe(2);
    expect(a.storage.keys()).toEqual(['k']);

    a.storage.clear();
    expect(a.storage.get('k')).toBeUndefined();
    expect(b.storage.get('k')).toBe(2);

    const noPerm = createModAPIFn('mod-c', { permissions: [] });
    expect(() => noPerm.storage.set('x', 1)).toThrow(/Permission denied/);
    expect(() => noPerm.storage.get('x')).toThrow(/Permission denied/);

    const readOnly = createModAPIFn('mod-d', { permissions: ['storage:read'] });
    expect(readOnly.storage.get('x')).toBeUndefined();
    expect(() => readOnly.storage.set('x', 1)).toThrow(/Permission denied/);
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

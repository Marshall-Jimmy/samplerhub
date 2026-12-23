// E2E verification of Layout Customizer (drag-on-preview -> live app sync, cancel rollback,
// save persistence across reload) and emoji-free SVG icon UI.
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..', '..');
const testdata = path.resolve(root, '..', '.testdata');
const electronExe = path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe');
const userDataDir = path.join(testdata, `bench-layout-customizer-${Date.now()}`);
const shotsDir = path.join(testdata, 'screens');
const port = await new Promise(r => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const sleep = ms => new Promise(r => setTimeout(r, ms));

// fresh userDataDir seeded from prepared profile per run
fs.cpSync(path.join(testdata, 'promo-prep-userdata'), userDataDir, { recursive: true });
fs.mkdirSync(shotsDir, { recursive: true });
fs.writeFileSync(path.join(userDataDir, 'python-setup-status.json'), JSON.stringify({ pythonChecked: true, pythonAvailable: true, dependenciesInstalled: true }));

function killTree(pid) { try { execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' }); } catch {} }

async function fetchTarget() {
  for (let i = 0; i < 240; i++) {
    try { const l = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); const p = l.find(t => t.type === 'page' && /index\.html/.test(t.url)); if (p?.webSocketDebuggerUrl) return p; } catch {}
    await sleep(80);
  }
  throw new Error('CDP page not found');
}

class CDP {
  constructor(url) {
    this.ws = new WebSocket(url); this.id = 0; this.pending = new Map(); this.errors = [];
    this.ready = new Promise(r => this.ws.addEventListener('open', r));
    this.ws.addEventListener('message', ev => {
      const m = JSON.parse(ev.data);
      if (m.id && this.pending.has(m.id)) { const { resolve } = this.pending.get(m.id); this.pending.delete(m.id); resolve(m.result); return; }
      if (m.method === 'Runtime.exceptionThrown') this.errors.push(String(m.params.exceptionDetails?.exception?.description || '').slice(0, 200));
      if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') this.errors.push((m.params.args || []).map(a => a.value ?? a.description).join(' ').slice(0, 200));
    });
  }
  async send(method, params = {}) { await this.ready; const id = ++this.id; const p = new Promise(r => this.pending.set(id, { resolve: r })); this.ws.send(JSON.stringify({ id, method, params })); return p; }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result?.value;
  }
  async waitFor(expr, timeoutMs = 15000) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) { try { if (await this.eval(expr)) return true; } catch {} await sleep(200); }
    return false;
  }
  async shot(file) { const r = await this.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(file, Buffer.from(r.data, 'base64')); }
}

const result = { steps: {} };
const child = spawn(electronExe, ['.', `--user-data-dir=${userDataDir}`, '--no-sandbox', `--remote-debugging-port=${port}`], { cwd: root, env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined, NODE_ENV: 'production' }, stdio: 'ignore' });
try {
  const page = await fetchTarget();
  const cdp = new CDP(page.webSocketDebuggerUrl);
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await sleep(2500);

  // Complete onboarding + enable online samples
  for (let i = 0; i < 7; i++) {
    const c = await cdp.eval(`(() => { const b = Array.from(document.querySelectorAll('button')).filter(b => b.offsetParent !== null).reverse().find(x => /^(Get Started|Next|Start Using|Finish|Complete|Done)$/.test((x.textContent || '').trim())); if (!b) return false; b.click(); return true; })()`);
    await sleep(320);
    if (!c) break;
  }
  await cdp.eval(`Array.from(document.querySelectorAll('button')).find(x => /^(设置|Settings)$/.test(x.getAttribute('aria-label') || x.title || ''))?.click(); true`);
  await sleep(600);
  await cdp.eval(`(() => { const sw = Array.from(document.querySelectorAll('.ant-switch')).find(s => /^(在线采样浏览|Online Sample Browsing)$/.test((s.parentElement?.innerText || '').trim())); if (sw && sw.getAttribute('aria-checked') !== 'true') sw.click(); return true; })()`);
  await sleep(300);
  await cdp.eval(`(() => { const b = document.querySelector('[data-settings-close]') || document.querySelector('.ant-modal-close'); b?.click(); return !!b; })()`);
  await sleep(400);

  // Open customizer from toolbar button
  const openedBtn = await cdp.eval(`(() => { const b = document.querySelector('[data-open-layout-customizer]'); b?.click(); return !!b; })()`);
  await cdp.waitFor(`!!document.querySelector('[data-layout-customizer]')`, 5000);
  await sleep(800);

  const getPrefs = `JSON.parse(localStorage.getItem('samplerhub-settings')).state`;
  const readVals = async () => cdp.eval(`(() => { const s = JSON.parse(localStorage.getItem('samplerhub-settings')).state; const sw = document.querySelector('[class*="sidebarWrapper"]'); const pw = document.querySelector('[class*="playerWrapper"]'); const row = document.querySelector('[role="listitem"][data-motion-row]'); return { sidebarWidth: s.sidebarWidth, playerBarHeight: s.playerBarHeight, listRowHeight: s.listRowHeight, uiScale: s.uiScale, realSidebarDomWidth: sw ? Math.round(sw.getBoundingClientRect().width) : null, realPlayerDomHeight: pw ? Math.round(pw.getBoundingClientRect().height) : null, realRowDomHeight: row ? Math.round(row.getBoundingClientRect().height) : null }; })()`);

  const initial = await readVals();

  // Drag sidebar preview handle via real CDP mouse events (+40px on preview -> more real px because preview scale ~0.42)
  const hBox = await cdp.eval(`(() => { const el = document.querySelector('[data-preview-handle="sidebarWidth"]'); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: hBox.x, y: hBox.y, button: 'left', buttons: 1, clickCount: 1 });
  for (let step = 1; step <= 6; step++) {
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: hBox.x + step * 8, y: hBox.y, button: 'left', buttons: 1 });
    await sleep(60);
  }
  const midDrag = await readVals();
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: hBox.x + 48, y: hBox.y, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(200);
  result.steps.dragSidebar = { initial, midDrag, syncedLive: midDrag.sidebarWidth > initial.sidebarWidth && midDrag.realSidebarDomWidth > initial.realSidebarDomWidth };

  // Cancel -> rollback snapshot
  await cdp.eval(`document.querySelector('[data-layout-cancel]')?.click(); true`);
  await sleep(500);
  const afterCancel = await readVals();
  result.steps.cancelRollback = { afterCancel, restored: afterCancel.sidebarWidth === initial.sidebarWidth && afterCancel.realSidebarDomWidth === initial.realSidebarDomWidth };

  // Reopen -> drag player bar height handle (-16px on preview means taller player bar because negative clientY = increase)
  await cdp.eval(`document.querySelector('[data-open-layout-customizer]')?.click(); true`);
  await cdp.waitFor(`!!document.querySelector('[data-layout-customizer]')`, 4000);
  await sleep(500);
  await cdp.shot(path.join(shotsDir, 'layout-customizer-open.png'));

  const pBox = await cdp.eval(`(() => { const el = document.querySelector('[data-preview-handle="playerBarHeight"]'); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pBox.x, y: pBox.y, button: 'left', buttons: 1, clickCount: 1 });
  for (let step = 1; step <= 4; step++) {
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pBox.x, y: pBox.y - step * 5, button: 'left', buttons: 1 });
    await sleep(60);
  }
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pBox.x, y: pBox.y - 20, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(200);
  // Also apply preset comfort for row height + sidebar + detail width to test preset
  await cdp.eval(`document.querySelector('[data-layout-preset="comfort"]')?.click(); true`);
  await sleep(300);
  await cdp.shot(path.join(shotsDir, 'layout-customizer-preset.png'));
  await cdp.eval(`document.querySelector('[data-layout-save]')?.click(); true`);
  await sleep(500);
  const afterSave = await readVals();
  result.steps.saveApplied = { afterSave, expectedComfort: afterSave.sidebarWidth === 280 && afterSave.playerBarHeight === 80 && afterSave.listRowHeight === 60 };

  // Reload -> persisted values survive, real DOM sizes match
  await cdp.eval(`location.reload(); true`);
  await sleep(7000);
  await cdp.waitFor(`document.readyState === 'complete' && !!window.electronAPI`, 10000);
  const afterReload = await readVals();
  result.steps.persistAfterReload = { afterReload, ok: afterReload.sidebarWidth === 280 && afterReload.realSidebarDomWidth === 280 && afterReload.realPlayerDomHeight === 80 && afterReload.realRowDomHeight === 60 };
  await cdp.shot(path.join(shotsDir, 'layout-customizer-persisted-library.png'));

  // Reset to default via customizer for clean state
  await cdp.eval(`document.querySelector('[data-open-layout-customizer]')?.click(); true`);
  await cdp.waitFor(`!!document.querySelector('[data-layout-customizer]')`, 5000);
  await sleep(500);
  await cdp.eval(`Array.from(document.querySelectorAll('button')).find(b => /恢复默认|Reset to Default/.test(b.textContent || ''))?.click(); true`);
  await sleep(200);
  await cdp.eval(`document.querySelector('[data-layout-save]')?.click(); true`);
  await sleep(500);

  // Online page: check zero emoji + SVG icons in tabs, lock icon, agreement modal
  await cdp.eval(`document.querySelector('[aria-label="在线采样"], [aria-label="Online Samples"]')?.click(); true`);
  await sleep(1200);
  const onlineCheck = await cdp.eval(`(() => {
    const text = document.body.innerText;
    const emojis = (text.match(/[\\u{1F300}-\\u{1FAFF}\\u{2600}-\\u{27BF}]/gu) || []);
    return {
      emojisFound: emojis,
      lockSvg: !!document.querySelector('[class*="lockIcon"] svg'),
      tabSvgCount: document.querySelectorAll('[class*="channelTabIcon"] svg').length,
      cardBadgeSvg: document.querySelectorAll('[class*="sourceBadge"] svg').length,
    };
  })()`);
  await cdp.shot(path.join(shotsDir, 'online-svg-icons-locked.png'));
  // Open agreement modal and verify shield SVG & CloseOutlined SVG, zero emoji
  await cdp.eval(`document.querySelector('[data-splice-lock] button')?.click(); true`);
  await sleep(900);
  const modalCheck = await cdp.eval(`(() => {
    const modal = document.querySelector('[data-agreement-accept]')?.closest('[role="dialog"]') || document.body;
    const text = modal.innerText || '';
    const emojis = (text.match(/[\\u{1F300}-\\u{1FAFF}\\u{2600}-\\u{27BF}]/gu) || []);
    const card = document.querySelector('[class*="heroBadge"]');
    const closeBtn = Array.from(document.querySelectorAll('button[aria-label]')).find(b => b.querySelector('.anticon-close'));
    return { emojisFound: emojis, heroSvg: !!card?.querySelector('svg') };
  })()`);
  await cdp.shot(path.join(shotsDir, 'online-svg-agreement-modal.png'));

  result.steps.emojiFree = { online: onlineCheck, agreementModal: modalCheck };
  result.rendererErrors = cdp.errors.slice(0, 10);
  console.log(JSON.stringify(result, null, 2));
} finally {
  killTree(child.pid);
}
process.exit(0);

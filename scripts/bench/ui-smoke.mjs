// End-to-end UI smoke test over CDP against the production renderer build.
// Opens real tool windows (Sequencer & Pad) via the toolbar and attaches CDP to each.
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..', '..');
const electronExe = path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe');

const dbSrc = path.resolve(process.argv[2] || path.join(root, '..', '.bench-data', 'optimized-v2', 'samplerhub.db'));
const srcWfDir = path.join(path.dirname(dbSrc), 'waveforms');
const userDataDir = path.resolve(path.join(root, '..', '.bench-data', 'ui-smoke'));
const port = 9876 + Math.floor(Math.random() * 200);

if (fs.existsSync(userDataDir)) fs.rmSync(userDataDir, { recursive: true, force: true });
fs.mkdirSync(userDataDir, { recursive: true });
fs.writeFileSync(path.join(userDataDir, 'python-setup-status.json'), JSON.stringify({
  pythonChecked: true, pythonAvailable: true, dependenciesInstalled: false,
}));
fs.copyFileSync(dbSrc, path.join(userDataDir, 'samplerhub.db'));
for (const ext of ['-wal', '-shm']) {
  if (fs.existsSync(dbSrc + ext)) fs.copyFileSync(dbSrc + ext, path.join(userDataDir, 'samplerhub.db' + ext));
}
if (fs.existsSync(srcWfDir)) {
  try { fs.symlinkSync(srcWfDir, path.join(userDataDir, 'waveforms'), 'junction'); } catch (e) { console.error('wf symlink failed:', e.message); }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function killTree(pid) {
  try { execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
}

async function listTargets() {
  try { return await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); } catch { return []; }
}

async function waitForTarget(predicate, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const t = (await listTargets()).find(predicate);
    if (t?.webSocketDebuggerUrl) return t;
    await sleep(100);
  }
  return null;
}

const sharedErrors = [];

class CDP {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.id = 0;
    this.pending = new Map();
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve);
      this.ws.addEventListener('error', reject);
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error.message));
        else p.resolve(msg.result);
      } else if (msg.method === 'Runtime.exceptionThrown') {
        sharedErrors.push('exception: ' + String(msg.params?.exceptionDetails?.exception?.description || msg.params?.exceptionDetails?.text).slice(0, 240));
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
        sharedErrors.push('console.error: ' + (msg.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 200));
      }
    });
  }
  async init() {
    await this.ready;
    await this.send('Runtime.enable');
    await this.send('Page.enable');
  }
  async send(method, params = {}) {
    await this.ready;
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const res = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (res.exceptionDetails) throw new Error(`eval failed: ${res.exceptionDetails.exception?.description || res.exceptionDetails.text}`);
    return res.result?.value;
  }
  async waitFor(fnExpr, timeoutMs = 12000, interval = 120) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const val = await this.eval(fnExpr).catch(() => null);
      if (val) return val;
      await sleep(interval);
    }
    return null;
  }
  async clickPoint(x, y) {
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
    await sleep(25);
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
  }
  async clickSelector(expr) {
    const pt = await this.eval(`(() => {
      const raw = (${expr});
      const el = typeof raw === 'function' ? raw() : raw;
      if (!el) return null;
      el.scrollIntoView({ block: 'center' });
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    if (!pt) throw new Error('click target not found: ' + expr);
    await this.clickPoint(pt.x, pt.y);
  }
  async key(key, code, keyCode) {
    await this.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: keyCode });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: keyCode });
  }
  close() { try { this.ws.close(); } catch {} }
}

const out = {};
let mainCdp, seqCdp, padCdp;
const child = spawn(electronExe, ['.', `--user-data-dir=${userDataDir}`, '--no-sandbox', '--autoplay-policy=no-user-gesture-required', `--remote-debugging-port=${port}`], {
  cwd: root,
  env: {
    ...process.env,
    ELECTRON_RUN_AS_NODE: undefined,
    NODE_ENV: 'production',
    SAMPLERHUB_DISABLE_AUTO_EMBEDDING: '1',
    SAMPLERHUB_DISABLE_STARTUP_BACKFILL: '1',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
child.stdout.on('data', () => {});
child.stderr.on('data', () => {});

try {
  const mainTarget = await waitForTarget((t) => t.type === 'page' && /index\.html/.test(t.url) && !t.url.includes('tool='));
  if (!mainTarget) throw new Error('main window target not found');
  mainCdp = new CDP(mainTarget.webSocketDebuggerUrl);
  await mainCdp.init();

  await mainCdp.waitFor(`!!([...document.querySelectorAll('button')].find(b => (b.textContent||'').includes('步进音序器')))`, 20000);
  await sleep(800);

  // 1. Library on main window + precomputed waveform IPC.
  out.library = await mainCdp.eval(`(async () => {
    const r = await window.electronAPI.invoke('samples:getPaginated', { offset: 0, limit: 5 });
    const items = r?.data?.items || [];
    const wfRes = items[0] ? await window.electronAPI.invoke('waveform:get', { filePath: items[0].filePath }) : null;
    const wfArr = wfRes?.data;
    const byIdRes = items[0] ? await window.electronAPI.invoke('samples:getById', { id: items[0].id }) : null;
    const updRes = items[0] ? await window.electronAPI.invoke('samples:update', items[0].id, { isFavorite: true }) : null;
    const bodyText = document.body.innerText || '';
    return {
      total: r?.data?.total,
      listItems: document.querySelectorAll('[role="listitem"]').length,
      firstSample: items[0] ? { name: items[0].fileName, duration: Math.round(items[0].duration * 100) / 100, bpm: items[0].bpm } : null,
      precomputedWaveformPoints: Array.isArray(wfArr) ? wfArr.length : typeof wfArr,
      getByIdWorks: byIdRes?.data?.id === items[0]?.id,
      updateSampleWorks: updRes?.success === true && Boolean(updRes?.data?.isFavorite) === true,
      hasZeroDurationLabel: /\\b0\\.0s\\b/.test(bodyText),
      kickSearch: await window.electronAPI.invoke('samples:search', { query: 'kick', limit: 5 }).then(x => ({ success: x?.success, total: x?.data?.total })),
    };
  })()`);

  // 2. Open Sequencer tool window via toolbar button.
  await mainCdp.clickSelector(`document.querySelector('[role="group"][aria-label="Studio tools"] button[title="步进音序器"]') || document.querySelector('button[title="步进音序器"]')`);
  const seqTarget = await waitForTarget((t) => t.type === 'page' && t.url.includes('tool=sequencer'));
  if (!seqTarget) throw new Error('sequencer tool window target not found');
  seqCdp = new CDP(seqTarget.webSocketDebuggerUrl);
  await seqCdp.init();
  await seqCdp.waitFor(`document.querySelectorAll('button[title*="点击更换音色"]').length > 0`, 20000);
  await sleep(600);

  out.sequencerBefore = await seqCdp.eval(`(() => {
    const btns = [...document.querySelectorAll('button[title*="点击更换音色"]')];
    return btns.slice(0, 4).map(btn => {
      const spans = btn.querySelectorAll('span');
      return { mainName: spans[0]?.textContent?.trim(), subName: spans[spans.length - 1]?.textContent?.trim() };
    });
  })()`);

  // 3. Open track 0 picker, check recommended tab & search & selection.
  await seqCdp.clickSelector(`document.querySelectorAll('button[title*="点击更换音色"]')[0]`);
  await seqCdp.waitFor(`!!document.querySelector('[role="dialog"]') && document.querySelectorAll('[title*="单击试听，双击直接选用"]').length > 0`, 12000);
  out.pickerRecommended = await seqCdp.eval(`(() => {
    const dlg = document.querySelector('[role="dialog"]');
    if (!dlg) return { missing: true, bodyText: document.body.innerText.slice(0, 200) };
    const rows = [...dlg.querySelectorAll('[title*="单击试听，双击直接选用"]')];
    return {
      textHead: dlg.innerText.slice(0, 280),
      rowCount: rows.length,
      sampleNames: rows.slice(0, 4).map(r => r.innerText.replace(/\\n/g, ' | ').slice(0, 80)),
    };
  })()`);

  // Check track 2 (likely Snare / Hi-Hat) recommendations differ appropriately.
  await seqCdp.eval(`document.querySelector('[role="dialog"] button[aria-label="关闭"]')?.click()`);
  await sleep(300);
  await seqCdp.clickSelector(`document.querySelectorAll('button[title*="点击更换音色"]')[2]`);
  await seqCdp.waitFor(`!!document.querySelector('[role="dialog"]') && document.querySelectorAll('[title*="单击试听，双击直接选用"]').length > 0`, 12000);
  out.pickerTrack2Recommended = await seqCdp.eval(`(() => {
    const dlg = document.querySelector('[role="dialog"]');
    const rows = [...dlg.querySelectorAll('[title*="单击试听，双击直接选用"]')];
    return { targetLine: dlg.innerText.slice(0, 180), rowCount: rows.length, firstNames: rows.slice(0, 3).map(r => r.innerText.split('\\n').find(x => x.includes('.wav')) || r.innerText.slice(0, 30)) };
  })()`);

  // Search inside modal for "snare".
  await seqCdp.eval(`(() => {
    const input = document.querySelector('[role="dialog"] input[placeholder*="输入文件名关键词"]');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, 'snare');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await sleep(1200);
  out.pickerSearchSnare = await seqCdp.eval(`(() => {
    const dlg = document.querySelector('[role="dialog"]');
    const rows = [...dlg.querySelectorAll('[title*="单击试听，双击直接选用"]')];
    const activeTab = dlg.querySelector('button[class*="tabActive"]')?.textContent?.trim() || [...dlg.querySelectorAll('button')].map(b => ({ t: b.textContent.trim(), cls: b.className })).find(x => x.t.startsWith('推荐') || x.t === '全部采样')?.cls;
    return {
      rowCount: rows.length,
      activeTabInfo: [...dlg.querySelectorAll('.toolbar button')].map(b => ({ t: b.textContent.trim(), cls: b.className })),
      labels: rows.slice(0, 4).map(r => r.innerText.replace(/\\n/g, ' | ').slice(0, 80)),
    };
  })()`);

  // Pick first search result via its "选用" button on track index 2.
  await seqCdp.clickSelector(`(() => [...document.querySelector('[role="dialog"]').querySelectorAll('button')].find(b => b.textContent.trim() === '选用'))()`);
  const closed = await seqCdp.waitFor(`!document.querySelector('[role="dialog"]')`, 15000);
  out.pickerSelectResult = {
    modalClosed: Boolean(closed),
    trackBefore: out.sequencerBefore[2],
    trackAfter: await seqCdp.eval(`(() => {
      const btn = document.querySelectorAll('button[title*="点击更换音色"]')[2];
      const spans = btn.querySelectorAll('span');
      return { mainName: spans[0]?.textContent?.trim(), subName: spans[spans.length - 1]?.textContent?.trim(), title: btn.title };
    })()`),
  };

  // 4. Step cell toggle + drag paint via real pointer events.
  const readPressed = async (stepNum) => seqCdp.eval(`document.querySelector('button[aria-label$=" step ${stepNum}"]')?.getAttribute('aria-pressed')`);
  const before8 = (await readPressed(8)) === 'true';
  await seqCdp.clickSelector(`document.querySelector('button[aria-label$=" step 8"]')`);
  await sleep(120);
  const after8First = (await readPressed(8)) === 'true';
  await seqCdp.clickSelector(`document.querySelector('button[aria-label$=" step 8"]')`);
  await sleep(120);
  const after8Second = (await readPressed(8)) === 'true';

  // Ensure steps 9..12 are off before drag-paint so we prove paint sets true.
  for (const n of [9, 10, 11, 12]) {
    if ((await readPressed(n)) === 'true') {
      await seqCdp.clickSelector(`document.querySelector('button[aria-label$=" step ${n}"]')`);
      await sleep(80);
    }
  }
  const centers = await seqCdp.eval(`[9,10,11,12].map(n => { const el = document.querySelector('button[aria-label$=" step ' + n + '"]'); el.scrollIntoView({block:'center'}); const r = el.getBoundingClientRect(); return { x: r.left + r.width/2, y: r.top + r.height/2 }; })`);
  await seqCdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: centers[0].x, y: centers[0].y, button: 'left', buttons: 1, clickCount: 1 });
  for (const c of centers.slice(1)) {
    await seqCdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: c.x, y: c.y, button: 'left', buttons: 1 });
    await sleep(45);
  }
  await seqCdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: centers[3].x, y: centers[3].y, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(180);
  const dragged = [];
  for (const n of [9, 10, 11, 12]) dragged.push((await readPressed(n)) === 'true');

  out.steps = {
    toggle: { before8, after8First, after8Second, ok: after8First === !before8 && after8Second === before8 },
    dragPaintAllLit: dragged.every(Boolean),
    draggedStates: dragged,
  };

  // 5. BPM input boundary protection.
  out.bpmInput = await seqCdp.eval(`(async () => {
    const inputs = [...document.querySelectorAll('input')].filter(i => { const r = i.getBoundingClientRect(); return r.width > 0 && r.width < 180; });
    const bpmInput = inputs.find(i => Number(i.value) >= 40 && Number(i.value) <= 250);
    if (!bpmInput) return { found: false, candidates: inputs.map(i => ({ type: i.type, value: i.value })) };
    const orig = bpmInput.value;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    bpmInput.focus();
    setter.call(bpmInput, '0');
    bpmInput.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise(r => setTimeout(r, 50));
    bpmInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }));
    bpmInput.blur();
    await new Promise(r => setTimeout(r, 80));
    const afterZero = bpmInput.value;
    bpmInput.focus();
    setter.call(bpmInput, orig);
    bpmInput.dispatchEvent(new Event('input', { bubbles: true }));
    bpmInput.blur();
    return { found: true, orig, afterZero, restored: bpmInput.value };
  })()`);

  // 6. Pad tool window: open picker, verify recommendations, Esc close.
  await mainCdp.eval(`window.electronAPI.createPadWindow()`);
  const padTarget = await waitForTarget((t) => t.type === 'page' && t.url.includes('tool=pad'));
  if (!padTarget) throw new Error('pad tool window target not found');
  padCdp = new CDP(padTarget.webSocketDebuggerUrl);
  await padCdp.init();
  await padCdp.waitFor(`document.querySelectorAll('.anticon-customer-service').length > 0`, 20000);
  await sleep(500);
  out.padBefore = await padCdp.eval(`[...document.querySelectorAll('.anticon-customer-service')].slice(0, 4).map(ic => { const card = ic.closest('button').parentElement.parentElement.parentElement; return card ? card.innerText.replace(/\\n/g, ' | ').slice(0, 70) : ''; })`);
  await padCdp.clickSelector(`document.querySelectorAll('.anticon-customer-service')[2].closest('button')`);
  await padCdp.waitFor(`!!document.querySelector('[role="dialog"]') && document.querySelectorAll('[title*="单击试听，双击直接选用"]').length > 0`, 12000);
  out.padPicker = await padCdp.eval(`(() => {
    const dlg = document.querySelector('[role="dialog"]');
    const rows = dlg ? [...dlg.querySelectorAll('[title*="单击试听，双击直接选用"]')] : [];
    return { open: !!dlg, rows: rows.length, title: dlg ? dlg.innerText.slice(0, 180) : null, firstNames: rows.slice(0, 3).map(r => r.innerText.split('\\n').find(x => x.includes('.wav')) || '') };
  })()`);
  await padCdp.key('Escape', 'Escape', 27);
  await sleep(400);
  out.padPicker.closedAfterEsc = !(await padCdp.eval(`!!document.querySelector('[role="dialog"]')`));
} catch (e) {
  out.error = String(e?.stack || e);
} finally {
  out.rendererErrors = sharedErrors;
  for (const c of [mainCdp, seqCdp, padCdp]) c?.close();
  killTree(child.pid);
}

fs.writeFileSync(path.join(root, '..', '.cache', 'ui-smoke.json'), JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 2));

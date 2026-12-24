// E2E verification for the redesigned Pad/Sequencer mixer console and tool window loading splash.
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '../..');
const workspace = path.resolve(root, '..');
const testdata = path.join(workspace, '.testdata');
const outDir = path.join(testdata, 'ui-audit', 'mixer-v2');
fs.mkdirSync(outDir, { recursive: true });

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

const userDataDir = path.join(testdata, `mixer-check-ud-${Date.now()}`);
fs.cpSync(path.join(testdata, 'promo-prep-userdata'), userDataDir, { recursive: true });
fs.writeFileSync(path.join(userDataDir, 'python-setup-status.json'), JSON.stringify({ pythonChecked: true, pythonAvailable: true, dependenciesInstalled: true }));

const port = await new Promise(r => {
  const s = net.createServer();
  s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); });
});

const bin = path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe');
const child = spawn(bin, ['.', `--user-data-dir=${userDataDir}`, '--no-sandbox', `--remote-debugging-port=${port}`], {
  cwd: root,
  env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined, NODE_ENV: 'production' },
  stdio: 'ignore',
});

class CDP {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.onPaused = null;
    this.ready = new Promise(r => this.ws.addEventListener('open', r, { once: true }));
    this.ws.addEventListener('message', (e) => {
      const m = JSON.parse(e.data);
      if (m.id && this.pending.has(m.id)) { this.pending.get(m.id)(m); this.pending.delete(m.id); }
      if (m.method === 'Fetch.requestPaused' && this.onPaused) this.onPaused(m.params);
    });
  }
  async send(method, params = {}, timeoutMs = 20000) {
    await this.ready;
    const id = ++this.id;
    const p = new Promise((resolve, reject) => {
      const t = setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('CDP timeout ' + method)); } }, timeoutMs);
      this.pending.set(id, (m) => { clearTimeout(t); if (m.error) reject(new Error(m.error.message)); else resolve(m.result); });
    });
    this.ws.send(JSON.stringify({ id, method, params }));
    return p;
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result?.value;
  }
  async shot(name) {
    const res = await this.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(outDir, name), Buffer.from(res.data, 'base64'));
    console.log('[shot]', name);
  }
  async clickPoint(x, y) {
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, buttons: 0 });
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
    await sleep(30);
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
  }
  close() { try { this.ws.close(); } catch {} }
}

const result = { steps: {}, rendererErrors: [] };

async function openRealToolWithIntercept(mainCdp, kind, port) {
  await mainCdp.eval(kind === 'pad' ? 'window.electronAPI.createPadWindow(); true' : 'window.electronAPI.createSequencerWindow(); true');

  let toolTarget = null;
  for (let i = 0; i < 100; i++) {
    try {
      const list = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
      toolTarget = list.find(t => t.url && t.url.includes('tool=' + kind));
    } catch {}
    if (toolTarget) break;
    await sleep(60);
  }
  if (!toolTarget) throw new Error('Tool window target not found for ' + kind);

  const c = new CDP(toolTarget.webSocketDebuggerUrl);
  await c.ready;
  await c.send('Page.enable');
  await c.send('Runtime.enable');

  // Resize real native window bounds (no fake viewport emulation)
  try {
    const wInfo = await c.send('Browser.getWindowForTarget');
    await c.send('Browser.setWindowBounds', {
      windowId: wInfo.windowId,
      bounds: { windowState: 'normal', width: kind === 'pad' ? 1320 : 1400, height: 940, left: 30, top: 30 },
    });
    await sleep(400);
  } catch (e) {
    console.warn('setWindowBounds warning:', e.message);
  }

  const heldIds = [];
  c.onPaused = (params) => { heldIds.push(params.requestId); };
  const chunkPattern = kind === 'pad' ? '*PadPage*.js' : '*SequencerPage*.js';
  await c.send('Fetch.enable', { patterns: [{ urlPattern: chunkPattern, requestStage: 'Request' }] });
  await c.send('Page.reload', { ignoreCache: true }).catch(() => {});

  let loaderFound = false;
  for (let i = 0; i < 60; i++) {
    loaderFound = await c.eval(`!!document.querySelector('[data-tool-loader="${kind}"]')`).catch(() => false);
    if (loaderFound) break;
    await sleep(60);
  }
  await sleep(280);
  await c.shot(`loader-${kind}.png`);
  result.steps[`loader_${kind}`] = { loaderFound, heldChunks: heldIds.length };

  await c.send('Fetch.disable').catch(() => {});
  for (const rid of heldIds) {
    try { await c.send('Fetch.continueRequest', { requestId: rid }); } catch {}
  }
  return c;
}

const readMixerLevels = `(() => {
  return Array.from(document.querySelectorAll('[data-mixer-channel]')).map(ch => {
    const inner = Array.from(ch.querySelectorAll('div')).find(d => d.style.clipPath && d.style.clipPath.includes('inset'));
    if (!inner) return 0;
    const cp = inner.style.clipPath;
    const val = parseFloat(cp.slice(cp.indexOf('(') + 1));
    return Number.isFinite(val) ? +((100 - val) / 100).toFixed(3) : 0;
  });
})()`;

try {
  let mainTarget = null;
  for (let i = 0; i < 80; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      mainTarget = list.find(t => t.url.includes('index.html') && !t.url.includes('tool='));
    } catch {}
    if (mainTarget) break;
    await sleep(250);
  }
  if (!mainTarget) throw new Error('Main window not found');

  const mainCdp = new CDP(mainTarget.webSocketDebuggerUrl);
  await mainCdp.ready;
  await mainCdp.send('Page.enable');
  await mainCdp.send('Runtime.enable');
  mainCdp.ws.addEventListener('message', e => {
    const m = JSON.parse(e.data);
    if (m.method === 'Runtime.exceptionThrown') result.rendererErrors.push(String(m.params?.exceptionDetails?.text || ''));
  });

  await mainCdp.eval(`(() => {
    const raw = JSON.parse(localStorage.getItem('samplerhub-settings') || '{"state":{}}');
    raw.state.theme = 'glass-light';
    raw.state.hasCompletedOnboarding = true;
    raw.state.onlineSampleEnabled = true;
    localStorage.setItem('samplerhub-settings', JSON.stringify(raw));
    return true;
  })()`);
  await mainCdp.send('Page.reload');
  await sleep(4500);

  // ── PAD ──
  const padCdp = await openRealToolWithIntercept(mainCdp, 'pad', port);
  for (let i = 0; i < 50; i++) {
    if (await padCdp.eval(`document.querySelectorAll('[class*="_padContainer_"]').length >= 9`).catch(() => false)) break;
    await sleep(200);
  }
  await sleep(2000);

  // Assign library samples to first 4 pads via sample picker
  for (let p = 0; p < 4; p++) {
    await padCdp.eval(`(() => {
      const pads = Array.from(document.querySelectorAll('[class*="_padContainer_"]'));
      const pad = pads[${p}];
      const btn = Array.from(pad.querySelectorAll('button')).find(b => (b.title||'') === '从采样库选择');
      if (btn) btn.click();
      return !!btn;
    })()`);
    await sleep(450);
    await padCdp.eval(`(() => {
      const items = Array.from(document.querySelectorAll('[class*="_sampleItem_"]')).filter(el => el.offsetParent !== null);
      if (items.length) items[(${p} * 4) % Math.min(items.length, 20)]?.click();
      return items.length;
    })()`);
    await sleep(500);
  }
  await sleep(1500); // let loadSampleFromPath decode buffers

  // Open mixer & switch first 3 pads to LOOP mode so signal sustains for meter measurement
  await padCdp.eval(`document.querySelector('[data-mixer-toggle]')?.click(); true`);
  await sleep(400);
  await padCdp.eval(`(() => {
    const containers = Array.from(document.querySelectorAll('[class*="_padContainer_"]')).slice(0, 3);
    containers.forEach(c => {
      const chip = c.querySelector('[class*="_padModeChip_"]');
      if (chip && chip.textContent.trim() === '1-SHOT') chip.click();
    });
    return true;
  })()`);
  await sleep(250);

  const padCenters = await padCdp.eval(`(() => {
    const pads = Array.from(document.querySelectorAll('[class*="_padButton_"]')).slice(0, 3);
    return pads.map(p => { const r = p.getBoundingClientRect(); return { x: r.left + r.width/2, y: r.top + r.height/2 }; });
  })()`);

  let maxLevelSeen = 0;
  for (let round = 0; round < 6; round++) {
    if (round < 3) {
      for (const pt of padCenters) await padCdp.clickPoint(pt.x, pt.y);
    }
    await sleep(90);
    const levels = await padCdp.eval(readMixerLevels);
    maxLevelSeen = Math.max(maxLevelSeen, ...levels, 0);
    if (round === 1) await padCdp.shot('pad-mixer-playing.png');
  }
  result.steps.padMeterDuringLoop = { maxLevel: +maxLevelSeen.toFixed(3) };
  await padCdp.shot('pad-mixer-layout.png');

  // Test Mute & Solo with trusted clicks and post-render reads
  const msBox = await padCdp.eval(`(() => {
    const ch = document.querySelector('[data-mixer-channel]');
    const mb = ch.querySelector('button[aria-label*="静音"]').getBoundingClientRect();
    const sb = ch.querySelector('button[aria-label*="独奏"]').getBoundingClientRect();
    return { mx: mb.left + mb.width/2, my: mb.top + mb.height/2, sx: sb.left + sb.width/2, sy: sb.top + sb.height/2 };
  })()`);
  await padCdp.clickPoint(msBox.mx, msBox.my);
  await sleep(120);
  const mutedAfter = await padCdp.eval(`document.querySelector('[data-mixer-channel] button[aria-label*="静音"]').getAttribute('aria-pressed')`);
  await padCdp.clickPoint(msBox.sx, msBox.sy);
  await sleep(120);
  const soloAfter = await padCdp.eval(`document.querySelector('[data-mixer-channel] button[aria-label*="独奏"]').getAttribute('aria-pressed')`);
  await padCdp.clickPoint(msBox.mx, msBox.my);
  await padCdp.clickPoint(msBox.sx, msBox.sy);
  result.steps.padMuteSolo = { mutedAfter, soloAfter };

  // Test knob drag on PAN knob of channel 2
  const panBox = await padCdp.eval(`(() => {
    const chs = document.querySelectorAll('[data-mixer-channel]');
    const knob = chs[1].querySelector('[role="slider"][aria-label*="声像"]');
    const r = knob.getBoundingClientRect();
    return { x: r.left + r.width/2, y: r.top + r.height/2 };
  })()`);
  await padCdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: panBox.x, y: panBox.y, button: 'left', buttons: 1, clickCount: 1 });
  await padCdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: panBox.x, y: panBox.y - 45, button: 'left', buttons: 1 });
  await padCdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: panBox.x, y: panBox.y - 45, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(150);
  const panAfterDrag = await padCdp.eval(`document.querySelectorAll('[data-mixer-channel]')[1].querySelector('[role="slider"][aria-label*="声像"]').getAttribute('aria-valuenow')`);
  result.steps.padPanKnobDrag = panAfterDrag;
  padCdp.close();

  // ── SEQUENCER ──
  const seqCdp = await openRealToolWithIntercept(mainCdp, 'sequencer', port);
  for (let i = 0; i < 50; i++) {
    if (await seqCdp.eval(`document.querySelectorAll('[class*="_trackRow_"]').length >= 4`).catch(() => false)) break;
    await sleep(200);
  }
  await sleep(2000);

  // Assign samples to first 4 tracks (tracks without buffers get picked, also re-pick for richness)
  for (let t = 0; t < 4; t++) {
    await seqCdp.eval(`(() => {
      const rows = Array.from(document.querySelectorAll('[class*="_trackRow_"]'));
      rows[${t}]?.querySelector('[class*="_trackNameBtn_"]')?.click();
      return true;
    })()`);
    await sleep(420);
    await seqCdp.eval(`(() => {
      const items = Array.from(document.querySelectorAll('[class*="_sampleItem_"]')).filter(el => el.offsetParent !== null);
      if (items.length) items[(${t} * 7) % Math.min(items.length, 30)]?.click();
      return items.length;
    })()`);
    await sleep(500);
  }
  await sleep(1500);

  // Seed active steps on first 4 tracks
  await seqCdp.eval(`(() => {
    const rows = Array.from(document.querySelectorAll('[class*="_trackRow_"]')).slice(0, 4);
    rows.forEach((row, ri) => {
      const btns = Array.from(row.querySelectorAll('button')).filter(b => String(b.className).includes('stepButton'));
      btns.forEach((b, bi) => { if (bi % (ri + 2) === 0) b.click(); });
    });
    return true;
  })()`);
  await seqCdp.eval(`document.querySelector('[data-mixer-toggle]')?.click(); true`);
  await sleep(300);

  const playBtnBox = await seqCdp.eval(`(() => {
    const btns = Array.from(document.querySelectorAll('button')).filter(b => b.offsetParent !== null);
    const play = btns.find(b => (b.textContent || '').trim() === '播放' || (b.title || '').match(/^(播放|Play)$/));
    if (!play) return null;
    const r = play.getBoundingClientRect();
    return { x: r.left + r.width/2, y: r.top + r.height/2 };
  })()`);
  if (playBtnBox) await seqCdp.clickPoint(playBtnBox.x, playBtnBox.y);
  await sleep(350);

  let seqMax = 0;
  for (let i = 0; i < 16; i++) {
    const vals = await seqCdp.eval(readMixerLevels);
    seqMax = Math.max(seqMax, ...vals, 0);
    if (i === 8) await seqCdp.shot('seq-mixer-playing.png');
    await sleep(50);
  }
  result.steps.seqMeterDuringPlayback = { maxLevel: +seqMax.toFixed(3) };
  await seqCdp.shot('seq-mixer-layout.png');
  if (playBtnBox) await seqCdp.clickPoint(playBtnBox.x, playBtnBox.y).catch(() => {});
  seqCdp.close();

  console.log('RESULT_JSON:' + JSON.stringify(result, null, 2));
} catch (err) {
  console.error('FAILED:', err);
  console.log('PARTIAL:' + JSON.stringify(result, null, 2));
} finally {
  try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
  process.exit(0);
}

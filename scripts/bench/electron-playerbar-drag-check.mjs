// Real Electron E2E for:
// 1) Online samples showing & controllable in the bottom PlayerBar (name, online badge, real waveform, seek, play/pause, persists across navigation, local takeover).
// 2) Native OS drag-to-DAW (webContents.startDrag) for local samples in ALL views (list, grid, waveform, detail waveform & button, multi-select) AND online cards + PlayerBar drag handle, with strict agreement gating.
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..', '..');
const testdata = path.resolve(root, '..', '.testdata');
const electronExe = path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe');
const userDataDir = path.join(testdata, `bench-playerbar-drag-${Date.now()}`);
const shotsDir = path.join(testdata, 'screens');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const prep = path.join(testdata, 'promo-prep-userdata');
// fresh userDataDir per run (no rmSync)
fs.cpSync(prep, userDataDir, { recursive: true });
fs.mkdirSync(shotsDir, { recursive: true });

const port = await new Promise((resolve) => {
  const srv = net.createServer();
  srv.listen(0, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => resolve(p)); });
});

const child = spawn(electronExe, ['.', `--user-data-dir=${userDataDir}`, '--no-sandbox', `--remote-debugging-port=${port}`], {
  cwd: root,
  env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined, NODE_ENV: 'production' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let mainLog = '';
child.stdout.on('data', (d) => { mainLog += d.toString(); });
child.stderr.on('data', (d) => { mainLog += d.toString(); });

function killTree(pid) { try { execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' }); } catch {} }

class CDP {
  constructor(url) {
    this.ws = new WebSocket(url); this.id = 0; this.pending = new Map(); this.errors = [];
    this.ready = new Promise(r => this.ws.addEventListener('open', r));
    this.ws.addEventListener('message', (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && this.pending.has(m.id)) { this.pending.get(m.id)(m.result || {}); this.pending.delete(m.id); return; }
      if (m.method === 'Runtime.exceptionThrown') this.errors.push(String(m.params.exceptionDetails?.exception?.description || '').slice(0, 200));
      if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') this.errors.push((m.params.args || []).map(a => a.value ?? a.description).join(' ').slice(0, 200));
    });
  }
  async send(method, params = {}, timeoutMs = 12000) {
    await this.ready;
    const id = ++this.id;
    const p = new Promise((resolve, reject) => {
      const timer = setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('CDP timeout: ' + method)); } }, timeoutMs);
      this.pending.set(id, (v) => { clearTimeout(timer); resolve(v); });
    });
    this.ws.send(JSON.stringify({ id, method, params }));
    return p;
  }
  async eval(expression) {
    const isDragStart = expression.includes('DragEvent') && expression.includes('dragstart');
    if (isDragStart) setTimeout(releaseOsDrag, 450);
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true }, isDragStart ? 9000 : 15000);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result?.value;
  }
  async waitFor(expr, timeoutMs = 15000, interval = 200) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) { try { if (await this.eval(expr)) return true; } catch {} await sleep(interval); }
    return false;
  }
  async shot(file) { const r = await this.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(file, Buffer.from(r.data, 'base64')); }
}


// Cancel/release Windows OLE modal drag sessions started by synthetic DragEvent (no physical mouse up).
function releaseOsDrag() {
  try {
    execFileSync('python', ['-c', 'import ctypes,time;u=ctypes.windll.user32;u.keybd_event(27,0,0,0);u.keybd_event(27,0,2,0);u.mouse_event(4,0,0,0,0);time.sleep(0.08);u.keybd_event(27,0,0,0);u.keybd_event(27,0,2,0)'], { stdio: 'ignore', timeout: 3000 });
  } catch {}
}

const countLog = (needle) => mainLog.split('\n').filter(l => l.includes(needle)).length;
const result = { steps: {} };

try {
  let page;
  for (let i = 0; i < 240; i++) {
    try { const l = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); page = l.find(t => t.type === 'page' && /index\.html/.test(t.url)); if (page) break; } catch {}
    await sleep(100);
  }
  const cdp = new CDP(page.webSocketDebuggerUrl);
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await cdp.waitFor(`document.querySelectorAll('[role="listitem"][data-motion-row]').length > 3`, 20000);
  await sleep(3000); // let loader fade

  // ---------- A. Local drag-to-DAW from ALL local views ----------
  const dragLocalTarget = async (targetJs, label) => {
    const before = countLog('[NativeDrag] startDrag(local)');
    const dispatched = await cdp.eval(`(() => {
      const el = (${targetJs});
      if (!el) return false;
      el.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, clientX: 420, clientY: 260 }));
      return true;
    })()`);
    if (!dispatched) return { label, dispatched: false, fired: false, lastLog: null };
    // Wait for main log line
    for (let i = 0; i < 25; i++) {
      if (countLog('[NativeDrag] startDrag(local)') > before) break;
      await sleep(120);
    }
    await sleep(200);
    const logs = mainLog.split('\n').filter(l => l.includes('[NativeDrag] startDrag(local)'));
    return { label, fired: countLog('[NativeDrag] startDrag(local)') > before, lastLog: logs[logs.length - 1]?.trim() || null };
  };

  const localDrags = [];
  // 1. List view
  localDrags.push(await dragLocalTarget(`document.querySelectorAll('[role="listitem"][data-motion-row]')[0]?.querySelector('button[aria-label]')`, 'list-row'));

  // 2. Multi-select (Ctrl+click two rows -> selected drag button)
  await cdp.eval(`(() => {
    const cards = Array.from(document.querySelectorAll('[role="listitem"][data-motion-row] button[aria-label^="播放采样"]'));
    (() => { let n = cards[0]; while (n && !(n.className && String(n.className).includes('card_'))) n = n.parentElement; (n || cards[0])?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true })); })();
    (() => { let n = cards[1]; while (n && !(n.className && String(n.className).includes('card_'))) n = n.parentElement; (n || cards[1])?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true })); })();
    return true;
  })()`);
  await sleep(400);
  localDrags.push(await dragLocalTarget(`Array.from(document.querySelectorAll('button[draggable="true"]')).find(b => b.querySelector('.anticon-desktop') || b.getAttribute('class')?.includes('ant-btn'))`, 'multi-select-toolbar'));

  // 3. Grid view
  await cdp.eval(`document.querySelector('[role="group"] button[aria-label="网格"]')?.click(); true`);
  await sleep(1200);
  localDrags.push(await dragLocalTarget(`Array.from(document.querySelectorAll('div[draggable="true"]')).filter(e => e.offsetParent !== null && e.getBoundingClientRect().left > 250).find(e => e.innerText && /BPM|\\d+\\.\\d/.test(e.innerText)) || document.querySelector('[class*="grid"] [draggable="true"]')`, 'grid-card'));

  // 4. Waveform view
  await cdp.eval(`document.querySelector('[role="group"] button[aria-label="波形"]')?.click(); true`);
  await sleep(1200);
  localDrags.push(await dragLocalTarget(`Array.from(document.querySelectorAll('div[draggable="true"]')).filter(e => e.offsetParent !== null && e.getBoundingClientRect().left > 250 && e.getBoundingClientRect().height < 120).slice(-1)[0]`, 'waveform-row'));

  // Back to list for detail panel test
  await cdp.eval(`document.querySelector('[role="group"] button[aria-label="列表"]')?.click(); true`);
  await sleep(800);
  // Deselect multi-select via Escape or clicking unselected area
  await cdp.eval(`document.body.click(); true`);

  // 5 & 6. Detail panel waveform & drag button
  await cdp.eval(`(() => {
    const r = document.querySelectorAll('[role="listitem"][data-motion-row]')[0]?.querySelector('button[aria-label^="播放采样"]');
    const rect = r?.getBoundingClientRect();
    r?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: rect?.left || 400, clientY: rect?.top || 250 }));
    return true;
  })()`);
  await sleep(600);
  await cdp.eval(`Array.from(document.querySelectorAll('div, button, span')).filter(e => (e.textContent || '').trim() === '查看详情').slice(-1)[0]?.click(); true`);
  await sleep(1200);
  localDrags.push(await dragLocalTarget(`document.querySelector('[class*="waveformWrap"]')`, 'detail-waveform'));
  await sleep(1000);
  releaseOsDrag();
  await sleep(200);
  await cdp.eval(`(() => {
    const r = document.querySelectorAll('[role="listitem"][data-motion-row]')[0]?.querySelector('button[aria-label^="播放采样"]');
    const rect = r?.getBoundingClientRect();
    r?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: rect?.left || 400, clientY: rect?.top || 250 }));
    return true;
  })()`);
  await sleep(600);
  await cdp.eval(`Array.from(document.querySelectorAll('div, button, span')).filter(e => (e.textContent || '').trim() === '查看详情').slice(-1)[0]?.click(); true`);
  await sleep(1200);
  localDrags.push(await dragLocalTarget(`Array.from(document.querySelectorAll('button')).find(b => (b.textContent || '').includes('拖到 DAW'))`, 'detail-drag-button'));

  // Close detail panel & clear selection via Ctrl-click on selected rows
  await cdp.eval(`document.querySelectorAll('button .anticon-close')?.[0]?.closest('button')?.click(); true`);
  result.steps.localNativeDrags = { items: localDrags, allFired: localDrags.every(x => x.fired), multiCount2Seen: localDrags.some(x => x.label === 'multi-select-toolbar' && x.lastLog?.includes('count=2')), noLocalDragErrors: !mainLog.includes('Native sample drag failed') };

  // ---------- B. Online agreement gate for drag preparation ----------
  const deniedDragBeforeConsent = await cdp.eval(`window.electronAPI.invoke('online:prepareDrag', { url: 'splice-direct://asset/abcdef123456', fileName: 'x.wav' })`);
  result.steps.onlineDragGateBeforeConsent = { success: deniedDragBeforeConsent?.success, code: deniedDragBeforeConsent?.code };

  // Enter online samples & accept agreement via real UI
  await cdp.eval(`document.querySelector('[aria-label="在线采样"], [aria-label="Online Samples"]')?.click(); true`);
  await sleep(1000);
  await cdp.eval(`document.querySelector('[data-splice-lock] button')?.click(); true`);
  await cdp.waitFor(`!!document.querySelector('[data-agreement-accept]')`, 5000);
  await sleep(400);
  await cdp.eval(`Array.from(document.querySelectorAll('input[type="checkbox"]')).find(c => c.offsetParent !== null)?.click(); true`);
  await sleep(200);
  await cdp.eval(`document.querySelector('[data-agreement-accept]')?.click(); true`);
  await cdp.waitFor(`!document.querySelector('[data-agreement-accept]')`, 6000);
  await cdp.waitFor(`document.querySelectorAll('[data-sample-card]').length > 0`, 20000);
  await sleep(1000);

  // ---------- C. Online playback in bottom PlayerBar ----------
  const cardInfo = await cdp.eval(`(() => {
    const c = document.querySelectorAll('[data-sample-card]')[1] || document.querySelector('[data-sample-card]');
    c.querySelector('[data-preview-btn]')?.click();
    return (c.querySelector('[class*="sampleName"]')?.textContent || c.innerText.split('\\n')[0] || '').trim();
  })()`);
  const playerShown = await cdp.waitFor(`document.querySelector('[data-player-track-name="online"]') && document.querySelector('[data-player-song-name]')?.textContent?.length > 0`, 10000);
  await sleep(2000);
  const onlinePlayerState = await cdp.eval(`(() => {
    const pb = document.querySelector('[class*="playerBar"]');
    const name = pb.querySelector('[data-player-song-name]')?.textContent?.trim() || '';
    const tag = pb.querySelector('[class*="onlineTag"]')?.textContent?.trim() || '';
    const playBtn = pb.querySelector('[class*="playBtn"]');
    const isPauseIcon = playBtn?.getAttribute('aria-pressed') === 'true';
    const slider = pb.querySelector('[role="slider"]');
    const valNow = Number(slider?.getAttribute('aria-valuenow') || 0);
    const prevBtn = pb.querySelector('button[aria-label]');
    const disabledButtons = Array.from(pb.querySelectorAll('button:disabled')).length;
    const canvas = pb.querySelector('canvas');
    let nonZeroPixels = 0;
    if (canvas) {
      const ctx = canvas.getContext('2d');
      const d = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      for (let i = 3; i < d.length; i += 4) if (d[i] > 0) nonZeroPixels++;
    }
    return { name, tag, isPauseIcon, currentTime: valNow, disabledButtons, nonZeroPixels };
  })()`);

  // Progress advances over 1.2s
  await sleep(1200);
  const currentTimeLater = await cdp.eval(`Number(document.querySelector('[class*="playerBar"] [role="slider"]')?.getAttribute('aria-valuenow') || 0)`);
  await cdp.shot(path.join(shotsDir, 'online-in-playerbar-on-onlinepage.png'));

  // Pause via PlayerBar button -> card pauses; resume via PlayerBar -> card resumes
  await cdp.eval(`document.querySelector('[class*="playerBar"] [class*="playBtn"]')?.click(); true`);
  await sleep(400);
  const afterPause = await cdp.eval(`({ playerIconPause: document.querySelector('[class*="playerBar"] [class*="playBtn"]')?.getAttribute('aria-pressed') === 'true', cardPlayingCount: document.querySelectorAll('[data-sample-card][data-playing="true"]').length })`);
  await cdp.eval(`document.querySelector('[class*="playerBar"] [class*="playBtn"]')?.click(); true`);
  await sleep(400);
  const afterResume = await cdp.eval(`({ playerIconPause: !!document.querySelector('[class*="playerBar"] [class*="playBtn"] .anticon-pause') })`);

  // Seek via PlayerBar canvas click at 60%
  const beforeSeekTime = await cdp.eval(`Number(document.querySelector('[class*="playerBar"] [role="slider"]')?.getAttribute('aria-valuenow') || 0)`);
  await cdp.eval(`(() => {
    const canvas = document.querySelector('[class*="playerBar"] canvas');
    const r = canvas.getBoundingClientRect();
    canvas.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: r.left + r.width * 0.6, clientY: r.top + r.height / 2 }));
    return true;
  })()`);
  await sleep(500);
  const afterSeekTime = await cdp.eval(`Number(document.querySelector('[class*="playerBar"] [role="slider"]')?.getAttribute('aria-valuenow') || 0)`);

  // Navigate to local library via sidebar tree node -> online track keeps playing in PlayerBar
  await cdp.eval(`Array.from(document.querySelectorAll('[role="treeitem"]')).find(t => (t.innerText || '').trim().startsWith('Bass'))?.querySelector('[class*="node"]')?.click(); true`);
  await sleep(1500);
  const afterNavigate = await cdp.eval(`(() => {
    const pb = document.querySelector('[class*="playerBar"]');
    return {
      mode: pb.querySelector('[data-player-track-name]')?.getAttribute('data-player-track-name'),
      name: pb.querySelector('[data-player-song-name]')?.textContent?.trim(),
      stillPlaying: pb.querySelector('[class*="playBtn"]')?.getAttribute('aria-pressed') === 'true',
      currentTime: Number(pb.querySelector('[role="slider"]')?.getAttribute('aria-valuenow') || 0),
    };
  })()`);
  await cdp.shot(path.join(shotsDir, 'online-continues-in-playerbar-library.png'));

  result.steps.onlinePlayerBar = {
    expectedCardName: cardInfo,
    playerShown,
    ...onlinePlayerState,
    progressAdvances: currentTimeLater > onlinePlayerState.currentTime,
    afterPause, afterResume,
    seekWorked: afterSeekTime > beforeSeekTime + 0.2,
    beforeSeekTime, afterSeekTime,
    afterNavigateKeepsPlaying: afterNavigate.mode === 'online' && afterNavigate.stillPlaying,
    afterNavigate,
  };

  // Local playback takes over (online stops, local shows in PlayerBar)
  await cdp.eval(`document.querySelectorAll('[role="listitem"][data-motion-row]')[0]?.querySelector('button[aria-label^="播放采样"]')?.click(); true`);
  await sleep(1200);
  result.steps.localTakeover = await cdp.eval(`(() => {
    const pb = document.querySelector('[class*="playerBar"]');
    return { mode: pb.querySelector('[data-player-track-name]')?.getAttribute('data-player-track-name'), name: pb.querySelector('[data-player-song-name]')?.textContent?.trim(), onlineTagPresent: !!pb.querySelector('[class*="onlineTag"]') };
  })()`);

  // ---------- D. Online card native drag into DAW (token-prepped WAV) ----------
  await cdp.eval(`document.querySelector('[aria-label="在线采样"], [aria-label="Online Samples"]')?.click(); true`);
  await sleep(1500);
  const dragReady = await cdp.waitFor(`document.querySelectorAll('[data-sample-card][data-drag-ready="true"]').length > 0`, 25000, 300);
  const readyCardInfo = await cdp.eval(`(() => {
    const card = document.querySelector('[data-sample-card][data-drag-ready="true"]') || document.querySelector('[data-sample-card]');
    if (!card) return null;
    return { onlineId: card.getAttribute('data-online-id'), dragReady: card.getAttribute('data-drag-ready'), name: (card.querySelector('[class*="sampleName"]')?.textContent || '').trim() };
  })()`);
  const beforeOnlineDrags = countLog('[NativeDrag] startDrag(online-prepared)');
  await cdp.eval(`(() => {
    const card = document.querySelector('[data-sample-card][data-drag-ready="true"]') || document.querySelector('[data-sample-card]');
    const target = card.querySelector('[class*="sampleName"]') || card;
    target.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, clientX: 500, clientY: 300 }));
    return true;
  })()`);
  for (let i = 0; i < 20; i++) {
    if (countLog('[NativeDrag] startDrag(online-prepared)') > beforeOnlineDrags) break;
    await sleep(150);
  }
  const onlineDragLines = mainLog.split('\n').filter(l => l.includes('[NativeDrag] startDrag(online-prepared)'));
  const lastOnlineDragFile = onlineDragLines.length ? onlineDragLines[onlineDragLines.length - 1].split('file=')[1]?.trim() : null;
  let onlineWavInfo = null;
  if (lastOnlineDragFile && fs.existsSync(lastOnlineDragFile)) {
    const b = fs.readFileSync(lastOnlineDragFile);
    if (b.toString('ascii', 0, 4) === 'RIFF') {
      const ch = b.readUInt16LE(22);
      onlineWavInfo = { isWav: true, bits: b.readUInt16LE(34), channels: ch, durationSec: Number(((b.length - 44) / (ch * 2) / b.readUInt32LE(24)).toFixed(2)), bytes: b.length, exists: true };
    } else {
      onlineWavInfo = { isWav: false, bytes: b.length, exists: true };
    }
  }

  // Invalid token test
  const beforeInvalid = countLog('[NativeDrag] startDrag(online-prepared)');
  await cdp.eval(`window.electronAPI.send('drag:start-prepared', { token: '${'f'.repeat(32)}' }); true`);
  await sleep(600);
  const invalidTokenStayedSame = countLog('[NativeDrag] startDrag(online-prepared)') === beforeInvalid;

  // Play an online sample then drag from PlayerBar handle too
  await cdp.eval(`document.querySelectorAll('[data-sample-card]')[0]?.querySelector('[data-preview-btn]')?.click(); true`);
  await sleep(2500); // allow prepareOnlineDrag kicked by play to resolve
  const beforePbDrag = countLog('[NativeDrag] startDrag(online-prepared)');
  await cdp.eval(`document.querySelector('[data-player-drag-handle]')?.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true })); true`);
  for (let i = 0; i < 20; i++) {
    if (countLog('[NativeDrag] startDrag(online-prepared)') > beforePbDrag) break;
    await sleep(150);
  }

  result.steps.onlineNativeDrags = {
    dragReadyDetected: dragReady,
    readyCard: readyCardInfo ? { onlineId: readyCardInfo.onlineId, dragReady: readyCardInfo.dragReady, name: readyCardInfo.name } : null,
    cardDragTriggeredStartDrag: countLog('[NativeDrag] startDrag(online-prepared)') > beforeOnlineDrags,
    file: lastOnlineDragFile,
    onlineWavInfo,
    invalidTokenBlocked: invalidTokenStayedSame,
    playerBarDragHandleTriggered: countLog('[NativeDrag] startDrag(online-prepared)') > beforePbDrag,
    noOnlineDragErrors: !mainLog.includes('Online prepared drag failed'),
  };
  result.rendererErrors = cdp.errors.slice(0, 10);
  console.log(JSON.stringify(result, null, 2));
} catch (e) {
  console.error('E2E ERROR:', e?.stack || e);
  console.error('MAIN LOG TAIL:', mainLog.slice(-2500));
  console.log(JSON.stringify(result, null, 2));
} finally {
  killTree(child.pid);
}
process.exit(0);

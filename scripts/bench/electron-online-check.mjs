// End-to-end verification of the Splice online channel:
// agreement gate (UI + backend), search, waveform, preview, debounce search, download.
// Usage: node scripts/bench/electron-online-check.mjs [--label name]
import { spawn, execFileSync } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..', '..');
const testdata = path.resolve(root, '..', '.testdata');
const electronExe = path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe');
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : fallback;
};
const label = arg('label', `online-${Date.now()}`);
const userDataDir = path.resolve(arg('user-data-dir', path.join(testdata, `bench-${label}`)));
const shotsDir = path.join(testdata, 'screens');
const port = await new Promise((resolve) => {
  const srv = net.createServer();
  srv.listen(0, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => resolve(p)); });
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

fs.rmSync(userDataDir, { recursive: true, force: true });
fs.mkdirSync(userDataDir, { recursive: true });
fs.mkdirSync(shotsDir, { recursive: true });
fs.writeFileSync(path.join(userDataDir, 'python-setup-status.json'), JSON.stringify({ pythonChecked: true, pythonAvailable: true, dependenciesInstalled: true }));

function killTree(pid) {
  try { execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
}

async function fetchTarget() {
  for (let i = 0; i < 240; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      const list = await res.json();
      const page = list.find((t) => t.type === 'page' && /index\.html|localhost/.test(t.url));
      if (page?.webSocketDebuggerUrl) return page;
    } catch {}
    await sleep(50);
  }
  throw new Error('CDP target did not appear');
}

class CDP {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.id = 0; this.pending = new Map(); this.events = [];
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', () => resolve());
      this.ws.addEventListener('error', () => reject(new Error('CDP socket error')));
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id); this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message)); else resolve(msg.result);
        return;
      }
      if (msg.method === 'Runtime.exceptionThrown') {
        const d = msg.params?.exceptionDetails;
        this.events.push('EXC: ' + String(d?.exception?.description || d?.text || '').slice(0, 300));
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
        this.events.push('ERR: ' + (msg.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 300));
      }
    });
  }
  async send(method, params = {}) {
    await this.ready;
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression, awaitPromise = true) {
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const res = await this.send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true, userGesture: true });
        if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
        return res.result?.value;
      } catch (e) {
        if (/context was destroyed|Cannot find context|Target closed/i.test(String(e.message)) && attempt < 3) { await sleep(300); continue; }
        throw e;
      }
    }
  }
  async waitFor(expression, timeoutMs = 15000, interval = 200) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      try { const v = await this.eval(expression); if (v) return v; } catch {}
      await sleep(interval);
    }
    return null;
  }
  async shot(file) {
    const res = await this.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(file, Buffer.from(res.data, 'base64'));
    return file;
  }
  close() { try { this.ws.close(); } catch {} }
}

const t0 = performance.now();
const child = spawn(electronExe, ['.', `--user-data-dir=${userDataDir}`, '--no-sandbox', `--remote-debugging-port=${port}`], {
  cwd: root,
  env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined, NODE_ENV: 'production' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let logText = '';
const keepLog = (d) => { logText += d.toString(); if (logText.length > 20000) logText = logText.slice(-12000); };
child.stdout.on('data', keepLog); child.stderr.on('data', keepLog);

const result = { label, steps: {}, screenshots: [], rendererErrors: [] };
try {
  const page = await fetchTarget();
  const cdp = new CDP(page.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }).catch(() => {});
  await cdp.waitFor(`document.readyState === 'complete' && !!window.electronAPI`, 10000);

  await cdp.waitFor(`document.readyState === 'complete' && !!window.electronAPI`, 12000);
  await sleep(1500);

  // Walk through real onboarding flow (Get Started -> Next -> Finish)
  for (let step = 0; step < 7; step++) {
    const clicked = await cdp.eval(`(() => {
      const buttons = Array.from(document.querySelectorAll('button')).filter(b => b.offsetParent !== null);
      const b = buttons.reverse().find(x => /^(Get Started|Next|Start Using|Finish|Complete|Done|开始|开始使用|下一步|完成)$/.test((x.textContent || '').trim()));
      if (!b) return false;
      b.click();
      return (b.textContent || '').trim();
    })()`);
    await sleep(450);
    if (!clicked) break;
  }

  // Enable online samples via the real Settings switch
  await cdp.eval(`(() => {
    const b = Array.from(document.querySelectorAll('button')).find(x => /^(设置|Settings)$/.test(x.getAttribute('aria-label') || x.title || ''));
    b?.click();
    return !!b;
  })()`);
  await sleep(700);
  const toggled = await cdp.eval(`(() => {
    const sw = Array.from(document.querySelectorAll('.ant-switch, [role="switch"]')).find(s => /^(在线采样浏览|Online Sample Browsing)$/.test((s.parentElement?.innerText || '').trim()));
    if (!sw) return false;
    if (sw.getAttribute('aria-checked') !== 'true') sw.click();
    return true;
  })()`);
  await sleep(400);
  await cdp.eval(`document.querySelector('.ant-modal-close')?.click(); true`);
  await sleep(500);
  result.steps.init = { settingsSwitchToggled: toggled };

  // ---------- 1. Backend gate before consent ----------
  const status0 = await cdp.eval(`window.electronAPI.invoke('online:channelAgreementStatus', { channel: 'splice' })`);
  const deniedSearch = await cdp.eval(`window.electronAPI.invoke('online:search', { source: 'splice', query: 'lofi', page: 1 })`);
  const deniedPreview = await cdp.eval(`window.electronAPI.invoke('online:cachePreview', { url: 'https://splice.mahui.site/api/audio/abc', source: 'splice' })`);
  const deniedWave = await cdp.eval(`window.electronAPI.invoke('online:spliceWaveform', { url: 'https://splice.mahui.site/api/waveform/abc' })`);
  const deniedDownload = await cdp.eval(`window.electronAPI.invoke('online:download', { url: 'https://splice.mahui.site/api/download/abc', fileName: 'x.mp3', source: 'splice' })`);
  result.steps.beforeConsent = {
    status: status0?.data ?? status0,
    search: { success: deniedSearch?.success, code: deniedSearch?.code, error: deniedSearch?.error },
    preview: { success: deniedPreview?.success, code: deniedPreview?.code },
    waveform: { success: deniedWave?.success, code: deniedWave?.code },
    download: { success: deniedDownload?.success, code: deniedDownload?.code },
  };

  // ---------- 2. Open online browser (locked panel) ----------
  const opened = await cdp.eval(`(() => {
    const byAria = document.querySelector('[aria-label="在线采样"], [aria-label="Online Samples"], [aria-label="Online Sample Browsing"]')
      || Array.from(document.querySelectorAll('[aria-label]')).find(e => /在线采样|Online Sample/i.test(e.getAttribute('aria-label') || ''));
    if (byAria) { byAria.click(); return 'aria:' + byAria.getAttribute('aria-label'); }
    const candidates = Array.from(document.querySelectorAll('button, [role="button"]'));
    const el = candidates.find(e => /在线采样/.test(e.textContent || ''));
    if (el) { el.click(); return 'text'; }
    return false;
  })()`);
  const lockShown = await cdp.waitFor(`!!document.querySelector('[data-splice-lock]')`, 8000);
  result.steps.lockPanel = { sidebarClick: opened, lockShown: !!lockShown };
  if (lockShown) result.screenshots.push(await cdp.shot(path.join(shotsDir, `${label}-locked.png`)));

  // ---------- 3. Agreement modal: locked accept → tick → accept ----------
  const ctaClicked = await cdp.eval(`(() => { const b = document.querySelector('[data-splice-lock] button'); if (!b) return false; b.click(); return true; })()`);
  const modalShown = await cdp.waitFor(`!!document.querySelector('[data-agreement-accept]')`, 5000);
  await sleep(650);
  if (modalShown) result.screenshots.push(await cdp.shot(path.join(shotsDir, `${label}-agreement.png`)));
  const acceptStateBefore = await cdp.eval(`document.querySelector('[data-agreement-accept]')?.getAttribute('data-agreement-accept')`);
  await cdp.eval(`document.querySelector('[data-agreement-accept]')?.click(); true`);
  await sleep(450);
  const modalStillOpenWithoutCheck = await cdp.eval(`!!document.querySelector('[data-agreement-accept]')`);
  const invalidHint = await cdp.eval(`!!document.querySelector('[role="alert"]')`);
  await cdp.eval(`document.querySelector('[role="dialog"] input[type="checkbox"]')?.click(); true`);
  await sleep(200);
  const acceptStateAfter = await cdp.eval(`document.querySelector('[data-agreement-accept]')?.getAttribute('data-agreement-accept')`);
  await cdp.eval(`document.querySelector('[data-agreement-accept]')?.click(); true`);
  const modalClosed = await cdp.waitFor(`!document.querySelector('[data-agreement-accept]')`, 6000);
  await sleep(400);
  const statusAfter = await cdp.eval(`window.electronAPI.invoke('online:channelAgreementStatus', { channel: 'splice' })`);
  result.steps.agreement = {
    ctaClicked, modalShown: !!modalShown,
    acceptLockedBeforeCheck: acceptStateBefore === 'locked',
    stayedOpenWithoutCheck: modalStillOpenWithoutCheck,
    invalidHintShown: invalidHint,
    acceptReadyAfterCheck: acceptStateAfter === 'ready',
    modalClosedAfterAccept: !!modalClosed,
    persistedStatus: statusAfter?.data ?? statusAfter,
    consentFileExists: fs.existsSync(path.join(userDataDir, 'channel-agreements.json')),
  };

  // ---------- 4. Auto search + results metadata + waveform ----------
  const cardsLoaded = await cdp.waitFor(`document.querySelectorAll('[data-sample-card]').length > 0`, 90000);
  await sleep(1200);
  const cardsInfo = await cdp.eval(`(() => {
    const cards = Array.from(document.querySelectorAll('[data-sample-card]'));
    return {
      count: cards.length,
      lockGone: !document.querySelector('[data-splice-lock]'),
      firstThree: cards.slice(0, 3).map(c => (c.innerText || '').replace(/\\s+/g, ' ').slice(0, 110)),
      pills: cards.slice(0, 5).map(c => c.querySelectorAll('[class*="pill"]').length),
      waveBars: document.querySelectorAll('[data-sample-card] [data-wave-bar]').length,
      wavePlaceholders: document.querySelectorAll('[data-sample-card] [class*="waveformPlaceholder"]').length,
    };
  })()`);
  result.steps.results = { cardsLoaded: !!cardsLoaded, ...cardsInfo };
  result.screenshots.push(await cdp.shot(path.join(shotsDir, `${label}-results.png`)));

  // ---------- 5. Preview playback (fade-in + playing state) ----------
  const previewClicked = await cdp.eval(`(() => { const cards = Array.from(document.querySelectorAll('[data-sample-card]')); const target = cards[1] || cards[0]; const b = target?.querySelector('[data-preview-btn]'); if (!b) return false; b.click(); return true; })()`);
  const playing = await cdp.waitFor(`!!document.querySelector('[data-sample-card][data-playing="true"]')`, 15000);
  await sleep(700);
  const playingInfo = await cdp.eval(`(() => { const c = document.querySelector('[data-sample-card][data-playing="true"]'); return c ? { text: (c.innerText||'').replace(/\\s+/g,' ').slice(0,120), progressBars: c.querySelectorAll('[class*="progressFill"]').length, litBars: c.querySelectorAll('[class*="waveBarLit"]').length } : null; })()`);
  result.screenshots.push(await cdp.shot(path.join(shotsDir, `${label}-playing.png`)));
  await cdp.eval(`document.querySelector('[data-sample-card] [data-preview-btn]')?.click(); true`);
  const stopped = await cdp.waitFor(`!document.querySelector('[data-sample-card][data-playing="true"]')`, 6000);
  result.steps.preview = { previewClicked, playing: !!playing, playingInfo, stoppedAfterSecondClick: !!stopped };

  // ---------- 6. Debounced search via typing ----------
  const searchFirstBefore = await cdp.eval(`(document.querySelector('[data-sample-card] .sampleName, [data-sample-card] [class*="sampleName"]')?.textContent || '').trim()`);
  await cdp.eval(`(() => {
    const input = document.querySelector('input[data-online-search]') || document.querySelector('.ant-input');
    if (!input) return false;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, 'amen break');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  const searchChanged = await cdp.waitFor(`(() => {
    const first = document.querySelector('[data-sample-card] [class*="sampleName"]')?.textContent?.trim() || '';
    return (first && first !== ${JSON.stringify(searchFirstBefore)}) ? first : '';
  })()`, 20000, 300);
  await sleep(900);
  const searchAfter = await cdp.eval(`(() => {
    const cards = Array.from(document.querySelectorAll('[data-sample-card]'));
    return { count: cards.length, first: cards[0]?.innerText?.replace(/\\s+/g, ' ').slice(0, 120), info: (document.querySelector('[class*="resultInfo"]')?.innerText || '').trim() };
  })()`);
  result.steps.search = { typed: 'amen break', firstBefore: searchFirstBefore, firstAfter: searchAfter.first, count: searchAfter.count, info: searchAfter.info, changed: !!searchChanged && searchAfter.first !== searchFirstBefore };

  // ---------- 7. Download into watched folder + rescan ----------
  const dlDir = path.join(testdata, `online-dl-${label}`);
  fs.rmSync(dlDir, { recursive: true, force: true });
  fs.mkdirSync(dlDir, { recursive: true });
  await cdp.eval(`window.electronAPI.invoke('folders:add', { path: ${JSON.stringify(dlDir)} })`);
  const dlClicked = await cdp.eval(`(() => { const b = document.querySelector('[data-sample-card] [data-download-btn]'); if (!b) return false; b.click(); return true; })()`);
  let downloaded = [];
  for (let i = 0; i < 80; i++) {
    downloaded = fs.readdirSync(dlDir).filter((f) => /\.mp3$/i.test(f));
    if (downloaded.length > 0) break;
    await sleep(250);
  }
  await sleep(1200);
  const libraryTotal = await cdp.eval(`window.electronAPI.invoke('samples:getPaginated', { offset: 0, limit: 1 }).then(r => r?.data?.total ?? null)`);
  result.steps.download = {
    clicked: dlClicked,
    files: downloaded.map((f) => ({ name: f, bytes: fs.statSync(path.join(dlDir, f)).size })),
    libraryTotalAfterRescan: libraryTotal,
  };

  // ---------- 8. Revoke agreement -> backend blocks again + UI locks again ----------
  await cdp.eval(`window.electronAPI.invoke('online:channelAgreementRevoke', { channel: 'splice' })`);
  await sleep(400);
  // Trigger status refresh by remounting / switching tab (FreeSound then Splice)
  await cdp.eval(`(() => {
    const tabs = Array.from(document.querySelectorAll('[role="tab"]'));
    const fsTab = tabs.find(t => /FreeSound/i.test(t.textContent || ''));
    if (fsTab) { fsTab.click(); setTimeout(() => {
      const sTab = Array.from(document.querySelectorAll('[role="tab"]')).find(t => /Splice/i.test(t.textContent || ''));
      sTab?.click();
    }, 250); }
    return true;
  })()`);
  const lockedAgain = await cdp.waitFor(`!!document.querySelector('[data-splice-lock]')`, 8000);
  const deniedAfterRevoke = await cdp.eval(`window.electronAPI.invoke('online:search', { source: 'splice', query: 'lofi', page: 1 })`);
  result.steps.revoke = {
    lockedAgain: !!lockedAgain,
    searchSuccessAfterRevoke: deniedAfterRevoke?.success,
    codeAfterRevoke: deniedAfterRevoke?.code,
  };

  result.rendererErrors = cdp.events.slice(0, 15);
  cdp.close();
} catch (e) {
  result.error = String(e?.stack ?? e);
} finally {
  killTree(child.pid);
}
result.wallMs = Math.round(performance.now() - t0);
result.logTail = logText.split(/\r?\n/).filter((l) => /Splice|Sidecar|Error/i.test(l)).slice(-8);
console.log(JSON.stringify(result, null, 2));
process.exit(0);

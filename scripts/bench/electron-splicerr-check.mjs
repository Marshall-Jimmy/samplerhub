// End-to-end verification of the Splicerr native direct Splice channel:
// strict agreement gate (incl. splice-direct:// URLs without source), descramble preview,
// S3 gzip waveforms, 8 sorts, key filter, tag chips, autocomplete, search, 16-bit WAV export.
// Usage: node scripts/bench/electron-splicerr-check.mjs [--label name]
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..', '..');
const testdata = path.resolve(root, '..', '.testdata');
const electronExe = path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe');
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : fallback;
};
const label = arg('label', `splicerr-${Date.now()}`);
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
function walkFiles(dir) {
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walkFiles(p));
    else out.push(p);
  }
  return out;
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
  async waitFor(expression, timeoutMs = 15000, interval = 150) {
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
const keepLog = (d) => { logText += d.toString(); if (logText.length > 30000) logText = logText.slice(-16000); };
child.stdout.on('data', keepLog); child.stderr.on('data', keepLog);

const result = { label, steps: {}, screenshots: [], rendererErrors: [] };
try {
  const page = await fetchTarget();
  const cdp = new CDP(page.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }).catch(() => {});
  await cdp.waitFor(`document.readyState === 'complete' && !!window.electronAPI`, 12000);
  await sleep(1400);

  // ---------- 1. Backend gate before consent (incl. bypass attempts without source) ----------
  const status0 = await cdp.eval(`window.electronAPI.invoke('online:channelAgreementStatus', { channel: 'splice' })`);
  const deniedSearch = await cdp.eval(`window.electronAPI.invoke('online:search', { source: 'splice', query: 'lofi', page: 1 })`);
  const deniedPreview = await cdp.eval(`window.electronAPI.invoke('online:cachePreview', { url: 'splice-direct://asset/abcdef1234567890' })`);
  const deniedWave = await cdp.eval(`window.electronAPI.invoke('online:spliceWaveform', { url: 'splice-direct://waveform/abcdef1234567890' })`);
  const deniedDownload = await cdp.eval(`window.electronAPI.invoke('online:download', { url: 'splice-direct://asset/abcdef1234567890', fileName: 'x.wav' })`);
  const deniedAuto = await cdp.eval(`window.electronAPI.invoke('online:spliceAutocomplete', { term: 'lofi' })`);
  result.steps.beforeConsent = {
    version: (status0?.data ?? status0)?.currentVersion,
    search: { success: deniedSearch?.success, code: deniedSearch?.code },
    previewDirectUrlNoSource: { success: deniedPreview?.success, code: deniedPreview?.code },
    downloadDirectUrlNoSource: { success: deniedDownload?.success, code: deniedDownload?.code },
    waveform: { success: deniedWave?.success, code: deniedWave?.code },
    autocomplete: { success: deniedAuto?.success, code: deniedAuto?.code },
  };

  // ---------- 2. Real onboarding + settings switch + lock panel ----------
  for (let step = 0; step < 7; step++) {
    const clicked = await cdp.eval(`(() => {
      const buttons = Array.from(document.querySelectorAll('button')).filter(b => b.offsetParent !== null);
      const b = buttons.reverse().find(x => /^(Get Started|Next|Start Using|Finish|Complete|Done|开始|开始使用|下一步|完成)$/.test((x.textContent || '').trim()));
      if (!b) return false;
      b.click();
      return (b.textContent || '').trim();
    })()`);
    await sleep(380);
    if (!clicked) break;
  }
  await cdp.eval(`(() => {
    const b = Array.from(document.querySelectorAll('button')).find(x => /^(设置|Settings)$/.test(x.getAttribute('aria-label') || x.title || ''));
    b?.click();
    return true;
  })()`);
  await sleep(600);
  await cdp.eval(`(() => {
    const sw = Array.from(document.querySelectorAll('.ant-switch, [role="switch"]')).find(s => /^(在线采样浏览|Online Sample Browsing)$/.test((s.parentElement?.innerText || '').trim()));
    if (sw && sw.getAttribute('aria-checked') !== 'true') sw.click();
    return true;
  })()`);
  await sleep(300);
  await cdp.eval(`document.querySelector('[data-settings-close]')?.click(); document.querySelector('.ant-modal-close')?.click(); true`);
  await sleep(350);
  const opened = await cdp.eval(`document.querySelector('[aria-label="在线采样"], [aria-label="Online Samples"]')?.click(); true`);
  const lockShown = await cdp.waitFor(`!!document.querySelector('[data-splice-lock]')`, 8000);
  result.steps.lockPanel = { opened, lockShown: !!lockShown };
  if (lockShown) result.screenshots.push(await cdp.shot(path.join(shotsDir, `${label}-locked.png`)));

  // ---------- 3. Agreement modal (v2) ----------
  await cdp.eval(`document.querySelector('[data-splice-lock] button')?.click(); true`);
  const modalShown = await cdp.waitFor(`!!document.querySelector('[data-agreement-accept]')`, 5000);
  await sleep(600);
  if (modalShown) result.screenshots.push(await cdp.shot(path.join(shotsDir, `${label}-agreement.png`)));
  const modalText = await cdp.eval(`document.querySelector('[data-agreement-accept]')?.closest('[role="dialog"], body')?.innerText || document.body.innerText`);
  await cdp.eval(`document.querySelector('[data-agreement-accept]')?.click(); true`);
  await sleep(200);
  const stayedOpenWithoutCheck = await cdp.eval(`!!document.querySelector('[data-agreement-accept]')`);
  await cdp.eval(`(() => { const cb = Array.from(document.querySelectorAll('input[type="checkbox"]')).find(c => c.offsetParent !== null); cb?.click(); return !!cb; })()`);
  await sleep(150);
  const acceptStateAfter = await cdp.eval(`document.querySelector('[data-agreement-accept]')?.getAttribute('data-agreement-accept')`);
  await cdp.eval(`document.querySelector('[data-agreement-accept]')?.click(); true`);
  const modalClosed = await cdp.waitFor(`!document.querySelector('[data-agreement-accept]')`, 6000);
  const statusAfter = await cdp.eval(`window.electronAPI.invoke('online:channelAgreementStatus', { channel: 'splice' })`);
  result.steps.agreement = {
    modalShown: !!modalShown,
    mentionsSplicerrDirect: modalText.includes('surfaces-graphql.splice.com'),
    stayedOpenWithoutCheck: !!stayedOpenWithoutCheck,
    acceptReadyAfterCheck: acceptStateAfter === 'ready',
    modalClosedAfterAccept: !!modalClosed,
    persisted: (statusAfter?.data ?? statusAfter)?.accepted,
  };

  // ---------- 4. Direct search speed + filter controls + tag chips + waveforms ----------
  const searchT0 = performance.now();
  const cardsLoaded = await cdp.waitFor(`document.querySelectorAll('[data-sample-card]').length > 0`, 25000, 100);
  result.steps.results = { cardsLoaded: !!cardsLoaded, firstSearchWallMs: Math.round(performance.now() - searchT0) };
  const waveLoaded = await cdp.waitFor(`document.querySelectorAll('[data-wave-bar]').length >= 40`, 20000, 250);
  await sleep(1200);
  const info = await cdp.eval(`(() => {
    const cards = Array.from(document.querySelectorAll('[data-sample-card]'));
    const sortSel = document.querySelector('select[aria-label="sort"]');
    const keySel = document.querySelector('[data-key-select]');
    return {
      count: cards.length,
      sortOptions: sortSel ? Array.from(sortSel.options).map(o => o.value) : [],
      keyOptionCount: keySel ? keySel.querySelectorAll('option').length : 0,
      tagChips: document.querySelectorAll('[data-tag-chip]').length,
      waveBars: document.querySelectorAll('[data-wave-bar]').length,
      placeholders: document.querySelectorAll('[class*="waveformPlaceholder"]').length,
      firstCard: cards[0]?.innerText?.replace(/\\s+/g, ' ').slice(0, 140),
      resultInfo: document.querySelector('[class*="resultInfo"]')?.innerText,
    };
  })()`);
  result.steps.results = { ...result.steps.results, waveformsLoaded: !!waveLoaded, ...info };
  result.screenshots.push(await cdp.shot(path.join(shotsDir, `${label}-results.png`)));

  // ---------- 5. Sort + order toggle + tag filter chip click ----------
  await cdp.eval(`(() => {
    const sel = document.querySelector('select[aria-label="sort"]');
    if (!sel) return false;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set;
    setter.call(sel, 'name');
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await sleep(400);
  const orderBtnBefore = await cdp.eval(`!!document.querySelector('[data-sort-order-btn]')`);
  await cdp.eval(`document.querySelector('[data-sort-order-btn]')?.click(); true`);
  await sleep(2000);
  const sortedAscFirst = await cdp.eval(`document.querySelector('[data-sample-card]')?.innerText?.replace(/\\s+/g, ' ').slice(0, 60)`);
  // reset to relevance
  await cdp.eval(`(() => {
    const sel = document.querySelector('select[aria-label="sort"]');
    if (!sel) return false;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set;
    setter.call(sel, 'relevance');
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await sleep(1500);
  const tagToggled = await cdp.eval(`(() => {
    const chip = document.querySelector('[data-tag-chip]');
    if (!chip) return false;
    chip.click();
    return chip.getAttribute('data-tag-chip');
  })()`);
  await sleep(250);
  const tagActiveClass = await cdp.eval(`document.querySelector('[data-tag-chip]')?.className?.includes('Active') || Array.from(document.querySelectorAll('[data-tag-chip]')).some(c => /Active/.test(c.className))`);
  await cdp.eval(`Array.from(document.querySelectorAll('button')).find(b => /清除标签|Clear tags/.test(b.textContent || ''))?.click(); true`);
  await sleep(1500);
  result.steps.filters = { orderToggleAppearedForNameSort: orderBtnBefore, firstAfterNameAsc: sortedAscFirst, tagToggled, tagActiveClass };

  // ---------- 6. Autocomplete dropdown ----------
  await cdp.eval(`(() => {
    const input = document.querySelector('input[data-online-search]');
    input?.focus();
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, 'lofi');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  const suggestionsFound = await cdp.waitFor(`document.querySelectorAll('[role="option"]').length > 0`, 10000, 200);
  await sleep(350);
  const suggestionTexts = await cdp.eval(`Array.from(document.querySelectorAll('[role="option"]')).map(o => o.innerText.trim())`);
  result.steps.autocomplete = { shown: !!suggestionsFound, items: suggestionTexts };
  result.screenshots.push(await cdp.shot(path.join(shotsDir, `${label}-autocomplete.png`)));

  // ---------- 7. Preview playback (descrambled MP3 via online-preview://) ----------
  const previewT0 = performance.now();
  await cdp.eval(`(() => {
    const input = document.querySelector('input[data-online-search]');
    if (input && input.value) { input.blur(); }
    const cards = Array.from(document.querySelectorAll('[data-sample-card]'));
    const target = cards[1] || cards[0];
    target?.querySelector('[data-preview-btn]')?.click();
    return true;
  })()`);
  await sleep(150);
  // Click search button to apply 'lofi' first or preview directly — preview of visible card works regardless
  const playing = await cdp.waitFor(`!!document.querySelector('[data-sample-card][data-playing="true"]')`, 15000, 100);
  const previewStartMs = Math.round(performance.now() - previewT0);
  await sleep(700);
  const playingInfo = await cdp.eval(`(() => { const c = document.querySelector('[data-sample-card][data-playing="true"]'); return c ? { text: (c.innerText||'').replace(/\\s+/g,' ').slice(0,120) } : null; })()`);
  result.screenshots.push(await cdp.shot(path.join(shotsDir, `${label}-playing.png`)));
  await cdp.eval(`document.querySelector('[data-sample-card][data-playing="true"] [data-preview-btn]')?.click(); true`);
  const stopped = await cdp.waitFor(`!document.querySelector('[data-sample-card][data-playing="true"]')`, 6000);
  result.steps.preview = { playing: !!playing, previewStartMs, playingInfo, stopped: !!stopped };

  // ---------- 8. Search 'amen break' via suggestion or Enter ----------
  await cdp.eval(`(() => {
    const input = document.querySelector('input[data-online-search]');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, 'amen break');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
    return true;
  })()`);
  const searchChanged = await cdp.waitFor(`(() => {
    const first = document.querySelector('[data-sample-card] [class*="sampleName"]')?.textContent || '';
    const infoText = document.querySelector('[class*="resultInfo"]')?.innerText || '';
    return (first.includes('amen') || /30,9/.test(infoText)) ? (first + '|' + infoText) : '';
  })()`, 20000, 200);
  await sleep(600);
  result.steps.search = { changed: !!searchChanged, sample: searchChanged, firstCardText: await cdp.eval(`document.querySelector('[data-sample-card]')?.innerText?.replace(/\\s+/g, ' ').slice(0, 150)`) };

  // ---------- 9. Download 16-bit WAV via Rust + rescan ----------
  const dlDir = path.join(testdata, `splicerr-dl-${label}`);
  fs.rmSync(dlDir, { recursive: true, force: true });
  fs.mkdirSync(dlDir, { recursive: true });
  await cdp.eval(`window.electronAPI.invoke('folders:add', { path: ${JSON.stringify(dlDir)} })`);
  const expectedDur = await cdp.eval(`(() => {
    const t = document.querySelector('[data-sample-card]')?.innerText || '';
    const m = t.match(/([\\d.]+)s\\b/);
    return m ? Number(m[1]) : null;
  })()`);
  const dlT0 = performance.now();
  await cdp.eval(`document.querySelector('[data-sample-card] [data-download-btn]')?.click(); true`);
  let wavs = [];
  for (let i = 0; i < 120; i++) {
    wavs = walkFiles(dlDir).filter((f) => /\.wav$/i.test(f) && fs.statSync(f).size > 44);
    if (wavs.length > 0) break;
    await sleep(150);
  }
  await sleep(1600);
  let wavMeta = null;
  if (wavs.length > 0) {
    const b = fs.readFileSync(wavs[0]);
    const channels = b.readUInt16LE(22);
    const sampleRate = b.readUInt32LE(24);
    const bits = b.readUInt16LE(34);
    const dataLen = b.readUInt32LE(40);
    wavMeta = {
      riff: b.toString('ascii', 0, 4),
      wave: b.toString('ascii', 8, 12),
      channels, sampleRate, bits,
      durationSec: Number((dataLen / (channels * (bits / 8)) / sampleRate).toFixed(4)),
      bytes: b.length,
      relativeToDlDir: path.relative(dlDir, wavs[0]),
      inPackSubfolder: path.dirname(wavs[0]) !== dlDir,
    };
  }
  const libraryTotal = await cdp.eval(`window.electronAPI.invoke('samples:getPaginated', { offset: 0, limit: 1 }).then(r => r?.data?.total ?? null)`);
  result.steps.download = { downloadWallMs: Math.round(performance.now() - dlT0), expectedCardDurationApprox: expectedDur, wavMeta, libraryTotalAfterRescan: libraryTotal };

  // ---------- 10. Revoke agreement -> immediate re-lock & reject ----------
  await cdp.eval(`window.electronAPI.invoke('online:channelAgreementRevoke', { channel: 'splice' })`);
  await sleep(300);
  await cdp.eval(`(() => {
    const fsTab = document.querySelector('[data-source-tab="freesound"]');
    fsTab?.click();
    setTimeout(() => document.querySelector('[data-source-tab="splice"]')?.click(), 250);
    return true;
  })()`);
  // splice tab click opens agreement modal when locked — close it via decline button
  await sleep(600);
  await cdp.eval(`Array.from(document.querySelectorAll('button')).find(b => /不同意|Decline/.test(b.textContent || ''))?.click(); true`);
  await sleep(500);
  const deniedAfterRevoke = await cdp.eval(`window.electronAPI.invoke('online:search', { source: 'splice', query: 'lofi', page: 1 })`);
  const deniedPrevAfterRevoke = await cdp.eval(`window.electronAPI.invoke('online:cachePreview', { url: 'splice-direct://asset/abcdef1234567890' })`);
  result.steps.revoke = {
    searchBlockedAfterRevoke: deniedAfterRevoke?.success === false && deniedAfterRevoke?.code === 'AGREEMENT_REQUIRED',
    previewBlockedAfterRevoke: deniedPrevAfterRevoke?.success === false && deniedPrevAfterRevoke?.code === 'AGREEMENT_REQUIRED',
  };

  result.rendererErrors = cdp.events.slice(0, 15);
  cdp.close();
} catch (e) {
  result.error = String(e?.stack ?? e);
} finally {
  killTree(child.pid);
}
result.wallMs = Math.round(performance.now() - t0);
console.log(JSON.stringify(result, null, 2));
process.exit(0);

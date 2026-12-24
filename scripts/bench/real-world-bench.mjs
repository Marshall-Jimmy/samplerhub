// Real-directory benchmark on an isolated userData profile (never touches the
// user's real library DB). Drives a production build over CDP and measures:
//  - cold start to first contentful paint / interactive library
//  - first import of real folders (scan -> rows visible -> metadata analysis done)
//  - renderer long tasks during import (UI jank) + main-process handles/CPU/mem
//  - warm rescan, folder tree, search / folder-filter query latency at scale
//
// Usage:
//   node scripts/bench/real-world-bench.mjs --label baseline --fresh
//     [--folders "D:/BaiduNetdiskDownload;D:/Samples"] [--out result.json]
//     [--meta-timeout-ms 900000] [--user-data-dir <dir>] [--seed-rows 0]
import { spawn, execFileSync, spawn as spawnProc } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..', '..');
const electronExe = path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe');

function arg(name, fallback = undefined) {
  const idx = process.argv.indexOf(`--${name}`);
  if (idx === -1) return fallback;
  const next = process.argv[idx + 1];
  return next && !next.startsWith('--') ? next : true;
}

const label = arg('label', 'run');
const folders = String(arg('folders', 'D:/BaiduNetdiskDownload;D:/Samples')).split(';').map((s) => s.trim()).filter(Boolean);
const userDataDir = path.resolve(arg('user-data-dir', path.join(root, '..', '.bench-data', label)));
const metaTimeoutMs = Number(arg('meta-timeout-ms', 900000));
const fresh = Boolean(arg('fresh', true));
const outFile = arg('out', path.join(root, '..', '.bench-data', `${label}.json`));
const port = Number(arg('port', 9600 + Math.floor(Math.random() * 300)));

function killTree(pid) {
  try {
    if (process.platform === 'win32') execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
    else process.kill(pid, 'SIGKILL');
  } catch {}
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchTargets() {
  for (let i = 0; i < 300; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const page = list.find((t) => t.type === 'page' && /index\.html|localhost/.test(t.url));
      if (page?.webSocketDebuggerUrl) return page;
    } catch {}
    await sleep(50);
  }
  throw new Error('renderer CDP target did not appear');
}

class CDP {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.id = 0;
    this.pending = new Map();
    this.errors = [];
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
        return;
      }
      if (msg.method === 'Runtime.exceptionThrown') {
        this.errors.push(String(msg.params?.exceptionDetails?.exception?.description || msg.params?.exceptionDetails?.text || '').slice(0, 300));
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
        this.errors.push('console.error: ' + (msg.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 200));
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
  async eval(expression) {
    const res = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (res.exceptionDetails) throw new Error(`eval failed: ${res.exceptionDetails.text} ${res.exceptionDetails.exception?.description ?? ''}`);
    return res.result?.value;
  }
  close() { try { this.ws.close(); } catch {} }
}

if (fresh) fs.rmSync(userDataDir, { recursive: true, force: true });
fs.mkdirSync(userDataDir, { recursive: true });
// Keep Python sidecar out of benchmark runs (isolated from pip setup & ML CPU spikes).
fs.writeFileSync(path.join(userDataDir, 'python-setup-status.json'), JSON.stringify({
  pythonChecked: true, pythonAvailable: true, dependenciesInstalled: false,
}));

// Start a lightweight PowerShell sampler for the main process handles / CPU / working set.
const csvPath = path.join(userDataDir, 'main-samples.csv');
const psScript = `
$id = [int]$env:BENCH_PID
$out = $env:BENCH_CSV
$sw = [Diagnostics.Stopwatch]::StartNew()
while ($true) {
  try {
    $p = Get-Process -Id $id -ErrorAction Stop
    $p.Refresh()
    $line = '{0},{1},{2},{3}' -f [int]$sw.ElapsedMilliseconds, $p.HandleCount, [int][math]::Round($p.CPU * 1000), [int]($p.WorkingSet64/1MB)
    [IO.File]::AppendAllText($out, $line + [Environment]::NewLine, [Text.Encoding]::ASCII)
  } catch { break }
  Start-Sleep -Milliseconds 500
}
`;

const t0 = performance.now();
const child = spawn(electronExe, ['.', `--user-data-dir=${userDataDir}`, '--no-sandbox', `--remote-debugging-port=${port}`], {
  cwd: root,
  env: {
    ...process.env,
    ELECTRON_RUN_AS_NODE: undefined,
    NODE_ENV: 'production',
    SAMPLERHUB_DISABLE_AUTO_EMBEDDING: '1',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});

const stdoutLines = [];
let carry = '';
for (const stream of [child.stdout, child.stderr]) {
  stream.on('data', (c) => {
    carry += c.toString();
    let idx;
    while ((idx = carry.indexOf('\n')) !== -1) {
      const line = carry.slice(0, idx).replace(/\r$/, '');
      carry = carry.slice(idx + 1);
      if (stdoutLines.length < 5000 && line.trim()) stdoutLines.push(line);
    }
  });
}

const ps = spawnProc('powershell.exe', ['-NoProfile', '-Command', psScript], { stdio: 'ignore', windowsHide: true, env: { ...process.env, BENCH_PID: String(child.pid), BENCH_CSV: csvPath } });

const result = { label, userDataDir, folders, error: null };
let cdp;
try {
  const page = await fetchTargets();
  const spawnToCdpMs = Math.round(performance.now() - t0);
  cdp = new CDP(page.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');

  // Measure first meaningful paint (library or onboarding visible, AppLoader hidden).
  result.startup = await cdp.eval(`(async () => {
    const t0 = performance.now();
    let firstContentMs = null;
    while (performance.now() - t0 < 60000) {
      const txt = document.body.innerText || '';
      if (txt.length > 40 && !txt.startsWith('Sampler Hub\\n')) { firstContentMs = Math.round(performance.now()); break; }
      await new Promise(r => setTimeout(r, 25));
    }
    const nav = performance.getEntriesByType('navigation')[0];
    const fcp = performance.getEntriesByType('paint').find(p => p.name === 'first-contentful-paint');
    return {
      spawnToCdpMs: ${spawnToCdpMs},
      fcpMs: fcp ? Math.round(fcp.startTime) : null,
      firstContentMs,
      navLoadEventMs: nav ? Math.round(nav.loadEventEnd) : null,
      textSnippet: (document.body.innerText || '').slice(0, 120),
    };
  })()`);

  // If onboarding is shown, complete/skip it so the library page is what we measure.
  await cdp.eval(`(async () => {
    // Programmatically mark onboarding complete via a tiny paginated probe is only used after import.
    window.__onboardingVisible = !![...document.querySelectorAll('button')].find(b => /跳过|开始使用|Skip|Get started/i.test(b.textContent || ''));
    return true;
  })()`);

  // Install long-task observer before import begins.
  await cdp.eval(`(() => {
    window.__lt = { count: 0, totalMs: 0, maxMs: 0 };
    try {
      const obs = new PerformanceObserver((list) => {
        for (const e of list.getEntries()) {
          window.__lt.count++;
          window.__lt.totalMs += e.duration;
          if (e.duration > window.__lt.maxMs) window.__lt.maxMs = e.duration;
        }
      });
      obs.observe({ type: 'longtask', buffered: false });
    } catch {}
    window.__metaDone = new Promise((resolve) => window.electronAPI.on('metadata-job:complete', (p) => resolve(Date.now())));
    window.__scanEvents = [];
    window.electronAPI.on('scan:progress', (p) => { if (window.__scanEvents.length < 100000) window.__scanEvents.push({ t: performance.now(), current: p.current, total: p.total, phase: p.phase }); });
    return true;
  })()`);

  // Pass 1: import all folders sequentially (same as user clicking scan on each).
  const tImport0 = performance.now();
  result.imports = [];
  for (const folder of folders) {
    const tf = performance.now();
    const res = await cdp.eval(`window.electronAPI.invoke('scan:start', { folderPath: ${JSON.stringify(folder)} })`);
    result.imports.push({ folder, ms: Math.round(performance.now() - tf), result: res?.data ?? null, error: res?.error ?? null });
  }
  const scanTotalMs = performance.now() - tImport0;

  // Post-import responsiveness: run 25 lightweight UI->main round-trips over ~25s while
  // file watchers and background analysis are active.
  result.postImportPings = { samples: 0, maxMs: 0, over200ms: 0, totalMs: 0 };
  const pingPromise = (async () => {
    for (let i = 0; i < 25; i++) {
      const tp = performance.now();
      await cdp.eval(`window.electronAPI.invoke('samples:getPaginated', { offset: 0, limit: 20 })`).catch(() => null);
      const dt = performance.now() - tp;
      result.postImportPings.samples++;
      result.postImportPings.totalMs += dt;
      if (dt > result.postImportPings.maxMs) result.postImportPings.maxMs = Math.round(dt);
      if (dt > 200) result.postImportPings.over200ms++;
      await sleep(Math.max(0, 1000 - dt));
    }
  })();
  void pingPromise;

  // Time until library rows are visible in the UI.
  const tVis0 = performance.now();
  let uiRowsVisibleMs = null;
  while (performance.now() - tVis0 < 60000) {
    const info = await cdp.eval(`(() => {
      const m = (document.body.innerText || '').match(/([\\d,]+)\\s*个采样/);
      return { countText: m ? m[1] : null, rows: document.querySelectorAll('[role="listitem"], [data-motion-row]').length, text: (document.body.innerText||'').slice(0,150) };
    })()`).catch(() => null);
    if (info && info.countText && Number(info.countText.replace(/,/g, '')) > 0) {
      uiRowsVisibleMs = Math.round(performance.now() - tVis0);
      result.uiAfterImport = info;
      break;
    }
    await sleep(200);
  }

  // Wait for metadata analysis to complete (bounded by metaTimeoutMs).
  const tMetaWait0 = performance.now();
  let metaCompleted = false;
  try {
    await cdp.eval(`Promise.race([window.__metaDone, new Promise((r) => setTimeout(() => r('__timeout'), ${metaTimeoutMs}))]).then(v => { if (v === '__timeout') throw new Error('metadata timeout'); return v; })`);
    metaCompleted = true;
  } catch {}
  const metaAfterScanMs = Math.round(performance.now() - tMetaWait0);
  // If no metadata job was needed at all (warm run), complete immediately.
  const totalImportPlusMetaMs = Math.round(performance.now() - tImport0);

  // Allow IPC/renderer queries to run quietly.
  await sleep(1000);
  result.importSummary = {
    scanTotalMs: Math.round(scanTotalMs),
    uiRowsVisibleAfterScanMs: uiRowsVisibleMs,
    metaAfterScanMs: metaCompleted ? metaAfterScanMs : `${metaAfterScanMs}(timeout)`,
    metaCompleted,
    totalImportPlusMetaMs,
  };

  // Search IMMEDIATELY after scan (proves FTS is populated during import, not hours later).
  const tSearchAfter = performance.now();
  result.searchImmediatelyAfterImport = await cdp.eval(`window.electronAPI.invoke('samples:search', { query: 'kick', limit: 50, offset: 0 }).then(r => ({ success: r?.success, total: r?.data?.total, items: r?.data?.items?.length }))`);
  result.searchImmediatelyAfterImport.ms = Math.round(performance.now() - tSearchAfter);

  const dbTotal = await cdp.eval(`window.electronAPI.invoke('samples:getPaginated', { offset: 0, limit: 1 }).then(r => r?.data?.total ?? null)`);
  result.dbTotal = dbTotal;

  // Search & folder filter & tree timings.
  const benchQuery = async (expr) => {
    const times = [];
    let last = null;
    for (let i = 0; i < 5; i++) {
      const t = performance.now();
      last = await cdp.eval(expr);
      times.push(+(performance.now() - t).toFixed(1));
    }
    times.sort((a, b) => a - b);
    return { medianMs: times[2], times, last };
  };

  result.queries = {
    searchKick: await benchQuery(`window.electronAPI.invoke('samples:search', { query: 'kick', limit: 200, offset: 0 }).then(r => ({ success: r?.success, total: r?.data?.total, items: r?.data?.items?.length }))`),
    folderFilter: await benchQuery(`window.electronAPI.invoke('samples:search', { folderPath: ${JSON.stringify(folders[0])}, limit: 200, offset: 0 }).then(r => ({ success: r?.success, total: r?.data?.total, items: r?.data?.items?.length }))`),
    searchLimit50: await benchQuery(`window.electronAPI.invoke('samples:search', { limit: 50, offset: 0 }).then(r => ({ success: r?.success, total: r?.data?.total, items: r?.data?.items?.length }))`),
    getSamplesAll: await benchQuery(`window.electronAPI.invoke('samples:get').then(r => Array.isArray(r?.data) ? r.data.length : -1)`),
    folderTree: await benchQuery(`window.electronAPI.invoke('folders:getTree').then(r => { let n = 0; const walk = (xs) => (xs || []).forEach(x => { n++; walk(x.children); }); walk(r?.data); return { success: r?.success, nodes: n }; })`),
  };

  // Warm rescan (no changes) -> measures idempotency + mtime check speed.
  const tWarm = performance.now();
  const warmRes = await cdp.eval(`(async () => { const r = await window.electronAPI.invoke('scan:start', { folderPath: ${JSON.stringify(folders[1])} }); return r; })()`);
  result.warmRescan = { ms: Math.round(performance.now() - tWarm), result: warmRes?.data ?? null, error: warmRes?.error ?? null };

  result.rendererLongTasks = await cdp.eval(`window.__lt`);

  // Main-process samples summary.
  try {
    const lines = fs.readFileSync(csvPath, 'utf8').trim().split(/\r?\n/).slice(1).map((l) => l.split(',').map(Number));
    if (lines.length) {
      const handles = lines.map((x) => x[1]);
      const mem = lines.map((x) => x[3]);
      // CPU deltas between consecutive samples (ms CPU per wall ms -> % of one core).
      let maxCpuPct = 0, sumCpuPct = 0, cpuSamples = 0;
      for (let i = 1; i < lines.length; i++) {
        const dt = lines[i][0] - lines[i - 1][0];
        if (dt <= 0) continue;
        const pct = (lines[i][2] - lines[i - 1][2]) / dt * 100;
        maxCpuPct = Math.max(maxCpuPct, pct);
        sumCpuPct += pct; cpuSamples++;
      }
      result.mainProcess = {
        samples: lines.length,
        peakHandles: Math.max(...handles),
        endHandles: handles[handles.length - 1],
        peakMemMB: Math.max(...mem),
        endMemMB: mem[mem.length - 1],
        avgCpuPctOfCore: cpuSamples ? +(sumCpuPct / cpuSamples).toFixed(1) : null,
        maxCpuPctOfCore: Math.round(maxCpuPct),
      };
    }
  } catch (e) { result.mainProcessError = String(e); }

  await pingPromise.catch(() => {});
  result.postImportPings.avgMs = result.postImportPings.samples ? +(result.postImportPings.totalMs / result.postImportPings.samples).toFixed(1) : null;
  result.rendererErrors = cdp.errors.slice(0, 20);
  result.perfLogLines = stdoutLines.filter((l) => /\[Perf|\[FTS|\[MetadataJob|\[Watcher|Long task/.test(l)).slice(0, 80);
} catch (e) {
  result.error = String(e?.stack ?? e);
} finally {
  try { ps.kill(); } catch {}
  if (cdp) cdp.close();
  killTree(child.pid);
}

fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, JSON.stringify(result, null, 2));
console.log(JSON.stringify({ ...result, perfLogLines: undefined }, null, 2));

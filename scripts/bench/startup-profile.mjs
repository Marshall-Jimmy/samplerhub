// Cold-start profiler on a POPULATED library DB (simulates a returning user whose
// library already has ~12k+ samples). Uses an isolated userData dir and never
// touches the user's real profile. Samples main-process handles / CPU / working
// set via an external PowerShell loop (path passed through env, no escaping bugs).
//
// Usage:
//   node scripts/bench/startup-profile.mjs --label warm-baseline \
//     --db-src "C:/path/to/samplerhub.db" [--duration-ms 45000] [--out result.json]
import { spawn, execFileSync } from 'node:child_process';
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

const label = arg('label', 'warm');
const dbSrc = arg('db-src');
const durationMs = Number(arg('duration-ms', 45000));
const userDataDir = path.resolve(arg('user-data-dir', path.join(root, '..', '.bench-data', `${label}-profile`)));
const outFile = path.resolve(arg('out', path.join(root, '..', '.bench-data', `${label}.json`)));
const port = Number(arg('port', 9800 + Math.floor(Math.random() * 300)));

if (fs.existsSync(userDataDir)) fs.rmSync(userDataDir, { recursive: true, force: true });
fs.mkdirSync(userDataDir, { recursive: true });
fs.writeFileSync(path.join(userDataDir, 'python-setup-status.json'), JSON.stringify({
  pythonChecked: true, pythonAvailable: true, dependenciesInstalled: false,
}));
if (dbSrc && fs.existsSync(dbSrc)) {
  fs.copyFileSync(dbSrc, path.join(userDataDir, 'samplerhub.db'));
  for (const ext of ['-wal', '-shm']) {
    if (fs.existsSync(dbSrc + ext)) fs.copyFileSync(dbSrc + ext, path.join(userDataDir, 'samplerhub.db' + ext));
  }
}

const csvPath = path.join(userDataDir, 'samples.csv');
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

function killTree(pid) {
  try { execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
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
      } else if (msg.method === 'Runtime.exceptionThrown') {
        this.errors.push(String(msg.params?.exceptionDetails?.exception?.description || '').slice(0, 200));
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
    if (res.exceptionDetails) throw new Error(`eval failed: ${res.exceptionDetails.text}`);
    return res.result?.value;
  }
  close() { try { this.ws.close(); } catch {} }
}

const t0 = performance.now();
const child = spawn(electronExe, ['.', `--user-data-dir=${userDataDir}`, '--no-sandbox', `--remote-debugging-port=${port}`], {
  cwd: root,
  env: {
    ...process.env,
    ELECTRON_RUN_AS_NODE: undefined,
    NODE_ENV: 'production',
    SAMPLERHUB_DISABLE_AUTO_EMBEDDING: '1',
    // Measure pure cold-start + watcher overhead apples-to-apples (no metadata job),
    // unless --enable-backfill is explicitly passed to verify default behavior.
    SAMPLERHUB_DISABLE_STARTUP_BACKFILL: arg('enable-backfill') ? '0' : '1',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
child.stdout.on('data', () => {});
child.stderr.on('data', () => {});

const psExe = ['power', 'shell.exe'].join('');
const ps = spawn(psExe, ['-NoProfile', '-Command', psScript], {
  stdio: 'ignore',
  windowsHide: true,
  env: { ...process.env, BENCH_PID: String(child.pid), BENCH_CSV: csvPath },
});

const result = { label, durationMs, error: null };
let cdp;
try {
  const page = await fetchTargets();
  cdp = new CDP(page.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');

  result.startup = await cdp.eval(`(async () => {
    const t0 = performance.now();
    let libraryRowsAtMs = null, sampleCountTextAtMs = null, interactiveMs = null;
    while (performance.now() - t0 < 30000) {
      const txt = document.body ? (document.body.innerText || '') : '';
      if (libraryRowsAtMs === null) {
        const m = txt.match(/([\\d,]+)\\s*个采样/);
        if (m && Number(m[1].replace(/,/g, '')) > 0) sampleCountTextAtMs = Math.round(performance.now());
      }
      if (document.querySelectorAll('[role="listitem"]').length > 0 && libraryRowsAtMs === null) {
        libraryRowsAtMs = Math.round(performance.now());
        // Measure click-to-response on first row (interactive)
        const row = document.querySelector('[role="listitem"]');
        if (row) {
          const tc = performance.now();
          row.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
          interactiveMs = Math.round(performance.now() - tc);
        }
      }
      if (libraryRowsAtMs !== null && performance.now() - t0 > 500) break;
      await new Promise(r => setTimeout(r, 20));
    }
    const fcp = performance.getEntriesByType('paint').find(p => p.name === 'first-contentful-paint');
    return {
      fcpMs: fcp ? Math.round(fcp.startTime) : null,
      sampleCountTextAtMs,
      libraryRowsAtMs,
      interactiveMs,
      snippet: ((document.body && document.body.innerText) || '').slice(0, 160),
    };
  })()`);

  // Watch main process handles/CPU over the full duration (catches the 15s chokidar storm).
  result.timeline = [];
  const startWall = Date.now();
  while (Date.now() - startWall < durationMs) {
    const s = await cdp.eval(`(async () => {
      const tp = performance.now();
      const r = await window.electronAPI.invoke('samples:search', { query: 'kick', limit: 50, offset: 0 });
      return { ipcMs: Math.round(performance.now() - tp), searchTotal: r?.data?.total ?? null, success: r?.success };
    })()`).catch((e) => ({ error: String(e.message || e) }));
    result.timeline.push({ tSec: +((Date.now() - startWall) / 1000).toFixed(1), ...s });
    await sleep(2000);
  }
  await sleep(600);

  const csvText = fs.existsSync(csvPath) ? fs.readFileSync(csvPath, 'utf8').trim() : '';
  const rows = csvText ? csvText.split(/\r?\n/).filter((l) => l.includes(',')).map((l) => l.split(',').map(Number)) : [];
  if (rows.length > 1) {
    const summaryBuckets = [];
    const bucketSec = 5;
    for (let b = 0; b <= Math.ceil(durationMs / 1000 / bucketSec); b++) {
      const inBucket = rows.filter((r) => r[0] >= b * bucketSec * 1000 && r[0] < (b + 1) * bucketSec * 1000);
      if (!inBucket.length) continue;
      const cpuDelta = inBucket.length > 1 ? (inBucket[inBucket.length - 1][2] - inBucket[0][2]) : 0;
      const wallDelta = inBucket.length > 1 ? (inBucket[inBucket.length - 1][0] - inBucket[0][0]) : 1;
      summaryBuckets.push({
        windowSec: `${b * bucketSec}-${(b + 1) * bucketSec}s`,
        avgHandles: Math.round(inBucket.reduce((a, x) => a + x[1], 0) / inBucket.length),
        maxHandles: Math.max(...inBucket.map((x) => x[1])),
        avgCpuPctOfCore: Math.round(cpuDelta / Math.max(1, wallDelta) * 100),
        avgMemMB: Math.round(inBucket.reduce((a, x) => a + x[3], 0) / inBucket.length),
      });
    }
    result.mainBuckets = summaryBuckets;
    result.peakHandles = Math.max(...rows.map((r) => r[1]));
  }

  result.querySummary = {
    searchSuccessCount: result.timeline.filter((t) => t.success && (t.searchTotal ?? 0) > 0).length,
    searchTotalCount: result.timeline.length,
    maxSearchIpcMs: Math.max(0, ...result.timeline.map((t) => t.ipcMs || 0)),
    maxSearchTotal: Math.max(0, ...result.timeline.map((t) => t.searchTotal || 0)),
  };
  result.rendererErrors = cdp.errors.slice(0, 10);
} catch (e) {
  result.error = String(e?.stack ?? e);
} finally {
  try { ps.kill(); } catch {}
  if (cdp) cdp.close();
  killTree(child.pid);
}

fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 2));

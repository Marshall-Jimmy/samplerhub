// Real-profile verification on the USER'S ACTUAL library DB (backup must exist).
// Only performs READ-ONLY queries from CDP; lets normal startup run:
//   - standalone FTS5 migration (fixes empty search index)
//   - native recursive watcher on watched folders (1 handle/root)
//   - startup metadata backfill on unanalyzed rows (Rust BelowNormal)
// Measures handles/CPU/mem + UI-facing IPC latency + search results over time.
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..', '..');
const electronExe = path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe');
const userDataDir = path.join(process.env.APPDATA, 'jima-samplerhub');
const outPath = path.join(root, '..', '.cache', 'real-profile-verify.json');
const csvPath = path.join(userDataDir, 'verify-samples.csv');
const port = 9455;
const maxRunMs = 170_000;

try { fs.rmSync(csvPath, { force: true }); } catch {}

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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const child = spawn(electronExe, ['.', `--user-data-dir=${userDataDir}`, '--no-sandbox', `--remote-debugging-port=${port}`], {
  cwd: root,
  env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined, NODE_ENV: 'production', SAMPLERHUB_DISABLE_AUTO_EMBEDDING: '1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
const logs = [];
let carry = '';
for (const st of [child.stdout, child.stderr]) {
  st.on('data', (c) => {
    carry += c.toString();
    let i;
    while ((i = carry.indexOf('\n')) !== -1) {
      const line = carry.slice(0, i);
      carry = carry.slice(i + 1);
      if (/FTS|Perf|Watcher|MetadataJob|Sidecar|Error/i.test(line) && logs.length < 300) logs.push(line.trim());
    }
  });
}
const psExe = ['power', 'shell.exe'].join('');
const ps = spawn(psExe, ['-NoProfile', '-Command', psScript], {
  stdio: 'ignore', windowsHide: true,
  env: { ...process.env, BENCH_PID: String(child.pid), BENCH_CSV: csvPath },
});

let ws, msgId = 0;
const pending = new Map();
let pageTarget = null;
for (let i = 0; i < 300; i++) {
  try {
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    pageTarget = list.find((t) => t.type === 'page' && /index\.html/.test(t.url));
    if (pageTarget) break;
  } catch {}
  await sleep(50);
}

const report = { startedAt: new Date().toISOString(), samples: [], events: [], error: null };
const send = (method, params = {}) => {
  const id = ++msgId;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
};
const evalJs = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text);
  return r.result?.value;
};

try {
  if (!pageTarget) throw new Error('main page target not found');
  ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result);
    }
  });
  await send('Runtime.enable');
  // Hook metadata-job:complete early (before 6s backfill timer fires).
  await evalJs(`(() => {
    window.__metaDone = false;
    try { window.electronAPI.on('metadata-job:complete', (p) => { window.__metaDone = true; window.__metaPayload = p; }); } catch {}
    return true;
  })()`);
  report.tAttachMs = Date.now();

  const tStart = Date.now();
  while (Date.now() - tStart < maxRunMs) {
    const s = await evalJs(`(async () => {
      const t1 = performance.now();
      const pg = await window.electronAPI.invoke('samples:getPaginated', { offset: 0, limit: 50 });
      const pageMs = Math.round(performance.now() - t1);
      const t2 = performance.now();
      const sr = await window.electronAPI.invoke('samples:search', { query: 'kick', limit: 50 });
      const searchMs = Math.round(performance.now() - t2);
      const txt = document.body ? (document.body.innerText || '') : '';
      return {
        pageMs, searchMs,
        total: pg?.data?.total ?? null,
        kickTotal: sr?.data?.total ?? null,
        firstRowDuration: pg?.data?.items?.[0]?.duration ?? null,
        metaDone: !!window.__metaDone,
        metaPayload: window.__metaPayload || null,
        visibleCountMatch: (txt.match(/([\\d,]+)\\s*个采样/) || [])[1] || null,
      };
    })()`).catch((e) => ({ evalError: String(e.message || e) }));
    const elapsedSec = +((Date.now() - tStart) / 1000).toFixed(1);
    report.samples.push({ tSec: elapsedSec, ...s });
    if (s.metaDone && elapsedSec > 10) {
      // Keep sampling 12s after completion to verify post-analysis return-to-idle.
      if (!report.metaDoneAtSec) report.metaDoneAtSec = elapsedSec;
      if (elapsedSec - report.metaDoneAtSec > 12) break;
    }
    await sleep(2500);
  }

  await sleep(600);
  if (fs.existsSync(csvPath)) {
    const rows = fs.readFileSync(csvPath, 'utf8').trim().split(/\r?\n/).filter((l) => l.includes(',')).map((l) => l.split(',').map(Number));
    if (rows.length > 1) {
      const buckets = [];
      for (let b = 0; b < Math.ceil(maxRunMs / 10000); b++) {
        const sub = rows.filter((r) => r[0] >= b * 10000 && r[0] < (b + 1) * 10000);
        if (!sub.length) continue;
        const cpuPct = sub.length > 1 ? Math.round(((sub[sub.length - 1][2] - sub[0][2]) / Math.max(1, sub[sub.length - 1][0] - sub[0][0])) * 100) : 0;
        buckets.push({ windowSec: `${b * 10}-${(b + 1) * 10}s`, avgHandles: Math.round(sub.reduce((a, x) => a + x[1], 0) / sub.length), maxHandles: Math.max(...sub.map((x) => x[1])), cpuPctOfCore: cpuPct, avgMemMB: Math.round(sub.reduce((a, x) => a + x[3], 0) / sub.length) });
      }
      report.mainBuckets = buckets;
      report.peakHandles = Math.max(...rows.map((r) => r[1]));
    }
  }
  report.ipcLatencySummary = {
    maxPageMs: Math.max(0, ...report.samples.map((s) => s.pageMs || 0)),
    maxSearchMs: Math.max(0, ...report.samples.map((s) => s.searchMs || 0)),
    maxKickTotal: Math.max(0, ...report.samples.map((s) => s.kickTotal || 0)),
    minKickTotal: Math.min(...report.samples.map((s) => s.kickTotal ?? 999999)),
  };
  report.perfLogs = logs.slice(0, 60);
  try { fs.rmSync(csvPath, { force: true }); } catch {}
} catch (e) {
  report.error = String(e?.stack || e);
} finally {
  try { await evalJs(`window.electronAPI.send('window:force-quit')`); } catch {}
  await sleep(4000);
  try { ps.kill(); } catch {}
  try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
  try { ws?.close(); } catch {}
}

fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));

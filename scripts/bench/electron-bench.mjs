// Zero-dependency Electron benchmark harness driven over the Chrome DevTools
// Protocol. It measures real cold-start timings and the end-to-end import
// pipeline (IPC scan -> metadata/waveform/feature analysis -> FTS rebuild).
//
// Usage:
//   node scripts/bench/electron-bench.mjs --fixture <dir> --label baseline [--fresh] [--json out.json]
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

const fixture = arg('fixture');
const label = arg('label', 'run');
const fresh = Boolean(arg('fresh', false));
const userDataDir = path.resolve(arg('user-data-dir', path.join(root, '..', '.testdata', `bench-${label}`)));
const port = Number(arg('port', 9300 + Math.floor(Math.random() * 300)));
const collectOnly = Boolean(arg('collect-only', false));
const allowPythonSetup = Boolean(arg('allow-python-setup', false));
const runChecks = Boolean(arg('checks', false));

function killTree(pid) {
  try {
    if (process.platform === 'win32') {
      execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      process.kill(-pid, 'SIGKILL');
    }
  } catch {}
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchTargets() {
  for (let i = 0; i < 200; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      const list = await res.json();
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
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', () => resolve());
      this.ws.addEventListener('error', (e) => reject(new Error('CDP socket error')));
    });
    this.events = [];
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
        return;
      }
      // Collect renderer errors/exceptions so UI regressions are visible.
      if (msg.method === 'Runtime.exceptionThrown') {
        const d = msg.params?.exceptionDetails;
        this.events.push('EXC: ' + String(d?.exception?.description || d?.text || '').slice(0, 400));
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
        const text = (msg.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 400);
        this.events.push('ERR: ' + text);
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
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise,
      returnByValue: true,
      userGesture: true,
    });
    if (res.exceptionDetails) {
      throw new Error(`eval failed: ${res.exceptionDetails.text} ${JSON.stringify(res.exceptionDetails.exception?.description ?? '')}`);
    }
    return res.result?.value;
  }
  close() { try { this.ws.close(); } catch {} }
}

const t0 = performance.now();
if (fresh) fs.rmSync(userDataDir, { recursive: true, force: true });
fs.mkdirSync(userDataDir, { recursive: true });
// Skip the automatic `pip install torch ...` that otherwise starts 5s after
// launch and would distort import/startup measurements (reported separately).
if (!allowPythonSetup) {
  fs.writeFileSync(path.join(userDataDir, 'python-setup-status.json'), JSON.stringify({
    pythonChecked: true, pythonAvailable: true, dependenciesInstalled: true,
  }));
} else {
  try { fs.rmSync(path.join(userDataDir, 'python-setup-status.json')); } catch {}
}

const child = spawn(electronExe, ['.', `--user-data-dir=${userDataDir}`, '--no-sandbox', `--remote-debugging-port=${port}`], {
  cwd: root,
  env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined, NODE_ENV: 'production' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let spawnError = null;
child.on('error', (e) => { spawnError = e; });

const logs = [];
let logCarry = '';
const LOG_RE = /\[Performance\]|\[Perf\]|\[DB\] Init|\[FTS\]|\[MetadataJob\]|\[PythonSetup\]|\[AudioAnalyzer\]|\[Sidecar\]|Traceback|pip /;
function pushLog(chunk) {
  logCarry += chunk.toString();
  let idx;
  while ((idx = logCarry.indexOf('\n')) !== -1) {
    const line = logCarry.slice(0, idx).replace(/\r$/, '');
    logCarry = logCarry.slice(idx + 1);
    if (LOG_RE.test(line) && logs.length < 200) logs.push(line.slice(0, 300));
  }
  if (logCarry.length > 200_000) logCarry = logCarry.slice(-10_000);
}
child.stdout.on('data', pushLog);
child.stderr.on('data', pushLog);

let result = { label, fixture: fixture ?? null, error: null };
try {
  const page = await fetchTargets();
  const targetMs = Math.round(performance.now() - t0);
  const cdp = new CDP(page.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  const domMs = Math.round(performance.now() - t0);
  const readyState = await cdp.eval('document.readyState');
  const title = await cdp.eval('document.title');
  // Wait until the renderer has painted its first meaningful content.
  const firstPaint = await cdp.eval(`(async () => {
    const t = performance.now();
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const nav = performance.getEntriesByType('navigation')[0];
    const paints = performance.getEntriesByType('paint').map(p => ({ name: p.name, startTime: Math.round(p.startTime) }));
    return { rafAt: Math.round(performance.now()), paints, domContentLoaded: nav ? Math.round(nav.domContentLoadedEventEnd) : null, loadEvent: nav ? Math.round(nav.loadEventEnd) : null, now: Math.round(performance.now()) };
  })()`);

  result.startup = {
    spawnToCdpTargetMs: targetMs,
    spawnToDomReadyMs: domMs,
    readyState,
    title,
    renderer: firstPaint,
  };

  if (fixture && !collectOnly) {
    const scanStart = performance.now();
    // Register completion listeners before the scan starts.
    await cdp.eval(`(() => {
      window.__bench = { progress: [], metaCompleteAt: null };
      window.electronAPI.on('metadata-job:progress', (p) => { window.__bench.progress.push({ t: Date.now(), ...p }); });
      window.electronAPI.on('metadata-job:complete', () => { window.__bench.metaCompleteAt = Date.now(); });
      window.__metaDone = new Promise((resolve) => window.electronAPI.on('metadata-job:complete', () => resolve(Date.now())));
      window.__scanProgress = [];
      window.electronAPI.on('scan:progress', (p) => window.__scanProgress.push({ t: Date.now(), ...p }));
      return true;
    })()`);
    const scanRes = await cdp.eval(`window.electronAPI.invoke('scan:start', { folderPath: ${JSON.stringify(path.resolve(fixture))} })`);
    const scanDoneAt = Date.now();
    const scanMs = Math.round(performance.now() - scanStart);
    let metaMs = null;
    let metaCompleted = false;
    const hasWork = (scanRes?.data?.added ?? 0) + (scanRes?.data?.updated ?? 0) > 0;
    if (!scanRes?.success) {
      result.error = `scan failed: ${JSON.stringify(scanRes)}`;
    } else if (hasWork) {
      try {
        await cdp.eval(`Promise.race([window.__metaDone, new Promise((_, rej) => setTimeout(() => rej(new Error('metadata timeout')), 900000))])`);
        metaMs = Math.round(performance.now() - scanStart);
        metaCompleted = true;
      } catch (e) {
        result.error = `metadata wait: ${e.message}`;
      }
    } else {
      // Warm rescan with no changes: no metadata job is scheduled.
      await sleep(300);
      metaMs = Math.round(performance.now() - scanStart);
      metaCompleted = true;
    }
    const list = await cdp.eval(`window.electronAPI.invoke('samples:getPaginated', { offset: 0, limit: 3 })`);
    const sample = list?.data?.items?.[0] ?? null;
    const dbStats = await cdp.eval(`window.electronAPI.invoke('samples:getPaginated', { offset: 0, limit: 1 }).then(r => ({ total: r?.data?.total }))`);
    if (runChecks) {
      const t1 = performance.now();
      const tree = await cdp.eval(`window.electronAPI.invoke('folders:getTree')`);
      const treeMs = Math.round(performance.now() - t1);
      let nodeCount = 0; const walk = (n) => { for (const x of n || []) { nodeCount++; walk(x.children); } }; walk(tree?.data);
      const t2 = performance.now();
      const search = await cdp.eval(`window.electronAPI.invoke('samples:search', { query: 'loop', limit: 50, offset: 0 })`);
      const searchMs = Math.round(performance.now() - t2);
      result.checks = {
        folderTreeMs: treeMs, folderTreeNodes: nodeCount, folderTreeSuccess: tree?.success,
        searchMs, searchSuccess: search?.success, searchTotal: search?.data?.total, searchItems: search?.data?.items?.length,
        searchError: search?.error ?? null,
      };

      // UI check: after metadata completes the list must show real rows (with inferred tags)
      // and must not be replaced by the ErrorBoundary fallback.
      try {
        await sleep(400);
        result.ui = await cdp.eval(`(() => {
          const text = document.body.innerText || '';
          const errorBoundary = /something went wrong|出错|ErrorBoundary/i.test(text);
          return { hasSampleRows: text.includes('loop_'), errorBoundary, textLength: text.length, snippet: text.slice(0, 160) };
        })()`);
      } catch (e) { result.ui = { error: String(e?.message ?? e) }; }

      // Flow check: recent dedupe + deleting a sample that has relation rows.
      try {
        const firstItems = await cdp.eval(`window.electronAPI.invoke('samples:getPaginated', { offset: 0, limit: 2 }).then(r => (r?.data?.items || []).map(x => ({ id: x.id, fileName: x.fileName })))`);
        if (firstItems?.length) {
          const id = firstItems[0].id;
          await cdp.eval(`window.electronAPI.invoke('recent:add', { sampleId: ${id} })`);
          await cdp.eval(`window.electronAPI.invoke('recent:add', { sampleId: ${id} })`);
          const recents = await cdp.eval(`window.electronAPI.invoke('recent:get', { limit: 50 })`);
          const recentDup = (recents?.data || []).filter((r) => r.id === id).length;
          const wfFile = path.join(userDataDir, 'waveforms', `${id}.wf`);
          const wfBefore = fs.existsSync(wfFile);
          const del = await cdp.eval(`window.electronAPI.invoke('files:deleteSamples', { ids: [${id}] })`);
          const totalAfter = await cdp.eval(`window.electronAPI.invoke('samples:getPaginated', { offset: 0, limit: 1 }).then(r => r?.data?.total)`);
          const recentsAfter = await cdp.eval(`window.electronAPI.invoke('recent:get', { limit: 50 })`);
          result.flows = {
            deletedId: id,
            recentEntriesAfterTwoPlays: recentDup,
            waveformExistedBefore: wfBefore,
            waveformExistsAfter: fs.existsSync(wfFile),
            deleteSuccess: del?.success ?? false,
            deleteError: del?.error ?? null,
            totalAfterDelete: totalAfter,
            recentStillContainsDeleted: (recentsAfter?.data || []).some((r) => r.id === id),
          };
        }
      } catch (e) {
        result.flows = { error: String(e?.message ?? e) };
      }
    }
    result.import = {
      scanRequestMs: scanMs,
      scanResult: scanRes?.data ?? scanRes,
      metadataCompleteMs: metaMs,
      metadataCompleted: metaCompleted,
      totalSamples: dbStats?.total ?? null,
      sampleRow: sample ? {
        fileName: sample.fileName, duration: sample.duration, sampleRate: sample.sampleRate,
        bitRate: sample.bitRate, channels: sample.channels, bpm: sample.bpm, key: sample.key,
        hasWaveform: Boolean(sample.waveformData), tags: sample.tags ?? null,
        featureVectorLength: sample.featureVector ? JSON.parse(sample.featureVector).length : null,
      } : null,
      metaEvents: await cdp.eval('window.__bench.progress.length'),
    };
  }
  const settleMs = Number(arg('settle-ms', 0));
  if (settleMs > 0) await sleep(settleMs);
  result.rendererErrors = cdp.events.slice(0, 20);
  cdp.close();
} catch (e) {
  result.error = String(e?.stack ?? e);
} finally {
  killTree(child.pid);
}

const text = logs.join('');
result.perfLogs = text.split(/\r?\n/).filter((l) => /\[Performance\]|\[Perf\]|\[DB\] Init|\[FTS\]|\[MetadataJob\]|metadata-job|\[PythonSetup\] Starting/.test(l)).slice(0, 60);
result.wallMs = Math.round(performance.now() - t0);
console.log(JSON.stringify(result, null, 2));
if (spawnError) console.error('spawn error', spawnError);
process.exit(0);

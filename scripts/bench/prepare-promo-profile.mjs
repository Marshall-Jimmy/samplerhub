// Prepare a pre-populated demo profile (330+ files imported, onboarding done, online enabled,
// Splice agreement NOT yet accepted so the promo can show lock -> consent -> direct search).
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..', '..');
const testdata = path.resolve(root, '..', '.testdata');
const prepDir = path.join(testdata, 'promo-prep-userdata');
const lib1 = path.join(testdata, 'demo-library');
const electronExe = path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

fs.rmSync(prepDir, { recursive: true, force: true });
fs.mkdirSync(prepDir, { recursive: true });
fs.writeFileSync(path.join(prepDir, 'python-setup-status.json'), JSON.stringify({ pythonChecked: true, pythonAvailable: true, dependenciesInstalled: true }));
const port = await new Promise((resolve) => {
  const srv = net.createServer();
  srv.listen(0, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => resolve(p)); });
});

const child = spawn(electronExe, ['.', `--user-data-dir=${prepDir}`, '--no-sandbox', `--remote-debugging-port=${port}`], {
  cwd: root,
  env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined, NODE_ENV: 'production' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let log = '';
child.stdout.on('data', d => { log += d.toString(); if (log.length > 20000) log = log.slice(-12000); });
child.stderr.on('data', d => { log += d.toString(); });

try {
  let page;
  for (let i = 0; i < 240; i++) {
    try { const l = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); page = l.find(t => t.type === 'page' && /index\.html/.test(t.url)); if (page) break; } catch {}
    await sleep(100);
  }
  if (!page) throw new Error('No CDP page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise(r => ws.addEventListener('open', r));
  let id = 0; const pend = new Map();
  ws.addEventListener('message', ev => { const m = JSON.parse(ev.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } });
  const send = (method, params = {}) => new Promise(r => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text);
    return r.result?.result?.value;
  };
  await send('Page.enable');
  await ev(`window.electronAPI && true`);
  await sleep(1500);

  for (let step = 0; step < 7; step++) {
    const c = await ev(`(() => {
      const b = Array.from(document.querySelectorAll('button')).filter(b => b.offsetParent !== null).reverse()
        .find(x => /^(Get Started|Next|Start Using|Finish|Complete|Done|开始|开始使用|下一步|完成)$/.test((x.textContent || '').trim()));
      if (!b) return false; b.click(); return true;
    })()`);
    await sleep(350);
    if (!c) break;
  }

  await ev(`Array.from(document.querySelectorAll('button')).find(x => /^(设置|Settings)$/.test(x.getAttribute('aria-label') || x.title || ''))?.click(); true`);
  await sleep(600);
  await ev(`(() => {
    const sw = Array.from(document.querySelectorAll('.ant-switch, [role="switch"]')).find(s => /^(在线采样浏览|Online Sample Browsing)$/.test((s.parentElement?.innerText || '').trim()));
    if (sw && sw.getAttribute('aria-checked') !== 'true') sw.click(); return true;
  })()`);
  await sleep(300);
  await ev(`document.querySelector('[data-settings-close]')?.click(); document.querySelector('.ant-modal-close')?.click(); true`);
  await sleep(400);

  await ev(`window.electronAPI.invoke('scan:start', { folderPath: ${JSON.stringify(lib1)} })`);
  let total = 0;
  for (let i = 0; i < 120; i++) {
    await sleep(500);
    total = await ev(`window.electronAPI.invoke('samples:getPaginated', { offset: 0, limit: 1 }).then(r => r?.data?.total ?? r?.total ?? 0)`);
    if (total >= 320) break;
  }
  console.log('Scanned total:', total);
  // Give background waveform/feature analysis time to populate waveforms and BPM/key
  await sleep(18000);
  const stats = await ev(`window.electronAPI.invoke('samples:getPaginated', { offset: 0, limit: 40 }).then(r => {
    const d = r?.data ?? r;
    const rows = d?.samples ?? d?.items ?? d?.rows ?? [];
    return {
      total: d?.total,
      keys: rows[0] ? Object.keys(rows[0]).slice(0, 25) : [],
      withBpm: rows.filter(x => x.bpm).length,
      withKey: rows.filter(x => x.key).length,
      sampleRow: rows.slice(0, 3).map(x => ({ fileName: x.fileName, duration: x.duration, bpm: x.bpm, key: x.key, filePath: x.filePath, hasWave: !!x.waveformData })),
    };
  })`);
  const ag = await ev(`window.electronAPI.invoke('online:channelAgreementStatus', { channel: 'splice' })`);
  console.log('Prep stats:', JSON.stringify(stats, null, 2), 'agreement:', JSON.stringify(ag?.data ?? ag));
} finally {
  try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
}
await sleep(1000);
console.log('Prep profile ready at', prepDir);
process.exit(0);

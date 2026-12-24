/**
 * End-to-end verification for:
 *  1. Embedded pitch shifter (library detail + online card popover), tempo-preserving WAV export,
 *     filename musical-key synchronization, staged drag token & real main-process startDrag routing.
 *  2. AI sample finder: builtin genre knowledge base (afrobeat -> real local samples, rotate, preview,
 *     pack playlist) AND live OpenAI-compatible HTTP API (mock server verifying auth & payload, custom
 *     genre plan rendering), plus settings AI tab connection test button.
 */
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '../..');
const workspace = path.resolve(root, '..');
const testdata = path.join(workspace, '.testdata');
const outDir = path.join(testdata, 'ui-audit', 'pitch-ai-e2e');
fs.mkdirSync(outDir, { recursive: true });
const logFile = path.join(testdata, 'pitch-ai-e2e-progress.log');
fs.writeFileSync(logFile, 'start\n');
const trace = (m) => { try { fs.appendFileSync(logFile, new Date().toISOString().slice(11, 19) + ' ' + m + '\n'); } catch {} };

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// ── Mock OpenAI-compatible API server ──
const apiHits = [];
let failNextPlan = false;
const mockServer = http.createServer((req, res) => {
  let body = '';
  req.on('data', chunk => { body += chunk.toString('utf8'); });
  req.on('end', () => {
    try {
      const json = body ? JSON.parse(body) : {};
      apiHits.push({ url: req.url, auth: req.headers.authorization || '', model: json.model, jsonMode: !!json.response_format, body: json });
      const lastUser = [...(json.messages || [])].reverse().find(m => m.role === 'user')?.content || '';
      const cors = { 'Content-Type': 'application/json' };
      if (lastUser.includes('请只回复两个字')) {
        res.writeHead(200, cors);
        res.end(JSON.stringify({ id: 'chatcmpl-mock', object: 'chat.completion', model: json.model, choices: [{ index: 0, message: { role: 'assistant', content: '正常' }, finish_reason: 'stop' }] }));
        return;
      }
      if (failNextPlan) {
        res.writeHead(500, cors);
        res.end(JSON.stringify({ error: { message: 'Simulated provider outage' } }));
        return;
      }
      const plan = {
        genre: 'Rainy Future Garage',
        genreZh: '雨夜未来车库',
        summary: '潮湿深邃的和弦铺底与跳跃 2-step 鼓组，伴随空洞人声切片营造雨夜车窗氛围。',
        bpm: 132, bpmRange: [130, 135], keys: ['Amin', 'Cmin', 'Dmin'],
        grooveTips: ['军鼓放在 2.5 拍错位形成车库摇摆', '和弦低通滤波控制在 1.5kHz 营造闷湿空气感'],
        groups: [
          { title: '车库弹性底鼓', role: 'kick', type: 'oneshot', keywords: ['kick'], pitchMatched: false },
          { title: '2-step 打击律动', role: 'perc', type: 'loop', keywords: ['perc loop', 'drum loop'], pitchMatched: false },
          { title: '雨夜和弦铺底', role: 'melody', type: 'loop', keywords: ['chord loop', 'keys loop', 'synth loop'], pitchMatched: true },
          { title: '深沉贝斯线', role: 'bass', type: 'loop', keywords: ['bass loop', 'bass'], pitchMatched: true },
          { title: '空洞人声切片', role: 'vocal', type: 'any', keywords: ['vocal', 'voice'], pitchMatched: false },
        ],
      };
      res.writeHead(200, cors);
      res.end(JSON.stringify({
        id: 'chatcmpl-music', object: 'chat.completion', model: json.model,
        choices: [{ index: 0, message: { role: 'assistant', content: '```json\n' + JSON.stringify(plan, null, 2) + '\n```' }, finish_reason: 'stop' }],
      }));
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: String(e) } }));
    }
  });
});
await new Promise(r => mockServer.listen(0, '127.0.0.1', r));
const mockPort = mockServer.address().port;
trace('mock server listening on ' + mockPort);

// ── Start Electron ──
const userDataDir = path.join(testdata, `pitch-ai-ud-${Date.now()}`);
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
  stdio: ['ignore', 'pipe', 'pipe'],
});
let mainLogs = '';
child.stdout.on('data', d => { mainLogs += d.toString(); });
child.stderr.on('data', d => { mainLogs += d.toString(); });

class CDP {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.errors = [];
    this.ready = new Promise(r => this.ws.addEventListener('open', r, { once: true }));
    this.ws.addEventListener('message', (e) => {
      const m = JSON.parse(e.data);
      if (m.id && this.pending.has(m.id)) { this.pending.get(m.id)(m); this.pending.delete(m.id); }
      if (m.method === 'Runtime.exceptionThrown') this.errors.push(m.params?.exceptionDetails?.exception?.description || m.params?.exceptionDetails?.text || 'error');
    });
  }
  async send(method, params = {}, timeoutMs = 25000) {
    await this.ready;
    const id = ++this.id;
    const p = new Promise((resolve, reject) => {
      const t = setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('CDP timeout ' + method)); } }, timeoutMs);
      this.pending.set(id, (m) => { clearTimeout(t); if (m.error) reject(new Error(m.error.message)); else resolve(m.result); });
    });
    this.ws.send(JSON.stringify({ id, method, params }));
    return p;
  }
  async ev(expression) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result?.value;
  }
  async shot(name, clip) {
    const params = { format: 'png' };
    if (clip) params.clip = clip;
    const res = await this.send('Page.captureScreenshot', params);
    fs.writeFileSync(path.join(outDir, name), Buffer.from(res.data, 'base64'));
    trace('shot ' + name);
    console.log('[shot]', name);
  }
  close() { try { this.ws.close(); } catch {} }
}

async function waitFor(fn, timeoutMs = 20000, interval = 300) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const v = await fn();
      if (v) return v;
    } catch {}
    await sleep(interval);
  }
  return null;
}

function releaseOsDrag() {
  try {
    execFileSync('python', ['-c', 'import ctypes,time;u=ctypes.windll.user32;u.keybd_event(27,0,0,0);u.keybd_event(27,0,2,0);u.mouse_event(4,0,0,0,0);time.sleep(0.08);u.keybd_event(27,0,0,0);u.keybd_event(27,0,2,0)'], { stdio: 'ignore', timeout: 3000 });
  } catch {}
}

function findWavByName(rootDir, targetName) {
  if (!fs.existsSync(rootDir)) return null;
  const entries = fs.readdirSync(rootDir, { withFileTypes: true });
  for (const e of entries) {
    const full = path.join(rootDir, e.name);
    if (e.isDirectory()) {
      const r = findWavByName(full, targetName);
      if (r) return r;
    } else if (e.name === targetName) {
      return full;
    }
  }
  return null;
}

function inspectWavPcm16(buf) {
  const fmtChannels = buf.readUInt16LE(22);
  const sampleRate = buf.readUInt32LE(24);
  const bits = buf.readUInt16LE(34);
  // Locate data chunk robustly
  let off = 12;
  let dataOffset = 44, dataSize = buf.length - 44;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const sz = buf.readUInt32LE(off + 4);
    if (id === 'data') { dataOffset = off + 8; dataSize = Math.min(sz, buf.length - dataOffset); break; }
    off += 8 + sz;
  }
  const bytesPerSample = bits / 8;
  const frames = Math.floor(dataSize / (bytesPerSample * fmtChannels));
  const duration = frames / sampleRate;
  const ch0 = new Float64Array(frames);
  let sumAbs = 0;
  for (let i = 0; i < frames; i++) {
    const v = buf.readInt16LE(dataOffset + i * bytesPerSample * fmtChannels) / 32768;
    ch0[i] = v;
    sumAbs += Math.abs(v);
  }
  // Rising zero-crossing frequency estimate in middle half
  const s = Math.floor(frames * 0.25), e = Math.floor(frames * 0.75);
  let crossings = 0;
  for (let i = s + 1; i < e; i++) if (ch0[i - 1] <= 0 && ch0[i] > 0) crossings++;
  const spanSec = (e - s) / sampleRate;
  const zcFreq = spanSec > 0 ? crossings / spanSec : 0;
  return { fmtChannels, sampleRate, bits, frames, duration, avgAbs: sumAbs / Math.max(1, frames), zcFreq };
}

const result = { steps: {}, rendererErrors: [] };

try {
  const mainTarget = await waitFor(async () => {
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    return list.find(t => t.url.includes('index.html') && !t.url.includes('tool='));
  }, 30000, 300);
  if (!mainTarget) throw new Error('Main window not found');

  const main = new CDP(mainTarget.webSocketDebuggerUrl);
  await main.ready;
  await main.send('Page.enable');
  await main.send('Runtime.enable');
  main.ev(`window.__errs = []; window.addEventListener('error', e => window.__errs.push(String(e.message))); true`);

  await main.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await main.ev(`(() => {
    const raw = JSON.parse(localStorage.getItem('samplerhub-settings') || '{"state":{}}');
    raw.state.theme = 'glass-light';
    raw.state.hasCompletedOnboarding = true;
    raw.state.onlineSampleEnabled = true;
    raw.state.aiConfig = { provider: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: '', model: 'gpt-4o-mini' };
    localStorage.setItem('samplerhub-settings', JSON.stringify(raw));
    return true;
  })()`);
  await main.send('Page.reload');
  await waitFor(() => main.ev(`document.querySelectorAll('[role="listitem"][data-motion-row]').length > 5`), 25000);
  await sleep(2500);
  await main.ev(`document.getElementById('app-loading-wrap')?.remove(); true`);

  // ════════════════════════════════════════════════
  // PART A: Local embedded pitch shifter
  // ════════════════════════════════════════════════
  trace('PART A: local pitch transposer');
  // Search library for samples with key "Amin" in filename or key column
  await main.ev(`(() => {
    const input = document.querySelector('.ui-library input.ant-input');
    if (!input) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, 'Amin');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await sleep(1800);

  // Open detail panel directly via the LibraryPage custom detail event using first matching sample id
  const openedId = await main.ev(`(() => {
    const card = document.querySelector('[data-sample-card]');
    if (!card) return null;
    const id = parseInt(card.getAttribute('data-sample-card'), 10);
    window.dispatchEvent(new CustomEvent('samplerhub:open-sample-detail', { detail: { sampleId: id } }));
    return id;
  })()`);
  trace('dispatched open detail for sample ' + openedId);
  const pitchCardReady = await waitFor(() => main.ev(`!!document.querySelector('[data-pitch-transposer^="local:"]')`), 10000);
  result.steps.detailPitchCardVisible = !!pitchCardReady;

  // Turn off autoPreview for deterministic step clicks
  await main.ev(`document.querySelector('[data-pitch-transposer] [aria-pressed]')?.getAttribute('aria-pressed') === 'true' && document.querySelector('[data-pitch-transposer] .card button, [data-pitch-transposer] button')?.click(); true`);
  // Click autoPreview toggle by title
  await main.ev(`Array.from(document.querySelectorAll('[data-pitch-transposer] button')).find(b => (b.title || '') === '调整变调后自动试听效果')?.click(); true`);
  await sleep(150);

  const origInfo = await main.ev(`(() => {
    const panel = document.querySelector('.ui-detail-panel');
    const h2 = panel.querySelector('h2');
    const pitchCard = panel.querySelector('[data-pitch-transposer]');
    const targetLabel = pitchCard.querySelector('[data-pitch-target-label]').textContent;
    return { fileName: h2.textContent, pitchKey: pitchCard.getAttribute('data-pitch-transposer'), initialTargetLabel: targetLabel };
  })()`);
  result.steps.localOriginalInfo = origInfo;
  trace('local original: ' + JSON.stringify(origInfo));

  // Click target note "C" in 12-note grid (Amin -> Cmin = +3 semitones smart calculation!)
  await main.ev(`(() => {
    const card = document.querySelector('[data-pitch-transposer]');
    const btns = Array.from(card.querySelectorAll('[role="group"] button'));
    const cBtn = btns.find(b => b.textContent.trim() === 'C');
    cBtn.click();
    return true;
  })()`);
  await sleep(300);

  // Read updated labels & export name
  const afterPitchUi = await main.ev(`(() => {
    const card = document.querySelector('[data-pitch-transposer]');
    const handle = card.querySelector('[data-pitch-drag-handle]');
    return {
      targetLabel: card.querySelector('[data-pitch-target-label]').textContent,
      exportName: handle.getAttribute('data-export-name'),
      semiBadge: card.querySelector('[data-pitch-transposer] [class*="semiBadge"]')?.textContent || card.textContent.match(/[+-]\\d+ st/)?.[0] || '',
    };
  })()`);
  result.steps.localAfterSelectC = afterPitchUi;

  // Wait for staged WAV token
  const dragReadyInfo = await waitFor(() => main.ev(`(() => {
    const h = document.querySelector('[data-pitch-transposer] [data-pitch-drag-handle]');
    if (h && h.getAttribute('data-drag-ready') === 'true' && h.getAttribute('data-drag-token')) {
      return { token: h.getAttribute('data-drag-token'), exportName: h.getAttribute('data-export-name') };
    }
    return null;
  })()`), 20000, 300);
  result.steps.pitchedTokenReady = !!dragReadyInfo;
  trace('pitched drag token ready: ' + !!dragReadyInfo);

  // Inspect staged WAV file on disk (actual file that will be dropped into DAW)
  const stagingRoot = path.join(userDataDir, 'online-drag-cache', 'custom-wav');
  const wavPath = dragReadyInfo ? findWavByName(stagingRoot, dragReadyInfo.exportName) : null;
  if (wavPath) {
    const pcm = inspectWavPcm16(fs.readFileSync(wavPath));
    result.steps.stagedWavInspection = {
      fileName: path.basename(wavPath),
      bits: pcm.bits,
      channels: pcm.fmtChannels,
      sampleRate: pcm.sampleRate,
      durationSec: +pcm.duration.toFixed(4),
      avgAbs: +pcm.avgAbs.toFixed(4),
      monoZeroCrossingFreq: +pcm.zcFreq.toFixed(1),
    };
    trace('staged wav inspected: ' + JSON.stringify(result.steps.stagedWavInspection));
  } else {
    result.steps.stagedWavInspection = null;
  }

  await sleep(500);
  const clip = await main.ev(`(() => {
    const el = document.querySelector('[data-pitch-transposer]');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left - 10, y: r.top - 10, width: r.width + 20, height: r.height + 20, scale: 2 };
  })()`);
  if (clip) await main.shot('pitch-card-closeup.png', clip);
  await main.shot('pitch-local-detail.png');

  // Trigger real main-process startDrag via token and release OLE modal session
  if (dragReadyInfo) {
    mainLogs = '';
    await main.ev(`window.electronAPI.send('drag:start-prepared', { token: '${dragReadyInfo.token}' }); true`);
    setTimeout(releaseOsDrag, 500);
    await sleep(1600);
    releaseOsDrag();
    result.steps.nativeDragPreparedLog = mainLogs.split('\n').filter(l => l.includes('startDrag(online-prepared)')).slice(-2);
  }

  // Close & reopen detail to keep test clean, take screenshots of pitch card + detail view

  main.close();

  // Reconnect fresh CDP after startDrag in case socket blocked briefly
  const main2Target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(t => t.url.includes('index.html') && !t.url.includes('tool='));
  const main2 = new CDP(main2Target.webSocketDebuggerUrl);
  await main2.ready;
  await main2.send('Page.enable');
  await main2.send('Runtime.enable');

  // ════════════════════════════════════════════════
  // PART B: Online pitch popover
  // ════════════════════════════════════════════════
  trace('PART B: online pitch popover');
  await main2.ev(`Array.from(document.querySelectorAll('button')).find(b => (b.getAttribute('aria-label')||'') === '在线采样')?.click(); true`);
  await sleep(1500);
  const locked = await main2.ev(`!!document.querySelector('[data-splice-lock]')`);
  if (locked) {
    await main2.ev(`document.querySelector('[data-splice-lock] button')?.click(); true`);
    await sleep(1000);
    await main2.ev(`(() => { const cb = Array.from(document.querySelectorAll('label, div')).filter(d => (d.textContent || '').includes('我已阅读')).sort((a,b) => a.innerText.length - b.innerText.length)[0]; cb?.click(); return true; })()`);
    await sleep(400);
    await main2.ev(`document.querySelector('[data-agreement-accept]')?.click(); true`);
    await waitFor(() => main2.ev(`document.querySelectorAll('[data-sample-card]').length > 2`), 25000);
  }
  await sleep(1500);
  await main2.ev(`document.querySelector('[data-pitch-trigger]')?.click(); true`);
  const onlinePitchOpen = await waitFor(() => main2.ev(`!!document.querySelector('.pitch-transposer-popover [data-pitch-transposer]')`), 5000);
  result.steps.onlinePitchPopoverOpened = !!onlinePitchOpen;
  if (onlinePitchOpen) {
    await sleep(300);
    await main2.shot('pitch-online-popover.png');
    // Pick target note C in popover
    await main2.ev(`(() => {
      const card = document.querySelector('.pitch-transposer-popover [data-pitch-transposer]');
      const btns = Array.from(card.querySelectorAll('[role="group"] button'));
      btns.find(b => b.textContent.trim() === 'C')?.click();
      return true;
    })()`);
    await sleep(1200);
    result.steps.onlinePopoverAfterC = await main2.ev(`(() => {
      const card = document.querySelector('.pitch-transposer-popover [data-pitch-transposer]');
      return card ? card.querySelector('[data-pitch-target-label]')?.textContent : null;
    })()`);
    await main2.ev(`document.body.click(); true`);
  }

  // ════════════════════════════════════════════════
  // PART C: AI finder — builtin knowledge base
  // ════════════════════════════════════════════════
  trace('PART C: AI finder builtin afrobeat');
  await main2.ev(`Array.from(document.querySelectorAll('button')).find(b => (b.getAttribute('aria-label')||'') === 'AI 选样')?.click(); true`);
  await waitFor(() => main2.ev(`!!document.querySelector('[data-ai-finder]')`), 8000);

  await main2.ev(`(() => {
    const input = document.querySelector('[data-ai-prompt-input]');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, '我想做个 afrobeat');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await sleep(150);
  await main2.ev(`document.querySelector('[data-ai-analyze-btn]')?.click(); true`);

  const builtinReady = await waitFor(() => main2.ev(`(() => {
    const card = document.querySelector('[data-ai-plan-card]');
    const cards = document.querySelectorAll('[data-ai-sample-card]');
    const loading = document.body.innerText.includes('正在曲库中按分层关键词');
    return (card && cards.length > 0 && !loading) ? cards.length : 0;
  })()`), 30000, 400);

  result.steps.aiBuiltinAfrobeat = await main2.ev(`(() => {
    const title = document.querySelector('[data-ai-plan-card] h2')?.textContent || '';
    const groups = document.querySelectorAll('[data-ai-group]').length;
    const cards = document.querySelectorAll('[data-ai-sample-card]').length;
    return { title, groups, sampleCards: cards };
  })()`);
  trace('ai builtin afrobeat: ' + JSON.stringify(result.steps.aiBuiltinAfrobeat) + ' firstWait=' + builtinReady);

  // Rotate batch on group 0
  const firstBefore = await main2.eval ? null : null;
  const beforeIds = await main2.ev(`Array.from(document.querySelectorAll('[data-ai-group="0"] [data-ai-sample-card]')).map(e => e.getAttribute('data-ai-sample-card'))`);
  await main2.ev(`(() => {
    const g0 = document.querySelector('[data-ai-group="0"]');
    const btn = Array.from(g0.querySelectorAll('button')).find(b => b.textContent.trim() === '换一批');
    if (btn) btn.click();
    return !!btn;
  })()`);
  await sleep(300);
  const afterIds = await main2.ev(`Array.from(document.querySelectorAll('[data-ai-group="0"] [data-ai-sample-card]')).map(e => e.getAttribute('data-ai-sample-card'))`);
  result.steps.aiRotateChangesBatch = beforeIds.length === 0 ? false : JSON.stringify(beforeIds) !== JSON.stringify(afterIds);

  // Preview first card
  await main2.ev(`document.querySelector('[data-ai-sample-card] button[aria-label^="播放采样"]')?.click(); true`);
  await sleep(1000);
  result.steps.aiCardPreviewPlaying = await main2.ev(`(() => {
    const pb = document.querySelector('.ui-playerbar');
    return pb ? pb.textContent.slice(0, 90) : '';
  })()`);

  // Pack into playlist
  await main2.ev(`document.querySelector('[data-ai-pack-playlist]')?.click(); true`);
  const packedOk = await waitFor(() => main2.ev(`(document.querySelector('[data-ai-pack-playlist]')?.textContent || '').includes('已打包')`), 12000, 300);
  result.steps.aiPlaylistPacked = !!packedOk;
  await sleep(500);
  await main2.shot('ai-afrobeat-builtin.png');

  // ════════════════════════════════════════════════
  // PART D: AI live API via Settings tab + custom prompt + failure fallback
  // ════════════════════════════════════════════════
  trace('PART D: AI live API + settings connection test');
  // Open settings modal via toolbar gear (aria-label includes 设置)
  await main2.ev(`Array.from(document.querySelectorAll('button')).find(b => (b.getAttribute('aria-label')||'').includes('设置'))?.click(); true`);
  await waitFor(() => main2.ev(`!!document.getElementById('tab-ai')`), 8000);
  await main2.ev(`document.getElementById('tab-ai')?.click(); true`);
  await waitFor(() => main2.ev(`!!document.querySelector('[data-ai-settings]')`), 5000);

  // Pick custom preset button then fill Base URL / Key / Model
  await main2.ev(`(() => {
    const btns = Array.from(document.querySelectorAll('[data-ai-settings] button'));
    btns.find(b => b.textContent.includes('自定义 OpenAI'))?.click();
    return true;
  })()`);
  await sleep(200);

  const setInputByAria = (label, value) => `(() => {
    const input = document.querySelector('[aria-label="${label}"]');
    if (!input) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, '${value}');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`;
  await main2.ev(setInputByAria('AI Base URL', `http://127.0.0.1:${mockPort}/v1`));
  await main2.ev(setInputByAria('AI API Key', 'sk-e2e-secret-key-98765'));
  await main2.ev(setInputByAria('AI Model', 'mock-music-gpt-pro'));
  await sleep(200);

  await main2.ev(`document.querySelector('[data-ai-test-connection]')?.click(); true`);
  const connResult = await waitFor(() => main2.ev(`(() => {
    const el = document.querySelector('[data-ai-test-result]');
    return el ? el.textContent : null;
  })()`), 15000, 300);
  result.steps.aiTestConnectionResult = connResult;
  await main2.shot('settings-ai-test-connected.png');
  await main2.ev(`document.querySelector('[data-settings-close]')?.click(); true`);
  await sleep(600);

  // Check mock server captured test request with Bearer key
  result.steps.mockReceivedPingWithAuth = apiHits.some(h => h.auth === 'Bearer sk-e2e-secret-key-98765' && h.model === 'mock-music-gpt-pro');

  // Now run AI finder with live API
  await main2.ev(`Array.from(document.querySelectorAll('button')).find(b => (b.getAttribute('aria-label')||'') === 'AI 选样')?.click(); true`);
  await sleep(800);
  await main2.ev(`(() => {
    const input = document.querySelector('[data-ai-prompt-input]');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, '我想做个雨夜开车感觉的 future garage');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await sleep(150);
  await main2.ev(`document.querySelector('[data-ai-analyze-btn]')?.click(); true`);

  const livePlanReady = await waitFor(() => main2.ev(`(() => {
    const card = document.querySelector('[data-ai-plan-card]');
    const title = card?.querySelector('h2')?.textContent || '';
    const loading = document.body.innerText.includes('正在曲库中按分层关键词');
    if (title.includes('Rainy Future Garage') && !loading) {
      const cards = document.querySelectorAll('[data-ai-sample-card]').length;
      return { title, cards, badge: card.querySelector('[class*="sourceBadge"]')?.textContent || '' };
    }
    return null;
  })()`), 25000, 400);
  result.steps.aiLiveApiPlan = livePlanReady;
  result.steps.mockReceivedPlanRequest = apiHits.some(h => h.jsonMode === true && JSON.stringify(h.body.messages || []).includes('future garage'));
  await sleep(600);
  await main2.shot('ai-live-api-future-garage.png');

  // Failure fallback test: point baseUrl to dead port and verify graceful fallback to builtin
  trace('PART D2: AI outage fallback');
  await main2.ev(`(() => {
    const raw = JSON.parse(localStorage.getItem('samplerhub-settings'));
    raw.state.aiConfig.baseUrl = 'http://127.0.0.1:1/v1';
    localStorage.setItem('samplerhub-settings', JSON.stringify(raw));
    // Force zustand in-memory store sync via storage reload on next settings read: use settings UI instead
    return true;
  })()`);
  await main2.ev(`Array.from(document.querySelectorAll('button')).find(b => (b.getAttribute('aria-label')||'').includes('设置'))?.click(); true`);
  await waitFor(() => main2.ev(`!!document.getElementById('tab-ai')`), 6000);
  await main2.ev(`document.getElementById('tab-ai')?.click(); true`);
  await sleep(500);
  await main2.ev(setInputByAria('AI Base URL', 'http://127.0.0.1:1/v1'));
  await sleep(200);
  await main2.ev(`document.querySelector('[data-settings-close]')?.click(); true`);
  await sleep(400);

  await main2.ev(`(() => {
    const input = document.querySelector('[data-ai-prompt-input]');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, '我想做个 afrobeat');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await sleep(150);
  await main2.ev(`document.querySelector('[data-ai-analyze-btn]')?.click(); true`);

  const fallbackReady = await waitFor(() => main2.ev(`(() => {
    const card = document.querySelector('[data-ai-plan-card]');
    const badge = card?.querySelector('[class*="sourceBadge"]')?.textContent || '';
    const loading = document.body.innerText.includes('正在曲库中按分层关键词') || document.body.innerText.includes('AI 分析风格中');
    const cards = document.querySelectorAll('[data-ai-sample-card]').length;
    return (!loading && badge.includes('曲风知识库') && cards > 0) ? { badge, cards, title: card.querySelector('h2')?.textContent } : null;
  })()`), 30000, 500);
  result.steps.aiOutageFallback = fallbackReady;

  result.rendererErrors = await main2.ev(`window.__errs || []`);
  main2.close();
  trace('ALL DONE');
  console.log('RESULT_JSON:' + JSON.stringify(result, null, 2));
} catch (err) {
  console.error('E2E FAILED:', err);
  console.log('PARTIAL_RESULT:' + JSON.stringify(result, null, 2));
} finally {
  mockServer.close();
  try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
  process.exit(0);
}

// Full-app visual audit: captures screenshots of every major page, modal, tool window and theme.
// Usage: node scripts/bench/ui-visual-audit.mjs --label before [--width 1440] [--height 900] [--only subset]
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..', '..');
const args = process.argv.slice(2);
const arg = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : def;
};
const label = arg('label', 'audit');
const VW = Number(arg('width', 1440));
const VH = Number(arg('height', 900));
const only = (arg('only', '') || '').split(',').filter(Boolean);

const testdata = path.resolve(root, '..', '.testdata');
const outDir = path.join(testdata, 'ui-audit', label);
// keep existing files and overwrite per-shot
fs.mkdirSync(outDir, { recursive: true });

const srcUserData = path.join(testdata, 'promo-prep-userdata');
const userDataDir = path.join(testdata, `ui-audit-ud-${label}-${Date.now()}`);
fs.cpSync(srcUserData, userDataDir, { recursive: true });
fs.writeFileSync(path.join(userDataDir, 'python-setup-status.json'), JSON.stringify({ pythonChecked: true, pythonAvailable: true, dependenciesInstalled: true }));

const port = await new Promise(r => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const electronBin = path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe');
const child = spawn(electronBin, ['.', `--user-data-dir=${userDataDir}`, '--no-sandbox', `--remote-debugging-port=${port}`], {
  cwd: root,
  env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined, NODE_ENV: 'production' },
  stdio: 'ignore',
});

const sleep = ms => new Promise(r => setTimeout(r, ms));
const errors = [];

async function connectPage(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise(r => ws.addEventListener('open', r, { once: true }));
  let id = 0; const pend = new Map();
  ws.addEventListener('message', ev => {
    const m = JSON.parse(ev.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m.result || {}); pend.delete(m.id); }
    else if (m.method === 'Runtime.exceptionThrown') {
      errors.push(m.params?.exceptionDetails?.exception?.description || m.params?.exceptionDetails?.text || 'exception');
    }
  });
  const send = (method, params = {}) => new Promise(r => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) return { __error: r.exceptionDetails.exception?.description || r.exceptionDetails.text };
    return r.result?.value;
  };
  return { send, ev, ws };
}

async function waitTarget(match, timeoutMs = 30000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const page = list.find(t => t.type === 'page' && match(t.url));
      if (page) return page;
    } catch {}
    await sleep(200);
  }
  throw new Error('target not found');
}

const wanted = (group) => only.length === 0 || only.includes(group);

try {
  const mainTarget = await waitTarget(u => /index\.html/.test(u) && !u.includes('tool='));
  const main = await connectPage(mainTarget.webSocketDebuggerUrl);
  await main.send('Page.enable');
  await main.send('Runtime.enable');
  await main.send('Emulation.setDeviceMetricsOverride', { width: VW, height: VH, deviceScaleFactor: 1, mobile: false });

  const shot = async (name) => {
    await main.send('Page.bringToFront').catch(() => {});
    await sleep(220);
    const r = await main.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(outDir, `${name}.png`), Buffer.from(r.data, 'base64'));
    console.log('[shot]', `${name}.png`);
  };

  const click = async (sel) => main.ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.click(); return true; })()`);
  const clickText = async (text, tag = 'button') => main.ev(`(() => {
    const els = Array.from(document.querySelectorAll(${JSON.stringify(tag)})).filter(e => e.offsetParent !== null && ((e.textContent || '').trim() === ${JSON.stringify(text)} || (e.textContent || '').trim().startsWith(${JSON.stringify(text)})));
    if (!els.length) return false; els[0].click(); return true;
  })()`);

  const setTheme = async (theme) => {
    await main.ev(`(() => {
      try {
        const raw = JSON.parse(localStorage.getItem('samplerhub-settings') || '{"state":{}}');
        raw.state.theme = ${JSON.stringify(theme)};
        localStorage.setItem('samplerhub-settings', JSON.stringify(raw));
      } catch {}
      return true;
    })()`);
    // Trigger store update via GeneralTab or storage event -> safest is clicking through settings theme card if open, or reload
    await main.send('Page.reload');
    await sleep(500);
    await waitReady();
    await sleep(800);
    await main.ev(`localStorage.setItem('ui-audit-skip-intro', '1'); true`);
  };

  // Enable online samples + skip intro animations via localStorage theme
  await main.ev(`(() => {
    const raw = JSON.parse(localStorage.getItem('samplerhub-settings') || '{"state":{}}');
    raw.state.onlineSampleEnabled = true;
    raw.state.hasCompletedOnboarding = true;
    raw.state.sidebarWidth = 256;
    raw.state.detailPanelWidth = 320;
    raw.state.listRowHeight = 52;
    raw.state.uiScale = 1;
    raw.state.theme = 'glass-light';
    raw.state.theme = 'glass-light';
    localStorage.setItem('samplerhub-settings', JSON.stringify(raw));
    return true;
  })()`);
  await main.send('Page.reload');
  // Wait until app ready (loader gone, rows rendered)
  for (let i = 0; i < 80; i++) {
    const ready = await main.ev(`document.querySelectorAll('[role="listitem"][data-motion-row]').length > 5 && !document.querySelector('[class*="loaderOverlay"], [class*="appLoader"]')`);
    if (ready === true) break;
    await sleep(300);
  }
  await sleep(2500);

  const waitReady = async () => {
    for (let i = 0; i < 100; i++) {
      await main.ev(`document.getElementById('app-loading-wrap')?.remove(); document.getElementById('app-loading-style')?.remove(); true`).catch(() => {});
      const ready = await main.ev(`document.querySelectorAll('[role="listitem"][data-motion-row], [class*="grid"] [class*="card"]').length > 5 && document.querySelectorAll('[role="listitem"][data-motion-row]').length > 5`);
      if (ready === true) { await sleep(700); return true; }
      await sleep(250);
    }
    return false;
  };

  await waitReady();
  await shot('01-library-list');
  if (wanted('library')) {

    // Hover first row
    await main.ev(`(() => { const r = document.querySelector('[role="listitem"][data-motion-row]'); const b = r?.querySelector('button[aria-label^="播放采样"]'); b?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); return true; })()`);
    await shot('02-library-list-hover');

    // Play first row & open detail panel
    await main.ev(`document.querySelector('button[aria-label^="播放采样"]')?.click(); true`);
    await sleep(800);
    const rowPt = await main.ev(`(() => { const r = document.querySelector('[role="listitem"][data-motion-row]'); if (!r) return null; const b = r.getBoundingClientRect(); return { x: Math.round(b.left + b.width * 0.55), y: Math.round(b.top + b.height / 2) }; })()`);
    if (rowPt) {
      await main.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rowPt.x, y: rowPt.y, buttons: 0 });
      await main.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: rowPt.x, y: rowPt.y, button: 'right', buttons: 2, clickCount: 1 });
      await main.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rowPt.x, y: rowPt.y, button: 'right', buttons: 0, clickCount: 1 });
    }
    await sleep(400);
    if (true) {
      await shot('03-context-menu');
    }
    await main.ev(`(() => {
      const items = Array.from(document.querySelectorAll('div, button, li, span')).filter(e => e.children.length === 0 || (e.textContent || '').trim().startsWith('查看详情'));
      const t = items.filter(e => (e.textContent || '').includes('查看详情')).sort((a, b) => (a.textContent.length - b.textContent.length))[0];
      if (t) t.click();
      return !!t;
    })()`);
    await sleep(1800);
    await shot('04-library-detail-playing');
    {
      const cr = await main.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: VH - 92, width: VW, height: 92, scale: 2 } });
      fs.writeFileSync(path.join(outDir, '04b-playerbar-closeup.png'), Buffer.from(cr.data, 'base64'));
      console.log('[shot] 04b-playerbar-closeup.png');
    }

    // Close detail panel
    await main.ev(`(() => { const btns = Array.from(document.querySelectorAll('button')).filter(b => b.offsetParent !== null && b.querySelector('.anticon-close')); btns[btns.length - 1]?.click(); return true; })()`);
    await sleep(500);

    // Grid view
    await click('[role="group"] button[aria-label="网格"], [role="group"] button[aria-label="Grid"]');
    await sleep(1000);
    await shot('05-library-grid');

    // Waveform view
    await click('[role="group"] button[aria-label="波形"], [role="group"] button[aria-label="Waveform"]');
    await sleep(1000);
    await shot('06-library-waveform');
    await click('[role="group"] button[aria-label="列表"], [role="group"] button[aria-label="List"]');
    await sleep(500);

    // Filter panel
    await click('button[aria-label="筛选"], button[aria-label="Filter"]');
    await sleep(700);
    await shot('07-filter-panel');
    await click('button[aria-label="筛选"], button[aria-label="Filter"]');
    await sleep(300);
  }

  if (wanted('themes')) {
    const themeMap = [['glass-dark', '原生深色'], ['aurora', '极光'], ['cyberpunk', '赛博朋克'], ['obsidian', '黑曜石'], ['glass-light', '原生浅色']];
    for (const [key, labelZh] of themeMap) {
      await click('[aria-label="设置"], [title="设置"]');
      await sleep(900);
      const ok = await clickText(labelZh, 'button');
      await sleep(600);
      await main.ev(`document.querySelector('[data-settings-close]')?.click(); document.querySelector('.ant-modal-close')?.click(); true`);
      await sleep(700);
      // Dismiss theme toast
      await main.ev(`document.querySelectorAll('.ant-message-notice, [data-sonner-toast]').forEach(e => e.remove()); true`);
      await shot(`theme-${key}-library`);
    }
  }

  if (wanted('online')) {
    await click('[aria-label="在线采样"]');
    if ((await click('[aria-label="在线采样"]')) === false) {
      await main.ev(`Array.from(document.querySelectorAll('button, [role="button"]')).find(e => (e.innerText || '').trim() === '在线采样')?.click(); true`);
    }
    await sleep(1500);
    await shot('08-online-locked');
    // Open agreement
    await click('[data-splice-lock] button');
    await sleep(1000);
    await shot('09-agreement-modal');
    // Accept
    await main.ev(`(() => {
      const cb = Array.from(document.querySelectorAll('label, div')).filter(d => (d.textContent || '').includes('我已阅读') || (d.textContent || '').includes('我已仔细阅读'));
      const target = cb.sort((a, b) => (a.innerText.length - b.innerText.length))[0];
      if (target) target.click();
      return !!target;
    })()`);
    await sleep(400);
    await click('[data-agreement-accept]');
    await sleep(4500);
    await shot('10-online-results');

    // Switch to Loop filter for BPM/Key badges and longer playback, then preview & seek into playing state
    await main.ev(`Array.from(document.querySelectorAll('button')).find(b => b.offsetParent !== null && (b.textContent || '').trim() === 'Loop')?.click(); true`);
    await sleep(3500);
    await shot('10b-online-loops');
    await main.ev(`document.querySelector('[data-sample-card] [data-preview-btn]')?.click(); true`);
    await sleep(2200);
    const canvasPt = await main.ev(`(() => { const c = document.querySelector('footer canvas, [class*="playerBar"] canvas, [class*="waveformContainer"] canvas'); if (!c) return null; const r = c.getBoundingClientRect(); return { x: r.left + r.width * 0.3, y: r.top + r.height / 2 }; })()`);
    if (canvasPt) {
      await main.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: canvasPt.x, y: canvasPt.y, button: 'left', buttons: 1, clickCount: 1 });
      await main.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: canvasPt.x, y: canvasPt.y, button: 'left', buttons: 0, clickCount: 1 });
    }
    await sleep(350);
    await shot('11-online-playing');

    // Autocomplete
    await main.ev(`(() => { const inp = document.querySelector('[data-online-search]'); if (!inp) return false; const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set; setter.call(inp, 'lofi'); inp.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    await sleep(1400);
    await shot('12-online-autocomplete');
  }

  if (wanted('settings')) {
    // Close any open dropdown
    await main.ev(`document.activeElement?.blur(); document.body.click(); true`);
    // Open settings via Toolbar button
    await click('[aria-label="设置"], [title="设置"]');
    await sleep(1000);
    await shot('20-settings-general');
    // Cycle settings tabs by text
    for (const [name, file] of [['快捷键', '21-settings-shortcuts'], ['模组', '23-settings-mods'], ['分类规则', '24-settings-rules']]) {
      const ok = await clickText(name, '.ant-tabs-tab-btn, button, div[role="tab"]');
      if (ok) { await sleep(700); await shot(file); }
    }
    await main.ev(`document.querySelector('[data-settings-close]')?.click(); document.querySelector('.ant-modal-close')?.click(); true`);
    await sleep(600);
  }

  if (wanted('layout')) {
    await click('[data-open-layout-customizer]');
    await sleep(900);
    await shot('25-layout-customizer');
    await click('[data-layout-cancel], [aria-label="Close"]');
    await main.ev(`Array.from(document.querySelectorAll('button')).find(b => (b.textContent || '').trim() === '取消')?.click(); true`);
    await sleep(500);
  }

  if (wanted('help-docs')) {
    await click('[aria-label="帮助"], [title="帮助"]');
    await sleep(900);
    await shot('26-help-modal');
    await main.ev(`document.querySelector('.ant-modal-wrap:last-child .ant-modal-close')?.click(); true`);
    await sleep(400);
    await click('[aria-label="文档"], [title="文档"], [aria-label*="文档"]');
    await sleep(900);
    await shot('27-docs-modal');
    await main.ev(`document.querySelector('.ant-modal button[aria-label="Close"]')?.click(); document.querySelector('.ant-modal-close')?.click(); true`);
    await sleep(400);
  }

  if (wanted('tools')) {
    await main.ev(`window.electronAPI.createPadWindow(); true`);
    const padTarget = await waitTarget(u => u.includes('tool=pad'), 20000).catch(() => null);
    if (padTarget) {
      const pad = await connectPage(padTarget.webSocketDebuggerUrl);
      await pad.send('Page.enable');
      await pad.send('Emulation.setDeviceMetricsOverride', { width: 900, height: 840, deviceScaleFactor: 1, mobile: false });
      await sleep(4000);
      // Light up a few pads via held keydown so screenshot shows active glow
      await pad.ev(`['q', 'w', 's', 'x'].forEach(k => window.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }))); true`);
      await sleep(350);
      const r = await pad.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(outDir, '30-pad-window.png'), Buffer.from(r.data, 'base64'));
      console.log('[shot] 30-pad-window.png');
      await pad.ev(`window.dispatchEvent(new KeyboardEvent('keyup', { key: 'q' })); window.dispatchEvent(new KeyboardEvent('keyup', { key: 'w' })); true`);
      pad.ws.close();
    }

    await main.ev(`window.electronAPI.createSequencerWindow(); true`);
    const seqTarget = await waitTarget(u => u.includes('tool=sequencer'), 20000).catch(() => null);
    if (seqTarget) {
      const seq = await connectPage(seqTarget.webSocketDebuggerUrl);
      await seq.send('Page.enable');
      await seq.send('Emulation.setDeviceMetricsOverride', { width: 1240, height: 800, deviceScaleFactor: 1, mobile: false });
      await sleep(4000);
      // Program Kick/Snare via click and Hi-Hat via REAL drag-painting (tests GarageBand paint & erase)
      await seq.ev(`(() => {
        const rows = Array.from(document.querySelectorAll('div')).filter(d => d.className && String(d.className).includes('trackRow'));
        const patterns = [[0,4,8,12], [4,12], null, [2,6,10,14], [0], [8]];
        rows.slice(0, patterns.length).forEach((row, ri) => {
          if (!patterns[ri]) return;
          const btns = Array.from(row.querySelectorAll('button')).filter(b => String(b.className).includes('stepButton'));
          patterns[ri].forEach(idx => { if (btns[idx]) btns[idx].click(); });
        });
        return rows.length;
      })()`);

      // Drag paint row 2 from step 0 to step 13 (press & move with button held)
      const row2Pts = await seq.ev(`(() => {
        const rows = Array.from(document.querySelectorAll('div')).filter(d => d.className && String(d.className).includes('trackRow'));
        const btns = Array.from(rows[2].querySelectorAll('button')).filter(b => String(b.className).includes('stepButton'));
        const r0 = btns[0].getBoundingClientRect();
        const r13 = btns[13].getBoundingClientRect();
        const r5 = btns[5].getBoundingClientRect();
        const r9 = btns[9].getBoundingClientRect();
        return { x0: r0.left + r0.width/2, y0: r0.top + r0.height/2, x13: r13.left + r13.width/2, x5: r5.left + r5.width/2, x9: r9.left + r9.width/2, r5y: r5.top + r5.height/2 };
      })()`);
      if (row2Pts) {
        await seq.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: row2Pts.x0, y: row2Pts.y0, button: 'left', buttons: 1, clickCount: 1 });
        for (let k = 1; k <= 13; k++) {
          const x = row2Pts.x0 + (row2Pts.x13 - row2Pts.x0) * (k / 13);
          await seq.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y: row2Pts.y0, button: 'left', buttons: 1 });
        }
        await seq.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: row2Pts.x13, y: row2Pts.y0, button: 'left', buttons: 0, clickCount: 1 });
        await sleep(250);
        const afterPaint = await seq.ev(`(() => { const rows = Array.from(document.querySelectorAll('div')).filter(d => d.className && String(d.className).includes('trackRow')); return Array.from(rows[2].querySelectorAll('button[aria-pressed="true"]')).filter(b => String(b.className).includes('stepButton')).length; })()`);
        // Erase steps 5..9 by pressing on active cell 5 and dragging to 9
        await seq.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: row2Pts.x5, y: row2Pts.r5y, button: 'left', buttons: 1, clickCount: 1 });
        for (let k = 1; k <= 6; k++) {
          const x = row2Pts.x5 + (row2Pts.x9 - row2Pts.x5) * (k / 6);
          await seq.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y: row2Pts.r5y, button: 'left', buttons: 1 });
        }
        await seq.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: row2Pts.x9, y: row2Pts.r5y, button: 'left', buttons: 0, clickCount: 1 });
        await sleep(250);
        const afterErase = await seq.ev(`(() => { const rows = Array.from(document.querySelectorAll('div')).filter(d => d.className && String(d.className).includes('trackRow')); return Array.from(rows[2].querySelectorAll('button[aria-pressed="true"]')).filter(b => String(b.className).includes('stepButton')).length; })()`);
        console.log('DRAG PAINT CHECK -> afterPaint(0..13)=', afterPaint, 'afterErase(5..9)=', afterErase);
      }

      // Measure actual row pitch of trackRows for compactness proof
      const rowPitch = await seq.ev(`(() => { const rows = Array.from(document.querySelectorAll('div')).filter(d => d.className && String(d.className).includes('trackRow')); if (rows.length < 2) return null; const a = rows[0].getBoundingClientRect(), b = rows[1].getBoundingClientRect(); return { rowHeight: a.height, pitch: b.top - a.top }; })()`);
      console.log('SEQ ROW PITCH:', JSON.stringify(rowPitch));

      await sleep(500);
      const r = await seq.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(outDir, '31-sequencer-window.png'), Buffer.from(r.data, 'base64'));
      console.log('[shot] 31-sequencer-window.png');
      seq.ws.close();
    }
  }

  console.log('ERRORS:', JSON.stringify(errors.slice(0, 10)));
} catch (e) {
  console.error('AUDIT ERROR:', e);
  process.exitCode = 1;
} finally {
  try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
}
process.exit();

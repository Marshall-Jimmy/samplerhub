// Captures computed styles (incl. transition / animation / hover states) of key controls
// before/after style-architecture refactors so motion and visuals stay bit-identical.
// Usage: node scripts/bench/ui-style-snapshot.mjs --label before
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..', '..');
const args = process.argv.slice(2);
const arg = (name, def) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : def; };
const label = arg('label', 'snapshot');

const testdata = path.resolve(root, '..', '.testdata');
const outDir = path.join(testdata, 'style-snapshots');
fs.mkdirSync(outDir, { recursive: true });

const srcUserData = path.join(testdata, 'promo-prep-userdata');
const userDataDir = path.join(testdata, `style-snap-ud-${Date.now()}`);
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

async function connectPage(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise(r => ws.addEventListener('open', r, { once: true }));
  let id = 0; const pend = new Map();
  ws.addEventListener('message', ev => {
    const m = JSON.parse(ev.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m.result || {}); pend.delete(m.id); }
  });
  const send = (method, params = {}) => new Promise(r => {
    const i = ++id;
    const timer = setTimeout(() => { if (pend.has(i)) { pend.delete(i); r({}); } }, 15000);
    pend.set(i, (res) => { clearTimeout(timer); r(res); });
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  const ev = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) return { __error: r.exceptionDetails.exception?.description || r.exceptionDetails.text };
    return r.result?.value;
  };
  return { send, ev, ws };
}

const SNAP_HELPER = `(() => {
  const PROPS = ['display','position','width','height','minHeight','paddingTop','paddingRight','paddingBottom','paddingLeft','marginTop','marginRight','marginBottom','marginLeft','gap','alignItems','justifyContent','flexDirection','borderTopWidth','borderTopStyle','borderTopColor','borderRadius','backgroundColor','backgroundImage','color','boxShadow','backdropFilter','fontSize','fontWeight','fontFamily','letterSpacing','lineHeight','opacity','cursor','transform','transitionProperty','transitionDuration','transitionTimingFunction','transitionDelay','animationName','animationDuration','animationTimingFunction','animationIterationCount','animationDelay','outlineStyle','outlineWidth','outlineColor','filter'];
  window.__snapEl = (el, pseudo) => {
    if (!el) return { found: false };
    const cs = getComputedStyle(el, pseudo || null);
    const out = {};
    for (const p of PROPS) out[p] = cs[p];
    if (out.animationName && out.animationName !== 'none') { out.transform = '<animated>'; out.opacity = '<animated>'; }
    if (pseudo) { /* transitions on pseudo-elements are usually not exposed */ }
    const r = el.getBoundingClientRect();
    out.__rect = [Math.round(r.width * 100) / 100, Math.round(r.height * 100) / 100];
    return { found: true, styles: out };
  };
  window.__snapList = (sel, indexes) => {
    const els = Array.from(document.querySelectorAll(sel));
    const map = {};
    for (const i of indexes) map[String(i)] = window.__snapEl(els[i] || null);
    return { count: els.length, items: map };
  };
  return true;
})()`;

const snapshot = {};

async function setTheme(page, theme) {
  await page.ev(`(() => {
    const raw = JSON.parse(localStorage.getItem('samplerhub-settings') || '{"state":{}}');
    raw.state = raw.state || {};
    raw.state.theme = ${JSON.stringify(theme)};
    raw.state.hasCompletedOnboarding = true;
    raw.state.onlineSampleEnabled = true;
    localStorage.setItem('samplerhub-settings', JSON.stringify(raw));
    return true;
  })()`);
  await page.send('Page.reload');
  for (let i = 0; i < 70; i++) {
    if (await page.ev(`document.querySelectorAll('[role="listitem"][data-motion-row]').length > 3`)) break;
    await sleep(250);
  }
  await sleep(900);
  await page.ev(SNAP_HELPER);
}

async function hoverElement(page, selector, index = 0) {
  const pt = await page.ev(`(() => {
    const el = document.querySelectorAll(${JSON.stringify(selector)})[${index}];
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return null;
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  })()`);
  if (!pt || pt.__error) return null;
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y, button: 'none', buttons: 0 });
  await sleep(320);
  return pt;
}
async function moveAway(page) {
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 2, y: 2, button: 'none', buttons: 0 });
  await sleep(200);
}

const QUICK = {
  topbar: '.ui-topbar',
  topbarFoldBtn: '.ui-topbar button[class*="_btn_"]',
  topbarStudioGroup: '.ui-topbar [role="group"]',
  topbarStudioBtn: '.ui-topbar [role="group"] button',
  topbarRightBtn: '.ui-topbar > div:last-child > button',
  sidebarWrapper: '[class*="_sidebarWrapper_"]',
  sidebarQuickItem: '.ui-sidebar [role="navigation"] button',
  sidebarQuickItemActive: '.ui-sidebar [role="navigation"] button[aria-pressed="true"]',
  sidebarTreeNode: '.ui-sidebar [class*="_node_"]',
  searchField: '.ui-search-field',
  searchInput: '.ui-search-field input',
  viewBtn: '.ui-library [class*="_viewBtn_"]',
  toolToggleBtn: '.ui-library [class*="_toolToggleBtn_"]',
  listRow: '[role="listitem"][data-motion-row]',
  listRowCard: '[role="listitem"][data-motion-row] [class*="_card_"]',
  sortHeader: '.ui-library [class*="_sortHeader_"]',
  playerbar: '.ui-playerbar',
  playerWrapper: '[class*="_playerWrapper_"]',
  playBtn: '.ui-playerbar [class*="_playBtn_"]',
  controlBtn: '.ui-playerbar [class*="_transport_"] [class*="_controlBtn_"]',
  loopBtn: '.ui-playerbar [class*="_loopBtn_"]',
  abLoop: '.ui-playerbar [class*="_abLoop_"]',
  abBtn: '.ui-playerbar [class*="_abLoop_"] button',
  volumeControl: '.ui-playerbar [class*="_volumeControl_"]',
  dragToDawBtn: '.ui-playerbar [class*="_dragToDawBtn_"]',
  nowPlaying: '.ui-topbar [class*="_nowPlaying_"]',
};

async function collectMain(page) {
  const res = {};
  for (const [key, sel] of Object.entries(QUICK)) {
    res[key] = await page.ev(`(window.__snapEl(document.querySelector(${JSON.stringify(sel)})))`);
  }
  // range slider probe injected into body (global base primitive)
  res.rangeProbe = await page.ev(`(() => {
    const el = document.createElement('input');
    el.type = 'range'; el.min = '0'; el.max = '100'; el.value = '40';
    el.style.cssText = 'position:fixed;left:4px;top:4px;width:120px;height:16px;opacity:0.01;z-index:0;';
    document.body.appendChild(el);
    const base = window.__snapEl(el);
    const thumb = window.__snapEl(el, '::-webkit-slider-thumb');
    el.remove();
    return { base, thumb };
  })()`);
  return res;
}

async function collectHover(page, selector, index = 0) {
  const pt = await hoverElement(page, selector, index);
  if (!pt) return { found: false, skipped: true };
  const val = await page.ev(`(window.__snapEl(document.querySelectorAll(${JSON.stringify(selector)})[${index}]))`);
  await moveAway(page);
  return val;
}

try {
  let target = null;
  for (let i = 0; i < 100; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      target = list.find(t => t.type === 'page' && /index\.html/.test(t.url) && !t.url.includes('tool='));
      if (target) break;
    } catch {}
    await sleep(200);
  }
  if (!target) throw new Error('main window target not found');
  const page = await connectPage(target.webSocketDebuggerUrl);
  await page.send('Page.enable');
  await page.send('Runtime.enable');
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

  // ── LIGHT THEME ──
  await setTheme(page, 'glass-light');
  snapshot.light = {};
  snapshot.light.main = await collectMain(page);

  snapshot.light.hover = {
    topbarFoldBtn: await collectHover(page, QUICK.topbarFoldBtn),
    topbarStudioBtn: await collectHover(page, QUICK.topbarStudioBtn),
    sidebarQuickItem: await collectHover(page, QUICK.sidebarQuickItem, 1),
    viewBtn: await collectHover(page, '.ui-library [class*="_viewBtn_"]:not([class*="_viewBtnActive_"])') || await collectHover(page, QUICK.viewBtn),
    listRow: await collectHover(page, '[role="listitem"][data-motion-row] [class*="_card_"]'),
    playBtn: await collectHover(page, QUICK.playBtn),
    searchFieldFocus: await (async () => {
      await page.ev(`document.querySelector('.ui-search-field input')?.focus(); true`);
      await sleep(250);
      const v = await page.ev(`(window.__snapEl(document.querySelector('.ui-search-field')))`);
      await page.ev(`document.activeElement?.blur(); true`);
      await sleep(150);
      return v;
    })(),
  };

  // playback state (equalizer etc. — animation metadata only; transform masked while animated)
  await page.ev(`(() => { const b = document.querySelector('[role="listitem"][data-motion-row] button[aria-label^="播放采样"]'); if (b) b.click(); return !!b; })()`);
  await sleep(700);
  const eqProbe = await page.ev(`(window.__snapEl(document.querySelector('[data-toolbar-eq-bar]')))`);
  if (eqProbe && eqProbe.styles) {
    // equalizer bars are animated in JS every frame — keep only static declarations
    eqProbe.styles.transform = '<dynamic>';
    eqProbe.styles.height = '<dynamic>';
    eqProbe.styles.opacity = '<dynamic>';
    eqProbe.styles.__rect = '<dynamic>';
  }
  snapshot.light.playing = {
    nowPlaying: await page.ev(`(window.__snapEl(document.querySelector('[class*="_nowPlaying_"]')))`),
    eqBar: eqProbe,
    playingIndicator: await page.ev(`(window.__snapEl(document.querySelector('[class*="_playingIndicator_"]')))`),
    dragToDawBtn: await page.ev(`(window.__snapEl(document.querySelector('.ui-playerbar [class*="_dragToDawBtn_"]')))`),
  };
  await page.ev(`(() => { const b = document.querySelector('.ui-playerbar [class*="_playBtn_"]'); if (b) b.click(); return true; })()`);
  await sleep(350);

  // context menu
  await page.ev(`(() => {
    const b = document.querySelector('[role="listitem"][data-motion-row] button[aria-label^="播放采样"]');
    if (!b) return false;
    const r = b.getBoundingClientRect();
    b.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 10, clientY: r.top + 10 }));
    return true;
  })()`);
  await sleep(500);
  snapshot.light.contextMenu = {
    menu: await page.ev(`window.__snapEl(window.__snapEl ? document.querySelector('[data-context-menu]') : null)`),
    items: await page.ev(`window.__snapList('[data-context-menu] [class*="_item_"]', [0, 1, 2, 3, 4, 5])`),
    divider: await page.ev(`window.__snapEl(document.querySelector('[data-context-menu] [class*="_divider_"]'))`),
    shortcut: await page.ev(`window.__snapEl(document.querySelector('[data-context-menu] [class*="_itemShortcut_"]'))`),
    hoverFirst: await collectHover(page, '[data-context-menu] [class*="_item_"]', 0),
  };
  await page.ev(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true`);
  await moveAway(page);
  await sleep(350);

  // settings modal
  await page.ev(`document.querySelector('.ui-topbar > div:last-child > button:last-child')?.click(); true`);
  await sleep(900);
  snapshot.light.settings = {
    closeBtn: await page.ev(`window.__snapEl(document.querySelector('[data-settings-close]'))`),
    header: await page.ev(`window.__snapEl(document.querySelector('.ui-settings-modal [class*="_customHeader_"]'))`),
    headerIcon: await page.ev(`window.__snapEl(document.querySelector('.ui-settings-modal [class*="_headerIconBox_"]'))`),
    title: await page.ev(`window.__snapEl(document.querySelector('.ui-settings-modal [class*="_customHeader_"] [class*="_title_"]'))`),
    rail: await page.ev(`window.__snapEl(document.querySelector('.ui-settings-modal aside[class*="_rail_"]'))`),
    railTabs: await page.ev(`window.__snapList('.ui-settings-modal [role="tab"]', [0, 1, 2, 3, 4])`),
    railLayoutBtn: await page.ev(`window.__snapEl(document.querySelector('.ui-settings-modal [class*="_railFoot_"] button'))`),
    swatch: await page.ev(`window.__snapEl(document.querySelector('.glass-theme-swatch'))`),
    swatchActive: await page.ev(`window.__snapEl(document.querySelector('.glass-swatch-active'))`),
    pane: await page.ev(`window.__snapEl(document.querySelector('.ui-settings-modal [class*="_pane_"]'))`),
    hoverTab: await collectHover(page, '.ui-settings-modal [role="tab"]', 1),
  };
  await page.ev(`document.querySelector('[data-settings-close]')?.click(); true`);
  await sleep(700);

  // ── DARK THEME ──
  await setTheme(page, 'glass-dark');
  snapshot.dark = {};
  snapshot.dark.main = {};
  for (const key of ['topbar', 'topbarFoldBtn', 'topbarStudioGroup', 'topbarStudioBtn', 'sidebarQuickItem', 'sidebarQuickItemActive', 'searchField', 'searchInput', 'viewBtn', 'listRowCard', 'playerbar', 'playBtn', 'controlBtn', 'rangeProbe']) {
    snapshot.dark.main[key] = await page.ev(`(window.__snapEl(document.querySelector(${JSON.stringify(QUICK[key] || 'input[type=range]')})))`);
  }
  snapshot.dark.hover = {
    topbarFoldBtn: await collectHover(page, QUICK.topbarFoldBtn),
    topbarStudioBtn: await collectHover(page, QUICK.topbarStudioBtn),
    sidebarQuickItem: await collectHover(page, QUICK.sidebarQuickItem, 1),
  };
  snapshot.dark.settings = await (async () => {
    await page.ev(`document.querySelector('.ui-topbar > div:last-child > button:last-child')?.click(); true`);
    await sleep(900);
    const r = {
      closeBtn: await page.ev(`window.__snapEl(document.querySelector('[data-settings-close]'))`),
      rail: await page.ev(`window.__snapEl(document.querySelector('.ui-settings-modal aside[class*="_rail_"]'))`),
      swatch: await page.ev(`window.__snapEl(document.querySelector('.glass-theme-swatch'))`),
      swatchActive: await page.ev(`window.__snapEl(document.querySelector('.glass-swatch-active'))`),
      railTabActive: await page.ev(`window.__snapEl(document.querySelector('.ui-settings-modal [role="tab"][aria-selected="true"]'))`),
    };
    await page.ev(`document.querySelector('[data-settings-close]')?.click(); true`);
    await sleep(500);
    return r;
  })();

  const outFile = path.join(outDir, `${label}.json`);
  fs.writeFileSync(outFile, JSON.stringify(snapshot, null, 2));
  console.log('SNAPSHOT_SAVED', outFile);
  console.log('PROBES_COUNT', Object.keys(snapshot.light.main).length, Object.keys(snapshot.light.hover).length, Object.keys(snapshot.light.contextMenu).length, Object.keys(snapshot.light.settings).length);
} catch (err) {
  console.error('SNAPSHOT_FAILED', err);
} finally {
  try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
  process.exit(0);
}

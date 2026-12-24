// Computed-style snapshot of EVERY element carrying an inline style attribute,
// across the main view, all settings tabs, and tool modals. Keyed by a stable
// DOM structural path so the same element can be compared before/after moving
// its inline declarations into CSS (where the style attribute disappears).
//
// Usage:
//   node scripts/bench/ui-inline-snapshot.mjs --label inline-baseline
//   node scripts/bench/ui-inline-snapshot.mjs --label inline-after --compare inline-baseline
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..', '..');
const args = process.argv.slice(2);
const arg = (name, def) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : def; };
const label = arg('label', 'inline-snap');
const compare = arg('compare', '');

const testdata = path.resolve(root, '..', '.testdata');
const outDir = path.join(testdata, 'style-snapshots');
fs.mkdirSync(outDir, { recursive: true });

const srcUserData = path.join(testdata, 'promo-prep-userdata');
const userDataDir = path.join(testdata, `inline-snap-ud-${Date.now()}`);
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
    const timer = setTimeout(() => { if (pend.has(i)) { pend.delete(i); r({}); } }, 20000);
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

const HELPER = `(() => {
  const PROPS = ['display','position','width','height','minHeight','maxHeight','minWidth','maxWidth','paddingTop','paddingRight','paddingBottom','paddingLeft','marginTop','marginRight','marginBottom','marginLeft','gap','rowGap','columnGap','alignItems','justifyContent','flexDirection','flexGrow','flexShrink','flexWrap','overflow','overflowX','overflowY','borderTopWidth','borderTopStyle','borderTopColor','borderRightWidth','borderBottomWidth','borderBottomStyle','borderBottomColor','borderLeftWidth','borderRadius','backgroundColor','backgroundImage','color','boxShadow','backdropFilter','fontSize','fontWeight','fontStyle','fontFamily','letterSpacing','lineHeight','textAlign','textDecorationLine','whiteSpace','opacity','cursor','transform','visibility','pointerEvents','top','right','bottom','left','zIndex','outlineStyle','outlineWidth','outlineColor','filter','transitionProperty','transitionDuration','transitionTimingFunction','transitionDelay','animationName','animationDuration','animationTimingFunction'];
  const pathOf = (el) => {
    const segs = [];
    let cur = el;
    while (cur && cur.nodeType === 1) {
      const parent = cur.parentElement;
      const idx = parent ? Array.prototype.indexOf.call(parent.children, cur) : 0;
      segs.unshift(cur.tagName.toLowerCase() + ':' + idx);
      cur = parent;
    }
    return segs.join('>');
  };
  const stylesOf = (el) => {
    const cs = getComputedStyle(el);
    const st = {};
    for (const p of PROPS) st[p] = cs[p];
    return st;
  };
  window.__inlineSnap = () => {
    const out = {};
    for (const el of document.querySelectorAll('[style]')) {
      out[pathOf(el)] = { inline: el.getAttribute('style'), styles: stylesOf(el) };
    }
    return out;
  };
  // Resolve a DOM structural path (tag:index>...) and return its computed styles,
  // regardless of whether the element still carries a style attribute.
  window.__snapByPath = (p) => {
    const segs = p.split('>');
    let cur = document.documentElement;
    if (segs[0] !== 'html:0') return { found: false };
    for (let i = 1; i < segs.length; i++) {
      const idx = Number(segs[i].split(':').pop());
      cur = cur && cur.children ? cur.children[idx] : null;
      if (!cur) return { found: false };
    }
    return { found: true, styles: stylesOf(cur), inline: cur.getAttribute('style') };
  };
  return true;
})()`;

const snapshot = { theme: 'glass-light', scopes: {} };

async function waitReady(page) {
  for (let i = 0; i < 100; i++) {
    if (await page.ev(`document.querySelectorAll('[role="listitem"][data-motion-row]').length > 3`)) {
      await sleep(700);
      return true;
    }
    await sleep(250);
  }
  return false;
}

const moveAway = async (page) => {
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 2, y: 2, button: 'none', buttons: 0 });
  await sleep(220);
};

async function capture(page, scope) {
  await moveAway(page);
  await sleep(250);
  const r = await page.ev(`window.__inlineSnap()`);
  snapshot.scopes[scope] = (r && !r.__error) ? r : { __error: r };
  console.log('[scope]', scope, Object.keys(snapshot.scopes[scope] || {}).length, 'inline els');
}

const closeModals = async (page) => {
  await page.ev(`(() => {
    document.querySelectorAll('[data-settings-close], .ant-modal-close, [aria-label="Close"]').forEach(e => e.click());
    return true;
  })()`);
  await sleep(600);
};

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

  // Force light theme + online enabled, then reload so first hydrate reads it.
  await waitReady(page);
  await page.ev(`(() => {
    const raw = JSON.parse(localStorage.getItem('samplerhub-settings') || '{"state":{}}');
    raw.state = raw.state || {};
    raw.state.theme = 'glass-light';
    raw.state.hasCompletedOnboarding = true;
    raw.state.onlineSampleEnabled = true;
    localStorage.setItem('samplerhub-settings', JSON.stringify(raw));
    return true;
  })()`);
  await page.send('Page.reload');
  await waitReady(page);
  await page.ev(HELPER);

  await capture(page, 'main');

  // Settings modal — enumerate every tab and capture each.
  await page.ev(`document.querySelector('.ui-topbar > div:last-child > button:last-child')?.click(); true`);
  await sleep(900);
  await page.ev(HELPER);
  const tabs = await page.ev(`Array.from(document.querySelectorAll('.ui-settings-modal [role="tab"]')).map(e => (e.textContent || '').trim())`);
  console.log('[settings tabs]', JSON.stringify(tabs));
  await capture(page, 'settings:0');
  for (let i = 0; i < (tabs || []).length; i++) {
    const ok = await page.ev(`(() => { const e = document.querySelectorAll('.ui-settings-modal [role="tab"]')[${i}]; if (!e) return false; e.click(); return true; })()`);
    if (ok) await capture(page, `settings:${i}:${tabs[i]}`);
  }
  await closeModals(page);
  await capture(page, 'main:after-settings');

  // Layout customizer + help/docs modals
  await page.ev(`document.querySelector('[data-open-layout-customizer]')?.click(); true`);
  await sleep(800);
  await capture(page, 'layout-customizer');
  await closeModals(page);

  await page.ev(`document.querySelector('[aria-label="帮助"], [title="帮助"]')?.click(); true`);
  await sleep(800);
  await capture(page, 'help');
  await closeModals(page);

  const outFile = path.join(outDir, `${label}.json`);
  fs.writeFileSync(outFile, JSON.stringify(snapshot, null, 2));
  console.log('SNAPSHOT_SAVED', outFile);

  if (compare) {
    const baseFile = path.join(outDir, `${compare}.json`);
    const base = JSON.parse(fs.readFileSync(baseFile, 'utf8'));
    let total = 0, diffs = [], missing = [];
    // Collect paths that no longer carry [style] (i.e. were externalized) so we
    // can still verify their computed styles by walking the DOM path.
    const byPath = [];
    for (const [scope, baseEls] of Object.entries(base.scopes)) {
      const candEls = snapshot.scopes[scope] || {};
      for (const [pathKey, baseVal] of Object.entries(baseEls)) {
        total++;
        const candVal = candEls[pathKey];
        if (candVal) {
          for (const prop of Object.keys(baseVal.styles)) {
            if (baseVal.styles[prop] !== candVal.styles[prop]) {
              diffs.push({ scope, path: pathKey, prop, before: baseVal.styles[prop], after: candVal.styles[prop], inlineBefore: baseVal.inline, inlineAfter: candVal.inline });
            }
          }
        } else {
          byPath.push({ scope, pathKey, baseVal });
        }
      }
    }
    // Walk each externalized path in its scope's UI state.
    const scopeAt = {
      main: () => true,
      'main:after-settings': () => true,
      'layout-customizer': () => page.ev(`document.querySelector('[data-open-layout-customizer]')?.click(); true`),
      help: () => page.ev(`document.querySelector('[aria-label="帮助"], [title="帮助"]')?.click(); true`),
    };
    for (const scope of new Set(byPath.map(b => b.scope))) {
      const items = byPath.filter(b => b.scope === scope);
      // Reset to clean main state first
      await closeModals(page);
      await sleep(300);
      if (scope.startsWith('settings:')) {
        await page.ev(`document.querySelector('.ui-topbar > div:last-child > button:last-child')?.click(); true`);
        await sleep(700);
        const idx = Number(scope.split(':')[1]);
        if (idx > 0) {
          await page.ev(`(() => { const e = document.querySelectorAll('.ui-settings-modal [role="tab"]')[${idx}]; if (e) e.click(); return true; })()`);
          await sleep(500);
        }
      } else if (scopeAt[scope]) {
        await scopeAt[scope]();
        await sleep(700);
      }
      await page.ev(HELPER);
      for (const { pathKey, baseVal } of items) {
        const r = await page.ev(`window.__snapByPath(${JSON.stringify(pathKey)})`);
        if (!r || !r.found) { missing.push(scope + ' :: ' + pathKey); continue; }
        for (const prop of Object.keys(baseVal.styles)) {
          if (baseVal.styles[prop] !== r.styles[prop]) {
            diffs.push({ scope, path: pathKey, prop, before: baseVal.styles[prop], after: r.styles[prop], inlineBefore: baseVal.inline, inlineAfter: r.inline });
          }
        }
      }
    }
    console.log(`COMPARE vs ${compare}: ${total} inline els, ${diffs.length} computed-style diffs, ${missing.length} missing`);
    diffs.slice(0, 40).forEach(d => console.log('  DIFF', d.scope, d.prop, JSON.stringify(d.before), '->', JSON.stringify(d.after), '|', (d.inlineBefore || '').slice(0, 90)));
    missing.slice(0, 20).forEach(m => console.log('  MISSING', m));
    if (diffs.length || missing.length) process.exitCode = 1;
  }
} catch (err) {
  console.error('SNAPSHOT_FAILED', err);
  process.exitCode = 1;
} finally {
  try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
  process.exit(process.exitCode || 0);
}

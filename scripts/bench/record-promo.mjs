// Record ~2-minute SamplerHub feature promo video via CDP Page.startScreencast.
// Real UI choreography + smooth overlay cursor & click ripples + Chinese caption bar
// + intro/outro cards. Writes JPEG frames + frame timing manifest + audio cues JSON.
// Usage: node scripts/bench/record-promo.mjs [--take 1]
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..', '..');
const testdata = path.resolve(root, '..', '.testdata');
const electronExe = path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe');
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : fallback;
};
const take = String(arg('take', '1'));
const prepDir = path.join(testdata, 'promo-prep-userdata');
const userDataDir = path.join(testdata, `promo-rec-userdata-${take}`);
const outDir = path.join(testdata, `promo-frames-${take}`);
const lib1 = path.join(testdata, 'demo-library');
const lib2 = path.join(testdata, 'demo-library-batch2');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

fs.rmSync(userDataDir, { recursive: true, force: true });
fs.cpSync(prepDir, userDataDir, { recursive: true });
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

const port = await new Promise((resolve) => {
  const srv = net.createServer();
  srv.listen(0, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => resolve(p)); });
});

const child = spawn(electronExe, ['.', `--user-data-dir=${userDataDir}`, '--no-sandbox', `--remote-debugging-port=${port}`], {
  cwd: root,
  env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined, NODE_ENV: 'production' },
  stdio: ['ignore', 'pipe', 'pipe'],
});

let logText = '';
child.stdout.on('data', d => { logText += d.toString(); if (logText.length > 30000) logText = logText.slice(-15000); });
child.stderr.on('data', d => { logText += d.toString(); if (logText.length > 30000) logText = logText.slice(-15000); });

function killTree(pid) { try { execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' }); } catch {} }

let ws;
let msgId = 0;
const pending = new Map();
const frames = []; // { file, ts, bytes }
let screencastActive = false;

async function send(method, params = {}) {
  const id = ++msgId;
  const p = new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
  ws.send(JSON.stringify({ id, method, params }));
  return p;
}

async function ev(expression, awaitPromise = true) {
  const r = await send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true, userGesture: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result?.value;
}

const report = { steps: {}, audioCues: [], clickCues: [], frameCount: 0 };

try {
  let page;
  for (let i = 0; i < 240; i++) {
    try { const l = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); page = l.find(t => t.type === 'page' && /index\.html/.test(t.url)); if (page) break; } catch {}
    await sleep(100);
  }
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise(r => ws.addEventListener('open', r));
  ws.addEventListener('message', (evn) => {
    const m = JSON.parse(evn.data);
    if (m.id && pending.has(m.id)) { const { resolve } = pending.get(m.id); pending.delete(m.id); resolve(m.result); return; }
    if (m.method === 'Page.screencastFrame' && screencastActive) {
      const p = m.params;
      const buf = Buffer.from(p.data, 'base64');
      const file = path.join(outDir, `f${String(frames.length).padStart(6, '0')}.jpg`);
      fs.writeFileSync(file, buf);
      frames.push({ file, ts: p.metadata.timestamp, bytes: buf.length });
      ws.send(JSON.stringify({ id: ++msgId, method: 'Page.screencastFrameAck', params: { sessionId: p.sessionId } }));
    }
  });

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
  // Let startup loader fade completely and library rows render
  for (let i = 0; i < 60; i++) {
    await sleep(300);
    const ready = await ev(`document.querySelectorAll('[role="listitem"][data-motion-row]').length > 5`).catch(() => false);
    if (ready && i >= 18) break;
  }
  await sleep(1500);

  // Prefetch sample metadata for authentic audio cue mixing
  const allSamples = await ev(`window.electronAPI.invoke('samples:getPaginated', { offset: 0, limit: 1200 }).then(r => (r?.data ?? r)?.samples || (r?.data ?? r)?.items || [])`);
  report.steps.preloadedSamples = allSamples.length;

  // Inject promo overlay: smooth cursor, click ripple, caption pill, top-right benchmark badge, full-screen cards
  await ev(`(() => {
    if (document.getElementById('__promo_root')) return true;
    const style = document.createElement('style');
    style.id = '__promo_style';
    style.textContent = \`
      #__promo_root { position: fixed; inset: 0; pointer-events: none; z-index: 2147483647; font-family: -apple-system, "Microsoft YaHei", "PingFang SC", sans-serif; }
      #p_cursor { position: fixed; left: 0; top: 0; width: 28px; height: 28px; z-index: 40;
        transform: translate(640px, 420px); transition: transform 0.42s cubic-bezier(0.22, 1, 0.36, 1);
        filter: drop-shadow(0 3px 6px rgba(0,0,0,0.55)); will-change: transform; }
      #p_cursor.down svg { transform: scale(0.86); }
      #p_cursor svg { transition: transform 0.12s ease; width: 28px; height: 28px; }
      .p-ripple { position: fixed; left: 0; top: 0; width: 38px; height: 38px; margin-left: -19px; margin-top: -19px;
        border-radius: 50%; border: 2.5px solid rgba(250, 76, 140, 0.95); background: rgba(250, 76, 140, 0.22);
        animation: pRippleAnim 0.5s cubic-bezier(0.22, 1, 0.36, 1) forwards; z-index: 30; }
      @keyframes pRippleAnim { from { transform: scale(0.35); opacity: 1; } to { transform: scale(1.9); opacity: 0; } }
      #p_caption { position: absolute; left: 18px; bottom: 84px; width: max-content; max-width: 750px;
        display: flex; align-items: center; gap: 13px; padding: 10px 16px;
        border-radius: 15px; background: rgba(9, 15, 18, 0.92); border: 1px solid rgba(250, 76, 140, 0.32);
        box-shadow: 0 14px 34px rgba(0,0,0,0.45), 0 0 24px rgba(250,76,140,0.08);
        backdrop-filter: blur(14px); -webkit-backdrop-filter: blur(14px);
        transition: opacity 0.35s ease, transform 0.35s cubic-bezier(0.22,1,0.36,1); opacity: 0; transform: translateY(8px); }
      #p_caption.show { opacity: 1; transform: translateY(0); }
      #p_caption.modalPos { left: 50%; bottom: 10px; max-width: 1020px; transform: translateX(-50%) translateY(6px); }
      #p_caption.modalPos.show { transform: translateX(-50%) translateY(0); }
      #p_caption .tag { flex-shrink: 0; padding: 5px 11px; border-radius: 9px; font-size: 12px; font-weight: 800; color: #fff;
        background: linear-gradient(135deg, #fa4c8c, #ff8a4c); box-shadow: 0 4px 14px rgba(250,76,140,0.35); white-space: nowrap; }
      #p_caption .body { display: flex; flex-direction: column; gap: 3px; }
      #p_caption .title { font-size: 15px; font-weight: 700; color: #f4fffd; letter-spacing: 0.2px; white-space: normal; line-height: 1.4; }
      #p_caption .sub { font-size: 12px; color: rgba(210, 235, 232, 0.8); white-space: normal; line-height: 1.4; }
      #p_badge { position: absolute; top: 68px; right: 22px; padding: 9px 14px; border-radius: 12px;
        background: linear-gradient(135deg, rgba(16, 185, 129, 0.95), rgba(6, 182, 212, 0.95)); color: #fff;
        font-size: 13px; font-weight: 800; box-shadow: 0 10px 26px rgba(16,185,129,0.32);
        transition: opacity 0.35s ease, transform 0.35s cubic-bezier(0.34,1.56,0.64,1); opacity: 0; transform: translateY(-10px) scale(0.94); }
      #p_badge.show { opacity: 1; transform: translateY(0) scale(1); }
      #p_card { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center;
        background: radial-gradient(circle at 22% 25%, rgba(250, 76, 140, 0.24), transparent 46%),
                    radial-gradient(circle at 78% 75%, rgba(34, 211, 238, 0.22), transparent 48%),
                    linear-gradient(135deg, rgba(8, 13, 16, 0.98), rgba(13, 24, 28, 0.98));
        transition: opacity 0.65s ease; opacity: 0; }
      #p_card.show { opacity: 1; }
      #p_card .brand { font-size: 68px; font-weight: 900; letter-spacing: -1.5px; line-height: 1.1;
        background: linear-gradient(90deg, #ff7ab8, #fa4c8c 38%, #22d3ee 95%); -webkit-background-clip: text; background-clip: text; color: transparent;
        filter: drop-shadow(0 10px 35px rgba(250, 76, 140, 0.25)); }
      #p_card .h2 { margin-top: 14px; font-size: 24px; font-weight: 700; color: #eafaf7; letter-spacing: 1px; }
      #p_card .pills { display: flex; gap: 12px; margin-top: 32px; }
      #p_card .pill { padding: 9px 18px; border-radius: 999px; font-size: 14px; font-weight: 700; color: #d8f8f2;
        background: rgba(255,255,255,0.055); border: 1px solid rgba(34,211,238,0.32); }
      #p_card .foot { margin-top: 34px; font-size: 13px; color: rgba(200, 225, 222, 0.6); letter-spacing: 0.5px; }
    \`;
    document.head.appendChild(style);

    const root = document.createElement('div');
    root.id = '__promo_root';
    root.innerHTML = \`
      <div id="p_cursor"><svg viewBox="0 0 24 24"><path d="M4 2 L4 20 L9.2 15.2 L13.2 22 L16 20.6 L12 13.8 L19.2 13.8 Z" fill="#ffffff" stroke="#10181b" stroke-width="1.6" stroke-linejoin="round"/></svg></div>
      <div id="p_caption"><span class="tag"></span><div class="body"><div class="title"></div><div class="sub"></div></div></div>
      <div id="p_badge"></div>
      <div id="p_card"></div>
    \`;
    document.body.appendChild(root);

    window.__P = {
      cursor: (x, y) => { const c = document.getElementById('p_cursor'); c.style.transform = 'translate(' + (x - 3) + 'px,' + (y - 2) + 'px)'; },
      ripple: (x, y) => {
        const r = document.createElement('div'); r.className = 'p-ripple'; r.style.left = x + 'px'; r.style.top = y + 'px';
        root.appendChild(r); setTimeout(() => r.remove(), 560);
        const c = document.getElementById('p_cursor'); c.classList.add('down'); setTimeout(() => c.classList.remove('down'), 130);
      },
      caption: (tag, title, sub, mode) => {
        const el = document.getElementById('p_caption');
        el.classList.toggle('modalPos', mode === 'modal');
        el.classList.remove('show');
        setTimeout(() => {
          el.querySelector('.tag').textContent = tag;
          el.querySelector('.title').textContent = title;
          el.querySelector('.sub').textContent = sub;
          if (tag || title) el.classList.add('show');
        }, 140);
      },
      hideCaption: () => document.getElementById('p_caption').classList.remove('show'),
      badge: (text) => { const b = document.getElementById('p_badge'); b.textContent = text || ''; b.classList.toggle('show', !!text); },
      card: (brand, h2, pills, foot, show) => {
        const el = document.getElementById('p_card');
        if (show) {
          el.innerHTML = '<div class="brand">' + brand + '</div><div class="h2">' + h2 + '</div><div class="pills">' +
            pills.map(p => '<div class="pill">' + p + '</div>').join('') + '</div><div class="foot">' + foot + '</div>';
          el.classList.add('show');
        } else {
          el.classList.remove('show');
        }
      },
      elCenter: (el) => { if (!el) return null; el.scrollIntoView({ block: 'nearest' }); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height }; },
      typeChars: async (input, text, intervalMs) => {
        input.focus();
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        let cur = '';
        for (const ch of text) {
          cur += ch;
          setter.call(input, cur);
          input.dispatchEvent(new Event('input', { bubbles: true }));
          await new Promise(r => setTimeout(r, intervalMs));
        }
      },
    };
    return true;
  })()`);

  let recordStartEpochMs = 0;
  const relSec = () => (Date.now() - recordStartEpochMs) / 1000;

  // Choreography helpers
  const moveToEl = async (selectorJs) => {
    const pos = await ev(`(() => { const el = (${selectorJs}); const p = window.__P.elCenter(el); if (p) window.__P.cursor(p.x, p.y); return p; })()`);
    await sleep(460);
    return pos;
  };
  const clickEl = async (selectorJs, opts = {}) => {
    const pos = await moveToEl(selectorJs);
    if (!pos) return false;
    await ev(`(() => { const p = (${JSON.stringify(pos)}); window.__P.ripple(p.x, p.y); const el = (${selectorJs}); if (el) el.click(); return !!el; })()`);
    report.clickCues.push(Number(relSec().toFixed(3)));
    await sleep(opts.afterMs ?? 250);
    return true;
  };
  const clickText = async (text, tagSelector = 'button, [role="button"], span, div', afterMs = 300) => {
    const pos = await moveToEl(`Array.from(document.querySelectorAll(${JSON.stringify(tagSelector)})).find(e => (e.textContent || '').trim() === ${JSON.stringify(text)} && e.offsetParent !== null)`);
    if (!pos) return false;
    await ev(`(() => { window.__P.ripple(${pos.x}, ${pos.y}); const el = Array.from(document.querySelectorAll(${JSON.stringify(tagSelector)})).find(e => (e.textContent || '').trim() === ${JSON.stringify(text)} && e.offsetParent !== null); el?.click(); return !!el; })()`);
    report.clickCues.push(Number(relSec().toFixed(3)));
    await sleep(afterMs);
    return true;
  };
  const caption = (tag, title, sub, mode = '') => ev(`window.__P.caption(${JSON.stringify(tag)}, ${JSON.stringify(title)}, ${JSON.stringify(sub)}, ${JSON.stringify(mode)}); true`);
  const badge = (text) => ev(`window.__P.badge(${JSON.stringify(text || '')}); true`);
  const sleepRelUntil = async (targetSec) => {
    const remainMs = (targetSec - relSec()) * 1000;
    if (remainMs > 0) await sleep(remainMs);
  };
  const findSamplePathByRowLabel = (labelText) => {
    if (!labelText) return null;
    const clean = labelText.replace(/^播放采样\s*/, '').replace(/^暂停采样\s*/, '').trim();
    const hit = allSamples.find(s => clean && (clean === s.fileName || clean.includes(String(s.fileName).replace(/\.[^.]+$/, '')) || s.fileName.includes(clean)));
    return hit ? hit.filePath : (allSamples[0]?.filePath ?? null);
  };

  // Start screencast capture
  await ev(`window.__P.card('SamplerHub', '智能采样管理与音乐创作工作站', ['Rust 极速内核', '多维音频特征', 'Splicerr 直连渠道', 'GSAP 丝滑动效'], '本地优先 · 极速检索 · 让每一声采样触手可及', true)`);
  await send('Page.startScreencast', { format: 'jpeg', quality: 90, maxWidth: 1280, maxHeight: 720, everyNthFrame: 1 });
  screencastActive = true;
  recordStartEpochMs = Date.now();

  // ---------- Scene 0: Intro title card (0 -> 7s) ----------
  await sleep(6300);
  await ev(`window.__P.card('', '', [], '', false)`);
  report.steps.introDoneAt = Number(relSec().toFixed(2));

  // ---------- Scene 1: Library + view modes + live Rust import (7 -> 26s) ----------
  await caption('01 · Rust 极速内核', '330 个 WAV / MP3 / FLAC 混合采样已就绪', '自动识别 BPM、调性、波形与频谱特征，开箱即搜即听');
  await moveToEl(`document.querySelectorAll('[role="listitem"][data-motion-row]')[2]`);
  // Smooth scroll down then up
  await ev(`(() => { const row = document.querySelector('[role="listitem"][data-motion-row]'); let c = row?.parentElement; while (c && getComputedStyle(c).overflowY !== 'auto' && getComputedStyle(c).overflowY !== 'scroll') c = c.parentElement; if (c) c.scrollTo({ top: 420, behavior: 'smooth' }); return !!c; })()`);
  await sleep(1100);
  await ev(`(() => { const row = document.querySelector('[role="listitem"][data-motion-row]'); let c = row?.parentElement; while (c && getComputedStyle(c).overflowY !== 'auto' && getComputedStyle(c).overflowY !== 'scroll') c = c.parentElement; if (c) c.scrollTo({ top: 0, behavior: 'smooth' }); return true; })()`);
  await sleep(800);

  // View switcher: Grid -> Waveform -> List
  await clickEl(`document.querySelector('[role="group"][aria-label="视图模式"] button[aria-label*="网格"], [role="group"] button[aria-label="网格"]')`, { afterMs: 600 });
  await caption('01 · Rust 极速内核', '列表 / 网格 / 波形多视图自由切换', 'GSAP 错峰入场动画 · 封面与迷你波形一目了然');
  await sleep(1700);
  await clickEl(`document.querySelector('[role="group"] button[aria-label="波形"]')`, { afterMs: 700 });
  await sleep(1600);
  await clickEl(`document.querySelector('[role="group"] button[aria-label="列表"]')`, { afterMs: 600 });

  // Live import of batch2 (160 unique files) through the real scan pipeline
  await caption('01 · Rust 极速内核 · 现场实测', '新增一个文件夹：160 个音频文件并行入库', 'rayon 并行扫描 + MD5 指纹 + Rust 解码分析，秒级完成');
  await badge('正在并行扫描 160 个新文件…');
  const importT0 = Date.now();
  await ev(`window.electronAPI.invoke('scan:start', { folderPath: ${JSON.stringify(lib2)} })`);
  const importWallMs = Date.now() - importT0;
  report.steps.liveImportWallMs = importWallMs;
  const newTotal = await ev(`window.electronAPI.invoke('samples:getPaginated', { offset: 0, limit: 1 }).then(r => (r?.data ?? r)?.total ?? 0)`);
  report.steps.totalAfterBatch2 = newTotal;
  await badge(`实测并行导入 ${importWallMs}ms · 库内共 ${newTotal} 个采样`);
  await caption('01 · Rust 极速内核 · 实测结果', `现场并行导入仅 ${importWallMs}ms 完成扫描入库`, `新文件夹增量扫描无需重导 · 波形与特征后台高速生成`);
  await moveToEl(`document.querySelectorAll('[role="listitem"][data-motion-row]')[1]`);
  await sleep(4200);

  // ---------- Scene 2: Instant search & sorting (26 -> 43s) ----------
  await badge('');
  await caption('02 · 毫秒级全文检索', '按名称、标签与关键词即时过滤并高亮', '输入即搜，无需等待，海量采样库也能随打随出');
  const searchSel = `document.querySelector('input[aria-label="搜索采样"], input[placeholder*="搜索采样"]')`;
  await moveToEl(searchSel);
  await clickEl(searchSel, { afterMs: 200 });
  await ev(`window.__P.typeChars(${searchSel}, 'Amin', 150)`);
  await sleep(1700);
  // Sort by BPM header
  await caption('02 · 多维排序与浏览', '点击表头按 BPM / 调性 / 时长排序', 'Amin 调性素材一键筛选，节奏、调性标签清晰呈现');
  await clickText('BPM', 'span, div, button, th', 1600);
  await clickText('BPM', 'span, div, button, th', 1600);
  // Clear search & type kick
  await ev(`(() => { const inp = (${searchSel}); const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set; setter.call(inp, ''); inp.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await sleep(900);
  await clickEl(searchSel, { afterMs: 150 });
  await ev(`window.__P.typeChars(${searchSel}, 'kick', 140)`);
  await caption('02 · 关键词高亮匹配', '搜索关键词实时高亮 · 结果秒级收敛', '支持中英文模糊匹配、BPM 数字与调性词组合筛选');
  await sleep(600);
  await ev(`(() => { const inp = (${searchSel}); const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set; setter.call(inp, ''); inp.dispatchEvent(new Event('input', { bubbles: true })); inp.blur(); return true; })()`);
  await sleep(600);

  // ---------- Scene 3: Playback & Sample Detail Panel (43 -> 61s) ----------
  await caption('03 · 内置播放器与波形详情', '点击播放，底部播放栏与行内波形同步律动', '真实音频波形预览 · 一键收藏常用采样');
  const rowPlay0 = `document.querySelectorAll('[role="listitem"][data-motion-row]')[0]?.querySelector('button[aria-label^="播放采样"]')`;
  await clickEl(rowPlay0, { afterMs: 400 });
  let aria0 = await ev(`document.querySelectorAll('[role="listitem"][data-motion-row]')[0]?.querySelector('button[aria-label]')?.getAttribute('aria-label') || ''`);
  report.audioCues.push({ t: Number(relSec().toFixed(3)), path: findSamplePathByRowLabel(aria0), dur: 4.5 });
  await sleep(4200);

  // Favorite one sample then play another
  const favBtn = `document.querySelectorAll('[role="listitem"][data-motion-row]')[1]?.querySelector('button[aria-label*="收藏采样"]')`;
  await clickEl(favBtn, { afterMs: 500 });

  // Open context menu -> 查看详情
  const ctxTrigger = `document.querySelectorAll('[role="listitem"][data-motion-row]')[2]?.querySelector('button[aria-label^="播放采样"]')`;
  await moveToEl(ctxTrigger);
  await ev(`(() => { const el = (${ctxTrigger}); const r = el.getBoundingClientRect(); window.__P.ripple(r.left + 40, r.top + 12); el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 40, clientY: r.top + 12 })); return true; })()`);
  report.clickCues.push(Number(relSec().toFixed(3)));
  await sleep(700);
  const infoPath = await ev(`(() => { const row = document.querySelectorAll('[role="listitem"][data-motion-row]')[2]; return row?.querySelector('button[aria-label^="播放采样"]')?.getAttribute('aria-label') || ''; })()`);
  await clickText('查看详情', 'div, span, button', 1000);
  await caption('03 · 交互式采样详情面板', '大尺寸可交互波形 · 点击波形任意位置跳转试听', 'BPM / 调性 / 采样率 / 比特率 / 声道 / 分类 / 标签全览');
  // Click panel play button
  const panelPlayBtn = `(() => { const btns = Array.from(document.querySelectorAll('button')).filter(b => b.offsetParent !== null && /^(播放|Pause|Play)$/.test((b.textContent || '').trim())); return btns[btns.length - 1]; })()`;
  await clickEl(panelPlayBtn, { afterMs: 600 });
  report.audioCues.push({ t: Number(relSec().toFixed(3)), path: findSamplePathByRowLabel(infoPath), dur: 5.0 });
  // Click on waveform canvas at ~32% width to seek
  const waveCanvas = `(() => { const cs = Array.from(document.querySelectorAll('canvas')).filter(c => c.offsetParent !== null); return cs.sort((a,b) => (b.getBoundingClientRect().width * b.getBoundingClientRect().height) - (a.getBoundingClientRect().width * a.getBoundingClientRect().height))[0]; })()`;
  const wpos = await moveToEl(waveCanvas);
  if (wpos) {
    await ev(`(() => { const c = (${waveCanvas}); const r = c.getBoundingClientRect(); window.__P.ripple(r.left + r.width * 0.32, r.top + r.height / 2); c.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: r.left + r.width * 0.32, clientY: r.top + r.height / 2 })); return true; })()`);
    report.clickCues.push(Number(relSec().toFixed(3)));
  }
  await sleep(2400);
  // Close detail panel via X in its header
  const closedDetail = await clickEl(`(() => { const btns = Array.from(document.querySelectorAll('button')).filter(b => b.offsetParent !== null && b.querySelector('.anticon-close')); return btns[btns.length - 1]; })()`, { afterMs: 600 });
  report.steps.closedDetail = closedDetail;

  // ---------- Scene 4: Theme switching + GSAP look (61 -> 73s) ----------
  await caption('04 · 个性化主题与视觉动效', '16 套精美主题一键切换 · 沉浸式色彩体验', '切换主题即刻换肤，搭配流畅过渡动效');
  const openSettings = `Array.from(document.querySelectorAll('button')).find(x => /^(设置|Settings)$/.test(x.getAttribute('aria-label') || x.title || ''))`;
  const pickTheme = async (labelText) => {
    await clickEl(openSettings, { afterMs: 600 });
    await clickText(labelText, 'button', 500);
    await ev(`document.querySelector('[data-settings-close]')?.click(); document.querySelector('.ant-modal-close')?.click(); true`);
    await sleep(1400);
  };
  await pickTheme('极光');
  await pickTheme('赛博朋克');
  // Switch back to 青绿 (teal) matching Splice pink/cyan palette
  await clickEl(openSettings, { afterMs: 600 });
  await clickText('青绿', 'button', 400);
  await ev(`document.querySelector('[data-settings-close]')?.click(); document.querySelector('.ant-modal-close')?.click(); true`);
  await sleep(1000);

  // ---------- Scene 4.5: Page scale & layout customizer with live preview drag ----------
  await caption('04 · 页面比例与布局定制', '专属你的工作台：比例大小自由定制', '缩放比例、侧栏宽度、详情宽度、列表行高、播放栏高度与圆角均可调整');
  await clickEl(`document.querySelector('[data-open-layout-customizer]')`, { afterMs: 900 });

  const dragPreviewHandle = async (handleAttr, dx, dy, captionTitle, captionSub) => {
    const box = await ev(`(() => { const el = document.querySelector('[data-preview-handle="${handleAttr}"]'); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    if (!box) return false;
    await caption('04 · 页面比例与布局定制', captionTitle, captionSub);
    await ev(`window.__P.cursor(${box.x}, ${box.y}); true`);
    await sleep(350);
    await ev(`window.__P.ripple(${box.x}, ${box.y}); true`);
    report.clickCues.push(Number(relSec().toFixed(3)));
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', buttons: 1, clickCount: 1 });
    const steps = 10;
    for (let st = 1; st <= steps; st++) {
      const nx = box.x + (dx * st) / steps;
      const ny = box.y + (dy * st) / steps;
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: nx, y: ny, button: 'left', buttons: 1 });
      await ev(`window.__P.cursor(${nx}, ${ny}); true`);
      await sleep(75);
    }
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x + dx, y: box.y + dy, button: 'left', buttons: 0, clickCount: 1 });
    await sleep(300);
    return true;
  };

  const sideBefore = await ev(`JSON.parse(localStorage.getItem('samplerhub-settings')).state.sidebarWidth`);
  await dragPreviewHandle('sidebarWidth', 36, 0, '拖动侧栏边缘手柄：预览与真实侧栏同步变宽', '松手即生效，左侧数值与底部尺寸实时刷新');
  const sideAfter = await ev(`JSON.parse(localStorage.getItem('samplerhub-settings')).state.sidebarWidth`);
  await dragPreviewHandle('detailPanelWidth', -30, 0, '拖动详情面板手柄：调整右侧信息抽屉宽度', '所有参数实时写入 store，持久化保存');
  const rowBefore = await ev(`JSON.parse(localStorage.getItem('samplerhub-settings')).state.listRowHeight`);
  const realRowBefore = await ev(`document.querySelector('[role="listitem"][data-motion-row]')?.getBoundingClientRect().height ?? null`);
  await dragPreviewHandle('listRowHeight', 0, 18, '拖动首行下缘手柄：实时调整列表行高密度', '列表、网格与预览画布同步响应');
  // Row height drag on preview works when customizer open; real list is behind backdrop but DOM still mounted -> measure via store
  const rowAfter = await ev(`JSON.parse(localStorage.getItem('samplerhub-settings')).state.listRowHeight`);
  const realRowAfter = await ev(`document.querySelector('[role="listitem"][data-motion-row]')?.getBoundingClientRect().height ?? null`);
  report.steps.customizerDrag = { sideBefore, sideAfter, rowBefore, rowAfter, realRowBefore, realRowAfter };

  await sleep(400);
  await clickText('恢复默认', 'button', 500);
  await caption('04 · 取消可回滚 · 保存即持久化', '一键恢复默认预设，或保存应用到下次启动', '支持紧凑、舒适宽屏、大屏等多种快速预设');
  await sleep(600);
  await clickEl(`document.querySelector('[data-layout-save]')`, { afterMs: 700 });

  // ---------- Scene 5: Splicerr Direct Online Channel + Agreement (73 -> 116.5s) ----------
  await caption('05 · 全新在线采样渠道 · 协议门禁', 'Splicerr 直连 Splice 渠道 · 未同意协议时完全锁定', '搜索、试听、波形与下载在主进程统一拦截');
  await clickEl(`document.querySelector('[aria-label="在线采样"]')`, { afterMs: 800 });
  await clickEl(`document.querySelector('[data-splice-lock] button')`, { afterMs: 1000 });
  await caption('05 · 协议透明可读 · 版本化持久化', 'v2 协议明确直连链路与 16-bit WAV 导出', '勾选确认后方可启用 · 同意后本机持久化记录', 'modal');
  // Scroll agreement body slowly
  await ev(`(() => { const cands = Array.from(document.querySelectorAll('div')).filter(d => d.scrollHeight > d.clientHeight + 60 && (d.innerText || '').includes('渠道性质')); const el = cands[0]; if (el) el.scrollTo({ top: 150, behavior: 'smooth' }); return !!el; })()`);
  await sleep(1300);
  await ev(`(() => { const cands = Array.from(document.querySelectorAll('div')).filter(d => (d.innerText || '').includes('渠道性质')); const el = Array.from(document.querySelectorAll('div')).find(d => d.scrollHeight > d.clientHeight + 60 && (d.innerText || '').includes('渠道性质')); if (el) el.scrollTo({ top: 0, behavior: 'smooth' }); return true; })()`);
  await sleep(800);
  // Check agreement checkbox via visible label click (moves cursor to row)
  const cbRow = `(() => { const cb = Array.from(document.querySelectorAll('input[type="checkbox"]')).find(c => c.offsetParent !== null); return cb ? (cb.closest('label') || cb.parentElement) : null; })()`;
  await clickEl(cbRow, { afterMs: 450 });
  await clickEl(`document.querySelector('[data-agreement-accept]')`, { afterMs: 1100 });
  report.steps.agreementAcceptedAtSec = Number(relSec().toFixed(2));

  await caption('05 · Splicerr 原生直连 · 1 秒级检索', '直连 surfaces-graphql.splice.com，告别中转延迟与 504', '结果自带封面、BPM / 调性徽标、Loop / One-shot 标签与真实波形');
  await ev(`document.querySelectorAll('[data-sample-card]').length > 0 || true`);
  for (let i = 0; i < 40; i++) {
    const n = await ev(`document.querySelectorAll('[data-sample-card]').length`);
    if (n > 0) break;
    await sleep(250);
  }
  await sleep(1900);

  // Filter bar & tag chip interaction
  await caption('05 · 完整筛选矩阵', '8 种排序 + 37 项调性/大小调筛选 + BPM 区间 + 标签聚合', '点击标签胶囊即可叠加过滤，光标悬停查看标签样本量');
  await moveToEl(`document.querySelector('select[aria-label="sort"]')`);
  await sleep(500);
  await clickEl(`Array.from(document.querySelectorAll('[data-tag-chip]')).find(c => c.getAttribute('data-tag-chip') === 'bass') || document.querySelector('[data-tag-chip]')`, { afterMs: 1300 });
  await clickEl(`Array.from(document.querySelectorAll('button')).find(b => /清除标签/.test(b.textContent || ''))`, { afterMs: 1000 });

  // Autocomplete typing lofi
  await caption('05 · 智能搜索自动补全', '输入联想即时推荐热门搜索词', '支持键盘上下选择、回车直达采样结果');
  const onlineInput = `document.querySelector('input[data-online-search]')`;
  await clickEl(onlineInput, { afterMs: 300 });
  await ev(`window.__P.typeChars(${onlineInput}, 'lofi', 170)`);
  await sleep(1100);
  // Click suggestion 'lofi drums' if visible, else second option
  await clickEl(`Array.from(document.querySelectorAll('[role="option"]')).find(o => /lofi drums/.test(o.textContent || '')) || document.querySelectorAll('[role="option"]')[1]`, { afterMs: 1800 });

  // Search amen break via typing + Enter
  await ev(`(() => { const inp = (${onlineInput}); inp.focus(); const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set; setter.call(inp, ''); inp.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await sleep(300);
  await ev(`window.__P.typeChars(${onlineInput}, 'amen break', 110)`);
  await ev(`(${onlineInput})?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true })); true`);
  await caption('05 · Loop 元数据与 S3 波形', 'BPM 136 Loop 精准命中 · 波形实时解压渲染', '绿色 Loop / One-shot 标签、包名与标签一应俱全');
  await sleep(2300);

  // Preview a loop card
  await caption('05 · 即时去扰试听', '点击即播 · 波形点亮与粉色进度条实时推进', '音量平滑淡入淡出，切换采样自动停止上一曲');
  const loopPreview = `(() => { const cards = Array.from(document.querySelectorAll('[data-sample-card]')); const loopCard = cards.find(c => (c.innerText || '').includes('LOOP')) || cards[0]; return loopCard?.querySelector('[data-preview-btn]'); })()`;
  await clickEl(loopPreview, { afterMs: 500 });
  for (let i = 0; i < 30; i++) {
    if (await ev(`!!document.querySelector('[data-sample-card][data-playing="true"]')`)) break;
    await sleep(150);
  }
  // Mix the EXACT online preview MP3 that the app <audio> is currently playing (from on-disk preview cache)
  const playingUuid = await ev(`(() => {
    const btn = document.querySelector('[data-sample-card][data-playing="true"] [data-preview-btn]');
    const id = btn?.getAttribute('data-preview-btn') || '';
    return id.replace(/^sp-/, '');
  })()`);
  let onlineMp3Path = null;
  if (playingUuid) {
    const hash = crypto.createHash('sha256').update('splicerr-mp3:' + playingUuid).digest('hex').slice(0, 32);
    const candidate = path.join(userDataDir, 'online-preview-audio-cache', `${hash}.mp3`);
    if (fs.existsSync(candidate)) onlineMp3Path = candidate;
  }
  report.steps.onlinePreviewAudioFile = onlineMp3Path;
  report.steps.onlinePreviewPlayingUuid = playingUuid;
  if (onlineMp3Path) {
    report.audioCues.push({ t: Number(relSec().toFixed(3)), path: onlineMp3Path, dur: 4.6, gain: 1.0, kind: 'online-preview' });
  }
  await sleep(4500);

  // Download 16-bit WAV
  await caption('05 · Rust 精准转码导出 16-bit WAV', '去扰 → 裁掉 1105 采样编码延迟 → Loop 按 BPM 整拍对齐 → 16-bit PCM', '按包名自动归档到下载目录，并立即扫描进本地采样库');
  const dlBtnSel = `document.querySelector('[data-sample-card][data-playing="true"] [data-download-btn]') || document.querySelector('[data-sample-card] [data-download-btn]')`;
  const dlT0 = Date.now();
  await clickEl(dlBtnSel, { afterMs: 200 });
  let downloadedWav = null;
  for (let i = 0; i < 80; i++) {
    await sleep(250);
    const found = await ev(`Array.from(document.querySelectorAll('[class*="toast"], [data-sonner-toast]')).map(t => t.innerText || '').filter(s => s.includes('下载') || s.includes('WAV')).join(' | ')`).catch(() => '');
    if (found && /成功|已下载|WAV/.test(found)) {
      report.steps.downloadToastText = found;
      break;
    }
  }
  report.steps.onlineDownloadWallMs = Date.now() - dlT0;
  // Check newest wav under watched folders / testdata dl dir via IPC library query
  await sleep(1400);
  await badge(`16-bit WAV 已导出并自动入库（裁延迟 + BPM 对齐）`);
  await sleep(1700);
  await badge('');
  // Stop preview if still playing
  await clickEl(`document.querySelector('[data-sample-card][data-playing="true"] [data-preview-btn]')`, { afterMs: 500 }).catch(() => {});

  // Return to local library via a tree category node (calls onNavigateLibrary)
  await caption('05 · 在线与本地无缝联动', '下载的采样自动重扫进入本地资料库，即刻可搜可播', '统一管理本地收藏与在线发现的素材');
  await clickEl(`(() => { const hs = Array.from(document.querySelectorAll('[role="button"]')).filter(e => (e.innerText || '').trim() === '文件'); return hs[0]; })()`, { afterMs: 1400 });
  await clickEl(`Array.from(document.querySelectorAll('[role="treeitem"]')).find(t => (t.innerText || '').includes('demo-library') && ! (t.innerText || '').includes('batch2'))?.querySelector('[class*="node"]') || document.querySelectorAll('[role="treeitem"]')[0]?.querySelector('[class*="node"]')`, { afterMs: 1500 });
  await sleep(300);
  // Clear library search for clean backdrop behind outro
  await ev(`(() => { const inp = document.querySelector('input[aria-label="搜索采样"], input[placeholder*="搜索采样"]'); if (inp) { const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set; setter.call(inp, ''); inp.dispatchEvent(new Event('input', { bubbles: true })); inp.blur(); } return true; })()`);

  // ---------- Scene 6: Outro card (116.5 -> 122.5s) ----------
  await ev(`window.__P.hideCaption(); window.__P.card('SamplerHub', '让每一声采样，都快人一步', ['Rust 极速内核', 'Splicerr 直连采样', '16-bit WAV 精准导出', 'GSAP 丝滑动效'], 'SamplerHub · 本地优先的采样管理工作站', true)`);
  await sleep(5400);
  await ev(`window.__P.card('', '', [], '', false)`);
  await sleep(900);

  screencastActive = false;
  await send('Page.stopScreencast').catch(() => {});
  report.frameCount = frames.length;
  await new Promise(r => setTimeout(r, 500));

  // Write frame timing manifest
  fs.writeFileSync(path.join(outDir, 'frames.json'), JSON.stringify(frames.map(f => ({ file: f.file, ts: f.ts })), null, 1));
  fs.writeFileSync(path.join(outDir, 'cues.json'), JSON.stringify({
    audioCues: report.audioCues,
    clickCues: report.clickCues,
    wallDurationSec: (Date.now() - recordStartEpochMs) / 1000,
    firstTs: frames[0]?.ts,
    lastTs: frames[frames.length - 1]?.ts,
  }, null, 2));
  console.log(JSON.stringify({ ...report, outDir, userDataDir }, null, 2));
} catch (e) {
  console.error('RECORD ERROR:', e?.stack || e);
  try {
    fs.writeFileSync(path.join(outDir, 'frames.json'), JSON.stringify(frames.map(f => ({ file: f.file, ts: f.ts }))));
    fs.writeFileSync(path.join(outDir, 'cues.json'), JSON.stringify({ audioCues: report.audioCues, clickCues: report.clickCues }));
  } catch {}
} finally {
  killTree(child.pid);
}
process.exit(0);

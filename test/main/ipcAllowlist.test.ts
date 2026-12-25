import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(__dirname, '..', '..');

function read(rel: string): string {
  return fs.readFileSync(path.join(root, rel), 'utf8');
}

function collectFiles(dir: string, exts: string[], out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectFiles(full, exts, out);
    else if (exts.some((ext) => entry.name.endsWith(ext))) out.push(full);
  }
  return out;
}

/** Drop full-line comments so commented-out registrations don't produce false positives. */
function stripCommentLines(source: string): string {
  return source
    .split(/\r?\n/)
    .filter((line) => {
      const trimmed = line.trim();
      return !trimmed.startsWith('//') && !trimmed.startsWith('*') && !trimmed.startsWith('/*');
    })
    .join('\n');
}

const ipcTypes = read('shared/types/ipc.types.ts');
const channelConstant = new Map<string, string>();
for (const match of ipcTypes.matchAll(/^\s*([A-Z0-9_]+):\s*'([^']+)'/gm)) {
  channelConstant.set(match[1], match[2]);
}

function resolveToken(constantName: string | undefined, literal: string | undefined): string | null {
  if (literal) return literal;
  if (constantName) return channelConstant.get(constantName) ?? null;
  return null;
}

const preload = read('electron/preload/index.ts');

function readAllowlist(setName: string): Set<string> {
  const pattern = new RegExp(`const ${setName} = new Set<string>\\(\\[([\\s\\S]*?)\\n\\]\\)`);
  const match = preload.match(pattern);
  if (!match) throw new Error(`Cannot locate ${setName} in preload/index.ts`);
  const body = stripCommentLines(match[1]);
  const channels = new Set<string>();
  for (const m of body.matchAll(/IPC_CHANNELS\.([A-Z0-9_]+)/g)) {
    channels.add(channelConstant.get(m[1]) ?? `??${m[1]}`);
  }
  for (const m of body.matchAll(/'([^']+)'/g)) {
    channels.add(m[1]);
  }
  return channels;
}

const allowedInvoke = readAllowlist('ALLOWED_INVOKE_CHANNELS');
const allowedOn = readAllowlist('ALLOWED_ON_CHANNELS');
const allowedSend = readAllowlist('ALLOWED_SEND_CHANNELS');

const CHANNEL_ARG = `(?:IPC_CHANNELS\\.([A-Z0-9_]+)|['"]([^'"]+)['"])`;
const ON_ARG = new RegExp(`electronAPI\\.on\\(\\s*${CHANNEL_ARG}`, 'g');
const SEND_ARG = new RegExp(`electronAPI\\.send\\(\\s*${CHANNEL_ARG}`, 'g');
const HANDLE_ARG = new RegExp(`ipcMain\\.handle\\(\\s*${CHANNEL_ARG}`, 'g');
const PUSH_ARG = new RegExp(`(?:webContents|sender)\\.send\\(\\s*${CHANNEL_ARG}`, 'g');
const BROADCAST_ARG = new RegExp(`broadcast\\(\\s*${CHANNEL_ARG}`, 'g');

const handledByMain = new Set<string>();
const sentByMain = new Set<string>();
for (const file of collectFiles(path.join(root, 'electron', 'main'), ['.ts'])) {
  const source = stripCommentLines(fs.readFileSync(file, 'utf8'));
  for (const match of source.matchAll(HANDLE_ARG)) {
    const channel = resolveToken(match[1], match[2]);
    if (channel) handledByMain.add(channel);
  }
  for (const match of source.matchAll(PUSH_ARG)) {
    const channel = resolveToken(match[1], match[2]);
    if (channel) sentByMain.add(channel);
  }
  for (const match of source.matchAll(BROADCAST_ARG)) {
    const channel = resolveToken(match[1], match[2]);
    if (channel) sentByMain.add(channel);
  }
}

const requestedOn = new Set<string>();
const requestedSend = new Set<string>();
for (const file of collectFiles(path.join(root, 'src'), ['.ts', '.tsx'])) {
  const source = stripCommentLines(fs.readFileSync(file, 'utf8'));
  for (const match of source.matchAll(ON_ARG)) {
    const channel = resolveToken(match[1], match[2]);
    if (channel) requestedOn.add(channel);
  }
  for (const match of source.matchAll(SEND_ARG)) {
    const channel = resolveToken(match[1], match[2]);
    if (channel) requestedSend.add(channel);
  }
}

// window:maximizeChange 由 preload 的专用 onMaximizeChange() 直接用 ipcRenderer.on 监听，不走通用 on() 白名单。
const DEDICATED_PRELOAD_EVENTS = new Set(['window:maximizeChange']);
// 以下窗口控制通道由 preload 里的专用方法（minimize/maximize/close/createPad/...）直接 ipcRenderer.invoke，
// 不经过通用 invoke() 的 ALLOWED_INVOKE_CHANNELS 白名单。
const DEDICATED_PRELOAD_INVOKES = new Set([
  'window:minimize',
  'window:maximize',
  'window:close',
  'window:setAlwaysOnTop',
  'window:setZoomFactor',
  'window:createPad',
  'window:createSequencer',
]);

describe('IPC preload allowlist consistency', () => {
  it('parses the allowlists and registrations (parser sanity)', () => {
    expect(allowedInvoke.size).toBeGreaterThan(100);
    expect(allowedOn.size).toBeGreaterThanOrEqual(10);
    expect(allowedSend.size).toBeGreaterThanOrEqual(5);
    expect(handledByMain.size).toBeGreaterThan(100);
    expect(sentByMain.size).toBeGreaterThanOrEqual(8);
    expect(requestedSend.size).toBeGreaterThanOrEqual(3);
    expect(requestedOn.size).toBeGreaterThanOrEqual(3);
  });

  it('every ipcMain.handle channel is reachable through the preload invoke allowlist', () => {
    const missing = [...handledByMain]
      .filter((ch) => !allowedInvoke.has(ch) && !DEDICATED_PRELOAD_INVOKES.has(ch))
      .sort();
    expect(missing).toEqual([]);
  });

  it('every event pushed from main to renderers is allowed by preload on()', () => {
    const missing = [...sentByMain]
      .filter((ch) => !allowedOn.has(ch) && !DEDICATED_PRELOAD_EVENTS.has(ch))
      .sort();
    expect(missing).toEqual([]);
  });

  it('every event listened to by renderer code is allowed by preload on()', () => {
    const missing = [...requestedOn].filter((ch) => !allowedOn.has(ch)).sort();
    expect(missing).toEqual([]);
  });

  it('every fire-and-forget renderer send is allowed by preload send()', () => {
    const missing = [...requestedSend].filter((ch) => !allowedSend.has(ch)).sort();
    expect(missing).toEqual([]);
  });
});

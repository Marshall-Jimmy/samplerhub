import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(__dirname, '..', '..');

function read(rel: string): string {
  return fs.readFileSync(path.join(root, rel), 'utf8');
}

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split(/\r?\n/)
    .filter((line) => !line.trim().startsWith('//'))
    .join('\n');
}

function listFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) listFiles(full, out);
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

describe('renderer CSP & dynamic code generation guard', () => {
  it('index.html keeps a strict script-src: no unsafe-eval, blob: allowed for native mod modules', () => {
    const html = read('index.html');
    const meta = html.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/);
    expect(meta, 'index.html 缺少 CSP meta').toBeTruthy();
    const directives = new Map<string, string[]>();
    for (const part of meta![1].split(';')) {
      const tokens = part.trim().split(/\s+/).filter(Boolean);
      if (tokens.length) directives.set(tokens[0], tokens.slice(1));
    }
    expect(directives.get('default-src')).toEqual(["'self'"]);
    const script = directives.get('script-src') || [];
    expect(script).not.toContain("'unsafe-eval'");
    expect(script).toContain("'self'");
    expect(script).toContain('blob:');
    expect(directives.get('worker-src')).toContain('blob:');
  });

  it('production dist/index.html strips unsafe-inline (dev keeps it for HMR)', () => {
    const dist = path.join(root, 'dist', 'index.html');
    if (!fs.existsSync(dist)) return;
    const html = fs.readFileSync(dist, 'utf8');
    const meta = html.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/);
    expect(meta, 'built dist/index.html 缺少 CSP').toBeTruthy();
    const script = meta![1].split(';').map((s) => s.trim()).find((s) => s.startsWith('script-src')) || '';
    expect(script).not.toContain("'unsafe-inline'");
    expect(script).not.toContain("'unsafe-eval'");
    expect(script).toContain('blob:');
  });

  it('no production source compiles strings via new Function / eval', () => {
    const offenders: string[] = [];
    for (const dir of ['src', 'electron/main', 'electron/preload', 'shared']) {
      for (const file of listFiles(path.join(root, dir))) {
        const code = stripComments(fs.readFileSync(file, 'utf8'));
        if (/\bnew\s+Function\s*\(/.test(code) || /\beval\s*\(/.test(code)) {
          offenders.push(path.relative(root, file).replace(/\\/g, '/'));
        }
      }
    }
    expect(offenders, '渲染层/主进程源码不允许 new Function / eval').toEqual([]);
  });

  it('mod loader loads mods as native ES modules (no new Function / factoryCache)', () => {
    const loader = stripComments(read('src/mods/ModLoader.ts'));
    const sandboxRaw = read('src/mods/modSandbox.ts');
    const sandbox = stripComments(sandboxRaw);
    expect(loader).not.toMatch(/\bnew\s+Function\s*\(/);
    expect(sandboxRaw).toContain('/* @vite-ignore */');
    expect(sandbox).toContain('import(');
    expect(sandbox).toContain('URL.createObjectURL');
    expect(sandbox).toContain('export default function (__samplerhubArgs)');
  });
});

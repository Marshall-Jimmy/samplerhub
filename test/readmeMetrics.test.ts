import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '..');
const TEST_FILE_RE = /\.(test|spec)\.[cm]?[jt]sx?$/;

/** Files matched by vitest.config.ts include/exclude (test/** excluding test/e2e). */
function vitestFiles(): string[] {
  const out: string[] = [];
  function walk(dir: string): void {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (path.relative(ROOT, full).split(path.sep).join('/') === 'test/e2e') continue;
        walk(full);
      } else if (TEST_FILE_RE.test(entry.name)) {
        out.push(full);
      }
    }
  }
  walk(path.join(ROOT, 'test'));
  return out.sort();
}

function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split(/\r?\n/)
    .filter(line => !line.trim().startsWith('//'))
    .join('\n');
}

/** Count top-level entries inside it.each([...]) / test.each([...]) arrays. */
function countEachCases(src: string): number {
  let total = 0;
  const re = /(?<![\w.])(?:it|test)\.each\(\s*\[/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    let depth = 0;
    let items = 0;
    let hasItem = false;
    for (let i = m.index + m[0].length - 1; i < src.length; i++) {
      const ch = src[i];
      if (ch === '[' || ch === '{' || ch === '(') { depth++; hasItem = true; }
      else if (ch === ']' || ch === '}' || ch === ')') {
        depth--;
        if (depth === 0 && ch === ']') { if (hasItem) items++; break; }
      } else if (ch === ',' && depth === 1) { if (hasItem) items++; hasItem = false; }
      else if (!/\s/.test(ch)) hasItem = true;
    }
    total += items;
  }
  return total;
}

function countTestCases(): number {
  let total = 0;
  for (const file of vitestFiles()) {
    const src = stripComments(fs.readFileSync(file, 'utf8'));
    total += (src.match(/(?<![\w.])(?:it|test)(?:\.(?:skip|todo|only))?\s*[(<]/g) || []).length;
    total += countEachCases(src);
  }
  return total;
}

function countLocaleKeys(): number {
  const zh = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/i18n/locales/zh-CN.json'), 'utf8')) as Record<string, unknown>;
  const keys: string[] = [];
  const collect = (obj: Record<string, unknown>, prefix = ''): void => {
    for (const [k, v] of Object.entries(obj)) {
      const full = prefix ? `${prefix}.${k}` : k;
      if (v && typeof v === 'object' && !Array.isArray(v)) collect(v as Record<string, unknown>, full);
      else keys.push(full);
    }
  };
  collect(zh);
  return keys.length;
}

describe('README metrics calibration', () => {
  it('badges and stats match actual vitest suite size and locale key count', () => {
    const files = vitestFiles().length;
    const cases = countTestCases();
    const keys = countLocaleKeys().toLocaleString('en-US');
    const badge = `Tests-${cases}%20Passed`;

    const en = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
    const zh = fs.readFileSync(path.join(ROOT, 'README.zh-CN.md'), 'utf8');

    expect(en).toContain(badge);
    expect(zh).toContain(badge);
    expect(en).toContain(`alt="${cases} Tests Passed"`);
    expect(zh).toContain(`alt="${cases} Tests Passed"`);
    expect(en).toContain(`(${keys} keys each)`);
    expect(zh).toContain(`各 ${keys} 键`);
    expect(en).toContain(`${files} files / ${cases} tests passed`);
    expect(en).toContain(`${files} files / ${cases} tests`);
    expect(zh).toContain(`${files} 文件 / ${cases} 项测试通过`);
    expect(zh).toContain(`${files} 文件 / ${cases} 项`);
  });

  it('documented ESLint scope matches package.json lint script', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
    const lint = pkg.scripts.lint;
    for (const dir of ['src', 'electron', 'shared', 'test', 'drizzle', 'mods', 'scripts']) {
      expect(lint).toContain(dir);
    }
    for (const name of ['README.md', 'README.zh-CN.md']) {
      const text = fs.readFileSync(path.join(ROOT, name), 'utf8');
      for (const dir of ['test', 'drizzle', 'mods', 'scripts']) expect(text).toContain(dir);
    }
  });
});

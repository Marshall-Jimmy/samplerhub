import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(__dirname, '..', '..');

/**
 * 日志收敛守护：主进程与渲染层的业务代码统一走各自的 logger 入口（electron-log / 带前缀的封装），
 * 不允许再出现散落的 console.*（审计项 M3）。允许的例外只有：
 * - src/utils/logger.ts（渲染层 logger 自身）
 * - electron/main/services/logger.ts（主进程 logger 自身）
 * - electron/preload/index.ts（preload 沙箱里无法 import 主/渲染 logger，仅 4 条安全拦截告警）
 */
const ALLOWED = new Set([
  'src/utils/logger.ts',
  'electron/main/services/logger.ts',
  'electron/preload/index.ts',
]);
const CONSOLE_CALL = /\bconsole\s*\.\s*(?:log|info|warn|error|debug|trace|dir|table)\s*\(/g;

function listSourceDirs(): string[] {
  return [path.join(root, 'src'), path.join(root, 'electron')];
}

function listFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'dist-electron') continue;
      listFiles(full, out);
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

describe('logging convergence', () => {
  it('no stray console.* outside the logger entry points and preload security warnings', () => {
    const offenders: string[] = [];
    for (const dir of listSourceDirs()) {
      for (const file of listFiles(dir)) {
        const rel = path.relative(root, file).replace(/\\/g, '/');
        if (ALLOWED.has(rel)) continue;
        const text = fs.readFileSync(file, 'utf8');
        const matches = [...text.matchAll(CONSOLE_CALL)];
        if (matches.length > 0) offenders.push(`${rel} (${matches.length})`);
      }
    }
    expect(offenders, '请改用 src/utils/logger 或 electron/main/services/logger').toEqual([]);
  });

  it('renderer and main logger entry points exist and expose the four levels', () => {
    for (const rel of ['src/utils/logger.ts', 'electron/main/services/logger.ts']) {
      const text = fs.readFileSync(path.join(root, rel), 'utf8');
      for (const level of ['debug', 'info', 'warn', 'error']) {
        expect(text, `${rel} 缺少 ${level}`).toMatch(new RegExp(`\\b${level}\\s*:`));
      }
    }
  });
});

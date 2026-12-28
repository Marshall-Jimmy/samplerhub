import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(__dirname, '..', '..');
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
    message: vi.fn(),
    loading: vi.fn(() => 'toast-id-1'),
    dismiss: vi.fn(),
  },
}));
vi.mock('antd', () => ({ Modal: { confirm: vi.fn() } }));

import { feedback } from '../../src/utils/feedback';
import { toast } from 'sonner';
import { Modal } from 'antd';

describe('feedback 三档约定', () => {
  it('inline 为静默标记，toast 四档直接转发 sonner 且不改配置', () => {
    expect(feedback.inline.mark()).toBeUndefined();
    feedback.toast.success('ok');
    feedback.toast.info('info');
    feedback.toast.warning('warn');
    feedback.toast.error('err');
    expect(toast.success).toHaveBeenCalledWith('ok');
    expect(toast.info).toHaveBeenCalledWith('info');
    expect(toast.warning).toHaveBeenCalledWith('warn');
    expect(toast.error).toHaveBeenCalledWith('err');
  });

  it('dialog 复用 Modal.confirm 并带上 sh-modal-confirm 协议', () => {
    feedback.dialog.confirm({ title: '删除？', okButtonProps: { danger: true } });
    expect(Modal.confirm).toHaveBeenCalledWith(expect.objectContaining({
      title: '删除？',
      className: 'sh-modal-confirm',
      okButtonProps: { danger: true },
    }));
  });

  it('StacksPage 的反馈统一走 feedback 档位，不再直接调用 sonner', () => {
    const src = read('src/pages/StacksPage.tsx');
    expect(src).toContain("import { feedback } from '../utils/feedback';");
    expect(src).not.toContain("from 'sonner'");
    expect(src.match(/feedback\.toast\.(success|info|warning|error)\(/g)?.length).toBeGreaterThanOrEqual(50);
  });

  it('toast.message / loading / dismiss 均通过 feedback 转发', () => {
    feedback.toast.message('msg');
    const id = feedback.toast.loading('loading...');
    feedback.toast.dismiss(id);
    expect(toast.message).toHaveBeenCalledWith('msg');
    expect(toast.loading).toHaveBeenCalledWith('loading...');
    expect(toast.dismiss).toHaveBeenCalledWith('toast-id-1');
  });

  it('全仓库 src/ 除受控入口外不再直接引用 sonner 或调用 Modal.confirm', () => {
    const collect = (dir: string, out: string[] = []): string[] => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) collect(full, out);
        else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
      }
      return out;
    };

    const files = collect(path.join(root, 'src'));
    const allowedSonner = new Set([
      'src/App.tsx',
      'src/utils/feedback.ts',
      'src/utils/ipcError.ts',
      'src/mods/modSandbox.ts',
    ]);
    const sonnerViolations: string[] = [];
    const modalConfirmViolations: string[] = [];

    for (const file of files) {
      const rel = path.relative(root, file).replace(/\\/g, '/');
      const content = fs.readFileSync(file, 'utf8');
      if (/['"]sonner['"]/.test(content)) {
        if (!allowedSonner.has(rel)) {
          sonnerViolations.push(rel);
        } else if (rel === 'src/App.tsx' && /import\s*\{[^}]*\btoast\b[^}]*\}\s*from\s*['"]sonner['"]/.test(content)) {
          sonnerViolations.push(`${rel} (must only import Toaster)`);
        }
      }
      if (/\bModal\.confirm\s*\(/.test(content) && rel !== 'src/utils/feedback.ts') {
        modalConfirmViolations.push(rel);
      }
    }

    expect(sonnerViolations).toEqual([]);
    expect(modalConfirmViolations).toEqual([]);
  });

  it('动效分工边界已在 motion.ts 与 modal-motion.css 明确写下', () => {
    expect(read('src/utils/motion.ts')).toContain('四套动效体系分工边界');
    expect(read('src/styles/modal-motion.css')).toContain('分工边界');
  });
});

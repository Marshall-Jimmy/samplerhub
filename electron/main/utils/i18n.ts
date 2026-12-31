/**
 * 主进程轻量双语：根据系统语言为非中文用户输出英文错误/提示文案。
 * 主进程不持有界面语言状态，使用 app.getLocale() 作为安全回退；
 * 未初始化 Electron 环境（单测 Node）时默认中文。
 */
import { app } from 'electron';

let nonZh = false;
try {
  const locale = (app as any)?.getLocale?.() || '';
  nonZh = !!locale && !/^zh/i.test(String(locale));
} catch {
  nonZh = false;
}

export function tr(zh: string, en: string): string {
  return nonZh ? en : zh;
}

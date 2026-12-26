/**
 * 主进程统一日志入口：统一走 electron-log（文件 + 控制台），不再直接调用 console.*。
 * 日志配置（文件大小、格式）在 electron/main/index.ts 启动时设置一次；这里只做转发，
 * 参数按原样传给 electron-log（支持 printf 风格与多参数）。
 */
import log from 'electron-log';

type LogFn = (...args: unknown[]) => void;

export const logger = {
  debug: ((...args: unknown[]) => log.debug(...args)) as LogFn,
  info: ((...args: unknown[]) => log.info(...args)) as LogFn,
  warn: ((...args: unknown[]) => log.warn(...args)) as LogFn,
  error: ((...args: unknown[]) => log.error(...args)) as LogFn,
};

export default logger;

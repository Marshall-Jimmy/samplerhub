/**
 * 渲染进程统一日志入口：所有 console 输出集中从这里走，带统一前缀。
 * 生产环境只保留 warn / error；debug 仅在开发环境输出。后续如需接入错误上报也只需改这一处。
 */
const PREFIX = '[SamplerHub]';
const isDev = (() => {
  try {
    return Boolean((import.meta as { env?: { DEV?: boolean } }).env?.DEV);
  } catch {
    return false;
  }
})();

type LogFn = (...args: unknown[]) => void;

export const logger = {
  debug: ((...args: unknown[]) => {
    if (isDev) console.debug(PREFIX, ...args);
  }) as LogFn,
  info: ((...args: unknown[]) => {
    if (isDev) console.info(PREFIX, ...args);
  }) as LogFn,
  warn: ((...args: unknown[]) => console.warn(PREFIX, ...args)) as LogFn,
  error: ((...args: unknown[]) => console.error(PREFIX, ...args)) as LogFn,
};

export default logger;

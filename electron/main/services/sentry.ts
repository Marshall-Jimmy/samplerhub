import { logger } from './logger';
import { app } from 'electron';

// 模拟 Sentry，当用户配置 DSN 后启用
// 实际集成时需要安装 @sentry/electron: npm install @sentry/electron
class SentryMock {
  static init(options: any) {
    if (!options.dsn) {
      logger.info('[Sentry] DSN not configured, skipping crash reporting');
      return;
    }
    logger.info('[Sentry] Initialized with DSN:', options.dsn);
    logger.info('[Sentry] Environment:', options.environment);
    logger.info('[Sentry] Release:', options.release);
  }

  static captureException(error: Error) {
    logger.error('[Sentry] Captured exception:', error);
  }

  static captureMessage(message: string) {
    logger.info('[Sentry] Captured message:', message);
  }
}

export function initSentry() {
  SentryMock.init({
    dsn: '', // 用户需要配置自己的 DSN
    environment: process.env.NODE_ENV || 'production',
    release: `samplerhub@${app.getVersion()}`,
    beforeSend(event: any) {
      // 可以添加用户同意检查
      return event;
    },
  });
}

export { SentryMock };

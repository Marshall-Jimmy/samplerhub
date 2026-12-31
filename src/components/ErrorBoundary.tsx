import { logger } from '../utils/logger';
import { uiClassTokens } from '../utils/uiClassTokens'
import React, { Component, ErrorInfo, ReactNode } from 'react';
import { tr } from '../i18n/uiLang';
import s from './ErrorBoundary.module.css';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  error: Error | null;
}

class ErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo): void {
    logger.error('[ErrorBoundary]', error, errorInfo);
    // 上报错误到主进程日志
    try {
      if (window.electronAPI?.send) {
        window.electronAPI.send('error:report', {
          source: 'ErrorBoundary',
          message: error.message,
          stack: error.stack,
          componentStack: errorInfo.componentStack,
          timestamp: new Date().toISOString(),
        });
      }
    } catch { /* 上报失败不影响用户体验 */ }
  }

  handleReload = () => {
    window.location.reload();
  };

  render() {
    if (this.state.hasError) {
      return (
        <div className={s.c1} data-ui={uiClassTokens([s], (s.c1))}>
          <div className={s.c2} data-ui={uiClassTokens([s], (s.c2))}>
            :(
          </div>
          <h2 className={s.c3} data-ui={uiClassTokens([s], (s.c3))}>
            {tr('出了点问题', 'Something went wrong')}
          </h2>
          <p className={s.c4} data-ui={uiClassTokens([s], (s.c4))}>
            {tr('应用遇到了一个意外错误。请尝试重新加载，如果问题持续存在，请联系开发者。', 'The app ran into an unexpected error. Try reloading; if the issue persists, please contact the developer.')}
          </p>
          <div className={s.c5} data-ui={uiClassTokens([s], (s.c5))}>
            <code className={s.c6} data-ui={uiClassTokens([s], (s.c6))}>
              {this.state.error?.message || 'Unknown error'}
            </code>
          </div>
          <button
            onClick={this.handleReload}
            className={s.c7}
            onMouseEnter={e => { (e.currentTarget as HTMLElement).style.opacity = '0.85'; }}
            onMouseLeave={e => { (e.currentTarget as HTMLElement).style.opacity = '1'; }}
           data-ui={uiClassTokens([s], (s.c7))}>
            {tr('重新加载', 'Reload')}
          </button>
        </div>
      );
    }

    return this.props.children;
  }
}

export default ErrorBoundary;

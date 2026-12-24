import { uiClassTokens } from '../../utils/uiClassTokens'
import React from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { ipcClient } from '../../services/ipcClient';
import s from './PerformanceMonitor.module.css';

const PerformanceMonitor: React.FC = () => {
  const { t } = useTranslation();
  const { data: perfData, isLoading } = useQuery({
    queryKey: ['performanceMetrics'],
    queryFn: () => ipcClient.getPerformanceMetrics(),
    refetchInterval: 10000,
  });

  const formatBytes = (bytes: number): string => {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  };

  const memory = perfData?.memory;

  return (
    <div className={s.c1} data-ui={uiClassTokens([s], (s.c1))}>
      <div className={s.c2} data-ui={uiClassTokens([s], (s.c2))}>
        <span className={s.c3} data-ui={uiClassTokens([s], (s.c3))}>{t('settings.startupTime')}</span>
        <span className={s.c4} data-ui={uiClassTokens([s], (s.c4))}>
          {isLoading ? '...' : `${perfData?.startupTime || 0}ms`}
        </span>
      </div>
      {memory && (
        <div className={s.c2} data-ui={uiClassTokens([s], (s.c2))}>
          <span className={s.c3} data-ui={uiClassTokens([s], (s.c3))}>{t('settings.memoryUsage')}</span>
          <span className={s.c4} data-ui={uiClassTokens([s], (s.c4))}>{memory.rss} MB</span>
        </div>
      )}
      <div className={s.c2} data-ui={uiClassTokens([s], (s.c2))}>
        <span className={s.c3} data-ui={uiClassTokens([s], (s.c3))}>{t('settings.databaseSize')}</span>
        <span className={s.c4} data-ui={uiClassTokens([s], (s.c4))}>
          {isLoading ? '...' : formatBytes(perfData?.databaseSize || 0)}
        </span>
      </div>
      <div className={s.c2} data-ui={uiClassTokens([s], (s.c2))}>
        <span className={s.c3} data-ui={uiClassTokens([s], (s.c3))}>{t('settings.sampleCount')}</span>
        <span className={s.c4} data-ui={uiClassTokens([s], (s.c4))}>
          {isLoading ? '...' : (perfData?.sampleCount || 0).toLocaleString()}
        </span>
      </div>
    </div>
  );
};

export default PerformanceMonitor;

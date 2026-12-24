import { uiClassTokens } from '../../utils/uiClassTokens'
import React from 'react';
import { Divider } from 'antd';
import { useTranslation } from 'react-i18next';
import { DashboardOutlined } from '@ant-design/icons';
import { useQuery } from '@tanstack/react-query';
import { ipcClient } from '../../services/ipcClient';
import s from './PerformanceTab.module.css';

const PerformancePanel: React.FC = () => {
  const { t } = useTranslation();
  const { data: perfData, isLoading } = useQuery({
    queryKey: ['performanceMetrics'],
    queryFn: () => ipcClient.getPerformanceMetrics(),
    refetchInterval: 5000,
  });

  const formatBytes = (bytes: number): string => {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  };

  const metrics = perfData?.metrics || {};
  const memory = perfData?.memory;

  return (
    <div id="tabpanel-performance" role="tabpanel" aria-labelledby="tab-performance" className={s.c1} data-ui={uiClassTokens([s], (s.c1))}>
      <section>
        <div className={s.c2} data-ui={uiClassTokens([s], (s.c2))}>
          <DashboardOutlined className={s.c3} />
          <span className={s.c4} data-ui={uiClassTokens([s], (s.c4))}>{t('settings.performance')}</span>
        </div>

        <div className={s.c5} data-ui={uiClassTokens([s], (s.c5))}>
          {/* 启动时间 */}
          <div className={s.c6} data-ui={uiClassTokens([s], (s.c6))}>
            <span className={s.c7} data-ui={uiClassTokens([s], (s.c7))}>{t('settings.startupTime')}</span>
            <span className={s.c8} data-ui={uiClassTokens([s], (s.c8))}>
              {isLoading ? t('common.loading') : `${perfData?.startupTime || 0}ms`}
            </span>
          </div>

          {/* 内存占用 */}
          {memory && (
            <div className={s.c9} data-ui={uiClassTokens([s], (s.c9))}>
              <div className={s.c10} data-ui={uiClassTokens([s], (s.c10))}>
                <span className={s.c7} data-ui={uiClassTokens([s], (s.c7))}>{t('settings.memoryUsage')}</span>
                <span className={s.c8} data-ui={uiClassTokens([s], (s.c8))}>{memory.rss} MB (RSS)</span>
              </div>
              <div className={s.c11} data-ui={uiClassTokens([s], (s.c11))}>
                <div className={s.c12} data-ui={uiClassTokens([s], (s.c12))}>
                  <span>Heap Used: {memory.heapUsed} MB</span>
                  <span>Heap Total: {memory.heapTotal} MB</span>
                </div>
                <div className={s.c13} data-ui={uiClassTokens([s], (s.c13))}>
                  <div className={s.p1} style={{ width: `${Math.min((memory.heapUsed / memory.heapTotal) * 100, 100)}%` }}  data-ui={uiClassTokens([s], (s.p1))}/>
                </div>
              </div>
            </div>
          )}

          {/* 数据库大小 */}
          <div className={s.c6} data-ui={uiClassTokens([s], (s.c6))}>
            <span className={s.c7} data-ui={uiClassTokens([s], (s.c7))}>{t('settings.databaseSize')}</span>
            <span className={s.c8} data-ui={uiClassTokens([s], (s.c8))}>
              {isLoading ? t('common.loading') : formatBytes(perfData?.databaseSize || 0)}
            </span>
          </div>

          {/* 采样数量 */}
          <div className={s.c6} data-ui={uiClassTokens([s], (s.c6))}>
            <span className={s.c7} data-ui={uiClassTokens([s], (s.c7))}>{t('settings.sampleCount')}</span>
            <span className={s.c8} data-ui={uiClassTokens([s], (s.c8))}>
              {isLoading ? t('common.loading') : (perfData?.sampleCount || 0).toLocaleString()}
            </span>
          </div>

          {/* 详细指标 */}
          {Object.keys(metrics).length > 0 && (
            <>
              <Divider style={{ margin: '8px 0', borderColor: 'var(--border-subtle)' }} />
              <span className={s.c14} data-ui={uiClassTokens([s], (s.c14))}>{t('settings.detailedMetrics')}</span>
              <div className={s.c15} data-ui={uiClassTokens([s], (s.c15))}>
                {Object.entries(metrics).map(([key, value]) => (
                  <div key={key} className={s.c16} data-ui={uiClassTokens([s], (s.c16))}>
                    <span className={s.c17} data-ui={uiClassTokens([s], (s.c17))}>{key}</span>
                    <span className={s.c18} data-ui={uiClassTokens([s], (s.c18))}>{value as number}ms</span>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      </section>

    </div>
  );
};

export default PerformancePanel;

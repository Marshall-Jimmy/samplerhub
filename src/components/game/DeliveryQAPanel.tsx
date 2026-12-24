import { uiClassTokens } from '../../utils/uiClassTokens'
import { CloseCircleFilled, WarningFilled, InfoCircleFilled } from '@ant-design/icons';
import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { ipcClient } from '../../services/ipcClient';
import s from './DeliveryQAPanel.module.css';

interface QAIssue {
  ruleId: string;
  severity: string;
  message: string;
  sampleId: number;
  fileName: string;
}

const DeliveryQAPanel: React.FC = () => {
  const { t } = useTranslation();
  const [issues, setIssues] = useState<QAIssue[]>([]);
  const [running, setRunning] = useState(false);

  const runCheck = async () => {
    setRunning(true);
    try {
      const result = await ipcClient.runDeliveryQA([]);
      setIssues(result.issues || []);
      toast.success(`质检完成: ${result.summary.total} 个问题`);
    } catch (err: any) {
      toast.error(err.message || '质检失败');
    } finally {
      setRunning(false);
    }
  };

  const errors = issues.filter(i => i.severity === 'error');
  const warnings = issues.filter(i => i.severity === 'warning');
  const infos = issues.filter(i => i.severity === 'info');

  const severityColors: Record<string, string> = {
    error: '#ef4444',
    warning: '#f59e0b',
    info: '#3b82f6',
  };

  return (
    <div className={s.c1} data-ui={uiClassTokens([s], (s.c1))}>
      <div className={s.c2} data-ui={uiClassTokens([s], (s.c2))}>
        <h3 className={s.c3} data-ui={uiClassTokens([s], (s.c3))}>交付质检</h3>
        <button
          onClick={runCheck}
          disabled={running}
          className={s.p1} style={{ background: running ? 'var(--bg-active)' : 'var(--brand-primary)', color: running ? 'var(--text-tertiary)' : '#fff', cursor: running ? 'not-allowed' : 'pointer' }}
         data-ui={uiClassTokens([s], (s.p1))}>
          {running ? '检查中...' : '运行质检'}
        </button>
      </div>

      {issues.length > 0 && (
        <>
          <div className={s.c4} data-ui={uiClassTokens([s], (s.c4))}>
            <span className={s.c5} data-ui={uiClassTokens([s], (s.c5))}><CloseCircleFilled /> {errors.length}</span>
            <span className={s.c6} data-ui={uiClassTokens([s], (s.c6))}><WarningFilled /> {warnings.length}</span>
            <span className={s.c7} data-ui={uiClassTokens([s], (s.c7))}><InfoCircleFilled /> {infos.length}</span>
            <span className={s.c8} data-ui={uiClassTokens([s], (s.c8))}>
              共 {issues.length} 项 / 8 规则
            </span>
          </div>

          <div className={s.c9} data-ui={uiClassTokens([s], (s.c9))}>
            {issues.map((issue, idx) => (
              <div
                key={`${issue.ruleId}-${issue.sampleId}-${idx}`}
                className={s.c10}
               data-ui={uiClassTokens([s], (s.c10))}>
                <span className={s.p2} style={{ color: severityColors[issue.severity] }} data-ui={uiClassTokens([s], (s.p2))}>
                  {issue.severity === 'error' ? <CloseCircleFilled /> : issue.severity === 'warning' ? <WarningFilled /> : <InfoCircleFilled />}
                </span>
                <span className={s.c11} data-ui={uiClassTokens([s], (s.c11))}>{issue.message}</span>
                <span className={s.c12} data-ui={uiClassTokens([s], (s.c12))}>
                  {issue.fileName}
                </span>
              </div>
            ))}
          </div>
        </>
      )}

      {!running && issues.length === 0 && (
        <div className={s.c13} data-ui={uiClassTokens([s], (s.c13))}>
          点击"运行质检"检查选中采样的交付规范
        </div>
      )}
    </div>
  );
};

export default DeliveryQAPanel;

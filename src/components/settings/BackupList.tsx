import { uiClassTokens } from '../../utils/uiClassTokens'
import React from 'react';
import { Button, Popconfirm } from 'antd';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { CloudDownloadOutlined } from '@ant-design/icons';
import { handleIpcError } from '../../utils/ipcError';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ipcClient } from '../../services/ipcClient';
import s from './BackupList.module.css';

const BackupList: React.FC = () => {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { data: backups = [], isLoading } = useQuery({
    queryKey: ['backups'],
    queryFn: () => ipcClient.listBackups(),
    refetchOnMount: true,
  });

  const formatSize = (bytes: number): string => {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  };

  const formatDate = (isoStr: string): string => {
    if (!isoStr) return '—';
    try {
      const d = new Date(isoStr);
      if (Number.isNaN(d.getTime())) return '—';
      return d.toLocaleString(undefined, {
        year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
      });
    } catch {
      return '—';
    }
  };

  if (isLoading) {
    return <span className={s.c1} data-ui={uiClassTokens([s], (s.c1))}>{t('settings.loading')}</span>;
  }

  if (backups.length === 0) {
    return <span className={s.c1} data-ui={uiClassTokens([s], (s.c1))}>{t('settings.noBackups')}</span>;
  }

  return (
    <div className={s.c2} data-ui={uiClassTokens([s], (s.c2))}>
      {backups.map((backup: { name: string; size: number; createdAt: string }) => (
        <div
          key={backup.name}
          className={s.c3}
         data-ui={uiClassTokens([s], (s.c3))}>
          <div className={s.c4} data-ui={uiClassTokens([s], (s.c4))}>
            <span className={s.c5} data-ui={uiClassTokens([s], (s.c5))}>
              {formatDate(backup.createdAt)}
            </span>
            <span className={s.c6} data-ui={uiClassTokens([s], (s.c6))}>
              {formatSize(backup.size)}
            </span>
          </div>
          <Popconfirm
            title={t('settings.restoreConfirm')}
            onConfirm={async () => {
              try {
                const result = await ipcClient.restoreBackup(backup.name);
                if (result.success) {
                  toast.success(t('settings.restoreSuccess'));
                } else {
                  toast.error(result.error || t('settings.restoreFailed'));
                }
              } catch (err) {
                handleIpcError(err, t('settings.restoreFailed'));
              }
            }}
            okText={t('common.confirm')}
            cancelText={t('common.cancel')}
          >
            <Button
              type="text"
              size="small"
              icon={<CloudDownloadOutlined />}
              title={t('settings.restore')}
              style={{ fontSize: 11, flexShrink: 0, marginLeft: 8 }}
            />
          </Popconfirm>
        </div>
      ))}
    </div>
  );
};

export default BackupList;

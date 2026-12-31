import { uiClassTokens } from '../../utils/uiClassTokens'
import React, { useEffect, useRef } from 'react';
import { Button } from 'antd';
import { useTranslation } from 'react-i18next';
import { feedback } from '../../utils/feedback';
import { KeyOutlined, ExportOutlined, ImportOutlined } from '@ant-design/icons';
import { SHORTCUT_LABELS, shortcutLabel, formatShortcut, shortcutFromEvent, DEFAULT_SHORTCUTS } from '../../stores/shortcutStore';
import s from './ShortcutsTab.module.css';

const ShortcutsPanel: React.FC<{
  shortcuts: typeof DEFAULT_SHORTCUTS;
  updateShortcut: (key: keyof typeof SHORTCUT_LABELS, value: string) => void;
  resetShortcuts: () => void;
  exportShortcuts: () => string;
  importShortcuts: (json: string) => boolean;
  recordingKey: keyof typeof SHORTCUT_LABELS | null;
  setRecordingKey: (key: keyof typeof SHORTCUT_LABELS | null) => void;
}> = ({ shortcuts, updateShortcut, resetShortcuts, exportShortcuts, importShortcuts, recordingKey, setRecordingKey }) => {
  const { t } = useTranslation();
  const recordingRef = useRef<keyof typeof SHORTCUT_LABELS | null>(null);

  useEffect(() => {
    recordingRef.current = recordingKey;
  }, [recordingKey]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!recordingRef.current) return;
      e.preventDefault();
      e.stopPropagation();
      const shortcut = shortcutFromEvent(e);
      if (shortcut) {
        updateShortcut(recordingRef.current, shortcut);
        setRecordingKey(null);
        feedback.toast.success(t('settings.shortcutRecorded'));
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [updateShortcut, setRecordingKey, t]);

  return (
    <div className={s.c1} data-ui={uiClassTokens([s], (s.c1))}>
      <div className={s.c2} data-ui={uiClassTokens([s], (s.c2))}>
        <div className={s.c3} data-ui={uiClassTokens([s], (s.c3))}>
          <KeyOutlined className={s.c4} />
          <span className={s.c5} data-ui={uiClassTokens([s], (s.c5))}>{t('settings.shortcuts')}</span>
        </div>
        <div className={s.c6} data-ui={uiClassTokens([s], (s.c6))}>
          <Button size="small" icon={<ExportOutlined />} onClick={() => {
            const json = exportShortcuts();
            const blob = new Blob([json], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = 'shortcuts.json';
            a.click();
            URL.revokeObjectURL(url);
            feedback.toast.success(t('settings.shortcutsExported'));
          }}>
            {t('settings.export')}
          </Button>
          <Button size="small" icon={<ImportOutlined />} onClick={() => {
            const input = document.createElement('input');
            input.type = 'file';
            input.accept = '.json';
            input.onchange = async (e) => {
              const file = (e.target as HTMLInputElement).files?.[0];
              if (!file) return;
              const text = await file.text();
              const ok = importShortcuts(text);
              if (ok) {
                feedback.toast.success(t('settings.shortcutsImported'));
              } else {
                feedback.toast.error(t('settings.shortcutsImportFailed'));
              }
            };
            input.click();
          }}>
            {t('settings.import')}
          </Button>
          <Button size="small" onClick={() => {
            resetShortcuts();
            feedback.toast.success(t('settings.shortcutsReset'));
          }}>
            {t('settings.reset')}
          </Button>
        </div>
      </div>

      <div className={`${s.c7} shortcuts-list`} data-ui={uiClassTokens([s], (`${s.c7} shortcuts-list`))}>
        {(Object.entries(SHORTCUT_LABELS) as [keyof typeof SHORTCUT_LABELS, string][]).map(([key]) => (
          <div
            key={key}
            className={`${s.p1} shortcut-row${recordingKey === key ? ' shortcut-row--recording' : ''}`}
            onClick={() => setRecordingKey(recordingKey === key ? null : key)}
           data-ui={uiClassTokens([s], (`${s.p1} shortcut-row${recordingKey === key ? ' shortcut-row--recording' : ''}`))}>
            <span className={s.c8} data-ui={uiClassTokens([s], (s.c8))}>{shortcutLabel(key)}</span>
            <span className={s.p2} style={{ color: recordingKey === key ? 'var(--brand-primary)' : 'var(--text-primary)' }} data-ui={uiClassTokens([s], (s.p2))}>
              {recordingKey === key ? t('settings.pressKey') : formatShortcut(shortcuts[key])}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
};

export default ShortcutsPanel;

import React, { useState, useEffect, lazy, Suspense } from 'react';
import { Modal } from 'antd';
import { useTranslation } from 'react-i18next';
import { LineIcon } from '../common/LineIcon';

import { useShortcutStore, SHORTCUT_LABELS } from '../../stores/shortcutStore';
import { modLoader } from '../../mods/modLoaderInstance';
import { ModManager } from '../mods/ModManager';
import GeneralTab from './GeneralTab';
import AiSettingsTab from './AiSettingsTab';
import ShortcutsPanel from './ShortcutsTab';
import s from '../../styles/components/settings-modal.module.css';

const ClassificationRuleEditor = lazy(() => import('./ClassificationRuleEditor'));

type TabId = 'general' | 'shortcuts' | 'rules' | 'mods' | 'ai';

interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
  onOpenDocs?: (tab?: string) => void;
  onOpenLayout?: () => void;
  initialTab?: TabId;
}

const TABS: { id: TabId; icon: React.ReactNode; labelKey: string }[] = [
  { id: 'general', icon: <LineIcon name="sliders" size={15} />, labelKey: 'settings.general' },
  { id: 'shortcuts', icon: <LineIcon name="command" size={15} />, labelKey: 'settings.shortcuts' },
  { id: 'rules', icon: <LineIcon name="list" size={15} />, labelKey: 'settings.rules' },
  { id: 'mods', icon: <LineIcon name="grid" size={15} />, labelKey: 'mods.title' },
  { id: 'ai', icon: <LineIcon name="sparkles" size={15} />, labelKey: 'settings.aiAssistant' },
];

const SettingsModal: React.FC<SettingsModalProps> = ({ open, onClose, onOpenDocs, onOpenLayout, initialTab }) => {
  const [activeTab, setActiveTab] = useState<TabId>(initialTab || 'general');
  useEffect(() => {
    if (open && initialTab) setActiveTab(initialTab);
  }, [open, initialTab]);
  const { t } = useTranslation();

  const shortcuts = useShortcutStore(st => st.shortcuts);
  const updateShortcut = useShortcutStore(st => st.updateShortcut);
  const resetShortcuts = useShortcutStore(st => st.resetShortcuts);
  const exportShortcuts = useShortcutStore(st => st.exportShortcuts);
  const importShortcuts = useShortcutStore(st => st.importShortcuts);
  const [recordingKey, setRecordingKey] = useState<keyof typeof SHORTCUT_LABELS | null>(null);

  return (
    <Modal
      className="ui-settings-modal"
      open={open}
      onCancel={onClose}
      footer={null}
      closable={false}
      width={920}
      title={null}
      styles={{
        content: { background: 'var(--bg-surface)', border: '1px solid var(--border-default)', borderRadius: 16, padding: 0, overflow: 'hidden' },
        body: { padding: 0, background: 'var(--bg-surface)' },
      }}
    >
      <div className={`${s.customHeader} ui-sheet__header`} style={{ justifyContent: 'space-between' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <div className={`${s.headerIconBox} ui-sheet__icon`}><LineIcon name="gearshape" size={16} /></div>
          <div>
            <div className={`${s.title} ui-sheet__title`}>{t('settings.title')}</div>
            <div className={s.subtitle}>外观、音频与播放器偏好 · 所有更改自动保存</div>
          </div>
        </div>
        <button type="button" onClick={onClose} aria-label="Close" data-settings-close className={`${s.railLayoutBtn} ui-btn`} style={{ width: 32, height: 32, padding: 0, borderRadius: 8, background: 'transparent' }}>
          <LineIcon name="xmark" size={13} />
        </button>
      </div>

      <div className={s.shell}>
        <aside className={`${s.rail} ui-rail`}>
          <div className={s.railList} role="tablist" aria-label={t('settings.title')} style={{ flexDirection: 'column' }}>
            {TABS.map(tab => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  id={`tab-${tab.id}`}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  role="tab"
                  aria-selected={active}
                  aria-controls={`tabpanel-${tab.id}`}
                  className={`${s.navItem} ui-rail-item ${active ? `${s.navActive} ui-rail-item--active` : ''}`}
                >
                  <span className={`${s.navIcon} ui-rail-icon`}>{tab.icon}</span>
                  <span>{t(tab.labelKey)}</span>
                </button>
              );
            })}
          </div>

          <div className={s.railFoot}>
            <div>想调整侧栏宽度、行高或缩放比例？</div>
            <button
              type="button"
              className={`${s.railLayoutBtn} ui-btn`}
              onClick={() => { onClose(); onOpenLayout?.(); }}
            >
              页面比例与布局定制
            </button>
          </div>
        </aside>

        <div className={`${s.pane} ui-sheet__pane`}>
          {activeTab === 'general' && <GeneralTab />}

          {activeTab === 'ai' && (
            <div id="tabpanel-ai" role="tabpanel" aria-labelledby="tab-ai">
              <AiSettingsTab />
            </div>
          )}

          {activeTab === 'shortcuts' && (
            <div id="tabpanel-shortcuts" role="tabpanel" aria-labelledby="tab-shortcuts">
              <ShortcutsPanel
                shortcuts={shortcuts}
                updateShortcut={updateShortcut}
                resetShortcuts={resetShortcuts}
                exportShortcuts={exportShortcuts}
                importShortcuts={importShortcuts}
                recordingKey={recordingKey}
                setRecordingKey={setRecordingKey}
              />
            </div>
          )}

          {activeTab === 'rules' && (
            <Suspense fallback={<div style={{ padding: 24, color: 'var(--text-tertiary)' }}>Loading...</div>}>
              <ClassificationRuleEditor />
            </Suspense>
          )}

          {activeTab === 'mods' && (
            <div id="tabpanel-mods" role="tabpanel" aria-labelledby="tab-mods">
              <ModManager modLoader={modLoader} onOpenDocs={onOpenDocs} />
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
};

export default SettingsModal;

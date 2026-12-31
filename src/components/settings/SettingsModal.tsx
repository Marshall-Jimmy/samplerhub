import { uiClassTokens } from '../../utils/uiClassTokens'
import React, { useState, useEffect, useRef, lazy, Suspense } from 'react';
import { Modal } from 'antd';
import { useTranslation } from 'react-i18next';
import { LineIcon } from '../common/LineIcon';

import { useShortcutStore, SHORTCUT_LABELS } from '../../stores/shortcutStore';
import { modLoader } from '../../mods/modLoaderInstance';
import { tr } from '../../i18n/uiLang';
import { modUIRegistry } from '../../mods/modUIRegistry';
import { ModManager } from '../mods/ModManager';
import { ModIcon } from '../mods/ModIcon';
import GeneralTab from './GeneralTab';
import AiSettingsTab from './AiSettingsTab';
import ShortcutsPanel from './ShortcutsTab';
import s from '../../styles/components/settings-modal.module.css';
import sInline from './SettingsModal.module.css';

const ClassificationRuleEditor = lazy(() => import('./ClassificationRuleEditor'));

type TabId = string;

interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
  onOpenDocs?: (tab?: string) => void;
  onOpenLayout?: () => void;
  initialTab?: string;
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
  const [modTabs, setModTabs] = useState(() => modUIRegistry.getSettingsTabs());
  useEffect(() => modUIRegistry.subscribe(() => setModTabs(modUIRegistry.getSettingsTabs())), []);
  useEffect(() => {
    if (open && initialTab) setActiveTab(initialTab);
  }, [open, initialTab]);
  useEffect(() => {
    const builtin = ['general', 'shortcuts', 'rules', 'mods', 'ai'];
    if (!builtin.includes(activeTab) && !modTabs.some(t => t.id === activeTab)) setActiveTab('general');
  }, [modTabs, activeTab]);

  // rc-dialog 的 Esc 监听挂在 .ant-modal-wrap 上：必须先把焦点移入弹窗，
  // 否则按 Esc 关不掉设置；关闭后把焦点还给触发按钮（与自绘弹窗的焦点契约一致）。
  const triggerRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (open) {
      triggerRef.current = (typeof document !== 'undefined' ? document.activeElement : null) as HTMLElement | null;
      const raf = requestAnimationFrame(() => {
        const dialog = document.querySelector<HTMLElement>('.ui-settings-modal');
        const closeBtn = dialog?.querySelector<HTMLElement>('[data-settings-close]');
        (closeBtn || dialog)?.focus();
      });
      return () => cancelAnimationFrame(raf);
    }
    const trigger = triggerRef.current;
    triggerRef.current = null;
    if (trigger?.isConnected) trigger.focus();
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); onClose(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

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
        body: { background: 'var(--bg-surface)' },
      }}
    >
      <div className={`${`${s.customHeader} ui-sheet__header`} ${sInline.c1}`}  data-ui={uiClassTokens([s, sInline], (`${`${s.customHeader} ui-sheet__header`} ${sInline.c1}`))}>
        <div className={sInline.c2} data-ui={uiClassTokens([s, sInline], (sInline.c2))}>
          <div className={`${s.headerIconBox} ui-sheet__icon`} data-ui={uiClassTokens([s, sInline], (`${s.headerIconBox} ui-sheet__icon`))}><LineIcon name="gearshape" size={16} /></div>
          <div>
            <div className={`${s.title} ui-sheet__title`} data-ui={uiClassTokens([s, sInline], (`${s.title} ui-sheet__title`))}>{t('settings.title')}</div>
            <div className={s.subtitle} data-ui={uiClassTokens([s, sInline], (s.subtitle))}>{t('settings.subtitle', '外观、音频与播放器偏好 · 所有更改自动保存')}</div>
          </div>
        </div>
        <button type="button" onClick={onClose} aria-label="Close" data-settings-close className={`${`${s.railLayoutBtn} ui-btn`} ${sInline.c3}`}  data-ui={uiClassTokens([s, sInline], (`${`${s.railLayoutBtn} ui-btn`} ${sInline.c3}`))}>
          <LineIcon name="xmark" size={13} />
        </button>
      </div>

      <div className={s.shell} data-ui={uiClassTokens([s, sInline], (s.shell))}>
        <aside className={`${s.rail} ui-rail`} data-ui={uiClassTokens([s, sInline], (`${s.rail} ui-rail`))}>
          <div className={`${s.railList} ${sInline.c4}`} role="tablist" aria-label={t('settings.title')}  data-ui={uiClassTokens([s, sInline], (`${s.railList} ${sInline.c4}`))}>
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
                 data-ui={uiClassTokens([s, sInline], (`${s.navItem} ui-rail-item ${active ? `${s.navActive} ui-rail-item--active` : ''}`))}>
                  <span className={`${s.navIcon} ui-rail-icon`} data-ui={uiClassTokens([s, sInline], (`${s.navIcon} ui-rail-icon`))}>{tab.icon}</span>
                  <span>{t(tab.labelKey)}</span>
                </button>
              );
            })}
            {modTabs.length > 0 && (
              <div style={{ margin: '10px 10px 4px', fontSize: 10.5, fontWeight: 600, color: 'var(--text-tertiary)', letterSpacing: '0.02em' }}>
                {tr('模组扩展', 'Mod extensions')}
              </div>
            )}
            {modTabs.map(mt => {
              const active = activeTab === mt.id;
              return (
                <button
                  key={mt.id}
                  id={`tab-${mt.id}`}
                  type="button"
                  onClick={() => setActiveTab(mt.id)}
                  role="tab"
                  aria-selected={active}
                  aria-controls={`tabpanel-${mt.id}`}
                  className={`${s.navItem} ui-rail-item ${active ? `${s.navActive} ui-rail-item--active` : ''}`}
                 data-ui={uiClassTokens([s, sInline], (`${s.navItem} ui-rail-item ${active ? `${s.navActive} ui-rail-item--active` : ''}`))}>
                  <span className={`${s.navIcon} ui-rail-icon`} data-ui={uiClassTokens([s, sInline], (`${s.navIcon} ui-rail-icon`))}>
                    <span style={{ color: active ? 'var(--brand-primary)' : 'var(--text-secondary)', display: 'inline-flex' }}>
                      <ModIcon icon={mt.icon} context={{ id: mt.id, label: mt.title }} size={15} strokeWidth={1.75} />
                    </span>
                  </span>
                  <span>{mt.title}</span>
                </button>
              );
            })}
          </div>

          <div className={s.railFoot} data-ui={uiClassTokens([s, sInline], (s.railFoot))}>
            <div>{t('settings.layoutTip', '想调整侧栏宽度、行高或缩放比例？')}</div>
            <button
              type="button"
              className={`${s.railLayoutBtn} ui-btn`}
              onClick={() => { onClose(); onOpenLayout?.(); }}
             data-ui={uiClassTokens([s, sInline], (`${s.railLayoutBtn} ui-btn`))}>
              {t('layoutCustomizer.entry', '页面比例与布局定制')}
            </button>
          </div>
        </aside>

        <div className={`${s.pane} ui-sheet__pane`} data-ui={uiClassTokens([s, sInline], (`${s.pane} ui-sheet__pane`))}>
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
            <Suspense fallback={<div className={sInline.c5} data-ui={uiClassTokens([s, sInline], (sInline.c5))}>Loading...</div>}>
              <ClassificationRuleEditor />
            </Suspense>
          )}

          {activeTab === 'mods' && (
            <div id="tabpanel-mods" role="tabpanel" aria-labelledby="tab-mods">
              <ModManager modLoader={modLoader} onOpenDocs={onOpenDocs} />
            </div>
          )}

          {modTabs.map(mt => {
            if (activeTab !== mt.id) return null;
            const ModTabComponent = mt.component;
            return (
              <div key={mt.id} id={`tabpanel-${mt.id}`} role="tabpanel" aria-labelledby={`tab-${mt.id}`} style={{ height: '100%', minHeight: 0, overflow: 'auto' }}>
                <ModTabComponent />
              </div>
            );
          })}
        </div>
      </div>
    </Modal>
  );
};

export default SettingsModal;

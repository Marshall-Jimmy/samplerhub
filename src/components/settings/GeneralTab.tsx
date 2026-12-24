import React, { useState } from 'react';
import { Slider, Switch, Button, Divider, Tag, Select, Input, Popconfirm, Modal } from 'antd';
import { useTranslation } from 'react-i18next';
import { useProfileStore } from '../../stores/profileStore';
import { PROFILE_CONFIGS, type AppMode } from '@shared/types/profile.types';
import { toast } from 'sonner';
import { handleIpcError } from '../../utils/ipcError';
import {
  SoundOutlined,
  RetweetOutlined,
  LineChartOutlined,
  FolderOutlined,
  DeleteOutlined,
  InfoCircleOutlined,
  BgColorsOutlined,
  UnorderedListOutlined,
  PlusOutlined,
  ReloadOutlined,
  GlobalOutlined,
  CloudUploadOutlined,
  ExportOutlined,
  ImportOutlined,
  HistoryOutlined,
  ExclamationCircleOutlined,
  AppstoreOutlined,
  DashboardOutlined,
  CustomerServiceOutlined,
  VideoCameraOutlined,
} from '@ant-design/icons';
import { useSettingsStore, BuiltinThemeName, THEME_LABELS, THEME_COLORS, CustomTheme } from '../../stores/settingsStore';
import { usePlayerStore } from '../../stores/playerStore';
import { ipcClient } from '../../services/ipcClient';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import BackupList from './BackupList';
import CustomThemeEditor from './CustomThemeEditor';
import PerformanceMonitor from './PerformanceMonitor';
import CollapsibleSection from '../common/CollapsibleSection';
import s from './GeneralTab.module.css';

const THEME_I18N_KEYS: Record<BuiltinThemeName, string> = {
  'glass-light': 'themes.glassLight',
  'glass-dark': 'themes.glassDark',
};


function adjustHex(hex: string, amount: number): string {
  const h = hex.replace('#', '');
  if (h.length !== 6) return hex;
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  const r = clamp(parseInt(h.slice(0, 2), 16) + amount);
  const g = clamp(parseInt(h.slice(2, 4), 16) + amount);
  const b = clamp(parseInt(h.slice(4, 6), 16) + amount);
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
}

const ThemeSwatchCard: React.FC<{ bg: string; primary: string; accent: string; label: string; isActive: boolean; onClick: () => void }> = ({
  bg, primary, accent, label, isActive, onClick,
}) => {
  const isLight = ['#F', '#f'].includes((bg || '#0')[0]) && (parseInt((bg || '#888888').slice(1, 3), 16) > 200);
  const sideBg = adjustHex(bg, isLight ? -8 : 9);
  const cardBg = adjustHex(bg, isLight ? -3 : 15);
  return (
    <button
      type="button"
      className={`ui-swatch glass-theme-swatch ${isActive ? 'ui-swatch--active glass-swatch-active' : ''}`}
      onClick={onClick}
      style={{
        display: 'flex', flexDirection: 'column', gap: 7, padding: 6,
        borderRadius: 12,
        border: isActive ? `1.5px solid ${primary}` : '1px solid var(--border-subtle)',
        background: isActive ? `${primary}12` : 'var(--bg-base)',
        cursor: 'pointer', transition: 'all 0.16s ease', outline: 'none',
        boxShadow: isActive ? `0 0 0 3px ${primary}1f` : 'none',
        textAlign: 'left',
      }}
    >
      <div style={{
        width: '100%', height: 58, borderRadius: 7, background: bg,
        border: '1px solid rgba(128,128,128,0.2)', overflow: 'hidden', display: 'flex', position: 'relative',
      }}>
        <div style={{ width: '24%', height: '100%', background: sideBg, borderRight: `1px solid rgba(128,128,128,0.15)`, padding: '6px 4px', display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div style={{ width: 14, height: 4, borderRadius: 2, background: primary, opacity: 0.85 }} />
          <div style={{ width: '80%', height: 3, borderRadius: 2, background: isLight ? 'rgba(0,0,0,0.18)' : 'rgba(255,255,255,0.18)' }} />
          <div style={{ width: '65%', height: 3, borderRadius: 2, background: isLight ? 'rgba(0,0,0,0.12)' : 'rgba(255,255,255,0.12)' }} />
        </div>
        <div className={s.c1}>
          <div className={s.c2}>
            <div style={{ width: 26, height: 5, borderRadius: 2, background: isLight ? 'rgba(0,0,0,0.35)' : 'rgba(255,255,255,0.5)' }} />
            <div style={{ width: 14, height: 7, borderRadius: 3, background: primary }} />
          </div>
          <div style={{ height: 13, borderRadius: 3, background: cardBg, display: 'flex', alignItems: 'center', gap: 2, padding: '0 4px' }}>
            {[0.4, 0.9, 0.6, 1, 0.5, 0.8, 0.45, 0.7, 0.3].map((v, i) => (
              <span key={i} style={{ width: 2, height: `${Math.round(v * 100)}%`, borderRadius: 1, background: i < 5 ? primary : accent, opacity: 0.85 }} />
            ))}
          </div>
          <div style={{ height: 9, borderRadius: 3, background: cardBg, opacity: 0.8 }} />
        </div>
        {isActive && (
          <span style={{
            position: 'absolute', top: 4, right: 4, width: 15, height: 15, borderRadius: '50%',
            background: primary, color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 9,
          }}>
            <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6L9 17l-5-5"/></svg>
          </span>
        )}
      </div>
      <span style={{ fontSize: 12, fontWeight: isActive ? 600 : 500, color: isActive ? primary : 'var(--text-secondary)', paddingLeft: 2 }}>{label}</span>
    </button>
  );
};

const GeneralTab: React.FC = () => {
  const { appMode, setAppMode } = useProfileStore();
  const {
    volume,
    autoPlayNext,
    waveformDataEnabled,
    theme: currentTheme,
    customThemes,
    onlineSampleEnabled,
    freesoundApiKey,
    pixabayApiKey,
    setVolume,
    setAutoPlayNext,
    setWaveformDataEnabled,
    setTheme,
    addCustomTheme,
    removeCustomTheme,
    exportCustomThemes,
    importCustomThemes,
    setOnlineSampleEnabled,
    setFreesoundApiKey,
    setPixabayApiKey,
  } = useSettingsStore();

  const [showCustomThemeEditor, setShowCustomThemeEditor] = useState(false);

  const setPlayerVolume = usePlayerStore(s => s.setVolume);
  const queryClient = useQueryClient();
  const { t, i18n } = useTranslation();

  const { data: watchedFolders = [] } = useQuery({
    queryKey: ['watchedFolders'],
    queryFn: () => ipcClient.getWatchedFolders(),
  });

  const handleVolumeChange = (value: number) => {
    setVolume(value);
    setPlayerVolume(value);
  };

  const handleRemoveFolder = async (folderPath: string) => {
    try {
      await ipcClient.removeWatchedFolder(folderPath);
      queryClient.invalidateQueries({ queryKey: ['watchedFolders'] });
    } catch (err) {
      handleIpcError(err, t('settings.removeFolder'));
    }
  };

  return (
    <div id="tabpanel-general" role="tabpanel" aria-labelledby="tab-general" className={s.c3}>
      {/* Playback Settings */}
      <section>
        <div className={s.c4}>
          <SoundOutlined className={s.c5} />
          <span className={s.c6}>{t('settings.playback')}</span>
        </div>

        <div className={s.c7}>
          <div className={s.c8}>
            <span className={s.c9}>{t('settings.volume')}</span>
            <div className={s.c10}>
              <Slider
                min={0}
                max={1}
                step={0.01}
                value={volume}
                onChange={handleVolumeChange}
                className={s.c11}
              />
              <span className={s.c12}>
                {Math.round(volume * 100)}%
              </span>
            </div>
          </div>

          <div className={s.c8}>
            <span className={s.c9}>{t('settings.autoPlayNext')}</span>
            <Switch
              checked={autoPlayNext}
              onChange={setAutoPlayNext}
              size="small"
            />
          </div>

          <div className={s.c8}>
            <span className={s.c9}>{t('settings.waveformEnabled')}</span>
            <Switch
              checked={waveformDataEnabled}
              onChange={setWaveformDataEnabled}
              size="small"
            />
          </div>

          <div className={s.c8}>
            <span className={s.c9}>{t('settings.onlineSampleEnabled')}</span>
            <Switch
              checked={onlineSampleEnabled}
              onChange={setOnlineSampleEnabled}
              size="small"
            />
          </div>

          {onlineSampleEnabled && (
            <div className={s.c13}>
              <div className={s.c14}>
                <span className={s.c15}>
                  {t('settings.freesoundApiKeyLabel')}
                </span>
                <Input
                  value={freesoundApiKey}
                  onChange={e => setFreesoundApiKey(e.target.value)}
                  placeholder={t('settings.freesoundApiKeyPlaceholder')}
                  size="small"
                  type="password"
                  className={s.c16}
                />
              </div>
              <div className={s.c14}>
                <span className={s.c15}>
                  {t('settings.pixabayApiKeyLabel')}
                </span>
                <Input
                  value={pixabayApiKey}
                  onChange={e => setPixabayApiKey(e.target.value)}
                  placeholder={t('settings.pixabayApiKeyPlaceholder')}
                  size="small"
                  type="password"
                  className={s.c16}
                />
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Workspace Mode */}
      <section>
        <div className={s.c4}>
          <AppstoreOutlined className={s.c5} />
          <span className={s.c6}>{t('settings.workspaceMode', '工作模式')}</span>
        </div>

        <div className={s.c17}>
          {(Object.keys(PROFILE_CONFIGS) as AppMode[]).map((mode) => {
            const cfg = PROFILE_CONFIGS[mode];
            const isActive = appMode === mode;
            return (
              <button
                key={mode}
                onClick={() => setAppMode(mode)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  padding: '8px 16px',
                  borderRadius: 8,
                  border: isActive
                    ? '1.5px solid var(--brand-primary)'
                    : '1px solid var(--border-default)',
                  background: isActive
                    ? 'var(--bg-active, rgba(99,102,241,0.12))'
                    : 'var(--bg-elevated, #1C1C21)',
                  cursor: 'pointer',
                  transition: 'all 0.2s ease',
                  outline: 'none',
                }}
              >
                <span style={{ fontSize: 17, color: isActive ? 'var(--brand-primary)' : 'var(--text-tertiary)', display: 'inline-flex' }}>
                  {mode === 'music' ? <CustomerServiceOutlined /> : mode === 'game' ? <AppstoreOutlined /> : <VideoCameraOutlined />}
                </span>
                <div className={s.c18}>
                  <span style={{
                    fontSize: 13,
                    fontWeight: isActive ? 600 : 400,
                    color: isActive ? 'var(--text-primary, #F0F0F3)' : 'var(--text-secondary, #A0A0AB)',
                  }}>
                    {cfg.label}
                  </span>
                  <span className={s.c19}>
                    {mode === 'music' ? t('settings.modeMusicDesc', '音乐制作') : mode === 'game' ? t('settings.modeGameDesc', '游戏音效') : t('settings.modePostDesc', '影视后期')}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      </section>

      <Divider className={s.c20} />

      {/* Theme */}
      <section>
        <div className={s.c4}>
          <BgColorsOutlined className={s.c5} />
          <span className={s.c6}>{t('settings.theme')}</span>
        </div>

        <div className={s.c21}>
          {(Object.entries(THEME_LABELS) as [BuiltinThemeName, string][]).map(([key, label]) => {
            const colors = THEME_COLORS[key];
            return (
              <ThemeSwatchCard
                key={key}
                bg={colors.bg}
                primary={colors.primary}
                accent={colors.accent}
                label={t(THEME_I18N_KEYS[key])}
                isActive={currentTheme === key}
                onClick={() => setTheme(key)}
              />
            );
          })}

          {/* 自定义主题 */}
          {customThemes.map(ct => {
            const isActive = currentTheme === `custom-${ct.id}`;
            return (
              <button
                key={ct.id}
                onClick={() => setTheme(`custom-${ct.id}`)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  padding: '7px 10px',
                  borderRadius: 10,
                  border: isActive
                    ? `1.5px solid ${ct.colors.brandPrimary}`
                    : '1px solid var(--border-default)',
                  background: isActive
                    ? `${ct.colors.brandPrimary}15`
                    : 'var(--bg-elevated)',
                  cursor: 'pointer',
                  transition: 'all 0.2s ease',
                  outline: 'none',
                }}
              >
                <span className={s.c22}>
                  <span style={{ width: 16, height: 16, borderRadius: 3, background: ct.colors.bgBase, border: '1px solid rgba(128,128,128,0.3)' }} />
                  <span style={{ width: 16, height: 16, borderRadius: 3, background: ct.colors.brandPrimary }} />
                  <span style={{ width: 16, height: 16, borderRadius: 3, background: ct.colors.brandAccent }} />
                </span>
                <span style={{
                  fontSize: 12,
                  color: isActive ? 'var(--text-primary)' : 'var(--text-secondary)',
                  fontWeight: isActive ? 600 : 400,
                }}>
                  {ct.name}
                </span>
                <Popconfirm title={t('settings.deleteTheme')} onConfirm={(e) => { e?.stopPropagation(); removeCustomTheme(ct.id); }} onCancel={(e) => e?.stopPropagation()}>
                  <DeleteOutlined className={s.c23} onClick={e => e.stopPropagation()} />
                </Popconfirm>
              </button>
            );
          })}

        </div>

        {/* 新建自定义主题按钮 */}
        <div className={s.c24}>
          <button
            onClick={() => setShowCustomThemeEditor(true)}
            className={s.c25}
          >
            <PlusOutlined className={s.c26} />
            {t('settings.customTheme')}
          </button>
        </div>

        {/* 自定义主题编辑器 */}
        {showCustomThemeEditor && (
          <CustomThemeEditor
            onSave={(theme) => { addCustomTheme(theme); setTheme(`custom-${theme.id}`); setShowCustomThemeEditor(false); toast.success(t('settings.themeCreated')); }}
            onCancel={() => setShowCustomThemeEditor(false)}
          />
        )}

        {/* 导入/导出主题 */}
        {customThemes.length > 0 && (
          <div className={s.c27}>
            <Button size="small" onClick={() => {
              const json = exportCustomThemes();
              navigator.clipboard.writeText(json);
              toast.success(t('settings.themeExported'));
            }}>{t('settings.exportThemes')}</Button>
            <Button size="small" onClick={() => {
              const input = document.createElement('input');
              input.type = 'file';
              input.accept = '.json';
              input.onchange = async (e) => {
                const file = (e.target as HTMLInputElement).files?.[0];
                if (!file) return;
                const text = await file.text();
                const result = importCustomThemes(text);
                toast.success(t('settings.themeImported', { imported: result.imported, skipped: result.skipped }));
              };
              input.click();
            }}>{t('settings.importThemes')}</Button>
          </div>
        )}
      </section>

      <Divider className={s.c20} />

      {/* Language */}
      <section>
        <div className={s.c28}>
          <div className={s.c29}>
            <GlobalOutlined className={s.c5} />
            <span className={s.c6}>{t('settings.language')}</span>
          </div>
          <Select
            size="small"
            value={i18n.language || 'zh-CN'}
            onChange={(val) => i18n.changeLanguage(val)}
            className={s.c30}
            options={[
              { value: 'zh-CN', label: t('settings.languageZh') },
              { value: 'en', label: t('settings.languageEn') },
              { value: 'ja', label: t('settings.languageJa') },
              { value: 'ko', label: t('settings.languageKo') },
              { value: 'fr', label: t('settings.languageFr') },
              { value: 'de', label: t('settings.languageDe') },
              { value: 'es', label: t('settings.languageEs') },
              { value: 'pt-BR', label: t('settings.languagePtBR') },
              { value: 'ru', label: t('settings.languageRu') },
              { value: 'it', label: t('settings.languageIt') },
              { value: 'ug', label: t('settings.languageUg') },
            ]}
          />
        </div>
      </section>

      <Divider className={s.c20} />
      <section>
        <div className={s.c28}>
          <div className={s.c29}>
            <FolderOutlined className={s.c5} />
            <span className={s.c6}>{t('settings.watchedFolders')}</span>
          </div>
          <div className={s.c31}>
            <Button
              size="small"
              icon={<PlusOutlined />}
              onClick={async () => {
                try {
                  const folders = await ipcClient.openFoldersDialog();
                  if (folders && folders.length > 0) {
                    for (const p of folders) {
                      await ipcClient.addWatchedFolder(p);
                    }
                    queryClient.invalidateQueries({ queryKey: ['watchedFolders'] });
                    queryClient.invalidateQueries({ queryKey: ['samples'] });
                  }
                } catch (err) {
                  handleIpcError(err, t('settings.addFolder'));
                }
              }}
            >
              {t('settings.addFolder')}
            </Button>
            <Button
              size="small"
              icon={<ReloadOutlined />}
              onClick={async () => {
                try {
                  for (const folder of watchedFolders) {
                    await ipcClient.scanFolder(folder.path);
                  }
                  queryClient.invalidateQueries({ queryKey: ['samples'] });
                  toast.success(t('settings.rescanComplete'));
                } catch (err) {
                  handleIpcError(err, t('settings.rescanFailed'));
                }
              }}
            >
              {t('settings.rescan')}
            </Button>
          </div>
        </div>

        <div className={s.c14}>
          {watchedFolders.length === 0 ? (
            <span className={s.c32}>{t('settings.noFolders')}</span>
          ) : (
            watchedFolders.map((folder: any) => (
              <div
                key={folder.id || folder.path}
                className={s.c33}
              >
                <div className={s.c34}>
                  <FolderOutlined className={s.c35} />
                  <span className={s.c36}>
                    {folder.path}
                  </span>
                </div>
                <div className={s.c37}>
                  <Button
                    type="text"
                    size="small"
                    icon={<ReloadOutlined />}
                    onClick={async () => {
                      try {
                        await ipcClient.scanFolder(folder.path);
                        queryClient.invalidateQueries({ queryKey: ['samples'] });
                      } catch (err) {
                        handleIpcError(err, t('settings.rescanFailed'));
                      }
                    }}
                    title={t('settings.rescanThis')}
                    className={s.c26}
                  />
                  <Button
                    type="text"
                    size="small"
                    danger
                    icon={<DeleteOutlined />}
                    onClick={() => handleRemoveFolder(folder.path)}
                    title={t('settings.removeFolder')}
                    className={s.c26}
                  />
                </div>
              </div>
            ))
          )}
        </div>
      </section>

      <Divider className={s.c20} />

      {/* File Management */}
      <section>
        <div className={s.c38}>
          <LineChartOutlined className={s.c5} />
          <span className={s.c6}>{t('settings.fileManagement')}</span>
        </div>
        <div className={s.c13}>
          <div className={s.c8}>
            <span className={s.c9}>{t('settings.detectDuplicates')}</span>
            <Button
              size="small"
              onClick={async () => {
                try {
                  const dupes = await ipcClient.getDuplicates();
                  const total = dupes.reduce((acc, d) => acc + d.count - 1, 0);
                  toast.success(t('settings.detectComplete', { count: dupes.length }));
                } catch (err) { handleIpcError(err, t('settings.detectFailed')); }
              }}
            >
              {t('settings.detect')}
            </Button>
          </div>
          <div className={s.c8}>
            <span className={s.c9}>{t('settings.cleanCorrupted')}</span>
            <Button
              size="small"
              danger
              onClick={async () => {
                try {
                  const count = await ipcClient.cleanCorrupted();
                  toast.success(t('settings.cleanComplete', { count }));
                  queryClient.invalidateQueries({ queryKey: ['samples'] });
                } catch (err) { handleIpcError(err, t('settings.cleanFailed')); }
              }}
            >
              {t('settings.clean')}
            </Button>
          </div>
        </div>
      </section>

      <Divider className={s.c20} />

      {/* Config Import/Export */}
      <section>
        <div className={s.c38}>
          <RetweetOutlined className={s.c5} />
          <span className={s.c6}>{t('settings.config')}</span>
        </div>
        <div className={s.c13}>
          <div className={s.c8}>
            <span className={s.c9}>{t('settings.exportConfig')}</span>
            <Button
              size="small"
              icon={<ExportOutlined />}
              onClick={async () => {
                try {
                  const result = await ipcClient.exportConfig();
                  if (result?.path) {
                    toast.success(t('settings.configExported'));
                  }
                } catch (err) {
                  handleIpcError(err, t('settings.exportConfig'));
                }
              }}
            >
              {t('settings.export')}
            </Button>
          </div>
          <div className={s.c8}>
            <span className={s.c9}>{t('settings.importConfig')}</span>
            <Button
              size="small"
              icon={<ImportOutlined />}
              onClick={async () => {
                try {
                  const result = await ipcClient.importConfig();
                  if (result.imported) {
                    toast.success(t('settings.configImported'));
                  }
                } catch (err) {
                  handleIpcError(err, t('settings.importConfig'));
                }
              }}
            >
              {t('settings.import')}
            </Button>
          </div>
        </div>
      </section>

      <Divider className={s.c20} />

      {/* Backup & Restore */}
      <section>
        <div className={s.c38}>
          <HistoryOutlined className={s.c5} />
          <span className={s.c6}>{t('settings.backup')}</span>
        </div>
        <div className={s.c13}>
          <div className={s.c8}>
            <span className={s.c9}>{t('settings.manualBackup')}</span>
            <Button
              size="small"
              icon={<CloudUploadOutlined />}
              onClick={async () => {
                try {
                  const result = await ipcClient.createBackup();
                  if (result.success) {
                    toast.success(t('settings.backupSuccess'));
                    queryClient.invalidateQueries({ queryKey: ['backups'] });
                  } else {
                    toast.error(result.error || t('settings.backupFailed'));
                  }
                } catch (err) {
                  handleIpcError(err, t('settings.manualBackup'));
                }
              }}
            >
              {t('settings.createBackup')}
            </Button>
          </div>

          {/* 备份列表 */}
          <BackupList />
        </div>
      </section>

      <Divider className={s.c20} />

      {/* Performance Monitor (collapsed) */}
      <CollapsibleSection
        title={t('settings.performance', '性能监控')}
        icon={<DashboardOutlined className={s.c5} />}
        defaultOpen={false}
      >
        <PerformanceMonitor />
      </CollapsibleSection>

      <Divider className={s.c20} />

      {/* Danger Zone */}
      <section>
        <div className={s.c4}>
          <ExclamationCircleOutlined className={s.c39} />
          <span className={s.c40}>{t('settings.dangerZone')}</span>
        </div>
        <div className={s.c13}>
          <div className={s.c8}>
            <div className={s.c41}>
              <span className={s.c9}>{t('settings.initializeDatabase')}</span>
              <span className={s.c42}>{t('settings.initializeDatabaseDesc')}</span>
            </div>
            <Button
              size="small"
              danger
              onClick={async () => {
                Modal.confirm({
                  title: t('settings.initializeConfirmTitle'),
                  content: t('settings.initializeConfirmContent'),
                  okText: t('settings.initializeConfirmOk'),
                  okButtonProps: { danger: true },
                  cancelText: t('settings.initializeConfirmCancel'),
                  onOk: async () => {
                    try {
                      await ipcClient.resetDatabase();
                      toast.success(t('settings.initializeSuccess'));
                      // 刷新页面以重新加载空数据库
                      window.location.reload();
                    } catch (err) {
                      handleIpcError(err, t('settings.initializeDatabase'));
                    }
                  },
                });
              }}
            >
              {t('settings.initialize')}
            </Button>
          </div>
        </div>
      </section>

      <Divider className={s.c20} />
      <section>
        <div className={s.c38}>
          <InfoCircleOutlined className={s.c5} />
          <span className={s.c6}>{t('settings.about')}</span>
        </div>
        <div className={s.c43}>
          <p className={s.c44}>
            Jima's SamplerHub v1.0.0
          </p>
          <p className={s.c45}>
            {t('settings.aboutDesc')}
          </p>
        </div>
      </section>
    </div>
  );
};

export default GeneralTab;

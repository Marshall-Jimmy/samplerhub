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

const THEME_I18N_KEYS: Record<BuiltinThemeName, string> = {
  'glass-light': 'themes.glassLight',
  'glass-dark': 'themes.glassDark',
  obsidian: 'themes.obsidian',
  midnight: 'themes.midnight',
  rose: 'themes.rose',
  forest: 'themes.forest',
  ink: 'themes.ink',
  light: 'themes.light',
  'high-contrast': 'themes.highContrast',
  aurora: 'themes.aurora',
  cyberpunk: 'themes.cyberpunk',
  sunset: 'themes.sunset',
  ocean: 'themes.ocean',
  lavender: 'themes.lavender',
  sakura: 'themes.sakura',
  mint: 'themes.mint',
  sand: 'themes.sand',
  teal: 'themes.teal',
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
        <div style={{ flex: 1, padding: '7px 8px', display: 'flex', flexDirection: 'column', gap: 5 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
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
    <div id="tabpanel-general" role="tabpanel" aria-labelledby="tab-general" style={{ display: 'flex', flexDirection: 'column', gap: 20, padding: '2px 0' }}>
      {/* Playback Settings */}
      <section>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 16 }}>
          <SoundOutlined style={{ color: 'var(--brand-primary)', fontSize: 14 }} />
          <span style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-primary)' }}>{t('settings.playback')}</span>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 16, paddingLeft: 22 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>{t('settings.volume')}</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, width: 200 }}>
              <Slider
                min={0}
                max={1}
                step={0.01}
                value={volume}
                onChange={handleVolumeChange}
                style={{ flex: 1, margin: 0 }}
              />
              <span style={{ fontSize: 12, color: 'var(--text-tertiary)', width: 36, textAlign: 'right' }}>
                {Math.round(volume * 100)}%
              </span>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>{t('settings.autoPlayNext')}</span>
            <Switch
              checked={autoPlayNext}
              onChange={setAutoPlayNext}
              size="small"
            />
          </div>

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>{t('settings.waveformEnabled')}</span>
            <Switch
              checked={waveformDataEnabled}
              onChange={setWaveformDataEnabled}
              size="small"
            />
          </div>

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>{t('settings.onlineSampleEnabled')}</span>
            <Switch
              checked={onlineSampleEnabled}
              onChange={setOnlineSampleEnabled}
              size="small"
            />
          </div>

          {onlineSampleEnabled && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
                  {t('settings.freesoundApiKeyLabel')}
                </span>
                <Input
                  value={freesoundApiKey}
                  onChange={e => setFreesoundApiKey(e.target.value)}
                  placeholder={t('settings.freesoundApiKeyPlaceholder')}
                  size="small"
                  type="password"
                  style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-default)', color: 'var(--text-primary)' }}
                />
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
                  {t('settings.pixabayApiKeyLabel')}
                </span>
                <Input
                  value={pixabayApiKey}
                  onChange={e => setPixabayApiKey(e.target.value)}
                  placeholder={t('settings.pixabayApiKeyPlaceholder')}
                  size="small"
                  type="password"
                  style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-default)', color: 'var(--text-primary)' }}
                />
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Workspace Mode */}
      <section>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 16 }}>
          <AppstoreOutlined style={{ color: 'var(--brand-primary)', fontSize: 14 }} />
          <span style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-primary)' }}>{t('settings.workspaceMode', '工作模式')}</span>
        </div>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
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
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start' }}>
                  <span style={{
                    fontSize: 13,
                    fontWeight: isActive ? 600 : 400,
                    color: isActive ? 'var(--text-primary, #F0F0F3)' : 'var(--text-secondary, #A0A0AB)',
                  }}>
                    {cfg.label}
                  </span>
                  <span style={{
                    fontSize: 10,
                    color: 'var(--text-tertiary, #71717A)',
                  }}>
                    {mode === 'music' ? t('settings.modeMusicDesc', '音乐制作') : mode === 'game' ? t('settings.modeGameDesc', '游戏音效') : t('settings.modePostDesc', '影视后期')}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      </section>

      <Divider style={{ margin: 0, borderColor: 'var(--border-subtle)' }} />

      {/* Theme */}
      <section>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 16 }}>
          <BgColorsOutlined style={{ color: 'var(--brand-primary)', fontSize: 14 }} />
          <span style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-primary)' }}>{t('settings.theme')}</span>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(138px, 1fr))', gap: 10 }}>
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
                <span style={{ display: 'flex', gap: 2, flexShrink: 0 }}>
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
                  <DeleteOutlined style={{ fontSize: 10, color: 'var(--text-disabled)' }} onClick={e => e.stopPropagation()} />
                </Popconfirm>
              </button>
            );
          })}

        </div>

        {/* 新建自定义主题按钮 */}
        <div style={{ marginTop: 10, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button
            onClick={() => setShowCustomThemeEditor(true)}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              padding: '6px 12px',
              borderRadius: 'var(--radius-md)',
              border: '1.5px dashed var(--border-default)',
              background: 'transparent',
              cursor: 'pointer',
              color: 'var(--text-tertiary)',
              fontSize: 12,
              transition: 'all 0.2s ease',
              outline: 'none',
            }}
          >
            <PlusOutlined style={{ fontSize: 11 }} />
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
          <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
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

      <Divider style={{ margin: 0, borderColor: 'var(--border-subtle)' }} />

      {/* Language */}
      <section>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <GlobalOutlined style={{ color: 'var(--brand-primary)', fontSize: 14 }} />
            <span style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-primary)' }}>{t('settings.language')}</span>
          </div>
          <Select
            size="small"
            value={i18n.language || 'zh-CN'}
            onChange={(val) => i18n.changeLanguage(val)}
            style={{ width: 140 }}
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

      <Divider style={{ margin: 0, borderColor: 'var(--border-subtle)' }} />
      <section>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <FolderOutlined style={{ color: 'var(--brand-primary)', fontSize: 14 }} />
            <span style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-primary)' }}>{t('settings.watchedFolders')}</span>
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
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

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {watchedFolders.length === 0 ? (
            <span style={{ fontSize: 12, color: 'var(--text-disabled)' }}>{t('settings.noFolders')}</span>
          ) : (
            watchedFolders.map((folder: any) => (
              <div
                key={folder.id || folder.path}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '6px 10px',
                  borderRadius: 'var(--radius-sm)',
                  background: 'var(--bg-elevated)',
                  border: '1px solid var(--border-subtle)',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 1, minWidth: 0 }}>
                  <FolderOutlined style={{ fontSize: 12, color: 'var(--brand-primary)', flexShrink: 0 }} />
                  <span style={{ fontSize: 12, color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {folder.path}
                  </span>
                </div>
                <div style={{ display: 'flex', gap: 4, flexShrink: 0, marginLeft: 8 }}>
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
                    style={{ fontSize: 11 }}
                  />
                  <Button
                    type="text"
                    size="small"
                    danger
                    icon={<DeleteOutlined />}
                    onClick={() => handleRemoveFolder(folder.path)}
                    title={t('settings.removeFolder')}
                    style={{ fontSize: 11 }}
                  />
                </div>
              </div>
            ))
          )}
        </div>
      </section>

      <Divider style={{ margin: 0, borderColor: 'var(--border-subtle)' }} />

      {/* File Management */}
      <section>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
          <LineChartOutlined style={{ color: 'var(--brand-primary)', fontSize: 14 }} />
          <span style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-primary)' }}>{t('settings.fileManagement')}</span>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>{t('settings.detectDuplicates')}</span>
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
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>{t('settings.cleanCorrupted')}</span>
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

      <Divider style={{ margin: 0, borderColor: 'var(--border-subtle)' }} />

      {/* Config Import/Export */}
      <section>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
          <RetweetOutlined style={{ color: 'var(--brand-primary)', fontSize: 14 }} />
          <span style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-primary)' }}>{t('settings.config')}</span>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>{t('settings.exportConfig')}</span>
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
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>{t('settings.importConfig')}</span>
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

      <Divider style={{ margin: 0, borderColor: 'var(--border-subtle)' }} />

      {/* Backup & Restore */}
      <section>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
          <HistoryOutlined style={{ color: 'var(--brand-primary)', fontSize: 14 }} />
          <span style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-primary)' }}>{t('settings.backup')}</span>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>{t('settings.manualBackup')}</span>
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

      <Divider style={{ margin: 0, borderColor: 'var(--border-subtle)' }} />

      {/* Performance Monitor (collapsed) */}
      <CollapsibleSection
        title={t('settings.performance', '性能监控')}
        icon={<DashboardOutlined style={{ color: 'var(--brand-primary)', fontSize: 14 }} />}
        defaultOpen={false}
      >
        <PerformanceMonitor />
      </CollapsibleSection>

      <Divider style={{ margin: 0, borderColor: 'var(--border-subtle)' }} />

      {/* Danger Zone */}
      <section>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 16 }}>
          <ExclamationCircleOutlined style={{ color: 'var(--error)', fontSize: 14 }} />
          <span style={{ fontSize: 14, fontWeight: 600, color: 'var(--error)' }}>{t('settings.dangerZone')}</span>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>{t('settings.initializeDatabase')}</span>
              <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>{t('settings.initializeDatabaseDesc')}</span>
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

      <Divider style={{ margin: 0, borderColor: 'var(--border-subtle)' }} />
      <section>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
          <InfoCircleOutlined style={{ color: 'var(--brand-primary)', fontSize: 14 }} />
          <span style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-primary)' }}>{t('settings.about')}</span>
        </div>
        <div style={{ paddingLeft: 22 }}>
          <p style={{ fontSize: 12, color: 'var(--text-tertiary)', margin: 0 }}>
            Jima's SamplerHub v1.0.0
          </p>
          <p style={{ fontSize: 12, color: 'var(--text-tertiary)', margin: '4px 0 0' }}>
            {t('settings.aboutDesc')}
          </p>
        </div>
      </section>
    </div>
  );
};

export default GeneralTab;

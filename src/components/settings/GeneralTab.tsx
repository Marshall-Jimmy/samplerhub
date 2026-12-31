import { uiClassTokens } from '../../utils/uiClassTokens'
import React, { useState } from 'react';
import { Switch, Button, Divider, Select, Input, Popconfirm } from 'antd';
import VolumeControl from '../player/VolumeControl';
import { useTranslation } from 'react-i18next';
import { useProfileStore } from '../../stores/profileStore';
import { PROFILE_CONFIGS, type AppMode } from '@shared/types/profile.types';
import { feedback } from '../../utils/feedback';
import { handleIpcError } from '../../utils/ipcError';
import { tr } from '../../i18n/uiLang';
import {
  SoundOutlined,
  RetweetOutlined,
  LineChartOutlined,
  FolderOutlined,
  DeleteOutlined,
  InfoCircleOutlined,
  BgColorsOutlined,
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
import { useSettingsStore, BuiltinThemeName, THEME_LABELS, THEME_COLORS } from '../../stores/settingsStore';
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
      className={`ui-swatch glass-theme-swatch${isActive ? ' ui-swatch--active glass-swatch-active' : ''} ${s.p1}`}
      onClick={onClick}
     data-ui={uiClassTokens([s], (`ui-swatch glass-theme-swatch${isActive ? ' ui-swatch--active glass-swatch-active' : ''} ${s.p1}`))}>
      <div className={s.p2} style={{ background: bg }} data-ui={uiClassTokens([s], (s.p2))}>
        <div className={s.p3} style={{ background: sideBg }} data-ui={uiClassTokens([s], (s.p3))}>
          <div className={s.p4} style={{ background: primary }}  data-ui={uiClassTokens([s], (s.p4))}/>
          <div className={s.p5} style={{ background: isLight ? 'rgba(0,0,0,0.18)' : 'rgba(255,255,255,0.18)' }}  data-ui={uiClassTokens([s], (s.p5))}/>
          <div className={s.p6} style={{ background: isLight ? 'rgba(0,0,0,0.12)' : 'rgba(255,255,255,0.12)' }}  data-ui={uiClassTokens([s], (s.p6))}/>
        </div>
        <div className={s.c1} data-ui={uiClassTokens([s], (s.c1))}>
          <div className={s.c2} data-ui={uiClassTokens([s], (s.c2))}>
            <div className={s.p7} style={{ background: isLight ? 'rgba(0,0,0,0.35)' : 'rgba(255,255,255,0.5)' }}  data-ui={uiClassTokens([s], (s.p7))}/>
            <div className={s.p8} style={{ background: primary }}  data-ui={uiClassTokens([s], (s.p8))}/>
          </div>
          <div className={s.p9} style={{ background: cardBg }} data-ui={uiClassTokens([s], (s.p9))}>
            {[0.4, 0.9, 0.6, 1, 0.5, 0.8, 0.45, 0.7, 0.3].map((v, i) => (
              <span key={i} className={s.p10} style={{ height: `${Math.round(v * 100)}%`, background: i < 5 ? primary : accent }}  data-ui={uiClassTokens([s], (s.p10))}/>
            ))}
          </div>
          <div className={s.p11} style={{ background: cardBg }}  data-ui={uiClassTokens([s], (s.p11))}/>
        </div>
        {isActive && (
          <span className={s.p12} style={{ background: primary }} data-ui={uiClassTokens([s], (s.p12))}>
            <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6L9 17l-5-5"/></svg>
          </span>
        )}
      </div>
      <span className={s.p13} data-ui={uiClassTokens([s], (s.p13))}>{label}</span>
    </button>
  );
};

const GeneralTab: React.FC = () => {
  const { appMode, setAppMode } = useProfileStore();
  const {
    autoPlayNext,
    waveformDataEnabled,
    theme: currentTheme,
    customThemes,
    onlineSampleEnabled,
    spliceDirectEnabled,
    freesoundApiKey,
    pixabayApiKey,
    setAutoPlayNext,
    setWaveformDataEnabled,
    setTheme,
    addCustomTheme,
    removeCustomTheme,
    exportCustomThemes,
    importCustomThemes,
    setOnlineSampleEnabled,
    setSpliceDirectEnabled,
    setFreesoundApiKey,
    setPixabayApiKey,
  } = useSettingsStore();

  const [showCustomThemeEditor, setShowCustomThemeEditor] = useState(false);

  const queryClient = useQueryClient();
  const { t, i18n } = useTranslation();

  const { data: watchedFolders = [] } = useQuery({
    queryKey: ['watchedFolders'],
    queryFn: () => ipcClient.getWatchedFolders(),
  });


  const handleRemoveFolder = async (folderPath: string) => {
    try {
      await ipcClient.removeWatchedFolder(folderPath);
      queryClient.invalidateQueries({ queryKey: ['watchedFolders'] });
    } catch (err) {
      handleIpcError(err, t('settings.removeFolder'));
    }
  };

  return (
    <div id="tabpanel-general" role="tabpanel" aria-labelledby="tab-general" className={`${s.c3} general-tab`} data-ui={uiClassTokens([s], (`${s.c3} general-tab`))}>
      {/* Playback Settings */}
      <section>
        <div className={s.c4} data-ui={uiClassTokens([s], (s.c4))}>
          <SoundOutlined className={s.c5} />
          <span className={s.c6} data-ui={uiClassTokens([s], (s.c6))}>{t('settings.playback')}</span>
        </div>

        <div className={s.c7} data-ui={uiClassTokens([s], (s.c7))}>
          <div className={s.c8} data-ui={uiClassTokens([s], (s.c8))}>
            <span className={s.c9} data-ui={uiClassTokens([s], (s.c9))}>{t('settings.volume')}</span>
            <div className={s.c10} data-ui={uiClassTokens([s], (s.c10))}>
              <VolumeControl />
            </div>
          </div>

          <div className={s.c8} data-ui={uiClassTokens([s], (s.c8))}>
            <span className={s.c9} data-ui={uiClassTokens([s], (s.c9))}>{t('settings.autoPlayNext')}</span>
            <Switch
              checked={autoPlayNext}
              onChange={setAutoPlayNext}
              size="small"
            />
          </div>

          <div className={s.c8} data-ui={uiClassTokens([s], (s.c8))}>
            <span className={s.c9} data-ui={uiClassTokens([s], (s.c9))}>{t('settings.waveformEnabled')}</span>
            <Switch
              checked={waveformDataEnabled}
              onChange={setWaveformDataEnabled}
              size="small"
            />
          </div>

          <div className={s.c8} data-ui={uiClassTokens([s], (s.c8))}>
            <span className={s.c9} data-ui={uiClassTokens([s], (s.c9))}>{t('settings.onlineSampleEnabled')}</span>
            <Switch
              checked={onlineSampleEnabled}
              onChange={setOnlineSampleEnabled}
              size="small"
            />
          </div>

          {onlineSampleEnabled && (
            <>
              <div className={s.c8} data-ui={uiClassTokens([s], (s.c8))}>
                <span className={s.c9} data-ui={uiClassTokens([s], (s.c9))}>{t('settings.spliceDirectEnabled')}</span>
                <Switch
                  checked={spliceDirectEnabled}
                  onChange={setSpliceDirectEnabled}
                  size="small"
                />
              </div>
              {spliceDirectEnabled && (
                <div className={s.c13} data-ui={uiClassTokens([s], (s.c13))}>
                  <span className={s.c15} data-ui={uiClassTokens([s], (s.c15))}>{t('settings.spliceDirectDesc')}</span>
                </div>
              )}
              <div className={s.c13} data-ui={uiClassTokens([s], (s.c13))}>
                <div className={s.c14} data-ui={uiClassTokens([s], (s.c14))}>
                <span className={s.c15} data-ui={uiClassTokens([s], (s.c15))}>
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
              <div className={s.c14} data-ui={uiClassTokens([s], (s.c14))}>
                <span className={s.c15} data-ui={uiClassTokens([s], (s.c15))}>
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
            </>
          )}
        </div>
      </section>

      {/* Workspace Mode */}
      <section>
        <div className={s.c4} data-ui={uiClassTokens([s], (s.c4))}>
          <AppstoreOutlined className={s.c5} />
          <span className={s.c6} data-ui={uiClassTokens([s], (s.c6))}>{t('settings.workspaceMode', '工作模式')}</span>
        </div>

        <div className={s.c17} data-ui={uiClassTokens([s], (s.c17))}>
          {(Object.keys(PROFILE_CONFIGS) as AppMode[]).map((mode) => {
            const isActive = appMode === mode;
            return (
              <button
                key={mode}
                onClick={() => setAppMode(mode)}
                className={s.p14} style={{ border: isActive
                    ? '1.5px solid var(--brand-primary)'
                    : '1px solid var(--border-default)', background: isActive
                    ? 'var(--bg-active)'
                    : 'var(--bg-elevated, #1C1C21)' }}
               data-ui={uiClassTokens([s], (s.p14))}>
                <span className={s.p15} style={{ color: isActive ? 'var(--brand-primary)' : 'var(--text-tertiary)' }} data-ui={uiClassTokens([s], (s.p15))}>
                  {mode === 'music' ? <CustomerServiceOutlined /> : mode === 'game' ? <AppstoreOutlined /> : <VideoCameraOutlined />}
                </span>
                <div className={s.c18} data-ui={uiClassTokens([s], (s.c18))}>
                  <span className={s.p16} style={{ color: isActive ? 'var(--text-primary, #F0F0F3)' : 'var(--text-secondary, #A0A0AB)' }} data-ui={uiClassTokens([s], (s.p16))}>
                    {mode === 'music' ? tr('音乐', 'Music') : mode === 'game' ? tr('游戏', 'Game') : tr('影视', 'Post')}
                  </span>
                  <span className={s.c19} data-ui={uiClassTokens([s], (s.c19))}>
                    {mode === 'music' ? t('settings.modeMusicDesc', '音乐制作') : mode === 'game' ? t('settings.modeGameDesc', '游戏音效') : t('settings.modePostDesc', '影视后期')}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      </section>

      <Divider className={s.c20} data-ui="c20" />

      {/* Theme */}
      <section>
        <div className={s.c4} data-ui={uiClassTokens([s], (s.c4))}>
          <BgColorsOutlined className={s.c5} />
          <span className={s.c6} data-ui={uiClassTokens([s], (s.c6))}>{t('settings.theme')}</span>
        </div>

        <div className={s.c21} data-ui={uiClassTokens([s], (s.c21))}>
          {(Object.entries(THEME_LABELS) as [BuiltinThemeName, string][]).map(([key]) => {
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
                className={s.p17} style={{ border: isActive
                    ? `1.5px solid ${ct.colors.brandPrimary}`
                    : '1px solid var(--border-default)', background: isActive
                    ? `${ct.colors.brandPrimary}15`
                    : 'var(--bg-elevated)' }}
               data-ui={uiClassTokens([s], (s.p17))}>
                <span className={s.c22} data-ui={uiClassTokens([s], (s.c22))}>
                  <span className={s.p18} style={{ background: ct.colors.bgBase }}  data-ui={uiClassTokens([s], (s.p18))}/>
                  <span className={s.p19} style={{ background: ct.colors.brandPrimary }}  data-ui={uiClassTokens([s], (s.p19))}/>
                  <span className={s.p19} style={{ background: ct.colors.brandAccent }}  data-ui={uiClassTokens([s], (s.p19))}/>
                </span>
                <span className={s.p20} style={{ color: isActive ? 'var(--text-primary)' : 'var(--text-secondary)', fontWeight: isActive ? 600 : 400 }} data-ui={uiClassTokens([s], (s.p20))}>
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
        <div className={s.c24} data-ui={uiClassTokens([s], (s.c24))}>
          <button
            onClick={() => setShowCustomThemeEditor(true)}
            className={s.c25}
           data-ui={uiClassTokens([s], (s.c25))}>
            <PlusOutlined className={s.c26} />
            {t('settings.customTheme')}
          </button>
        </div>

        {/* 自定义主题编辑器 */}
        {showCustomThemeEditor && (
          <CustomThemeEditor
            onSave={(theme) => { addCustomTheme(theme); setTheme(`custom-${theme.id}`); setShowCustomThemeEditor(false); feedback.toast.success(t('settings.themeCreated')); }}
            onCancel={() => setShowCustomThemeEditor(false)}
          />
        )}

        {/* 导入/导出主题 */}
        {customThemes.length > 0 && (
          <div className={s.c27} data-ui={uiClassTokens([s], (s.c27))}>
            <Button size="small" onClick={() => {
              const json = exportCustomThemes();
              navigator.clipboard.writeText(json);
              feedback.toast.success(t('settings.themeExported'));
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
                feedback.toast.success(t('settings.themeImported', { imported: result.imported, skipped: result.skipped }));
              };
              input.click();
            }}>{t('settings.importThemes')}</Button>
          </div>
        )}
      </section>

      <Divider className={s.c20} data-ui="c20" />

      {/* Language */}
      <section>
        <div className={s.c28} data-ui={uiClassTokens([s], (s.c28))}>
          <div className={s.c29} data-ui={uiClassTokens([s], (s.c29))}>
            <GlobalOutlined className={s.c5} />
            <span className={s.c6} data-ui={uiClassTokens([s], (s.c6))}>{t('settings.language')}</span>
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

      <Divider className={s.c20} data-ui="c20" />
      <section>
        <div className={s.c28} data-ui={uiClassTokens([s], (s.c28))}>
          <div className={s.c29} data-ui={uiClassTokens([s], (s.c29))}>
            <FolderOutlined className={s.c5} />
            <span className={s.c6} data-ui={uiClassTokens([s], (s.c6))}>{t('settings.watchedFolders')}</span>
          </div>
          <div className={s.c31} data-ui={uiClassTokens([s], (s.c31))}>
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
                  feedback.toast.success(t('settings.rescanComplete'));
                } catch (err) {
                  handleIpcError(err, t('settings.rescanFailed'));
                }
              }}
            >
              {t('settings.rescan')}
            </Button>
          </div>
        </div>

        <div className={s.c14} data-ui={uiClassTokens([s], (s.c14))}>
          {watchedFolders.length === 0 ? (
            <span className={s.c32} data-ui={uiClassTokens([s], (s.c32))}>{t('settings.noFolders')}</span>
          ) : (
            watchedFolders.map((folder: any) => (
              <div
                key={folder.id || folder.path}
                className={s.c33}
               data-ui={uiClassTokens([s], (s.c33))}>
                <div className={s.c34} data-ui={uiClassTokens([s], (s.c34))}>
                  <FolderOutlined className={s.c35} />
                  <span className={s.c36} data-ui={uiClassTokens([s], (s.c36))}>
                    {folder.path}
                  </span>
                </div>
                <div className={s.c37} data-ui={uiClassTokens([s], (s.c37))}>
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

      <Divider className={s.c20} data-ui="c20" />

      {/* File Management */}
      <section>
        <div className={s.c38} data-ui={uiClassTokens([s], (s.c38))}>
          <LineChartOutlined className={s.c5} />
          <span className={s.c6} data-ui={uiClassTokens([s], (s.c6))}>{t('settings.fileManagement')}</span>
        </div>
        <div className={s.c13} data-ui={uiClassTokens([s], (s.c13))}>
          <div className={s.c8} data-ui={uiClassTokens([s], (s.c8))}>
            <span className={s.c9} data-ui={uiClassTokens([s], (s.c9))}>{t('settings.detectDuplicates')}</span>
            <Button
              size="small"
              onClick={async () => {
                try {
                  const dupes = await ipcClient.getDuplicates();
                  feedback.toast.success(t('settings.detectComplete', { count: dupes.length }));
                } catch (err) { handleIpcError(err, t('settings.detectFailed')); }
              }}
            >
              {t('settings.detect')}
            </Button>
          </div>
          <div className={s.c8} data-ui={uiClassTokens([s], (s.c8))}>
            <span className={s.c9} data-ui={uiClassTokens([s], (s.c9))}>{t('settings.cleanCorrupted')}</span>
            <Button
              size="small"
              danger
              onClick={async () => {
                try {
                  const count = await ipcClient.cleanCorrupted();
                  feedback.toast.success(t('settings.cleanComplete', { count }));
                  queryClient.invalidateQueries({ queryKey: ['samples'] });
                } catch (err) { handleIpcError(err, t('settings.cleanFailed')); }
              }}
            >
              {t('settings.clean')}
            </Button>
          </div>
        </div>
      </section>

      <Divider className={s.c20} data-ui="c20" />

      {/* Config Import/Export */}
      <section>
        <div className={s.c38} data-ui={uiClassTokens([s], (s.c38))}>
          <RetweetOutlined className={s.c5} />
          <span className={s.c6} data-ui={uiClassTokens([s], (s.c6))}>{t('settings.config')}</span>
        </div>
        <div className={s.c13} data-ui={uiClassTokens([s], (s.c13))}>
          <div className={s.c8} data-ui={uiClassTokens([s], (s.c8))}>
            <span className={s.c9} data-ui={uiClassTokens([s], (s.c9))}>{t('settings.exportConfig')}</span>
            <Button
              size="small"
              icon={<ExportOutlined />}
              onClick={async () => {
                try {
                  const result = await ipcClient.exportConfig();
                  if (result?.path) {
                    feedback.toast.success(t('settings.configExported'));
                  }
                } catch (err) {
                  handleIpcError(err, t('settings.exportConfig'));
                }
              }}
            >
              {t('settings.export')}
            </Button>
          </div>
          <div className={s.c8} data-ui={uiClassTokens([s], (s.c8))}>
            <span className={s.c9} data-ui={uiClassTokens([s], (s.c9))}>{t('settings.importConfig')}</span>
            <Button
              size="small"
              icon={<ImportOutlined />}
              onClick={async () => {
                try {
                  const result = await ipcClient.importConfig();
                  if (result.imported) {
                    feedback.toast.success(t('settings.configImported'));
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

      <Divider className={s.c20} data-ui="c20" />

      {/* Backup & Restore */}
      <section>
        <div className={s.c38} data-ui={uiClassTokens([s], (s.c38))}>
          <HistoryOutlined className={s.c5} />
          <span className={s.c6} data-ui={uiClassTokens([s], (s.c6))}>{t('settings.backup')}</span>
        </div>
        <div className={s.c13} data-ui={uiClassTokens([s], (s.c13))}>
          <div className={s.c8} data-ui={uiClassTokens([s], (s.c8))}>
            <span className={s.c9} data-ui={uiClassTokens([s], (s.c9))}>{t('settings.manualBackup')}</span>
            <Button
              size="small"
              icon={<CloudUploadOutlined />}
              onClick={async () => {
                try {
                  const result = await ipcClient.createBackup();
                  if (result.success) {
                    feedback.toast.success(t('settings.backupSuccess'));
                    queryClient.invalidateQueries({ queryKey: ['backups'] });
                  } else {
                    feedback.toast.error(result.error || t('settings.backupFailed'));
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

      <Divider className={s.c20} data-ui="c20" />

      {/* Performance Monitor (collapsed) */}
      <CollapsibleSection
        title={t('settings.performance', '性能监控')}
        icon={<DashboardOutlined className={s.c5} />}
        defaultOpen={false}
      >
        <PerformanceMonitor />
      </CollapsibleSection>

      <Divider className={s.c20} data-ui="c20" />

      {/* Danger Zone */}
      <section>
        <div className={s.c4} data-ui={uiClassTokens([s], (s.c4))}>
          <ExclamationCircleOutlined className={s.c39} />
          <span className={s.c40} data-ui={uiClassTokens([s], (s.c40))}>{t('settings.dangerZone')}</span>
        </div>
        <div className={s.c13} data-ui={uiClassTokens([s], (s.c13))}>
          <div className={s.c8} data-ui={uiClassTokens([s], (s.c8))}>
            <div className={s.c41} data-ui={uiClassTokens([s], (s.c41))}>
              <span className={s.c9} data-ui={uiClassTokens([s], (s.c9))}>{t('settings.initializeDatabase')}</span>
              <span className={s.c42} data-ui={uiClassTokens([s], (s.c42))}>{t('settings.initializeDatabaseDesc')}</span>
            </div>
            <Button
              size="small"
              danger
              onClick={async () => {
                feedback.dialog.confirm({
                  title: t('settings.initializeConfirmTitle'),
                  content: t('settings.initializeConfirmContent'),
                  okText: t('settings.initializeConfirmOk'),
                  okButtonProps: { danger: true },
                  cancelText: t('settings.initializeConfirmCancel'),
                  onOk: async () => {
                    try {
                      await ipcClient.resetDatabase();
                      feedback.toast.success(t('settings.initializeSuccess'));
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

      <Divider className={s.c20} data-ui="c20" />
      <section>
        <div className={s.c38} data-ui={uiClassTokens([s], (s.c38))}>
          <InfoCircleOutlined className={s.c5} />
          <span className={s.c6} data-ui={uiClassTokens([s], (s.c6))}>{t('settings.about')}</span>
        </div>
        <div className={s.c43} data-ui={uiClassTokens([s], (s.c43))}>
          <p className={s.c44} data-ui={uiClassTokens([s], (s.c44))}>
            Jima&apos;s SamplerHub v{__APP_VERSION__}
          </p>
          <p className={s.c45} data-ui={uiClassTokens([s], (s.c45))}>
            {t('settings.aboutDesc')}
          </p>
        </div>
      </section>
    </div>
  );
};

export default GeneralTab;

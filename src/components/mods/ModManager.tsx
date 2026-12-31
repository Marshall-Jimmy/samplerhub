import { uiClassTokens } from '../../utils/uiClassTokens'
import React, { useState, useCallback, useRef, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { tr } from '../../i18n/uiLang';
import { UploadOutlined, DeleteOutlined, CheckCircleOutlined, CloseCircleOutlined, CodeOutlined, BookOutlined, ThunderboltOutlined, WarningOutlined } from '@ant-design/icons';
import { feedback } from '../../utils/feedback';
import { ModLoader } from '../../mods/ModLoader';
import { ModInstance, isApiCompatible } from '../../mods/types';
import wavetableSynthCode from '../../../mods/wavetable-synth.mod.js?raw';
import scaleKeyboardCode from '../../../mods/scale-keyboard.mod.js?raw';
import aiDescriptorCode from '../../../mods/ai-descriptor.mod.js?raw';
import modTestkitCode from '../../../mods/mod-testkit.mod.js?raw';

const OFFICIAL_EXAMPLES: Array<{ name: () => string; code: string }> = [
  { name: () => tr('模组测试套件', 'Mod Test Suite'), code: modTestkitCode },
  { name: () => tr('音阶键盘', 'Scale Keyboard'), code: scaleKeyboardCode },
  { name: () => tr('波表合成器', 'Wavetable Synth'), code: wavetableSynthCode },
  { name: () => tr('AI 描述生成器', 'AI Descriptor Generator'), code: aiDescriptorCode },
];

function extractModId(code: string): string | null {
  const m = code.match(/\bid\s*:\s*['"]([^'"]+)['"]/) || code.match(/@manifest\s*\{[\s\S]*?"id"\s*:\s*"([^"]+)"/);
  return m ? m[1] : null;
}

function extractModVersion(code: string): string {
  const m = code.match(/\bversion\s*:\s*['"]([^'"]+)['"]/);
  return m ? m[1] : '0.0.0';
}
import s from '../../styles/components/mods/mod-manager.module.css';
import sInline from './ModManager.module.css';

interface ModManagerProps {
  modLoader: ModLoader;
  onOpenDocs?: (tab?: string) => void;
}

export const ModManager: React.FC<ModManagerProps> = ({ modLoader, onOpenDocs }) => {
  const { t } = useTranslation();
  const [mods, setMods] = useState<ModInstance[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [installing, setInstalling] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // 订阅加载器变更：启动延迟恢复、窗口拖拽安装、启停均实时刷新列表
  useEffect(() => {
    setMods([...modLoader.getMods()]);
    return modLoader.subscribe(() => setMods([...modLoader.getMods()]));
  }, [modLoader]);

  const refreshMods = useCallback(() => {
    setMods([...modLoader.getMods()]);
  }, [modLoader]);

  const installFiles = useCallback(async (files: File[]) => {
    if (files.length === 0) return;
    setInstalling(true);
    setError(null);
    const errs: string[] = [];
    let okCount = 0;
    try {
      for (const file of files) {
        try {
          await modLoader.loadModFromFile(file);
          okCount++;
        } catch (err) {
          errs.push(`${file.name}: ${(err as Error).message}`);
        }
      }
      refreshMods();
      if (errs.length) setError(errs.join('；'));
      if (okCount > 0 && !errs.length) feedback.toast.success(tr('已安装并启用 {{count}} 个模组', 'Installed and enabled {{count}} mods').replace('{{count}}', String(okCount)));
    } finally {
      setInstalling(false);
    }
  }, [modLoader, refreshMods]);

  const handleInstall = useCallback(async (file: File) => {
    await installFiles([file]);
  }, [installFiles]);

  const handleInstallExamples = useCallback(async () => {
    if (installing) return;
    setInstalling(true);
    setError(null);
    let installed = 0;
    let updated = 0;
    let skipped = 0;
    const failed: string[] = [];
    try {
      for (const ex of OFFICIAL_EXAMPLES) {
        const id = extractModId(ex.code);
        const existing = id ? modLoader.getMod(id) : undefined;
        const targetVer = extractModVersion(ex.code);
        if (existing && existing.manifest.version === targetVer) { skipped++; continue; }
        try {
          await modLoader.loadModFromCode(ex.code, true);
          if (existing) updated++; else installed++;
        } catch (err) {
          failed.push(`${ex.name()}: ${(err as Error).message}`);
        }
      }
      refreshMods();
      if (failed.length) setError(failed.join('；'));
      feedback.toast.success(tr('官方示例：新装 {{installed}} 个，更新 {{updated}} 个，已是最新 {{skipped}} 个{{failed}}', 'Official examples: {{installed}} installed, {{updated}} updated, {{skipped}} up to date{{failed}}')
        .replace('{{installed}}', String(installed))
        .replace('{{updated}}', String(updated))
        .replace('{{skipped}}', String(skipped))
        .replace('{{failed}}', failed.length ? tr('，失败 {{count}} 个', ', {{count}} failed').replace('{{count}}', String(failed.length)) : ''));
    } finally {
      setInstalling(false);
    }
  }, [installing, modLoader, refreshMods]);

  const handleToggle = useCallback(async (id: string) => {
    const mod = modLoader.getMod(id);
    if (!mod) return;

    try {
      if (mod.enabled) {
        await modLoader.disableMod(id);
      } else {
        await modLoader.enableMod(id);
      }
      refreshMods();
    } catch (err) {
      setError((err as Error).message);
    }
  }, [modLoader, refreshMods]);

  const handleUninstall = useCallback(async (id: string) => {
    try {
      await modLoader.unloadMod(id);
      refreshMods();
    } catch (err) {
      setError((err as Error).message);
    }
  }, [modLoader, refreshMods]);

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);

    const files = Array.from(e.dataTransfer.files).filter(f => /\.(js|zip)$/i.test(f.name));
    void installFiles(files);
  }, [installFiles]);

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(true);
  }, []);

  const handleDragLeave = useCallback(() => {
    setDragOver(false);
  }, []);

  const handleFileSelect = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files) return;

    void installFiles(Array.from(files));
    e.target.value = '';
  }, [installFiles]);

  return (
    <div className={s.modManager} data-ui={uiClassTokens([s, sInline], (s.modManager))}>
      <div className={s.header} data-ui={uiClassTokens([s, sInline], (s.header))}>
        <h2 className={s.title} data-ui={uiClassTokens([s, sInline], (s.title))}>{t('mods.title')}</h2>
        <div className={s.headerActions} data-ui={uiClassTokens([s, sInline], (s.headerActions))}>
          <button className={s.examplesBtn} onClick={handleInstallExamples} disabled={installing} data-ui={uiClassTokens([s, sInline], (s.examplesBtn))}>
            <ThunderboltOutlined />
            <span>{installing ? tr('安装中…', 'Installing…') : tr('安装官方示例', 'Install official examples')}</span>
          </button>
          {onOpenDocs && (
            <button className={s.docsLink} onClick={() => onOpenDocs('mod-api')} data-ui={uiClassTokens([s, sInline], (s.docsLink))}>
              <BookOutlined />
              <span>{t('mods.viewDocs')}</span>
            </button>
          )}
        </div>
      </div>

      {/* Install area */}
      <div
        className={`${s.dropZone} ${dragOver ? s.dragOver : ''}`}
        onDrop={handleDrop}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
       data-ui={uiClassTokens([s, sInline], (`${s.dropZone} ${dragOver ? s.dragOver : ''}`))}>
        <UploadOutlined className={s.dropIcon} data-ui="dropIcon" />
        <p>{t('mods.dropToInstall')}</p>
        <span>{t('mods.or')}</span>
        <button
          className={s.browseBtn}
          onClick={() => fileInputRef.current?.click()}
          disabled={installing}
          style={{ opacity: installing ? 0.5 : 1, cursor: installing ? 'not-allowed' : 'pointer' }}
         data-ui={uiClassTokens([s, sInline], (s.browseBtn))}>
          {installing ? '...' : t('mods.browse')}
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept=".js,.zip"
          multiple
          className={s.fileInput}
          onChange={handleFileSelect}
         data-ui={uiClassTokens([s, sInline], (s.fileInput))}/>
      </div>

      {/* Error message */}
      {error && (
        <div className={s.error} data-ui={uiClassTokens([s, sInline], (s.error))}>
          <CloseCircleOutlined /> {error}
        </div>
      )}

      {/* Mod list */}
      <div className={s.modList} data-ui={uiClassTokens([s, sInline], (s.modList))}>
        {mods.length === 0 ? (
          <div className={s.empty} data-ui={uiClassTokens([s, sInline], (s.empty))}>{t('mods.noMods')}</div>
        ) : (
          mods.map((mod) => (
            <div key={mod.manifest.id} className={`${s.modItem} ${mod.enabled ? s.enabled : s.disabled}`} data-ui={uiClassTokens([s, sInline], (`${s.modItem} ${mod.enabled ? s.enabled : s.disabled}`))}>
              <div className={s.modInfo} data-ui={uiClassTokens([s, sInline], (s.modInfo))}>
                <div className={s.modHeader} data-ui={uiClassTokens([s, sInline], (s.modHeader))}>
                  <h3 className={s.modName} data-ui={uiClassTokens([s, sInline], (s.modName))}>{mod.manifest.name}</h3>
                  <span className={s.modVersion} data-ui={uiClassTokens([s, sInline], (s.modVersion))}>v{mod.manifest.version}</span>
                  {(() => {
                    const compat = isApiCompatible(mod.manifest.apiVersion);
                    if (!compat.compatible) {
                      return <span className={`${s.apiBadge} ${sInline.c1}`}  title={compat.reason} data-ui={uiClassTokens([s, sInline], (`${s.apiBadge} ${sInline.c1}`))}>API 不兼容</span>;
                    }
                    if (mod.manifest.apiVersion) {
                      return <span className={`${s.apiBadge} ${sInline.c2}`}  title={`API v${mod.manifest.apiVersion}`} data-ui={uiClassTokens([s, sInline], (`${s.apiBadge} ${sInline.c2}`))}>API {mod.manifest.apiVersion}</span>;
                    }
                    return <span className={`${s.apiBadge} ${sInline.c3}`}  title="Legacy mod (no apiVersion declared)" data-ui={uiClassTokens([s, sInline], (`${s.apiBadge} ${sInline.c3}`))}>Legacy</span>;
                  })()}
                </div>
                <p className={s.modDescription} data-ui={uiClassTokens([s, sInline], (s.modDescription))}>{mod.manifest.description}</p>
                <div className={s.modMeta} data-ui={uiClassTokens([s, sInline], (s.modMeta))}>
                  <span>{t('mods.author')}: {mod.manifest.author}</span>
                  <span className={s.modId} data-ui={uiClassTokens([s, sInline], (s.modId))}>ID: {mod.manifest.id}</span>
                </div>
                <div className={s.modPermissions} data-ui={uiClassTokens([s, sInline], (s.modPermissions))}>
                  {mod.manifest.permissions.map((perm) => (
                    <span key={perm} className={s.permissionTag} data-ui={uiClassTokens([s, sInline], (s.permissionTag))}>{perm}</span>
                  ))}
                </div>
                {mod.lastError && (
                  <div className={s.modError} title={mod.lastError} data-ui={uiClassTokens([s, sInline], (s.modError))}>
                    <WarningOutlined /> <span>{mod.lastError}</span>
                  </div>
                )}
              </div>

              <div className={s.modActions} data-ui={uiClassTokens([s, sInline], (s.modActions))}>
                <button
                  className={`${s.actionBtn} ${mod.enabled ? s.disableBtn : s.enableBtn}`}
                  onClick={() => handleToggle(mod.manifest.id)}
                  title={mod.enabled ? t('mods.disable') : t('mods.enable')}
                 data-ui={uiClassTokens([s, sInline], (`${s.actionBtn} ${mod.enabled ? s.disableBtn : s.enableBtn}`))}>
                  {mod.enabled ? <CloseCircleOutlined /> : <CheckCircleOutlined />}
                  <span>{mod.enabled ? t('mods.disable') : t('mods.enable')}</span>
                </button>

                <button
                  className={`${s.actionBtn} ${s.uninstallBtn}`}
                  onClick={() => handleUninstall(mod.manifest.id)}
                  title={t('mods.uninstall')}
                 data-ui={uiClassTokens([s, sInline], (`${s.actionBtn} ${s.uninstallBtn}`))}>
                  <DeleteOutlined />
                  <span>{t('mods.uninstall')}</span>
                </button>
              </div>
            </div>
          ))
        )}
      </div>

      {/* Developer mode hint */}
      <div className={s.devHint} data-ui={uiClassTokens([s, sInline], (s.devHint))}>
        <CodeOutlined />
        <span>{t('mods.devHint')}</span>
      </div>
    </div>
  );
};

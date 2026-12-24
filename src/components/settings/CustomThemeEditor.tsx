import { uiClassTokens } from '../../utils/uiClassTokens'
import React, { useState } from 'react';
import { Button, Input, ColorPicker } from 'antd';
import { useTranslation } from 'react-i18next';
import { CustomTheme } from '../../stores/settingsStore';
import s from './CustomThemeEditor.module.css';

export const CUSTOM_THEME_DEFAULTS: CustomTheme['colors'] = {
  bgBase: '#1E1E1E',
  bgSurface: '#262628',
  bgElevated: '#2D2D30',
  bgHover: '#363639',
  bgActive: '#3E3E42',
  borderSubtle: '#333336',
  borderDefault: '#414145',
  borderStrong: '#55555A',
  textPrimary: '#FFFFFF',
  textSecondary: '#A1A1A6',
  textTertiary: '#8E8E93',
  textDisabled: '#636366',
  brandPrimary: '#0A84FF',
  brandPrimaryHover: '#2B96FF',
  brandAccent: '#30D158',
};

export const COLOR_FIELD_KEYS: { key: keyof CustomTheme['colors']; labelKey: string; groupKey: string }[] = [
  { key: 'bgBase', labelKey: 'settings.themePreviewBgBase', groupKey: 'settings.themeColorsBg' },
  { key: 'bgSurface', labelKey: 'settings.themePreviewBgSurface', groupKey: 'settings.themeColorsBg' },
  { key: 'bgElevated', labelKey: 'settings.themePreviewBgElevated', groupKey: 'settings.themeColorsBg' },
  { key: 'bgHover', labelKey: 'settings.themePreviewBgHover', groupKey: 'settings.themeColorsBg' },
  { key: 'bgActive', labelKey: 'settings.themePreviewBgActive', groupKey: 'settings.themeColorsBg' },
  { key: 'borderSubtle', labelKey: 'settings.themePreviewBorderSubtle', groupKey: 'settings.themeColorsBorder' },
  { key: 'borderDefault', labelKey: 'settings.themePreviewBorderDefault', groupKey: 'settings.themeColorsBorder' },
  { key: 'borderStrong', labelKey: 'settings.themePreviewBorderStrong', groupKey: 'settings.themeColorsBorder' },
  { key: 'textPrimary', labelKey: 'settings.themePreviewTextPrimary', groupKey: 'settings.themeColorsText' },
  { key: 'textSecondary', labelKey: 'settings.themePreviewTextSecondary', groupKey: 'settings.themeColorsText' },
  { key: 'textTertiary', labelKey: 'settings.themePreviewTextTertiary', groupKey: 'settings.themeColorsText' },
  { key: 'textDisabled', labelKey: 'settings.themePreviewTextDisabled', groupKey: 'settings.themeColorsText' },
  { key: 'brandPrimary', labelKey: 'settings.themePreviewBrandPrimary', groupKey: 'settings.themeColorsBrand' },
  { key: 'brandPrimaryHover', labelKey: 'settings.themePreviewBrandPrimaryHover', groupKey: 'settings.themeColorsBrand' },
  { key: 'brandAccent', labelKey: 'settings.themePreviewBrandAccent', groupKey: 'settings.themeColorsBrand' },
];

const CustomThemeEditor: React.FC<{
  onSave: (theme: CustomTheme) => void;
  onCancel: () => void;
}> = ({ onSave, onCancel }) => {
  const { t } = useTranslation();
  const [name, setName] = useState(t('settings.customThemeName'));
  const [colors, setColors] = useState<CustomTheme['colors']>({ ...CUSTOM_THEME_DEFAULTS });

  const updateColor = (key: keyof CustomTheme['colors'], value: string) => {
    setColors(prev => ({ ...prev, [key]: value }));
  };

  const groups = [...new Set(COLOR_FIELD_KEYS.map(f => f.groupKey))];

  return (
    <div className={s.c1} data-ui={uiClassTokens([s], (s.c1))}>
      <div className={s.c2} data-ui={uiClassTokens([s], (s.c2))}>
        <Input
          value={name}
          onChange={e => setName(e.target.value)}
          placeholder={t('settings.customThemeName')}
          size="small"
          style={{ width: 160, background: 'var(--bg-base)', borderColor: 'var(--border-default)', color: 'var(--text-primary)' }}
        />
        <div className={s.c3} data-ui={uiClassTokens([s], (s.c3))}>
          <Button size="small" onClick={onCancel}>{t('common.cancel')}</Button>
          <Button size="small" type="primary" onClick={() => onSave({ id: Date.now().toString(), name, colors })}>{t('common.save')}</Button>
        </div>
      </div>

      {/* 预览 */}
      <div className={s.p1} style={{ background: colors.bgBase, border: `1px solid ${colors.borderDefault}` }} data-ui={uiClassTokens([s], (s.p1))}>
        <span className={s.c4} data-ui={uiClassTokens([s], (s.c4))}>
          <span className={s.p2} style={{ background: colors.bgBase, border: `1px solid ${colors.borderSubtle}` }}  data-ui={uiClassTokens([s], (s.p2))}/>
          <span className={s.p2} style={{ background: colors.bgSurface, border: `1px solid ${colors.borderSubtle}` }}  data-ui={uiClassTokens([s], (s.p2))}/>
          <span className={s.p2} style={{ background: colors.bgElevated, border: `1px solid ${colors.borderDefault}` }}  data-ui={uiClassTokens([s], (s.p2))}/>
          <span className={s.p2} style={{ background: colors.brandPrimary }}  data-ui={uiClassTokens([s], (s.p2))}/>
          <span className={s.p2} style={{ background: colors.brandAccent }}  data-ui={uiClassTokens([s], (s.p2))}/>
        </span>
        <div className={s.c5} data-ui={uiClassTokens([s], (s.c5))}>
          <span className={s.p3} style={{ color: colors.textPrimary }} data-ui={uiClassTokens([s], (s.p3))}>Aa {t('settings.themePreviewTextPrimary')}</span>
          <span className={s.p4} style={{ color: colors.textSecondary }} data-ui={uiClassTokens([s], (s.p4))}>Aa {t('settings.themePreviewTextSecondary')}</span>
          <span className={s.p5} style={{ color: colors.textTertiary }} data-ui={uiClassTokens([s], (s.p5))}>Aa {t('settings.themePreviewTextTertiary')}</span>
        </div>
      </div>

      {/* 颜色编辑 */}
      <div className={s.c6} data-ui={uiClassTokens([s], (s.c6))}>
        {groups.map(group => (
          <div key={group}>
            <div className={s.c7} data-ui={uiClassTokens([s], (s.c7))}>{t(group)}</div>
            <div className={s.c8} data-ui={uiClassTokens([s], (s.c8))}>
              {COLOR_FIELD_KEYS.filter(f => f.groupKey === group).map(field => (
                <div key={field.key} className={s.c9} data-ui={uiClassTokens([s], (s.c9))}>
                  <ColorPicker
                    size="small"
                    value={colors[field.key]}
                    onChange={(_, hex) => updateColor(field.key, hex)}
                  />
                  <span className={s.c10} data-ui={uiClassTokens([s], (s.c10))}>{t(field.labelKey)}</span>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};

export default CustomThemeEditor;

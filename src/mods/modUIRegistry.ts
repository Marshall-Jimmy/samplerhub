/**
 * 模组 UI 注册表 - 全局单例
 *
 * 统一存储模组注册的：
 * - 顶栏按钮（toolbar）
 * - 自定义面板（floating 浮动窗 / modal 模态框 / sidebar 侧栏卡片）
 * - 设置页额外选项卡（settings）
 * - 混音台扩展旋钮（mixer）
 * - 主题（theme：直接注册进 settingsStore.customThemes，出现在“设置→通用→主题”里）
 *
 * 组件通过 subscribe 监听变更；ModLoader 在模组禁用时自动调用作用域清理回调，确保零残留。
 */
import { logger } from '../utils/logger';
import { tr } from '../i18n/uiLang';
import React from 'react';
import { useSettingsStore, type CustomTheme } from '../stores/settingsStore';

export interface ModToolbarButton {
  id: string;
  icon: string;
  label?: string;
  tooltip: string;
  onClick: () => void;
}

export type ModPanelPosition = 'floating' | 'modal' | 'sidebar';

export interface ModPanel {
  id: string;
  title: string;
  icon?: string;
  component: React.ComponentType;
  position: ModPanelPosition;
}

export interface ModSettingsTab {
  id: string;
  title: string;
  icon?: string;
  component: React.ComponentType;
}

export interface ModMixerKnob {
  id: string;
  label: string;
  min: number;
  max: number;
  value: number;
  defaultValue: number;
  onChange: (value: number) => void;
}

const LIGHT_DEFAULTS = {
  bgBase: '#F2F2F7', bgSurface: '#FFFFFF', bgElevated: '#F9F9FB', bgHover: '#ECECF1', bgActive: '#E2E8F0',
  borderSubtle: 'rgba(0,0,0,0.07)', borderDefault: 'rgba(0,0,0,0.12)', borderStrong: 'rgba(0,0,0,0.2)',
  textPrimary: '#111827', textSecondary: '#4B5563', textTertiary: '#6B7280', textDisabled: '#9CA3AF',
  brandPrimary: '#007AFF', brandPrimaryHover: '#0066D6', brandAccent: '#34C759',
};

const DARK_DEFAULTS = {
  bgBase: '#141418', bgSurface: '#1C1C21', bgElevated: '#25252C', bgHover: '#2D2D36', bgActive: '#353542',
  borderSubtle: 'rgba(255,255,255,0.06)', borderDefault: 'rgba(255,255,255,0.12)', borderStrong: 'rgba(255,255,255,0.2)',
  textPrimary: '#F3F4F6', textSecondary: '#B8BAC4', textTertiary: '#8A8D98', textDisabled: '#5C5E66',
  brandPrimary: '#0A84FF', brandPrimaryHover: '#3399FF', brandAccent: '#30D158',
};

function isLightColor(color?: string): boolean {
  if (!color) return false;
  const m = color.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (!m) return false;
  let hex = m[1];
  if (hex.length === 3) hex = hex.split('').map(c => c + c).join('');
  const r = parseInt(hex.slice(0, 2), 16) / 255;
  const g = parseInt(hex.slice(2, 4), 16) / 255;
  const b = parseInt(hex.slice(4, 6), 16) / 255;
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return lum > 0.5;
}

function varsToCustomTheme(customId: string, name: string, vars: Record<string, string>): CustomTheme {
  const v = vars || {};
  const base = isLightColor(v['--bg-base'] || v['--bg-surface']) ? LIGHT_DEFAULTS : DARK_DEFAULTS;
  return {
    id: customId,
    name,
    colors: {
      bgBase: v['--bg-base'] || base.bgBase,
      bgSurface: v['--bg-surface'] || v['--bg-base'] || base.bgSurface,
      bgElevated: v['--bg-elevated'] || v['--bg-surface'] || base.bgElevated,
      bgHover: v['--bg-hover'] || base.bgHover,
      bgActive: v['--bg-active'] || base.bgActive,
      borderSubtle: v['--border-subtle'] || base.borderSubtle,
      borderDefault: v['--border-default'] || base.borderDefault,
      borderStrong: v['--border-strong'] || base.borderStrong,
      textPrimary: v['--text-primary'] || base.textPrimary,
      textSecondary: v['--text-secondary'] || base.textSecondary,
      textTertiary: v['--text-tertiary'] || base.textTertiary,
      textDisabled: v['--text-disabled'] || base.textDisabled,
      brandPrimary: v['--brand-primary'] || base.brandPrimary,
      brandPrimaryHover: v['--brand-primary-hover'] || v['--brand-primary'] || base.brandPrimaryHover,
      brandAccent: v['--brand-accent'] || v['--brand-primary'] || base.brandAccent,
    },
  };
}

class ModUIRegistry {
  private toolbarButtons = new Map<string, ModToolbarButton>();
  private panels = new Map<string, ModPanel>();
  private openPanels = new Set<string>();
  private settingsTabs = new Map<string, ModSettingsTab>();
  private mixerKnobs = new Map<string, ModMixerKnob>();
  private themes = new Map<string, { customThemeId: string; name: string }>();
  private listeners = new Set<() => void>();

  subscribe(listener: () => void) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private notify() {
    this.listeners.forEach(fn => { try { fn(); } catch { /* noop */ } });
  }

  // ─── 工具栏按钮 ───
  addButton(config: ModToolbarButton) {
    if (!config || !config.id) return;
    this.toolbarButtons.set(config.id, config);
    this.notify();
  }

  removeButton(id: string) {
    if (this.toolbarButtons.delete(id)) this.notify();
  }

  getButtons(): ModToolbarButton[] {
    return Array.from(this.toolbarButtons.values());
  }

  // ─── 面板 ───
  registerPanel(config: ModPanel) {
    if (!config || !config.id) return;
    this.panels.set(config.id, config);
    this.notify();
  }

  unregisterPanel(id: string) {
    const hadPanel = this.panels.delete(id);
    const hadOpen = this.openPanels.delete(id);
    if (hadPanel || hadOpen) this.notify();
  }

  getPanels(): ModPanel[] {
    return Array.from(this.panels.values());
  }

  getPanel(id: string): ModPanel | undefined {
    return this.panels.get(id);
  }

  openPanel(id: string) {
    if (!this.panels.has(id)) return;
    if (!this.openPanels.has(id)) {
      this.openPanels.add(id);
      this.notify();
    }
  }

  closePanel(id: string) {
    if (this.openPanels.delete(id)) this.notify();
  }

  isPanelOpen(id: string): boolean {
    return this.openPanels.has(id);
  }

  // ─── 设置页选项卡 ───
  addSettingsTab(config: ModSettingsTab) {
    if (!config || !config.id || typeof config.component !== 'function') return;
    this.settingsTabs.set(config.id, config);
    this.notify();
  }

  removeSettingsTab(id: string) {
    if (this.settingsTabs.delete(id)) this.notify();
  }

  getSettingsTabs(): ModSettingsTab[] {
    return Array.from(this.settingsTabs.values());
  }

  // ─── 混音旋钮 ───
  addKnob(config: ModMixerKnob) {
    if (!config || !config.id) return;
    this.mixerKnobs.set(config.id, config);
    this.notify();
  }

  removeKnob(id: string) {
    if (this.mixerKnobs.delete(id)) this.notify();
  }

  getKnobs(): ModMixerKnob[] {
    return Array.from(this.mixerKnobs.values());
  }

  setKnobValue(id: string, value: number) {
    const k = this.mixerKnobs.get(id);
    if (!k) return;
    const clamped = Math.max(k.min, Math.min(k.max, value));
    this.mixerKnobs.set(id, { ...k, value: clamped });
    try { k.onChange(clamped); } catch (e) { logger.error('[ModKnob] onChange error', e); }
    this.notify();
  }

  // ─── 主题 ───
  registerTheme(theme: { id: string; name: string; variables: Record<string, string> }): string {
    if (!theme || !theme.id) throw new Error(tr('theme.register 需要 id', 'theme.register requires id'));
    const customThemeId = `mod-${theme.id.replace(/[^a-zA-Z0-9_-]/g, '-')}`.slice(0, 60);
    const ct = varsToCustomTheme(customThemeId, theme.name || theme.id, theme.variables);
    const st = useSettingsStore.getState();
    if (st.customThemes.some(t => t.id === customThemeId)) {
      st.updateCustomTheme(customThemeId, { name: ct.name, colors: ct.colors });
    } else {
      st.addCustomTheme(ct);
    }
    this.themes.set(theme.id, { customThemeId, name: ct.name });
    this.notify();
    return customThemeId;
  }

  unregisterTheme(id: string) {
    const entry = this.themes.get(id);
    this.themes.delete(id);
    if (entry) {
      const st = useSettingsStore.getState();
      if (st.theme === `custom-${entry.customThemeId}`) st.setTheme('glass-light');
      st.removeCustomTheme(entry.customThemeId);
    }
    this.notify();
  }

  activateTheme(id: string) {
    if (id === 'glass-light' || id === 'glass-dark') {
      useSettingsStore.getState().setTheme(id);
      return;
    }
    const entry = this.themes.get(id);
    const customId = entry?.customThemeId || id.replace(/^custom-/, '');
    const st = useSettingsStore.getState();
    if (st.customThemes.some(t => t.id === customId)) {
      st.setTheme(`custom-${customId}`);
    }
  }

  clear() {
    for (const id of Array.from(this.themes.keys())) this.unregisterTheme(id);
    this.toolbarButtons.clear();
    this.panels.clear();
    this.openPanels.clear();
    this.settingsTabs.clear();
    this.mixerKnobs.clear();
    this.notify();
  }
}

export const modUIRegistry = new ModUIRegistry();

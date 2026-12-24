import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { TimbreChoice } from '../services/midi/midiTimbres';

export type BuiltinThemeName = 'glass-light' | 'glass-dark';

export type ThemeName = BuiltinThemeName | `custom-${string}`;

export interface CustomTheme {
  id: string;
  name: string;
  colors: {
    bgBase: string;
    bgSurface: string;
    bgElevated: string;
    bgHover: string;
    bgActive: string;
    borderSubtle: string;
    borderDefault: string;
    borderStrong: string;
    textPrimary: string;
    textSecondary: string;
    textTertiary: string;
    textDisabled: string;
    brandPrimary: string;
    brandPrimaryHover: string;
    brandAccent: string;
  };
}

export const THEME_LABELS: Record<BuiltinThemeName, string> = {
  'glass-light': '浅色',
  'glass-dark': '深色',
};

export const THEME_COLORS: Record<BuiltinThemeName, { primary: string; bg: string; accent: string }> = {
  'glass-light': { primary: '#007AFF', bg: '#F2F2F7', accent: '#34C759' },
  'glass-dark': { primary: '#0A84FF', bg: '#1E1E1E', accent: '#30D158' },
};

/** 将自定义主题的 colors 应用到 document */
export function applyCustomTheme(theme: CustomTheme) {
  const root = document.documentElement;
  root.setAttribute('data-theme', `custom-${theme.id}`);
  const c = theme.colors;
  const vars: Record<string, string> = {
    '--bg-base': c.bgBase,
    '--bg-surface': c.bgSurface,
    '--bg-elevated': c.bgElevated,
    '--bg-hover': c.bgHover,
    '--bg-active': c.bgActive,
    '--border-subtle': c.borderSubtle,
    '--border-default': c.borderDefault,
    '--border-strong': c.borderStrong,
    '--text-primary': c.textPrimary,
    '--text-secondary': c.textSecondary,
    '--text-tertiary': c.textTertiary,
    '--text-disabled': c.textDisabled,
    '--brand-primary': c.brandPrimary,
    '--brand-primary-hover': c.brandPrimaryHover,
    '--brand-accent': c.brandAccent,
    '--brand-accent-dim': `${c.brandAccent}26`,
    '--scrollbar-thumb': c.borderDefault,
    '--scrollbar-thumb-hover': c.borderStrong,
    '--selection-bg': `${c.brandPrimary}66`,
  };
  Object.entries(vars).forEach(([key, value]) => root.style.setProperty(key, value));
}

/** 清除自定义主题的 inline styles */
export function clearCustomTheme() {
  const root = document.documentElement;
  const customVars = [
    '--bg-base', '--bg-surface', '--bg-elevated', '--bg-hover', '--bg-active',
    '--border-subtle', '--border-default', '--border-strong',
    '--text-primary', '--text-secondary', '--text-tertiary', '--text-disabled',
    '--brand-primary', '--brand-primary-hover', '--brand-accent', '--brand-accent-dim',
    '--scrollbar-thumb', '--scrollbar-thumb-hover', '--selection-bg',
  ];
  customVars.forEach(v => root.style.removeProperty(v));
}

/** 快捷键配置 */
export interface ShortcutConfig {
  playPause: string;       // 播放/暂停
  navigateUp: string;      // 上移
  navigateDown: string;    // 下移
  playSelected: string;    // 播放选中
  toggleFavorite: string;  // 切换收藏
  focusSearch: string;     // 聚焦搜索
  toggleFilter: string;    // 切换筛选面板
  selectAll: string;       // 全选
  escape: string;          // 取消/关闭
}

export const DEFAULT_SHORTCUTS: ShortcutConfig = {
  playPause: 'Space',
  navigateUp: 'j',
  navigateDown: 'k',
  playSelected: 'Enter',
  toggleFavorite: 'l',
  focusSearch: 'Ctrl+f',
  toggleFilter: 'Ctrl+Shift+f',
  selectAll: 'Ctrl+a',
  escape: 'Escape',
};

/** 解析快捷键字符串为匹配函数 */
export function parseShortcut(shortcut: string): (e: KeyboardEvent) => boolean {
  const parts = shortcut.toLowerCase().split('+').map(p => p.trim());
  const key = parts[parts.length - 1];
  const hasCtrl = parts.includes('ctrl') || parts.includes('cmd') || parts.includes('meta');
  const hasShift = parts.includes('shift');
  const hasAlt = parts.includes('alt');

  return (e: KeyboardEvent) => {
    const ctrlMatch = hasCtrl ? (e.ctrlKey || e.metaKey) : !e.ctrlKey && !e.metaKey;
    const shiftMatch = hasShift ? e.shiftKey : !e.shiftKey;
    const altMatch = hasAlt ? e.altKey : !e.altKey;
    const keyMatch = e.key.toLowerCase() === key || e.code.toLowerCase() === key;
    return ctrlMatch && shiftMatch && altMatch && keyMatch;
  };
}

export interface LayoutPrefs {
  /** Electron native page zoom factor (0.8 - 1.25) */
  uiScale: number;
  /** Sidebar width in px (180 - 360) */
  sidebarWidth: number;
  /** Sample detail drawer width in px (240 - 560) */
  detailPanelWidth: number;
  /** Sample list row height in px (40 - 76) */
  listRowHeight: number;
  /** Bottom player bar height in px (56 - 96) */
  playerBarHeight: number;
  /** Corner radius base in px (2 - 20) */
  uiRadius: number;
}

export const DEFAULT_LAYOUT_PREFS: LayoutPrefs = {
  uiScale: 1,
  sidebarWidth: 256,
  detailPanelWidth: 320,
  listRowHeight: 50,
  playerBarHeight: 72,
  uiRadius: 10,
};

export interface AiConfig {
  provider: string;
  baseUrl: string;
  apiKey: string;
  model: string;
}

export const DEFAULT_AI_CONFIG: AiConfig = {
  provider: 'openai',
  baseUrl: 'https://api.openai.com/v1',
  apiKey: '',
  model: 'gpt-4o-mini',
};

interface SettingsState extends LayoutPrefs {
  aiConfig: AiConfig;
  setAiConfig: (partial: Partial<AiConfig>) => void;
  volume: number;
  /** MIDI 试听音色偏好（'auto' = 按分类/GM 智能匹配，或具体 TimbreId） */
  midiInstrument: TimbreChoice;
  autoPlayNext: boolean;
  waveformDataEnabled: boolean;
  theme: ThemeName;
  customThemes: CustomTheme[];
  shortcuts: ShortcutConfig;
  onlineSampleEnabled: boolean;
  freesoundApiKey: string;
  pixabayApiKey: string;
  onlineDownloadFolder: string;
  hasCompletedOnboarding: boolean;

  setVolume: (volume: number) => void;
  setMidiInstrument: (choice: TimbreChoice) => void;
  setAutoPlayNext: (enabled: boolean) => void;
  setWaveformDataEnabled: (enabled: boolean) => void;
  setTheme: (theme: ThemeName) => void;
  setShortcuts: (shortcuts: Partial<ShortcutConfig>) => void;
  resetShortcuts: () => void;
  addCustomTheme: (theme: CustomTheme) => void;
  removeCustomTheme: (id: string) => void;
  updateCustomTheme: (id: string, updates: Partial<CustomTheme>) => void;
  exportCustomThemes: () => string;
  importCustomThemes: (json: string) => { imported: number; skipped: number };
  setOnlineSampleEnabled: (enabled: boolean) => void;
  setFreesoundApiKey: (key: string) => void;
  setPixabayApiKey: (key: string) => void;
  setOnlineDownloadFolder: (folder: string) => void;
  setHasCompletedOnboarding: (completed: boolean) => void;
  setLayoutPrefs: (partial: Partial<LayoutPrefs>) => void;
  resetLayoutPrefs: () => void;
}

export const useSettingsStore = create<SettingsState>()(
  persist(
    (set, get) => ({
      volume: 0.75,
      midiInstrument: 'auto' as TimbreChoice,
      aiConfig: DEFAULT_AI_CONFIG,
      setAiConfig: (partial) => set((st) => ({ aiConfig: { ...st.aiConfig, ...partial } })),
      autoPlayNext: true,
      waveformDataEnabled: true,
      theme: 'glass-light' as ThemeName,
      customThemes: [],
      shortcuts: DEFAULT_SHORTCUTS,
      onlineSampleEnabled: false,
      freesoundApiKey: '',
      pixabayApiKey: '',
      onlineDownloadFolder: '',
      hasCompletedOnboarding: false,
      ...DEFAULT_LAYOUT_PREFS,

      setVolume: (volume) => set({ volume }),
      setMidiInstrument: (choice) => set({ midiInstrument: choice }),
      setAutoPlayNext: (enabled) => set({ autoPlayNext: enabled }),
      setWaveformDataEnabled: (enabled) => set({ waveformDataEnabled: enabled }),
      setShortcuts: (updates) => set(s => ({ shortcuts: { ...s.shortcuts, ...updates } })),
      resetShortcuts: () => set({ shortcuts: DEFAULT_SHORTCUTS }),
      setTheme: (theme) => {
        clearCustomTheme();
        if (theme.startsWith('custom-')) {
          const customId = theme.replace('custom-', '');
          const ct = get().customThemes.find(t => t.id === customId);
          if (ct) applyCustomTheme(ct);
        }
        set({ theme });
      },
      addCustomTheme: (theme) => set(s => ({ customThemes: [...s.customThemes, theme] })),
      removeCustomTheme: (id) => set(s => ({
        customThemes: s.customThemes.filter(t => t.id !== id),
        theme: s.theme === `custom-${id}` ? 'glass-light' : s.theme,
      })),
      updateCustomTheme: (id, updates) => set(s => ({
        customThemes: s.customThemes.map(t => t.id === id ? { ...t, ...updates } : t),
      })),
      exportCustomThemes: () => {
        const { customThemes } = get();
        return JSON.stringify({ version: 1, themes: customThemes }, null, 2);
      },
      importCustomThemes: (json) => {
        try {
          const data = JSON.parse(json);
          const themes: CustomTheme[] = Array.isArray(data?.themes) ? data.themes : [];
          const existingIds = new Set(get().customThemes.map(t => t.id));
          let imported = 0;
          let skipped = 0;
          const newThemes: CustomTheme[] = [];
          for (const t of themes) {
            if (t.id && t.name && t.colors && !existingIds.has(t.id)) {
              newThemes.push(t);
              imported++;
            } else {
              skipped++;
            }
          }
          if (newThemes.length > 0) {
            set(s => ({ customThemes: [...s.customThemes, ...newThemes] }));
          }
          return { imported, skipped };
        } catch {
          return { imported: 0, skipped: 0 };
        }
      },
      setOnlineSampleEnabled: (enabled) => set({ onlineSampleEnabled: enabled }),
      setFreesoundApiKey: (key) => set({ freesoundApiKey: key }),
      setPixabayApiKey: (key) => set({ pixabayApiKey: key }),
      setOnlineDownloadFolder: (folder) => set({ onlineDownloadFolder: folder }),
      setHasCompletedOnboarding: (completed) => set({ hasCompletedOnboarding: completed }),
      setLayoutPrefs: (partial) => set((s) => {
        const next: Partial<LayoutPrefs> = {};
        if (partial.uiScale !== undefined) next.uiScale = Math.min(1.25, Math.max(0.8, Number(partial.uiScale) || 1));
        if (partial.sidebarWidth !== undefined) next.sidebarWidth = Math.min(360, Math.max(180, Math.round(partial.sidebarWidth)));
        if (partial.detailPanelWidth !== undefined) next.detailPanelWidth = Math.min(560, Math.max(240, Math.round(partial.detailPanelWidth)));
        if (partial.listRowHeight !== undefined) next.listRowHeight = Math.min(76, Math.max(40, Math.round(partial.listRowHeight)));
        if (partial.playerBarHeight !== undefined) next.playerBarHeight = Math.min(96, Math.max(56, Math.round(partial.playerBarHeight)));
        if (partial.uiRadius !== undefined) next.uiRadius = Math.min(20, Math.max(2, Math.round(partial.uiRadius)));
        void s;
        return next;
      }),
      resetLayoutPrefs: () => set({ ...DEFAULT_LAYOUT_PREFS }),
    }),
    {
      name: 'samplerhub-settings',
      version: 1,
      merge: (persistedState: unknown, currentState: SettingsState) => {
        const p = (persistedState || {}) as Partial<SettingsState>;
        const validBuiltin: BuiltinThemeName[] = ['glass-light', 'glass-dark'];
        const theme = p.theme && (validBuiltin.includes(p.theme as BuiltinThemeName) || p.theme.startsWith('custom-'))
          ? p.theme
          : 'glass-light';
        return {
          ...currentState,
          ...p,
          theme,
          aiConfig: { ...DEFAULT_AI_CONFIG, ...(p.aiConfig || {}) },
        } as SettingsState;
      },
    }
  )
);

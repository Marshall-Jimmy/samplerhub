/**
 * Stacks（灵感叠层）共享类型与常量。
 * 面向在线采样渠道（Splice / LotsOfSounds / Freesound / Pixabay / SND.dev）+ 本地麦克风录音层。
 * 所有导出均为本地离线渲染，不涉及订阅 / credits 门槛。
 */
import type { GroupRole } from '../aiMusicAdvisor';
import { tr } from '../../i18n/uiLang';

export type OnlineChannelId = 'splice' | 'lotsofsounds' | 'freesound' | 'snddev' | 'pixabay';

export interface OnlineSampleItem {
  id: string;
  name: string;
  tags: string[];
  duration: number;
  previewUrl: string;
  downloadUrl?: string;
  source: string;
  license?: string;
  description?: string;
  extras?: Record<string, string>;
}

export interface StackLayer {
  uid: string;
  role: GroupRole;
  /** 生成槽位展示名（如“和弦 / 键盘 Loop”），不传时回退角色名 */
  slotLabel?: string;
  sample: OnlineSampleItem;
  /** 0..1.5 */
  volume: number;
  /** -1..1 */
  pan: number;
  muted: boolean;
  solo: boolean;
  /** 是否自动按 Stack 目标调转调（鼓组默认关闭，贝斯/旋律默认开启） */
  autoPitch: boolean;
  /** 手动附加半音偏移（-12..+12），叠加在自动转调之后 */
  pitchOffset: number;
  /** Loop 小节数（官方 numBars：1/2/4/8，决定循环周期 maxBeat = max(numBars)*4） */
  numBars?: number;
  /** 单层锁定：重抽未锁定层 (Spin) / 替换 / 删除时保留该层 */
  locked?: boolean;
  /**
   * 自定义 One-shot 触发拍位（一小节 0~4 拍内的拍位，支持 16/32 分小数精度）。
   * 非空时强制该层按节奏触发（替代角色内置节奏），供步进音序器 / 鼓垫节奏一键发送到 Stacks。
   */
  stepBeats?: number[];
}

export interface StackProject {
  id: string;
  name: string;
  prompt: string;
  /** 当前播放目标 BPM */
  bpm: number;
  /** 参考 BPM，BPM 滑块在其 ±20% 内变化 */
  baseBpm: number;
  /** 目标调（compact 格式，如 Cmin / F） */
  targetKey: string;
  /** 原始基准调（用于官方 Reset to Original 重置移调） */
  baseTargetKey?: string;
  /** 相对基准调的半音移调量（-24..+24，不改 BPM） */
  keyTranspose?: number;
  /** 种子采样的 sample.id（从种子开局时存在） */
  seedId?: string;
  /** 种子层默认锁定，禁止误换/误删（官方 seedLocked） */
  seedLocked?: boolean;
  /** 循环周期小节数（4/4 拍），默认 4 小节 */
  bars: number;
  layers: StackLayer[];
  createdAt: number;
  updatedAt: number;
}

export interface StackCandidate {
  sample: OnlineSampleItem;
  score: number;
  kwScore: number;
  bpmScore: number;
  keyKind: string;
  sourceBpm: number | null;
  sourceKey: string | null;
}

export interface OnlineGroupMatch {
  group: import('../aiMusicAdvisor').AiPlanGroup;
  pool: StackCandidate[];
  totalMatched: number;
  relaxedKeywords?: boolean;
  sourcesUsed: string[];
  errors?: string[];
}

export const MAX_STACK_LAYERS = 8;
export const DEFAULT_STACK_BARS = 4;

/** 每层音量滑条低饱和柔色轨道色（按槽位 1..8 分配，标签/背景/按钮保持中性，不做彩色块） */
export const STACK_LAYER_COLORS = [
  '#B9747C', // 珊瑚粉
  '#A69353', // 橄榄金
  '#7F74B5', // 雾紫
  '#5B8DBE', // 雾蓝
  '#579D96', // 青绿
  '#6A9A68', // 鼠尾草绿
  '#B88352', // 暖杏
  '#A675A8', // 藕荷
] as const;

export function getStackLayerColor(index: number): string {
  const n = STACK_LAYER_COLORS.length;
  return STACK_LAYER_COLORS[((index % n) + n) % n];
}

export const STACK_ROLE_LABELS: Record<GroupRole, string> = {
  kick: '底鼓 Kick',
  snare: '军鼓 / 拍手',
  hat: 'Hi-Hat',
  perc: '打击乐 Perc',
  bass: '贝斯 Bass',
  melody: '旋律 Keys / Lead',
  pad: '铺底 Pad',
  vocal: '人声 Vocal',
  fx: '氛围 FX',
};

const STACK_ROLE_LABELS_EN: Record<GroupRole, string> = {
  kick: 'Kick', snare: 'Snare / Clap', hat: 'Hi-Hat', perc: 'Percussion',
  bass: 'Bass', melody: 'Melody / Keys / Lead', pad: 'Pad', vocal: 'Vocal', fx: 'Atmosphere / FX',
};

/** 按当前界面语言读取层角色标签 */
export function stackRoleLabel(role: GroupRole): string {
  return tr(STACK_ROLE_LABELS[role], STACK_ROLE_LABELS_EN[role]);
}

export const STACK_ROLE_SHORT_LABELS: Record<GroupRole, string> = {
  kick: 'Kick',
  snare: 'Snare',
  hat: 'Hat',
  perc: 'Perc',
  bass: 'Bass',
  melody: 'Melody',
  pad: 'Pad',
  vocal: 'Vocal',
  fx: 'FX',
};

export const STACK_CHANNEL_META: Record<OnlineChannelId, { label: string; shortLabel: string; needsKey?: string; description: string }> = {
  splice: {
    label: tr('Splice 在线目录', 'Splice online catalog'),
    shortLabel: 'Splice',
    description: tr('直连公共目录，自带 BPM / 调性 / Loop 元数据，适合无缝叠层（需先同意渠道使用协议）', 'Direct public catalog with BPM, key and loop metadata for seamless layering (requires accepting the channel agreement)'),
  },
  lotsofsounds: {
    label: 'LotsOfSounds',
    shortLabel: 'LOS',
    description: tr('免费免登录音效与采样搜索', 'Free sound and sample search with no login'),
  },
  freesound: {
    label: 'Freesound',
    shortLabel: 'Freesound',
    needsKey: 'freesoundApiKey',
    description: tr('需在设置中填写 Freesound API Key；注意各采样的 CC 授权条款', 'Enter a Freesound API key in Settings; respect each sample’s CC license'),
  },
  pixabay: {
    label: tr('Pixabay 音效', 'Pixabay Audio'),
    shortLabel: 'Pixabay',
    needsKey: 'pixabayApiKey',
    description: tr('需在设置中填写 Pixabay API Key', 'Enter a Pixabay API key in Settings'),
  },
  snddev: {
    label: 'SND.dev',
    shortLabel: 'SND.dev',
    description: tr('按分类浏览的免费音效库', 'Free sound library browsable by category'),
  },
};

export function sourceBadgeLabel(source: string): string {
  if (source === 'splice') return 'Splice';
  if (source === 'lotsofsounds') return 'LOS';
  if (source === 'freesound') return 'Freesound';
  if (source === 'pixabay') return 'Pixabay';
  if (source === 'snddev') return 'SND.dev';
  if (source === 'recording') return tr('录音', 'Recording');
  return source;
}

/** 分类颜色映射 — 全局唯一来源（侧边栏目录树与卡片分类角标共用同一套颜色） */

const CATEGORY_COLORS: Record<string, string> = {
  // 父级分组
  drums: '#F87171',
  bass: '#22D3EE',
  synths: '#818CF8',
  instruments: '#F59E0B',
  loops: '#A3E635',
  vocals: '#FB7185',
  'vocal & fx': '#FB7185',
  effects: '#34D399',

  // Drums
  kick: '#EF4444',
  snare: '#F59E0B',
  clap: '#FB923C',
  hihat: '#EAB308',
  'hi-hat': '#EAB308',
  'open hat': '#FACC15',
  perc: '#A78BFA',
  percussion: '#A78BFA',
  rim: '#8B5CF6',
  shaker: '#4ADE80',
  tom: '#FB7185',
  cymbal: '#A5F3FC',
  crash: '#67E8F9',
  ride: '#22D3EE',

  // Bass
  '808 bass': '#22D3EE',
  '808': '#22D3EE',
  'sub bass': '#38BDF8',
  sub: '#38BDF8',
  'bass guitar': '#2563EB',
  'acoustic bass': '#60A5FA',

  // Synths
  synth: '#C084FC',
  'synth lead': '#C084FC',
  pad: '#818CF8',
  pluck: '#A5B4FC',
  arp: '#E879F9',
  chord: '#C4B5FD',
  stab: '#D946EF',
  wavetable: '#F0ABFC',

  // Instruments
  piano: '#F59E0B',
  guitar: '#D97706',
  'electric guitar': '#B45309',
  violin: '#E11D48',
  cello: '#9F1239',
  strings: '#FB7185',
  brass: '#CA8A04',
  woodwind: '#059669',
  flute: '#10B981',
  saxophone: '#DB2777',
  organ: '#6366F1', // 类别内容色（非主题令牌）
  bell: '#2DD4BF',

  // Loops
  'drum loop': '#F472B6',
  'top loop': '#E879F9',
  loop: '#A3E635',
  'instrument loop': '#86EFAC',

  // Vocals
  vocal: '#FB7185',
  'vocal chop': '#F43F5E',
  'vocal loop': '#FDA4AF',

  // Effects
  fx: '#34D399',
  riser: '#F97316',
  downlifter: '#0EA5E9',
  sweep: '#06B6D4',
  impact: '#EF4444',
  transition: '#8B5CF6',
  'one shot': '#60A5FA',
  oneshot: '#60A5FA',
  'impulse response': '#94A3B8',

  // MIDI
  midi: '#2DD4BF',
  'midi loop': '#34D399',
  'midi chord': '#5EEAD4',
  'midi scale': '#99F6E4',
  'midi drum': '#14B8A6',

  uncategorized: '#6B7280',
};

const FALLBACK_COLOR = '#818CF8';

/** 获取分类颜色（按分类名匹配，忽略大小写），未收录分类返回 fallback */
export function getCategoryColor(category: string): string {
  const key = (category || '').toLowerCase().trim();
  if (!key) return FALLBACK_COLOR;
  return CATEGORY_COLORS[key] || FALLBACK_COLOR;
}

export { CATEGORY_COLORS, FALLBACK_COLOR };

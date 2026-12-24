/**
 * 模组图标规范与解析器
 *
 * 设计原则：
 * 1. 模组 UI（工具栏按钮、面板标题、设置页签）严禁渲染 emoji 或裸字符（如 'W'、'🎹'）。
 *    即使第三方模组在代码里传了 emoji，也会被映射为风格统一的线性 SVG 图标。
 * 2. 推荐模组在 manifest 或 addButton 中传内置图标名（如 'synth'、'keyboard'、'flask'）。
 * 3. 高级用户可传自定义 `<svg ...>` 字符串（会经严格消毒，剥离脚本与事件属性）。
 */

export type ModIconName =
  | 'synth'
  | 'keyboard'
  | 'sparkles'
  | 'flask'
  | 'puzzle'
  | 'waveform'
  | 'sliders'
  | 'drum'
  | 'fx'
  | 'midi'
  | 'palette'
  | 'globe'
  | 'bell'
  | 'folder'
  | 'save'
  | 'headphones'
  | 'fileText'
  | 'link'
  | 'database'
  | 'zap'
  | 'heart'
  | 'clock'
  | 'cloud'
  | 'code'
  | 'star'
  | 'metronome'
  | 'music';

export const MOD_ICON_NAMES: ModIconName[] = [
  'synth', 'keyboard', 'sparkles', 'flask', 'puzzle', 'waveform', 'sliders', 'drum',
  'fx', 'midi', 'palette', 'globe', 'bell', 'folder', 'save', 'headphones',
  'fileText', 'link', 'database', 'zap', 'heart', 'clock', 'cloud', 'code',
  'star', 'metronome', 'music',
];

const ICON_SET = new Set<string>(MOD_ICON_NAMES);

const ICON_ALIASES: Record<string, ModIconName> = {
  // 常见英文别名
  ai: 'sparkles', magic: 'sparkles', wand: 'sparkles',
  test: 'flask', testkit: 'flask', lab: 'flask', beaker: 'flask', flaskconical: 'flask',
  plugin: 'puzzle', extension: 'puzzle', mod: 'puzzle', box: 'puzzle',
  piano: 'keyboard', keys: 'keyboard', scale: 'keyboard',
  audio: 'waveform', wave: 'waveform', sound: 'waveform', spectrum: 'waveform',
  settings: 'sliders', mixer: 'sliders', knobs: 'sliders', tune: 'sliders', equalizer: 'sliders',
  beat: 'drum', perc: 'drum', percussion: 'drum', hats: 'drum', drumkit: 'drum',
  effect: 'fx', effects: 'fx', pedal: 'fx', delay: 'fx', reverb: 'fx',
  theme: 'palette', color: 'palette', colors: 'palette',
  network: 'globe', http: 'globe', web: 'globe', internet: 'globe', globe2: 'globe',
  notification: 'bell', notifications: 'bell', alert: 'bell',
  folderopen: 'folder', directory: 'folder', files: 'folder',
  disk: 'save', savedisk: 'save', download: 'save',
  headphone: 'headphones', headset: 'headphones', listen: 'headphones',
  file: 'fileText', doc: 'fileText', note: 'fileText', text: 'fileText', clipboard: 'fileText',
  chain: 'link', url: 'link', rpc: 'link', ipc: 'link',
  db: 'database', storage: 'database', sql: 'database',
  bolt: 'zap', lightning: 'zap', power: 'zap', fast: 'zap',
  favorite: 'heart', favorites: 'heart', love: 'heart',
  history: 'clock', time: 'clock', timer: 'clock',
  code2: 'code', terminal: 'code', dev: 'code',
  favoriteStar: 'star', bookmark: 'star',
  tempo: 'metronome', bpm: 'metronome', rhythm: 'metronome',
  note2: 'music', melody: 'music',
};

/** 旧模组代码里常用 emoji -> 内置 SVG 图标映射（用于平滑迁移，不渲染 emoji 本身） */
const EMOJI_TO_ICON: Array<{ match: string; icon: ModIconName }> = [
  { match: '🎹', icon: 'keyboard' },
  { match: '🎛', icon: 'sliders' },
  { match: '🎚', icon: 'sliders' },
  { match: '🎧', icon: 'headphones' },
  { match: '🎤', icon: 'music' },
  { match: '🎵', icon: 'music' },
  { match: '🎶', icon: 'music' },
  { match: '🎼', icon: 'music' },
  { match: '🥁', icon: 'drum' },
  { match: '🎷', icon: 'music' },
  { match: '🎸', icon: 'music' },
  { match: '🎺', icon: 'music' },
  { match: '🎻', icon: 'music' },
  { match: '🤖', icon: 'sparkles' },
  { match: '✨', icon: 'sparkles' },
  { match: '💡', icon: 'sparkles' },
  { match: '✨', icon: 'sparkles' },
  { match: '🧪', icon: 'flask' },
  { match: '🔬', icon: 'flask' },
  { match: '🧬', icon: 'flask' },
  { match: '🧩', icon: 'puzzle' },
  { match: '📦', icon: 'puzzle' },
  { match: '🎨', icon: 'palette' },
  { match: '🌈', icon: 'palette' },
  { match: '🖌', icon: 'palette' },
  { match: '🌐', icon: 'globe' },
  { match: '🌍', icon: 'globe' },
  { match: '📡', icon: 'globe' },
  { match: '🛜', icon: 'globe' },
  { match: '🔔', icon: 'bell' },
  { match: '🔕', icon: 'bell' },
  { match: '🔊', icon: 'waveform' },
  { match: '🔉', icon: 'waveform' },
  { match: '🔈', icon: 'waveform' },
  { match: '🔇', icon: 'waveform' },
  { match: '🔥', icon: 'zap' },
  { match: '⚡', icon: 'zap' },
  { match: '💥', icon: 'zap' },
  { match: '🚀', icon: 'zap' },
  { match: '❤', icon: 'heart' },
  { match: '💖', icon: 'heart' },
  { match: '⭐', icon: 'star' },
  { match: '🌟', icon: 'star' },
  { match: '🕒', icon: 'clock' },
  { match: '⏱', icon: 'clock' },
  { match: '⏲', icon: 'clock' },
  { match: '⏰', icon: 'clock' },
  { match: '☁', icon: 'cloud' },
  { match: '💾', icon: 'save' },
  { match: '📥', icon: 'save' },
  { match: '📤', icon: 'save' },
  { match: '📁', icon: 'folder' },
  { match: '📂', icon: 'folder' },
  { match: '🗂', icon: 'folder' },
  { match: '🗃', icon: 'database' },
  { match: '🗄', icon: 'database' },
  { match: '💽', icon: 'database' },
  { match: '📝', icon: 'fileText' },
  { match: '📄', icon: 'fileText' },
  { match: '📋', icon: 'fileText' },
  { match: '📑', icon: 'fileText' },
  { match: '📊', icon: 'sliders' },
  { match: '📈', icon: 'waveform' },
  { match: '📉', icon: 'waveform' },
  { match: '🔗', icon: 'link' },
  { match: '🔌', icon: 'puzzle' },
  { match: '⚙', icon: 'sliders' },
  { match: '🔧', icon: 'sliders' },
  { match: '🛠', icon: 'sliders' },
  { match: '💻', icon: 'code' },
  { match: '⌨', icon: 'keyboard' },
  { match: '🖥', icon: 'code' },
  { match: '📱', icon: 'code' },
];

const EMOJI_REGEX = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2300}-\u{23FF}\u{2B00}-\u{2BFF}\u{2190}-\u{21FF}\u{FE00}-\u{FE0F}\u{200D}\u{20E3}]/u;

export interface ModIconContext {
  id?: string;
  label?: string;
  tooltip?: string;
}

/**
 * 根据模组 id / label / tooltip 关键词推断最贴切的图标（替代首字母占位）
 */
export function inferModIconFromContext(ctx: ModIconContext): ModIconName {
  const hay = `${ctx.id || ''} ${ctx.label || ''} ${ctx.tooltip || ''}`.toLowerCase();
  if (/wavetable|synth|oscillat|serum|vital|波表|合成/.test(hay)) return 'synth';
  if (/scale|keyboard|piano|chord|key[-_ ]?kit|音阶|键盘|和弦/.test(hay)) return 'keyboard';
  if (/ai[-_ ]?desc|descriptor|openai|claude|llm|\bai\b|智能|描述|语义/.test(hay)) return 'sparkles';
  if (/testkit|test[-_ ]?kit|\btest\b|unit[-_ ]?test|测试|自检/.test(hay)) return 'flask';
  if (/delay|reverb|chorus|flanger|phaser|\bfx\b|effect|效果/.test(hay)) return 'fx';
  if (/drum|hat|snare|kick|clap|鼓/.test(hay)) return 'drum';
  if (/midi/.test(hay)) return 'midi';
  if (/theme|skin|color|主题|配色/.test(hay)) return 'palette';
  if (/mixer|knob|slider|eq\b|混音|旋钮/.test(hay)) return 'sliders';
  if (/http|api\b|fetch|network|online|net\b|网络/.test(hay)) return 'globe';
  if (/db\b|sqlite|database|sql\b|数据/.test(hay)) return 'database';
  if (/file|fs\b|folder|文件/.test(hay)) return 'folder';
  if (/notify|notification|toast|bell|通知/.test(hay)) return 'bell';
  if (/storage|kv|save|persist|存储|保存/.test(hay)) return 'save';
  if (/hook|event|listener|bus|钩子|事件/.test(hay)) return 'link';
  if (/metronome|bpm|tempo|节拍/.test(hay)) return 'metronome';
  return 'puzzle';
}

/**
 * 消毒自定义 SVG 字符串：剥离脚本、外链、事件属性与危险协议。
 */
export function sanitizeSvgMarkup(input: string): string {
  if (!input || input.length > 8000) return '';
  let s = input.trim();
  if (!/^<svg[\s>]/i.test(s)) return '';

  s = s
    .replace(/<\?xml[\s\S]*?\?>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<!DOCTYPE[\s\S]*?>/gi, '')
    .replace(/<(script|foreignObject|iframe|object|embed|link|meta|style|animate|set)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<(script|foreignObject|iframe|object|embed|link|meta|style|animate|set)\b[^>]*\/?>/gi, '')
    .replace(/\s+on[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\s+(xlink:)?href\s*=\s*("\s*(javascript|data:text\/html)[^"]*"|'\s*(javascript|data:text\/html)[^']*')/gi, '')
    .replace(/\s+(xlink:)?href\s*=\s*("https?:[^"]*"|'https?:[^']*')/gi, '');

  // 确保根节点闭合
  if (!/<\/svg>\s*$/i.test(s)) return '';
  return s;
}

export interface ResolvedModIcon {
  kind: 'builtin' | 'svg';
  name?: ModIconName;
  svg?: string;
}

/**
 * 统一解析模组图标：绝不返回 emoji 或普通文本。
 */
export function resolveModIcon(icon: unknown, ctx: ModIconContext = {}): ResolvedModIcon {
  const raw = typeof icon === 'string' ? icon.trim() : '';

  // 1. 自定义内联 SVG（消毒后使用）
  if (raw && raw.startsWith('<')) {
    const clean = sanitizeSvgMarkup(raw);
    if (clean) return { kind: 'svg', svg: clean };
    return { kind: 'builtin', name: inferModIconFromContext(ctx) };
  }

  // 2. 内置图标名（大小写不敏感 + 常见别名）
  if (raw) {
    const key = raw.toLowerCase().replace(/[\s_-]+/g, '');
    if (ICON_SET.has(raw.toLowerCase())) return { kind: 'builtin', name: raw.toLowerCase() as ModIconName };
    // 对 camelCase 名称（如 fileText）也做一次忽略大小写匹配
    const exact = MOD_ICON_NAMES.find(n => n.toLowerCase() === raw.toLowerCase());
    if (exact) return { kind: 'builtin', name: exact };
    if (ICON_ALIASES[key]) return { kind: 'builtin', name: ICON_ALIASES[key] };
    if (ICON_ALIASES[raw.toLowerCase()]) return { kind: 'builtin', name: ICON_ALIASES[raw.toLowerCase()] };
  }

  // 3. emoji（或含 emoji 的字符串）：映射为对应的内置 SVG，绝不原样显示 emoji
  if (raw && EMOJI_REGEX.test(raw)) {
    for (const item of EMOJI_TO_ICON) {
      if (raw.includes(item.match)) return { kind: 'builtin', name: item.icon };
    }
    return { kind: 'builtin', name: inferModIconFromContext(ctx) };
  }

  // 4. 其他任意字符串（如 'W'、'AI'）或空值：按上下文推断，不显示裸字母
  return { kind: 'builtin', name: inferModIconFromContext(ctx) };
}

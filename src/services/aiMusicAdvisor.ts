/**
 * AI Music Advisor — combines OpenAI-compatible LLM analysis with an offline genre knowledge base,
 * and grounds every recommendation in real samples from the user's local library via search IPC.
 *
 * Two-stage pipeline (no hallucinated sample IDs):
 *   Stage 1: LLM (or builtin knowledge base) produces a structured music plan:
 *            BPM, key palette, groove tips, and layered instrument groups with search keywords.
 *   Stage 2: Local deterministic search + music-theory scoring (keyword relevance, BPM proximity
 *            with half/double-time tolerance, relative major/minor & fifth key affinity, duration fit).
 */
import type { Sample } from '@shared/types/sample.types';
import { ipcClient } from './ipcClient';
import type { AiConfig } from '../stores/settingsStore';
import { parseMusicalKey } from '@shared/audio/keyTheory';
import { getUiLang, isNonZhUi } from '../i18n/uiLang';
import { localizeBuiltinGenrePlan } from './aiGenreI18n';

export type GroupRole = 'kick' | 'snare' | 'perc' | 'hat' | 'bass' | 'melody' | 'vocal' | 'fx' | 'pad';

export interface AiPlanGroup {
  title: string;
  role: GroupRole;
  type: 'loop' | 'oneshot' | 'any';
  keywords: string[];
  pitchMatched: boolean;
}

export interface AiMusicPlan {
  genre: string;
  genreZh: string;
  summary: string;
  bpm: number;
  bpmMin: number;
  bpmMax: number;
  keys: string[];
  grooveTips: string[];
  groups: AiPlanGroup[];
}

export type PlanSource = 'ai' | 'builtin' | 'keyword';

export interface ResolvedPlan {
  plan: AiMusicPlan;
  source: PlanSource;
  warning?: string;
  model?: string;
}

export type KeyAffinityKind = 'exact' | 'relative' | 'fifth' | 'other' | 'none';

export interface GroupMatchResult {
  group: AiPlanGroup;
  pool: Sample[];
  totalMatched: number;
  relaxedKeywords?: boolean;
}

// ── Offline genre knowledge base (22 genres, CN/EN aliases) ─────────────────

interface BuiltinGenre extends AiMusicPlan {
  id: string;
  aliases: string[];
}

const kb = (
  id: string, aliases: string[], genre: string, genreZh: string, summary: string,
  bpm: number, bpmMin: number, bpmMax: number, keys: string[], grooveTips: string[],
  groups: AiPlanGroup[],
): BuiltinGenre => ({ id, aliases, genre, genreZh, summary, bpm, bpmMin, bpmMax, keys, grooveTips, groups });

export const BUILTIN_GENRES: BuiltinGenre[] = [
  kb('afrobeat', ['afrobeat', 'afrobeats', 'afro beat', '非洲节拍', '非洲乐', 'afro', 'afro pop'], 'Afrobeat', '非洲节拍',
    '西非律动，强调切分打击乐与原木鼓低音线，松弛有弹性、人声与吉他呼应。',
    105, 98, 112, ['Fmin', 'Cmin', 'Gmin', 'Amin'],
    ['底鼓重拍留白，让康加和边击填满切分空隙', 'Shaker 用三连音微摇摆推进律动', '旋律 Loop 统一选同一调或关系调避免打架'],
    [
      { title: '底鼓 Kick', role: 'kick', type: 'oneshot', keywords: ['afro kick', 'kick', 'bd'], pitchMatched: false },
      { title: '康加 / 非洲打击乐', role: 'perc', type: 'any', keywords: ['conga', 'percussion', 'bongo', 'perc loop'], pitchMatched: false },
      { title: '沙锤 / 摇铃律动', role: 'hat', type: 'loop', keywords: ['shaker', 'shekere', 'shaker loop'], pitchMatched: false },
      { title: '原木鼓低音 / 贝斯线', role: 'bass', type: 'loop', keywords: ['log drum', 'afro bass', 'bass loop'], pitchMatched: true },
      { title: '旋律 Loop（吉他/马林巴）', role: 'melody', type: 'loop', keywords: ['afro guitar', 'marimba', 'guitar loop', 'melodic loop'], pitchMatched: true },
      { title: '人声呼喊 / 切片', role: 'vocal', type: 'any', keywords: ['afro vocal', 'chant', 'vocal chop'], pitchMatched: false },
    ]),

  kb('amapiano', ['amapiano', '阿马皮亚诺', 'yano'], 'Amapiano', '南非钢琴',
    '源自南非的深律动风格，标志性 Log Drum 低频线条与弹性沙锤切分。',
    112, 109, 115, ['Cmin', 'Fmin', 'Gmin', 'D#min'],
    ['Log drum 滑音是灵魂，放在反拍制造弹性下坠感', '底鼓干净厚实，避免与 log drum 低频重叠', '钢琴和弦简短克制，留白给律动'],
    [
      { title: '厚实底鼓', role: 'kick', type: 'oneshot', keywords: ['kick', 'deep kick'], pitchMatched: false },
      { title: 'Log Drum 低音线', role: 'bass', type: 'loop', keywords: ['log drum', 'amapiano bass', 'bassline loop'], pitchMatched: true },
      { title: 'Shaker 律动', role: 'hat', type: 'loop', keywords: ['shaker loop', 'shaker'], pitchMatched: false },
      { title: '部落打击乐', role: 'perc', type: 'loop', keywords: ['perc loop', 'percussion loop', 'conga loop'], pitchMatched: false },
      { title: '电钢琴和弦', role: 'melody', type: 'loop', keywords: ['keys loop', 'piano loop', 'chord loop'], pitchMatched: true },
    ]),

  kb('afrohouse', ['afro house', 'afrohouse', '非洲浩室'], 'Afro House', '非洲浩室',
    '四四拍深邃底鼓与部落打击乐交织，温暖人声吟唱与 hypnotic 旋律循环。',
    120, 118, 123, ['Amin', 'Fmin', 'Gmin', 'Dmin'],
    ['底鼓每拍坚定有力，percussion 做复杂多声部切分', '人声吟唱做长延迟混响铺底', '用滤波缓慢推进旋律 Loop 的层次'],
    [
      { title: 'House 底鼓', role: 'kick', type: 'oneshot', keywords: ['house kick', 'deep kick', 'kick'], pitchMatched: false },
      { title: '部落 Percussion Loop', role: 'perc', type: 'loop', keywords: ['afro percussion', 'perc loop', 'conga loop'], pitchMatched: false },
      { title: '节奏打击 One-shot', role: 'perc', type: 'oneshot', keywords: ['conga', 'rimshot', 'tom'], pitchMatched: false },
      { title: '深沉贝斯线', role: 'bass', type: 'loop', keywords: ['house bass', 'deep bass loop', 'bass loop'], pitchMatched: true },
      { title: '人声吟唱', role: 'vocal', type: 'any', keywords: ['vocal chant', 'afro vocal', 'vocal'], pitchMatched: false },
    ]),

  kb('trap', ['trap', '陷阱', '嘻哈陷阱', 'trap beat'], 'Trap', '陷阱嘻哈',
    '半速 bounce、滚奏 hi-hat 与沉重 808 低音，搭配暗黑或旋律化铺底。',
    140, 132, 150, ['Fmin', 'Cmin', 'Gmin', 'D#min', 'Bmin'],
    ['808 滑音与 kick 错开相位，避免低频糊在一起', 'Hi-hat 加入 1/32 滚奏与音高微调', '军鼓/拍手放在第 3 拍（half-time）'],
    [
      { title: '硬底鼓 Kick', role: 'kick', type: 'oneshot', keywords: ['trap kick', 'kick'], pitchMatched: false },
      { title: '808 贝斯', role: 'bass', type: 'oneshot', keywords: ['808', '808 bass', 'sub bass'], pitchMatched: true },
      { title: 'Trap Hi-Hat 滚奏', role: 'hat', type: 'any', keywords: ['trap hihat', 'hihat loop', 'hi-hat'], pitchMatched: false },
      { title: '军鼓 / 拍手', role: 'snare', type: 'oneshot', keywords: ['snare', 'clap'], pitchMatched: false },
      { title: '氛围旋律 Loop', role: 'melody', type: 'loop', keywords: ['trap loop', 'dark loop', 'bell loop', 'piano loop'], pitchMatched: true },
    ]),

  kb('drill', ['drill', 'uk drill', '钻头', '钻头说唱', 'ukdrill'], 'Drill', '钻头说唱',
    '阴暗冷峻的滑动 808 与切分军鼓节奏，空间感强、压迫感足。',
    142, 138, 146, ['Cmin', 'D#min', 'Fmin', 'Gmin'],
    ['军鼓放在反拍切分位置（3/3.5 拍）制造摇摆错位感', '808 用长音滑音跟随旋律根音', '旋律用阴暗小调 bell / pad 保持空旷'],
    [
      { title: 'Drill 底鼓', role: 'kick', type: 'oneshot', keywords: ['drill kick', 'kick'], pitchMatched: false },
      { title: '滑动 808', role: 'bass', type: 'any', keywords: ['drill 808', '808 bass', '808'], pitchMatched: true },
      { title: 'Drill 军鼓边击', role: 'snare', type: 'oneshot', keywords: ['snare', 'rimshot'], pitchMatched: false },
      { title: 'Hi-Hat 节奏', role: 'hat', type: 'any', keywords: ['hihat loop', 'drill hats', 'hihat'], pitchMatched: false },
      { title: '暗黑旋律铺底', role: 'melody', type: 'loop', keywords: ['dark loop', 'bell loop', 'drill loop', 'violin loop'], pitchMatched: true },
    ]),

  kb('boombap', ['boom bap', 'boombap', '90s hip hop', '90s hip-hop', 'oldschool', '老派嘻哈', '经典嘻哈'], 'Boom Bap', '老派嘻哈',
    '90 年代 Dusty 鼓点、黑胶颗粒感与灵魂爵士采样切片，粗粝温暖。',
    90, 84, 96, ['Amin', 'Dmin', 'Gmin', 'Cmin'],
    ['鼓点稍往后躺（layback）微拖拍更有 Swing', '采样 Loop 可用 1/2 速度匹配原速放慢的黑胶质感', '加一点黑胶噪底或磁带饱和统一音色'],
    [
      { title: 'Boom Bap 底鼓', role: 'kick', type: 'oneshot', keywords: ['boom bap kick', 'dusty kick', 'kick'], pitchMatched: false },
      { title: '粗粝军鼓', role: 'snare', type: 'oneshot', keywords: ['boom bap snare', 'snare', 'rimshot'], pitchMatched: false },
      { title: '爵士 / 灵魂切片', role: 'melody', type: 'loop', keywords: ['jazz loop', 'soul loop', 'sample loop', 'vinyl loop'], pitchMatched: true },
      { title: '黑胶贝斯线', role: 'bass', type: 'any', keywords: ['upright bass', 'bass loop', 'hip hop bass'], pitchMatched: true },
      { title: '黑胶质感 / FX', role: 'fx', type: 'any', keywords: ['vinyl', 'crackle', 'texture'], pitchMatched: false },
    ]),

  kb('lofi', ['lofi', 'lo-fi', '低保真', 'lofi hiphop', 'chillhop', '学习音乐', '放松'], 'Lofi Hip-hop', '低保真嘻哈',
    '柔和电钢琴和弦、做旧鼓点与磁带暖噪，松弛慵懒适合夜晚循环。',
    78, 70, 86, ['Fmaj', 'Cmaj', 'Dmin', 'Amin', 'Gmaj'],
    ['七和弦 / 九和弦电钢琴是灵魂，保持温暖中频', '鼓组降低瞬态高频，加一点磁带饱和', '雨声 / 环境底噪铺在最底层（-20dB 左右）'],
    [
      { title: '柔和底鼓', role: 'kick', type: 'oneshot', keywords: ['soft kick', 'lofi kick', 'kick'], pitchMatched: false },
      { title: '做旧军鼓', role: 'snare', type: 'oneshot', keywords: ['snare', 'dusty snare', 'clap'], pitchMatched: false },
      { title: '电钢琴和弦 Loop', role: 'melody', type: 'loop', keywords: ['rhodes', 'keys loop', 'piano loop', 'chord loop'], pitchMatched: true },
      { title: '温暖贝斯', role: 'bass', type: 'loop', keywords: ['warm bass', 'bass loop', 'upright bass'], pitchMatched: true },
      { title: '氛围环境音', role: 'fx', type: 'loop', keywords: ['rain', 'ambience', 'vinyl texture', 'texture loop'], pitchMatched: false },
    ]),

  kb('house', ['house', '浩室', 'house music', 'classic house', '经典浩室'], 'House', '浩室舞曲',
    '经典四踩底鼓、开放踩镲与灵魂和弦律动，舞池基础律动框架。',
    124, 120, 126, ['Amin', 'Fmin', 'Gmin', 'Cmin'],
    ['底鼓四四拍踩稳，开镲放在每个反拍（offbeat）', '和弦 stab 短促切分，与贝斯形成一问一答', '钢琴或 organ 音色最有经典 house 味道'],
    [
      { title: '四踩底鼓', role: 'kick', type: 'oneshot', keywords: ['house kick', 'kick', '909 kick'], pitchMatched: false },
      { title: '开镲 / 踩镲', role: 'hat', type: 'any', keywords: ['open hat', 'open hi hat', 'hihat'], pitchMatched: false },
      { title: 'House 鼓 Loop', role: 'perc', type: 'loop', keywords: ['house drum loop', 'drum loop', 'house loop'], pitchMatched: false },
      { title: '和弦 Stab', role: 'melody', type: 'any', keywords: ['chord stab', 'house chord', 'keys loop'], pitchMatched: true },
      { title: '律动贝斯线', role: 'bass', type: 'loop', keywords: ['house bass', 'bass loop', 'bassline'], pitchMatched: true },
    ]),

  kb('techhouse', ['tech house', 'techhouse', '科技浩室'], 'Tech House', '科技浩室',
    '极简滚动低频与弹性打击乐，强调鼓组微律动与人声切片钩子。',
    126, 124, 128, ['Gmin', 'Fmin', 'Amin', 'Cmin'],
    ['低频底鼓与贝斯 rumping 紧密咬合，用侧链让位', '人声切片短促有记忆点，放反拍做 hook', '鼓组加减法做 16 小节推进'],
    [
      { title: 'Tech House 底鼓', role: 'kick', type: 'oneshot', keywords: ['tech house kick', 'kick', 'punchy kick'], pitchMatched: false },
      { title: 'Rumble 滚奏贝斯', role: 'bass', type: 'loop', keywords: ['rumble', 'tech house bass', 'bass loop'], pitchMatched: true },
      { title: '打击乐律动 Loop', role: 'perc', type: 'loop', keywords: ['tech house loop', 'perc loop', 'drum loop'], pitchMatched: false },
      { title: '人声切片 Hook', role: 'vocal', type: 'any', keywords: ['vocal chop', 'vocal hook', 'vocal'], pitchMatched: false },
      { title: '打击乐点缀', role: 'perc', type: 'oneshot', keywords: ['bongo', 'rimshot', 'clap'], pitchMatched: false },
    ]),

  kb('deephouse', ['deep house', 'deephouse', '深度浩室', 'deep'], 'Deep House', '深度浩室',
    '温暖低通贝斯、深邃 pad 与柔和 Rhodes 和弦，氛围沉浸耐听。',
    122, 119, 124, ['Cmin', 'Fmin', 'Amin', 'Dmin'],
    ['贝斯音色圆润无攻击性，低通滤波缓慢开合', 'Pad 铺底和声延音拉长营造空间深度', '鼓组打击乐混响适度增加朦胧感'],
    [
      { title: '深沉底鼓', role: 'kick', type: 'oneshot', keywords: ['deep kick', 'deep house kick', 'kick'], pitchMatched: false },
      { title: 'Deep Bass Loop', role: 'bass', type: 'loop', keywords: ['deep bass', 'deep house bass', 'bass loop'], pitchMatched: true },
      { title: '温暖 Pad / 和弦', role: 'pad', type: 'loop', keywords: ['pad loop', 'warm pad', 'chord loop'], pitchMatched: true },
      { title: '柔和鼓组 Loop', role: 'perc', type: 'loop', keywords: ['deep house drum', 'drum loop', 'perc loop'], pitchMatched: false },
    ]),

  kb('techno', ['techno', '科技舞曲', 'techno beat', 'rave'], 'Techno', '科技舞曲',
    ' hypnotic 重复段落、轰鸣低频与工业打击乐，渐进式能量堆叠。',
    132, 128, 136, ['Cmin', 'Fmin', 'Gmin', 'Emin'],
    ['Kick 低频轰鸣（rumble）与高频频段层次分明', '用自动化滤波一点点打开 synth stab 制造张力', '打击乐叮当作响填满高频 2-8kHz'],
    [
      { title: '硬核底鼓', role: 'kick', type: 'oneshot', keywords: ['techno kick', 'hard kick', 'kick'], pitchMatched: false },
      { title: 'Techno 打击 Loop', role: 'perc', type: 'loop', keywords: ['techno loop', 'perc loop', 'industrial loop'], pitchMatched: false },
      { title: 'Hypnotic Synth 旋律', role: 'melody', type: 'loop', keywords: ['techno synth', 'acid loop', 'synth loop', 'arp loop'], pitchMatched: true },
      { title: '金属打击 One-shot', role: 'perc', type: 'oneshot', keywords: ['metal perc', 'rimshot', 'clap'], pitchMatched: false },
    ]),

  kb('dnb', ['drum and bass', 'drum & bass', 'dnb', 'd&b', 'drum n bass', '鼓打贝斯', 'jungle'], 'Drum & Bass', '鼓打贝斯',
    '高速碎拍军鼓切分与深沉 Reese/Sub 贝斯形成强烈张力对比。',
    174, 170, 176, ['Fmin', 'Gmin', 'Cmin', 'Dmin'],
    ['经典 2-step 鼓组底鼓在 1、军鼓在 2.3 拍错位切分', 'Reese 贝斯做失谐叠加，与 kick 严格错开', '用 dark pad 与 sci-fi FX 填充高频空间'],
    [
      { title: 'DnB 底鼓', role: 'kick', type: 'oneshot', keywords: ['dnb kick', 'kick', 'punchy kick'], pitchMatched: false },
      { title: '碎拍军鼓', role: 'snare', type: 'oneshot', keywords: ['dnb snare', 'snare', 'breakbeat snare'], pitchMatched: false },
      { title: 'Breakbeat 鼓 Loop', role: 'perc', type: 'loop', keywords: ['drum break', 'breakbeat loop', 'dnb drum loop'], pitchMatched: false },
      { title: 'Reese 低音线', role: 'bass', type: 'any', keywords: ['reese bass', 'dnb bass', 'neuro bass'], pitchMatched: true },
      { title: '暗色氛围 Pad', role: 'pad', type: 'loop', keywords: ['dark pad', 'atmospheric loop', 'pad loop'], pitchMatched: true },
    ]),

  kb('ukg', ['uk garage', 'ukg', '2 step', '2-step', 'garage', '英伦车库'], 'UK Garage', '英伦车库',
    '跳跃感 2-step 鼓组、弹性 Organ 贝斯与切分 R&B 人声切片。',
    132, 130, 135, ['Amin', 'Cmin', 'Fmin', 'Gmin'],
    ['底鼓与军鼓错位制造 skip 跳跃步态', 'Organ bass 短促颤音是经典车库标志', '用女声 vocal chop 切碎重排节奏'],
    [
      { title: '弹性底鼓', role: 'kick', type: 'oneshot', keywords: ['garage kick', 'ukg kick', 'kick'], pitchMatched: false },
      { title: '2-Step 鼓组 Loop', role: 'perc', type: 'loop', keywords: ['garage drum', 'uk garage loop', 'drum loop'], pitchMatched: false },
      { title: 'Organ 贝斯', role: 'bass', type: 'loop', keywords: ['organ bass', 'ukg bass', 'bass loop'], pitchMatched: true },
      { title: '女声切片', role: 'vocal', type: 'any', keywords: ['vocal chop', 'rnb vocal', 'female vocal'], pitchMatched: true },
    ]),

  kb('reggaeton', ['reggaeton', 'dancehall', '雷击顿', 'dance hall', '雷鬼动', 'moombahton'], 'Reggaeton / Dancehall', '雷击顿 / 舞厅',
    'Dembow 三连音核心鼓型与拉丁打击乐，热带动感、人声 groove 强烈。',
    95, 90, 100, ['Cmin', 'Fmin', 'Gmin', 'Amin'],
    ['Dembow 底鼓与军鼓节奏型固定，变化交给 perc 填充', '用 latin brass / pluck 做短句回答', '808 低音跟着和弦根音走简单干净'],
    [
      { title: 'Dembow 底鼓', role: 'kick', type: 'oneshot', keywords: ['reggaeton kick', 'kick', 'dancehall kick'], pitchMatched: false },
      { title: 'Latin Perc 打击', role: 'perc', type: 'loop', keywords: ['latin percussion', 'latin loop', 'conga'], pitchMatched: false },
      { title: 'Dembow Snare', role: 'snare', type: 'any', keywords: ['dembow', 'reggaeton snare', 'rimshot'], pitchMatched: false },
      { title: '热带旋律 Loop', role: 'melody', type: 'loop', keywords: ['reggaeton loop', 'moombahton', 'latin melody', 'pluck loop'], pitchMatched: true },
      { title: 'Latino 铜管 / 合成器', role: 'melody', type: 'any', keywords: ['brass', 'pluck', 'synth stab'], pitchMatched: true },
    ]),

  kb('jersey', ['jersey club', 'jerseyclub', '泽西俱乐部', 'baltimore club'], 'Jersey Club', '泽西俱乐部',
    '极速弹跳底鼓五连击、高亢变调人声切片与标志性 squeak 音效。',
    158, 154, 164, ['Cmin', 'Fmin', 'Amin', 'D#min'],
    ['标志性 kick pattern（底鼓五连滚）直接开思路', '把流行人声 chop 音高拉高 2-5 半音更对味', 'bassline 短促厚重，用 808 叠底'],
    [
      { title: 'Jersey 底鼓', role: 'kick', type: 'oneshot', keywords: ['jersey kick', 'club kick', 'kick'], pitchMatched: false },
      { title: 'Club 鼓 Loop', role: 'perc', type: 'loop', keywords: ['jersey club loop', 'club drum loop', 'jersey loop'], pitchMatched: false },
      { title: '高亢人声切片', role: 'vocal', type: 'any', keywords: ['vocal chop', 'vocal sample', 'vocal'], pitchMatched: false },
      { title: 'Bell / Pluck 旋律', role: 'melody', type: 'loop', keywords: ['bell loop', 'pluck loop', 'jersey melody'], pitchMatched: true },
    ]),

  kb('phonk', ['phonk', 'drift phonk', '冯克', '孟菲斯', 'memphis'], 'Phonk', '冯克嘻哈',
    '低保真 Memphis 采样、标志性牛铃旋律与失真重鼓，凶狠又洗脑。',
    135, 128, 158, ['Cmin', 'D#min', 'F#min', 'Gmin'],
    ['Cowbell 牛铃旋律用五声音阶写重复动机最洗脑', '失真鼓组推高 grit 感，侧链让 808 更有冲击', '加入 Memphis 说唱 vocal 切片增强暗黑气质'],
    [
      { title: '失真底鼓', role: 'kick', type: 'oneshot', keywords: ['phonk kick', 'distorted kick', 'kick'], pitchMatched: false },
      { title: '牛铃旋律 Loop', role: 'melody', type: 'loop', keywords: ['cowbell', 'phonk cowbell', 'phonk loop'], pitchMatched: true },
      { title: 'Memphis 人声切片', role: 'vocal', type: 'any', keywords: ['memphis vocal', 'phonk vocal', 'vocal'], pitchMatched: false },
      { title: '凶狠 808', role: 'bass', type: 'oneshot', keywords: ['phonk 808', 'distorted 808', '808'], pitchMatched: false },
    ]),

  kb('rnb', ['r&b', 'rnb', 'neo soul', 'neosoul', 'soul', '节奏布鲁斯', '灵魂乐'], 'R&B / Neo Soul', 'R&B / 新灵魂',
    '丰富延伸和弦、圆润电贝斯与慵懒鼓点，质感丝滑亲密。',
    84, 76, 94, ['Fmaj', 'Bbmaj', 'Gmin', 'Cmin', 'Ebmaj'],
    ['用 maj7 / 9 / 13 和弦以及经过和弦制造丝滑感', '鼓组律动偏后靠后（behind the beat）', '电钢琴 + 柔和 Rhodes 叠一层空气 pad'],
    [
      { title: '圆润底鼓', role: 'kick', type: 'oneshot', keywords: ['soft kick', 'kick', 'rnb kick'], pitchMatched: false },
      { title: '丝绒军鼓 / 拍手', role: 'snare', type: 'oneshot', keywords: ['snare', 'clap', 'rimshot'], pitchMatched: false },
      { title: 'R&B 电钢琴和弦', role: 'melody', type: 'loop', keywords: ['rnb loop', 'rhodes loop', 'keys loop', 'soul loop'], pitchMatched: true },
      { title: '丝滑贝斯线', role: 'bass', type: 'loop', keywords: ['smooth bass', 'bass loop', 'guitar bass'], pitchMatched: true },
      { title: '氛围人声哼唱', role: 'vocal', type: 'any', keywords: ['vocal chop', 'vocal loop', 'female vocal'], pitchMatched: true },
    ]),

  kb('dubstep', ['dubstep', 'riddim', ' dub', '回响贝斯', '布罗step'], 'Dubstep / Riddim', '回响贝斯',
    '重磅 half-time 鼓点与极具攻击性的调制 growl bass，能量爆炸。',
    145, 140, 150, ['Cmin', 'Gmin', 'Dmin', 'Fmin'],
    ['Snare 落在第 3 拍，给 bass 留出绝对主导地位', '调制 bass 用 LFO 自动化切分节奏型', '前奏 melodic 引入，drop 段保持极简爆破力'],
    [
      { title: '冲击底鼓', role: 'kick', type: 'oneshot', keywords: ['dubstep kick', 'heavy kick', 'kick'], pitchMatched: false },
      { title: '重型军鼓', role: 'snare', type: 'oneshot', keywords: ['dubstep snare', 'heavy snare', 'snare'], pitchMatched: false },
      { title: 'Growl 贝斯', role: 'bass', type: 'any', keywords: ['growl bass', 'dubstep bass', 'wobble bass'], pitchMatched: true },
      { title: '金属打击点缀', role: 'perc', type: 'oneshot', keywords: ['laser', 'impact', 'metal hit', 'perc'], pitchMatched: false },
    ]),

  kb('synthwave', ['synthwave', 'synth wave', 'retrowave', '合成器浪潮', '赛博复古'], 'Synthwave', '合成器浪潮',
    '80 年代模拟合成器琶音、门限混响军鼓与复古合成贝斯，霓虹夜色感。',
    108, 100, 118, ['Amin', 'Fmin', 'Dmin', 'Cmaj'],
    ['模拟 saw 琶音贯穿全曲，用 chorus 加宽', '军鼓加大门限混响（gated reverb）做出 80s 空间', '贝斯用 1/8 脉冲合成贝斯推进'],
    [
      { title: '模拟底鼓', role: 'kick', type: 'oneshot', keywords: ['synthwave kick', '909 kick', 'kick'], pitchMatched: false },
      { title: '门限混响军鼓', role: 'snare', type: 'oneshot', keywords: ['gated snare', 'snare', '80s snare'], pitchMatched: false },
      { title: '模拟琶音 Loop', role: 'melody', type: 'loop', keywords: ['synthwave loop', 'arp loop', 'analog synth loop'], pitchMatched: true },
      { title: '复古贝斯线', role: 'bass', type: 'loop', keywords: ['synth bass', 'retro bass', 'bass loop'], pitchMatched: true },
      { title: '复古铺底 Pad', role: 'pad', type: 'loop', keywords: ['synth pad', 'retro pad', 'pad loop'], pitchMatched: true },
    ]),

  kb('ambient', ['ambient', 'cinematic', '氛围音乐', '氛围', '影视配乐', '空灵', '冥想'], 'Ambient / Cinematic', '氛围 / 影视',
    '长延音纹理铺底、自然田野录音与空间混响，弱化鼓点突出氛围流动。',
    72, 60, 85, ['Cmaj', 'Fmaj', 'Gmaj', 'Dmin'],
    ['层叠 3 层不同音色的 Pad 覆盖低中高频段', '用侧链呼吸感让 pad 随环境脉冲起伏', '点状 bell / piano 音符带长尾音点缀'],
    [
      { title: '氛围 Pad 铺底', role: 'pad', type: 'loop', keywords: ['ambient pad', 'pad loop', 'drone loop', 'ambient loop'], pitchMatched: true },
      { title: '自然田野录音', role: 'fx', type: 'loop', keywords: ['field recording', 'nature ambience', 'rain', 'atmosphere'], pitchMatched: false },
      { title: '空灵旋律点缀', role: 'melody', type: 'any', keywords: ['ambient piano', 'bell', 'mallet', 'pluck'], pitchMatched: true },
      { title: '柔和低频贝斯', role: 'bass', type: 'loop', keywords: ['sub bass', 'ambient bass', 'drone bass'], pitchMatched: true },
    ]),
];

// ── Fallback plan when neither AI nor builtin genre library matches ────────────

function makeGenericPlan(prompt: string): AiMusicPlan {
  const en = isNonZhUi(getUiLang());
  const cleaned = prompt.trim().replace(/[。！!？?\n]/g, ' ').slice(0, 28) || (en ? 'Custom style' : '自定义风格');
  const tokens = prompt.split(/[\s,，、的和与+]+/).map(s => s.trim()).filter(s => s.length >= 2).slice(0, 4);
  const extraKw = tokens.length ? tokens : ['loop'];
  return {
    genre: cleaned,
    genreZh: cleaned,
    summary: en
      ? `Layered search across your library for drums, bass, melody and ambience around “${cleaned}” — preview and combine directly.`
      : `围绕「${cleaned}」在曲库中分层检索鼓组、贝斯、旋律与氛围采样，可直接试听组合。`,
    bpm: 120, bpmMin: 100, bpmMax: 130,
    keys: ['Amin', 'Cmin', 'Fmin'],
    grooveTips: en
      ? ['Start with a same-key melody and bass loop pair as the foundation', 'Layer percussion over the drums to add rhythmic depth', 'Pack your favourite picks into a playlist and choose at leisure']
      : ['先选定一组同调性旋律与贝斯 Loop 打地基', '在鼓组上叠加打击乐增加律动层次', '把喜欢的组合一键打包成播放列表慢慢挑'],
    groups: en
      ? [
        { title: 'Core Kick', role: 'kick', type: 'oneshot', keywords: ['kick'], pitchMatched: false },
        { title: 'Keyword-matched Loop', role: 'melody', type: 'loop', keywords: [...extraKw, 'loop'], pitchMatched: true },
        { title: 'Percussion Groove', role: 'perc', type: 'loop', keywords: ['perc loop', 'percussion'], pitchMatched: false },
        { title: 'Bassline', role: 'bass', type: 'loop', keywords: ['bass loop', 'bass'], pitchMatched: true },
        { title: 'Texture / Ambience', role: 'fx', type: 'any', keywords: ['texture', 'fx', 'atmosphere'], pitchMatched: false },
      ]
      : [
        { title: '核心鼓组 Kick', role: 'kick', type: 'oneshot', keywords: ['kick'], pitchMatched: false },
        { title: '匹配关键词 Loop', role: 'melody', type: 'loop', keywords: [...extraKw, 'loop'], pitchMatched: true },
        { title: '打击乐律动', role: 'perc', type: 'loop', keywords: ['perc loop', 'percussion'], pitchMatched: false },
        { title: '贝斯线条', role: 'bass', type: 'loop', keywords: ['bass loop', 'bass'], pitchMatched: true },
        { title: '音色氛围点缀', role: 'fx', type: 'any', keywords: ['texture', 'fx', 'atmosphere'], pitchMatched: false },
      ],
  };
}

// ── Genre matching & JSON parsing ─────────────────────────────────────────────

export function matchBuiltinGenre(prompt: string): BuiltinGenre | null {
  const q = prompt.toLowerCase().trim();
  if (!q) return null;
  let best: BuiltinGenre | null = null;
  let bestScore = 0;

  for (const g of BUILTIN_GENRES) {
    let score = 0;
    for (const alias of g.aliases) {
      const a = alias.toLowerCase();
      if (q === a) score = Math.max(score, 200 + a.length);
      else if (new RegExp(`(^|[^a-z])${escapeRe(a)}([^a-z]|$)`, 'i').test(q)) score = Math.max(score, 100 + a.length * 2);
      else if (/[一-鿿]/.test(a) && q.includes(a)) score = Math.max(score, 95 + a.length * 2);
    }
    // Also match if genreZh appears inside prompt
    if (g.genreZh && q.includes(g.genreZh.toLowerCase())) score = Math.max(score, 120);
    if (score > bestScore) { bestScore = score; best = g; }
  }
  return bestScore >= 90 ? best : null;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function extractJsonObject(text: string): Record<string, unknown> {
  const cleaned = text.replace(/```json\s*/gi, '').replace(/```\s*/g, '').trim();
  const first = cleaned.indexOf('{');
  const last = cleaned.lastIndexOf('}');
  if (first < 0 || last <= first) throw new Error(isNonZhUi(getUiLang()) ? 'No JSON plan found in the AI reply' : 'AI 回复中未找到 JSON 方案');
  try {
    return JSON.parse(cleaned.slice(first, last + 1));
  } catch {
    throw new Error(isNonZhUi(getUiLang()) ? 'The JSON returned by the AI could not be parsed' : 'AI 返回的 JSON 格式无法解析');
  }
}

export function parseAiPlanJson(text: string): AiMusicPlan {
  const en = isNonZhUi(getUiLang());
  const raw = extractJsonObject(text);
  const bpm = Math.max(50, Math.min(200, Math.round(Number(raw.bpm) || 120)));
  let bpmMin = Number(Array.isArray(raw.bpmRange) ? raw.bpmRange[0] : raw.bpmMin) || bpm - 6;
  let bpmMax = Number(Array.isArray(raw.bpmRange) ? raw.bpmRange[1] : raw.bpmMax) || bpm + 6;
  if (bpmMin > bpmMax) [bpmMin, bpmMax] = [bpmMax, bpmMin];

  const validRoles: GroupRole[] = ['kick', 'snare', 'perc', 'hat', 'bass', 'melody', 'vocal', 'fx', 'pad'];
  const groupsRaw = Array.isArray(raw.groups) ? raw.groups : [];
  const groups: AiPlanGroup[] = groupsRaw.slice(0, 8).map((g: any, idx) => {
    const role: GroupRole = validRoles.includes(g?.role) ? g.role : 'melody';
    const kws = Array.isArray(g?.keywords)
      ? g.keywords.map((k: unknown) => String(k).trim()).filter(Boolean).slice(0, 6)
      : [];
    const fallbackKws = role === 'bass' ? ['bass loop', 'bass'] : role === 'kick' ? ['kick'] : role === 'perc' ? ['perc', 'percussion'] : ['loop'];
    const pitchDefault = ['bass', 'melody', 'pad'].includes(role);
    return {
      title: String(g?.title || (en ? `Layer ${idx + 1}` : `分层 ${idx + 1}`)).slice(0, 30),
      role,
      type: g?.type === 'oneshot' || g?.type === 'loop' ? g.type : 'any',
      keywords: kws.length ? kws : fallbackKws,
      pitchMatched: typeof g?.pitchMatched === 'boolean' ? g.pitchMatched : pitchDefault,
    };
  });

  if (groups.length < 3) throw new Error(en ? 'The AI returned too few sample groups to build a complete arrangement plan' : 'AI 返回的选样分组不足，无法形成完整配器方案');

  const keys = Array.isArray(raw.keys)
    ? raw.keys.map((k: unknown) => String(k).trim()).filter(k => !!parseMusicalKey(k)).slice(0, 6)
    : [];

  return {
    genre: String(raw.genre || 'Custom').slice(0, 40),
    genreZh: String(raw.genreZh || raw.genre || (en ? 'Custom style' : '定制曲风')).slice(0, 40),
    summary: String(raw.summary || '').slice(0, 160),
    bpm,
    bpmMin: Math.max(40, Math.round(bpmMin)),
    bpmMax: Math.min(220, Math.round(bpmMax)),
    keys: keys.length ? keys : ['Amin', 'Cmin', 'Fmin'],
    grooveTips: Array.isArray(raw.grooveTips)
      ? raw.grooveTips.map((t: unknown) => String(t).slice(0, 80)).filter(Boolean).slice(0, 4)
      : [],
    groups,
  };
}

function buildSystemPrompt(lang: string): string {
  const englishFields = isNonZhUi(lang)
    ? `\n4. 界面当前语言为 ${lang}（非中文）：genreZh、summary、grooveTips 与 groups[].title 必须用英文输出（不要出现中文），genre 与 keywords 仍按上述英文规则。`
    : '';
  return `你是专业的电子音乐制作人与采样选样师，精通所有曲风（Afrobeat, Amapiano, Trap, Drill, House, Techno, DnB, Garage, Jersey Club, R&B, Neo Soul, Phonk, Ambient 等）的 BPM、调性、鼓组编排与音色搭配。
用户会告诉你他想做的音乐风格、情绪或场景（例如"我想做个 afrobeat"、"凌晨雨夜开车的黑暗 synth"）。
请输出一份用于从采样库挑选真实采样搭配的方案。注意：你的输出会被程序解析为 JSON，必须只返回一个合法的 JSON 对象，不要输出任何解释文字或 markdown 代码块围栏。

JSON 结构如下：
{
  "genre": "曲风英文名（如 Afrobeat）",
  "genreZh": "中文名（如 非洲节拍）",
  "summary": "一句话音乐风格解析，45字以内，专业有画面感",
  "bpm": 核心整数BPM（50-200）,
  "bpmRange": [最低BPM, 最高BPM],
  "keys": ["推荐调性数组，3-5个，格式如 Cmin, Fmin, A#min, Cmaj（小调加min或大调不加/maj）"],
  "grooveTips": ["3条实用具体的编曲/节奏编排建议，每条30字以内"],
  "groups": [
    {
      "title": "中文分层名称，如 原木鼓低音线",
      "role": "kick | snare | perc | hat | bass | melody | vocal | fx | pad 之一",
      "type": "loop | oneshot | any",
      "keywords": ["英文采样搜索关键词1（最重要）", "英文搜索词2", "英文搜索词3（备选宽词）"],
      "pitchMatched": true或false
    }
  ]
}
要求：
1. groups 数量 5-7 个，构成该曲风一套完整配器（鼓组、打击乐、bass、旋律或和弦、人声/FX 按该曲风实际特点配置）。
2. keywords 必须是采样库文件命名中真实常见的英文单词（例如 kick, conga, shaker, log drum, bass loop, rhodes, chord loop, vocal chop, guitar loop, marimba, 808, perc, rimshot, hihat 等），尽量短而通用，不要用生僻长句。
3. pitchMatched 规则：贝斯 Loop、和弦/旋律 Loop、Pad 等与调性强相关的设为 true；底鼓、军鼓、踩镲、打击乐等 one-shot 设为 false。${englishFields}`;
}

export function isAiConfigured(config: AiConfig): boolean {
  const base = (config.baseUrl || '').trim();
  const isLocal = /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(:\d+)?/i.test(base);
  return !!(config.apiKey && config.apiKey.trim()) || isLocal;
}

export async function resolvePlan(userPrompt: string, aiConfig: AiConfig): Promise<ResolvedPlan> {
  const lang = getUiLang();
  const en = isNonZhUi(lang);
  const useAi = isAiConfigured(aiConfig);
  if (useAi) {
    try {
      const res = await ipcClient.aiChatCompletion({
        baseUrl: aiConfig.baseUrl,
        apiKey: aiConfig.apiKey,
        model: aiConfig.model,
        messages: [
          { role: 'system', content: buildSystemPrompt(lang) },
          { role: 'user', content: en ? `User idea: ${userPrompt}\nReturn the sampling and arrangement plan JSON.` : `用户想法：${userPrompt}\n请给出选样与编曲方案 JSON。` },
        ],
        temperature: 0.35,
        maxTokens: 2000,
        jsonMode: true,
        timeoutMs: 60000,
      });
      const plan = parseAiPlanJson(res.content);
      return { plan, source: 'ai', model: res.model };
    } catch (err) {
      const warning = en
        ? `AI endpoint did not respond (${(err as Error).message}); switched to the built-in genre library`
        : `AI 接口未成功响应（${(err as Error).message}），已自动切换内置曲风知识库为你推荐`;
      const builtin = matchBuiltinGenre(userPrompt);
      return {
        plan: builtin ? localizeBuiltinGenrePlan({ ...builtin }, builtin.id, lang) : makeGenericPlan(userPrompt),
        source: 'builtin',
        warning,
      };
    }
  }

  const builtin = matchBuiltinGenre(userPrompt);
  if (builtin) return { plan: localizeBuiltinGenrePlan({ ...builtin }, builtin.id, lang), source: 'builtin' };
  return { plan: makeGenericPlan(userPrompt), source: 'keyword' };
}

// ── Musical affinity & local sample scoring (pure, testable) ──────────────────

function rootDistanceMod12(a: number, b: number): number {
  const d = Math.abs(((a % 12) + 12) % 12 - ((b % 12) + 12) % 12);
  return d > 6 ? 12 - d : d;
}

/**
 * Computes musical key compatibility with the plan's target key palette:
 * - exact: same root & major/minor (full shared notes)
 * - relative: relative major <-> minor (e.g. C minor vs Eb major — exact same diatonic notes!)
 * - fifth: perfect fifth neighbor keys (smooth harmonic transition)
 */
export function keyCompatibility(sampleKey: string | null | undefined, planKeys: string[]): { score: number; kind: KeyAffinityKind } {
  const p = parseMusicalKey(sampleKey);
  if (!p) return { score: 0, kind: 'none' };
  let bestScore = -1;
  let bestKind: KeyAffinityKind = 'other';

  const consider = (score: number, kind: KeyAffinityKind) => {
    if (score > bestScore) { bestScore = score; bestKind = kind; }
  };

  for (const targetStr of planKeys) {
    const t = parseMusicalKey(targetStr);
    if (!t) continue;
    if (p.minor === t.minor && p.rootPc === t.rootPc) {
      consider(26, 'exact');
      continue;
    }
    // Relative major/minor: minor key root = major root + 9 semitones (= -3); major root = minor root + 3
    const relRootForMinor = (t.rootPc + 3) % 12; // if t is major, its relative minor root
    const relMinorOfTarget = (!t.minor) ? (t.rootPc + 9) % 12 : -1;
    const relMajorOfTarget = (t.minor) ? (t.rootPc + 3) % 12 : -1;
    if ((p.minor && relMinorOfTarget >= 0 && p.rootPc === relMinorOfTarget) ||
        (!p.minor && relMajorOfTarget >= 0 && p.rootPc === relMajorOfTarget)) {
      consider(21, 'relative');
      continue;
    }
    void relRootForMinor;
    // Perfect fifth neighbors (root diff = 7 or 5 semitones, same mode or closely related)
    const dist = rootDistanceMod12(p.rootPc, t.rootPc);
    if (dist === 1) {
      // Semitone clash — penalize below zero for scoring but keep low
      consider(-12, 'other');
      continue;
    }
    if (dist === 2 || dist === 5) {
      consider(12, 'fifth');
    }
  }

  if (bestScore > 0) return { score: bestScore, kind: bestKind };
  // No exact/relative/fifth match found: penalize semitone clashes, neutral zero otherwise
  const hasClash = planKeys.some(k => {
    const t = parseMusicalKey(k);
    return t && rootDistanceMod12(p.rootPc, t.rootPc) === 1;
  });
  return { score: hasClash ? -12 : 0, kind: 'other' };
}

function normalizeText(s: string): string {
  return s.toLowerCase().replace(/[_.\-()[\]{}]/g, ' ').replace(/\s+/g, ' ');
}

const ONE_SHOT_ROLES = new Set<GroupRole>(['kick', 'snare', 'hat']);

export function scoreSampleForGroup(sample: Sample, group: AiPlanGroup, plan: AiMusicPlan): { total: number; kwScore: number; keyKind: KeyAffinityKind; bpmScore: number } {
  const fileText = normalizeText(sample.fileName || '');
  const catText = normalizeText(sample.category?.name || '');
  const tagText = Array.isArray(sample.tags)
    ? sample.tags.map(t => (typeof t === 'string' ? t : (t as any)?.name || '')).join(' ').toLowerCase()
    : String((sample as any).tags || '').toLowerCase();
  const allText = `${fileText} ${catText} ${tagText}`;

  // 1) Keyword relevance (0..40)
  let kwScore = 0;
  group.keywords.forEach((kw, idx) => {
    const cleanKw = normalizeText(kw).trim();
    if (!cleanKw) return;
    const subTokens = cleanKw.split(' ').filter(t => t.length >= 2);
    if (fileText.includes(cleanKw)) kwScore += idx === 0 ? 24 : 11;
    else if (subTokens.length > 1 && subTokens.every(t => allText.includes(t))) kwScore += idx === 0 ? 20 : 9;
    else if (allText.includes(cleanKw)) kwScore += idx === 0 ? 16 : 8;
    else if (subTokens.some(t => t.length >= 4 && fileText.includes(t))) kwScore += idx === 0 ? 12 : 4;
  });
  kwScore = Math.min(40, kwScore);

  // 2) BPM proximity (0..28)
  let bpmScore = 14;
  if (group.type !== 'oneshot' && !ONE_SHOT_ROLES.has(group.role)) {
    if (sample.bpm != null && sample.bpm > 0) {
      const dMain = Math.abs(sample.bpm - plan.bpm);
      const dHalf = Math.abs(sample.bpm / 2 - plan.bpm) * 1.2; // slightly prefer native tempo
      const dDouble = Math.abs(sample.bpm * 2 - plan.bpm) * 1.2;
      const d = Math.min(dMain, dHalf, dDouble);
      const halfRange = Math.max(4, (plan.bpmMax - plan.bpmMin) / 2);
      bpmScore = d <= halfRange
        ? Math.round(28 - (d / halfRange) * 9)
        : Math.max(0, Math.round(16 - (d - halfRange) * 1.3));
    }
  } else {
    bpmScore = 20; // drums & one-shots are tempo independent
  }

  // 3) Key compatibility (0..26)
  const kc = group.pitchMatched
    ? keyCompatibility(sample.key, plan.keys)
    : { score: 14, kind: 'none' as KeyAffinityKind };

  // 4) Quality & duration fit
  let quality = 0;
  if (!sample.isCorrupted) quality += 3;
  if (sample.isFavorite) quality += 2;
  const dur = sample.duration || 0;
  if (group.type === 'oneshot' || ONE_SHOT_ROLES.has(group.role)) {
    if (dur >= 0.03 && dur <= 2.6) quality += 5;
    else if (dur > 5) quality -= 14;
  } else if (group.type === 'loop' || group.role === 'bass' || group.role === 'melody') {
    if (dur >= 1.0 && dur <= 40) quality += 4;
  }

  return {
    total: kwScore + bpmScore + kc.score + quality,
    kwScore,
    keyKind: kc.kind,
    bpmScore,
  };
}

/** Searches real local library samples for all plan groups in parallel and scores them. */
export async function searchGroupsForPlan(
  plan: AiMusicPlan,
  opts: { strictKeys?: boolean } = {},
): Promise<GroupMatchResult[]> {
  const runGroup = async (group: AiPlanGroup): Promise<GroupMatchResult> => {
    const kws = group.keywords.slice(0, 3);
    const searches = kws.map(kw => ipcClient.searchSamples({ query: kw, fileType: 'audio', limit: 50 }).catch(() => ({ items: [] as Sample[], total: 0 })));
    const results = await Promise.all(searches);
    const byId = new Map<number, Sample>();
    for (const r of results) {
      for (const s of r.items || []) {
        if (s.fileType === 'audio') byId.set(s.id, s);
      }
    }

    let relaxed = false;
    // If nothing found, broaden using role-based universal terms
    if (byId.size === 0) {
      relaxed = true;
      const broadByRole: Record<GroupRole, string[]> = {
        kick: ['kick', 'drum'], snare: ['snare', 'clap'], hat: ['hihat', 'hat'], perc: ['perc', 'conga'],
        bass: ['bass'], melody: ['loop', 'synth'], vocal: ['vocal'], fx: ['fx', 'texture'], pad: ['pad', 'ambient'],
      };
      const broadKws = broadByRole[group.role] || ['loop'];
      const broadResults = await Promise.all(broadKws.map(kw => ipcClient.searchSamples({ query: kw, fileType: 'audio', limit: 40 }).catch(() => ({ items: [] as Sample[], total: 0 }))));
      for (const r of broadResults) for (const s of r.items || []) if (s.fileType === 'audio') byId.set(s.id, s);
    }

    const scored = Array.from(byId.values()).map(sample => ({ sample, ...scoreSampleForGroup(sample, group, plan) }));
    // Rank by score desc, then prefer samples with waveform/keywords actually matching
    scored.sort((a, b) => (b.total - a.total) || (b.kwScore - a.kwScore));

    let filtered = scored;
    if (opts.strictKeys && group.pitchMatched) {
      const strict = scored.filter(x => x.keyKind === 'exact' || x.keyKind === 'relative' || x.keyKind === 'fifth');
      // Only enforce strict filter if it still leaves a healthy selection
      if (strict.length >= 4) filtered = strict;
      else relaxed = true;
    }

    // Prefer items that at least match one keyword over broad-relaxed filler, unless relaxed was unavoidable
    const strongKw = filtered.filter(x => x.kwScore >= 8);
    const finalPool = strongKw.length >= 4 ? strongKw : filtered;

    return {
      group,
      pool: finalPool.slice(0, 100).map(x => x.sample),
      totalMatched: finalPool.length,
      relaxedKeywords: relaxed,
    };
  };

  return Promise.all(plan.groups.map(g => runGroup(g)));
}

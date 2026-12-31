/**
 * AI 选样内置曲风知识库的英文文案层。
 *
 * 知识库正文（曲风简介、编曲建议、分层标题、中文名）在 zh-CN 界面使用 aiMusicAdvisor 原文；
 * 其他语言界面由本模块按曲风 id 覆盖为英文，避免非中文界面出现整段中文方案数据。
 */
import { isNonZhUi } from '../i18n/uiLang';

export interface LocalizablePlan {
  genre: string;
  genreZh: string;
  summary: string;
  grooveTips: string[];
  groups: ReadonlyArray<{ title: string }>;
}

interface GenreOverlay {
  genreZh: string;
  summary: string;
  grooveTips: string[];
  groupTitles: string[];
}

const EN_GENRE_OVERLAY: Record<string, GenreOverlay> = {
  afrobeat: {
    genreZh: 'Afrobeat',
    summary: 'West African groove built on syncopated percussion and log-drum bass lines — loose and springy, with vocals answering the guitar.',
    grooveTips: [
      'Leave space on kick downbeats so congas and rim shots fill the syncopated gaps',
      'Use triplet shakers for a subtle swing push',
      'Keep melodic loops in the same or relative key so they never clash',
    ],
    groupTitles: ['Kick', 'Conga / African Percussion', 'Shaker / Shekere Groove', 'Log Drum Bass / Bassline', 'Melodic Loop (Guitar / Marimba)', 'Vocal Chants / Chops'],
  },
  amapiano: {
    genreZh: 'Amapiano',
    summary: 'South African deep groove defined by log-drum bass lines and bouncy shaker syncopation.',
    grooveTips: [
      'Log-drum slides are the soul — place them off-beat for a springy drop',
      'Keep the kick clean and fat so it never muddies the log-drum lows',
      'Keep piano chords short and restrained, leaving room for the groove',
    ],
    groupTitles: ['Deep Kick', 'Log Drum Bassline', 'Shaker Groove', 'Tribal Percussion', 'Electric Piano Chords'],
  },
  afrohouse: {
    genreZh: 'Afro House',
    summary: 'Four-on-the-floor deep kicks woven with tribal percussion, warm vocal chants and hypnotic melodic loops.',
    grooveTips: [
      'Hit every kick with steady power and let percussion handle complex polyrhythmic syncopation',
      'Send vocal chants through long delay and reverb as a bed',
      'Open the melodic loop slowly with filter automation for movement',
    ],
    groupTitles: ['House Kick', 'Tribal Percussion Loop', 'Rhythmic Percussion One-shot', 'Deep Bassline', 'Vocal Chants'],
  },
  trap: {
    genreZh: 'Trap',
    summary: 'Half-time bounce, rolling hi-hats and heavy 808 bass paired with dark or melodic beds.',
    grooveTips: [
      'Offset 808 slides from the kick phase so the lows never smear together',
      'Add 1/32 hi-hat rolls and slight pitch movement',
      'Place the snare/clap on beat 3 (half-time)',
    ],
    groupTitles: ['Hard Kick', '808 Bass', 'Trap Hi-Hat Rolls', 'Snare / Clap', 'Atmospheric Melodic Loop'],
  },
  drill: {
    genreZh: 'Drill',
    summary: 'Dark, icy sliding 808s and syncopated snare patterns with wide space and heavy tension.',
    grooveTips: [
      'Place snares on off-beat syncopations (beats 3 / 3.5) for a swaying feel',
      'Let long sliding 808 notes follow the melodic root',
      'Keep melodies sparse with dark minor bells or pads',
    ],
    groupTitles: ['Drill Kick', 'Sliding 808', 'Drill Snare / Rimshot', 'Hi-Hat Rhythm', 'Dark Melodic Bed'],
  },
  boombap: {
    genreZh: 'Boom Bap',
    summary: '90s dusty drums, vinyl warmth and chopped soul-jazz samples — gritty yet warm.',
    grooveTips: [
      'Let the drums sit slightly behind the beat (layback swing)',
      'Match sample loops at half-time to keep the slowed vinyl feel',
      'Add vinyl crackle or tape saturation to glue the tone',
    ],
    groupTitles: ['Boom Bap Kick', 'Gritty Snare', 'Jazz / Soul Chop', 'Vinyl Bassline', 'Vinyl Texture / FX'],
  },
  lofi: {
    genreZh: 'Lofi Hip-hop',
    summary: 'Soft electric-piano chords, worn drums and warm tape hiss — relaxed and lazy for late-night loops.',
    grooveTips: [
      '7th and 9th electric-piano chords are the soul — keep the mids warm',
      'Tame drum transients and highs, add a touch of tape saturation',
      'Lay rain or ambient noise at the very bottom (around -20dB)',
    ],
    groupTitles: ['Soft Kick', 'Dusty Snare', 'Electric Piano Chord Loop', 'Warm Bass', 'Ambient Background'],
  },
  house: {
    genreZh: 'House',
    summary: 'Classic four-on-the-floor kick, open hats and soulful chord groove — the dancefloor foundation.',
    grooveTips: [
      'Lock the four-on-the-floor kick and put open hats on every offbeat',
      'Keep chord stabs short and syncopated, answering the bass',
      'Piano or organ tones deliver the most classic house flavour',
    ],
    groupTitles: ['Four-on-the-Floor Kick', 'Open Hat / Hi-Hat', 'House Drum Loop', 'Chord Stab', 'Groove Bassline'],
  },
  techhouse: {
    genreZh: 'Tech House',
    summary: 'Minimal rolling low end and bouncy percussion, focused on micro-groove drums and vocal chop hooks.',
    grooveTips: [
      'Lock the low kick and rumbling bass tightly, using sidechain to make room',
      'Keep vocal chops short and memorable, placed off-beat as the hook',
      'Build 16-bar progression by adding and removing drum layers',
    ],
    groupTitles: ['Tech House Kick', 'Rumble Rolling Bass', 'Percussive Groove Loop', 'Vocal Chop Hook', 'Percussion Accents'],
  },
  deephouse: {
    genreZh: 'Deep House',
    summary: 'Warm low-pass bass, deep pads and soft Rhodes chords — immersive and easy to live in.',
    grooveTips: [
      'Keep the bass round and non-aggressive, opening and closing a low-pass filter slowly',
      'Stretch pad chord sustains to create depth and space',
      'Add tasteful reverb on percussion for a hazy feel',
    ],
    groupTitles: ['Deep Kick', 'Deep Bass Loop', 'Warm Pad / Chords', 'Soft Drum Loop'],
  },
  techno: {
    genreZh: 'Techno',
    summary: 'Hypnotic repetition, rumbling low end and industrial percussion with gradual energy stacking.',
    grooveTips: [
      'Separate rumbling kick lows from crisp highs',
      'Open synth stabs slowly with filter automation to build tension',
      'Fill the 2–8kHz range with clanging metallic percussion',
    ],
    groupTitles: ['Hard Kick', 'Techno Percussion Loop', 'Hypnotic Synth Melody', 'Metallic Percussion One-shot'],
  },
  dnb: {
    genreZh: 'Drum & Bass',
    summary: 'Fast breakbeat snare syncopation against deep Reese/sub bass for strong tension and contrast.',
    grooveTips: [
      'Classic 2-step: kick on 1, snare offset on beats 2 and 3 of the phrase',
      'Detune and layer the Reese bass, strictly separated from the kick',
      'Fill the highs with a dark pad and sci-fi FX',
    ],
    groupTitles: ['DnB Kick', 'Breakbeat Snare', 'Breakbeat Drum Loop', 'Reese Bassline', 'Dark Atmospheric Pad'],
  },
  ukg: {
    genreZh: 'UK Garage',
    summary: 'Bouncy 2-step drums, springy organ bass and chopped R&B vocal slices.',
    grooveTips: [
      'Offset kick and snare for a skipping, shuffled step',
      'Short vibrato organ bass is the classic garage signature',
      'Chop and rearrange female vocal chops rhythmically',
    ],
    groupTitles: ['Bouncy Kick', '2-Step Drum Loop', 'Organ Bass', 'Female Vocal Chop'],
  },
  reggaeton: {
    genreZh: 'Reggaeton / Dancehall',
    summary: 'Dembow tresillo core drum pattern with Latin percussion — tropical energy and strong vocal groove.',
    grooveTips: [
      'Keep the dembow kick-and-snare pattern fixed and let percussion add variation',
      'Answer with short Latin brass or pluck phrases',
      'Keep the 808 simple and clean, following the chord roots',
    ],
    groupTitles: ['Dembow Kick', 'Latin Percussion', 'Dembow Snare', 'Tropical Melodic Loop', 'Latin Brass / Synth'],
  },
  jersey: {
    genreZh: 'Jersey Club',
    summary: 'Fast bouncing five-hit kick patterns, high pitched vocal chops and the signature squeak FX.',
    grooveTips: [
      'The signature kick pattern (five-hit kick roll) instantly sets the vibe',
      'Pitch pop vocal chops up 2–5 semitones for the right flavour',
      'Keep the bassline short and thick, layered with an 808',
    ],
    groupTitles: ['Jersey Kick', 'Club Drum Loop', 'High Vocal Chop', 'Bell / Pluck Melody'],
  },
  phonk: {
    genreZh: 'Phonk',
    summary: 'Lofi Memphis samples, signature cowbell melodies and distorted heavy drums — nasty and hypnotic.',
    grooveTips: [
      'Write repeating pentatonic cowbell motifs for maximum hook',
      'Push drums into distortion for grit and sidechain the 808 for punch',
      'Add Memphis vocal chops for extra dark attitude',
    ],
    groupTitles: ['Distorted Kick', 'Cowbell Melody Loop', 'Memphis Vocal Chop', 'Nasty 808'],
  },
  rnb: {
    genreZh: 'R&B / Neo Soul',
    summary: 'Rich extended chords, round electric bass and lazy drums — silky, intimate texture.',
    grooveTips: [
      'Use maj7 / 9 / 13 chords and passing chords for silkiness',
      'Play the drums slightly behind the beat',
      'Layer electric piano with soft Rhodes and an airy pad',
    ],
    groupTitles: ['Round Kick', 'Velvet Snare / Clap', 'R&B Electric Piano Chords', 'Silky Bassline', 'Ambient Vocal Hum'],
  },
  dubstep: {
    genreZh: 'Dubstep / Riddim',
    summary: 'Heavy half-time drums and aggressive modulated growl bass with explosive energy.',
    grooveTips: [
      'Put the snare on beat 3 and let the bass dominate',
      'Modulate bass with LFO automation into syncopated rhythms',
      'Lead in with a melodic intro, keep the drop minimal and explosive',
    ],
    groupTitles: ['Punchy Kick', 'Heavy Snare', 'Growl Bass', 'Metallic Percussion Accents'],
  },
  synthwave: {
    genreZh: 'Synthwave',
    summary: '80s analog synth arpeggios, gated-reverb snares and retro synth bass with a neon night mood.',
    grooveTips: [
      'Run analog saw arpeggios throughout, widened with chorus',
      'Use big gated reverb on the snare for 80s space',
      'Drive with a pulsing 1/8 synth bass',
    ],
    groupTitles: ['Analog Kick', 'Gated Reverb Snare', 'Analog Arp Loop', 'Retro Bassline', 'Retro Pad Bed'],
  },
  ambient: {
    genreZh: 'Ambient / Cinematic',
    summary: 'Long sustained textures, natural field recordings and spacious reverb — minimal drums, maximum flow.',
    grooveTips: [
      'Layer 3 pads of different timbres across lows, mids and highs',
      'Let pads breathe with sidechain-like swells over the ambience',
      'Accent with sparse bell or piano notes and long tails',
    ],
    groupTitles: ['Ambient Pad Bed', 'Field Recording', 'Ethereal Melodic Accents', 'Soft Sub Bass'],
  },
};

/** 把内置曲风方案的可读文案按当前界面语言本地化（非中文界面使用英文覆盖层，未知曲风原样返回） */
export function localizeBuiltinGenrePlan<T extends LocalizablePlan>(plan: T, genreId: string, lang?: string): T {
  if (!isNonZhUi(lang)) return plan;
  const overlay = EN_GENRE_OVERLAY[genreId];
  if (!overlay) return plan;
  return {
    ...plan,
    genreZh: overlay.genreZh,
    summary: overlay.summary,
    grooveTips: overlay.grooveTips.slice(),
    groups: plan.groups.map((g, i) => ({ ...g, title: overlay.groupTitles[i] ?? g.title })),
  };
}

/** 供测试断言分组标题数量与知识库一致 */
export function getOverlayGroupTitleCount(genreId: string): number | null {
  const overlay = EN_GENRE_OVERLAY[genreId];
  return overlay ? overlay.groupTitles.length : null;
}

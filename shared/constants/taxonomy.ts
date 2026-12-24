/**
 * Music library taxonomy v2 — single source of truth for default categories & rules.
 *
 * Grounded in real-library audit (~12.7k samples):
 * - Keeps legacy category IDs stable so favorites / picker hints / manual references survive.
 * - Fixes structural misplacements:
 *   - "Bass Guitar" moves under Bass (was under Instruments).
 *   - "Vocal Loop" moves under Vocals; group 105 renamed "Vocal & FX" -> "Vocals".
 *   - FX / Riser / Impact / Sweep / Transition / One Shot move out of Vocal into new "Effects" (107).
 * - Adds MIDI group (108) with Loop / Chord / Scale / Drum children so .mid files stop polluting
 *   Guitar / Hi-Hat / Synth Lead / Uncategorized.
 * - Adds Downlifter (113), Impulse Response (114), Wavetable (115), Bell (116) for real library content.
 * - Every leaf category has rules (legacy Tom, Crash, Ride, Cymbal, Pluck, Arp, Chord, Stab, Cello,
 *   Acoustic Bass, Woodwind, Instrument Loop, Vocal Loop, Vocal Chop, etc. previously had zero rules).
 */

export const CAT = {
  KICK: 1,
  SNARE: 2,
  CLAP: 3,
  HIHAT: 4,
  OPEN_HAT: 5,
  BASS_808: 6,
  PERCUSSION: 7,
  RIM: 8,
  SUB_BASS: 9,
  SYNTH_LEAD: 10,
  VOCAL: 11,
  FX: 12,
  DRUM_LOOP: 13,
  TOP_LOOP: 14,
  SHAKER: 15,
  PAD: 16,
  LOOP: 17,
  ONE_SHOT: 18,
  TOM: 20,
  CYMBAL: 21,
  CRASH: 22,
  RIDE: 23,
  ACOUSTIC_BASS: 24,
  PLUCK: 25,
  ARP: 26,
  CHORD: 27,
  STAB: 28,
  PIANO: 30,
  GUITAR: 31,
  ELECTRIC_GUITAR: 32,
  BASS_GUITAR: 33,
  VIOLIN: 34,
  CELLO: 35,
  STRINGS: 36,
  BRASS: 37,
  WOODWIND: 38,
  ORGAN: 39,
  FLUTE: 40,
  SAXOPHONE: 41,
  INSTRUMENT_LOOP: 42,
  VOCAL_LOOP: 43,
  VOCAL_CHOP: 44,
  RISER: 45,
  IMPACT: 46,
  SWEEP: 47,
  TRANSITION: 48,

  DRUMS: 100,
  BASS: 101,
  SYNTHS: 102,
  INSTRUMENTS: 103,
  LOOPS: 104,
  VOCALS: 105,
  UNCATEGORIZED: 106,
  EFFECTS: 107,
  MIDI: 108,

  MIDI_LOOP: 109,
  MIDI_CHORD: 110,
  MIDI_SCALE: 111,
  MIDI_DRUM: 112,
  DOWNLIFTER: 113,
  IMPULSE_RESPONSE: 114,
  WAVETABLE: 115,
  BELL: 116,
} as const;

export interface TaxonomyCategorySeed {
  id: number;
  name: string;
  parentId: number | null;
  sortOrder: number;
}

export const TAXONOMY_V2_CATEGORIES: TaxonomyCategorySeed[] = [
  { id: CAT.DRUMS, name: 'Drums', parentId: null, sortOrder: 1 },
  { id: CAT.BASS, name: 'Bass', parentId: null, sortOrder: 2 },
  { id: CAT.SYNTHS, name: 'Synths', parentId: null, sortOrder: 3 },
  { id: CAT.INSTRUMENTS, name: 'Instruments', parentId: null, sortOrder: 4 },
  { id: CAT.LOOPS, name: 'Loops', parentId: null, sortOrder: 5 },
  { id: CAT.VOCALS, name: 'Vocals', parentId: null, sortOrder: 6 },
  { id: CAT.EFFECTS, name: 'Effects', parentId: null, sortOrder: 7 },
  { id: CAT.MIDI, name: 'MIDI', parentId: null, sortOrder: 8 },
  { id: CAT.UNCATEGORIZED, name: 'Uncategorized', parentId: null, sortOrder: 99 },

  { id: CAT.KICK, name: 'Kick', parentId: CAT.DRUMS, sortOrder: 1 },
  { id: CAT.SNARE, name: 'Snare', parentId: CAT.DRUMS, sortOrder: 2 },
  { id: CAT.CLAP, name: 'Clap', parentId: CAT.DRUMS, sortOrder: 3 },
  { id: CAT.HIHAT, name: 'Hi-Hat', parentId: CAT.DRUMS, sortOrder: 4 },
  { id: CAT.OPEN_HAT, name: 'Open Hat', parentId: CAT.DRUMS, sortOrder: 5 },
  { id: CAT.PERCUSSION, name: 'Percussion', parentId: CAT.DRUMS, sortOrder: 6 },
  { id: CAT.RIM, name: 'Rim', parentId: CAT.DRUMS, sortOrder: 7 },
  { id: CAT.SHAKER, name: 'Shaker', parentId: CAT.DRUMS, sortOrder: 8 },
  { id: CAT.TOM, name: 'Tom', parentId: CAT.DRUMS, sortOrder: 9 },
  { id: CAT.CYMBAL, name: 'Cymbal', parentId: CAT.DRUMS, sortOrder: 10 },
  { id: CAT.CRASH, name: 'Crash', parentId: CAT.DRUMS, sortOrder: 11 },
  { id: CAT.RIDE, name: 'Ride', parentId: CAT.DRUMS, sortOrder: 12 },

  { id: CAT.BASS_808, name: '808 Bass', parentId: CAT.BASS, sortOrder: 1 },
  { id: CAT.SUB_BASS, name: 'Sub Bass', parentId: CAT.BASS, sortOrder: 2 },
  { id: CAT.BASS_GUITAR, name: 'Bass Guitar', parentId: CAT.BASS, sortOrder: 3 },
  { id: CAT.ACOUSTIC_BASS, name: 'Acoustic Bass', parentId: CAT.BASS, sortOrder: 4 },

  { id: 10, name: 'Synth Lead', parentId: CAT.SYNTHS, sortOrder: 1 },
  { id: 16, name: 'Pad', parentId: CAT.SYNTHS, sortOrder: 2 },
  { id: 25, name: 'Pluck', parentId: CAT.SYNTHS, sortOrder: 3 },
  { id: 26, name: 'Arp', parentId: CAT.SYNTHS, sortOrder: 4 },
  { id: 27, name: 'Chord', parentId: CAT.SYNTHS, sortOrder: 5 },
  { id: 28, name: 'Stab', parentId: CAT.SYNTHS, sortOrder: 6 },
  { id: 115, name: 'Wavetable', parentId: CAT.SYNTHS, sortOrder: 7 },

  { id: 30, name: 'Piano', parentId: CAT.INSTRUMENTS, sortOrder: 1 },
  { id: 31, name: 'Guitar', parentId: CAT.INSTRUMENTS, sortOrder: 2 },
  { id: 32, name: 'Electric Guitar', parentId: CAT.INSTRUMENTS, sortOrder: 3 },
  { id: 34, name: 'Violin', parentId: CAT.INSTRUMENTS, sortOrder: 4 },
  { id: 35, name: 'Cello', parentId: CAT.INSTRUMENTS, sortOrder: 5 },
  { id: 36, name: 'Strings', parentId: CAT.INSTRUMENTS, sortOrder: 6 },
  { id: 37, name: 'Brass', parentId: CAT.INSTRUMENTS, sortOrder: 7 },
  { id: 38, name: 'Woodwind', parentId: CAT.INSTRUMENTS, sortOrder: 8 },
  { id: 40, name: 'Flute', parentId: CAT.INSTRUMENTS, sortOrder: 9 },
  { id: 41, name: 'Saxophone', parentId: CAT.INSTRUMENTS, sortOrder: 10 },
  { id: 39, name: 'Organ', parentId: CAT.INSTRUMENTS, sortOrder: 11 },
  { id: 116, name: 'Bell', parentId: CAT.INSTRUMENTS, sortOrder: 12 },

  { id: 13, name: 'Drum Loop', parentId: CAT.LOOPS, sortOrder: 1 },
  { id: 14, name: 'Top Loop', parentId: CAT.LOOPS, sortOrder: 2 },
  { id: 42, name: 'Instrument Loop', parentId: CAT.LOOPS, sortOrder: 3 },
  { id: 17, name: 'Loop', parentId: CAT.LOOPS, sortOrder: 4 },

  { id: 11, name: 'Vocal', parentId: CAT.VOCALS, sortOrder: 1 },
  { id: 44, name: 'Vocal Chop', parentId: CAT.VOCALS, sortOrder: 2 },
  { id: 43, name: 'Vocal Loop', parentId: CAT.VOCALS, sortOrder: 3 },

  { id: 12, name: 'FX', parentId: CAT.EFFECTS, sortOrder: 1 },
  { id: 45, name: 'Riser', parentId: CAT.EFFECTS, sortOrder: 2 },
  { id: 113, name: 'Downlifter', parentId: CAT.EFFECTS, sortOrder: 3 },
  { id: 47, name: 'Sweep', parentId: CAT.EFFECTS, sortOrder: 4 },
  { id: 46, name: 'Impact', parentId: CAT.EFFECTS, sortOrder: 5 },
  { id: 48, name: 'Transition', parentId: CAT.EFFECTS, sortOrder: 6 },
  { id: 18, name: 'One Shot', parentId: CAT.EFFECTS, sortOrder: 7 },
  { id: 114, name: 'Impulse Response', parentId: CAT.EFFECTS, sortOrder: 8 },

  { id: 109, name: 'MIDI Loop', parentId: CAT.MIDI, sortOrder: 1 },
  { id: 110, name: 'MIDI Chord', parentId: CAT.MIDI, sortOrder: 2 },
  { id: 111, name: 'MIDI Scale', parentId: CAT.MIDI, sortOrder: 3 },
  { id: 112, name: 'MIDI Drum', parentId: CAT.MIDI, sortOrder: 4 },
];

/** Categories that only apply to MIDI files (audio files are never placed here). */
export const MIDI_CATEGORY_IDS: ReadonlySet<number> = new Set([108, 109, 110, 111, 112]);

/** Generic buckets that must never appear as secondary cross-tags. */
export const GENERIC_SECONDARY_EXCLUDE: ReadonlySet<number> = new Set([
  CAT.FX, CAT.LOOP, CAT.ONE_SHOT, CAT.UNCATEGORIZED, CAT.IMPULSE_RESPONSE, CAT.WAVETABLE,
]);

/** One-shot drum categories: affected by "no kick / no hat" negation stripping. */
export const DRUM_ONESHOT_IDS: ReadonlySet<number> = new Set([
  CAT.KICK, CAT.SNARE, CAT.CLAP, CAT.HIHAT, CAT.OPEN_HAT, CAT.PERCUSSION,
  CAT.RIM, CAT.SHAKER, CAT.TOM, CAT.CYMBAL, CAT.CRASH, CAT.RIDE,
]);

export interface TaxonomyRuleSeed {
  name: string;
  pattern: string;
  ruleType: 'regex' | 'keyword' | 'folder';
  targetCategoryId: number;
  priority: number;
  isActive: boolean;
}

type RawRule = [targetId: number, type: 'keyword' | 'folder' | 'regex', pattern: string, priority: number, tag?: string];

const RAW_RULES: RawRule[] = [
  // ── Drums ────────────────────────────────────────────────────────────────
  [1, 'keyword', 'kick|kicks|bass drum|kick drum|bd|底鼓', 205],
  [1, 'folder', 'kick|kicks|kick drum', 195],
  [1, 'regex', '(?:^|[^a-z0-9])bd\\d+', 225, 'bd digits'],
  [1, 'regex', '\\[kick\\]|\\(kick\\)|\\[bd\\]|\\(bd\\)', 245, 'bracket'],
  [1, 'keyword', 'bassdrum', 200, 'joined'],

  [2, 'keyword', 'snare|snares|snare drum|sd|sn4r3|军鼓', 205],
  [2, 'folder', 'snare|snares|snare drum', 195],
  [2, 'regex', '(?:^|[^a-z0-9])sd\\d+', 225, 'sd digits'],
  [2, 'regex', '\\[snare\\]|\\(snare\\)|\\[sd\\]|\\(sd\\)', 245, 'bracket'],

  [3, 'keyword', 'clap|claps|cl4p|拍手', 205],
  [3, 'folder', 'clap|claps', 195],
  [3, 'regex', '\\[clap\\]|\\(clap\\)', 245, 'bracket'],
  [3, 'keyword', 'snap|snaps', 185, 'snaps'],

  [4, 'keyword', 'hi hat|hihat|closed hat|closedhat|cl hat|clhat', 240, 'hi-hat full'],
  [4, 'keyword', 'hh|hat|hats|踩镲|闭镲', 195],
  [4, 'keyword', 'ch', 168, 'ch abbrev'],
  [4, 'folder', 'hi hat|hihat|closed hat|hi hats|hats|hat|hh', 185],
  [4, 'regex', '(?:^|[^a-z0-9])(?:hh|ch)\\d+', 225, 'hh digits'],
  [4, 'regex', '\\[hh\\]|\\(hh\\)|\\[ch\\]|\\(ch\\)|\\[hat\\]|\\(hat\\)', 245, 'bracket'],

  [5, 'keyword', 'open hat|open hats|openhat|openhatz|ophat|op hat|ohat|open high hat|openhighhat', 265],
  [5, 'folder', 'open hat|open hats|openhat', 250],
  [5, 'folder', 'oh', 220, 'oh abbrev'],
  [5, 'regex', '\\[oh\\]|\\(oh\\)|\\bophat\\b', 260, 'bracket'],
  [5, 'regex', '(?:hi[-_ ]?hat|hihat|hat)[-_ ]+open', 270, 'hihat open order'],

  [7, 'keyword', 'perc|percussion|percs|conga|congas|bongo|bongos|timbale|tambourine|tamb|cowbell|woodblock|wood block|clave|agogo|guiro|cajon|darbuka|taiko|janggu|puk|kwaenggwari|shime|stomp|stomps|打击乐|手鼓|太鼓', 170],
  [7, 'folder', 'perc|percussion|conga|bongo|tambourine|taiko|janggu|puk|kwaenggwari|o-taiko|shime-taiko|atari-gane|afro latin percussions', 165],
  [7, 'folder', 'middle east', 135, 'middle east'],

  [8, 'keyword', 'rim|rimshot|rim shot', 192],
  [8, 'folder', 'rim|rims|rimshot', 188],

  [15, 'keyword', 'shaker|shakers|maraca|maracas|cabasa|沙锤', 186],
  [15, 'folder', 'shaker|shakers|maraca', 180],

  [20, 'keyword', 'tom|toms|tomtom|嗵鼓', 192],
  [20, 'folder', 'tom|toms', 188],

  [21, 'keyword', 'cymbal|cymbals|splash|china cymbal|镲片', 182],
  [21, 'folder', 'cymbal|cymbals', 178],

  [22, 'keyword', 'crash|crashes|crash cymbal', 192],
  [22, 'folder', 'crash|crashes', 188],

  [23, 'keyword', 'ride|rides|ride cymbal', 192],
  [23, 'folder', 'ride|rides', 188],

  // ── Bass ─────────────────────────────────────────────────────────────────
  [6, 'regex', '(?:^|[^0-9])808(?:s)?(?![0-9])', 235],
  [6, 'folder', '808|808s', 225],

  [9, 'keyword', 'sub bass|subbass|sub hit|sub drop|sub drops|subby', 215],
  [9, 'keyword', 'sub', 165, 'sub short'],
  [9, 'folder', 'sub bass|subbass|sub', 200],

  [33, 'keyword', 'bass guitar|bass gtr|bassgtr|electric bass|slap bass|fretless bass|贝斯', 240],
  [33, 'folder', 'bass guitar|bass guitars', 230],

  [24, 'keyword', 'acoustic bass|upright bass|double bass|standup bass|contrabass', 238],
  [24, 'folder', 'acoustic bass|upright bass', 225],

  // General bass (non-808, non-sub) lands on the Bass group (101) directly.
  [101, 'keyword', 'bass|bassline|reese bass|acid bass', 120],
  [101, 'folder', 'bass|bass loops|bass one shots', 125],

  // ── Synths ───────────────────────────────────────────────────────────────
  [10, 'keyword', 'synth lead|lead synth|lead|leads', 170],
  [10, 'folder', 'synth lead|lead|leads', 165],

  [16, 'keyword', 'pad|pads|atmosphere|atmos|atmo|drone|drones', 166],
  [16, 'keyword', 'ambient', 150, 'ambient'],
  [16, 'folder', 'pad|pads|atmospheres|atmosphere', 160],

  [25, 'keyword', 'pluck|plucks|plucky', 174],
  [25, 'folder', 'pluck|plucks', 170],

  [26, 'keyword', 'arp|arps|arpeggio|arpeggios', 174],
  [26, 'folder', 'arp|arps|arpeggio', 170],

  [27, 'keyword', 'chord|chords|chordal', 174],
  [27, 'folder', 'chord|chords', 165],

  [28, 'keyword', 'stab|stabs', 174],
  [28, 'folder', 'stab|stabs', 170],

  [115, 'keyword', 'wavetable|wavetables', 175],
  [115, 'folder', 'tables|wavetables|wavetable', 165],

  // Generic synth (not lead/pad/chord/etc.) goes on Synths group (102).
  [102, 'keyword', 'synth|synths', 95],
  [102, 'folder', 'synth|synths', 95],

  // ── Instruments ──────────────────────────────────────────────────────────
  [30, 'keyword', 'piano|pianos|rhodes|epiano|electric piano|wurlitzer|grand piano|钢琴|电钢琴', 186],
  [30, 'folder', 'piano|pianos|rhodes|keys|keyboard', 170],

  [31, 'keyword', 'guitar|guitars|gtr|guitarz|acoustic guitar|吉他', 185],
  [31, 'folder', 'guitar|guitars|gtr|吉他', 175],

  [32, 'keyword', 'electric guitar|electric gtr|distorted guitar|overdriven guitar|overdrive guitar|电吉他', 196],
  [32, 'folder', 'electric guitar', 190],

  [34, 'keyword', 'violin|fiddle', 180],
  [34, 'folder', 'violin|violins', 175],

  [35, 'keyword', 'cello', 180],
  [35, 'folder', 'cello', 175],

  [36, 'keyword', 'strings|viola|orchestral strings|string ensemble', 170],
  [36, 'folder', 'strings|orchestral|orchestra', 165],

  [37, 'keyword', 'brass|trumpet|trombone|tuba|french horn|铜管', 178],
  [37, 'keyword', 'horn|horns', 170, 'horn'],
  [37, 'folder', 'brass|trumpet|trombone|horns', 170],

  [38, 'keyword', 'woodwind|woodwinds|clarinet|oboe|bassoon', 176],
  [38, 'folder', 'woodwind|woodwinds', 170],

  [40, 'keyword', 'flute|flutes|piccolo|长笛|竹笛', 178],
  [40, 'folder', 'flute|flutes', 172],

  [41, 'keyword', 'sax|saxophone|saxophones|萨克斯', 178],
  [41, 'folder', 'sax|saxophone|saxophones', 172],

  [39, 'keyword', 'organ|hammond', 178],
  [39, 'folder', 'organ|hammond', 172],

  [116, 'keyword', 'bell|bells|chime|chimes|marimba|xylophone|vibraphone|kalimba|glockenspiel', 174],
  [116, 'folder', 'bell|bells', 168],

  // ── Loops ────────────────────────────────────────────────────────────────
  [13, 'keyword', 'drum loop|drum loops|drumloop|full drum|drum break|drum breaks|dnb break|breakbeat|breakbeats|amen break|breakcore', 168],
  [13, 'keyword', 'drum fill|drum fills|drumfill|drumfills|drum roll', 172, 'fills'],
  [13, 'folder', 'drum loop|drum loops|drum break|drum breaks|dnb breaks|breaks|drum fill', 160],
  [13, 'folder', 'fills', 140, 'fills folder'],

  [14, 'keyword', 'top loop|top loops|toploop|no kick|no kicks|without kick', 260],
  [14, 'folder', 'top loop|top loops|no kick', 245],

  [42, 'keyword', 'instrument loop|instrument loops|melodic loop|melodic loops|melody loop|music loop|music loops', 145],
  [42, 'folder', 'instrument loop|instrument loops|melodic loop|live instrument|melodic', 150],

  [17, 'keyword', 'loop|loops|full mix|construction kit', 55],
  [17, 'folder', 'loop|loops', 60],

  // ── Vocals ───────────────────────────────────────────────────────────────
  [44, 'keyword', 'vocal chop|vocal chops|vox chop|vox chops|vocal slice|vocal slices', 192],
  [44, 'folder', 'vocal chop|vocal chops|vox chops', 185],

  [43, 'keyword', 'vocal loop|vocal loops|vox loop|vox loops', 188],
  [43, 'keyword', 'acapella|acapela', 175, 'acapella'],
  [43, 'folder', 'vocal loop|vocal loops|vox loops', 180],

  [11, 'keyword', 'vocal|vocals|vox|voice|chant|chants|choir|ad-lib|adlib|adlibs|人声', 178],
  [11, 'keyword', 'aah|ahh|ooh', 148, 'vocal syllables'],
  [11, 'folder', 'vocal|vocals|vox|voice|chant|chants|sung phrases|spoken phrases|ethnic vocals|ethnic vocal samples', 175],

  // ── Effects ──────────────────────────────────────────────────────────────
  [12, 'keyword', 'fx|sfx|effect|effects|foley|glitch|scratch|laser|zap|gunshot|gun shot|gun shots|noise|crackle|texture|swell|vinyl', 60],
  [12, 'keyword', 'airhorn|air horn', 196, 'airhorn'],
  [12, 'folder', 'fx|sfx|sound fx|foley|glitch|texture|textures|noise|noises', 105],
  [12, 'folder', 'retro fi', 100, 'retro fi'],
  [12, 'folder', 'scratch|scratches|scratch kits', 150, 'scratch kits'],
  [12, 'folder', 'backspin', 95, 'backspin'],

  [45, 'keyword', 'riser|risers|uplifter|uplift|buildup|buildups|build up', 182],
  [45, 'folder', 'riser|risers|uplifter|buildup|buildups', 175],

  [113, 'keyword', 'downlifter|downlifters|downsweep|downsweeps|faller|fallers|downer', 182],
  [113, 'folder', 'downlifter|downlifters|faller|fallers', 175],

  [47, 'keyword', 'sweep|sweeps|whoosh|whooshes', 180],
  [47, 'folder', 'sweep|sweeps|whoosh', 172],

  [46, 'keyword', 'impact|impacts|boom|booms', 184],
  [46, 'keyword', 'hit|hits', 165, 'hit'],
  [46, 'folder', 'impact|impacts|boom|booms', 175],
  [46, 'folder', 'hits', 140, 'hits folder'],

  [48, 'keyword', 'transition|transitions', 180],
  [48, 'folder', 'transition|transitions', 175],

  [18, 'keyword', 'one shot|one shots|oneshot', 60],
  [18, 'folder', 'one shot|one shots|oneshot', 70],

  [114, 'keyword', 'impulse response', 200],
  [114, 'regex', 'sweet spot.*align b-format|b-format.*rotate|\\.ir\\.wav$', 220],
  [114, 'folder', 'impulse responses|impulse response|impulse|impulses|ir|nx germano|cla nx|nx ocean way', 165],

  // ── MIDI (only evaluated for .mid / fileType === 'midi') ──────────────────
  [111, 'keyword', 'scale|scales', 220],
  [111, 'folder', 'scale|scales', 220],

  [112, 'keyword', 'drum|drums|kick|snare|clap|hat|hats|hh|808|perc', 210],
  [112, 'folder', 'midi drum|drum midi', 210],

  [110, 'keyword', 'chord|chords|progression|progressions|strum|strums', 200],
  [110, 'folder', 'chord|chords|progressions', 200],

  [109, 'keyword', 'midi loop|midi loops|lead|leads|melody|melodies|melodic|lick|licks|riff|riffs|bassline|song starter', 170],
  [109, 'folder', 'midi loop|midi loops|midi leads|leads|song starter|melodies', 170],
];

const CAT_NAME_BY_ID = new Map<number, string>(TAXONOMY_V2_CATEGORIES.map((c) => [c.id, c.name]));

export const BUILT_IN_RULE_PREFIX = '[Built-in] ';

/** Exact names seeded by legacy database.ts (never matched by suffix so user rules with similar names survive). */
export const LEGACY_BUILT_IN_RULE_NAMES: readonly string[] = [
  '808 Bass - keyword', '808 Bass - folder', '808 Bass - bracket',
  'Kick - keyword', 'Kick - folder', 'Kick - bracket',
  'Snare - keyword', 'Snare - folder', 'Snare - bracket',
  'Clap - keyword', 'Clap - folder', 'Clap - bracket',
  'Hi-Hat - keyword', 'Hi-Hat - folder', 'Hi-Hat - bracket',
  'Open Hat - keyword', 'Open Hat - folder', 'Percussion - keyword', 'Percussion - folder',
  'Rim - keyword', 'Rim - folder', 'Bass - folder', 'Bass - keyword',
  'Synth - keyword', 'Synth - folder', 'Vocal - keyword', 'Vocal - folder',
  'FX - keyword', 'FX - folder', 'Drum Loop - keyword', 'Drum Loop - folder',
  'Top Loop - keyword', 'Top Loop - folder', 'Shaker - keyword', 'Shaker - folder',
  'Pad - keyword', 'Pad - folder', 'Loop - keyword', 'Loop - folder',
  'One Shot - keyword', 'One Shot - folder', 'Piano - keyword', 'Piano - folder',
  'Guitar - keyword', 'Guitar - folder', 'Electric Guitar - keyword', 'Electric Guitar - folder',
  'Violin - keyword', 'Violin - folder', 'Strings - keyword', 'Strings - folder',
  'Brass - keyword', 'Brass - folder', 'Flute - keyword', 'Flute - folder',
  'Saxophone - keyword', 'Saxophone - folder', 'Organ - keyword', 'Organ - folder',
  'Riser - keyword', 'Riser - folder', 'Impact - keyword', 'Impact - folder',
  'Sweep - keyword', 'Sweep - folder', 'Transition - keyword', 'Transition - folder',
  'Vocal Chop - keyword', 'Vocal Chop - folder',
];

export const TAXONOMY_V2_RULES: TaxonomyRuleSeed[] = RAW_RULES.map(([targetId, type, pattern, priority, tag]) => {
  const baseName = CAT_NAME_BY_ID.get(targetId) ?? `Category ${targetId}`;
  return {
    name: `${BUILT_IN_RULE_PREFIX}${baseName}${tag ? ` ${tag}` : ''} - ${type}`,
    pattern,
    ruleType: type,
    targetCategoryId: targetId,
    priority,
    isActive: true,
  };
});

/** Delete ONLY tagged built-in rules and exact legacy built-in names (user custom rules are never touched). */
export function deleteBuiltInRules(sqlite: { prepare: (sql: string) => { run: (...args: unknown[]) => unknown } }): void {
  const placeholders = LEGACY_BUILT_IN_RULE_NAMES.map(() => '?').join(', ');
  sqlite
    .prepare(`DELETE FROM classification_rules WHERE name LIKE ? OR name IN (${placeholders})`)
    .run(`${BUILT_IN_RULE_PREFIX}%`, ...LEGACY_BUILT_IN_RULE_NAMES);
}

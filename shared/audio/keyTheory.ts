/**
 * Musical key parsing, smart transposition math, and filename key-token rewriting.
 * Pure functions shared by renderer, main process and unit tests.
 */

export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;

const NOTE_PC_MAP: Record<string, number> = {
  C: 0, 'C#': 1, DB: 1, D: 2, 'D#': 3, EB: 3, E: 4, FB: 4, 'E#': 5,
  F: 5, 'F#': 6, GB: 6, G: 7, 'G#': 8, AB: 8, A: 9, 'A#': 10, BB: 10,
  B: 11, CB: 11, 'B#': 0,
};

export interface ParsedKey {
  rootPc: number;
  minor: boolean;
  /** Suffix spelling style to preserve in filenames: '' | 'min' | 'm' | 'minor' | 'maj' | 'M' | 'major' */
  style: string;
  /** Optional chord extension preserved during transposition: '' | '7' | 'maj7' | ... */
  extension: string;
}

function normalizeAccidental(acc: string): string {
  if (!acc) return '';
  if (acc === '♯') return '#';
  if (acc === '♭') return 'b';
  return acc === 'B' ? 'b' : acc;
}

export function noteNameToPc(name: string): number | null {
  const cleaned = name.trim().replace('♯', '#').replace('♭', 'b');
  const root = cleaned.charAt(0).toUpperCase();
  const acc = normalizeAccidental(cleaned.slice(1));
  const key = (root + acc).toUpperCase();
  return key in NOTE_PC_MAP ? NOTE_PC_MAP[key] : null;
}

export function parseMusicalKey(input: string | null | undefined): ParsedKey | null {
  if (!input || typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (!trimmed) return null;

  const m = trimmed.match(/^([A-Ga-g])([#♯b♭]?)([\s_\-]*)?(.*)$/);
  if (!m) return null;
  const rootStr = m[1].toUpperCase() + normalizeAccidental(m[2]);
  const rootPc = noteNameToPc(rootStr);
  if (rootPc === null) return null;

  const rawSuffix = (m[4] || '').trim();
  const suffixLower = rawSuffix.toLowerCase().replace(/[_\-\s]/g, '');

  let minor = false;
  let style = '';
  let extension = '';

  if (!suffixLower) {
    minor = false;
    style = '';
  } else if (suffixLower === 'min' || suffixLower === 'minor') {
    minor = true;
    style = suffixLower;
  } else if (suffixLower === 'm') {
    // Capital standalone "M" means major; lowercase "m" means minor
    minor = rawSuffix !== 'M';
    style = rawSuffix === 'M' ? 'M' : 'm';
  } else if (suffixLower === 'maj' || suffixLower === 'major') {
    minor = false;
    style = suffixLower;
  } else if (/^(m|min)(7|9|6|11|13)$/.test(suffixLower)) {
    minor = true;
    style = suffixLower.startsWith('min') ? 'min' : 'm';
    extension = suffixLower.slice(style.length);
  } else if (/^(maj)(7|9|13)$/.test(suffixLower)) {
    minor = false;
    style = 'maj';
    extension = suffixLower.slice(3);
  } else if (/^(7|9|6)$/.test(suffixLower)) {
    minor = false;
    style = '';
    extension = suffixLower;
  } else if (/^sus(2|4)$/.test(suffixLower)) {
    minor = false;
    style = '';
    extension = suffixLower;
  } else {
    return null;
  }

  return { rootPc, minor, style, extension };
}

export function formatMusicalKey(rootPc: number, minor: boolean, style = 'min', extension = ''): string {
  const pc = ((Math.round(rootPc) % 12) + 12) % 12;
  const note = NOTE_NAMES[pc];
  if (extension) {
    if (minor) return `${note}${style === 'min' ? 'min' : 'm'}${extension}`;
    if (extension.startsWith('7') && style === 'maj') return `${note}maj${extension}`;
    return `${note}${extension}`;
  }
  if (minor) {
    if (style === 'minor') return `${note} minor`;
    if (style === 'm') return `${note}m`;
    return `${note}min`;
  }
  if (style === 'major') return `${note} major`;
  if (style === 'maj') return `${note}maj`;
  if (style === 'M') return `${note}M`;
  return note;
}

/** Compact UI label: Amin -> Am, Cmaj -> C, C -> C */
export function toCompactKey(key: string | null | undefined): string {
  const p = parseMusicalKey(key);
  if (!p) return (key || '').trim();
  return formatMusicalKey(p.rootPc, p.minor, p.minor ? 'm' : '', '');
}

export function transposeMusicalKey(key: string | null | undefined, semitones: number): string | null {
  const p = parseMusicalKey(key);
  if (!p) return null;
  return formatMusicalKey(p.rootPc + semitones, p.minor, p.style, p.extension);
}

/**
 * Smart pitch offset to reach a target root note from a known source key.
 * Picks the most natural musical interval in [-5, +6] semitones:
 * A -> C is +3 (minor third up), F -> C is -5 (fourth down), A -> G is -2 (whole step down).
 */
export function computeSemitonesForTarget(sourceKey: string | null | undefined, targetRootPc: number): number {
  const p = parseMusicalKey(sourceKey);
  const srcPc = p ? p.rootPc : 0;
  let d = (((targetRootPc - srcPc) % 12) + 12) % 12;
  if (d > 6) d -= 12;
  return d;
}

export function formatSemitoneOffset(semitones: number): string {
  const r = Math.round(semitones);
  if (r > 0) return `+${r}`;
  return `${r}`;
}

const KEY_EXCLUSIONS = new Set([
  'bass', 'best', 'band', 'back', 'beat', 'big', 'bit', 'blue', 'bar', 'bad', 'bag',
  'cymbal', 'clean', 'close', 'crash', 'cut', 'cow', 'can', 'cap', 'car', 'cat',
  'deep', 'dark', 'drum', 'dry', 'dub', 'effect', 'epic', 'fade', 'fast', 'free', 'full',
  'funk', 'gate', 'hard', 'hat', 'high', 'hit', 'hot', 'kick', 'kit', 'lead', 'light',
  'live', 'loop', 'loud', 'low', 'main', 'max', 'mid', 'mini', 'mix', 'mono', 'mute',
  'new', 'noise', 'open', 'pad', 'peak', 'pitch', 'play', 'pop', 'raw', 'real', 'ride',
  'ring', 'rise', 'roll', 'sample', 'saw', 'shaker', 'shot', 'short', 'slap', 'slow',
  'snap', 'soft', 'solo', 'sub', 'synth', 'top', 'trap', 'vocal', 'voice', 'wet', 'wide',
]);

const SUFFIX_GROUP = '(?:min(?:or)?|maj(?:or)?|m|M)(?:7|9|6)?|(?:7|9)|sus(?:2|4)|dim|aug';

export interface FileNameTransposeResult {
  fileName: string;
  replacedInName: boolean;
  oldKey: string | null;
  newKey: string | null;
}

/**
 * Transpose the key token embedded in a filename (if present) to match the pitch shift,
 * preserving the original suffix spelling style (Am -> Cm, Amin -> Cmin, A minor -> C minor).
 * If the filename has no key token, appends the transposed key (if sourceKey is known) or pitch offset tag.
 */
export function transposeFileName(
  fileName: string,
  semitones: number,
  sourceKey?: string | null,
): FileNameTransposeResult {
  const orig = fileName || 'sample.wav';
  if (!Number.isFinite(semitones) || Math.round(semitones) === 0) {
    return { fileName: orig, replacedInName: false, oldKey: sourceKey || null, newKey: sourceKey || null };
  }
  const semis = Math.round(semitones);
  const dotIdx = orig.lastIndexOf('.');
  const ext = '.wav'; // Pitch-shifted exports are always encoded as 16-bit WAV
  const stem = dotIdx > 0 ? orig.slice(0, dotIdx) : orig;

  // Strategy 1: Delimited key token with optional major/minor suffix
  const tokenRe = new RegExp(
    `(^|[\\s_\\-\\.\\(\\)\\[\\]{}])([A-Ga-g])([#♯b♭]?)(?:(${SUFFIX_GROUP}))?(?=$|[\\s_\\-\\.\\(\\)\\[\\]{}])`,
    'g',
  );
  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(stem)) !== null) {
    const accidental = match[3] || '';
    const suffix = match[4] || '';
    const rootUpper = match[2].toUpperCase();

    // Reject words like "Bass", "Beat" that accidentally start with A-G (lookahead already blocks,
    // this is an extra guard for root+suffix combinations such as "C" + "at")
    const fullWordLower = (match[2] + accidental + suffix).toLowerCase();
    if (suffix === '' && accidental === '') {
      // Bare root letter without suffix: avoid lowercase single letters (usually index markers like "_c_")
      if (match[2] !== rootUpper) continue;
      // Single "B" could be part of kit names, only accept when separated clearly (already guaranteed)
      if (KEY_EXCLUSIONS.has(fullWordLower)) continue;
    }
    // Avoid interpreting trailing "m" in lowercase words like "_am_" correctly -> "_am_" IS A minor! Good.
    const candidate = `${rootUpper}${normalizeAccidental(accidental)}${suffix}`;
    const parsed = parseMusicalKey(candidate);
    if (!parsed) continue;

    // Verify the matched span is not inside a larger alphabetic word (defensive check)
    const tokenStart = match.index + match[1].length;
    const tokenEnd = tokenStart + match[2].length + accidental.length + suffix.length;
    const beforeChar = tokenStart > 0 ? stem[tokenStart - 1] : '';
    const afterChar = tokenEnd < stem.length ? stem[tokenEnd] : '';
    if (beforeChar && /[A-Za-z]/.test(beforeChar)) continue;
    if (afterChar && /[A-Za-z]/.test(afterChar)) continue;

    const newKey = formatMusicalKey(parsed.rootPc + semis, parsed.minor, parsed.style, parsed.extension);
    const newStem = stem.slice(0, tokenStart) + newKey + stem.slice(tokenEnd);
    return {
      fileName: newStem + ext,
      replacedInName: true,
      oldKey: formatMusicalKey(parsed.rootPc, parsed.minor, parsed.style, parsed.extension),
      newKey,
    };
  }

  // Strategy 2: Adjacent to BPM tag, e.g. "120bpm_Am" or "Am_120bpm" without clean suffix
  const bpmAdjacentRe = /(\d{2,3}\s*bpm[_\-\s]*)([A-G][#b]?)(min|m|maj)?(?=[_\-\s\.]|$)/i;
  const bm = bpmAdjacentRe.exec(stem);
  if (bm) {
    const parsed = parseMusicalKey(`${bm[2]}${bm[3] || ''}`);
    if (parsed) {
      const newKey = formatMusicalKey(parsed.rootPc + semis, parsed.minor, parsed.style, parsed.extension);
      const tokenStart = bm.index + bm[1].length;
      const tokenEnd = tokenStart + bm[2].length + (bm[3] || '').length;
      return {
        fileName: stem.slice(0, tokenStart) + newKey + stem.slice(tokenEnd) + ext,
        replacedInName: true,
        oldKey: formatMusicalKey(parsed.rootPc, parsed.minor, parsed.style, parsed.extension),
        newKey,
      };
    }
  }

  // Strategy 3: No key token in filename — append transposed sourceKey or pitch offset tag
  const srcParsed = parseMusicalKey(sourceKey);
  if (srcParsed) {
    const style = srcParsed.style || (srcParsed.minor ? 'min' : 'maj');
    const finalKey = formatMusicalKey(srcParsed.rootPc + semis, srcParsed.minor, style, srcParsed.extension);
    return {
      fileName: `${stem}_${finalKey}${ext}`,
      replacedInName: false,
      oldKey: sourceKey || null,
      newKey: finalKey,
    };
  }

  const tag = `pitch${semis > 0 ? '+' : ''}${semis}st`;
  return {
    fileName: `${stem}_${tag}${ext}`,
    replacedInName: false,
    oldKey: null,
    newKey: null,
  };
}

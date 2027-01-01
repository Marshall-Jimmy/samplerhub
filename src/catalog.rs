//! Library taxonomy shared by import, search, the sidebar and the editor.
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::sync::LazyLock;

#[derive(Clone, Copy, Debug)]
pub struct Category {
    pub id: i64,
    pub parent: i64,
    pub name: &'static str,
    pub aliases: &'static str,
}
macro_rules! cats {
    ($($id:literal $parent:literal $name:literal $aliases:literal),* $(,)?) => {
        pub static CATEGORIES: &[Category] = &[$(Category { id:$id, parent:$parent, name:$name, aliases:$aliases }),*];
    }
}
cats! {
    100 0 "Drums" "drums|drum|鼓组|打击乐",
    1 100 "Kick" "kick|kicks|bd|bass drum|底鼓|大鼓|踢鼓",
    2 100 "Snare" "snare|snares|sd|军鼓|小鼓",
    3 100 "Clap" "clap|claps|handclap|拍手|掌声",
    4 100 "Hi-Hat" "hat|hats|hh|hi hat|hi hats|hihat|hihats|closed hat|chh|closed hihat|闭镲|踩镲",
    5 100 "Open Hat" "open hat|openhat|ohh|open hihat|oh|开镲",
    7 100 "Percussion" "percussion|percs|perc|bongo|conga|tambourine|民族鼓|手鼓|打击",
    8 100 "Rim" "rim|rimshot|rim shot|鼓边|边击",
    15 100 "Shaker" "shaker|shakers|沙锤|沙铃",
    20 100 "Tom" "tom|toms|tomtom|嗵鼓|通鼓",
    21 100 "Cymbal" "cymbal|cymbals|镲片",
    22 100 "Crash" "crash|crashes|吊镲",
    23 100 "Ride" "ride|ride cymbal|叮叮镲",
    101 0 "Bass" "bass|bassline|贝斯|低音",
    6 101 "808 Bass" "808|808s|808 bass",
    9 101 "Sub Bass" "sub|sub bass|subbass|超低音",
    33 101 "Bass Guitar" "bass guitar|bassguitar|贝斯吉他",
    24 101 "Acoustic Bass" "acoustic bass|upright bass|double bass|原声贝斯|低音提琴",
    102 0 "Synths" "synths|synth|合成器",
    10 102 "Synth Lead" "lead|leads|synth lead|主音",
    16 102 "Pad" "pad|pads|铺底|氛围垫",
    25 102 "Pluck" "pluck|plucks|plucked|拨弦",
    26 102 "Arp" "arp|arps|arpeggio|琶音",
    27 102 "Chord" "chord|chords|和弦",
    28 102 "Stab" "stab|stabs|短奏",
    115 102 "Wavetable" "wavetable|wavetables|wave table|波表",
    103 0 "Instruments" "instruments|instrument|乐器",
    30 103 "Piano" "piano|keys|rhodes|钢琴|电钢",
    31 103 "Guitar" "guitar|gtr|acoustic guitar|吉他",
    32 103 "Electric Guitar" "electric guitar|egtr|电吉他",
    34 103 "Violin" "violin|小提琴",
    35 103 "Cello" "cello|大提琴",
    36 103 "Strings" "strings|string|弦乐",
    37 103 "Brass" "brass|trumpet|horn|trombone|铜管|小号",
    38 103 "Woodwind" "woodwind|clarinet|oboe|木管",
    39 103 "Organ" "organ|风琴",
    40 103 "Flute" "flute|笛",
    41 103 "Saxophone" "saxophone|sax|萨克斯",
    116 103 "Bell" "bell|bells|铃铛|钟声",
    104 0 "Loops" "循环乐段",
    13 104 "Drum Loop" "drum loop|drums loop|drumloop|drum loops|breakbeat|鼓循环",
    14 104 "Top Loop" "top loop|toploop|tops loop|顶层循环",
    17 104 "Loop" "loop|loops|循环",
    42 104 "Instrument Loop" "instrument loop|music loop|melody loop|乐器循环",
    105 0 "Vocals" "人声和唱腔",
    11 105 "Vocal" "vocal|vocals|vox|acapella|voice|choir|人声|歌声|合唱",
    44 105 "Vocal Chop" "vocal chop|vox chop|vocal chops|人声切片",
    43 105 "Vocal Loop" "vocal loop|vox loop|人声循环",
    107 0 "Effects" "效果音",
    12 107 "FX" "fx|sfx|effect|effects|foley|ambience|atmosphere|音效|环境声|特效",
    45 107 "Riser" "riser|rise|uplifter|上升",
    113 107 "Downlifter" "downlifter|downlifters|downer|下降音效",
    46 107 "Impact" "impact|hit|boom|撞击|冲击",
    47 107 "Sweep" "sweep|swoosh|whoosh|扫频|呼啸",
    48 107 "Transition" "transition|fill|过渡|转场",
    18 107 "One Shot" "one shot|oneshot|one shots|单音|单次",
    114 107 "Impulse Response" "impulse response|impulse responses|ir|脉冲响应",
    108 0 "MIDI" "midi",
    111 108 "MIDI Scale" "scale|scales|音阶",
    112 108 "MIDI Drum" "drum|drums|kick|snare|clap|hat|hats|hh|808|perc|鼓",
    110 108 "MIDI Chord" "chord|chords|progression|progressions|strum|strums|和弦",
    109 108 "MIDI Loop" "loop|loops|lead|leads|melody|melodies|melodic|lick|licks|riff|riffs|bassline|song starter|旋律|循环",
    106 0 "Uncategorized" "未分类",
}

pub fn category(id: i64) -> &'static Category {
    CATEGORIES
        .iter()
        .find(|c| c.id == id)
        .unwrap_or_else(|| CATEGORIES.last().unwrap())
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Rule {
    pub pattern: String,
    pub category: i64,
    pub directory: bool,
    #[serde(default)]
    pub keywords: bool,
    pub enabled: bool,
}
struct Matcher {
    re: Regex,
    category: i64,
    folder: bool,
    keywords: bool,
}

fn keyword_text(text: &str) -> String {
    use unicode_normalization::UnicodeNormalization;
    // ASCII is NFKC-stable and the camelCase split is byte-local: skip the
    // unicode normalizer and its extra allocation for the common case.
    if text.is_ascii() {
        let mut out = String::with_capacity(text.len() + 2);
        out.push(' ');
        let mut split = false;
        let mut space = true;
        for b in text.bytes() {
            if split && b.is_ascii_uppercase() && !space {
                out.push(' ');
                space = true;
            }
            if b.is_ascii_alphanumeric() {
                out.push(b.to_ascii_lowercase() as char);
                space = false;
            } else if !space {
                out.push(' ');
                space = true;
            }
            split = b.is_ascii_lowercase() || b.is_ascii_digit();
        }
        out.push(' ');
        return out;
    }
    let mut normalized = String::with_capacity(text.len());
    let mut split = false;
    for ch in text.nfkc() {
        if split && ch.is_ascii_uppercase() {
            normalized.push(' ');
        }
        normalized.push(ch);
        split = ch.is_ascii_lowercase() || ch.is_ascii_digit();
    }
    normalize(&normalized)
}
fn keyword_pattern(text: &str, folder: bool) -> anyhow::Result<String> {
    let parts = text
        .split('|')
        .map(keyword_text)
        .filter_map(|term| {
            let word = term.trim();
            if word.is_empty() {
                return None;
            }
            let body = regex::escape(word);
            if word.chars().any(|c| ('\u{3400}'..='\u{9fff}').contains(&c)) {
                return Some(body);
            }
            let suffix = if word.starts_with(|c: char| c.is_ascii_digit()) {
                "s?(?:$|[^a-z0-9])"
            } else if folder {
                "[sz]?(?:$|[^a-z])"
            } else {
                "s?(?:$|[^a-z])"
            };
            Some(format!("(?:^|[^a-z0-9]){body}{suffix}"))
        })
        .collect::<Vec<_>>();
    anyhow::ensure!(!parts.is_empty(), "请填写有效关键词");
    Ok(parts.join("|"))
}
#[derive(Default)]
pub struct Classifier(Vec<Matcher>);
impl Classifier {
    pub fn compile(rules: &[Rule]) -> anyhow::Result<Self> {
        rules
            .iter()
            .filter(|r| r.enabled && !r.pattern.is_empty())
            .map(|r| {
                let pattern = if r.keywords {
                    keyword_pattern(&r.pattern, r.directory)?
                } else {
                    r.pattern.clone()
                };
                Ok(Matcher {
                    re: regex::RegexBuilder::new(&pattern)
                        .case_insensitive(true)
                        .size_limit(2_000_000)
                        .build()?,
                    category: r.category,
                    folder: r.directory,
                    keywords: r.keywords,
                })
            })
            .collect::<anyhow::Result<_>>()
            .map(Self)
    }
    pub fn classify(&self, name: &str, folder: &str) -> i64 {
        let mut cache = FolderCache::default();
        self.classify_cached(name, folder, &mut cache)
    }
    /// Variant that memoises everything depending only on the folder (rule
    /// matches, directory classification and plural stems). Library scans see
    /// many files per pack folder, so this removes most repeated regex and
    /// substring work while returning exactly the same category as `classify`.
    pub fn classify_cached(&self, name: &str, folder: &str, cache: &mut FolderCache) -> i64 {
        let midi = is_midi_name(name);
        let map = if midi {
            &mut cache.midi
        } else {
            &mut cache.audio
        };
        if !map.contains_key(folder) {
            let facts = self.folder_facts(folder, midi);
            map.insert(folder.to_owned(), facts);
        }
        let facts = &map[folder];
        // Rules run in order; the earliest matching rule wins. Folder-scoped
        // matches are precomputed, so the name loop stops at that index.
        let limit = facts.rule_match.map_or(usize::MAX, |(idx, _)| idx);
        let mut title = None;
        for (idx, rule) in self.0.iter().enumerate() {
            if idx >= limit {
                break;
            }
            if rule.folder || midi != (108..=112).contains(&rule.category) {
                continue;
            }
            let matched = match rule.keywords {
                true => rule
                    .re
                    .is_match(title.get_or_insert_with(|| keyword_text(name))),
                false => rule.re.is_match(name),
            };
            if matched {
                return rule.category;
            }
        }
        if let Some((_, category)) = facts.rule_match {
            return category;
        }
        classify_one(name, midi)
            .or(facts.category)
            .or(facts.stems)
            .unwrap_or(if midi { 108 } else { 106 })
    }
    /// Folder-scoped facts for one MIDI/non-MIDI flavour: earliest matching
    /// folder rule, directory classification and plural-stem classification.
    fn folder_facts(&self, folder: &str, midi: bool) -> FolderFacts {
        let mut dirs = None;
        let mut rule_match = None;
        for (idx, rule) in self.0.iter().enumerate() {
            if !rule.folder || midi != (108..=112).contains(&rule.category) {
                continue;
            }
            let matched = match rule.keywords {
                true => dirs
                    .get_or_insert_with(|| {
                        folder
                            .split(['/', '\\'])
                            .map(keyword_text)
                            .collect::<Vec<_>>()
                    })
                    .iter()
                    .any(|d| rule.re.is_match(d)),
                false => rule.re.is_match(folder),
            };
            if matched {
                rule_match = Some((idx, rule.category));
                break;
            }
        }
        let stems = folder_stems(folder);
        FolderFacts {
            rule_match,
            category: classify_one(folder, midi),
            stems: if stems.is_empty() {
                None
            } else {
                classify_one(&stems, midi)
            },
        }
    }
}
/// Per-scan folder memo for `Classifier::classify_cached`.
#[derive(Default)]
pub struct FolderCache {
    audio: std::collections::HashMap<String, FolderFacts>,
    midi: std::collections::HashMap<String, FolderFacts>,
}
#[derive(Clone, Default)]
struct FolderFacts {
    rule_match: Option<(usize, i64)>,
    category: Option<i64>,
    stems: Option<i64>,
}
fn is_midi_name(name: &str) -> bool {
    name.rsplit_once('.')
        .is_some_and(|(_, ext)| ext.eq_ignore_ascii_case("mid") || ext.eq_ignore_ascii_case("midi"))
}
/// Singular forms of the folder's ASCII words (`Kicks` → `kick`, `RIMS` →
/// `rim`, `Percussions` → `percussion`) so plural folder names still feed the
/// directory fallback. Keeps the original folder text untouched for exact
/// multi-word aliases.
fn folder_stems(folder: &str) -> String {
    let mut out = String::new();
    for word in folder.split(|c: char| !c.is_alphanumeric()) {
        let lower: String = word.chars().flat_map(char::to_lowercase).collect();
        if lower.len() < 4 || !lower.is_ascii() {
            continue;
        }
        let stem = if lower.ends_with("ies") && lower.len() > 4 {
            format!("{}y", &lower[..lower.len() - 3])
        } else if lower.ends_with("es") && lower.len() > 4 {
            lower[..lower.len() - 2].to_owned()
        } else if lower.ends_with('s')
            && !lower.ends_with("ss")
            && !lower.ends_with("us")
            && !lower.ends_with("is")
        {
            lower[..lower.len() - 1].to_owned()
        } else {
            continue;
        };
        if !stem.is_empty() {
            out.push(' ');
            out.push_str(&stem);
        }
    }
    out
}
struct AliasEntry {
    text: &'static str,
    category: i64,
    /// Precomputed score exactly as the original per-match formula.
    score: i64,
    /// Category belongs to the MIDI subtree (parent 108).
    midi_only: bool,
    ascii: bool,
    first: u8,
}

/// Flattened alias table compiled once: avoids splitting every category's
/// alias string and re-scoring on each of the millions of classify calls.
static ALIASES: LazyLock<Vec<AliasEntry>> = LazyLock::new(|| {
    let mut out = Vec::new();
    for c in CATEGORIES {
        if c.id == 108 {
            continue;
        }
        let midi_only = c.parent == 108;
        for a in c.aliases.split('|') {
            if a.is_empty() {
                continue;
            }
            let score = a.chars().count() as i64
                + if c.parent != 0 { 10 } else { 0 }
                + match c.id {
                    13 | 14 | 42 | 43 => 40,
                    1..=5 if a != "hat" => 4,
                    _ => 0,
                };
            let bytes = a.as_bytes();
            out.push(AliasEntry {
                text: a,
                category: c.id,
                score,
                midi_only,
                ascii: a.is_ascii(),
                first: bytes[0],
            });
        }
    }
    out
});

/// Aliases bucketed by their first byte, in original alias order. A text can
/// only contain aliases whose first byte occurs in it, so classify_one visits
/// a small fraction of the table (typically 30-50 of 250+) while remaining
/// bit-identical to the full scan: ties resolve by original alias index.
static ALIAS_BUCKETS: LazyLock<[Vec<u32>; 256]> = LazyLock::new(|| {
    let mut buckets: [Vec<u32>; 256] = std::array::from_fn(|_| Vec::new());
    for (i, e) in ALIASES.iter().enumerate() {
        buckets[e.first as usize].push(i as u32);
    }
    buckets
});

fn classify_one(text: &str, midi: bool) -> Option<i64> {
    let lowered = normalize(text);
    let bytes = lowered.as_bytes();
    let mut present = [0u64; 4];
    for &b in bytes {
        present[(b >> 6) as usize] |= 1u64 << (b & 63);
    }
    let mut found = None;
    let mut best_score = 0i64;
    let mut best_idx = usize::MAX;
    for (w, &word) in present.iter().enumerate() {
        let mut bits = word;
        while bits != 0 {
            let byte = (w * 64 + bits.trailing_zeros() as usize) as u8;
            bits &= bits - 1;
            for &ai in &ALIAS_BUCKETS[byte as usize] {
                let idx = ai as usize;
                let e = &ALIASES[idx];
                if midi != e.midi_only {
                    continue;
                }
                if !lowered.contains(e.text) {
                    continue;
                }
                if e.ascii
                    && !lowered.match_indices(e.text).any(|(at, _)| {
                        (at == 0 || !bytes[at - 1].is_ascii_alphabetic())
                            && bytes
                                .get(at + e.text.len())
                                .is_none_or(|b| !b.is_ascii_alphabetic())
                    })
                {
                    continue;
                }
                if midi {
                    if idx < best_idx {
                        best_idx = idx;
                        found = Some(e.category);
                    }
                } else if e.score > best_score || (e.score == best_score && idx < best_idx) {
                    best_score = e.score;
                    best_idx = idx;
                    found = Some(e.category);
                }
            }
        }
    }
    if [" loop ", " loops ", "循环"]
        .iter()
        .any(|s| lowered.contains(s))
    {
        return match found {
            Some(100 | 1..=5 | 7 | 8 | 15 | 20..=23) => Some(13),
            Some(11 | 44) => Some(43),
            Some(30..=41 | 10 | 16 | 25..=28) => Some(42),
            _ => found,
        };
    }
    found
}
fn normalize(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + 2);
    out.push(' ');
    if text.is_ascii() {
        let mut space = true;
        for b in text.bytes() {
            if b.is_ascii_alphanumeric() {
                out.push(b.to_ascii_lowercase() as char);
                space = false;
            } else if !space {
                out.push(' ');
                space = true;
            }
        }
        out.push(' ');
        return out;
    }
    for c in text.chars().flat_map(char::to_lowercase) {
        if c.is_alphanumeric() {
            out.push(c)
        } else if !out.ends_with(' ') {
            out.push(' ')
        }
    }
    out.push(' ');
    out
}

static TEMPO: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)(?:^|[\s_\-.(\[])(?:bpm[\s_-]*)?(\d{2,3}(?:\.\d{1,2})?)(?:\s*bpm)?(?:$|[\s_\-.)\]])",
    )
    .unwrap()
});
static TONAL: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)(?:^|[\s_\-.(\[])([a-g])([#♯b♭]?)(?:\s*(min(?:or)?|maj(?:or)?|m))?(?:$|[\s_\-.)\]])",
    )
    .unwrap()
});
pub fn musical_hints(name: &str) -> (Option<f32>, Option<String>) {
    let name = name.rsplit_once('.').map_or(name, |(s, ext)| {
        if ext.chars().all(char::is_alphabetic) {
            s
        } else {
            name
        }
    });
    let bpm = TEMPO
        .captures_iter(name)
        .filter_map(|c| {
            let v = c[1].parse::<f32>().ok()?;
            ((40.0..=300.0).contains(&v)).then_some((c[0].to_ascii_lowercase().contains("bpm"), v))
        })
        .max_by_key(|(marked, _)| *marked)
        .map(|(_, v)| v);
    let key = TONAL.captures(name).map(|c| {
        let mode = c.get(3).map_or("", |m| m.as_str());
        let suffix = if mode == "m" || mode.to_ascii_lowercase().starts_with("min") {
            "m"
        } else {
            ""
        };
        format!(
            "{}{}{}",
            c[1].to_ascii_uppercase(),
            c[2].replace('♯', "#").replace('♭', "b"),
            suffix
        )
    });
    (bpm, key)
}
pub const NOTES: [&str; 12] = [
    "C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B",
];
pub fn key_info(key: &str) -> Option<(i32, bool)> {
    let s = key.trim().replace('♯', "#").replace('♭', "b");
    let mut it = s.chars();
    let base = match it.next()?.to_ascii_uppercase() {
        'C' => 0,
        'D' => 2,
        'E' => 4,
        'F' => 5,
        'G' => 7,
        'A' => 9,
        'B' => 11,
        _ => return None,
    };
    let mut rest = it.as_str();
    let delta = if rest.starts_with('b') {
        rest = &rest[1..];
        -1
    } else if rest.starts_with('#') {
        rest = &rest[1..];
        1
    } else {
        0
    };
    let mode = rest.trim();
    let minor = match mode {
        "" | "M" | "大调" => false,
        "m" | "小调" => true,
        _ if mode.eq_ignore_ascii_case("minor") || mode.eq_ignore_ascii_case("min") => true,
        _ if mode.eq_ignore_ascii_case("major") || mode.eq_ignore_ascii_case("maj") => false,
        _ => return None,
    };
    Some(((base + delta + 12) % 12, minor))
}
pub fn key_delta(from: &str, to: &str) -> i32 {
    let (Some((a, ma)), Some((b, mb))) = (key_info(from), key_info(to)) else {
        return 0;
    };
    (b + if mb { 3 } else { 0 } - a - if ma { 3 } else { 0 } + 18) % 12 - 6
}
pub const SYNONYMS: &[&str] = &[
    "bright|明亮|亮丽|清脆|清亮|shiny|sparkling",
    "dark|阴暗|暗黑|黑暗|低沉|阴沉|deep",
    "warm|温暖|温柔|暖|smooth|soft|柔和|柔软",
    "hard|重型|强劲|重击|punchy|heavy|aggressive|有力",
    "dry|干声|干燥|clean|干净",
    "wet|混响|reverb|空间感|echo",
    "vintage|复古|lofi|lo-fi|怀旧",
    "chill|轻松|舒缓|relaxed|calm|平静",
    "electronic|电子|edm",
    "ambient|氛围|环境|atmosphere|梦幻",
    "cinematic|电影|史诗|epic",
    "jazz|爵士",
    "trap|陷阱",
    "house|浩室",
    "techno|科技舞曲",
    "hiphop|hip hop|hip-hop|嘻哈|说唱|rap",
    "rock|摇滚",
    "pop|流行",
    "acoustic|原声|自然",
    "female|woman|女声|女生",
    "male|man|男声|男生",
    "bass|低频|低音|贝斯",
    "nature|自然|户外",
    "rain|雨声|下雨",
    "wind|风声",
    "water|水声",
    "footstep|脚步",
];
pub fn concepts(input: &str) -> Vec<Vec<String>> {
    let input = input.to_lowercase();
    let mut output = Vec::new();
    for group in CATEGORIES
        .iter()
        .map(|c| c.aliases)
        .chain(SYNONYMS.iter().copied())
    {
        if group.split('|').any(|s| {
            if s.is_ascii() {
                input.split(|c: char| !c.is_alphanumeric()).any(|w| w == s)
                    || (s.contains(' ') && input.contains(s))
            } else {
                input.contains(s)
            }
        }) {
            output.push(group.split('|').map(str::to_owned).collect());
        }
    }
    for token in input.split(|c: char| !c.is_alphanumeric() && c != '#') {
        if token.len() >= 2
            && !output
                .iter()
                .any(|g: &Vec<String>| g.iter().any(|w| token.contains(w)))
            && ![
                "find", "want", "give", "some", "the", "for", "with", "and", "please", "like",
                "make", "bpm",
            ]
            .contains(&token)
        {
            output.push(vec![token.to_owned()]);
        }
    }
    output
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn taxonomy() {
        let c = Classifier::default();
        assert_eq!(c.classify("808_Kick_003.wav", ""), 1);
        assert_eq!(c.classify("Snare 12.wav", "/kick"), 2);
        assert_eq!(c.classify("Piano Loop 120BPM", ""), 42);
        assert_eq!(c.classify("hatchet.wav", ""), 106);
        assert_eq!(c.classify("033.aif", "/kit/民族鼓"), 7);
        assert_eq!(c.classify("Open Hat.wav", ""), 5);
        assert_eq!(c.classify("Kick.mid", ""), 112);
        assert_eq!(c.classify("001.MIDI", "/set/chords"), 110);
        assert_eq!(c.classify("Untitled.midi", ""), 108);
        assert_eq!(c.classify("midi_chord.wav", ""), 27);
        assert_eq!(c.classify("Cave.ir.wav", ""), 114);
        assert_eq!(c.classify("Downlifter_001.aif", ""), 113);
        assert_eq!(category(43).parent, 105);
        assert_eq!(category(33).parent, 101);
        assert_eq!(category(114).parent, 107);
        // Folder stems: plural folder words still classify when the file name
        // carries no information; explicit file-name matches keep priority.
        assert_eq!(c.classify("Stick.wav", "D:////Packs////Percussions"), 7);
        assert_eq!(c.classify("BNYX_RIMS1.wav", "D:////Packs////BNYX_ RIMS"), 8);
        assert_eq!(c.classify("clap_02.wav", "D:////Packs////Percussions"), 3);
        assert_eq!(c.classify("x.wav", "D:////Samples////Misc"), 106);
        for c in CATEGORIES {
            assert_eq!(category(c.id).name, c.name);
            assert!(c.parent == 0 || category(c.parent).id == c.parent);
        }
    }
    #[test]
    fn cached_classification_matches_direct() {
        let rules = vec![
            Rule {
                pattern: "kick|底鼓".into(),
                category: 1,
                directory: false,
                keywords: true,
                enabled: true,
            },
            Rule {
                pattern: "loops".into(),
                category: 42,
                directory: true,
                keywords: true,
                enabled: true,
            },
            Rule {
                pattern: "ab".into(),
                category: 12,
                directory: false,
                keywords: false,
                enabled: true,
            },
            Rule {
                pattern: "chords".into(),
                category: 110,
                directory: true,
                keywords: true,
                enabled: true,
            },
        ];
        let c = Classifier::compile(&rules).unwrap();
        let cases = [
            ("Kick_01.wav", "D:////Packs////DrumsLoops"),
            ("snare_loops.wav", "D:////Packs////DrumsLoops"),
            ("808_Chords.mid", "D:////Packs////Chords"),
            ("x.wav", "D:////Packs////Percussions"),
            ("clap.wav", "D:////Packs////Percussions"),
            ("abc.wav", "D:////Packs////Misc"),
            ("Guitar_Chord_01.wav", "D:////Packs////Guitar"),
        ];
        let mut cache = FolderCache::default();
        for _ in 0..2 {
            for (name, folder) in cases {
                assert_eq!(
                    c.classify_cached(name, folder, &mut cache),
                    c.classify(name, folder),
                    "{name} @ {folder}"
                );
            }
        }
    }

    #[test]
    fn tempo_pitch() {
        assert_eq!(
            musical_hints("Club_125bpm_F#min.wav"),
            (Some(125.), Some("F#m".into()))
        );
        assert_eq!(
            musical_hints("test [Db] 96.5 BPM.wav"),
            (Some(96.5), Some("Db".into()))
        );
        assert_eq!(key_delta("Am", "C"), 0);
        assert_eq!(key_delta("G#", "A"), 1);
        assert_eq!(key_info("Bass"), None);
        assert_eq!(key_info("Csharp"), None);
        assert_eq!(key_info("B♭ Minor"), Some((10, true)));
        assert_eq!(key_info("F♯M"), Some((6, false)));
    }
}

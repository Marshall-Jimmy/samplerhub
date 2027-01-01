//! Compact, immutable rows cross the UI boundary by Arc. Audio blobs stay off this path.
use crate::catalog::{category, concepts};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    path::Path,
    sync::Arc,
};
pub type Row = Arc<Sample>;
pub type Rows = Arc<Vec<Row>>;
pub type Waves = Vec<(i64, Arc<[f32]>)>;
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Sample {
    pub id: i64,
    pub path: String,
    pub name: String,
    pub size: u64,
    pub modified: i64,
    pub created: i64,
    pub duration: f32,
    pub rate: u32,
    pub channels: u16,
    pub bitrate: u32,
    pub bpm: f32,
    pub key: String,
    pub category: i64,
    pub tags: String,
    pub favorite: bool,
    pub plays: u32,
    pub played: i64,
    pub midi: bool,
    pub broken: bool,
    pub rating: u8,
    pub notes: String,
    pub missing: bool,
    pub hash: String,
    /// Machine-generated tags (comma separated) kept apart from manual `tags`.
    #[serde(default)]
    pub auto_tags: String,
    /// Category filled in by the auto classifier (0 = none), plus its confidence.
    #[serde(default)]
    pub auto_category: i64,
    #[serde(default)]
    pub auto_confidence: f32,
    /// JSON map tag -> confidence for the auto tags.
    #[serde(default)]
    pub auto_scores: String,
    /// Non-zero when the engine has a below-threshold category suggestion.
    #[serde(default)]
    pub auto_suggested: i64,
    #[serde(default)]
    pub auto_suggested_confidence: f32,
    #[serde(skip)]
    pub(crate) search: String,
}
impl Sample {
    pub fn format(&self) -> &str {
        self.name.rsplit_once('.').map_or("", |(_, s)| s)
    }
    pub fn title(&self) -> &str {
        self.name.rsplit_once('.').map_or(&self.name, |(s, _)| s)
    }
    pub fn folder(&self) -> &str {
        self.path.rsplit_once(['/', '\\']).map_or("", |(s, _)| s)
    }
    pub fn labels(&self) -> impl Iterator<Item = &str> {
        self.tags
            .split([',', ';', '、', '，', '|'])
            .chain(self.auto_tags.split([',', ';', '、', '，', '|']))
            .map(str::trim)
            .filter(|s| !s.is_empty())
    }
    /// Confidence for an auto tag (0..1), parsed from the compact scores map.
    pub fn auto_confidence_for(&self, tag: &str) -> Option<f32> {
        let map: std::collections::BTreeMap<String, f32> =
            serde_json::from_str(&self.auto_scores).ok()?;
        map.get(tag).copied()
    }
    pub fn prepare(&mut self) {
        // One right-sized allocation and an ASCII fast path instead of
        // format!+to_lowercase (two allocations and a Unicode pass per row).
        let mut search = String::with_capacity(
            self.name.len() + self.tags.len() + self.notes.len() + self.auto_tags.len() + 3,
        );
        search.push_str(&self.name);
        search.push('\n');
        search.push_str(&self.tags);
        search.push('\n');
        search.push_str(&self.notes);
        search.push('\n');
        search.push_str(&self.auto_tags);
        if search.is_ascii() {
            search.make_ascii_lowercase();
        } else {
            search = search.to_lowercase();
        }
        self.search = search;
    }
    /// Matches the pre-folded name, tags or notes without allocating per row.
    pub fn matches_text(&self, lowercase: &str) -> bool {
        self.search.contains(lowercase)
    }
    pub fn matches_name(&self, lowercase: &str) -> bool {
        lowercase.is_empty()
            || self
                .search
                .split_once('\n')
                .map(|p| p.0)
                .unwrap_or(&self.name)
                .contains(lowercase)
    }
    pub fn seconds(&self) -> String {
        duration(self.duration)
    }
    pub fn tempo(&self) -> String {
        if self.bpm > 0.0 {
            format!("{:.0}", self.bpm)
        } else {
            "—".into()
        }
    }
    pub fn category_name(&self) -> &str {
        category(self.category).name
    }
    pub fn file(&self) -> &Path {
        Path::new(&self.path)
    }
}
pub fn duration(v: f32) -> String {
    let seconds = v.max(0.0).round() as u32;
    if seconds >= 3600 {
        format!(
            "{}:{:02}:{:02}",
            seconds / 3600,
            seconds / 60 % 60,
            seconds % 60
        )
    } else {
        format!("{}:{:02}", seconds / 60, seconds % 60)
    }
}
pub fn pretty_count(n: usize) -> String {
    let s = n.to_string();
    let mut out = String::new();
    for (i, c) in s.chars().enumerate() {
        if i != 0 && (s.len() - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(c);
    }
    out
}
#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq, Eq, Hash)]
pub enum Sort {
    #[default]
    Name,
    Duration,
    Bpm,
    Key,
    Rate,
    Plays,
    Played,
    Size,
    Favorite,
    Created,
    Rating,
    Manual,
}
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Filter {
    pub text: String,
    pub semantic: bool,
    pub favorite: bool,
    pub recent: bool,
    /// Show only rows whose category was filled by the local listening engine.
    #[serde(default)]
    pub auto: bool,
    pub midi: Option<bool>,
    pub duplicate: bool,
    pub broken: bool,
    pub missing: bool,
    pub category: i64,
    pub folder: String,
    pub playlist: i64,
    pub tag: String,
    pub tags_any: Vec<String>,
    pub categories: Vec<i64>,
    pub exclude_favorites: bool,
    pub exclude_broken: bool,
    pub rating: u8,
    pub bpm_min: u16,
    pub bpm_max: u16,
    pub key: String,
    pub exact_key: bool,
    pub duration_min: f32,
    pub duration_max: f32,
    pub rate: u32,
    pub channels: u16,
    pub extension: String,
    pub sort: Sort,
    pub desc: bool,
}
impl Filter {
    pub fn clear_facets(&mut self) {
        *self = Self {
            text: self.text.clone(),
            semantic: self.semantic,
            favorite: self.favorite,
            recent: self.recent,
            midi: self.midi,
            category: self.category,
            folder: self.folder.clone(),
            playlist: self.playlist,
            sort: self.sort,
            desc: self.desc,
            ..Default::default()
        };
    }
    pub fn has_facets(&self) -> bool {
        let mut f = self.clone();
        f.clear_facets();
        &f != self
    }
    pub fn matches(&self, row: &Sample, info: &Summary) -> bool {
        (!self.favorite || row.favorite)
            && (!self.exclude_favorites || !row.favorite)
            && (!self.auto || row.auto_category != 0)
            && (!self.exclude_broken || !row.broken)
            && (!self.recent || row.played > 0)
            && (self.midi.is_none_or(|m| m == row.midi))
            && (self.category == 0
                || self.category == row.category
                || self.category == category(row.category).parent)
            && (self.categories.is_empty()
                || self.categories.contains(&row.category)
                || self.categories.contains(&category(row.category).parent))
            && (self.folder.is_empty() || in_folder(&row.path, &self.folder))
            && (self.playlist == 0 || info.order.contains_key(&(self.playlist, row.id)))
            && (self.bpm_min == 0 || row.bpm >= self.bpm_min as f32)
            && (self.bpm_max == 0 || row.bpm > 0.0 && row.bpm <= self.bpm_max as f32)
            && (self.key.is_empty()
                || if self.exact_key {
                    row.key.eq_ignore_ascii_case(&self.key)
                } else {
                    row.key
                        .get(..self.key.len())
                        .is_some_and(|s| s.eq_ignore_ascii_case(&self.key))
                })
            && row.duration >= self.duration_min
            && (self.duration_max <= 0.0 || row.duration <= self.duration_max)
            && (self.rate == 0 || row.rate == self.rate)
            && (self.channels == 0 || row.channels == self.channels)
            && (self.extension.is_empty() || row.format().eq_ignore_ascii_case(&self.extension))
            && (self.tag.is_empty() || row.labels().any(|s| s.eq_ignore_ascii_case(&self.tag)))
            && (self.tags_any.is_empty()
                || row.labels().any(|label| {
                    self.tags_any
                        .iter()
                        .any(|tag| label.eq_ignore_ascii_case(tag))
                }))
            && row.rating >= self.rating
            && (!self.broken || row.broken)
            && (!self.missing || row.missing)
            && (!self.duplicate || info.duplicates.contains(&row.id))
    }
}
pub fn in_folder(path: &str, root: &str) -> bool {
    path.strip_prefix(root).is_some_and(|tail| {
        tail.is_empty() || root.ends_with(['/', '\\']) || tail.starts_with(['/', '\\'])
    })
}
#[derive(Clone, Debug, Default)]
pub struct List {
    pub id: i64,
    pub name: String,
    pub total: usize,
    pub smart: Option<Filter>,
}
#[derive(Clone, Debug, Default)]
pub struct Summary {
    pub revision: u64,
    pub size: u64,
    pub seconds: f64,
    pub favorites: usize,
    pub midi: usize,
    pub plays: u64,
    pub issues: usize,
    pub missing: usize,
    pub categories: HashMap<i64, usize>,
    pub folders: BTreeMap<String, usize>,
    pub tags: BTreeMap<String, usize>,
    pub formats: BTreeMap<String, usize>,
    pub tempos: [usize; 12],
    pub pitches: [usize; 12],
    pub duplicates: HashSet<i64>,
    pub lists: Vec<List>,
    pub order: HashMap<(i64, i64), usize>,
    pub roots: Vec<String>,
    pub removed: usize,
    pub tag_colors: BTreeMap<String, u32>,
}
impl Summary {
    pub fn count(&self, id: i64) -> usize {
        self.categories.get(&id).copied().unwrap_or(0)
    }
    pub fn summarize(&mut self, rows: &[Row]) {
        self.categories.reserve(128);
        let mut hashes = HashMap::new();
        for row in rows {
            self.size += row.size;
            self.seconds += row.duration as f64;
            self.favorites += row.favorite as usize;
            self.midi += row.midi as usize;
            self.plays += row.plays as u64;
            self.issues += row.broken as usize;
            self.missing += row.missing as usize;
            *self.categories.entry(row.category).or_default() += 1;
            let parent = category(row.category).parent;
            if parent != 0 {
                *self.categories.entry(parent).or_default() += 1;
            }
            let folder = row.folder();
            if let Some(n) = self.folders.get_mut(folder) {
                *n += 1;
            } else {
                self.folders.insert(folder.to_owned(), 1);
            }
            for tag in row.labels() {
                if let Some(n) = self.tags.get_mut(tag) {
                    *n += 1;
                } else {
                    self.tags.insert(tag.to_owned(), 1);
                }
            }
            *self
                .formats
                .entry(row.format().to_ascii_uppercase())
                .or_default() += 1;
            if row.bpm > 0.0 {
                self.tempos[((row.bpm as usize).saturating_sub(50) / 10).min(11)] += 1;
            }
            if let Some((k, _)) = crate::catalog::key_info(&row.key) {
                self.pitches[k as usize] += 1;
            }
            if !row.hash.is_empty()
                && let Some(prev) = hashes.insert(row.hash.as_str(), row.id)
            {
                self.duplicates.insert(prev);
                self.duplicates.insert(row.id);
            }
        }
        for n in self.tag_colors.keys() {
            if !self.tags.contains_key(n) {
                self.tags.insert(n.clone(), 0);
            }
        }
    }
}
#[derive(Default, Clone)]
pub struct Snapshot {
    pub rows: Rows,
    pub all: Rows,
    pub info: Arc<Summary>,
    pub scores: Arc<HashMap<i64, f32>>,
}
pub struct Index {
    pub all: Rows,
    pub info: Arc<Summary>,
    pub by_id: HashMap<i64, usize>,
    orders: lru::LruCache<(Sort, bool), Rows>,
}
impl Index {
    pub fn new(rows: Vec<Row>, mut info: Summary) -> Self {
        static GENERATION: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
        info.revision = GENERATION.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        info.summarize(&rows);
        let by_id = rows.iter().enumerate().map(|(i, r)| (r.id, i)).collect();
        Self {
            all: Arc::new(rows),
            by_id,
            info: Arc::new(info),
            orders: lru::LruCache::new(5.try_into().unwrap()),
        }
    }
    pub fn get(&self, id: i64) -> Option<&Row> {
        self.by_id.get(&id).map(|&i| &self.all[i])
    }
    pub fn patch(&mut self, edits: &[(i64, Option<bool>, Option<i64>)]) {
        let all = Arc::make_mut(&mut self.all);
        let info = Arc::make_mut(&mut self.info);
        for &(id, favorite, played) in edits {
            let Some(&at) = self.by_id.get(&id) else {
                continue;
            };
            let sample = Arc::make_mut(&mut all[at]);
            if let Some(v) = favorite
                && v != sample.favorite
            {
                if v {
                    info.favorites += 1;
                } else {
                    info.favorites = info.favorites.saturating_sub(1);
                }
                sample.favorite = v;
            }
            if let Some(t) = played {
                sample.played = t;
                if t > 0 {
                    sample.plays = sample.plays.saturating_add(1);
                    info.plays += 1;
                }
            }
        }
        self.orders.clear();
    }
    fn ordered(&mut self, sort: Sort, desc: bool) -> Rows {
        if sort == Sort::Name && !desc {
            return self.all.clone();
        }
        if let Some(rows) = self.orders.get(&(sort, desc)) {
            return rows.clone();
        }
        let mut out = self.all.as_ref().clone();
        out.sort_unstable_by(|a, b| {
            let cmp = match sort {
                Sort::Name | Sort::Manual => a.name.cmp(&b.name),
                Sort::Bpm => a.bpm.total_cmp(&b.bpm),
                Sort::Key => a.key.cmp(&b.key),
                Sort::Plays => a.plays.cmp(&b.plays),
                Sort::Rate => a.rate.cmp(&b.rate),
                Sort::Duration => a.duration.total_cmp(&b.duration),
                Sort::Played => a.played.cmp(&b.played),
                Sort::Size => a.size.cmp(&b.size),
                Sort::Created => a.created.cmp(&b.created),
                Sort::Rating => a.rating.cmp(&b.rating),
                Sort::Favorite => a.favorite.cmp(&b.favorite),
            };
            (if desc { cmp.reverse() } else { cmp })
                .then_with(|| a.name.cmp(&b.name))
                .then_with(|| a.id.cmp(&b.id))
        });
        let rows = Arc::new(out);
        self.orders.put((sort, desc), rows.clone());
        rows
    }
    pub fn snapshot(&self, rows: Rows) -> Snapshot {
        Snapshot {
            rows,
            all: self.all.clone(),
            info: self.info.clone(),
            ..Default::default()
        }
    }
    pub fn search(&mut self, f: &Filter) -> Snapshot {
        let sorted = self.ordered(f.sort, f.desc);
        if *f
            == (Filter {
                sort: f.sort,
                desc: f.desc,
                ..Default::default()
            })
        {
            return self.snapshot(sorted);
        }
        let text = f.text.trim().to_lowercase();
        let words: Vec<_> = text.split_whitespace().collect();
        let semantic = if f.semantic { concepts(&text) } else { vec![] };
        let mut out = Vec::new();
        let mut secondary = Vec::new();
        let mut scores = HashMap::new();
        for r in sorted.iter() {
            if !f.matches(r, &self.info) {
                continue;
            }
            if semantic.is_empty() {
                if !words.iter().all(|&s| r.search.contains(s)) {
                    continue;
                }
                if !text.is_empty()
                    && !r.search[..r.search.find('\n').unwrap_or(r.search.len())].contains(&text)
                {
                    secondary.push(r.clone());
                    continue;
                }
            } else {
                let aliases = category(r.category).aliases;
                let mut points = 0.0f32;
                for group in &semantic {
                    if group.iter().any(|word| r.search.contains(word)) {
                        points += 1.0;
                    } else if group
                        .iter()
                        .any(|word| aliases.split('|').any(|a| a == word))
                    {
                        points += 0.85;
                    }
                }
                if points == 0.0 {
                    continue;
                }
                let score = (points + if r.search.contains(&text) { 0.25 } else { 0.0 })
                    / (semantic.len() as f32 + 0.25);
                scores.insert(r.id, score);
            }
            out.push(r.clone());
        }
        out.extend(secondary);
        if !semantic.is_empty() {
            out.sort_by(|a, b| scores[&b.id].total_cmp(&scores[&a.id]));
        } else if f.sort == Sort::Manual && f.playlist != 0 {
            out.sort_by_key(|s| {
                self.info
                    .order
                    .get(&(f.playlist, s.id))
                    .copied()
                    .unwrap_or(usize::MAX)
            });
            if f.desc {
                out.reverse();
            }
        } else if f.duplicate && f.sort == Sort::Name {
            out.sort_by(|a, b| a.hash.cmp(&b.hash));
        }
        Snapshot {
            scores: Arc::new(scores),
            ..self.snapshot(Arc::new(out))
        }
    }
    pub fn scored(&self, hits: Vec<(i64, f32)>) -> Snapshot {
        let rows = hits
            .iter()
            .filter_map(|(id, _)| self.get(*id).cloned())
            .collect();
        Snapshot {
            scores: Arc::new(hits.into_iter().collect()),
            ..self.snapshot(Arc::new(rows))
        }
    }
}
/// Dense normalized matrices avoid per-candidate allocations or a fixed candidate cap.
#[derive(Default)]
pub struct Matrix {
    width: usize,
    ids: Vec<i64>,
    positions: HashMap<i64, usize>,
    rows: Vec<f32>,
}
impl Matrix {
    pub fn push(&mut self, id: i64, values: &[f32]) {
        if values.is_empty()
            || self.width != 0 && values.len() != self.width
            || self.positions.contains_key(&id)
        {
            return;
        }
        let norm = dot(values, values).sqrt();
        if norm <= 1e-15 || !norm.is_finite() {
            return;
        }
        self.width = values.len();
        self.positions.insert(id, self.ids.len());
        self.ids.push(id);
        self.rows.extend(values.iter().map(|v| v / norm));
    }
    /// Decode little-endian SQLite blobs directly into the contiguous search buffer.
    /// Reject malformed rows before publishing their offsets or changing the width.
    pub(crate) fn push_blob(&mut self, id: i64, blob: &[u8]) {
        let (values, tail) = blob.as_chunks::<4>();
        if !tail.is_empty()
            || values.is_empty()
            || values.len() > 16384
            || (self.width != 0 && self.width != values.len())
            || self.positions.contains_key(&id)
        {
            return;
        }
        let start = self.rows.len();
        self.rows
            .extend(values.iter().copied().map(f32::from_le_bytes));
        let row = &mut self.rows[start..];
        let norm = dot(row, row).sqrt();
        if norm <= 1e-15 || !norm.is_finite() {
            self.rows.truncate(start);
            return;
        }
        self.width = values.len();
        for v in row {
            *v /= norm;
        }
        self.positions.insert(id, self.ids.len());
        self.ids.push(id);
    }
    pub fn nearest(&self, id: i64, k: usize) -> Vec<(i64, f32)> {
        let Some(i) = self.positions.get(&id) else {
            return vec![];
        };
        let query = &self.rows[*i * self.width..(*i + 1) * self.width];
        self.search(query, Some(id), k)
    }
    pub fn search(&self, query: &[f32], exclude: Option<i64>, k: usize) -> Vec<(i64, f32)> {
        self.search_matching(query, k, |id| Some(id) != exclude)
    }
    pub fn search_matching(
        &self,
        query: &[f32],
        k: usize,
        keep: impl Fn(i64) -> bool,
    ) -> Vec<(i64, f32)> {
        if self.width == 0 || query.len() != self.width || k == 0 {
            return vec![];
        }
        let norm = dot(query, query).sqrt();
        if norm <= 1e-15 || !norm.is_finite() {
            return vec![];
        }
        let mut scores: Vec<_> = self
            .ids
            .iter()
            .zip(self.rows.chunks_exact(self.width))
            .filter(|&(&id, _)| keep(id))
            .map(|(&id, row)| (id, (dot(row, query) / norm).clamp(-1., 1.)))
            .collect();
        let cmp = |a: &(i64, f32), b: &(i64, f32)| b.1.total_cmp(&a.1).then_with(|| a.0.cmp(&b.0));
        if scores.len() > k {
            scores.select_nth_unstable_by(k, cmp);
            scores.truncate(k);
        }
        scores.sort_unstable_by(cmp);
        scores
    }
}
#[inline]
fn dot(a: &[f32], b: &[f32]) -> f32 {
    let mut lanes = [0f32; 8];
    let (ac, ar) = a.as_chunks::<8>();
    let (bc, br) = b.as_chunks::<8>();
    for (av, bv) in ac.iter().zip(bc) {
        for j in 0..8 {
            lanes[j] += av[j] * bv[j];
        }
    }
    lanes.iter().sum::<f32>() + ar.iter().zip(br).map(|(x, y)| x * y).sum::<f32>()
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn unaligned_blob_matches_matrix() {
        let mut m = Matrix::default();
        m.push_blob(1, &[0, 1, 2]);
        m.push_blob(2, &crate::store::bytes(&[f32::NAN, 0.]));
        m.push_blob(3, &crate::store::bytes(&[1., 0., 2.]));
        let mut b = vec![7];
        b.extend(crate::store::bytes(&[2., 0., 4.]));
        m.push_blob(4, &b[1..]);
        m.push_blob(4, &b[1..]);
        assert_eq!(m.ids, vec![3, 4]);
        assert_eq!(m.nearest(3, 2)[0].0, 4);
    }
    #[test]
    fn exact_full_library() {
        let mut m = Matrix::default();
        m.push(1, &[0., 1., 0.]);
        for id in 2..=25000 {
            m.push(id, &[1., 0., 0.]);
        }
        m.push(25001, &[0., 2., 0.]);
        m.push(25002, &[f32::NAN, 2., 1.]);
        assert_eq!(m.nearest(1, 2), vec![(25001, 1.), (2, 0.)]);
    }
    #[test]
    fn folder_boundaries() {
        assert!(in_folder("/a/b/c", "/a/b"));
        assert!(!in_folder("/a/bc", "/a/b"));
    }
}

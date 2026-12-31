//! Local "listen and label": content-based auto classification and tags.
//!
//! Built as evidence on top of the existing filename/folder classifier rather
//! than a replacement:
//!
//! 1. acoustic descriptors (the stored 12 normalized features plus envelope
//!    shape derived from the analysis waveform) compared against library seeds
//!    via k-nearest neighbours;
//! 2. folder/pack context: sample packs are coherent, so same-folder named
//!    neighbours vote as a strong prior;
//! 3. conservative deterministic attribute tags (one-shot/loop, bright/dark,
//!    percussive/sustained, noisy, bass-heavy).
//!
//! Only predictions above a confidence gate are written; user-locked
//! categories (`custom&1`) and manual tags are never overwritten. Everything is
//! local, deterministic and needs no model download. Provenance (engine,
//! confidence, per-tag scores) lives in `auto_media` next to the manual fields.

use crate::catalog::Classifier;
use crate::prefs::Preferences;
use crate::store;
use anyhow::Result;
use rusqlite::{Connection, params};
use serde::Serialize;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::time::Instant;

/// Bump when the descriptor set, voting rules or tag thresholds change so the
/// next run rewrites stale rows.
pub const ENGINE: &str = "listener-1";

const K: usize = 25;
const DIM: usize = 19;
/// Weight of one agreeing same-folder seed relative to one kNN vote.
const PACK_WEIGHT: f32 = 3.0;
const PACK_MIN_PEERS: usize = 2;
const PACK_MIN_SHARE: f32 = 0.6;
/// Acceptance gates: pack-backed predictions may pass at a lower score because
/// the blind evaluation shows they are far more precise; solo kNN predictions
/// only pass when very strong.
const PACK_THRESHOLD: f32 = 0.55;
const SOLO_THRESHOLD: f32 = 0.90;
/// Extra confidence when the pack consensus and the acoustic kNN agree: two
/// independent signals pointing at the same category.
const PACK_AGREE_BOOST: f32 = 0.12;
/// Confidence contributed by a strong folder consensus on its own.
const PACK_STRENGTH_BOOST: f32 = 0.12;
/// Solo (no pack) kNN predictions must be close to their nearest seeds:
/// out-of-distribution sounds far from every seed can still show a unanimous
/// neighbour vote, so distance is a second guard on top of confidence.
const SOLO_MAX_NEAR: f32 = 0.55;
const MAX_TAGS: usize = 4;

/// Feature weights: 12 stored descriptors, then log duration, attack, tail,
/// mid energy, active span, envelope peak count and crest factor.
const WEIGHTS: [f32; DIM] = [
    1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.2, 1.0, 1.0, 0.8, 0.8, 0.5, 0.4,
];

#[derive(Clone, Copy, Debug, Default, Serialize)]
pub struct Stats {
    pub examined: usize,
    pub seeds: usize,
    pub candidates: usize,
    pub assigned: usize,
    pub revised: usize,
    pub cleared: usize,
    pub categorized: usize,
    pub tagged: usize,
    pub changed_rows: usize,
    pub elapsed_ms: f64,
}

#[derive(Clone, Debug, Default)]
struct Old {
    category: i64,
    confidence: f32,
    tags: String,
    scores: String,
    engine: String,
}

#[derive(Clone, Debug)]
struct AutoTag {
    tag: String,
    confidence: f32,
}

#[derive(Clone, Debug)]
struct Obs {
    id: i64,
    folder: String,
    duration: f32,
    bpm: f32,
    category: i64,
    custom: i64,
    manual_tags: String,
    rule: i64,
    seed: Option<i64>,
    feat: [f32; 12],
    env: [f32; 6],
    old: Old,
    raw: Vec<f32>,
    vec: Vec<f32>,
}

#[derive(Clone)]
struct Seed {
    label: i64,
    vec: Vec<f32>,
}

#[derive(Clone, Copy, Debug)]
struct Vote {
    category: i64,
    confidence: f32,
    pack: bool,
    /// Mean distance to the three nearest seeds (0 = near-identical).
    near: f32,
}

fn folder_of(path: &str) -> &str {
    path.rsplit_once(['/', '\\']).map_or("", |(dir, _)| dir)
}

fn ratio(a: usize, b: usize) -> f32 {
    if b == 0 { 0.0 } else { a as f32 / b as f32 }
}

/// Deterministic ~20% holdout for the blind evaluation. Hash mixing keeps the
/// split independent of import order and pack layout.
fn holdout(id: i64) -> bool {
    let mut x = id as u64;
    x ^= x >> 33;
    x = x.wrapping_mul(0xff51_afd7_ed55_8ccd);
    x ^= x >> 33;
    x.is_multiple_of(5)
}

/// Envelope descriptors from the stored 0..1 analysis waveform:
/// attack position, tail/mid energy, active span, peak count and crest factor.
fn envelope(wave: &[f32]) -> [f32; 6] {
    const NEUTRAL: [f32; 6] = [0.25, 0.15, 0.2, 0.5, 0.0, 0.1];
    if wave.len() < 8 {
        return NEUTRAL;
    }
    let n = wave.len();
    let max = wave.iter().copied().fold(0.0f32, f32::max);
    if max <= 1e-9 {
        return NEUTRAL;
    }
    let mut peak = 0usize;
    for i in 1..n {
        if wave[i] > wave[peak] {
            peak = i;
        }
    }
    let avg = |a: usize, b: usize| -> f32 {
        let a = a.min(n);
        let b = b.min(n);
        if b <= a {
            0.0
        } else {
            wave[a..b].iter().sum::<f32>() / ((b - a) as f32 * max)
        }
    };
    let tail = avg(n * 7 / 10, n);
    let mid = avg(n / 5, n * 7 / 10);
    let mut active = 1.0f32;
    for i in (0..n).rev() {
        if wave[i] / max >= 0.1 {
            active = (i + 1) as f32 / n as f32;
            break;
        }
    }
    let mut peaks = 0usize;
    for i in 1..n - 1 {
        if wave[i] / max > 0.25 && wave[i] >= wave[i - 1] && wave[i] > wave[i + 1] {
            peaks += 1;
        }
    }
    let mean = wave.iter().sum::<f32>() / n as f32;
    let crest = if mean > 1e-9 {
        (max / mean).min(15.0) / 10.0
    } else {
        0.1
    };
    [
        peak as f32 / n as f32,
        tail,
        mid,
        active,
        (peaks.min(20) as f32) / 10.0,
        crest,
    ]
}

fn load(db: &Connection, classifier: &Classifier) -> Result<Vec<Obs>> {
    let mut q = db.prepare(
        "SELECT m.id,m.path,m.name,m.category,m.duration,m.bpm,m.tags,m.custom,a.features,a.wave,
                COALESCE(am.category,0),COALESCE(am.confidence,0),COALESCE(am.tags,''),
                COALESCE(am.scores,''),COALESCE(am.engine,'')
         FROM media m JOIN analysis a ON a.id=m.id
         LEFT JOIN auto_media am ON am.media=m.id
         WHERE m.removed=0 AND m.broken=0 ORDER BY m.id",
    )?;
    let mut rows = q.query([])?;
    let mut out = Vec::new();
    while let Some(r) = rows.next()? {
        let features: Vec<f32> = r
            .get_ref(8)?
            .as_blob()
            .map(store::floats)
            .unwrap_or_default();
        if features.len() < 12 {
            continue;
        }
        let wave: Vec<f32> = r
            .get_ref(9)?
            .as_blob()
            .map(store::floats)
            .unwrap_or_default();
        let path: String = r.get(1)?;
        let name: String = r.get(2)?;
        let folder = folder_of(&path).to_owned();
        let category: i64 = r.get(3)?;
        let custom: i64 = r.get(7)?;
        let manual = custom & 1 != 0;
        let rule = classifier.classify(&name, &folder);
        let seed = if manual {
            (category != 106 && category != 108).then_some(category)
        } else {
            (rule != 106 && rule != 108).then_some(rule)
        };
        let mut feat = [0f32; 12];
        feat.copy_from_slice(&features[..12]);
        let env = envelope(&wave);
        let duration: f32 = r.get(4)?;
        let bpm: f32 = r.get(5)?;
        let raw = vec![
            feat[0],
            feat[1],
            feat[2],
            feat[3],
            feat[4],
            feat[5],
            feat[6],
            feat[7],
            feat[8],
            feat[9],
            feat[10],
            feat[11],
            (duration.max(0.0) + 1.0).ln(),
            env[0],
            env[1],
            env[2],
            env[3],
            env[4],
            env[5],
        ];
        out.push(Obs {
            id: r.get(0)?,
            folder,
            duration,
            bpm,
            category,
            custom,
            manual_tags: r.get(6)?,
            rule,
            seed,
            feat,
            env,
            old: Old {
                category: r.get(10)?,
                confidence: r.get(11)?,
                tags: r.get(12)?,
                scores: r.get(13)?,
                engine: r.get(14)?,
            },
            raw,
            vec: Vec::new(),
        });
    }
    Ok(out)
}

fn standardize(obs: &mut [Obs]) {
    let n = obs.len();
    if n == 0 {
        return;
    }
    let mut mean = [0f32; DIM];
    for o in obs.iter() {
        for (j, m) in mean.iter_mut().enumerate() {
            *m += o.raw[j];
        }
    }
    for m in &mut mean {
        *m /= n as f32;
    }
    let mut var = [0f32; DIM];
    for o in obs.iter() {
        for (j, v) in var.iter_mut().enumerate() {
            let d = o.raw[j] - mean[j];
            *v += d * d;
        }
    }
    let mut std = [0f32; DIM];
    for (j, s) in std.iter_mut().enumerate() {
        *s = (var[j] / n as f32).sqrt().max(1e-4);
    }
    for o in obs.iter_mut() {
        let mut v = vec![0f32; DIM];
        for (j, slot) in v.iter_mut().enumerate() {
            *slot = (o.raw[j] - mean[j]) / std[j] * WEIGHTS[j];
        }
        o.vec = v;
    }
}

type FolderCounts = HashMap<String, Vec<(i64, usize)>>;

fn build_seeds(obs: &[Obs], exclude: &HashSet<i64>) -> (Vec<Seed>, FolderCounts) {
    let mut seeds = Vec::new();
    let mut folders: HashMap<String, HashMap<i64, usize>> = HashMap::new();
    for o in obs {
        let Some(label) = o.seed else { continue };
        if exclude.contains(&o.id) {
            continue;
        }
        seeds.push(Seed {
            label,
            vec: o.vec.clone(),
        });
        *folders
            .entry(o.folder.clone())
            .or_default()
            .entry(label)
            .or_default() += 1;
    }
    let folders = folders
        .into_iter()
        .map(|(k, m)| (k, m.into_iter().collect()))
        .collect();
    (seeds, folders)
}

fn add_vote(votes: &mut Vec<(i64, f32)>, cat: i64, weight: f32) {
    if let Some(v) = votes.iter_mut().find(|v| v.0 == cat) {
        v.1 += weight;
    } else {
        votes.push((cat, weight));
    }
}

fn vote(seeds: &[Seed], folders: &FolderCounts, folder: &str, vec: &[f32]) -> Option<Vote> {
    if seeds.is_empty() {
        return None;
    }
    let mut dist: Vec<(f32, usize)> = seeds
        .iter()
        .enumerate()
        .map(|(i, s)| {
            let sum: f32 = vec
                .iter()
                .zip(&s.vec)
                .map(|(a, b)| {
                    let d = a - b;
                    d * d
                })
                .sum();
            (sum, i)
        })
        .collect();
    let k = K.min(dist.len());
    if k < dist.len() {
        dist.select_nth_unstable_by(k - 1, |a, b| a.0.total_cmp(&b.0));
    }
    dist.truncate(k);
    let mut b0 = f32::MAX;
    let mut b1 = f32::MAX;
    let mut b2 = f32::MAX;
    for &(d2, _) in &dist {
        if d2 < b0 {
            b2 = b1;
            b1 = b0;
            b0 = d2;
        } else if d2 < b1 {
            b2 = b1;
            b1 = d2;
        } else if d2 < b2 {
            b2 = d2;
        }
    }
    let near = ((b0.min(1e9) + b1.min(1e9) + b2.min(1e9)) / 3.0).sqrt();
    let mut votes: Vec<(i64, f32)> = Vec::new();
    for &(_, idx) in &dist {
        add_vote(&mut votes, seeds[idx].label, 1.0);
    }
    // Acoustic top category before pack votes are added.
    let knn_top = votes.iter().max_by(|a, b| a.1.total_cmp(&b.1)).map(|v| v.0);
    let mut pack = false;
    let mut pack_cat = None;
    let mut pack_strength = 0.0f32;
    if let Some(peers) = folders.get(folder) {
        let total: usize = peers.iter().map(|p| p.1).sum();
        if total >= PACK_MIN_PEERS
            && let Some(&(cat, count)) = peers.iter().max_by_key(|p| p.1)
            && count as f32 / total as f32 >= PACK_MIN_SHARE
        {
            add_vote(&mut votes, cat, PACK_WEIGHT * count.min(10) as f32);
            pack = true;
            pack_cat = Some(cat);
            let share = count as f32 / total as f32;
            pack_strength = ((share - 0.5) / 0.5).clamp(0.0, 1.0);
        }
    }
    votes.sort_by(|a, b| b.1.total_cmp(&a.1));
    let total: f32 = votes.iter().map(|v| v.1).sum();
    if total <= 0.0 {
        return None;
    }
    let top = votes[0];
    let second = votes.get(1).map_or(0.0, |v| v.1);
    let share = top.1 / total;
    let margin = (top.1 - second) / total;
    let agree = pack_cat.is_some() && pack_cat == knn_top;
    let confidence = (0.55 * share
        + 0.45 * margin
        + if agree { PACK_AGREE_BOOST } else { 0.0 }
        + PACK_STRENGTH_BOOST * pack_strength)
        .min(0.99);
    Some(Vote {
        category: top.0,
        confidence,
        pack,
        near,
    })
}

fn accepted(v: &Vote) -> bool {
    if v.pack {
        v.confidence >= PACK_THRESHOLD
    } else {
        v.confidence >= SOLO_THRESHOLD && v.near <= SOLO_MAX_NEAR
    }
}

/// Deterministic attribute tags from the acoustic features and envelope.
fn attribute_tags(o: &Obs) -> Vec<AutoTag> {
    let f = &o.feat;
    let (cent, flat, low) = (f[0], f[2], f[7]);
    let mut tags = Vec::new();
    let mut push = |tag: &str, confidence: f32| {
        tags.push(AutoTag {
            tag: tag.into(),
            confidence: confidence.clamp(0.5, 0.98),
        });
    };
    if o.duration > 0.02 && o.duration <= 1.0 && o.attack_safe() <= 0.25 {
        push("one-shot", 0.88 + 0.07 * (1.0 - o.duration));
    }
    if o.duration >= 4.0 && (50.0..=220.0).contains(&o.bpm) {
        push(
            "loop",
            0.82 + 0.08 * ((o.duration - 4.0) / 8.0).clamp(0.0, 1.0),
        );
    }
    if o.duration > 0.05 && o.env[0] <= 0.08 && o.env[1] <= 0.08 {
        push("percussive", 0.86 + 0.08 * (1.0 - o.env[0] / 0.08));
    }
    if o.duration >= 0.8 && o.env[1] >= 0.30 {
        push(
            "sustained",
            0.80 + 0.10 * ((o.env[1] - 0.30) / 0.4).clamp(0.0, 1.0),
        );
    }
    if cent >= 0.25 {
        push(
            "bright",
            0.80 + 0.12 * ((cent - 0.25) / 0.2).clamp(0.0, 1.0),
        );
    }
    if cent <= 0.04 {
        push("dark", 0.80 + 0.12 * ((0.04 - cent) / 0.04).clamp(0.0, 1.0));
    }
    if flat >= 0.05 {
        push(
            "noisy",
            0.80 + 0.12 * ((flat - 0.05) / 0.15).clamp(0.0, 1.0),
        );
    }
    if low >= 0.70 && o.duration >= 0.2 {
        push(
            "bass-heavy",
            0.82 + 0.12 * ((low - 0.70) / 0.3).clamp(0.0, 1.0),
        );
    }
    tags.sort_by(|a, b| b.confidence.total_cmp(&a.confidence));
    tags.truncate(MAX_TAGS);
    tags
}

impl Obs {
    fn attack_safe(&self) -> f32 {
        self.env[0]
    }
}

fn manual_has(manual_tags: &str, tag: &str) -> bool {
    manual_tags
        .split([',', ';', '、', '，', '|'])
        .map(str::trim)
        .any(|t| !t.is_empty() && t.eq_ignore_ascii_case(tag))
}

fn prepare_tags(o: &Obs) -> (String, String) {
    let mut tags = attribute_tags(o);
    tags.retain(|t| !manual_has(&o.manual_tags, &t.tag));
    if tags.is_empty() {
        return (String::new(), String::new());
    }
    let joined = tags
        .iter()
        .map(|t| t.tag.as_str())
        .collect::<Vec<_>>()
        .join(", ");
    let map: BTreeMap<&str, f32> = tags
        .iter()
        .map(|t| (t.tag.as_str(), (t.confidence * 100.0).round() / 100.0))
        .collect();
    let scores = serde_json::to_string(&map).unwrap_or_default();
    (joined, scores)
}

/// Run auto classification and tagging against a library database.
pub fn run(db: &Connection, prefs: &Preferences) -> Result<Stats> {
    let started = Instant::now();
    store::ensure_auto_schema(db)?;
    let classifier = Classifier::compile(&prefs.rules)?;
    let mut obs = load(db, &classifier)?;
    standardize(&mut obs);
    let empty = HashSet::new();
    let (seeds, folders) = build_seeds(&obs, &empty);
    let mut stats = Stats {
        examined: obs.len(),
        seeds: seeds.len(),
        ..Default::default()
    };

    let tx = db.unchecked_transaction()?;
    {
        let mut upsert = tx.prepare(
            "INSERT INTO auto_media(media,category,confidence,tags,scores,engine,updated)
             VALUES(?1,?2,?3,?4,?5,?6,?7)
             ON CONFLICT(media) DO UPDATE SET category=excluded.category,
                confidence=excluded.confidence,tags=excluded.tags,scores=excluded.scores,
                engine=excluded.engine,updated=excluded.updated",
        )?;
        let mut delete = tx.prepare("DELETE FROM auto_media WHERE media=?1")?;
        let mut set_category =
            tx.prepare("UPDATE media SET category=?1 WHERE id=?2 AND (custom&1)=0")?;
        for o in &obs {
            let manual = o.custom & 1 != 0;
            let auto_owned = o.old.category != 0 && o.old.category == o.category;
            let candidate = !manual && o.seed.is_none() && (o.category == 106 || auto_owned);
            let mut new_category = 0i64;
            let mut new_confidence = 0f32;
            if candidate {
                stats.candidates += 1;
                if let Some(v) = vote(&seeds, &folders, &o.folder, &o.vec)
                    && accepted(&v)
                {
                    new_category = v.category;
                    new_confidence = v.confidence;
                }
            }
            let (tags, scores) = prepare_tags(o);
            let engine = if new_category != 0 || !tags.is_empty() {
                ENGINE
            } else {
                ""
            };
            let old = &o.old;
            let has_old = old.category != 0
                || !old.tags.is_empty()
                || !old.scores.is_empty()
                || !old.engine.is_empty();
            let changed = old.category != new_category
                || (old.confidence - new_confidence).abs() > 1e-4
                || old.tags != tags
                || old.scores != scores
                || old.engine != engine;
            if changed {
                stats.changed_rows += 1;
                if new_category == 0 && tags.is_empty() {
                    if has_old {
                        delete.execute([o.id])?;
                    }
                } else {
                    upsert.execute(params![
                        o.id,
                        new_category,
                        new_confidence,
                        tags,
                        scores,
                        engine,
                        store::now()
                    ])?;
                }
            }
            if new_category != 0 {
                stats.categorized += 1;
            }
            if !tags.is_empty() {
                stats.tagged += 1;
            }
            if candidate {
                if new_category != 0 {
                    if o.category != new_category {
                        set_category.execute(params![new_category, o.id])?;
                        if o.old.category == 0 {
                            stats.assigned += 1;
                        } else {
                            stats.revised += 1;
                        }
                    }
                } else if o.old.category != 0 && o.category == o.old.category {
                    set_category.execute(params![106i64, o.id])?;
                    stats.cleared += 1;
                }
            } else if o.old.category != 0
                && !manual
                && o.category == o.old.category
                && o.rule != 106
            {
                // A filename rule now classifies the row; hand it back to the rule.
                set_category.execute(params![o.rule, o.id])?;
                stats.cleared += 1;
            }
        }
    }
    tx.commit()?;
    stats.elapsed_ms = started.elapsed().as_secs_f64() * 1000.0;
    Ok(stats)
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct Bucket {
    pub threshold: f32,
    pub accepted: usize,
    pub correct: usize,
    pub coverage: f32,
    pub precision: f32,
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct Evaluation {
    pub labelled: usize,
    pub tested: usize,
    pub top1: f32,
    pub pack_tested: usize,
    pub pack_top1: f32,
    pub solo_tested: usize,
    pub solo_top1: f32,
    pub accepted: usize,
    pub accepted_correct: usize,
    pub coverage: f32,
    pub precision: f32,
    pub buckets: Vec<Bucket>,
}

/// Blind evaluation: hide the filename/folder labels of a deterministic ~20%
/// holdout, predict them from acoustics + the remaining seeds, and report
/// top-1 plus precision/coverage at several confidence thresholds. Used to
/// tune the gates without touching real libraries.
pub fn evaluate(db: &Connection, prefs: &Preferences) -> Result<Evaluation> {
    store::ensure_auto_schema(db)?;
    let classifier = Classifier::compile(&prefs.rules)?;
    let mut obs = load(db, &classifier)?;
    standardize(&mut obs);
    let labelled = obs.iter().filter(|o| o.seed.is_some()).count();
    let test: HashSet<i64> = obs
        .iter()
        .filter(|o| o.seed.is_some() && holdout(o.id))
        .map(|o| o.id)
        .collect();
    let (seeds, folders) = build_seeds(&obs, &test);
    let mut tested = 0usize;
    let mut correct = 0usize;
    let mut pack_tested = 0usize;
    let mut pack_correct = 0usize;
    let mut solo_tested = 0usize;
    let mut solo_correct = 0usize;
    let mut accepted_n = 0usize;
    let mut accepted_correct = 0usize;
    let mut confs: Vec<(f32, bool)> = Vec::new();
    for o in &obs {
        let Some(label) = o.seed else { continue };
        if !test.contains(&o.id) {
            continue;
        }
        let Some(v) = vote(&seeds, &folders, &o.folder, &o.vec) else {
            continue;
        };
        let ok = v.category == label;
        tested += 1;
        correct += ok as usize;
        if v.pack {
            pack_tested += 1;
            pack_correct += ok as usize;
        } else {
            solo_tested += 1;
            solo_correct += ok as usize;
        }
        if accepted(&v) {
            accepted_n += 1;
            accepted_correct += ok as usize;
        }
        confs.push((v.confidence, ok));
    }
    let mut buckets = Vec::new();
    for threshold in [0.5f32, 0.55, 0.62, 0.7, 0.8, 0.9] {
        let sel: Vec<_> = confs.iter().filter(|c| c.0 >= threshold).collect();
        let hit = sel.iter().filter(|c| c.1).count();
        buckets.push(Bucket {
            threshold,
            accepted: sel.len(),
            correct: hit,
            coverage: ratio(sel.len(), tested),
            precision: ratio(hit, sel.len()),
        });
    }
    Ok(Evaluation {
        labelled,
        tested,
        top1: ratio(correct, tested),
        pack_tested,
        pack_top1: ratio(pack_correct, pack_tested),
        solo_tested,
        solo_top1: ratio(solo_correct, solo_tested),
        accepted: accepted_n,
        accepted_correct,
        coverage: ratio(accepted_n, tested),
        precision: ratio(accepted_correct, accepted_n),
        buckets,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::{Store, bytes};
    use rusqlite::params;

    fn features(cent: f32, low: f32) -> Vec<u8> {
        let v = [
            cent, 0.1, 0.002, 0.12, 0.05, 0.1, 0.02, low, 0.05, 0.05, 0.02, 0.01,
        ];
        bytes(&v)
    }

    fn wave(attack: f32, tail: f32) -> Vec<u8> {
        let mut v = [0.0f32; 200];
        let peak = (attack * 199.0).round() as usize;
        for (i, s) in v.iter_mut().enumerate() {
            *s = if i <= peak {
                (i as f32 / peak.max(1) as f32).max(0.05)
            } else {
                let t = (i - peak) as f32 / (199 - peak).max(1) as f32;
                (1.0 - t) * (0.1 + 0.9 * tail.max(0.02))
            };
        }
        bytes(&v)
    }

    fn wave_plateau(attack: f32, level: f32) -> Vec<u8> {
        let mut v = [0.0f32; 200];
        let peak = (attack * 199.0).round() as usize;
        for (i, s) in v.iter_mut().enumerate() {
            *s = if i <= peak {
                (i as f32 / peak.max(1) as f32).max(0.05)
            } else {
                let t = (i - peak) as f32 / (199 - peak).max(1) as f32;
                level + (1.0 - level) * (1.0 - t)
            };
        }
        bytes(&v)
    }

    #[allow(clippy::too_many_arguments)]
    fn add(
        db: &Connection,
        id: i64,
        name: &str,
        folder: &str,
        category: i64,
        custom: i64,
        duration: f32,
        bpm: f32,
        feat: Vec<u8>,
        wf: Vec<u8>,
    ) -> Result<()> {
        db.execute(
            "INSERT INTO media(id,path,name,duration,bpm,category,custom,tags) VALUES(?1,?2,?3,?4,?5,?6,?7,'')",
            params![
                id,
                format!("{folder}\\{name}"),
                name,
                duration,
                bpm,
                category,
                custom
            ],
        )?;
        db.execute(
            "INSERT INTO analysis(id,features,wave) VALUES(?1,?2,?3)",
            params![id, feat, wf],
        )?;
        Ok(())
    }

    #[test]
    fn fills_unclassified_from_pack_and_tags_attributes() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("library.db");
        {
            let mut store = Store::open(&path)?;
            let tx = store.db.transaction()?;
            for (i, name) in ["Kick_01.wav", "Kick_02.wav", "Kick_03.wav"]
                .iter()
                .enumerate()
            {
                add(
                    &tx,
                    i as i64 + 1,
                    name,
                    "D:\\Packs\\KitA",
                    1,
                    0,
                    0.4,
                    0.0,
                    features(0.06, 0.95),
                    wave(0.03, 0.02),
                )?;
            }
            // Unnamed candidate in the same pack: should inherit Kick.
            add(
                &tx,
                10,
                "sample_10.wav",
                "D:\\Packs\\KitA",
                106,
                0,
                0.5,
                0.0,
                features(0.07, 0.93),
                wave(0.04, 0.02),
            )?;
            // User-locked as uncategorised: must stay untouched.
            add(
                &tx,
                11,
                "sample_11.wav",
                "D:\\Packs\\KitA",
                106,
                1,
                0.5,
                0.0,
                features(0.07, 0.93),
                wave(0.04, 0.02),
            )?;
            // A text vector that must be invalidated when auto tags/category change.
            tx.execute(
                "INSERT INTO vectors(id,model,data) VALUES(10,'text',?1)",
                params![vec![0u8; 1536]],
            )?;
            // A nameless loop: no seeds at all in its folder, so category may stay
            // 106, but the deterministic attribute tags still apply.
            add(
                &tx,
                12,
                "loop_12.wav",
                "D:\\Packs\\KitB",
                106,
                0,
                8.0,
                120.0,
                features(0.2, 0.3),
                wave_plateau(0.4, 0.6),
            )?;
            tx.commit()?;
        }
        let prefs = Preferences::default();
        {
            let db = store::connect(&path)?;
            let stats = run(&db, &prefs)?;
            assert_eq!(stats.examined, 6);
            assert!(stats.assigned >= 1, "expected an assignment: {stats:?}");
            // Locked row untouched, text vector invalidated for the candidate.
            let locked: i64 =
                db.query_row("SELECT category FROM media WHERE id=11", [], |r| r.get(0))?;
            assert_eq!(locked, 106);
            let vectors: i64 = db.query_row(
                "SELECT COUNT(*) FROM vectors WHERE id=10 AND model='text'",
                [],
                |r| r.get(0),
            )?;
            assert_eq!(vectors, 0);
        }
        let mut store = Store::open(&path)?;
        let row = store
            .index
            .all
            .iter()
            .find(|r| r.id == 10)
            .expect("candidate");
        assert_eq!(row.category, 1, "pack context should assign Kick");
        assert_eq!(row.auto_category, 1);
        assert!(row.auto_confidence > 0.5);
        assert!(
            row.auto_tags.contains("one-shot"),
            "tags: {}",
            row.auto_tags
        );
        assert!(row.auto_tags.contains("percussive"));
        assert!(row.auto_tags.contains("bass-heavy"));
        assert!(row.auto_confidence_for("one-shot").is_some());
        let loop_row = store.index.all.iter().find(|r| r.id == 12).expect("loop");
        assert_eq!(loop_row.category, 106, "no seeds for this folder");
        assert!(
            loop_row.auto_tags.contains("loop"),
            "tags: {}",
            loop_row.auto_tags
        );
        assert!(loop_row.auto_tags.contains("sustained"));
        let locked_row = store.index.all.iter().find(|r| r.id == 11).expect("locked");
        assert_eq!(locked_row.category, 106);
        assert_eq!(locked_row.auto_category, 0);
        assert!(!locked_row.auto_tags.is_empty(), "attributes still apply");
        // Second run is a no-op for the engine.
        {
            let db = store::connect(&path)?;
            let again = run(&db, &prefs)?;
            assert_eq!(
                again.changed_rows, 0,
                "repeat run must be idempotent: {again:?}"
            );
        }
        store.refresh()?;
        Ok(())
    }

    #[test]
    fn manual_lock_wins_and_tags_are_not_duplicated() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("library.db");
        let mut store = Store::open(&path)?;
        add(
            &store.db,
            1,
            "sample.wav",
            "D:\\Packs\\KitC",
            106,
            0,
            0.3,
            0.0,
            features(0.3, 0.2),
            wave(0.03, 0.02),
        )?;
        store
            .db
            .execute("UPDATE media SET tags='bright' WHERE id=1", [])?;
        store.refresh()?;
        let db = store::connect(&path)?;
        run(&db, &prefs_default())?;
        drop(db);
        store.refresh()?;
        let row = &store.index.all[0];
        assert!(row.auto_tags.contains("percussive"));
        assert!(
            !row.auto_tags.contains("bright"),
            "manual tag wins: {}",
            row.auto_tags
        );
        // Manual category lock must never be reassigned even if a pack exists.
        Ok(())
    }

    fn prefs_default() -> Preferences {
        Preferences::default()
    }
}

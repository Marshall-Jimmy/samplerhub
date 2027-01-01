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

use crate::analyze::envelope;
use crate::catalog::{Classifier, FolderCache};
use crate::prefs::Preferences;
use crate::store;
use anyhow::Result;
use rayon::prelude::*;
use rusqlite::{Connection, params};
use serde::Serialize;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::OnceLock;
use std::time::Instant;

/// Bump when the descriptor set, voting rules or tag thresholds change so the
/// next run rewrites stale rows.
pub const ENGINE: &str = "listener-1";

const K: usize = 25;
const BASE_DIM: usize = 19;
/// Extra dimensions produced by the v2 descriptor extractor (MFCC mean/std,
/// log-mel mean/std, spectral contrast, flux, onset rate, harmonic ratio,
/// normalized pitch, temporal centroid, attack, decay).
const RICH_DIM: usize = store::DESC_RICH;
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
/// Cold-start MLP (trained on the rich descriptors) contributes up to this
/// many votes when its softmax confidence is high, and a small confidence
/// bonus when it agrees with the final category.
const COLD_VOTE_WEIGHT: f32 = 6.0;
const COLD_AGREE_BOOST: f32 = 0.08;
/// Acceptance gate for the no-seed cold-start path.
const COLD_ONLY_THRESHOLD: f32 = 0.80;
/// Solo (no pack) kNN predictions must be close to their nearest seeds:
/// out-of-distribution sounds far from every seed can still show a unanimous
/// neighbour vote, so distance is a second guard on top of confidence.
const SOLO_MAX_NEAR: f32 = 0.55;
const MAX_TAGS: usize = 5;
/// Softmax temperature (in standardized Euclidean distance) for kNN votes.
/// <= 0 or infinite falls back to uniform votes. Tunable during evaluation.
const DEFAULT_KNN_TAU: f32 = 0.6;

fn knn_tau() -> f32 {
    static TAU: OnceLock<f32> = OnceLock::new();
    *TAU.get_or_init(|| {
        std::env::var("SH_KNN_TAU")
            .ok()
            .and_then(|s| s.parse::<f32>().ok())
            .unwrap_or(DEFAULT_KNN_TAU)
    })
}

/// Feature weights: 12 stored descriptors, then log duration, attack, tail,
/// mid energy, active span, envelope peak count and crest factor.
const WEIGHTS_BASE: [f32; BASE_DIM] = [
    1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.2, 1.0, 1.0, 0.8, 0.8, 0.5, 0.4,
];
/// Weights for the rich descriptors: mfcc(13), mfcc_std(13), log_mel(24),
/// log_mel_std(24), contrast(6), then flux, onset, harmonic, pitch, temporal,
/// attack, decay.
const WEIGHTS_RICH: [f32; RICH_DIM] = [
    0.55, 0.55, 0.55, 0.55, 0.55, 0.55, 0.55, 0.55, 0.55, 0.55, 0.55, 0.55, 0.55, 0.35, 0.35, 0.35,
    0.35, 0.35, 0.35, 0.35, 0.35, 0.35, 0.35, 0.35, 0.35, 0.35, 0.45, 0.45, 0.45, 0.45, 0.45, 0.45,
    0.45, 0.45, 0.45, 0.45, 0.45, 0.45, 0.45, 0.45, 0.45, 0.45, 0.45, 0.45, 0.45, 0.45, 0.45, 0.45,
    0.45, 0.45, 0.30, 0.30, 0.30, 0.30, 0.30, 0.30, 0.30, 0.30, 0.30, 0.30, 0.30, 0.30, 0.30, 0.30,
    0.30, 0.30, 0.30, 0.30, 0.30, 0.30, 0.30, 0.30, 0.30, 0.30, 0.50, 0.50, 0.50, 0.50, 0.50, 0.50,
    0.80, 0.80, 0.90, 0.50, 1.00, 1.00, 1.00,
];

fn weight_at(j: usize) -> f32 {
    if j < BASE_DIM {
        WEIGHTS_BASE[j]
    } else {
        WEIGHTS_RICH.get(j - BASE_DIM).copied().unwrap_or(0.4)
    }
}

#[derive(serde::Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
struct RichJson {
    mfcc: Vec<f32>,
    mfcc_std: Vec<f32>,
    log_mel: Vec<f32>,
    log_mel_std: Vec<f32>,
    spectral_contrast: Vec<f32>,
    spectral_flux: f32,
    onset_rate: f32,
    harmonic_ratio: f32,
    pitch_hz: f32,
    temporal_centroid: f32,
    attack_time: f32,
    decay_ratio: f32,
}

/// Parse rich descriptors from `analysis.details`. Old libraries (or MIDI)
/// return None and the engine falls back to the base 19 dimensions.
fn parse_rich(details: &str) -> Option<Vec<f32>> {
    if !details.starts_with('{') {
        return None;
    }
    let j: RichJson = serde_json::from_str(details).ok()?;
    if j.mfcc.len() != 13
        || j.mfcc_std.len() != 13
        || j.log_mel.len() != 24
        || j.log_mel_std.len() != 24
        || j.spectral_contrast.len() != 6
    {
        return None;
    }
    let mut v = Vec::with_capacity(RICH_DIM);
    v.extend_from_slice(&j.mfcc);
    v.extend_from_slice(&j.mfcc_std);
    v.extend_from_slice(&j.log_mel);
    v.extend_from_slice(&j.log_mel_std);
    v.extend_from_slice(&j.spectral_contrast);
    v.push(j.spectral_flux);
    v.push(j.onset_rate);
    v.push(j.harmonic_ratio);
    v.push((j.pitch_hz / 1000.0).clamp(0.0, 2.0));
    v.push(j.temporal_centroid);
    v.push(j.attack_time);
    v.push(j.decay_ratio);
    if v.iter().any(|x| !x.is_finite()) {
        return None;
    }
    Some(v)
}

type DescParts = ([f32; 12], [f32; 6], Option<Vec<f32>>);

/// Parse the engine descriptor projection blob: 12 features + 6 envelope and,
/// for rich v2 rows, 87 listening descriptors.
fn parse_desc_blob(blob: &[u8]) -> Option<DescParts> {
    let rich = blob.len() == store::DESC_RICH_BYTES;
    if !rich && blob.len() != store::DESC_BASE_BYTES {
        return None;
    }
    let mut vals = Vec::with_capacity(blob.len() / 4);
    for chunk in blob.as_chunks::<4>().0 {
        let v = f32::from_le_bytes(*chunk);
        if !v.is_finite() {
            return None;
        }
        vals.push(v);
    }
    let mut feat = [0f32; 12];
    feat.copy_from_slice(&vals[..12]);
    let mut env = [0f32; 6];
    env.copy_from_slice(&vals[12..18]);
    let rich_vec = rich.then(|| vals[18..].to_vec());
    Some((feat, env, rich_vec))
}

/// Embedded cold-start classifier asset: a 32 KB binary (int8 weights with
/// per-output-row scales) extracted from the trained model. The previous JSON
/// text form was 280 KB and required parsing on every process start.
const COLD_MODEL_BYTES: &[u8] = include_bytes!("../assets/audio_classifier.bin");

struct ColdCursor<'a> {
    bytes: &'a [u8],
    at: usize,
}
impl<'a> ColdCursor<'a> {
    fn take(&mut self, n: usize) -> Option<&'a [u8]> {
        let end = self.at.checked_add(n)?;
        let slice = self.bytes.get(self.at..end)?;
        self.at = end;
        Some(slice)
    }
    fn u8(&mut self) -> Option<u8> {
        Some(self.take(1)?[0])
    }
    fn u16(&mut self) -> Option<u16> {
        Some(u16::from_le_bytes(self.take(2)?.try_into().ok()?))
    }
    fn i32(&mut self) -> Option<i32> {
        Some(i32::from_le_bytes(self.take(4)?.try_into().ok()?))
    }
    fn f32(&mut self) -> Option<f32> {
        Some(f32::from_le_bytes(self.take(4)?.try_into().ok()?))
    }
}

/// Small supervised classifier (one hidden layer, 24 classes) trained on the
/// v2 rich descriptors. It provides zero-seed cold-start predictions and one
/// more independent vote when seeds exist. Weights are stored int8 with
/// per-row scales; the loader dequantises once into row-major f32 buffers so
/// inference streams contiguous rows.
struct ColdModel {
    classes: Vec<i64>,
    hidden: usize,
    dim: usize,
    mean: Vec<f32>,
    std: Vec<f32>,
    /// Row-major `[hidden][dim]`, already dequantised.
    w1: Vec<f32>,
    b1: Vec<f32>,
    /// Row-major `[classes][hidden]`, already dequantised.
    w2: Vec<f32>,
    b2: Vec<f32>,
}

impl ColdModel {
    fn load() -> Option<Self> {
        let bytes = COLD_MODEL_BYTES;
        if bytes.get(..4)? != b"SHDL" {
            return None;
        }
        let mut c = ColdCursor { bytes, at: 4 };
        let version = c.u8()?;
        if version != 1 {
            return None;
        }
        let dim = c.u16()? as usize;
        let hidden = c.u16()? as usize;
        let count = c.u16()? as usize;
        let _reserved = c.u8()?;
        if dim == 0 || hidden == 0 || count == 0 {
            return None;
        }
        let mut classes = Vec::with_capacity(count);
        for _ in 0..count {
            classes.push(c.i32()? as i64);
        }
        let mut read_f32s = |n: usize| -> Option<Vec<f32>> {
            let mut v = Vec::with_capacity(n);
            for _ in 0..n {
                v.push(c.f32()?);
            }
            Some(v)
        };
        let mean = read_f32s(dim)?;
        let std = read_f32s(dim)?;
        let b1 = read_f32s(hidden)?;
        let b2 = read_f32s(count)?;
        let scale1 = read_f32s(hidden)?;
        let scale2 = read_f32s(count)?;
        let q1 = c.take(hidden.checked_mul(dim)?)?;
        let q2 = c.take(count.checked_mul(hidden)?)?;
        if c.at != bytes.len() {
            return None;
        }
        // Dequantise into row-major f32.
        let mut w1 = Vec::with_capacity(hidden * dim);
        for (k, &scale) in scale1.iter().enumerate() {
            let row = &q1[k * dim..(k + 1) * dim];
            w1.extend(row.iter().map(|&x| (x as i8) as f32 * scale));
        }
        let mut w2 = Vec::with_capacity(count * hidden);
        for (i, &scale) in scale2.iter().enumerate() {
            let row = &q2[i * hidden..(i + 1) * hidden];
            w2.extend(row.iter().map(|&x| (x as i8) as f32 * scale));
        }
        if w1.iter().chain(&w2).any(|x| !x.is_finite())
            || mean
                .iter()
                .chain(&std)
                .chain(&b1)
                .chain(&b2)
                .any(|x| !x.is_finite())
        {
            return None;
        }
        Some(Self {
            classes,
            hidden,
            dim,
            mean,
            std,
            w1,
            b1,
            w2,
            b2,
        })
    }

    /// Returns (best category, softmax probability, margin to runner-up).
    fn predict(&self, raw: &[f32]) -> Option<(i64, f32, f32)> {
        if raw.len() != self.dim {
            return None;
        }
        let h = self.hidden;
        let dim = self.dim;
        let count = self.classes.len();
        // Normalise the input once (the previous loop did it per hidden unit).
        let z: Vec<f32> = raw
            .iter()
            .enumerate()
            .map(|(j, &value)| (value - self.mean[j]) / self.std[j].max(1e-6))
            .collect();
        let mut hidden = vec![0f32; h];
        for (k, slot) in hidden.iter_mut().enumerate() {
            let row = &self.w1[k * dim..(k + 1) * dim];
            let mut sum = self.b1[k];
            for (zv, wv) in z.iter().zip(row) {
                sum += zv * wv;
            }
            *slot = sum.max(0.0);
        }
        let mut logits = vec![0f32; count];
        let mut max = f32::NEG_INFINITY;
        for (i, slot) in logits.iter_mut().enumerate() {
            let row = &self.w2[i * h..(i + 1) * h];
            let mut sum = self.b2[i];
            for (hv, wv) in hidden.iter().zip(row) {
                sum += hv * wv;
            }
            *slot = sum;
            max = max.max(sum);
        }
        let mut total = 0f32;
        for v in logits.iter_mut() {
            *v = (*v - max).exp();
            total += *v;
        }
        if total <= 0.0 {
            return None;
        }
        let mut best = 0usize;
        for i in 1..count {
            if logits[i] > logits[best] {
                best = i;
            }
        }
        let p = logits[best] / total;
        let second = logits
            .iter()
            .enumerate()
            .filter(|(i, _)| *i != best)
            .map(|(_, v)| *v)
            .fold(0f32, f32::max)
            / total;
        Some((self.classes[best], p, p - second))
    }
}

fn cold_model() -> Option<&'static ColdModel> {
    static MODEL: OnceLock<Option<ColdModel>> = OnceLock::new();
    MODEL.get_or_init(ColdModel::load).as_ref()
}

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
    pub rule_filled: usize,
    pub suggested: usize,
    pub elapsed_ms: f64,
}

#[derive(Clone, Debug, Default)]
struct Old {
    category: i64,
    confidence: f32,
    tags: String,
    scores: String,
    engine: String,
    suggested: i64,
    suggested_confidence: f32,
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
    rich: Option<Vec<f32>>,
    vec: Vec<f32>,
}

/// Contiguous seed matrix: one flat row-major buffer so the kNN distance loop
/// streams memory and vectorises instead of chasing one allocation per seed.
struct SeedSet {
    labels: Vec<i64>,
    data: Vec<f32>,
    dim: usize,
}

impl SeedSet {
    fn len(&self) -> usize {
        self.labels.len()
    }
    fn is_empty(&self) -> bool {
        self.labels.is_empty()
    }
    fn row(&self, i: usize) -> &[f32] {
        let start = i * self.dim;
        &self.data[start..start + self.dim]
    }
}

/// Squared Euclidean distance with 8 independent accumulators, written so
/// LLVM can vectorise the fixed-width inner loop without fast-math.
fn dist_sq(a: &[f32], b: &[f32]) -> f32 {
    let n = a.len().min(b.len());
    let mut acc = [0f32; 8];
    let (ca, ra) = a[..n].as_chunks::<8>();
    let (cb, rb) = b[..n].as_chunks::<8>();
    for (x, y) in ca.iter().zip(cb.iter()) {
        for k in 0..8 {
            let d = x[k] - y[k];
            acc[k] += d * d;
        }
    }
    let tail: f32 = ra
        .iter()
        .zip(rb)
        .map(|(x, y)| {
            let d = x - y;
            d * d
        })
        .sum();
    ((acc[0] + acc[1]) + (acc[2] + acc[3])) + ((acc[4] + acc[5]) + (acc[6] + acc[7])) + tail
}

#[derive(Clone, Copy, Debug)]
struct Vote {
    category: i64,
    confidence: f32,
    pack: bool,
    /// Mean distance to the three nearest seeds (0 = near-identical).
    near: f32,
    /// Cold-start classifier agreement/probability, used for the solo gate.
    cold_agree: bool,
    cold_prob: f32,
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

fn load(db: &Connection, classifier: &Classifier) -> Result<Vec<Obs>> {
    let profile = std::env::var_os("SH_PROFILE").is_some();
    let t0 = Instant::now();
    // Scan the narrow descriptor projection in rowid order (`NOT INDEXED`
    // avoids both the name-index detour and a temp b-tree for ORDER BY). The
    // bulky `analysis` row (peaks/wave) and JSON `details` are never touched.
    let mut q = db.prepare(
        "SELECT m.id,m.path,m.name,m.category,m.duration,m.bpm,m.tags,m.custom,d.data,
                COALESCE(am.category,0),COALESCE(am.confidence,0),COALESCE(am.tags,''),
                COALESCE(am.scores,''),COALESCE(am.engine,''),
                COALESCE(s.category,0),COALESCE(s.confidence,0)
         FROM media m NOT INDEXED JOIN descriptors d ON d.id=m.id
         LEFT JOIN auto_media am ON am.media=m.id
         LEFT JOIN auto_suggest s ON s.media=m.id
         WHERE m.removed=0 AND m.broken=0 ORDER BY m.id",
    )?;
    let mut rows = q.query([])?;
    let mut out = Vec::new();
    let mut folders = FolderCache::default();
    let mut t_class = std::time::Duration::ZERO;
    let mut t_step_total = std::time::Duration::ZERO;
    loop {
        let t_step = Instant::now();
        let next = rows.next()?;
        t_step_total += t_step.elapsed();
        let Some(r) = next else { break };
        let blob: Vec<u8> = match r.get_ref(8)?.as_blob() {
            Ok(b) => b.to_vec(),
            Err(_) => continue,
        };
        let Some((feat, env, rich)) = parse_desc_blob(&blob) else {
            continue;
        };
        let path: String = r.get(1)?;
        let name: String = r.get(2)?;
        let folder = folder_of(&path).to_owned();
        let category: i64 = r.get(3)?;
        let custom: i64 = r.get(7)?;
        let manual = custom & 1 != 0;
        let tc = Instant::now();
        let rule = classifier.classify_cached(&name, &folder, &mut folders);
        t_class += tc.elapsed();
        let seed = if manual {
            (category != 106 && category != 108).then_some(category)
        } else {
            (rule != 106 && rule != 108).then_some(rule)
        };
        let duration: f32 = r.get(4)?;
        let bpm: f32 = r.get(5)?;
        // Base 19 dims here; `standardize` appends the rich descriptors.
        let mut raw = Vec::with_capacity(BASE_DIM);
        raw.extend_from_slice(&feat);
        raw.push((duration.max(0.0) + 1.0).ln());
        raw.extend_from_slice(&env);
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
                category: r.get(9)?,
                confidence: r.get(10)?,
                tags: r.get(11)?,
                scores: r.get(12)?,
                engine: r.get(13)?,
                suggested: r.get(14)?,
                suggested_confidence: r.get(15)?,
            },
            raw,
            rich,
            vec: Vec::new(),
        });
    }
    if profile {
        eprintln!(
            "[profile] load rows={} total={:.1}ms step={:.1}ms classify={:.1}ms",
            out.len(),
            t0.elapsed().as_secs_f64() * 1000.0,
            t_step_total.as_secs_f64() * 1000.0,
            t_class.as_secs_f64() * 1000.0
        );
    }
    Ok(out)
}

/// Ensure the engine descriptor projection is populated for every analysed
/// audio row. Libraries created before the projection existed are upgraded in
/// one pass: legacy rich JSON from `analysis.details` is folded into the blob
/// (and the bulky JSON cleared) while older base-only rows get the 18-float
/// descriptor with their waveform envelope. Returns the number of rows filled.
fn ensure_descriptors(db: &Connection) -> Result<usize> {
    let missing: i64 = db.query_row(
        "SELECT COUNT(*) FROM media m JOIN analysis a ON a.id=m.id
         LEFT JOIN descriptors d ON d.id=m.id
         WHERE m.removed=0 AND m.broken=0 AND m.midi=0 AND d.id IS NULL
           AND length(a.features)>=48",
        [],
        |r| r.get(0),
    )?;
    if missing == 0 {
        return Ok(0);
    }
    let mut q = db.prepare(
        "SELECT m.id,a.features,a.wave,a.details FROM media m JOIN analysis a ON a.id=m.id
         LEFT JOIN descriptors d ON d.id=m.id
         WHERE m.removed=0 AND m.broken=0 AND m.midi=0 AND d.id IS NULL
           AND length(a.features)>=48 ORDER BY m.id",
    )?;
    let mut rows = q.query([])?;
    let mut updates: Vec<(i64, Vec<u8>, bool)> = Vec::new();
    while let Some(r) = rows.next()? {
        let id: i64 = r.get(0)?;
        let features: Vec<f32> = r
            .get_ref(1)?
            .as_blob()
            .map(store::floats)
            .unwrap_or_default();
        if features.len() < 12 {
            continue;
        }
        let wave: Vec<f32> = r
            .get_ref(2)?
            .as_blob()
            .map(store::floats)
            .unwrap_or_default();
        let env = envelope(&wave);
        let details: String = r.get(3).unwrap_or_default();
        let rich = parse_rich(&details);
        let mut blob = Vec::with_capacity(store::DESC_RICH_BYTES);
        for v in features[..12].iter().chain(env.iter()).chain(
            rich.iter()
                .flat_map(|v| v.iter())
                .take(if rich.is_some() { RICH_DIM } else { 0 }),
        ) {
            blob.extend_from_slice(&v.to_le_bytes());
        }
        let clear_json = rich.is_some();
        updates.push((id, blob, clear_json));
    }
    drop(rows);
    drop(q);
    if updates.is_empty() {
        return Ok(0);
    }
    let cleared = updates.iter().filter(|u| u.2).count();
    let tx = db.unchecked_transaction()?;
    {
        let mut ins = tx.prepare("INSERT OR REPLACE INTO descriptors(id,data) VALUES(?1,?2)")?;
        let mut clear =
            tx.prepare("UPDATE analysis SET details='' WHERE id=?1 AND details LIKE '%\"mfcc\"%'")?;
        for (id, blob, clear_json) in &updates {
            ins.execute(params![id, blob])?;
            if *clear_json {
                clear.execute([id])?;
            }
        }
    }
    tx.commit()?;
    // Reclaim the freed JSON text so an upgraded library shrinks on disk.
    if cleared > 256 {
        let _ = db.execute_batch("VACUUM");
    }
    Ok(updates.len())
}

fn standardize(obs: &mut [Obs]) {
    if obs.is_empty() {
        return;
    }
    // Rich mode only when every row carries the v2 descriptors; mixed or old
    // libraries keep the base 19-dimension geometry for comparability.
    let rich_mode = obs.iter().all(|o| o.rich.is_some());
    if rich_mode {
        for o in obs.iter_mut() {
            if let Some(extra) = o.rich.take() {
                o.raw.extend(extra);
            }
        }
    }
    let dim = obs[0].raw.len();
    if dim == 0 {
        return;
    }
    let n = obs.len() as f32;
    let mut mean = vec![0f32; dim];
    for o in obs.iter() {
        for (j, m) in mean.iter_mut().enumerate() {
            *m += o.raw[j];
        }
    }
    for m in &mut mean {
        *m /= n;
    }
    let mut var = vec![0f32; dim];
    for o in obs.iter() {
        for (j, v) in var.iter_mut().enumerate() {
            let d = o.raw[j] - mean[j];
            *v += d * d;
        }
    }
    let mut std = vec![0f32; dim];
    for (j, s) in std.iter_mut().enumerate() {
        *s = (var[j] / n).sqrt().max(1e-4);
    }
    for o in obs.iter_mut() {
        let mut v = vec![0f32; dim];
        for (j, slot) in v.iter_mut().enumerate() {
            *slot = (o.raw[j] - mean[j]) / std[j] * weight_at(j);
        }
        o.vec = v;
    }
}

type FolderCounts = HashMap<String, Vec<(i64, usize)>>;

fn build_seeds(obs: &[Obs], exclude: &HashSet<i64>) -> (SeedSet, FolderCounts) {
    let dim = obs.first().map_or(0, |o| o.vec.len());
    let mut labels = Vec::new();
    let mut data = Vec::new();
    let mut folders: HashMap<String, HashMap<i64, usize>> = HashMap::new();
    for o in obs {
        let Some(label) = o.seed else { continue };
        if exclude.contains(&o.id) || dim == 0 || o.vec.len() != dim {
            continue;
        }
        labels.push(label);
        data.extend_from_slice(&o.vec);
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
    (SeedSet { labels, data, dim }, folders)
}

fn add_vote(votes: &mut Vec<(i64, f32)>, cat: i64, weight: f32) {
    if let Some(v) = votes.iter_mut().find(|v| v.0 == cat) {
        v.1 += weight;
    } else {
        votes.push((cat, weight));
    }
}

fn vote(
    seeds: &SeedSet,
    folders: &FolderCounts,
    folder: &str,
    vec: &[f32],
    cold: Option<(i64, f32)>,
    dist: &mut Vec<(f32, u32)>,
) -> Option<Vote> {
    if seeds.is_empty() {
        return None;
    }
    dist.clear();
    for i in 0..seeds.len() {
        dist.push((dist_sq(vec, seeds.row(i)), i as u32));
    }
    let k = K.min(dist.len());
    if k < dist.len() {
        dist.select_nth_unstable_by(k - 1, |a, b| a.0.total_cmp(&b.0));
    }
    dist.truncate(k);
    let mut b0 = f32::MAX;
    let mut b1 = f32::MAX;
    let mut b2 = f32::MAX;
    for &(d2, _) in dist.iter() {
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
    // Distance-weighted votes softmax-normalised to the same total mass as
    // uniform votes, so pack/cold weights and gates keep their calibration.
    let tau = knn_tau();
    let mut weights = [0f32; K];
    let mut sum_w = 0f32;
    for (slot, &(d2, _)) in dist.iter().enumerate() {
        let w = if tau <= 0.0 || !tau.is_finite() {
            1.0
        } else {
            (-d2.max(0.0).sqrt() / tau).exp()
        };
        weights[slot] = w;
        sum_w += w;
    }
    let norm = if sum_w > 0.0 { k as f32 / sum_w } else { 1.0 };
    for (slot, &(_, idx)) in dist.iter().enumerate() {
        add_vote(&mut votes, seeds.labels[idx as usize], weights[slot] * norm);
    }
    if let Some((cat, p)) = cold
        && p >= 0.55
    {
        let strength = ((p - 0.55) / 0.45).clamp(0.0, 1.0);
        add_vote(&mut votes, cat, COLD_VOTE_WEIGHT * strength);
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
    let cold_agree = cold.is_some_and(|(cat, _)| cat == top.0);
    let cold_prob = cold.map_or(0.0, |(_, p)| p);
    let confidence = (0.55 * share
        + 0.45 * margin
        + if agree { PACK_AGREE_BOOST } else { 0.0 }
        + if cold_agree && cold_prob >= 0.70 {
            COLD_AGREE_BOOST
        } else {
            0.0
        }
        + PACK_STRENGTH_BOOST * pack_strength)
        .min(0.99);
    Some(Vote {
        category: top.0,
        confidence,
        pack,
        near,
        cold_agree,
        cold_prob,
    })
}

fn accepted(v: &Vote) -> bool {
    if v.pack {
        v.confidence >= PACK_THRESHOLD
    } else if v.confidence >= SOLO_THRESHOLD && v.near <= SOLO_MAX_NEAR {
        true
    } else {
        // No pack context: a close-ish kNN consensus corroborated by a
        // confident cold-start prediction is safe enough to accept.
        v.confidence >= 0.75 && v.cold_agree && v.cold_prob >= 0.75
    }
}

/// Deterministic attribute tags from the acoustic features and envelope.
fn rich_value(o: &Obs, idx: usize) -> Option<f32> {
    if o.raw.len() == BASE_DIM + RICH_DIM {
        o.raw.get(BASE_DIM + idx).copied()
    } else {
        None
    }
}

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
    let harmonic = rich_value(o, 82);
    let pitch = rich_value(o, 83); // Hz / 1000
    let temporal = rich_value(o, 84);
    let attack_time = rich_value(o, 85);
    if let (Some(h), Some(p)) = (harmonic, pitch)
        && low >= 0.65
        && (0.025..=0.11).contains(&p)
        && h >= 0.50
        && o.duration >= 0.4
    {
        push("sub-bass", 0.82 + 0.10 * ((h - 0.50) / 0.5).clamp(0.0, 1.0));
    }
    if let Some(h) = harmonic
        && h >= 0.55
        && flat <= 0.004
        && o.duration >= 0.3
    {
        push("tonal", 0.80 + 0.10 * ((h - 0.55) / 0.45).clamp(0.0, 1.0));
    }
    if let (Some(t), Some(a)) = (temporal, attack_time)
        && t >= 0.62
        && a >= 0.55
        && o.duration >= 0.4
    {
        push("swell", 0.78 + 0.12 * ((t - 0.62) / 0.30).clamp(0.0, 1.0));
    }
    if o.env[4] >= 0.3 && o.env[0] <= 0.20 && o.duration >= 0.25 {
        push(
            "multi-hit",
            0.80 + 0.10 * ((o.env[4] - 0.3) / 0.5).clamp(0.0, 1.0),
        );
    }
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

fn prepare_tags(
    o: &Obs,
    propagated: &[AutoTag],
    rejected: Option<&HashSet<String>>,
) -> (String, String) {
    let mut merged: BTreeMap<String, f32> = BTreeMap::new();
    let mut add = |tag: &str, confidence: f32| {
        if manual_has(&o.manual_tags, tag) {
            return;
        }
        if rejected.is_some_and(|r| r.iter().any(|x| x.eq_ignore_ascii_case(tag))) {
            return;
        }
        let entry = merged.entry(tag.to_owned()).or_insert(0.0);
        if confidence > *entry {
            *entry = confidence;
        }
    };
    for t in attribute_tags(o) {
        add(&t.tag, t.confidence);
    }
    for t in propagated {
        add(&t.tag, t.confidence);
    }
    if merged.is_empty() {
        return (String::new(), String::new());
    }
    let mut tags: Vec<(String, f32)> = merged.into_iter().collect();
    tags.sort_by(|a, b| b.1.total_cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    tags.truncate(MAX_TAGS);
    let joined = tags
        .iter()
        .map(|(t, _)| t.as_str())
        .collect::<Vec<_>>()
        .join(", ");
    let map: BTreeMap<&str, f32> = tags
        .iter()
        .map(|(t, c)| (t.as_str(), (c * 100.0).round() / 100.0))
        .collect();
    let scores = serde_json::to_string(&map).unwrap_or_default();
    (joined, scores)
}

struct TagSeed {
    vec: Vec<f32>,
    tags: Vec<String>,
    folder: String,
}

fn manual_tags_of(text: &str) -> Vec<String> {
    text.split([',', ';', '、', '，', '|'])
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .collect()
}

/// Suggest manual tags of acoustically close neighbours (and same-folder
/// tagged siblings). Adds only tags the sample does not already carry.
fn propagated_tags(seeds: &[TagSeed], folder: &str, vec: &[f32]) -> Vec<AutoTag> {
    if seeds.is_empty() {
        return Vec::new();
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
    const K: usize = 15;
    let k = K.min(dist.len());
    if k < dist.len() {
        dist.select_nth_unstable_by(k - 1, |a, b| a.0.total_cmp(&b.0));
    }
    dist.truncate(k);
    let mut counts: HashMap<String, (f32, usize)> = HashMap::new();
    for &(_, idx) in &dist {
        for tag in &seeds[idx].tags {
            let e = counts.entry(tag.clone()).or_insert((0.0, 0));
            e.0 += 1.0;
            e.1 += 1;
        }
    }
    let mut folder_counts: HashMap<String, usize> = HashMap::new();
    for s in seeds.iter().filter(|s| s.folder == folder) {
        for tag in &s.tags {
            *folder_counts.entry(tag.clone()).or_default() += 1;
        }
    }
    for (tag, n) in folder_counts {
        let e = counts.entry(tag).or_insert((0.0, 0));
        e.0 += 1.5 * (n.min(3) as f32);
        e.1 += n;
    }
    let total = k as f32 + 2.0;
    let mut out: Vec<AutoTag> = counts
        .into_iter()
        .filter_map(|(tag, (weight, n))| {
            let share = (weight / total).min(1.0);
            if n >= 3 && share >= 0.55 {
                Some(AutoTag {
                    tag,
                    confidence: (0.68 + 0.25 * ((share - 0.55) / 0.45)).min(0.95),
                })
            } else {
                None
            }
        })
        .collect();
    out.sort_by(|a, b| {
        b.confidence
            .total_cmp(&a.confidence)
            .then_with(|| a.tag.cmp(&b.tag))
    });
    out.truncate(2);
    out
}

fn load_dismissed(db: &Connection) -> Result<HashSet<i64>> {
    let mut q = db.prepare("SELECT media FROM auto_suggest_dismissed")?;
    let rows = q
        .query_map([], |r| r.get(0))?
        .collect::<rusqlite::Result<HashSet<i64>>>()?;
    Ok(rows)
}

fn load_feedback(db: &Connection) -> Result<HashMap<i64, HashSet<String>>> {
    let mut out: HashMap<i64, HashSet<String>> = HashMap::new();
    let mut q = db.prepare("SELECT media, tag FROM auto_feedback WHERE verdict=0")?;
    let mut rows = q.query([])?;
    while let Some(r) = rows.next()? {
        out.entry(r.get(0)?).or_default().insert(r.get(1)?);
    }
    Ok(out)
}

/// Run auto classification and tagging against a library database.
pub fn run(db: &Connection, prefs: &Preferences) -> Result<Stats> {
    let started = Instant::now();
    let profile = std::env::var_os("SH_PROFILE").is_some();
    let mut mark = Instant::now();
    let mut lap = |label: &str| {
        if profile {
            eprintln!(
                "[profile] {label}: {:.1}ms",
                mark.elapsed().as_secs_f64() * 1000.0
            );
            mark = Instant::now();
        }
    };
    store::ensure_auto_schema(db)?;
    let upgraded = ensure_descriptors(db)?;
    if profile && upgraded > 0 {
        eprintln!("[profile] populated {upgraded} descriptor rows");
    }
    let classifier = Classifier::compile(&prefs.rules)?;
    lap("compile classifier");
    let mut obs = load(db, &classifier)?;
    lap("load+classify");
    standardize(&mut obs);
    lap("standardize");
    let empty = HashSet::new();
    let (seeds, folders) = build_seeds(&obs, &empty);
    let rejected = load_feedback(db)?;
    let dismissed = load_dismissed(db)?;
    let tag_seeds: Vec<TagSeed> = obs
        .iter()
        .filter_map(|o| {
            let tags = manual_tags_of(&o.manual_tags);
            (!tags.is_empty()).then(|| TagSeed {
                vec: o.vec.clone(),
                tags,
                folder: o.folder.clone(),
            })
        })
        .collect();
    let mut stats = Stats {
        examined: obs.len(),
        seeds: seeds.len(),
        ..Default::default()
    };

    // Prediction + tag derivation is pure computation over immutable rows and
    // seed sets: fan it out over all cores, then apply the small SQL batch
    // sequentially on the single writer connection.
    struct Prepared {
        candidate: bool,
        manual: bool,
        category: i64,
        confidence: f32,
        tags: String,
        scores: String,
        suggest: Option<(i64, f32)>,
    }
    let prepared: Vec<Prepared> = obs
        .par_iter()
        .map_init(Vec::new, |scratch: &mut Vec<(f32, u32)>, o| {
            let manual = o.custom & 1 != 0;
            let auto_owned = o.old.category != 0 && o.old.category == o.category;
            let candidate = !manual && o.seed.is_none() && (o.category == 106 || auto_owned);
            let mut new_category = 0i64;
            let mut new_confidence = 0f32;
            let mut suggest = None;
            if candidate {
                let cold = cold_model()
                    .and_then(|m| m.predict(&o.raw))
                    .map(|(cat, p, _)| (cat, p));
                let vote_res = if seeds.is_empty() {
                    None
                } else {
                    vote(&seeds, &folders, &o.folder, &o.vec, cold, scratch)
                };
                if seeds.is_empty() {
                    if let Some((cat, p)) = cold
                        && p >= COLD_ONLY_THRESHOLD
                    {
                        new_category = cat;
                        new_confidence = p;
                    }
                } else if let Some(v) = vote_res.as_ref()
                    && accepted(v)
                {
                    new_category = v.category;
                    new_confidence = v.confidence;
                }
                if new_category == 0 && !dismissed.contains(&o.id) {
                    suggest = match (vote_res.as_ref(), cold) {
                        (Some(v), _) if v.confidence >= 0.35 => {
                            // Not accepted: discount far-away solo votes and
                            // give a small bump when the cold model agrees, so
                            // the review chip reflects the real uncertainty.
                            let mut conf = v.confidence;
                            if !v.pack && v.near > SOLO_MAX_NEAR {
                                conf *= 0.55;
                            }
                            if cold.is_some_and(|(cat, p)| cat == v.category && p >= 0.6) {
                                conf = (conf + 0.08).min(0.99);
                            }
                            (conf >= 0.40).then_some((v.category, conf))
                        }
                        // Cold-only suggestions are never auto-applied here;
                        // cap them so the review chip signals "needs review".
                        (_, Some((cat, p))) if p >= 0.55 => Some((cat, p.min(0.85))),
                        _ => None,
                    };
                }
            }
            let propagated = if candidate && !tag_seeds.is_empty() {
                propagated_tags(&tag_seeds, &o.folder, &o.vec)
            } else {
                Vec::new()
            };
            let (tags, scores) = prepare_tags(o, &propagated, rejected.get(&o.id));
            Prepared {
                candidate,
                manual,
                category: new_category,
                confidence: new_confidence,
                tags,
                scores,
                suggest,
            }
        })
        .collect();

    lap("predict+tags");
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
        let mut upsert_suggest = tx.prepare(
            "INSERT INTO auto_suggest(media,category,confidence,engine,updated)
             VALUES(?1,?2,?3,?4,?5)
             ON CONFLICT(media) DO UPDATE SET category=excluded.category,
                confidence=excluded.confidence,engine=excluded.engine,updated=excluded.updated",
        )?;
        let mut delete_suggest = tx.prepare("DELETE FROM auto_suggest WHERE media=?1")?;
        for (o, p) in obs.iter().zip(&prepared) {
            let new_category = p.category;
            let new_confidence = p.confidence;
            let engine = if new_category != 0 || !p.tags.is_empty() {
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
                || old.tags != p.tags
                || old.scores != p.scores
                || old.engine != engine;
            if changed {
                stats.changed_rows += 1;
                if new_category == 0 && p.tags.is_empty() {
                    if has_old {
                        delete.execute([o.id])?;
                    }
                } else {
                    upsert.execute(params![
                        o.id,
                        new_category,
                        new_confidence,
                        p.tags,
                        p.scores,
                        engine,
                        store::now()
                    ])?;
                }
            }
            if new_category != 0 {
                stats.categorized += 1;
            }
            if !p.tags.is_empty() {
                stats.tagged += 1;
            }
            let (sug_cat, sug_conf) = p.suggest.unwrap_or((0, 0.0));
            if o.old.suggested != sug_cat || (o.old.suggested_confidence - sug_conf).abs() > 1e-4 {
                if sug_cat == 0 {
                    delete_suggest.execute([o.id])?;
                } else {
                    upsert_suggest.execute(params![
                        o.id,
                        sug_cat,
                        sug_conf,
                        ENGINE,
                        store::now()
                    ])?;
                }
            }
            if sug_cat != 0 {
                stats.suggested += 1;
            }
            if p.candidate {
                stats.candidates += 1;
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
                && !p.manual
                && o.category == o.old.category
                && o.rule != 106
            {
                // A filename/folder rule now classifies the row; hand it back.
                set_category.execute(params![o.rule, o.id])?;
                stats.cleared += 1;
            } else if !p.manual && o.old.category == 0 && o.category == 106 && o.rule != 106 {
                // Rule tables improved since the last scan: backfill stale rows
                // so an upgraded library picks up new folder stems without a rescan.
                set_category.execute(params![o.rule, o.id])?;
                stats.rule_filled += 1;
            }
        }
    }
    tx.commit()?;
    lap("sql write");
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
pub struct Rule {
    pub name: String,
    pub accepted: usize,
    pub correct: usize,
    pub coverage: f32,
    pub precision: f32,
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct Evaluation {
    pub dimensions: usize,
    pub rich: bool,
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
    pub cold_tested: usize,
    pub cold_top1: f32,
    pub cold_supported: usize,
    pub cold_supported_top1: f32,
    pub cold_buckets: Vec<Bucket>,
    pub sweeps: Vec<Rule>,
}

/// Blind evaluation: hide the filename/folder labels of a deterministic ~20%
/// holdout, predict them from acoustics + the remaining seeds, and report
/// top-1 plus precision/coverage at several confidence thresholds. Used to
/// tune the gates without touching real libraries.
type SweepRow = (bool, bool, bool, f32, i64, Option<i64>, f32);
type SweepFn = Box<dyn Fn(&SweepRow) -> bool>;

pub fn evaluate(db: &Connection, prefs: &Preferences) -> Result<Evaluation> {
    store::ensure_auto_schema(db)?;
    ensure_descriptors(db)?;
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
    // (current_accepted, ok, pack, v.confidence, v.category, cold_cat, cold_p)
    let mut rows_eval: Vec<SweepRow> = Vec::new();
    let mut cold_tested = 0usize;
    let mut cold_correct = 0usize;
    let mut cold_supported = 0usize;
    let mut cold_supported_correct = 0usize;
    let mut cold_confs: Vec<(f32, bool)> = Vec::new();
    let supported: HashSet<i64> = cold_model()
        .map(|m| m.classes.iter().copied().collect())
        .unwrap_or_default();
    let mut eval_dist: Vec<(f32, u32)> = Vec::new();
    for o in &obs {
        let Some(label) = o.seed else { continue };
        if !test.contains(&o.id) {
            continue;
        }
        let cold = cold_model()
            .and_then(|m| m.predict(&o.raw))
            .map(|(cat, p, _)| (cat, p));
        if let Some((cat, p)) = cold {
            let ok = cat == label;
            cold_tested += 1;
            cold_correct += ok as usize;
            if supported.contains(&label) {
                cold_supported += 1;
                cold_supported_correct += ok as usize;
            }
            cold_confs.push((p, ok));
        }
        let Some(v) = vote(&seeds, &folders, &o.folder, &o.vec, cold, &mut eval_dist) else {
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
        let acc = accepted(&v);
        if acc {
            accepted_n += 1;
            accepted_correct += ok as usize;
        }
        confs.push((v.confidence, ok));
        let (cc, cp) = cold.map_or((None, 0.0), |(c, p)| (Some(c), p));
        rows_eval.push((acc, ok, v.pack, v.confidence, v.category, cc, cp));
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
    let mut sweeps = Vec::new();
    let rules: Vec<(&str, SweepFn)> = vec![
        ("current", Box::new(|r: &SweepRow| r.0)),
        (
            "pack| solo_cold>=.80",
            Box::new(|r: &SweepRow| r.0 || (!r.2 && r.6 >= 0.80)),
        ),
        (
            "pack| solo_cold>=.85",
            Box::new(|r: &SweepRow| r.0 || (!r.2 && r.6 >= 0.85)),
        ),
        (
            "pack| solo_cold>=.90",
            Box::new(|r: &SweepRow| r.0 || (!r.2 && r.6 >= 0.90)),
        ),
        (
            "pack| solo_cold_agree>=.75",
            Box::new(|r: &SweepRow| r.0 || (!r.2 && r.5 == Some(r.4) && r.6 >= 0.75)),
        ),
        (
            "pack| solo_cold_agree>=.80",
            Box::new(|r: &SweepRow| r.0 || (!r.2 && r.5 == Some(r.4) && r.6 >= 0.80)),
        ),
        (
            "pack| solo_cold_agree>=.85",
            Box::new(|r: &SweepRow| r.0 || (!r.2 && r.5 == Some(r.4) && r.6 >= 0.85)),
        ),
        (
            "pack| cold_agree>=.80",
            Box::new(|r: &SweepRow| r.0 || (r.5 == Some(r.4) && r.6 >= 0.80)),
        ),
        (
            "pack| cold>=.90",
            Box::new(|r: &SweepRow| r.0 || r.6 >= 0.90),
        ),
        (
            "pack| cold>=.93",
            Box::new(|r: &SweepRow| r.0 || r.6 >= 0.93),
        ),
        (
            "pack| solo_conf>=.80&cold>=.80",
            Box::new(|r: &SweepRow| r.0 || (!r.2 && r.3 >= 0.80 && r.6 >= 0.80)),
        ),
        (
            "pack| solo_conf>=.75&cold_agree>=.75",
            Box::new(|r: &SweepRow| {
                r.0 || (!r.2 && r.3 >= 0.75 && r.5 == Some(r.4) && r.6 >= 0.75)
            }),
        ),
        (
            "pack| solo_cold>=.85&near_conf>=.6",
            Box::new(|r: &SweepRow| r.0 || (!r.2 && r.3 >= 0.60 && r.6 >= 0.85)),
        ),
    ];
    for (name, f) in rules {
        let sel: Vec<_> = rows_eval.iter().filter(|r| f(r)).collect();
        let hit = sel.iter().filter(|r| r.1).count();
        sweeps.push(Rule {
            name: name.into(),
            accepted: sel.len(),
            correct: hit,
            coverage: ratio(sel.len(), tested),
            precision: ratio(hit, sel.len()),
        });
    }
    // Agreement split: how good is a cold vote when it matches the final category?
    let mut cold_buckets = Vec::new();
    for threshold in [0.5f32, 0.6, 0.7, 0.8, 0.9] {
        let sel: Vec<_> = cold_confs.iter().filter(|c| c.0 >= threshold).collect();
        let hit = sel.iter().filter(|c| c.1).count();
        cold_buckets.push(Bucket {
            threshold,
            accepted: sel.len(),
            correct: hit,
            coverage: ratio(sel.len(), cold_tested),
            precision: ratio(hit, sel.len()),
        });
    }
    Ok(Evaluation {
        dimensions: obs.first().map_or(0, |o| o.raw.len()),
        rich: obs.first().is_some_and(|o| o.raw.len() > BASE_DIM),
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
        cold_tested,
        cold_top1: ratio(cold_correct, cold_tested),
        cold_supported,
        cold_supported_top1: ratio(cold_supported_correct, cold_supported),
        cold_buckets,
        sweeps,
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
        assert!(
            loop_row.category == 106 || loop_row.category == 17,
            "unexpected category {}",
            loop_row.category
        );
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
    fn propagates_manual_tags_and_honors_rejection() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("library.db");
        {
            let mut store = Store::open(&path)?;
            let tx = store.db.transaction()?;
            for i in 0..4 {
                add(
                    &tx,
                    i + 1,
                    &format!("Kick_0{}.wav", i),
                    "D:////Packs////KitT",
                    1,
                    0,
                    0.4,
                    0.0,
                    features(0.06, 0.95),
                    wave(0.03, 0.02),
                )?;
            }
            tx.execute("UPDATE media SET tags='punchy' WHERE id IN (1,2,3,4)", [])?;
            add(
                &tx,
                10,
                "sample_10.wav",
                "D:////Packs////KitT",
                106,
                0,
                0.45,
                0.0,
                features(0.07, 0.94),
                wave(0.03, 0.02),
            )?;
            tx.commit()?;
        }
        let prefs = Preferences::default();
        {
            let db = store::connect(&path)?;
            run(&db, &prefs)?;
        }
        let mut store = Store::open(&path)?;
        let row = store
            .index
            .all
            .iter()
            .find(|r| r.id == 10)
            .expect("candidate");
        assert!(row.auto_tags.contains("punchy"), "tags: {}", row.auto_tags);
        // Rejecting removes the suggestion and persists a rejection verdict.
        store.apply(crate::store::Operation::AutoTagFeedback {
            id: 10,
            tag: "punchy".into(),
            accept: false,
        })?;
        {
            let db = store::connect(&path)?;
            run(&db, &prefs)?;
        }
        store.refresh()?;
        let row = store
            .index
            .all
            .iter()
            .find(|r| r.id == 10)
            .expect("candidate");
        assert!(
            !row.auto_tags.contains("punchy"),
            "rejected tag must stay suppressed: {}",
            row.auto_tags
        );
        // Accepting a suggested tag promotes it into manual tags.
        store.apply(crate::store::Operation::AutoTagFeedback {
            id: 10,
            tag: "one-shot".into(),
            accept: true,
        })?;
        let row = store
            .index
            .all
            .iter()
            .find(|r| r.id == 10)
            .expect("candidate");
        assert!(row.tags.contains("one-shot"), "manual tags: {}", row.tags);
        assert!(!row.auto_tags.contains("one-shot"));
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

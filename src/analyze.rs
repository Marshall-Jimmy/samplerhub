use crate::decode::decode_mono;
use crate::dsp::{feature_plan, pitch_plan, tempo_plan};
use crate::store;
use crate::wav::{decode_wav, decode_wav_bytes};
use serde::{Deserialize, Serialize};
use std::cell::RefCell;
use std::collections::HashMap;
use std::io::{BufRead, BufWriter, Read, Write};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::rc::Rc;
use std::time::Instant;

const WAVEFORM_POINTS: usize = 200;
const PEAK_POINTS: usize = 2000;
const MAX_ANALYSIS_SECONDS: f64 = 30.0;

/// Per-run analysis tuning. Defaults preserve the original full-precision settings.
#[derive(Clone, Debug)]
pub struct AnalyzeConfig {
    pub max_seconds: f64,
    pub feature_seconds: f64,
    pub max_key_frames: usize,
    pub with_peaks: bool,
    pub threads: usize,
    /// Compute tempo estimate; import disables it when the filename already
    /// carries a BPM hint (which wins over the analysis result anyway).
    pub want_bpm: bool,
    /// Compute key estimate; same hint rationale as `want_bpm`.
    pub want_key: bool,
}

impl Default for AnalyzeConfig {
    fn default() -> Self {
        Self {
            max_seconds: MAX_ANALYSIS_SECONDS,
            feature_seconds: MAX_ANALYSIS_SECONDS,
            max_key_frames: 400,
            with_peaks: true,
            threads: 0,
            want_bpm: true,
            want_key: true,
        }
    }
}

// Precomputed FFT-bin -> pitch-class table. Computing log2(freq/440) for every
// spectral bin of every frame was the hottest loop in key estimation (~1.2M
// log2 calls per file). Doing it once per (sample_rate, fft_size) yields the
// exact same chroma sums with zero trig/log work per frame.
type ChromaBinCache = HashMap<(u32, usize), Rc<Vec<i16>>>;

thread_local! {
    static CHROMA_BIN_MAP: RefCell<ChromaBinCache> = RefCell::new(HashMap::new());
}

fn chroma_bin_map(sample_rate: u32, fft_size: usize) -> Rc<Vec<i16>> {
    CHROMA_BIN_MAP.with(|cache| {
        let mut c = cache.borrow_mut();
        if let Some(m) = c.get(&(sample_rate, fft_size)) {
            return Rc::clone(m);
        }
        let bin_freq = sample_rate as f32 / fft_size as f32;
        let mut map = vec![-1i16; fft_size / 2 + 1];
        for (i, slot) in map.iter_mut().enumerate() {
            let freq = i as f32 * bin_freq;
            if !(65.0..=2093.0).contains(&freq) {
                continue;
            }
            let midi = 69.0f32 + 12.0f32 * (freq / 440.0f32).log2();
            let pc = ((midi.round() as i32 % 12) + 12) % 12;
            *slot = pc as i16;
        }
        let rc = Rc::new(map);
        c.insert((sample_rate, fft_size), Rc::clone(&rc));
        rc
    })
}

// Sparse (bin, pitch-class) list for key detection: only bins inside the
// 65..2093 Hz chroma range are visited instead of testing every FFT bin for
// every frame. Built once per (sample_rate, fft_size), in ascending bin order
// so chroma accumulation matches the dense map exactly.
type ChromaSparseCache = HashMap<(u32, usize), Rc<Vec<(u16, u8)>>>;

thread_local! {
    static CHROMA_SPARSE: RefCell<ChromaSparseCache> = RefCell::new(HashMap::new());
}

fn chroma_sparse(sample_rate: u32, fft_size: usize) -> Rc<Vec<(u16, u8)>> {
    CHROMA_SPARSE.with(|cache| {
        let mut c = cache.borrow_mut();
        if let Some(m) = c.get(&(sample_rate, fft_size)) {
            return Rc::clone(m);
        }
        let dense = chroma_bin_map(sample_rate, fft_size);
        let list: Vec<(u16, u8)> = dense
            .iter()
            .enumerate()
            .filter_map(|(i, &pc)| (pc >= 0).then_some((i as u16, pc as u8)))
            .collect();
        let rc = Rc::new(list);
        c.insert((sample_rate, fft_size), Rc::clone(&rc));
        rc
    })
}

/// Mel filterbank and DCT matrix only depend on the sample rate. Caching them
/// per worker thread removes repeated exp/ln/cos tables from every file.
struct FeatureTables {
    mel: MelTable,
    dct: Vec<[f32; MEL_BANDS]>,
}

thread_local! {
    static FEATURE_TABLES: RefCell<HashMap<u32, Rc<FeatureTables>>> = RefCell::new(HashMap::new());
}

fn feature_tables(sample_rate: u32) -> Rc<FeatureTables> {
    FEATURE_TABLES.with(|cache| {
        let mut c = cache.borrow_mut();
        if let Some(t) = c.get(&sample_rate) {
            return Rc::clone(t);
        }
        let fft_bins = 2048 / 2 + 1;
        let mel = mel_weights(sample_rate, fft_bins, MEL_BANDS);
        let dct: Vec<[f32; MEL_BANDS]> = (0..MFCC_COUNT)
            .map(|k| {
                std::array::from_fn(|b| {
                    (std::f32::consts::PI * k as f32 * (b as f32 + 0.5) / MEL_BANDS as f32).cos()
                })
            })
            .collect();
        let rc = Rc::new(FeatureTables { mel, dct });
        c.insert(sample_rate, Rc::clone(&rc));
        rc
    })
}

#[derive(Deserialize)]
pub struct Manifest {
    pub files: Vec<ManifestFile>,
}

#[derive(Deserialize)]
pub struct ManifestFile {
    pub path: String,
    pub name: String,
}

#[derive(Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct Features {
    pub spectral_centroid: f32,
    pub spectral_rolloff: f32,
    pub spectral_flatness: f32,
    pub spectral_spread: f32,
    pub zero_crossing_rate: f32,
    pub rms: f32,
    pub energy: f32,
    pub low_energy_ratio: f32,
    pub low_mid_energy_ratio: f32,
    pub mid_energy_ratio: f32,
    pub high_mid_energy_ratio: f32,
    pub high_energy_ratio: f32,
    pub feature_vector: Vec<f32>,
    // Rich listening descriptors (v2). Serialized into analysis.details; the
    // 12-value feature_vector above stays untouched for archived benchmarks.
    pub mfcc: Vec<f32>,
    pub mfcc_std: Vec<f32>,
    pub log_mel: Vec<f32>,
    pub log_mel_std: Vec<f32>,
    pub spectral_contrast: Vec<f32>,
    pub spectral_flux: f32,
    pub onset_rate: f32,
    pub harmonic_ratio: f32,
    pub pitch_hz: f32,
    pub temporal_centroid: f32,
    pub attack_time: f32,
    pub decay_ratio: f32,
}

/// Counts of the compact rich-descriptor blob stored in `analysis.rich`.
pub const RICH_DIM: usize = 87;
pub const ENV_DIM: usize = 6;
pub const RICH_BLOB_FLOATS: usize = RICH_DIM + ENV_DIM;

/// Envelope descriptors from the stored 0..1 analysis waveform:
/// attack position, tail/mid energy, active span, peak count and crest factor.
/// Shared by the writer (packed into the rich blob) and the listener fallback
/// for libraries that only carry the waveform blob.
pub fn envelope(wave: &[f32]) -> [f32; ENV_DIM] {
    const NEUTRAL: [f32; ENV_DIM] = [0.25, 0.15, 0.2, 0.5, 0.0, 0.1];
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

impl Features {
    /// Listening descriptors in the exact order the engine consumes them.
    /// Non-finite values are preserved so callers can reject malformed rows.
    pub fn listening_values(&self) -> Vec<f32> {
        let mut v = Vec::with_capacity(RICH_DIM);
        v.extend_from_slice(&self.mfcc);
        v.extend_from_slice(&self.mfcc_std);
        v.extend_from_slice(&self.log_mel);
        v.extend_from_slice(&self.log_mel_std);
        v.extend_from_slice(&self.spectral_contrast);
        v.push(self.spectral_flux);
        v.push(self.onset_rate);
        v.push(self.harmonic_ratio);
        v.push((self.pitch_hz / 1000.0).clamp(0.0, 2.0));
        v.push(self.temporal_centroid);
        v.push(self.attack_time);
        v.push(self.decay_ratio);
        v
    }
}

/// Pack the engine-facing descriptor blob: 12 stored features, the 6-value
/// envelope and (when valid) the 87 rich descriptors. Always returns a blob
/// when the 12 base features exist, so the listener never needs to touch the
/// `analysis` table again.
pub fn descriptor_blob(features: &Features, waveform: &[f32]) -> Option<Vec<u8>> {
    if features.feature_vector.len() != store::DESC_FEATURES {
        return None;
    }
    let env = envelope(waveform);
    let listening = features.listening_values();
    let rich = (listening.len() == store::DESC_RICH
        && listening.iter().all(|x| x.is_finite())
        && env.iter().all(|x| x.is_finite()))
    .then_some(listening);
    let mut out = Vec::with_capacity(
        if rich.is_some() {
            store::DESC_RICH_FLOATS
        } else {
            store::DESC_BASE_FLOATS
        } * 4,
    );
    for v in features
        .feature_vector
        .iter()
        .chain(env.iter())
        .chain(rich.iter().flatten())
    {
        out.extend_from_slice(&v.to_le_bytes());
    }
    Some(out)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalyzeResult {
    pub path: String,
    pub name: String,
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub duration: f64,
    pub sample_rate: u32,
    pub bit_rate: u32,
    pub channels: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tag_bpm: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tag_key: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bpm: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub key: Option<String>,
    pub corrupted: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub waveform: Option<Vec<f32>>,
    /// Flat [min0, max0, min1, max1, ...] – compact JSON and direct Float32Array layout.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub peaks: Option<Vec<f32>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub features: Option<Features>,
    #[serde(rename = "elapsedMs")]
    pub elapsed_ms: f64,
}

struct LoftyMeta {
    duration: f64,
    sample_rate: u32,
    bit_rate: u32,
    channels: u32,
    tag_bpm: Option<f64>,
    tag_key: Option<String>,
}

fn probe_with_lofty(path: &str, prefetched: Option<&[u8]>) -> Option<LoftyMeta> {
    use lofty::prelude::*;
    use lofty::tag::ItemKey;
    let tagged = match prefetched {
        // Parsing metadata from bytes already in memory avoids a second file
        // open/seek pass for the dominant WAV path.
        Some(bytes) => lofty::probe::Probe::with_file_type(
            std::io::Cursor::new(bytes),
            lofty::file::FileType::Wav,
        )
        .read()
        .ok()?,
        None => lofty::read_from_path(path).ok()?,
    };
    let props = tagged.properties();
    let mut tag_bpm = None;
    let mut tag_key = None;
    for tag in tagged.tags() {
        for item in tag.items() {
            let value = item.value().text();
            match item.key() {
                ItemKey::Bpm | ItemKey::IntegerBpm => {
                    if tag_bpm.is_none()
                        && let Some(text) = value
                    {
                        let cleaned: String = text
                            .chars()
                            .take_while(|c| c.is_ascii_digit() || *c == '.')
                            .collect();
                        if let Ok(v) = cleaned.parse::<f64>()
                            && v > 0.0
                        {
                            tag_bpm = Some(v);
                        }
                    }
                }
                ItemKey::InitialKey if tag_key.is_none() => {
                    if let Some(text) = value {
                        let t = text.trim();
                        if !t.is_empty() {
                            tag_key = Some(t.to_string());
                        }
                    }
                }
                _ => {}
            }
        }
    }
    Some(LoftyMeta {
        duration: props.duration().as_secs_f64(),
        sample_rate: props.sample_rate().unwrap_or(0),
        bit_rate: props
            .audio_bitrate()
            .or_else(|| props.overall_bitrate())
            .unwrap_or(0)
            * 1000,
        channels: props.channels().unwrap_or(0) as u32,
        tag_bpm,
        tag_key,
    })
}

pub fn compute_waveform(samples: &[f32]) -> Option<Vec<f32>> {
    let block = samples.len() / WAVEFORM_POINTS;
    if block == 0 {
        return None;
    }
    let mut waveform = Vec::with_capacity(WAVEFORM_POINTS);
    for i in 0..WAVEFORM_POINTS {
        let start = i * block;
        let mut sum = 0.0f32;
        for &s in &samples[start..start + block] {
            sum += s.abs();
        }
        waveform.push(sum / block as f32);
    }
    let max = waveform.iter().cloned().fold(0.0f32, f32::max);
    if max > 0.0 {
        for v in waveform.iter_mut() {
            *v /= max;
        }
    }
    Some(waveform)
}

/// Returns flat [min0, max0, min1, max1, ...].
pub fn compute_peaks(samples: &[f32]) -> Option<Vec<f32>> {
    let block = samples.len() / PEAK_POINTS;
    if block == 0 {
        return None;
    }
    let mut peaks = Vec::with_capacity(PEAK_POINTS * 2);
    for i in 0..PEAK_POINTS {
        let start = i * block;
        let mut min = f32::INFINITY;
        let mut max = f32::NEG_INFINITY;
        for &s in &samples[start..start + block] {
            if s < min {
                min = s;
            }
            if s > max {
                max = s;
            }
        }
        if !min.is_finite() {
            min = 0.0;
        }
        if !max.is_finite() {
            max = 0.0;
        }
        peaks.push(min);
        peaks.push(max);
    }
    Some(peaks)
}

const MEL_BANDS: usize = 24;
const MFCC_COUNT: usize = 13;
const CONTRAST_BANDS: usize = 6;

fn hz_to_mel(hz: f32) -> f32 {
    2595.0 * (1.0 + hz / 700.0).log10()
}

fn mel_to_hz(mel: f32) -> f32 {
    700.0 * (10f32.powf(mel / 2595.0) - 1.0)
}

/// Packed sparse triangular mel filterbank transposed by FFT bin: entries for
/// bin `i` live in `band[off[i]..off[i+1]]` (at most two), so the per-frame
/// mel accumulation walks contiguous arrays without per-bin Vec indirection.
struct MelTable {
    off: Vec<u32>,
    band: Vec<u8>,
    weight: Vec<f32>,
}

fn mel_weights(sample_rate: u32, fft_bins: usize, bands: usize) -> MelTable {
    let nyquist = sample_rate as f32 / 2.0;
    let f_min = 30.0f32.min(nyquist * 0.1).max(10.0);
    let f_max = 16000.0f32.min(nyquist * 0.95);
    let mut off = Vec::with_capacity(fft_bins + 1);
    let mut band_out = Vec::new();
    let mut weight_out = Vec::new();
    if f_max <= f_min {
        off.resize(fft_bins + 1, 0);
        return MelTable {
            off,
            band: band_out,
            weight: weight_out,
        };
    }
    let mel_min = hz_to_mel(f_min);
    let mel_max = hz_to_mel(f_max);
    let centers: Vec<f32> = (0..bands)
        .map(|b| mel_to_hz(mel_min + (mel_max - mel_min) * b as f32 / (bands - 1) as f32))
        .collect();
    let edges: Vec<f32> = (0..bands + 2)
        .map(|i| mel_to_hz(mel_min + (mel_max - mel_min) * (i as f32 - 1.0) / (bands - 1) as f32))
        .collect();
    let bin_hz = 2.0 * nyquist / fft_bins as f32;
    for bin in 0..fft_bins {
        let freq = bin as f32 * bin_hz;
        if freq >= f_min && freq <= f_max {
            let center_idx = centers.partition_point(|&c| c < freq).min(bands - 1);
            for b in center_idx.saturating_sub(1)..=(center_idx + 1).min(bands - 1) {
                let (left, center, right) = (edges[b], centers[b], edges[b + 2]);
                if freq < left || freq > right {
                    continue;
                }
                let w = if freq <= center {
                    if center > left {
                        (freq - left) / (center - left)
                    } else {
                        0.0
                    }
                } else if right > center {
                    (right - freq) / (right - center)
                } else {
                    0.0
                };
                if w > 0.0 {
                    band_out.push(b as u8);
                    weight_out.push(w);
                }
            }
        }
        off.push(weight_out.len() as u32);
    }
    off.insert(0, 0);
    MelTable {
        off,
        band: band_out,
        weight: weight_out,
    }
}

/// Autocorrelation pitch salience on the loudest window: returns
/// (harmonic ratio 0..1, estimated frequency in Hz).
fn harmonicity(samples: &[f32], sample_rate: u32) -> (f32, f32) {
    if samples.len() < 2048 {
        return (0.0, 0.0);
    }
    let sr = sample_rate as usize;
    let scan_limit = samples.len().min(sr.saturating_mul(10).max(4096));
    let block = 4096.min(scan_limit);
    if block < 1024 {
        return (0.0, 0.0);
    }
    let hop = (block / 2).max(1);
    let mut best_pos = 0usize;
    let mut best_energy = -1.0f32;
    let mut pos = 0usize;
    while pos + block <= scan_limit {
        let e: f32 = samples[pos..pos + block].iter().map(|v| v * v).sum();
        if e > best_energy {
            best_energy = e;
            best_pos = pos;
        }
        pos += hop;
    }
    if best_energy <= 1e-9 {
        return (0.0, 0.0);
    }
    let step = if sample_rate >= 32000 { 2usize } else { 1usize };
    let seg: Vec<f32> = samples[best_pos..best_pos + block]
        .iter()
        .step_by(step)
        .copied()
        .collect();
    let n = seg.len();
    if n < 64 {
        return (0.0, 0.0);
    }
    let mean = seg.iter().sum::<f32>() / n as f32;
    let x: Vec<f32> = seg.iter().map(|v| v - mean).collect();
    let energy: f32 = x.iter().map(|v| v * v).sum();
    if energy <= 1e-9 {
        return (0.0, 0.0);
    }
    let sr_eff = sample_rate as f32 / step as f32;
    let min_lag = ((sr_eff / 2000.0).floor() as usize).max(2);
    let max_lag = ((sr_eff / 40.0).ceil() as usize).min(n / 2);
    if max_lag <= min_lag {
        return (0.0, 0.0);
    }
    let mut best_r = 0.0f32;
    let mut best_lag = min_lag;
    for lag in min_lag..=max_lag {
        let mut sum = 0.0f32;
        for i in 0..(n - lag) {
            sum += x[i] * x[i + lag];
        }
        let r = sum / energy;
        if r > best_r {
            best_r = r;
            best_lag = lag;
        }
    }
    let pitch = sr_eff / best_lag as f32;
    (best_r.clamp(0.0, 1.0), pitch)
}

pub fn compute_features(samples: &[f32], sample_rate: u32) -> Features {
    let buffer_size = 2048usize;
    let hop_size = 1024usize;
    let mut out = Features::default();
    if samples.len() < buffer_size {
        return out;
    }
    let plan = feature_plan();
    let frame_count = (samples.len() - buffer_size) / hop_size + 1;
    let sr = sample_rate as f32;
    let bin_freq = sr / buffer_size as f32;
    let fft_bins = buffer_size / 2 + 1;
    let tables = feature_tables(sample_rate);
    let mel = &tables.mel;
    let dct = &tables.dct;
    let contrast_edges = [0.0f32, 150.0, 400.0, 1000.0, 2500.0, 6000.0, sr / 2.0 + 1.0];
    // Per-bin lookup tables computed once: bin centre frequency, spectral
    // contrast band (-1 = outside) and energy band index. Replaces two
    // per-frame passes and a six-way range scan per bin with table loads,
    // while preserving the exact accumulation order of every sum.
    let bin_freqs: Vec<f32> = (0..fft_bins).map(|i| i as f32 * bin_freq).collect();
    let contrast_of: Vec<i8> = bin_freqs
        .iter()
        .map(|&freq| {
            contrast_edges
                .windows(2)
                .position(|w| freq >= w[0] && freq < w[1])
                .map_or(-1, |cb| cb as i8)
        })
        .collect();
    let band_of: Vec<u8> = bin_freqs
        .iter()
        .map(|&freq| {
            if freq < 250.0 {
                0
            } else if freq < 1000.0 {
                1
            } else if freq < 4000.0 {
                2
            } else if freq < 8000.0 {
                3
            } else {
                4
            }
        })
        .collect();

    let mut sum_centroid = 0.0f32;
    let mut sum_rolloff = 0.0f32;
    let mut sum_flatness = 0.0f32;
    let mut sum_spread = 0.0f32;
    let mut sum_zcr = 0.0f32;
    let mut sum_rms = 0.0f32;
    let mut sum_energy = 0.0f32;
    let mut sum_low = 0.0f32;
    let mut sum_low_mid = 0.0f32;
    let mut sum_mid = 0.0f32;
    let mut sum_high_mid = 0.0f32;
    let mut sum_high = 0.0f32;
    let mut sum_band = 0.0f32;

    let mut sum_mel = [0f64; MEL_BANDS];
    let mut sumsq_mel = [0f64; MEL_BANDS];
    let mut sum_mfcc = [0f64; MFCC_COUNT];
    let mut sumsq_mfcc = [0f64; MFCC_COUNT];
    let mut sum_contrast = [0f64; CONTRAST_BANDS];
    let mut count_contrast = [0f64; CONTRAST_BANDS];
    let mut flux_series: Vec<f32> = Vec::with_capacity(frame_count);
    let mut frame_energy: Vec<f32> = Vec::with_capacity(frame_count);
    let mut sum_flux = 0.0f32;
    let mut flux_count = 0usize;

    let mut re = vec![0.0f32; buffer_size];
    let mut im = vec![0.0f32; buffer_size];
    let mut mag = vec![0.0f32; buffer_size / 2 + 1];
    let mut prev_mag = vec![0.0f32; fft_bins];

    for f in 0..frame_count {
        let frame = &samples[f * hop_size..f * hop_size + buffer_size];
        plan.magnitude(frame, &mut re, &mut im, &mut mag);
        let mag = &mag;
        let bins = mag.len();

        let mut mag_sum = 0.0f32;
        let mut mag_freq_sum = 0.0f32;
        let mut power_sum = 0.0f32;
        let mut log_sum = 0.0f32;
        let mut energy_total = 0.0f32;
        let mut mel_energy = [0.0f32; MEL_BANDS];
        let mut band_max = [0.0f32; CONTRAST_BANDS];
        let mut band_min = [f32::MAX; CONTRAST_BANDS];
        let mut band_seen = [false; CONTRAST_BANDS];
        let mut flux_sum = 0.0f32;
        let mut low = 0.0f32;
        let mut low_mid = 0.0f32;
        let mut mid = 0.0f32;
        let mut high_mid = 0.0f32;
        let mut high = 0.0f32;
        for (i, &m) in mag.iter().enumerate() {
            let freq = bin_freqs[i];
            mag_sum += m;
            mag_freq_sum += freq * m;
            let p = m * m;
            power_sum += p;
            log_sum += (p + 1e-20).ln();
            energy_total += p;
            let (ms, me) = (mel.off[i] as usize, mel.off[i + 1] as usize);
            for e in ms..me {
                mel_energy[mel.band[e] as usize] += mel.weight[e] * p;
            }
            let cb = contrast_of[i];
            if cb >= 0 {
                let cb = cb as usize;
                band_seen[cb] = true;
                if p > band_max[cb] {
                    band_max[cb] = p;
                }
                if p < band_min[cb] {
                    band_min[cb] = p;
                }
            }
            match band_of[i] {
                0 => low += p,
                1 => low_mid += p,
                2 => mid += p,
                3 => high_mid += p,
                _ => high += p,
            }
            if f > 0 {
                let d = m - prev_mag[i];
                if d > 0.0 {
                    flux_sum += d;
                }
            }
            prev_mag[i] = m;
        }
        let centroid = if mag_sum > 0.0 {
            mag_freq_sum / mag_sum
        } else {
            0.0
        };
        sum_centroid += centroid;

        // 85% rolloff (energy based) and spectral spread share one pass over
        // the magnitude bins; the accumulators are independent, so the result
        // is bit-identical to the two separate loops.
        let mut cum = 0.0f32;
        let roll_target = 0.85 * energy_total;
        let mut rolloff = 0.0f32;
        let mut roll_found = false;
        let mut spread_num = 0.0f32;
        for (i, &m) in mag.iter().enumerate() {
            if !roll_found {
                cum += m * m;
                if cum >= roll_target {
                    rolloff = bin_freqs[i];
                    roll_found = true;
                }
            }
            let d = bin_freqs[i] - centroid;
            spread_num += d * d * m;
        }
        sum_rolloff += rolloff;

        let arith = power_sum / bins as f32;
        let geom = (log_sum / bins as f32).exp();
        sum_flatness += if arith > 0.0 {
            (geom / arith).clamp(0.0, 1.0)
        } else {
            0.0
        };

        sum_spread += if mag_sum > 0.0 {
            (spread_num / mag_sum).sqrt()
        } else {
            0.0
        };

        sum_low += low;
        sum_low_mid += low_mid;
        sum_mid += mid;
        sum_high_mid += high_mid;
        sum_high += high;
        sum_band += energy_total;

        // Time-domain features.
        let mut zc = 0usize;
        let mut sq = 0.0f32;
        let mut prev = frame[0];
        for &s in frame.iter() {
            if (s >= 0.0) != (prev >= 0.0) {
                zc += 1;
            }
            prev = s;
            sq += s * s;
        }
        sum_zcr += zc as f32 / (buffer_size - 1) as f32;
        sum_rms += (sq / buffer_size as f32).sqrt();
        sum_energy += sq;
        frame_energy.push(sq);

        // Log-mel + MFCC per frame.
        let mut log_mel = [0f32; MEL_BANDS];
        for b in 0..MEL_BANDS {
            let e = (mel_energy[b] + 1e-12).ln();
            log_mel[b] = e;
            sum_mel[b] += e as f64;
            sumsq_mel[b] += (e * e) as f64;
        }
        for k in 0..MFCC_COUNT {
            let mut c = 0.0f32;
            for b in 0..MEL_BANDS {
                c += log_mel[b] * dct[k][b];
            }
            sum_mfcc[k] += c as f64;
            sumsq_mfcc[k] += (c * c) as f64;
        }
        for cb in 0..CONTRAST_BANDS {
            if band_seen[cb] {
                let hi = band_max[cb];
                let lo = band_min[cb];
                let c = if hi + lo > 1e-18 {
                    ((hi - lo) / (hi + lo)).clamp(0.0, 1.0)
                } else {
                    0.0
                };
                sum_contrast[cb] += c as f64;
                count_contrast[cb] += 1.0;
            }
        }
        if f > 0 {
            let flux = flux_sum / (mag_sum + 1e-6);
            flux_series.push(flux);
            sum_flux += flux;
            flux_count += 1;
        }
    }

    let n = frame_count as f32;
    out.spectral_centroid = sum_centroid / n;
    out.spectral_rolloff = sum_rolloff / n;
    out.spectral_flatness = sum_flatness / n;
    out.spectral_spread = sum_spread / n;
    out.zero_crossing_rate = sum_zcr / n;
    out.rms = sum_rms / n;
    out.energy = sum_energy / n;

    let band_total = if sum_band > 0.0 { sum_band } else { 1.0 };
    out.low_energy_ratio = sum_low / band_total;
    out.low_mid_energy_ratio = sum_low_mid / band_total;
    out.mid_energy_ratio = sum_mid / band_total;
    out.high_mid_energy_ratio = sum_high_mid / band_total;
    out.high_energy_ratio = sum_high / band_total;

    let nyquist = sr / 2.0;
    out.feature_vector = vec![
        out.spectral_centroid / nyquist,
        out.spectral_rolloff / nyquist,
        out.spectral_flatness,
        out.spectral_spread / nyquist,
        (out.zero_crossing_rate / 0.5).min(1.0),
        out.rms,
        (out.energy / 1000.0).min(1.0),
        out.low_energy_ratio,
        out.low_mid_energy_ratio,
        out.mid_energy_ratio,
        out.high_mid_energy_ratio,
        out.high_energy_ratio,
    ];

    let nf = frame_count as f64;
    out.log_mel = sum_mel.iter().map(|v| (v / nf) as f32).collect();
    out.log_mel_std = (0..MEL_BANDS)
        .map(|b| {
            let mean = sum_mel[b] / nf;
            (sumsq_mel[b] / nf - mean * mean).max(0.0).sqrt() as f32
        })
        .collect();
    out.mfcc = sum_mfcc.iter().map(|v| (v / nf) as f32).collect();
    out.mfcc_std = (0..MFCC_COUNT)
        .map(|k| {
            let mean = sum_mfcc[k] / nf;
            (sumsq_mfcc[k] / nf - mean * mean).max(0.0).sqrt() as f32
        })
        .collect();
    out.spectral_contrast = (0..CONTRAST_BANDS)
        .map(|b| {
            if count_contrast[b] > 0.0 {
                (sum_contrast[b] / count_contrast[b]) as f32
            } else {
                0.0
            }
        })
        .collect();

    if flux_count > 0 {
        let mean = sum_flux / flux_count as f32;
        let var = flux_series
            .iter()
            .map(|v| {
                let d = *v - mean;
                d * d
            })
            .sum::<f32>()
            / flux_count as f32;
        let threshold = mean + var.sqrt().max(mean * 0.1);
        let mut onsets = 0usize;
        for i in 1..flux_series.len().saturating_sub(1) {
            let v = flux_series[i];
            if v > threshold && v >= flux_series[i - 1] && v > flux_series[i + 1] {
                onsets += 1;
            }
        }
        let seconds = samples.len() as f32 / sr;
        out.onset_rate = if seconds > 0.0 {
            onsets as f32 / seconds
        } else {
            0.0
        };
        out.spectral_flux = mean;
    }

    // Temporal shape from the frame energy curve.
    let e_sum: f32 = frame_energy.iter().sum();
    if e_sum > 1e-9 {
        let mut peak_i = 0usize;
        let mut peak = 0f32;
        let mut weighted = 0f32;
        for (i, &e) in frame_energy.iter().enumerate() {
            if e > peak {
                peak = e;
                peak_i = i;
            }
            weighted += i as f32 * e;
        }
        out.temporal_centroid = weighted / (e_sum * frame_count.max(1) as f32);
        out.attack_time = peak_i as f32 / frame_count.max(1) as f32;
        let third = (frame_count / 3).max(1);
        let tail: f32 = frame_energy[frame_count.saturating_sub(third)..]
            .iter()
            .sum::<f32>()
            / third as f32;
        out.decay_ratio = if peak > 1e-9 {
            (tail / peak).clamp(0.0, 1.0)
        } else {
            0.0
        };
    }
    let (harmonic, pitch) = harmonicity(samples, sample_rate);
    out.harmonic_ratio = harmonic;
    out.pitch_hz = pitch;
    out
}

/// Tempo estimation via spectral-flux onset envelope + autocorrelation.
pub fn estimate_bpm(samples: &[f32], sample_rate: u32) -> Option<f64> {
    let n = 1024usize;
    let hop = 512usize;
    if samples.len() < n + hop * 8 {
        return None;
    }
    let sr = sample_rate as f32;
    let plan = tempo_plan();
    let frame_count = (samples.len() - n) / hop + 1;
    if frame_count < 180 {
        return None;
    }
    let fps = sr / hop as f32;
    let mut re = vec![0.0f32; n];
    let mut im = vec![0.0f32; n];
    let mut mag = vec![0.0f32; n / 2 + 1];
    let mut prev_mag = vec![0.0f32; n / 2 + 1];
    let mut flux = Vec::with_capacity(frame_count);
    for f in 0..frame_count {
        let frame = &samples[f * hop..f * hop + n];
        plan.magnitude(frame, &mut re, &mut im, &mut mag);
        let mut diff = 0.0f32;
        for i in 0..mag.len() {
            let d = mag[i] - prev_mag[i];
            if d > 0.0 {
                diff += d;
            }
        }
        flux.push(diff / mag.len() as f32);
        prev_mag.copy_from_slice(&mag);
    }
    // Remove local mean and half-wave rectify.
    let win = 16usize;
    let mut envelope = vec![0.0f32; flux.len()];
    let mut prefix = vec![0.0f64; flux.len() + 1];
    for (i, &v) in flux.iter().enumerate() {
        prefix[i + 1] = prefix[i] + v as f64;
    }
    for i in 0..flux.len() {
        let lo = i.saturating_sub(win);
        let hi = (i + win + 1).min(flux.len());
        let mean = (prefix[hi] - prefix[lo]) / (hi - lo) as f64;
        envelope[i] = (flux[i] as f64 - mean).max(0.0) as f32;
    }

    // Autocorrelation for lags corresponding to 60..200 BPM.
    let lag_min = (fps * 60.0 / 200.0).floor() as usize;
    let lag_max = ((fps * 60.0 / 60.0).ceil() as usize).min(envelope.len() / 2);
    if lag_max <= lag_min {
        return None;
    }
    let mut ac = vec![0.0f64; lag_max + 1];
    let zero_lag: f64 = envelope.iter().map(|&v| v as f64 * v as f64).sum();
    if zero_lag <= 1e-12 {
        return None;
    }
    for lag in lag_min..=lag_max {
        let mut s = 0.0f64;
        for i in 0..envelope.len() - lag {
            s += envelope[i] as f64 * envelope[i + lag] as f64;
        }
        ac[lag] = s / zero_lag;
    }
    let mut best_lag = 0usize;
    let mut best_score = 0.0f64;
    for lag in lag_min..=lag_max {
        let mut score = ac[lag];
        if lag * 2 <= lag_max {
            score += 0.5 * ac[lag * 2];
        }
        if lag * 3 <= lag_max {
            score += 0.25 * ac[lag * 3];
        }
        if score > best_score {
            best_score = score;
            best_lag = lag;
        }
    }
    if best_lag == 0 || best_score < 0.08 {
        return None;
    }
    // Parabolic refinement around the chosen lag.
    let mut refined = best_lag as f64;
    if best_lag > lag_min && best_lag < lag_max {
        let a = ac[best_lag - 1];
        let b = ac[best_lag];
        let c = ac[best_lag + 1];
        let denom = a - 2.0 * b + c;
        if denom.abs() > 1e-12 {
            refined += 0.5 * (a - c) / denom;
        }
    }
    let bpm = 60.0 * fps as f64 / refined;
    if (40.0..=300.0).contains(&bpm) {
        Some((bpm * 10.0).round() / 10.0)
    } else {
        None
    }
}

const MAJOR_PROFILE: [f32; 12] = [
    6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88,
];
const MINOR_PROFILE: [f32; 12] = [
    6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17,
];
const NOTE_NAMES: [&str; 12] = [
    "C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B",
];

#[allow(dead_code)]
pub fn estimate_key(samples: &[f32], sample_rate: u32) -> Option<String> {
    estimate_key_with_frames(samples, sample_rate, 400)
}

pub fn estimate_key_with_frames(
    samples: &[f32],
    sample_rate: u32,
    max_frames: usize,
) -> Option<String> {
    let n = 4096usize;
    let hop = 2048usize;
    if samples.len() < n {
        return None;
    }
    let plan = pitch_plan();
    // Keep the zero-padded 16384-point FFT so frequency resolution (and therefore
    // key accuracy on 48 kHz material) is unchanged; only the per-bin log2 mapping
    // is precomputed and the frame count is bounded.
    let fft_size = 16384usize;
    let avail_frames = (samples.len() - n) / hop + 1;
    let frame_count = avail_frames.min(max_frames.max(1));
    // Spread frames evenly across the available audio when subsampling so long
    // loops aren't judged solely by their first few seconds; identity when fitting.
    let even_spread = frame_count < avail_frames;
    let bins = chroma_sparse(sample_rate, fft_size);
    let mut re: Vec<f32> = vec![0.0; fft_size];
    let mut im: Vec<f32> = vec![0.0; fft_size];
    let mut chroma = [0.0f32; 12];
    for f in 0..frame_count {
        let frame_idx = if even_spread {
            (f * avail_frames) / frame_count
        } else {
            f
        };
        let base = frame_idx * hop;
        let frame = &samples[base..base + n];
        plan.sparse_power(frame, &mut re, &mut im, &bins, &mut chroma);
    }
    let total: f32 = chroma.iter().sum();
    if total <= 1e-9 {
        return None;
    }
    for c in chroma.iter_mut() {
        *c /= total;
    }
    let mut best_score = f32::NEG_INFINITY;
    let mut best_root = 0usize;
    let mut best_minor = false;
    for root in 0..12 {
        for (minor, profile) in [(false, &MAJOR_PROFILE), (true, &MINOR_PROFILE)] {
            let mut score = 0.0f32;
            for i in 0..12 {
                score += chroma[(root + i) % 12] * profile[i];
            }
            if score > best_score {
                best_score = score;
                best_root = root;
                best_minor = minor;
            }
        }
    }
    Some(format!(
        "{}{}",
        NOTE_NAMES[best_root],
        if best_minor { "min" } else { "maj" }
    ))
}

fn analyze_one_inner(
    file: &ManifestFile,
    cfg: &AnalyzeConfig,
    prefetched: Option<&[u8]>,
) -> AnalyzeResult {
    let started = Instant::now();
    let mut result = AnalyzeResult {
        path: file.path.clone(),
        name: file.name.clone(),
        ok: true,
        error: None,
        duration: 0.0,
        sample_rate: 0,
        bit_rate: 0,
        channels: 0,
        tag_bpm: None,
        tag_key: None,
        bpm: None,
        key: None,
        corrupted: false,
        waveform: None,
        peaks: None,
        features: None,
        elapsed_ms: 0.0,
    };

    let ext = std::path::Path::new(&file.name)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();

    let mut samples: Option<(Vec<f32>, u32)> = None;

    if ext == "wav" {
        let decoded = match prefetched {
            Some(bytes) => decode_wav_bytes(bytes, cfg.max_seconds),
            None => decode_wav(&file.path, cfg.max_seconds),
        };
        match decoded {
            Ok(wav) => {
                result.duration = wav.duration;
                result.sample_rate = wav.sample_rate;
                result.bit_rate = wav.bit_rate;
                result.channels = wav.channels as u32;
                samples = Some((wav.samples, wav.sample_rate));
            }
            Err(err) => {
                if let Some(meta) = probe_with_lofty(&file.path, prefetched) {
                    result.duration = meta.duration;
                    result.sample_rate = meta.sample_rate;
                    result.bit_rate = meta.bit_rate;
                    result.channels = meta.channels;
                    result.tag_bpm = meta.tag_bpm;
                    result.tag_key = meta.tag_key;
                } else {
                    result.ok = false;
                    result.error = Some(err);
                }
            }
        }
        // Tag metadata for WAV (LIST INFO / ID3 chunks) via lofty; only
        // needed when tempo/key are not already supplied by the filename.
        if result.ok
            && (cfg.want_bpm || cfg.want_key)
            && result.tag_bpm.is_none()
            && result.tag_key.is_none()
            && let Some(meta) = probe_with_lofty(&file.path, prefetched)
        {
            result.tag_bpm = meta.tag_bpm;
            result.tag_key = meta.tag_key;
        }
    } else {
        match probe_with_lofty(&file.path, None) {
            Some(meta) => {
                result.duration = meta.duration;
                result.sample_rate = meta.sample_rate;
                result.bit_rate = meta.bit_rate;
                result.channels = meta.channels;
                result.tag_bpm = meta.tag_bpm;
                result.tag_key = meta.tag_key;
            }
            None => {
                // Fall back to symphonia for duration-less probing.
                result.ok = false;
                result.error = Some("unsupported or unreadable audio file".into());
            }
        }
    }
    if samples.is_none() {
        match decode_mono(std::path::Path::new(&file.path), cfg.max_seconds) {
            Ok(d) => {
                result.ok = true;
                result.error = None;
                result.sample_rate = d.rate;
                result.channels = d.channels as u32;
                if result.duration <= 0.0 {
                    result.duration = d.duration;
                }
                samples = Some((d.pcm, d.rate));
            }
            Err(e) => {
                result.ok = false;
                result.corrupted = true;
                result.error = Some(e.to_string());
            }
        }
    }

    if result.duration <= 0.0 && result.sample_rate == 0 {
        result.corrupted = true;
    }

    if result.ok
        && let Some((mono, sr)) = samples.as_ref()
    {
        // Truncated/corrupted compressed files often probe a full header duration
        // via lofty while decoding only a tiny amount of PCM. Compare decoded
        // length against min(declared_duration, decode_window) so long files
        // intentionally decoded with a shorter window are NOT marked corrupt.
        let expected = result.duration.min(cfg.max_seconds);
        if *sr > 0 && expected > 0.5 {
            let decoded_seconds = mono.len() as f64 / *sr as f64;
            if decoded_seconds < expected * 0.25 {
                result.corrupted = true;
            }
        }
        let feature_cap = (*sr as f64 * cfg.feature_seconds) as usize;
        let feature_samples: &[f32] = if feature_cap > 0 && mono.len() > feature_cap {
            &mono[..feature_cap]
        } else {
            mono.as_slice()
        };
        if *sr > 0 && !mono.is_empty() {
            result.waveform =
                compute_waveform(mono).or_else(|| Some(mono.iter().map(|v| v.abs()).collect()));
            if cfg.with_peaks {
                result.peaks = compute_peaks(mono);
            }
            let features = compute_features(feature_samples, *sr);
            if mono.len() >= 4096 {
                if cfg.want_bpm {
                    result.bpm = estimate_bpm(feature_samples, *sr);
                }
                if cfg.want_key {
                    result.key = estimate_key_with_frames(feature_samples, *sr, cfg.max_key_frames);
                }
            }
            result.features = Some(features);
        }
    }
    result.elapsed_ms = started.elapsed().as_secs_f64() * 1000.0;
    result
}

fn panic_message(payload: Box<dyn std::any::Any + Send>) -> String {
    if let Some(s) = payload.downcast_ref::<&str>() {
        (*s).to_string()
    } else if let Some(s) = payload.downcast_ref::<String>() {
        s.clone()
    } else {
        "unknown panic".into()
    }
}

/// Analyze one file with panic isolation: a malformed file that triggers a decoder
/// or DSP panic is reported as corrupted instead of killing the whole batch.
pub fn analyze_one_safe(file: &ManifestFile, cfg: &AnalyzeConfig) -> AnalyzeResult {
    analyze_one_guarded(file, cfg, None)
}

/// Variant for callers that already hold the whole file (the importer reads it
/// once for hashing); WAV decoding then works from memory instead of re-opening.
pub fn analyze_one_prefetched(
    file: &ManifestFile,
    cfg: &AnalyzeConfig,
    bytes: &[u8],
) -> AnalyzeResult {
    analyze_one_guarded(file, cfg, Some(bytes))
}

fn analyze_one_guarded(
    file: &ManifestFile,
    cfg: &AnalyzeConfig,
    prefetched: Option<&[u8]>,
) -> AnalyzeResult {
    let started = Instant::now();
    match catch_unwind(AssertUnwindSafe(|| {
        analyze_one_inner(file, cfg, prefetched)
    })) {
        Ok(r) => r,
        Err(payload) => AnalyzeResult {
            path: file.path.clone(),
            name: file.name.clone(),
            ok: false,
            error: Some(
                format!("analysis panicked: {}", panic_message(payload))
                    .chars()
                    .take(200)
                    .collect(),
            ),
            duration: 0.0,
            sample_rate: 0,
            bit_rate: 0,
            channels: 0,
            tag_bpm: None,
            tag_key: None,
            bpm: None,
            key: None,
            corrupted: true,
            waveform: None,
            peaks: None,
            features: None,
            elapsed_ms: started.elapsed().as_secs_f64() * 1000.0,
        },
    }
}

fn build_pool(threads: usize) -> Result<rayon::ThreadPool, String> {
    let mut b = rayon::ThreadPoolBuilder::new();
    if threads > 0 {
        b = b.num_threads(threads);
    }
    b.build()
        .map_err(|e| format!("cannot build thread pool: {e}"))
}

pub fn run_analyze(cfg: &AnalyzeConfig) -> Result<(), String> {
    let started = Instant::now();
    let mut input = String::new();
    std::io::stdin()
        .read_to_string(&mut input)
        .map_err(|e| e.to_string())?;
    let manifest: Manifest =
        serde_json::from_str(&input).map_err(|e| format!("invalid manifest: {e}"))?;
    use rayon::prelude::*;
    let pool = build_pool(cfg.threads)?;
    let results: Vec<AnalyzeResult> = pool.install(|| {
        manifest
            .files
            .par_iter()
            .map(|f| analyze_one_safe(f, cfg))
            .collect()
    });
    let out = serde_json::json!({
        "version": 1,
        "count": results.len(),
        "elapsedMs": started.elapsed().as_secs_f64() * 1000.0,
        "results": results,
    });
    println!(
        "{}",
        serde_json::to_string(&out).map_err(|e| e.to_string())?
    );
    Ok(())
}

/// Streaming NDJSON mode:
///   stdin  : one JSON object `{"path":"...","name":"..."}` per line
///   stdout : `{"type":"result","result":{...}}` lines as items finish + final `{"type":"done",...}`
/// Uses a bounded channel from a stdin reader thread so producer/consumer stay in
/// sync (backpressure) and memory never grows with library size. Writes each result
/// as soon as it completes for low-latency incremental ingestion.
pub fn run_analyze_stream(cfg: &AnalyzeConfig) -> Result<(), String> {
    use rayon::prelude::*;
    let started = Instant::now();
    let pool = build_pool(cfg.threads)?;
    let stdin = std::io::stdin();
    let (tx, rx) = std::sync::mpsc::sync_channel::<ManifestFile>(512);
    let (out_tx, out_rx) = std::sync::mpsc::channel::<String>();

    let reader = std::thread::spawn(move || {
        let lock = stdin.lock();
        for line in std::io::BufReader::new(lock).lines() {
            let Ok(line) = line else { break };
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            if let Ok(f) = serde_json::from_str::<ManifestFile>(trimmed)
                && tx.send(f).is_err()
            {
                break;
            }
        }
        // tx dropped here → workers finish remaining queued items and exit
    });

    let writer = std::thread::spawn(move || {
        let stdout = std::io::stdout();
        let mut w = BufWriter::new(stdout.lock());
        let mut count = 0u64;
        let mut ok_count = 0u64;
        let mut last_flush = Instant::now();
        let mut downstream_closed = false;
        for line in out_rx {
            if line.contains("\"ok\":true") {
                ok_count += 1;
            }
            let raw = format!("{{\"type\":\"result\",\"result\":{}}}\n", line);
            if !downstream_closed && w.write_all(raw.as_bytes()).is_err() {
                downstream_closed = true;
            }
            count += 1;
            if !downstream_closed
                && (count.is_multiple_of(64) || last_flush.elapsed().as_millis() >= 100)
            {
                if w.flush().is_err() {
                    downstream_closed = true;
                }
                last_flush = Instant::now();
            }
        }
        if !downstream_closed {
            let done = serde_json::json!({
                "type": "done",
                "count": count,
                "okCount": ok_count,
                "elapsedMs": started.elapsed().as_secs_f64() * 1000.0,
            });
            if let Ok(s) = serde_json::to_string(&done) {
                let _ = writeln!(w, "{}", s);
            }
        }
        let _ = w.flush();
        (count, ok_count)
    });

    pool.install(|| {
        rx.into_iter().par_bridge().for_each(|file| {
            let r = analyze_one_safe(&file, cfg);
            if let Ok(s) = serde_json::to_string(&r) {
                let _ = out_tx.send(s);
            }
        });
    });
    drop(out_tx);
    let _ = reader.join();
    let _ = writer.join();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f32::consts::PI;

    #[test]
    fn prefetched_analysis_matches_path_analysis() {
        // 1 second 16-bit mono sine, written to a temp file.
        let sr = 44100u32;
        let frames = sr as usize;
        let mut data = Vec::with_capacity(frames * 2);
        for i in 0..frames {
            let v = ((i as f32 / sr as f32 * 2.0 * PI * 330.0).sin() * 12000.0) as i16;
            data.extend_from_slice(&v.to_le_bytes());
        }
        let mut wav = Vec::new();
        wav.extend_from_slice(b"RIFF");
        wav.extend_from_slice(&(36u32 + data.len() as u32).to_le_bytes());
        wav.extend_from_slice(b"WAVEfmt ");
        wav.extend_from_slice(&16u32.to_le_bytes());
        wav.extend_from_slice(&1u16.to_le_bytes());
        wav.extend_from_slice(&1u16.to_le_bytes());
        wav.extend_from_slice(&sr.to_le_bytes());
        wav.extend_from_slice(&(sr * 2).to_le_bytes());
        wav.extend_from_slice(&2u16.to_le_bytes());
        wav.extend_from_slice(&16u16.to_le_bytes());
        wav.extend_from_slice(b"data");
        wav.extend_from_slice(&(data.len() as u32).to_le_bytes());
        wav.extend_from_slice(&data);
        let path =
            std::env::temp_dir().join(format!("samplerhub_prefetch_{}.wav", std::process::id()));
        std::fs::write(&path, &wav).unwrap();
        let file = ManifestFile {
            path: path.to_string_lossy().into_owned(),
            name: "prefetch_test.wav".into(),
        };
        let cfg = AnalyzeConfig::default();
        let from_path = analyze_one_safe(&file, &cfg);
        let from_bytes = analyze_one_prefetched(&file, &cfg, &wav);
        let _ = std::fs::remove_file(&path);
        let value = |r: &AnalyzeResult| {
            serde_json::json!({
                "duration": r.duration, "rate": r.sample_rate, "bitrate": r.bit_rate,
                "channels": r.channels, "bpm": r.bpm, "key": r.key,
                "waveform": r.waveform, "features": r.features,
            })
        };
        assert_eq!(value(&from_path), value(&from_bytes));
    }

    #[test]
    fn estimate_key_detects_a_minor_triad() {
        let sr = 44100u32;
        let len = sr as usize * 2;
        // A3 (220 Hz) + C4 (261.63 Hz) + E4 (329.63 Hz)
        let samples: Vec<f32> = (0..len)
            .map(|i| {
                let t = i as f32 / sr as f32;
                0.4 * (2.0 * PI * 220.0 * t).sin()
                    + 0.35 * (2.0 * PI * 261.6256 * t).sin()
                    + 0.3 * (2.0 * PI * 329.6276 * t).sin()
            })
            .collect();
        let key = estimate_key(&samples, sr);
        assert_eq!(key.as_deref(), Some("Amin"));
    }

    #[test]
    fn estimate_key_detects_c_major_triad() {
        let sr = 44100u32;
        let len = sr as usize * 2;
        // C4 (261.63 Hz) + E4 (329.63 Hz) + G4 (392.00 Hz)
        let samples: Vec<f32> = (0..len)
            .map(|i| {
                let t = i as f32 / sr as f32;
                0.4 * (2.0 * PI * 261.6256 * t).sin()
                    + 0.35 * (2.0 * PI * 329.6276 * t).sin()
                    + 0.3 * (2.0 * PI * 392.0 * t).sin()
            })
            .collect();
        let key = estimate_key(&samples, sr);
        assert_eq!(key.as_deref(), Some("Cmaj"));
    }

    #[test]
    fn estimate_bpm_detects_120_bpm_click_track() {
        let sr = 44100u32;
        let seconds = 4usize;
        let len = sr as usize * seconds;
        let mut samples = vec![0.0f32; len];
        // 120 BPM => 1 click every 0.5 seconds (22050 samples)
        let step = sr as usize / 2;
        let mut pos = 0usize;
        while pos < len {
            for k in 0..800.min(len - pos) {
                let env = (-(k as f32) / 140.0).exp();
                samples[pos + k] = env * (2.0 * PI * 1000.0 * k as f32 / sr as f32).sin();
            }
            pos += step;
        }
        let bpm = estimate_bpm(&samples, sr).expect("should estimate bpm");
        assert!((bpm - 120.0).abs() <= 2.0, "expected ~120 BPM, got {bpm}");
    }

    #[test]
    fn estimate_key_returns_none_for_silence() {
        let samples = vec![0.0f32; 44100];
        assert_eq!(estimate_key(&samples, 44100), None);
    }
}

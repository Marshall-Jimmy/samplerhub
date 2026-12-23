use crate::decode::decode_via_symphonia;
use crate::dsp::{fft, hann, magnitude_spectrum};
use crate::wav::decode_wav;
use serde::{Deserialize, Serialize};
use std::io::Read;
use std::time::Instant;

const WAVEFORM_POINTS: usize = 200;
const PEAK_POINTS: usize = 2000;
const MAX_ANALYSIS_SECONDS: f64 = 30.0;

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

fn probe_with_lofty(path: &str) -> Option<LoftyMeta> {
    use lofty::prelude::*;
    use lofty::tag::ItemKey;
    let tagged = lofty::read_from_path(path).ok()?;
    let props = tagged.properties();
    let mut tag_bpm = None;
    let mut tag_key = None;
    for tag in tagged.tags() {
        for item in tag.items() {
            let value = item.value().text();
            match item.key() {
                ItemKey::Bpm | ItemKey::IntegerBpm => {
                    if tag_bpm.is_none() {
                        if let Some(text) = value {
                            let cleaned: String = text.chars().take_while(|c| c.is_ascii_digit() || *c == '.').collect();
                            if let Ok(v) = cleaned.parse::<f64>() {
                                if v > 0.0 {
                                    tag_bpm = Some(v);
                                }
                            }
                        }
                    }
                }
                ItemKey::InitialKey => {
                    if tag_key.is_none() {
                        if let Some(text) = value {
                            let t = text.trim();
                            if !t.is_empty() {
                                tag_key = Some(t.to_string());
                            }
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
        bit_rate: props.audio_bitrate().or_else(|| props.overall_bitrate()).unwrap_or(0) * 1000,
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

pub fn compute_features(samples: &[f32], sample_rate: u32) -> Features {
    let buffer_size = 2048usize;
    let hop_size = 1024usize;
    let mut out = Features::default();
    if samples.len() < buffer_size {
        return out;
    }
    let window = hann(buffer_size);
    let frame_count = (samples.len() - buffer_size) / hop_size + 1;
    let sr = sample_rate as f32;
    let bin_freq = sr / buffer_size as f32;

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

    let mut re: Vec<f32> = Vec::with_capacity(buffer_size);
    let mut im: Vec<f32> = Vec::with_capacity(buffer_size);

    for f in 0..frame_count {
        let frame = &samples[f * hop_size..f * hop_size + buffer_size];
        let mag = magnitude_spectrum(frame, &window, &mut re, &mut im);
        let bins = mag.len();

        let mut mag_sum = 0.0f32;
        let mut mag_freq_sum = 0.0f32;
        let mut power_sum = 0.0f32;
        let mut log_sum = 0.0f32;
        let mut energy_total = 0.0f32;
        for (i, &m) in mag.iter().enumerate() {
            let freq = i as f32 * bin_freq;
            mag_sum += m;
            mag_freq_sum += freq * m;
            let p = m * m;
            power_sum += p;
            log_sum += (p + 1e-20).ln();
            energy_total += p;
        }
        let centroid = if mag_sum > 0.0 { mag_freq_sum / mag_sum } else { 0.0 };
        sum_centroid += centroid;

        // 85% rolloff (energy based).
        let mut cum = 0.0f32;
        let roll_target = 0.85 * energy_total;
        let mut rolloff = 0.0f32;
        for (i, &m) in mag.iter().enumerate() {
            cum += m * m;
            if cum >= roll_target {
                rolloff = i as f32 * bin_freq;
                break;
            }
        }
        sum_rolloff += rolloff;

        let arith = power_sum / bins as f32;
        let geom = (log_sum / bins as f32).exp();
        sum_flatness += if arith > 0.0 { (geom / arith).clamp(0.0, 1.0) } else { 0.0 };

        let mut spread_num = 0.0f32;
        for (i, &m) in mag.iter().enumerate() {
            let d = i as f32 * bin_freq - centroid;
            spread_num += d * d * m;
        }
        sum_spread += if mag_sum > 0.0 { (spread_num / mag_sum).sqrt() } else { 0.0 };

        // Band ratios from the power spectrum.
        let mut low = 0.0f32;
        let mut low_mid = 0.0f32;
        let mut mid = 0.0f32;
        let mut high_mid = 0.0f32;
        let mut high = 0.0f32;
        for (i, &m) in mag.iter().enumerate() {
            let freq = i as f32 * bin_freq;
            let p = m * m;
            if freq < 250.0 {
                low += p;
            } else if freq < 1000.0 {
                low_mid += p;
            } else if freq < 4000.0 {
                mid += p;
            } else if freq < 8000.0 {
                high_mid += p;
            } else {
                high += p;
            }
        }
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
    let window = hann(n);
    let frame_count = (samples.len() - n) / hop + 1;
    if frame_count < 180 {
        return None;
    }
    let fps = sr / hop as f32;
    let mut re: Vec<f32> = Vec::with_capacity(n);
    let mut im: Vec<f32> = Vec::with_capacity(n);
    let mut prev_mag = vec![0.0f32; n / 2 + 1];
    let mut flux = Vec::with_capacity(frame_count);
    for f in 0..frame_count {
        let frame = &samples[f * hop..f * hop + n];
        let mag = magnitude_spectrum(frame, &window, &mut re, &mut im);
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

const MAJOR_PROFILE: [f32; 12] = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR_PROFILE: [f32; 12] = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
const NOTE_NAMES: [&str; 12] = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

pub fn estimate_key(samples: &[f32], sample_rate: u32) -> Option<String> {
    let n = 4096usize;
    let hop = 2048usize;
    if samples.len() < n {
        return None;
    }
    let sr = sample_rate as f32;
    let window = hann(n);
    // Zero-pad to a 16384-point FFT for chroma analysis. With a bare 4096 FFT
    // the bin spacing at 48 kHz is 11.7 Hz, so notes like C4 (261.6 Hz) fall
    // between bins and leak into neighbouring semitones (A minor was detected
    // as C# minor on 48 kHz files while 44.1 kHz was correct).
    let fft_size = 16384usize;
    let frame_count = ((samples.len() - n) / hop + 1).min(400);
    let mut re: Vec<f32> = vec![0.0; fft_size];
    let mut im: Vec<f32> = vec![0.0; fft_size];
    let mut chroma = [0.0f32; 12];
    let bin_freq = sr / fft_size as f32;
    let half_bins = fft_size / 2 + 1;
    for f in 0..frame_count {
        let frame = &samples[f * hop..f * hop + n];
        for i in 0..n {
            re[i] = frame[i] * window[i];
            im[i] = 0.0;
        }
        for i in n..fft_size {
            re[i] = 0.0;
            im[i] = 0.0;
        }
        fft(&mut re, &mut im);
        for i in 0..half_bins {
            let freq = i as f32 * bin_freq;
            if freq < 65.0 || freq > 2093.0 {
                continue;
            }
            let m2 = re[i] * re[i] + im[i] * im[i];
            if m2 <= 0.0 {
                continue;
            }
            let midi = 69.0 + 12.0 * (freq / 440.0).log2();
            let pc = ((midi.round() as i32) % 12 + 12) % 12;
            chroma[pc as usize] += m2;
        }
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
    Some(format!("{}{}", NOTE_NAMES[best_root], if best_minor { "min" } else { "maj" }))
}

fn analyze_one(file: &ManifestFile) -> AnalyzeResult {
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
        match decode_wav(&file.path, MAX_ANALYSIS_SECONDS) {
            Ok(wav) => {
                result.duration = wav.duration;
                result.sample_rate = wav.sample_rate;
                result.bit_rate = wav.bit_rate;
                result.channels = wav.channels as u32;
                samples = Some((wav.samples, wav.sample_rate));
            }
            Err(err) => {
                if let Some(meta) = probe_with_lofty(&file.path) {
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
        // Tag metadata for WAV (LIST INFO / ID3 chunks) via lofty.
        if result.ok && result.tag_bpm.is_none() && result.tag_key.is_none() {
            if let Some(meta) = probe_with_lofty(&file.path) {
                result.tag_bpm = meta.tag_bpm;
                result.tag_key = meta.tag_key;
            }
        }
    } else {
        match probe_with_lofty(&file.path) {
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
        if result.ok {
            if let Ok((mono, sr, ch)) = decode_via_symphonia(&file.path, MAX_ANALYSIS_SECONDS) {
                if result.sample_rate == 0 {
                    result.sample_rate = sr;
                }
                if result.channels == 0 {
                    result.channels = ch as u32;
                }
                samples = Some((mono, sr));
            }
        }
    }

    if result.duration <= 0.0 && result.sample_rate == 0 {
        result.corrupted = true;
    }

    if result.ok {
        if let Some((mono, sr)) = samples.as_ref() {
            // 截断/损坏的压缩文件常能被解出头部元数据（lofty 报告完整时长），
            // 但实际只解出极少量 PCM。解码时长不足声明时长 25% 时标记为损坏。
            if *sr > 0 && result.duration > 0.5 {
                let decoded_seconds = mono.len() as f64 / *sr as f64;
                if decoded_seconds < result.duration * 0.25 {
                    result.corrupted = true;
                }
            }
            if *sr > 0 && mono.len() >= 4096 {
                result.waveform = compute_waveform(mono);
                result.peaks = compute_peaks(mono);
                let features = compute_features(mono, *sr);
                result.bpm = estimate_bpm(mono, *sr);
                result.key = estimate_key(mono, *sr);
                result.features = Some(features);
            }
        }
    }
    result.elapsed_ms = started.elapsed().as_secs_f64() * 1000.0;
    result
}

pub fn run_analyze() -> Result<(), String> {
    let started = Instant::now();
    let mut input = String::new();
    std::io::stdin().read_to_string(&mut input).map_err(|e| e.to_string())?;
    let manifest: Manifest = serde_json::from_str(&input).map_err(|e| format!("invalid manifest: {e}"))?;
    use rayon::prelude::*;
    let results: Vec<AnalyzeResult> = manifest.files.par_iter().map(analyze_one).collect();
    let out = serde_json::json!({
        "version": 1,
        "count": results.len(),
        "elapsedMs": started.elapsed().as_secs_f64() * 1000.0,
        "results": results,
    });
    println!("{}", serde_json::to_string(&out).map_err(|e| e.to_string())?);
    Ok(())
}

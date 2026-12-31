//! Offline DSP and immutable stereo buffers shared by preview and export.
use crate::{
    decode::{Stereo, decode_stereo},
    midi::Song,
};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use std::{io::Write, path::Path, sync::Arc};

pub const RATE: u32 = 48000;
const MAX_RENDER: usize = RATE as usize * 1200;
#[derive(Clone, Default, Debug)]
pub struct Clip {
    pub data: Arc<Vec<Stereo>>,
    pub rate: u32,
}
impl Clip {
    pub fn new(data: Vec<Stereo>, rate: u32) -> Self {
        Self {
            data: Arc::new(data),
            rate,
        }
    }
    pub fn load(path: &Path) -> Result<Self> {
        Self::decode(path, 1200., true)
    }
    /// Explicit prefix reads are only used by preview and format probes.
    pub fn read(path: &Path, limit: f64) -> Result<Self> {
        Self::decode(path, limit, false)
    }
    fn decode(path: &Path, limit: f64, require_full: bool) -> Result<Self> {
        if let Some(seed) = path
            .to_str()
            .and_then(|s| s.strip_prefix("demo://fixtures/"))
        {
            let rng = crate::fixture::Lcg(
                seed.bytes()
                    .fold(3u32, |a, b| a.wrapping_mul(31) + b as u32),
            );
            return Ok(Self::probe(rng));
        }
        let ext = path
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or_default()
            .to_lowercase();
        if matches!(ext.as_str(), "mid" | "midi") {
            let song = Song::load(path)?;
            ensure!(
                !require_full || song.duration + 0.15 <= limit,
                "MIDI 超出完整渲染时长限制，请分段处理"
            );
            return Ok(Self::new(song.render(RATE, limit)?, RATE));
        }
        let decoded = decode_stereo(path, limit)?;
        ensure!(
            !require_full || !decoded.incomplete,
            "文件超出完整解码上限（20 分钟或 5760 万帧），或有受损音频包。请按原文件交付或分段处理"
        );
        Ok(Self::new(decoded.pcm, decoded.rate))
    }
    /// Deterministic, quiet band-limited noise in the explicitly requested disposable fixture.
    pub fn probe(mut rng: crate::fixture::Lcg) -> Self {
        let mut lp = 0.;
        let filter = 0.03 + (rng.0 % 91) as f32 * 0.007;
        let mut data = Vec::with_capacity(RATE as usize);
        for i in 0..RATE {
            let t = i as f32 / RATE as f32;
            lp += (rng.sample() - lp) * filter;
            let s = lp * 0.13 * (t * 240.).min(1.) * (-6. * t).exp();
            data.push([s, s]);
        }
        Self::new(data, RATE)
    }
    pub fn len(&self) -> usize {
        self.data.len()
    }
    pub fn is_empty(&self) -> bool {
        self.data.is_empty()
    }
    pub fn duration(&self) -> f32 {
        self.len() as f32 / self.rate.max(1) as f32
    }
    pub fn mono(&self) -> Vec<f32> {
        self.data.iter().map(|[l, r]| (l + r) * 0.5).collect()
    }
    pub fn waveform(&self, n: usize) -> Vec<f32> {
        if self.is_empty() || n == 0 {
            return vec![];
        }
        let mut v = Vec::with_capacity(n);
        for i in 0..n {
            let a = self.len() * i / n;
            let b = (self.len() * (i + 1) / n).max(a + 1);
            let mut peak = 0f32;
            let mut sum = 0.;
            for frame in &self.data[a..b] {
                let val = frame[0].abs().max(frame[1].abs());
                peak = peak.max(val);
                sum += val;
            }
            v.push(sum / (b - a) as f32 * 0.75 + peak * 0.25);
        }
        v
    }
    pub fn at_rate(&self, rate: u32) -> Result<Self> {
        if rate == self.rate {
            return Ok(self.clone());
        }
        ensure!(self.rate > 0 && rate > 0, "无效的采样率");
        let len = (self.len() as f64 * rate as f64 / self.rate as f64).round() as usize;
        Ok(Self::new(resample(&self.data, len)?, rate))
    }
    pub fn tempo_pitch(&self, speed: f32, semitones: f32) -> Result<Self> {
        ensure!(
            speed.is_finite()
                && (0.125..=8.0).contains(&speed)
                && semitones.is_finite()
                && semitones.abs() <= 36.,
            "无效的变速或移调值"
        );
        let target = (self.len() as f64 / speed as f64).round() as usize;
        self.fit(target, semitones)
    }
    pub fn fit(&self, len: usize, semitones: f32) -> Result<Self> {
        ensure!(
            len > 0 && len <= MAX_RENDER && !self.is_empty() && self.rate > 0,
            "音频长度超出范围"
        );
        ensure!(
            semitones.is_finite() && semitones.abs() <= 36.,
            "无效的移调值"
        );
        if semitones.abs() < 0.0001 && self.len() == len {
            return Ok(self.clone());
        }
        let shifted;
        let data = if semitones.abs() > 0.0001 {
            shifted = resample(
                &self.data,
                (self.len() as f64 / 2f64.powf(semitones as f64 / 12.)).round() as usize,
            )?;
            shifted.as_slice()
        } else {
            &self.data
        };
        Ok(Self::new(stretch(data, len, self.rate)?, self.rate))
    }
    pub fn trim(&self, start: f32, end: f32) -> Result<Self> {
        ensure!(
            start >= 0. && end <= 1. && end > start && !self.is_empty(),
            "请选择一段音频"
        );
        let a = (self.len() as f64 * start as f64).floor() as usize;
        let b = (self.len() as f64 * end as f64).ceil() as usize;
        Ok(Self::new(self.data[a..b].to_vec(), self.rate))
    }
    pub fn write_wav(&self, w: impl Write) -> Result<()> {
        write_wav(w, &self.data, self.rate)
    }
    pub fn save(&self, path: &Path) -> Result<()> {
        atomic_file(path, |w| self.write_wav(w))
    }
}
pub fn atomic_file(
    path: &Path,
    f: impl FnOnce(&mut std::io::BufWriter<&mut std::fs::File>) -> Result<()>,
) -> Result<()> {
    let parent = path
        .parent()
        .filter(|s| !s.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    std::fs::create_dir_all(parent)?;
    let mut temp = tempfile::NamedTempFile::new_in(parent)?;
    {
        let mut w = std::io::BufWriter::with_capacity(128 * 1024, temp.as_file_mut());
        f(&mut w)?;
        w.flush()?;
    }
    temp.as_file().sync_all()?;
    temp.persist(path)
        .with_context(|| format!("无法写入 {}", path.display()))?;
    Ok(())
}
pub fn write_wav(mut w: impl Write, samples: &[Stereo], rate: u32) -> Result<()> {
    ensure!(
        samples.len() <= ((u32::MAX - 36) / 4) as usize && rate > 0 && rate <= 768000,
        "WAV 超出格式范围"
    );
    let len = samples.len() as u32 * 4;
    w.write_all(b"RIFF")?;
    w.write_all(&(36 + len).to_le_bytes())?;
    w.write_all(b"WAVEfmt ")?;
    w.write_all(&16u32.to_le_bytes())?;
    w.write_all(&1u16.to_le_bytes())?;
    w.write_all(&2u16.to_le_bytes())?;
    w.write_all(&rate.to_le_bytes())?;
    w.write_all(&(rate * 4).to_le_bytes())?;
    w.write_all(&4u16.to_le_bytes())?;
    w.write_all(&16u16.to_le_bytes())?;
    w.write_all(b"data")?;
    w.write_all(&len.to_le_bytes())?;
    let mut block = [0u8; 8192];
    for chunk in samples.chunks(2048) {
        for (dst, s) in block.as_chunks_mut::<4>().0.iter_mut().zip(chunk) {
            for (c, v) in s.iter().enumerate() {
                let n = (v * 32768.).round().clamp(-32768., 32767.) as i16;
                dst[c * 2..c * 2 + 2].copy_from_slice(&n.to_le_bytes());
            }
        }
        w.write_all(&block[..4 * chunk.len()])?;
    }
    Ok(())
}
/// Polyphase, Blackman-windowed sinc. The cutoff follows the ratio on downsampling.
pub fn resample(src: &[Stereo], len: usize) -> Result<Vec<Stereo>> {
    ensure!(
        !src.is_empty() && len > 0 && len <= MAX_RENDER,
        "无效的重采样长度"
    );
    if src.len() == len {
        return Ok(src.to_vec());
    }
    const TAPS: usize = 32;
    const PHASES: usize = 512;
    let ratio = src.len() as f64 / len as f64;
    let cutoff = (1. / ratio).min(1.) * 0.96;
    let mut filter = vec![[0f32; TAPS]; PHASES];
    let pi = std::f64::consts::PI;
    for (phase, coeff) in filter.iter_mut().enumerate() {
        let mut sum = 0f32;
        for (j, c) in coeff.iter_mut().enumerate() {
            let d = j as f64 - (TAPS / 2 - 1) as f64 - phase as f64 / PHASES as f64;
            let x = pi * d * cutoff;
            let a = pi * d / (TAPS / 2) as f64;
            *c = ((if x.abs() < 1e-8 { 1. } else { x.sin() / x })
                * (0.42 + 0.5 * a.cos() + 0.08 * (2. * a).cos())) as f32;
            sum += *c;
        }
        for c in coeff {
            *c /= sum;
        }
    }
    let mut out = Vec::with_capacity(len);
    for i in 0..len {
        let pos = i as f64 * ratio;
        let idx = (pos.floor() as isize) - (TAPS / 2 - 1) as isize;
        let coeff = &filter[(pos.fract() * PHASES as f64) as usize];
        let mut v = [0., 0.];
        if idx >= 0 && idx as usize + TAPS <= src.len() {
            for (s, &c) in src[idx as usize..][..TAPS].iter().zip(coeff) {
                v[0] += s[0] * c;
                v[1] += s[1] * c;
            }
        } else {
            for (k, &c) in coeff.iter().enumerate() {
                let j = (idx + k as isize).clamp(0, src.len() as isize - 1) as usize;
                v[0] += src[j][0] * c;
                v[1] += src[j][1] * c;
            }
        }
        out.push(v);
    }
    Ok(out)
}
fn correlation(a: &[Stereo], b: &[Stereo], step: usize) -> f32 {
    let (mut num, mut sa, mut sb) = (0., 0., 0.);
    for i in (0..a.len()).step_by(step) {
        let x = a[i][0] + a[i][1];
        let y = b[i][0] + b[i][1];
        num += x * y;
        sa += x * x;
        sb += y * y;
    }
    num / (sa * sb + 1e-16).sqrt()
}
/// Stereo WSOLA, with an absolute analysis clock to avoid accumulated beat drift.
pub fn stretch(src: &[Stereo], len: usize, rate: u32) -> Result<Vec<Stereo>> {
    ensure!(
        !src.is_empty() && len > 0 && len <= MAX_RENDER,
        "无效的变速长度"
    );
    if src.len() == len {
        return Ok(src.to_vec());
    }
    let hop = ((rate as usize * 16) / 1000)
        .clamp(64, 4096)
        .min(src.len() / 4)
        .min(len / 3);
    if hop < 12 {
        return resample(src, len);
    }
    let radius = (hop * 2 / 5).min(580);
    let fade: Vec<_> = (0..hop)
        .map(|k| 0.5 - 0.5 * (std::f32::consts::PI * k as f32 / hop as f32).cos())
        .collect();
    let mut out = vec![[0., 0.]; len];
    out[..hop * 2].copy_from_slice(&src[..hop * 2]);
    let mut pos = hop;
    while pos + hop < len {
        let n = (len - pos).min(2 * hop);
        let expected =
            ((pos as f64 * src.len() as f64 / len as f64).round() as usize).min(src.len() - n);
        let first = expected.saturating_sub(radius);
        let last = (expected + radius).min(src.len() - n);
        let reference = &out[pos..pos + hop];
        let mut best = expected;
        let mut score = -2.;
        let quality = |i: usize, step: usize| {
            correlation(reference, &src[i..i + hop], step)
                - 0.012 * (i.abs_diff(expected) as f32 / radius.max(1) as f32)
        };
        for i in (first..=last).step_by(4) {
            let val = quality(i, 8);
            if val > score {
                score = val;
                best = i;
            }
        }
        let coarse = best;
        score = -2.;
        for i in coarse.saturating_sub(4).max(first)..=(coarse + 4).min(last) {
            let val = quality(i, 1);
            if val > score {
                score = val;
                best = i;
            }
        }
        for j in 0..hop {
            let a = &mut out[pos + j];
            let b = src[best + j];
            a[0] += (b[0] - a[0]) * fade[j];
            a[1] += (b[1] - a[1]) * fade[j];
        }
        out[pos + hop..pos + n].copy_from_slice(&src[best + hop..best + n]);
        pos += hop;
    }
    Ok(out)
}
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Fx {
    pub gain: f32,
    pub pan: f32,
    pub pitch: f32,
    pub delay: f32,
    pub reverb: f32,
    pub reverse: bool,
    pub muted: bool,
    pub solo: bool,
}
impl Default for Fx {
    fn default() -> Self {
        Self {
            gain: 1.,
            pan: 0.,
            pitch: 0.,
            delay: 0.,
            reverb: 0.,
            reverse: false,
            muted: false,
            solo: false,
        }
    }
}
impl Fx {
    pub fn stereo_gain(&self) -> Stereo {
        let pan = self.pan.clamp(-1., 1.);
        let gain = self.gain.clamp(0., 2.);
        [
            gain * (1. - pan.max(0.)).sqrt(),
            gain * (1. + pan.min(0.)).sqrt(),
        ]
    }
    pub fn process(&self, samples: &mut [Stereo], rate: u32, bpm: f32) {
        if self.reverse {
            samples.reverse();
        }
        if self.delay > 0. {
            let n = (rate as f32 * 30. / bpm.max(20.)) as usize;
            for i in n..samples.len() {
                let old = samples[i - n];
                let mix = 0.68 * self.delay.min(1.);
                samples[i][0] += old[1] * mix;
                samples[i][1] += old[0] * mix;
            }
        }
        if self.reverb > 0. {
            for (ms, feedback) in [(29.7, 0.72), (37.1, 0.66), (41.3, 0.61), (43.7, 0.56)] {
                let n = (rate as f32 * ms / 1000.) as usize;
                let mut ring = vec![[0.; 2]; n.max(1)];
                let send = self.reverb.min(1.) * 0.21;
                for (i, sample) in samples.iter_mut().enumerate() {
                    let slot = &mut ring[i % n.max(1)];
                    let old = *slot;
                    *slot = [sample[0] + old[1] * feedback, sample[1] + old[0] * feedback];
                    sample[0] += old[0] * send;
                    sample[1] += old[1] * send;
                }
            }
        }
        let gain = self.stereo_gain();
        if gain != [1.; 2] {
            for f in samples.iter_mut() {
                f[0] *= gain[0];
                f[1] *= gain[1];
            }
        }
    }
}
pub fn limit_peak(data: &mut [Stereo], ceiling: f32) {
    let max = data.iter().flatten().fold(0f32, |a, x| a.max(x.abs()));
    if max > ceiling && max > 0. {
        for x in data.iter_mut().flatten() {
            *x *= ceiling / max;
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    fn signal() -> Clip {
        Clip::new(
            (0..RATE)
                .map(|i| {
                    let v = (i as f32 * std::f32::consts::TAU * 400. / RATE as f32).sin() * 0.48;
                    [v, v * 0.5]
                })
                .collect(),
            RATE,
        )
    }
    fn frequency(c: &Clip) -> f32 {
        c.data
            .windows(2)
            .filter(|pair| pair[0][0] < 0. && pair[1][0] >= 0.)
            .count() as f32
            / c.duration()
    }
    #[test]
    fn pitch_and_tempo_are_independent() -> Result<()> {
        let src = signal();
        for &(speed, pitch, expected) in &[(1.5, 0., 400.), (1., 12., 800.), (0.8, -12., 200.)] {
            let out = src.tempo_pitch(speed, pitch)?;
            assert!((out.duration() - 1. / speed).abs() < 0.0001);
            assert!((frequency(&out) - expected).abs() < 4.);
            assert!(out.data.iter().all(|[a, b]| (a * 0.5 - b).abs() < 1e-5));
        }
        Ok(())
    }
    #[test]
    fn no_silent_truncation() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("edge.wav");
        let clip = Clip::new(vec![[0.05; 2]; 8000], 8000);
        clip.save(&path)?;
        assert_eq!(Clip::read(&path, 0.25)?.len(), 2000);
        assert!(Clip::decode(&path, 0.25, true).is_err());
        assert_eq!(Clip::decode(&path, 1., true)?.len(), 8000);
        Ok(())
    }
    #[test]
    fn wave_roundtrip() -> Result<()> {
        let d = tempfile::tempdir()?;
        let path = d.path().join("test.wav");
        let src = signal().at_rate(44100)?;
        src.save(&path)?;
        let out = Clip::load(&path)?;
        assert_eq!(out.rate, 44100);
        assert_eq!(out.len(), 44100);
        assert!(
            src.data
                .iter()
                .zip(out.data.iter())
                .all(|(a, b)| (a[0] - b[0]).abs() < 0.00004)
        );
        Ok(())
    }
}

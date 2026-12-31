//! Decoding is shared by waveform analysis, preview, the sampler and offline export.
use anyhow::{Context, Result, bail, ensure};
use std::{fs::File, path::Path};
use symphonia::core::{
    audio::SampleBuffer, codecs::DecoderOptions, errors::Error as SymError, formats::FormatOptions,
    io::MediaSourceStream, meta::MetadataOptions, probe::Hint,
};

pub type Stereo = [f32; 2];
pub struct Decoded<T> {
    pub pcm: Vec<T>,
    pub rate: u32,
    pub channels: u16,
    pub duration: f64,
    /// True when a requested prefix, a safety bound or a damaged packet prevents full output.
    pub incomplete: bool,
}
pub fn decode_via_symphonia(path: &str, max_seconds: f64) -> Result<(Vec<f32>, u32, u16), String> {
    decode_mono(Path::new(path), max_seconds)
        .map(|d| (d.pcm, d.rate, d.channels))
        .map_err(|e| e.to_string())
}
pub fn decode_mono(path: &Path, seconds: f64) -> Result<Decoded<f32>> {
    decode(path, seconds, |f| {
        let mut sum = 0f32;
        for &v in f {
            sum += finite(v);
        }
        sum / f.len() as f32
    })
}
pub fn decode_stereo(path: &Path, seconds: f64) -> Result<Decoded<Stereo>> {
    decode(path, seconds, |frame| match frame {
        [v] => [finite(*v); 2],
        [l, r] => [finite(*l), finite(*r)],
        [l, r, mid, more @ ..] => {
            let mut v = [
                finite(*l) + std::f32::consts::FRAC_1_SQRT_2 * finite(*mid),
                finite(*r) + std::f32::consts::FRAC_1_SQRT_2 * finite(*mid),
            ];
            for (i, &x) in more.iter().enumerate().skip(1) {
                v[(i - 1) % 2] += 0.5 * finite(x);
            }
            [v[0] * 0.65, v[1] * 0.65]
        }
        _ => [0.; 2],
    })
}
fn finite(v: f32) -> f32 {
    if v.is_finite() { v.clamp(-8., 8.) } else { 0. }
}
fn decode<T, F: Fn(&[f32]) -> T>(path: &Path, seconds: f64, map: F) -> Result<Decoded<T>> {
    ensure!(seconds.is_finite() && seconds > 0., "无效的解码时长");
    match symphonia(path, seconds, &map) {
        Ok(decoded) => Ok(decoded),
        Err(primary) => {
            karbon(path, seconds, &map).with_context(|| format!("{} · {primary}", path.display()))
        }
    }
}
fn cap(rate: u32, seconds: f64) -> usize {
    ((rate as f64 * seconds).ceil() as usize).clamp(1, 57_600_000)
}
fn symphonia<T, F: Fn(&[f32]) -> T>(path: &Path, seconds: f64, map: &F) -> Result<Decoded<T>> {
    let source = MediaSourceStream::new(Box::new(File::open(path)?), Default::default());
    let mut hint = Hint::new();
    if let Some(ext) = path.extension().and_then(|s| s.to_str()) {
        hint.with_extension(ext);
    }
    let options = FormatOptions {
        enable_gapless: true,
        ..Default::default()
    };
    let mut format = symphonia::default::get_probe()
        .format(&hint, source, &options, &MetadataOptions::default())?
        .format;
    let track = format
        .tracks()
        .iter()
        .find(|t| t.codec_params.codec != symphonia::core::codecs::CODEC_TYPE_NULL)
        .context("没有音轨")?;
    let id = track.id;
    let total = track.codec_params.n_frames;
    let mut decoder =
        symphonia::default::get_codecs().make(&track.codec_params, &DecoderOptions::default())?;
    let mut pcm = Vec::new();
    let mut rate = track.codec_params.sample_rate.unwrap_or_default();
    let mut channels = 0;
    let mut buffer: Option<SampleBuffer<f32>> = None;
    let mut failures = 0;
    let mut limit = 0;
    let mut eof = false;
    let mut gaps = false;
    for _ in 0..((seconds * 1200.) as usize).clamp(20000, 20_000_000) {
        let packet = match format.next_packet() {
            Ok(p) => p,
            Err(SymError::IoError(e)) if e.kind() == std::io::ErrorKind::UnexpectedEof => {
                eof = true;
                break;
            }
            Err(e) if pcm.is_empty() => return Err(e.into()),
            Err(_) => break,
        };
        if packet.track_id() != id {
            continue;
        }
        let audio = match decoder.decode(&packet) {
            Ok(decoded) => decoded,
            Err(SymError::DecodeError(_)) if failures < 128 => {
                failures += 1;
                gaps = true;
                continue;
            }
            Err(e) if pcm.is_empty() => return Err(e.into()),
            Err(_) => break,
        };
        failures = 0;
        let spec = *audio.spec();
        let ch = spec.channels.count();
        ensure!(
            (1..=64).contains(&ch) && (1..=768000).contains(&spec.rate),
            "无效的声道或采样率"
        );
        if pcm.is_empty() {
            rate = spec.rate;
            channels = ch as u16;
            limit = cap(rate, seconds);
            pcm.reserve(total.map_or(0, |n| n as usize).min(limit).min(1_000_000));
        }
        ensure!(
            spec.rate == rate && channels == ch as u16,
            "不支持中途切换音频格式"
        );
        let capacity = audio.capacity();
        ensure!(capacity.saturating_mul(ch) <= 32_000_000, "音频包过大");
        if buffer.as_ref().is_none_or(|b| b.capacity() < capacity * ch) {
            buffer = Some(SampleBuffer::<f32>::new(capacity as u64, spec));
        }
        let buf = buffer.as_mut().unwrap();
        buf.copy_interleaved_ref(audio);
        let left = limit - pcm.len();
        pcm.extend(buf.samples().chunks_exact(ch).take(left).map(map));
        // At an exact boundary keep reading until EOF or the first extra frame.
        if buf.samples().len() / ch > left {
            break;
        }
    }
    ensure!(!pcm.is_empty(), "未解码到音频帧");
    let len = if eof {
        pcm.len() as u64
    } else {
        total.unwrap_or(pcm.len() as u64)
    };
    Ok(Decoded {
        pcm,
        rate,
        channels,
        duration: len as f64 / rate as f64,
        incomplete: !eof || gaps,
    })
}
fn karbon<T, F: Fn(&[f32]) -> T>(path: &Path, seconds: f64, map: &F) -> Result<Decoded<T>> {
    use karbon_audio::decoder::{SampleFormat, open_audio_decoder};
    let mut decoder = open_audio_decoder(path, Default::default())?;
    let spec = decoder.spec();
    let rate = spec.sample_rate;
    let channels = spec.channels;
    ensure!(
        (1..=64).contains(&channels) && (1..=768000).contains(&rate),
        "无效的音频格式"
    );
    let count = channels as usize;
    let limit = cap(rate, seconds);
    let total = decoder.estimated_total_frames();
    let mut pcm = Vec::with_capacity(total.unwrap_or(0).min(limit as u64).min(1_000_000) as usize);
    let mut frame = vec![0f32; count];
    let mut stalled = 0;
    let mut incomplete = false;
    while let Some(b) = decoder.next_block()? {
        ensure!(
            b.spec.channels == channels && b.spec.sample_rate == rate,
            "音频格式发生变化"
        );
        if b.frames == 0 {
            stalled += 1;
            ensure!(stalled < 64, "无法读取音频块");
            continue;
        }
        stalled = 0;
        let n = b.frames.min(limit - pcm.len());
        match b.spec.format {
            SampleFormat::Float => {
                let streams: Vec<_> = (0..count)
                    .map(|c| b.float_plane(c).context("无效的浮点声道"))
                    .collect::<Result<_>>()?;
                ensure!(
                    streams.iter().all(|plane| plane.len() >= n),
                    "音频块短于声明的帧数"
                );
                for (i, _) in streams[0][..n].iter().enumerate() {
                    for (dst, plane) in frame.iter_mut().zip(&streams) {
                        *dst = plane[i];
                    }
                    pcm.push(map(&frame));
                }
            }
            SampleFormat::Int { bits } => {
                let streams: Vec<_> = (0..count)
                    .map(|c| b.int_plane(c).context("无效的整数声道"))
                    .collect::<Result<_>>()?;
                let scale = 2f32.powi(1 - bits as i32);
                ensure!(
                    streams.iter().all(|plane| plane.len() >= n),
                    "音频块短于声明的帧数"
                );
                for (i, _) in streams[0][..n].iter().enumerate() {
                    for (dst, plane) in frame.iter_mut().zip(&streams) {
                        *dst = plane[i] as f32 * scale;
                    }
                    pcm.push(map(&frame));
                }
            }
            SampleFormat::Dsd => bail!("DSD 暂不支持"),
        }
        if n < b.frames {
            incomplete = true;
            break;
        }
    }
    ensure!(!pcm.is_empty(), "解码后没有音频数据");
    let duration = total.unwrap_or(pcm.len() as u64) as f64 / rate as f64;
    Ok(Decoded {
        pcm,
        rate,
        channels,
        duration,
        incomplete,
    })
}

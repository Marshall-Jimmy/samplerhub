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
    ensure!(seconds.is_finite() && seconds > 0., "无效的解码时长");
    if path
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("wav"))
        && let Some(decoded) = wav_stereo(path, seconds)
    {
        return decoded;
    }
    decode(path, seconds, stereo_map)
}

fn stereo_map(frame: &[f32]) -> Stereo {
    match frame {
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
    }
}

#[inline(always)]
fn wav_convert<const W: usize, F: Fn(&[u8; W]) -> f32>(
    buf: &[u8],
    ch: usize,
    conv: F,
    out: &mut Vec<Stereo>,
    frame: &mut [f32],
) {
    let samples = buf.as_chunks::<W>().0;
    if ch == 1 {
        for a in samples {
            let v = finite(conv(a));
            out.push([v, v]);
        }
    } else if ch == 2 {
        for pair in samples.as_chunks::<2>().0 {
            out.push([finite(conv(&pair[0])), finite(conv(&pair[1]))]);
        }
    } else {
        for frame_bytes in samples.chunks_exact(ch) {
            for (c, dst) in frame.iter_mut().enumerate() {
                *dst = conv(&frame_bytes[c]);
            }
            out.push(stereo_map(frame));
        }
    }
}

/// Fast path for uncompressed RIFF/WAVE PCM and IEEE float stereo decoding.
/// It reproduces symphonia's sample conversion order and the `stereo_map`
/// channel mix exactly, but streams the data with a single pass instead of
/// packet buffers. Anything unusual (compressed WAV, mismatched block
/// alignment, truncated data) returns None so the general decoder handles it.
fn wav_stereo(path: &Path, seconds: f64) -> Option<Result<Decoded<Stereo>>> {
    use std::io::{BufReader, Read, Seek, SeekFrom};
    let file = File::open(path).ok()?;
    let file_len = file.metadata().ok()?.len();
    if file_len < 44 {
        return None;
    }
    let mut r = BufReader::with_capacity(256 * 1024, file);
    let mut head = [0u8; 12];
    r.read_exact(&mut head).ok()?;
    if &head[0..4] != b"RIFF" || &head[8..12] != b"WAVE" {
        return None;
    }
    let mut fmt: Option<(u16, u16, u32, u16)> = None;
    let mut data: Option<(u64, u64)> = None;
    let mut pos = 12u64;
    while pos + 8 <= file_len {
        let mut h = [0u8; 8];
        if r.read_exact(&mut h).is_err() {
            return None;
        }
        let size = u32::from_le_bytes([h[4], h[5], h[6], h[7]]) as u64;
        let body = pos + 8;
        let next = body.saturating_add(size).saturating_add(size & 1);
        if &h[0..4] == b"fmt " {
            if !(16..=1 << 20).contains(&size) {
                return None;
            }
            let mut f = vec![0u8; size as usize];
            if r.read_exact(&mut f).is_err() {
                return None;
            }
            let mut tag = u16::from_le_bytes([f[0], f[1]]);
            let channels = u16::from_le_bytes([f[2], f[3]]);
            let rate = u32::from_le_bytes([f[4], f[5], f[6], f[7]]);
            let block_align = u16::from_le_bytes([f[12], f[13]]);
            let bits = u16::from_le_bytes([f[14], f[15]]);
            if tag == 0xFFFE && f.len() >= 26 {
                tag = u16::from_le_bytes([f[24], f[25]]);
            }
            if channels == 0
                || channels > 64
                || rate == 0
                || rate > 768_000
                || !bits.is_multiple_of(8)
            {
                return None;
            }
            let bytes = (bits / 8) as usize;
            if block_align as usize != channels as usize * bytes {
                return None;
            }
            let supported = matches!(
                (tag, bits),
                (1, 8) | (1, 16) | (1, 24) | (1, 32) | (3, 32) | (3, 64)
            );
            if !supported {
                return None;
            }
            fmt = Some((tag, channels, rate, bits));
        } else if &h[0..4] == b"data" {
            data = Some((body, size));
        }
        if fmt.is_some() && data.is_some() {
            break;
        }
        if next > file_len || r.seek(SeekFrom::Start(next)).is_err() {
            return None;
        }
        pos = next;
    }
    let (tag, channels, rate, bits) = fmt?;
    let (data_pos, data_size) = data?;
    if data_size == 0 || data_pos.checked_add(data_size)? > file_len {
        return None;
    }
    let block_align = channels as u64 * (bits / 8) as u64;
    if data_size % block_align != 0 {
        return None;
    }
    let frames_total = data_size / block_align;
    let limit = cap(rate, seconds) as u64;
    let frames = frames_total.min(limit);
    if r.seek(SeekFrom::Start(data_pos)).is_err() {
        return None;
    }
    let frames = usize::try_from(frames).ok()?;
    let ch = channels as usize;
    let mut out: Vec<Stereo> = Vec::with_capacity(frames);
    let block_frames = (512 * 1024 / (block_align as usize)).max(1);
    let mut buf = vec![0u8; block_frames * block_align as usize];
    let mut remaining = frames;
    let mut frame = vec![0f32; ch];
    // Monomorphised inner loops: the sample format is chosen once per block
    // instead of branching per sample.
    macro_rules! blocks {
        ($w:expr, $conv:expr) => {{
            const W: usize = $w;
            let conv = $conv;
            while remaining > 0 {
                let batch = remaining.min(block_frames);
                let bytes = batch * block_align as usize;
                if r.read_exact(&mut buf[..bytes]).is_err() {
                    return Some(Err(anyhow::anyhow!("读取 WAV 数据失败")));
                }
                wav_convert::<W, _>(&buf[..bytes], ch, conv, &mut out, &mut frame);
                remaining -= batch;
            }
        }};
    }
    match (tag, bits) {
        (1, 8) => blocks!(1usize, |b: &[u8; 1]| (b[0] as f32 / 128.0) - 1.0),
        (1, 16) => blocks!(2usize, |b: &[u8; 2]| i16::from_le_bytes(*b) as f32
            / 32_768.0),
        (1, 24) => blocks!(3usize, |b: &[u8; 3]| {
            let v = (b[0] as i32) | ((b[1] as i32) << 8) | ((b[2] as i32) << 16);
            ((v << 8) >> 8) as f32 / 8_388_608.0
        }),
        (1, 32) => blocks!(4usize, |b: &[u8; 4]| {
            (i32::from_le_bytes(*b) as f64 / 2_147_483_648.0) as f32
        }),
        (3, 32) => blocks!(4usize, |b: &[u8; 4]| f32::from_le_bytes(*b)),
        (3, 64) => blocks!(8usize, |b: &[u8; 8]| f64::from_le_bytes(*b) as f32),
        _ => return None,
    }
    Some(Ok(Decoded {
        pcm: out,
        rate,
        channels,
        duration: frames_total as f64 / rate as f64,
        incomplete: frames_total > frames as u64,
    }))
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

#[cfg(test)]
mod tests {
    use super::*;

    fn write_wav(path: &Path, tag: u16, channels: u16, rate: u32, bits: u16, data: &[u8]) {
        let block_align = channels * (bits / 8);
        let byte_rate = rate * block_align as u32;
        let mut out = Vec::new();
        out.extend_from_slice(b"RIFF");
        out.extend_from_slice(&(36 + data.len() as u32 + (data.len() & 1) as u32).to_le_bytes());
        out.extend_from_slice(b"WAVEfmt ");
        out.extend_from_slice(&16u32.to_le_bytes());
        out.extend_from_slice(&tag.to_le_bytes());
        out.extend_from_slice(&channels.to_le_bytes());
        out.extend_from_slice(&rate.to_le_bytes());
        out.extend_from_slice(&byte_rate.to_le_bytes());
        out.extend_from_slice(&block_align.to_le_bytes());
        out.extend_from_slice(&bits.to_le_bytes());
        out.extend_from_slice(b"data");
        out.extend_from_slice(&(data.len() as u32).to_le_bytes());
        out.extend_from_slice(data);
        if data.len() & 1 == 1 {
            out.push(0);
        }
        std::fs::write(path, out).unwrap();
    }

    fn sample_bytes(tag: u16, bits: u16, v: f32) -> Vec<u8> {
        match (tag, bits) {
            (1, 8) => vec![((v.clamp(-1., 1.) + 1.) * 128.) as u8],
            (1, 16) => ((v.clamp(-1., 1.) * 32767.) as i16).to_le_bytes().to_vec(),
            (1, 24) => {
                let s = (v.clamp(-1., 1.) * 8_388_607.) as i32;
                vec![s as u8, (s >> 8) as u8, (s >> 16) as u8]
            }
            (1, 32) => ((v.clamp(-1., 1.) * 2_147_483_647.) as i32)
                .to_le_bytes()
                .to_vec(),
            (3, 32) => v.to_le_bytes().to_vec(),
            (3, 64) => (v as f64).to_le_bytes().to_vec(),
            _ => unreachable!(),
        }
    }

    #[test]
    fn fast_wav_decoder_matches_symphonia() {
        let dir = tempfile::tempdir().unwrap();
        let values = [
            0.0, 0.5, -0.5, 1.0, -1.0, 0.9999, -0.9999, 0.001, -0.001, 0.25,
        ];
        let mut n = 0usize;
        for (tag, bits) in [(1, 8), (1, 16), (1, 24), (1, 32), (3, 32), (3, 64)] {
            for channels in [1u16, 2, 3, 6] {
                for prefix in [0.01f64, 5.0] {
                    n += 1;
                    let path = dir.path().join(format!("t{n}.wav"));
                    let mut data = Vec::new();
                    for i in 0..400usize {
                        for c in 0..channels as usize {
                            data.extend(sample_bytes(tag, bits, values[(i + c) % values.len()]));
                        }
                    }
                    write_wav(&path, tag, channels, 44_100, bits, &data);
                    let fast = decode_stereo(&path, prefix).unwrap();
                    let slow = symphonia::<Stereo, _>(&path, prefix, &stereo_map).unwrap();
                    assert_eq!(fast.rate, slow.rate, "{tag}/{bits}/{channels}/{prefix}");
                    assert_eq!(
                        fast.channels, slow.channels,
                        "{tag}/{bits}/{channels}/{prefix}"
                    );
                    assert_eq!(
                        fast.incomplete, slow.incomplete,
                        "{tag}/{bits}/{channels}/{prefix}"
                    );
                    assert_eq!(
                        fast.pcm.len(),
                        slow.pcm.len(),
                        "{tag}/{bits}/{channels}/{prefix}"
                    );
                    for (i, (a, b)) in fast.pcm.iter().zip(&slow.pcm).enumerate() {
                        assert_eq!(
                            (a[0].to_bits(), a[1].to_bits()),
                            (b[0].to_bits(), b[1].to_bits()),
                            "sample {i} {tag}/{bits}/{channels}/{prefix}"
                        );
                    }
                }
            }
        }
    }
}

//! Splicerr-compatible MP3 -> 16-bit PCM WAV conversion.
//! Ports Splicerr (`src-tauri/src/export.rs`, MIT, Robert-K/splicerr):
//! - symphonia decode (gapless disabled so container padding/delay stays intact)
//! - strip LAME encoder delay (576) + MP3 decoder delay (529) = 1105 samples
//! - snap loop duration to an integer number of beats when within [0, 1) ms
//! - write interleaved 16-bit little-endian RIFF/WAVE (no extra crates needed)

use anyhow::{Result as Checked, ensure};
use std::fs::File;
use std::io::{Cursor, Seek, SeekFrom, Write};
use std::path::Path;
use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::DecoderOptions;
use symphonia::core::errors::Error as SymError;
use symphonia::core::formats::FormatOptions;
use symphonia::core::io::MediaSource;
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;

const MP3_DELAY: usize = 576 + 529;

fn exact_length_ms(duration_ms: f64, bpm: Option<f64>) -> Option<f64> {
    let b = bpm.filter(|b| *b > 0.0)?;
    let beat_ms = 60_000.0 / b;
    let exact_ms = (duration_ms / beat_ms).round() * beat_ms;
    if (exact_ms - duration_ms) >= 0.0 && (exact_ms - duration_ms) < 1.0 {
        Some(exact_ms)
    } else {
        None
    }
}

pub fn convert(
    mp3_bytes: &[u8],
    out_path: &str,
    duration_ms: f64,
    bpm: Option<f64>,
    cut_delay: bool,
) -> Result<(u32, u16, usize), String> {
    stream(
        Box::new(Cursor::new(mp3_bytes.to_vec())),
        Path::new(out_path),
        duration_ms,
        bpm,
        cut_delay,
    )
    .map_err(|e| format!("{e:#}"))
}

fn requested_frames(duration_ms: f64, bpm: Option<f64>, cut_delay: bool, rate: u32) -> usize {
    if duration_ms <= 0. {
        return usize::MAX;
    }
    let ms = exact_length_ms(duration_ms, bpm).unwrap_or(duration_ms + 1.);
    let count = (ms / 1000. * f64::from(rate)).ceil() as usize;
    count.saturating_add(if cut_delay { 0 } else { MP3_DELAY })
}

fn header(out: &mut impl Write, rate: u32, channels: u16, bytes: u32) -> std::io::Result<()> {
    let frame = channels * 2;
    out.write_all(b"RIFF")?;
    out.write_all(&(bytes + 36).to_le_bytes())?;
    out.write_all(b"WAVEfmt ")?;
    out.write_all(&16u32.to_le_bytes())?;
    out.write_all(&1u16.to_le_bytes())?;
    out.write_all(&channels.to_le_bytes())?;
    out.write_all(&rate.to_le_bytes())?;
    out.write_all(&(rate * u32::from(frame)).to_le_bytes())?;
    out.write_all(&frame.to_le_bytes())?;
    out.write_all(&16u16.to_le_bytes())?;
    out.write_all(b"data")?;
    out.write_all(&bytes.to_le_bytes())
}

/// Decode directly into a temporary file. Peak memory is independent of the
/// track length, and a short preview stops the decoder after its final packet.
fn stream(
    src: Box<dyn MediaSource>,
    path: &Path,
    duration_ms: f64,
    bpm: Option<f64>,
    cut_delay: bool,
) -> Checked<(u32, u16, usize)> {
    ensure!(
        duration_ms.is_finite() && duration_ms >= 0. && bpm.is_none_or(|n| n.is_finite() && n > 0.),
        "Invalid duration or tempo"
    );
    let source = MediaSourceStream::new(src, Default::default());
    let mut hint = Hint::new();
    hint.with_extension("mp3");
    let probed = symphonia::default::get_probe()
        .format(
            &hint,
            source,
            &FormatOptions {
                enable_gapless: false,
                ..Default::default()
            },
            &MetadataOptions::default(),
        )
        .map_err(|e| anyhow::anyhow!("Unreadable MP3: {e}"))?;
    let mut format = probed.format;
    let track = format
        .tracks()
        .iter()
        .find(|t| t.codec_params.codec != symphonia::core::codecs::CODEC_TYPE_NULL)
        .ok_or_else(|| anyhow::anyhow!("MP3 has no audio track"))?;
    let track_id = track.id;
    let mut decoder = symphonia::default::get_codecs()
        .make(&track.codec_params, &DecoderOptions::default())
        .map_err(|e| anyhow::anyhow!("No MP3 decoder: {e}"))?;

    let mut frames = 0usize;
    let mut rate = 0;
    let mut channels = 0;
    let mut skip = if cut_delay { MP3_DELAY } else { 0 };
    let mut limit = usize::MAX;
    let mut buffer: Option<SampleBuffer<f32>> = None;
    let mut pcm = Vec::with_capacity(8192);
    crate::audio::atomic_file(path, |out| {
        out.write_all(&[0; 44])?;
        while frames < limit {
            let packet = match format.next_packet() {
                Ok(p) => p,
                Err(SymError::IoError(ref e)) if e.kind() == std::io::ErrorKind::UnexpectedEof => {
                    break;
                }
                Err(e) => return Err(e.into()),
            };
            if packet.track_id() != track_id {
                continue;
            }
            let decoded = match decoder.decode(&packet) {
                Ok(d) => d,
                Err(SymError::DecodeError(_)) => continue,
                Err(e) => return Err(e.into()),
            };
            let spec = *decoded.spec();
            let count = spec.channels.count();
            ensure!(
                (1..=2).contains(&count) && (1..=768000).contains(&spec.rate),
                "Unsupported MP3 layout"
            );
            if rate == 0 {
                channels = count as u16;
                rate = spec.rate;
                limit = requested_frames(duration_ms, bpm, cut_delay, rate);
            }
            ensure!(
                spec.rate == rate && count == channels as usize,
                "Stream format changed"
            );
            if buffer
                .as_ref()
                .is_none_or(|b| b.capacity() < decoded.capacity() * count)
            {
                buffer = Some(SampleBuffer::new(decoded.capacity() as u64, spec));
            }
            let buf = buffer.as_mut().unwrap();
            buf.copy_interleaved_ref(decoded);
            let packet_frames = buf.samples().len() / count;
            let unused = skip.min(packet_frames);
            skip -= unused;
            let take = (packet_frames - unused).min(limit - frames);
            frames += take;
            ensure!(
                frames <= ((u32::MAX - 36) as usize) / (count * 2),
                "WAV exceeds RIFF size limit"
            );
            pcm.clear();
            for &sample in &buf.samples()[unused * count..(unused + take) * count] {
                pcm.extend_from_slice(
                    &((sample.clamp(-1., 1.) * 32767.).round() as i16).to_le_bytes(),
                );
            }
            out.write_all(&pcm)?;
        }
        ensure!(rate > 0 && frames > 0, "MP3 contains no decoded audio");
        out.seek(SeekFrom::Start(0))?;
        header(out, rate, channels, frames as u32 * u32::from(channels) * 2)?;
        Ok(())
    })?;
    Ok((rate, channels, frames))
}

pub fn run_mp3_wav(args: &[String]) -> Result<(), String> {
    let mut input: Option<String> = None;
    let mut output: Option<String> = None;
    let mut duration_ms: f64 = 0.0;
    let mut bpm: Option<f64> = None;
    let mut cut_delay = true;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--in" => {
                i += 1;
                input = args.get(i).cloned();
            }
            "--out" => {
                i += 1;
                output = args.get(i).cloned();
            }
            "--duration-ms" => {
                i += 1;
                duration_ms = args.get(i).and_then(|s| s.parse().ok()).unwrap_or(0.0);
            }
            "--bpm" => {
                i += 1;
                let v: f64 = args.get(i).and_then(|s| s.parse().ok()).unwrap_or(0.0);
                bpm = if v > 0.0 { Some(v) } else { None };
            }
            "--cut-delay" => {
                i += 1;
                cut_delay = args.get(i).map(|s| s != "0").unwrap_or(true);
            }
            other => return Err(format!("unknown argument: {other}")),
        }
        i += 1;
    }
    let input = input.ok_or("--in is required")?;
    let output = output.ok_or("--out is required")?;
    let file = File::open(&input).map_err(|e| format!("Cannot read MP3: {e}"))?;
    let path = Path::new(&output);
    if path.exists() && path.canonicalize().ok() == std::fs::canonicalize(&input).ok() {
        return Err("Input and output must be different files".into());
    }
    let (sample_rate, channels, frames) =
        stream(Box::new(file), path, duration_ms, bpm, cut_delay).map_err(|e| format!("{e:#}"))?;
    let out = serde_json::json!({
        "path": output,
        "sampleRate": sample_rate,
        "channels": channels,
        "frames": frames,
        "durationSec": frames as f64 / sample_rate as f64,
    });
    println!(
        "{}",
        serde_json::to_string(&out).map_err(|e| e.to_string())?
    );
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn timing_and_failed_conversions_preserve_existing_files() -> anyhow::Result<()> {
        assert_eq!(requested_frames(499.8, Some(120.), true, 48_000), 24_000);
        assert_eq!(
            requested_frames(100., None, false, 48_000),
            4_848 + MP3_DELAY
        );
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("existing.wav");
        std::fs::write(&path, b"unchanged")?;
        let name = path.to_str().unwrap();
        assert!(convert(&[0; 16], name, 500., None, true).is_err());
        let err =
            run_mp3_wav(&["--in".into(), name.into(), "--out".into(), name.into()]).unwrap_err();
        assert!(err.contains("different files"));
        assert_eq!(std::fs::read(path)?, b"unchanged");
        Ok(())
    }
}

//! Splicerr-compatible MP3 -> 16-bit PCM WAV conversion.
//! Ports Splicerr (`src-tauri/src/export.rs`, MIT, Robert-K/splicerr):
//! - symphonia decode (gapless disabled so container padding/delay stays intact)
//! - strip LAME encoder delay (576) + MP3 decoder delay (529) = 1105 samples
//! - snap loop duration to an integer number of beats when within [0, 1) ms
//! - write interleaved 16-bit little-endian RIFF/WAVE (no extra crates needed)

use std::fs::File;
use std::io::{BufWriter, Cursor, Write};
use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::DecoderOptions;
use symphonia::core::errors::Error as SymError;
use symphonia::core::formats::FormatOptions;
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

pub fn convert(mp3_bytes: &[u8], out_path: &str, duration_ms: f64, bpm: Option<f64>, cut_delay: bool) -> Result<(u32, u16, usize), String> {
    let source = MediaSourceStream::new(Box::new(Cursor::new(mp3_bytes.to_vec())), Default::default());
    let mut hint = Hint::new();
    hint.with_extension("mp3");
    let probed = symphonia::default::get_probe()
        .format(
            &hint,
            source,
            &FormatOptions { enable_gapless: false, ..Default::default() },
            &MetadataOptions::default(),
        )
        .map_err(|e| format!("Unreadable MP3: {e}"))?;
    let mut format = probed.format;
    let track = format
        .tracks()
        .iter()
        .find(|t| t.codec_params.codec != symphonia::core::codecs::CODEC_TYPE_NULL)
        .ok_or_else(|| "MP3 has no audio track".to_string())?;
    let track_id = track.id;
    let mut decoder = symphonia::default::get_codecs()
        .make(&track.codec_params, &DecoderOptions::default())
        .map_err(|e| format!("No MP3 decoder: {e}"))?;

    let mut channels: Vec<Vec<f32>> = Vec::new();
    let mut sample_rate: u32 = 0;

    loop {
        let packet = match format.next_packet() {
            Ok(p) => p,
            Err(SymError::IoError(ref e)) if e.kind() == std::io::ErrorKind::UnexpectedEof => break,
            Err(SymError::ResetRequired) => break,
            Err(SymError::IoError(_)) => break,
            Err(e) => return Err(format!("MP3 packet error: {e}")),
        };
        if packet.track_id() != track_id {
            continue;
        }
        let decoded = match decoder.decode(&packet) {
            Ok(buf) => buf,
            Err(SymError::DecodeError(_)) => continue,
            Err(e) => return Err(format!("MP3 decode error: {e}")),
        };
        let spec = *decoded.spec();
        sample_rate = spec.rate;
        let count = spec.channels.count();
        if count == 0 {
            continue;
        }
        if channels.is_empty() {
            channels = vec![Vec::new(); count];
        }
        let mut buf = SampleBuffer::<f32>::new(decoded.capacity() as u64, spec);
        buf.copy_interleaved_ref(decoded);
        let slice = buf.samples();
        for frame in slice.chunks_exact(count) {
            for (ch, sample) in channels.iter_mut().zip(frame.iter()) {
                ch.push(*sample);
            }
        }
    }

    if channels.is_empty() || sample_rate == 0 {
        return Err("MP3 contains no decoded audio".to_string());
    }

    let rate = sample_rate as f64;
    let start = if cut_delay { MP3_DELAY } else { 0 };
    let length: Option<usize> = if duration_ms > 0.0 {
        let length_ms = exact_length_ms(duration_ms, bpm).unwrap_or(duration_ms + 1.0);
        let samples = (length_ms / 1000.0 * rate).ceil() as usize;
        Some(if cut_delay { samples } else { samples + MP3_DELAY })
    } else {
        None
    };

    for ch in &mut channels {
        let drain_to = start.min(ch.len());
        ch.drain(..drain_to);
        if let Some(len) = length {
            ch.truncate(len);
        }
    }

    let num_channels = channels.len() as u16;
    let frames = channels.iter().map(|c| c.len()).min().unwrap_or(0);
    let data_len = frames * (num_channels as usize) * 2;

    let file = File::create(out_path).map_err(|e| format!("Cannot create WAV: {e}"))?;
    let mut w = BufWriter::new(file);
    let riff_size = (36u64 + data_len as u64) as u32;
    let byte_rate = sample_rate * (num_channels as u32) * 2;
    let block_align = num_channels * 2;

    w.write_all(b"RIFF").map_err(|e| e.to_string())?;
    w.write_all(&riff_size.to_le_bytes()).map_err(|e| e.to_string())?;
    w.write_all(b"WAVE").map_err(|e| e.to_string())?;
    w.write_all(b"fmt ").map_err(|e| e.to_string())?;
    w.write_all(&16u32.to_le_bytes()).map_err(|e| e.to_string())?;
    w.write_all(&1u16.to_le_bytes()).map_err(|e| e.to_string())?; // PCM
    w.write_all(&num_channels.to_le_bytes()).map_err(|e| e.to_string())?;
    w.write_all(&sample_rate.to_le_bytes()).map_err(|e| e.to_string())?;
    w.write_all(&byte_rate.to_le_bytes()).map_err(|e| e.to_string())?;
    w.write_all(&block_align.to_le_bytes()).map_err(|e| e.to_string())?;
    w.write_all(&16u16.to_le_bytes()).map_err(|e| e.to_string())?;
    w.write_all(b"data").map_err(|e| e.to_string())?;
    w.write_all(&(data_len as u32).to_le_bytes()).map_err(|e| e.to_string())?;

    for i in 0..frames {
        for ch in &channels {
            let sample = (ch[i].clamp(-1.0, 1.0) * 32767.0).round() as i16;
            w.write_all(&sample.to_le_bytes()).map_err(|e| e.to_string())?;
        }
    }
    w.flush().map_err(|e| e.to_string())?;
    Ok((sample_rate, num_channels, frames))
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
            "--in" => { i += 1; input = args.get(i).cloned(); }
            "--out" => { i += 1; output = args.get(i).cloned(); }
            "--duration-ms" => { i += 1; duration_ms = args.get(i).and_then(|s| s.parse().ok()).unwrap_or(0.0); }
            "--bpm" => { i += 1; let v: f64 = args.get(i).and_then(|s| s.parse().ok()).unwrap_or(0.0); bpm = if v > 0.0 { Some(v) } else { None }; }
            "--cut-delay" => { i += 1; cut_delay = args.get(i).map(|s| s != "0").unwrap_or(true); }
            other => return Err(format!("unknown argument: {other}")),
        }
        i += 1;
    }
    let input = input.ok_or("--in is required")?;
    let output = output.ok_or("--out is required")?;
    let bytes = std::fs::read(&input).map_err(|e| format!("Cannot read MP3: {e}"))?;
    let (sample_rate, channels, frames) = convert(&bytes, &output, duration_ms, bpm, cut_delay)?;
    let out = serde_json::json!({
        "path": output,
        "sampleRate": sample_rate,
        "channels": channels,
        "frames": frames,
        "durationSec": frames as f64 / sample_rate as f64,
    });
    println!("{}", serde_json::to_string(&out).map_err(|e| e.to_string())?);
    Ok(())
}

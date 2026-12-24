use std::fs::File;
use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::DecoderOptions;
use symphonia::core::errors::Error as SymError;
use symphonia::core::formats::FormatOptions;
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;

/// Decode any symphonia-supported format to mono f32 (first `max_seconds`).
/// Returns (samples, sample_rate, channels).
pub fn decode_via_symphonia(path: &str, max_seconds: f64) -> Result<(Vec<f32>, u32, u16), String> {
    let file = File::open(path).map_err(|e| e.to_string())?;
    let mss = MediaSourceStream::new(Box::new(file), Default::default());
    let mut hint = Hint::new();
    if let Some(ext) = std::path::Path::new(path).extension().and_then(|e| e.to_str()) {
        hint.with_extension(ext);
    }
    let probed = symphonia::default::get_probe()
        .format(&hint, mss, &FormatOptions { enable_gapless: true, ..Default::default() }, &MetadataOptions::default())
        .map_err(|e| e.to_string())?;
    let mut format = probed.format;

    let track = format
        .tracks()
        .iter()
        .find(|t| t.codec_params.codec != symphonia::core::codecs::CODEC_TYPE_NULL)
        .ok_or_else(|| "no decodable track".to_string())?;
    let track_id = track.id;
    let mut decoder = symphonia::default::get_codecs()
        .make(&track.codec_params, &DecoderOptions::default())
        .map_err(|e| e.to_string())?;

    let mut mono: Vec<f32> = Vec::new();
    let mut out_rate = track.codec_params.sample_rate.unwrap_or(44100);
    let mut out_channels: u16 = 1;
    let mut sample_buf: Option<SampleBuffer<f32>> = None;

    // Bound packet iterations and consecutive decode failures so a corrupt or
    // hostile compressed stream can never spin forever on one file.
    let mut packets_seen: usize = 0;
    let max_packets = ((max_seconds * 200.0) as usize).max(20_000);
    let mut consecutive_errors: usize = 0;

    loop {
        let packet = match format.next_packet() {
            Ok(p) => p,
            Err(SymError::IoError(e)) if e.kind() == std::io::ErrorKind::UnexpectedEof => break,
            Err(SymError::ResetRequired) => break,
            Err(_) => break,
        };
        packets_seen += 1;
        if packets_seen > max_packets {
            break;
        }
        if packet.track_id() != track_id {
            continue;
        }
        match decoder.decode(&packet) {
            Ok(decoded) => {
                consecutive_errors = 0;
                let spec = *decoded.spec();
                out_rate = spec.rate;
                out_channels = spec.channels.count() as u16;
                let capacity = decoded.capacity() as u64;
                if sample_buf.is_none() {
                    sample_buf = Some(SampleBuffer::<f32>::new(capacity, spec));
                }
                let buf = sample_buf.as_mut().unwrap();
                buf.copy_interleaved_ref(decoded);
                let samples = buf.samples();
                let ch = out_channels.max(1) as usize;
                for frame in samples.chunks_exact(ch) {
                    let mut sum = 0.0f32;
                    for v in frame {
                        sum += *v;
                    }
                    mono.push(sum / ch as f32);
                }
                let max_frames = (out_rate as f64 * max_seconds) as usize;
                if mono.len() >= max_frames {
                    mono.truncate(max_frames);
                    break;
                }
            }
            Err(SymError::DecodeError(_)) => {
                consecutive_errors += 1;
                if consecutive_errors > 1024 {
                    break;
                }
                continue;
            }
            Err(_) => break,
        }
    }

    if mono.is_empty() {
        return Err("decoded zero samples".into());
    }
    Ok((mono, out_rate, out_channels))
}

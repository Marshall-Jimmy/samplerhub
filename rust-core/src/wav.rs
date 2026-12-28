use std::fs::File;
use std::io::{BufReader, Read, Seek, SeekFrom};

pub struct WavData {
    pub sample_rate: u32,
    pub channels: u16,
    #[allow(dead_code)]
    pub bits: u16,
    pub bit_rate: u32,
    pub duration: f64,
    #[allow(dead_code)]
    pub total_frames: u64,
    /// Mono, normalized to [-1, 1], capped at the requested duration.
    pub samples: Vec<f32>,
}

fn find_chunk<R: Read + Seek>(r: &mut R, file_len: u64, id: &[u8; 4]) -> Result<Option<(u64, u32)>, String> {
    r.seek(SeekFrom::Start(12)).map_err(|e| e.to_string())?;
    let mut head = [0u8; 8];
    loop {
        if r.read_exact(&mut head).is_err() {
            return Ok(None);
        }
        let chunk_id = &head[0..4];
        let size = u32::from_le_bytes([head[4], head[5], head[6], head[7]]);
        let data_pos = r.stream_position().map_err(|e| e.to_string())?;
        if chunk_id == id {
            return Ok(Some((data_pos, size)));
        }
        let next = data_pos + size as u64 + (size as u64 & 1);
        if next >= file_len {
            return Ok(None);
        }
        r.seek(SeekFrom::Start(next)).map_err(|e| e.to_string())?;
    }
}

pub fn decode_wav(path: &str, max_seconds: f64) -> Result<WavData, String> {
    let file = File::open(path).map_err(|e| e.to_string())?;
    let file_len = file.metadata().map_err(|e| e.to_string())?.len();
    let mut r = BufReader::new(file);
    let mut riff = [0u8; 12];
    r.read_exact(&mut riff).map_err(|e| e.to_string())?;
    if &riff[0..4] != b"RIFF" || &riff[8..12] != b"WAVE" {
        return Err("not a RIFF/WAVE file".into());
    }

    let (fmt_pos, fmt_size) = find_chunk(&mut r, file_len, b"fmt ")?
        .ok_or_else(|| "missing fmt chunk".to_string())?;
    if fmt_size < 16 {
        return Err("fmt chunk too small".into());
    }
    let mut fmt = vec![0u8; fmt_size.min(40) as usize];
    r.seek(SeekFrom::Start(fmt_pos)).map_err(|e| e.to_string())?;
    r.read_exact(&mut fmt).map_err(|e| e.to_string())?;

    let mut audio_format = u16::from_le_bytes([fmt[0], fmt[1]]);
    let channels = u16::from_le_bytes([fmt[2], fmt[3]]);
    let sample_rate = u32::from_le_bytes([fmt[4], fmt[5], fmt[6], fmt[7]]);
    let byte_rate = u32::from_le_bytes([fmt[8], fmt[9], fmt[10], fmt[11]]);
    let block_align = u16::from_le_bytes([fmt[12], fmt[13]]);
    let bits = u16::from_le_bytes([fmt[14], fmt[15]]);
    if audio_format == 0xFFFE && fmt.len() >= 26 {
        // WAVE_FORMAT_EXTENSIBLE: the real format is the first two bytes of the subformat GUID.
        audio_format = u16::from_le_bytes([fmt[24], fmt[25]]);
    }
    if channels == 0 || sample_rate == 0 || block_align == 0 {
        return Err("invalid fmt chunk".into());
    }

    let (data_pos, data_size) = find_chunk(&mut r, file_len, b"data")?
        .ok_or_else(|| "missing data chunk".to_string())?;
    let avail = file_len.saturating_sub(data_pos);
    let data_len = (data_size as u64).min(avail);
    let total_frames = data_len / block_align as u64;
    let effective_byte_rate = if byte_rate > 0 { byte_rate } else { sample_rate * block_align as u32 };
    let duration = if effective_byte_rate > 0 {
        data_len as f64 / effective_byte_rate as f64
    } else {
        total_frames as f64 / sample_rate as f64
    };
    let bit_rate = sample_rate.saturating_mul(channels as u32).saturating_mul(bits as u32);

    let max_frames = if max_seconds > 0.0 { (sample_rate as f64 * max_seconds) as u64 } else { u64::MAX };
    let frames_to_read = total_frames.min(max_frames);
    let bytes_to_read = (frames_to_read * block_align as u64).min(data_len) as usize;

    r.seek(SeekFrom::Start(data_pos)).map_err(|e| e.to_string())?;
    let mut raw = vec![0u8; bytes_to_read];
    r.read_exact(&mut raw).map_err(|e| e.to_string())?;

    let channels_usize = channels as usize;
    let bytes_per_sample = (bits / 8) as usize;
    let mut samples = Vec::with_capacity(frames_to_read as usize);
    match (audio_format, bits) {
        (1, 8) => {
            for frame in raw.chunks_exact(block_align as usize) {
                let mut sum = 0.0f32;
                for c in 0..channels_usize {
                    sum += (frame[c] as f32 - 128.0) / 128.0;
                }
                samples.push(sum / channels_usize as f32);
            }
        }
        (1, 16) => {
            for frame in raw.chunks_exact(block_align as usize) {
                let mut sum = 0.0f32;
                for c in 0..channels_usize {
                    let o = c * 2;
                    let v = i16::from_le_bytes([frame[o], frame[o + 1]]) as f32 / 32768.0;
                    sum += v;
                }
                samples.push(sum / channels_usize as f32);
            }
        }
        (1, 24) => {
            for frame in raw.chunks_exact(block_align as usize) {
                let mut sum = 0.0f32;
                for c in 0..channels_usize {
                    let o = c * 3;
                    let mut v = (frame[o] as i32) | ((frame[o + 1] as i32) << 8) | ((frame[o + 2] as i32) << 16);
                    if v & 0x0080_0000 != 0 {
                        v |= !0x00FF_FFFF;
                    }
                    sum += v as f32 / 8_388_608.0;
                }
                samples.push(sum / channels_usize as f32);
            }
        }
        (1, 32) => {
            for frame in raw.chunks_exact(block_align as usize) {
                let mut sum = 0.0f32;
                for c in 0..channels_usize {
                    let o = c * 4;
                    let v = i32::from_le_bytes([frame[o], frame[o + 1], frame[o + 2], frame[o + 3]]) as f32 / 2_147_483_648.0;
                    sum += v;
                }
                samples.push(sum / channels_usize as f32);
            }
        }
        (3, 32) => {
            for frame in raw.chunks_exact(block_align as usize) {
                let mut sum = 0.0f32;
                for c in 0..channels_usize {
                    let o = c * 4;
                    sum += f32::from_le_bytes([frame[o], frame[o + 1], frame[o + 2], frame[o + 3]]);
                }
                samples.push(sum / channels_usize as f32);
            }
        }
        (3, 64) => {
            for frame in raw.chunks_exact(block_align as usize) {
                let mut sum = 0.0f32;
                for c in 0..channels_usize {
                    let o = c * 8;
                    let v = f64::from_le_bytes([
                        frame[o], frame[o + 1], frame[o + 2], frame[o + 3], frame[o + 4], frame[o + 5], frame[o + 6], frame[o + 7],
                    ]);
                    sum += v as f32;
                }
                samples.push(sum / channels_usize as f32);
            }
        }
        _ => {
            return Err(format!("unsupported WAV encoding: format={audio_format}, bits={bits}, bytesPerSample={bytes_per_sample}"));
        }
    }

    Ok(WavData {
        sample_rate,
        channels,
        bits,
        bit_rate,
        duration,
        total_frames,
        samples,
    })
}

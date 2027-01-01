use std::fs::File;
use std::io::{BufReader, Read, Seek, SeekFrom};

const MAX_CHANNELS: u16 = 64;
const MAX_SAMPLE_RATE: u32 = 768_000;
const MAX_DECODE_BYTES: usize = 128 * 1024 * 1024;
const MAX_DECODE_FRAMES: usize = 30_000_000;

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

fn find_chunk<R: Read + Seek>(
    r: &mut R,
    file_len: u64,
    id: &[u8; 4],
) -> Result<Option<(u64, u32)>, String> {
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
    decode_wav_reader(&mut r, file_len, max_seconds)
}

/// Decode WAV bytes already loaded in memory. Produces exactly the same PCM
/// as `decode_wav` so the importer can fingerprint and decode from one read.
pub fn decode_wav_bytes(bytes: &[u8], max_seconds: f64) -> Result<WavData, String> {
    let mut r = std::io::Cursor::new(bytes);
    decode_wav_reader(&mut r, bytes.len() as u64, max_seconds)
}

fn decode_wav_reader<R: Read + Seek>(
    r: &mut R,
    file_len: u64,
    max_seconds: f64,
) -> Result<WavData, String> {
    let mut riff = [0u8; 12];
    r.read_exact(&mut riff).map_err(|e| e.to_string())?;
    if &riff[0..4] != b"RIFF" || &riff[8..12] != b"WAVE" {
        return Err("not a RIFF/WAVE file".into());
    }

    let (fmt_pos, fmt_size) =
        find_chunk(r, file_len, b"fmt ")?.ok_or_else(|| "missing fmt chunk".to_string())?;
    if fmt_size < 16 {
        return Err("fmt chunk too small".into());
    }
    let mut fmt = vec![0u8; fmt_size.min(40) as usize];
    r.seek(SeekFrom::Start(fmt_pos))
        .map_err(|e| e.to_string())?;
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
    let bytes_per_sample = (bits / 8) as usize;
    let supported = matches!(
        (audio_format, bits),
        (1, 8) | (1, 16) | (1, 24) | (1, 32) | (3, 32) | (3, 64)
    );
    if !supported {
        return Err(format!(
            "unsupported WAV encoding: format={audio_format}, bits={bits}, bytesPerSample={bytes_per_sample}"
        ));
    }
    if channels == 0
        || channels > MAX_CHANNELS
        || sample_rate == 0
        || sample_rate > MAX_SAMPLE_RATE
        || block_align == 0
    {
        return Err("invalid fmt chunk".into());
    }
    let min_block_align = (channels as usize)
        .checked_mul(bytes_per_sample)
        .ok_or_else(|| "fmt chunk block_align overflow".to_string())?;
    if (block_align as usize) < min_block_align {
        return Err(
            "invalid fmt chunk: block_align smaller than channels * bytes_per_sample".into(),
        );
    }

    let (data_pos, data_size) =
        find_chunk(r, file_len, b"data")?.ok_or_else(|| "missing data chunk".to_string())?;
    let avail = file_len.saturating_sub(data_pos);
    let data_len = (data_size as u64).min(avail);
    let total_frames = data_len / block_align as u64;
    let effective_byte_rate = if byte_rate > 0 {
        Some(byte_rate)
    } else {
        sample_rate.checked_mul(block_align as u32)
    };
    let duration = match effective_byte_rate {
        Some(rate) if rate > 0 => data_len as f64 / rate as f64,
        _ => total_frames as f64 / sample_rate as f64,
    };
    let bit_rate = sample_rate
        .saturating_mul(channels as u32)
        .saturating_mul(bits as u32);

    let max_frames = if max_seconds.is_finite() && max_seconds > 0.0 {
        let computed = (sample_rate as f64) * max_seconds;
        if computed.is_finite() && computed >= 0.0 {
            computed.min(MAX_DECODE_FRAMES as f64) as u64
        } else {
            MAX_DECODE_FRAMES as u64
        }
    } else {
        MAX_DECODE_FRAMES as u64
    };
    let max_frames_by_bytes = (MAX_DECODE_BYTES / block_align as usize) as u64;
    let frames_to_read = total_frames
        .min(max_frames)
        .min(MAX_DECODE_FRAMES as u64)
        .min(max_frames_by_bytes);
    let bytes_to_read = frames_to_read
        .checked_mul(block_align as u64)
        .map(|b| b.min(data_len).min(MAX_DECODE_BYTES as u64))
        .ok_or_else(|| "wav decode size overflow".to_string())? as usize;

    r.seek(SeekFrom::Start(data_pos))
        .map_err(|e| e.to_string())?;
    let mut raw = vec![0u8; bytes_to_read];
    r.read_exact(&mut raw).map_err(|e| e.to_string())?;

    let channels_usize = channels as usize;
    let mut samples = Vec::with_capacity(frames_to_read as usize);
    match (audio_format, bits) {
        (1, 8) => {
            for frame in raw.chunks_exact(block_align as usize) {
                let mut sum = 0.0f32;
                for &sample in frame.iter().take(channels_usize) {
                    sum += (sample as f32 - 128.0) / 128.0;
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
                    let mut v = (frame[o] as i32)
                        | ((frame[o + 1] as i32) << 8)
                        | ((frame[o + 2] as i32) << 16);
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
                    let v = i32::from_le_bytes([frame[o], frame[o + 1], frame[o + 2], frame[o + 3]])
                        as f32
                        / 2_147_483_648.0;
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
                        frame[o],
                        frame[o + 1],
                        frame[o + 2],
                        frame[o + 3],
                        frame[o + 4],
                        frame[o + 5],
                        frame[o + 6],
                        frame[o + 7],
                    ]);
                    sum += v as f32;
                }
                samples.push(sum / channels_usize as f32);
            }
        }
        _ => {
            return Err(format!(
                "unsupported WAV encoding: format={audio_format}, bits={bits}, bytesPerSample={bytes_per_sample}"
            ));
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

#[cfg(test)]
mod tests {
    use super::decode_wav;
    use std::io::Write;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static COUNTER: AtomicUsize = AtomicUsize::new(0);

    fn write_temp_wav(
        audio_format: u16,
        channels: u16,
        sample_rate: u32,
        block_align: u16,
        bits: u16,
        data: &[u8],
    ) -> PathBuf {
        let id = COUNTER.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "samplerhub_wav_test_{}_{}.wav",
            std::process::id(),
            id
        ));
        let mut f = std::fs::File::create(&path).expect("create temp wav");
        let total_size = 36u32.saturating_add(data.len() as u32);
        let byte_rate = sample_rate.saturating_mul(block_align as u32);
        f.write_all(b"RIFF").unwrap();
        f.write_all(&total_size.to_le_bytes()).unwrap();
        f.write_all(b"WAVE").unwrap();
        f.write_all(b"fmt ").unwrap();
        f.write_all(&16u32.to_le_bytes()).unwrap();
        f.write_all(&audio_format.to_le_bytes()).unwrap();
        f.write_all(&channels.to_le_bytes()).unwrap();
        f.write_all(&sample_rate.to_le_bytes()).unwrap();
        f.write_all(&byte_rate.to_le_bytes()).unwrap();
        f.write_all(&block_align.to_le_bytes()).unwrap();
        f.write_all(&bits.to_le_bytes()).unwrap();
        f.write_all(b"data").unwrap();
        f.write_all(&(data.len() as u32).to_le_bytes()).unwrap();
        f.write_all(data).unwrap();
        path
    }

    #[test]
    fn decoding_bytes_matches_decoding_the_file() {
        // 16-bit stereo frames with a ramp so every conversion path is hit.
        let mut data = Vec::new();
        for i in 0..512u32 {
            let l = ((i * 37) % 65536) as i16;
            let r = ((i * 91 + 17) % 65536) as i16;
            data.extend_from_slice(&l.to_le_bytes());
            data.extend_from_slice(&r.to_le_bytes());
        }
        let path = write_temp_wav(1, 2, 44100, 4, 16, &data);
        let bytes = std::fs::read(&path).unwrap();
        let from_file = decode_wav(path.to_str().unwrap(), 5.0).expect("file decode");
        let from_bytes = crate::wav::decode_wav_bytes(&bytes, 5.0).expect("bytes decode");
        let _ = std::fs::remove_file(&path);
        assert_eq!(from_file.sample_rate, from_bytes.sample_rate);
        assert_eq!(from_file.channels, from_bytes.channels);
        assert_eq!(from_file.duration, from_bytes.duration);
        assert_eq!(from_file.samples, from_bytes.samples);
    }

    #[test]
    fn rejects_block_align_smaller_than_frame_size() {
        let path = write_temp_wav(1, 2, 44100, 1, 16, &[0u8; 16]);
        let res = decode_wav(path.to_str().unwrap(), 5.0);
        let _ = std::fs::remove_file(&path);
        assert!(
            res.is_err(),
            "expected Err for block_align=1 with 2ch 16-bit"
        );
    }

    #[test]
    fn rejects_zero_or_excessive_header_fields() {
        let p_zero_ch = write_temp_wav(1, 0, 44100, 2, 16, &[0u8; 16]);
        assert!(decode_wav(p_zero_ch.to_str().unwrap(), 5.0).is_err());
        let _ = std::fs::remove_file(&p_zero_ch);

        let p_huge_ch = write_temp_wav(1, 1000, 44100, 2000, 16, &[0u8; 16]);
        assert!(decode_wav(p_huge_ch.to_str().unwrap(), 5.0).is_err());
        let _ = std::fs::remove_file(&p_huge_ch);

        let p_huge_sr = write_temp_wav(1, 1, 1_000_000, 2, 16, &[0u8; 16]);
        assert!(decode_wav(p_huge_sr.to_str().unwrap(), 5.0).is_err());
        let _ = std::fs::remove_file(&p_huge_sr);
    }
}

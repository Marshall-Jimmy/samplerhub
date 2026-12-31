//! A finite, local-only recording. Input streams are opened only after Start.
use crate::audio::{Clip, RATE};
use anyhow::{Context, Result, bail, ensure};
use cpal::{
    FromSample, Sample, SampleFormat, SizedSample, Stream, StreamConfig,
    traits::{DeviceTrait, HostTrait, StreamTrait},
};
use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicU32, Ordering::*},
        mpsc::{RecvTimeoutError, SyncSender, sync_channel},
    },
    time::{Duration, Instant},
};

#[derive(Default)]
pub struct Control {
    pub finish: AtomicBool,
    pub cancel: AtomicBool,
    pub level: AtomicU32,
    pub progress: AtomicU32,
}
impl Control {
    pub fn status(&self) -> (f32, f32) {
        (
            f32::from_bits(self.progress.load(Acquire)),
            f32::from_bits(self.level.load(Relaxed)),
        )
    }
    pub fn cancel(&self) {
        self.cancel.store(true, Release);
    }
    pub fn finish(&self) {
        self.finish.store(true, Release);
    }
}
pub fn devices() -> Vec<String> {
    cpal::default_host()
        .input_devices()
        .into_iter()
        .flatten()
        .filter_map(|d| d.description().ok().map(|x| x.name().to_owned()))
        .collect()
}
struct Capture {
    frames: Vec<[f32; 2]>,
    goal: usize,
    channels: usize,
    rate: u32,
    control: Arc<Control>,
    done: bool,
}
impl Capture {
    fn consume<T: Sample>(&mut self, src: &[T]) -> Option<Clip>
    where
        f32: FromSample<T>,
    {
        if self.done || self.control.cancel.load(Acquire) {
            return None;
        }
        let mut peak = 0f32;
        for frame in src.chunks_exact(self.channels) {
            let l = f32::from_sample(frame[0]);
            let r = f32::from_sample(*frame.get(1).unwrap_or(&frame[0]));
            peak = peak.max(l.abs()).max(r.abs());
            self.frames.push([l, r]);
            if self.frames.len() == self.goal {
                break;
            }
        }
        self.control.level.store(peak.to_bits(), Relaxed);
        self.control.progress.store(
            (self.frames.len() as f32 / self.goal as f32).to_bits(),
            Release,
        );
        if self.frames.len() == self.goal || self.control.finish.load(Acquire) {
            self.done = true;
            return Some(Clip::new(std::mem::take(&mut self.frames), self.rate));
        }
        None
    }
}
fn build<T: SizedSample>(
    device: &cpal::Device,
    cfg: &StreamConfig,
    mut capture: Capture,
    tx: SyncSender<Result<Clip>>,
) -> Result<Stream>
where
    f32: FromSample<T>,
{
    let err = tx.clone();
    Ok(device.build_input_stream(
        *cfg,
        move |data: &[T], _| {
            if let Some(c) = capture.consume(data) {
                let _ = tx.try_send(Ok(c));
            }
        },
        move |e| {
            let _ = err.try_send(Err(e.into()));
        },
        None,
    )?)
}
pub fn take(name: &str, frames: usize, control: Arc<Control>) -> Result<Option<Clip>> {
    ensure!(
        frames > 0 && frames <= 60 * RATE as usize,
        "录音时长须在一分钟内"
    );
    let host = cpal::default_host();
    let device = if name.is_empty() {
        host.default_input_device()
    } else {
        host.input_devices()?
            .find(|d| d.description().map(|x| x.name().to_owned()).ok().as_deref() == Some(name))
    }
    .context("找不到输入设备")?;
    let config = device.default_input_config()?;
    let cfg = config.config();
    let rate = cfg.sample_rate;
    let channels = cfg.channels as usize;
    ensure!(
        channels > 0 && (8000..=384000).contains(&rate),
        "不支持该录音格式"
    );
    let goal = (frames as f64 * rate as f64 / RATE as f64).round().max(1.) as usize;
    let capture = Capture {
        goal,
        frames: Vec::with_capacity(goal),
        channels,
        rate,
        control: control.clone(),
        done: false,
    };
    let (tx, rx) = sync_channel(1);
    let stream = match config.sample_format() {
        SampleFormat::F32 => build::<f32>(&device, &cfg, capture, tx)?,
        SampleFormat::F64 => build::<f64>(&device, &cfg, capture, tx)?,
        SampleFormat::I16 => build::<i16>(&device, &cfg, capture, tx)?,
        SampleFormat::I24 => build::<cpal::I24>(&device, &cfg, capture, tx)?,
        SampleFormat::I32 => build::<i32>(&device, &cfg, capture, tx)?,
        SampleFormat::U16 => build::<u16>(&device, &cfg, capture, tx)?,
        _ => bail!("不支持的录音格式"),
    };
    if control.cancel.load(Acquire) {
        return Ok(None);
    }
    stream.play()?;
    let start = Instant::now();
    let timeout = Duration::from_secs_f64(goal as f64 / rate as f64 + 6.);
    let raw = loop {
        if control.cancel.load(Acquire) {
            return Ok(None);
        }
        ensure!(start.elapsed() < timeout, "输入设备未响应，请检查录音权限");
        match rx.recv_timeout(Duration::from_millis(25)) {
            Ok(signal) => break signal?,
            Err(RecvTimeoutError::Timeout) => continue,
            Err(RecvTimeoutError::Disconnected) => bail!("音频输入被中断"),
        }
    };
    drop(stream);
    let complete = raw.len() == goal;
    ensure!(!raw.is_empty(), "没有录入音频");
    let mut output = raw.at_rate(RATE)?;
    if complete && output.len() != frames {
        Arc::make_mut(&mut output.data).resize(frames, [0.; 2]);
    }
    if control.cancel.load(Acquire) {
        return Ok(None);
    }
    Ok(Some(output))
}
/// Extract local matching features and discard the raw signal after the caller
/// drops its buffer. A silent or too short take must not produce a random hit.
pub fn sound_query(mono: &[f32], rate: u32) -> Result<Arc<[f32]>> {
    ensure!(mono.len() >= 2048 && rate > 0, "录音太短，请再试一次");
    ensure!(
        mono.iter().any(|s| s.is_finite() && s.abs() > 0.0001),
        "没有检测到声音"
    );
    let vector = crate::analyze::compute_features(mono, rate).feature_vector;
    ensure!(
        vector.len() == 12 && vector.iter().all(|n| n.is_finite()),
        "没有可比较的声音特征"
    );
    Ok(vector.into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn memory_only_sound_search_rejects_silence_and_matches_its_seed() -> Result<()> {
        assert!(sound_query(&[0.; 4096], RATE).is_err());
        assert!(sound_query(&[0.2; 32], RATE).is_err());
        let c = Clip::probe(crate::fixture::Lcg(7));
        let vector = sound_query(&c.mono(), c.rate)?;
        assert_eq!(vector.len(), 12);
        let dir = tempfile::tempdir()?;
        let mut db = crate::store::Store::open(&dir.path().join("sound.db"))?;
        db.db.execute(
            "INSERT INTO media(id,path,name) VALUES(1,'probe.wav','probe.wav')",
            [],
        )?;
        db.db.execute(
            "INSERT INTO analysis(id,features) VALUES(1,?)",
            [crate::store::bytes(&vector)],
        )?;
        db.refresh()?;
        let hits = db.matrix("audio")?.search(&vector, None, 3);
        assert!(
            hits.first()
                .is_some_and(|&(id, score)| id == 1 && score > 0.999)
        );
        Ok(())
    }
    #[test]
    fn capture_cuts_exactly_at_bar_and_stops_on_cancel() {
        let control = Arc::new(Control::default());
        let mut capture = Capture {
            frames: Vec::with_capacity(5),
            goal: 5,
            channels: 1,
            rate: 48000,
            control: control.clone(),
            done: false,
        };
        assert!(capture.consume(&[0i16, 50, 100]).is_none());
        let c = capture.consume(&[150i16, 200, 250, 300]).unwrap();
        assert_eq!(c.len(), 5);
        assert_eq!(c.data[4], [200. / 32768.; 2]);
        assert!(capture.consume(&[1i16, 2]).is_none());
        assert_eq!(control.status().0, 1.);
        capture.done = false;
        control.cancel();
        assert!(capture.consume(&[1f32; 9]).is_none());
        assert!(capture.frames.is_empty());
    }
}

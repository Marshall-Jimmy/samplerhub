use super::*;
use samplerhub::{
    audio::Clip,
    engine::{BACKING, Engine, PREVIEW, Status},
};
use std::sync::atomic::AtomicU64;

#[derive(Clone)]
struct DecodeJob {
    row: Row,
    token: u64,
    speed: f32,
    pitch: f32,
    next: Option<Row>,
}
pub(super) struct Playback {
    pub output: Option<Engine>,
    opening: bool,
    pending: Vec<Play>,
    jobs: crossbeam_channel::Sender<DecodeJob>,
    token: Arc<AtomicU64>,
    pub ticket: u64,
    pub loading: bool,
    range: Option<(f32, f32)>,
    speed: f32,
    pitch: f32,
    pub level: f32,
    pub last_used: Instant,
    pub device: String,
}
struct Play {
    slot: usize,
    clip: samplerhub::engine::Sound,
    id: u64,
    start: f32,
    range: Option<(f32, f32)>,
    sync: bool,
}
impl Playback {
    pub fn new(mail: Mail) -> Self {
        let (tx, rx) = crossbeam_channel::unbounded::<DecodeJob>();
        let token = Arc::new(AtomicU64::new(0));
        let latest = token.clone();
        std::thread::Builder::new()
            .name("preview-decoder".into())
            .spawn(move || {
                let mut cache =
                    lru::LruCache::<(String, i64, u32, u32), Clip>::new(14.try_into().unwrap());
                let mut size = 0usize;
                let mut load = |row: &Row, speed: f32, pitch: f32| -> anyhow::Result<Clip> {
                    let key = (
                        row.path.clone(),
                        row.modified,
                        speed.to_bits(),
                        pitch.to_bits(),
                    );
                    if let Some(hit) = cache.get(&key) {
                        return Ok(hit.clone());
                    }
                    let base = (row.path.clone(), row.modified, 1f32.to_bits(), 0);
                    let src = if let Some(hit) = cache.get(&base) {
                        hit.clone()
                    } else {
                        Clip::load(row.file())?
                    };
                    let out = src.tempo_pitch(speed, pitch)?;
                    if out.len() < 12_000_000 {
                        let mut insert = |key, clip: Clip| {
                            if let Some((_, old)) = cache.push(key, clip.clone()) {
                                size = size.saturating_sub(old.len());
                            }
                            size += clip.len();
                            while size > 12_000_000 {
                                if let Some((_, c)) = cache.pop_lru() {
                                    size -= c.len();
                                } else {
                                    break;
                                }
                            }
                        };
                        if key != base && src.len() < 4_000_000 {
                            insert(base, src);
                        }
                        insert(key, out.clone());
                    }
                    Ok(out)
                };
                while let Ok(mut job) = rx.recv() {
                    while let Ok(newer) = rx.try_recv() {
                        job = newer;
                    }
                    if latest.load(Ordering::Acquire) != job.token {
                        continue;
                    }
                    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                        load(&job.row, job.speed, job.pitch)
                    }))
                    .unwrap_or_else(|_| Err(anyhow::anyhow!("音频解码失败")))
                    .map_err(|e| format!("{e:#}"));
                    if latest.load(Ordering::Acquire) == job.token {
                        mail.post(Reply::Decoded(job.token, result));
                        if let Some(row) = job.next
                            && row.duration < 20.
                            && !row.broken
                            && !row.missing
                            && rx.is_empty()
                        {
                            let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                                load(&row, 1., 0.)
                            }));
                        }
                    }
                }
            })
            .expect("audio worker");
        Self {
            output: None,
            opening: false,
            pending: vec![],
            jobs: tx,
            token,
            ticket: 0,
            loading: false,
            range: None,
            speed: 1.,
            pitch: 0.,
            level: 0.,
            last_used: Instant::now(),
            device: String::new(),
        }
    }
    pub fn status(&self, slot: usize) -> Status {
        self.output
            .as_ref()
            .map(|v| v.status(slot))
            .unwrap_or_default()
    }
    pub fn stop(&mut self, slot: usize) {
        self.pending.retain(|p| p.slot != slot);
        if let Some(v) = &self.output {
            v.stop(slot);
        }
        if slot == PREVIEW {
            self.token.fetch_add(1, Ordering::AcqRel);
            self.loading = false;
        }
    }
}
impl Hub {
    fn volume(&self) -> f32 {
        if self.player.muted {
            0.
        } else {
            self.prefs.volume
        }
    }
    pub(super) fn ensure_audio(&mut self) {
        if self.audio.output.is_some() || self.audio.opening {
            return;
        }
        self.audio.opening = true;
        let gain = self.volume();
        let device = self.prefs.output_device.clone();
        self.audio.device = device.clone();
        self.backend.mail.background(move || {
            Ok(Reply::Output(
                (if offscreen::active() {
                    Engine::silent_clock()
                } else {
                    Engine::open(&device, gain)
                })
                .map_err(|e| e.to_string()),
            ))
        });
    }
    pub(super) fn got_output(&mut self, result: Result<Engine, String>) {
        self.audio.opening = false;
        match result {
            Ok(e) => {
                self.audio.output = Some(e);
                for play in std::mem::take(&mut self.audio.pending) {
                    self.send_play(play);
                }
            }
            Err(msg) => {
                self.audio.pending.clear();
                self.studio.active = None;
                self.stop_seq();
                self.player.playing = false;
                self.audio.stop(PREVIEW);
                self.notice(msg);
            }
        }
    }
    fn send_play(&mut self, play: Play) {
        let Some(engine) = self.audio.output.as_ref() else {
            self.ensure_audio();
            self.audio.pending.retain(|v| v.slot != play.slot);
            self.audio.pending.push(play);
            return;
        };
        self.audio.last_used = Instant::now();
        if let Err(e) = engine.play_sound(
            play.slot, play.clip, play.id, play.start, play.range, play.sync,
        ) {
            self.notice(e.to_string());
        }
    }
    pub(super) fn play_buffer(
        &mut self,
        slot: usize,
        clip: impl Into<samplerhub::engine::Sound>,
        id: u64,
        start: f32,
        repeat: bool,
        sync: bool,
    ) {
        self.send_play(Play {
            slot,
            clip: clip.into(),
            id,
            start,
            range: repeat.then_some((0., 1.)),
            sync,
        });
    }
    fn loop_range(&self) -> Option<(f32, f32)> {
        if let (Some(a), Some(b)) = self.player.ab
            && b > a
        {
            return Some((a, b));
        }
        self.prefs.looping.then_some((0., 1.))
    }
    pub(super) fn play(&mut self, row: Row, start: f32) {
        self.player.ab = (None, None);
        self.start_preview(row, start, true);
    }
    fn start_preview(&mut self, row: Row, start: f32, count: bool) {
        self.discover.cancel_play();
        self.stop_studio(false);
        self.audio.stop(PREVIEW);
        self.ensure_audio();
        let token = self.audio.token.fetch_add(1, Ordering::AcqRel) + 1;
        self.audio.ticket = token;
        self.audio.loading = true;
        self.audio.speed = self.prefs.preview_speed;
        self.audio.pitch = self.prefs.preview_pitch;
        self.player.row = Some(row.clone());
        self.player.playing = true;
        self.player.progress = start.clamp(0., 0.999999);
        self.player.count = count;
        if row.id > 0 {
            self.focus = Some(row.id);
        }
        let next = if self.prefs.auto_next {
            self.data
                .rows
                .iter()
                .position(|s| s.id == row.id)
                .and_then(|i| self.data.rows.get(i + 1).cloned())
        } else {
            None
        };
        let _ = self.audio.jobs.send(DecodeJob {
            row,
            token,
            speed: self.prefs.preview_speed,
            pitch: self.prefs.preview_pitch,
            next,
        });
    }
    pub(super) fn decoded(&mut self, ticket: u64, result: Result<Clip, String>) {
        if ticket != self.audio.token.load(Ordering::Acquire) {
            return;
        }
        self.audio.loading = false;
        match result {
            Ok(clip) => {
                self.audio.range = self.loop_range();
                self.send_play(Play {
                    slot: PREVIEW,
                    clip: clip.into(),
                    id: ticket,
                    start: self.player.progress,
                    range: self.audio.range,
                    sync: false,
                });
            }
            Err(e) => {
                self.player.playing = false;
                self.player.progress = 0.;
                self.player.count = false;
                self.notice(e);
            }
        }
    }
    pub(super) fn stop_preview(&mut self) {
        self.audio.stop(PREVIEW);
        self.player.playing = false;
        self.player.count = false;
    }
    pub(super) fn toggle_play(&mut self) {
        if self.player.playing {
            if self.audio.loading || self.audio.output.is_none() {
                self.stop_preview();
            } else {
                if let Some(e) = &self.audio.output {
                    e.pause(PREVIEW, true);
                }
                self.player.playing = false;
            }
        } else if let Some(row) = self.player.row.clone() {
            let status = self.audio.status(PREVIEW);
            if self.audio.ticket == status.ticket
                && status.ticket != 0
                && status.finished == 0
                && self.player.progress < 1.
                && self.audio.output.is_some()
            {
                self.studio.active = None;
                self.stop_seq();
                if let Some(e) = &self.audio.output {
                    e.stop(BACKING);
                    e.pause(PREVIEW, false);
                }
                self.player.playing = true;
            } else {
                let offset = if self.player.progress >= 0.999 {
                    0.
                } else {
                    self.player.progress
                };
                self.start_preview(row, offset, true);
            }
        } else if let Some(row) = self.current() {
            self.play(row, 0.);
        }
    }
    pub(super) fn seek(&mut self, x: f32) {
        self.player.progress = x.clamp(0., 1.);
        if let Some(e) = &self.audio.output {
            e.seek(PREVIEW, self.player.progress);
        }
    }
    pub(super) fn audio_tick(&mut self, ctx: &Context) {
        let now = Instant::now();
        if let Some(e) = self.audio.output.as_ref() {
            if !e.collect() || self.audio.device != self.prefs.output_device {
                let failed = self.audio.device == self.prefs.output_device;
                self.audio.output = None;
                self.stop_studio(false);
                self.stop_preview();
                if failed {
                    self.notice(tr("音频输出中断，请检查设备"));
                }
                return;
            }
            e.volume(self.volume());
            let range = self.loop_range();
            if self.audio.range != range {
                e.repeat(PREVIEW, range);
                self.audio.range = range;
            }
            if self.player.playing && !self.audio.loading {
                let s = e.status(PREVIEW);
                if s.ticket == self.audio.ticket {
                    if self.player.count {
                        if let Some(row) = self.player.row.as_ref()
                            && row.id > 0
                        {
                            self.backend
                                .edit(Operation::Edit(vec![row.id], Edit::MarkPlayed));
                        }
                        self.player.count = false;
                    }
                    self.player.progress = s.progress;
                    self.audio.level = s.level;
                    if s.finished == self.audio.ticket && s.ticket > 0 {
                        self.player.playing = false;
                        self.player.progress = 0.;
                        if self.prefs.auto_next
                            && self.player.row.as_ref().is_some_and(|r| r.id > 0)
                        {
                            self.step(1);
                            if !self.player.playing
                                && let Some(row) = self.current()
                            {
                                self.play(row, 0.);
                            }
                        }
                    }
                }
            }
            if self.player.playing
                || self.audio.status(BACKING).playing
                || self.studio.active == Some(samplerhub::studio::Kind::Pattern)
                || (2..11).any(|i| self.audio.status(i).playing)
            {
                self.audio.last_used = now;
                ctx.request_repaint_after(Duration::from_millis(16));
            } else if now.duration_since(self.audio.last_used) > Duration::from_secs(30) {
                self.audio.output = None;
            } else {
                ctx.request_repaint_after(Duration::from_secs(3));
            }
        }
        if self.player.playing
            && (self.prefs.preview_speed != self.audio.speed
                || self.prefs.preview_pitch != self.audio.pitch)
            && !ctx.input(|i| i.pointer.any_down())
            && let Some(row) = self.player.row.clone()
        {
            self.start_preview(row, self.player.progress, false);
        }
    }
}

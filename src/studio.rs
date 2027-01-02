//! Workstation projects. The same sample clock and render graph drive playback, stems and mixdown.
use crate::{
    audio::{Clip, Fx, RATE, atomic_file, limit_peak},
    catalog::{category, key_delta, musical_hints},
    library::{Row, Sample},
    midi, store,
};
use anyhow::{Result, ensure};
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use std::{collections::HashSet, io::Write, path::Path, sync::Arc};
const LIMIT: usize = RATE as usize * 60;
pub const PADS: [&str; 9] = ["Q", "W", "E", "A", "S", "D", "Z", "X", "C"];
pub const LAYERS: [(&str, i64); 8] = [
    ("鼓组", 13),
    ("踩镲", 14),
    ("贝斯", 101),
    ("旋律", 10),
    ("和弦", 27),
    ("铺底", 16),
    ("人声", 11),
    ("音效", 12),
];
const KIT: [(&str, i64, u8); 9] = [
    ("Kick", 1, 36),
    ("Snare", 2, 38),
    ("Hi-Hat C", 4, 42),
    ("Hi-Hat O", 5, 46),
    ("Crash", 22, 49),
    ("Ride", 23, 51),
    ("Tom Hi", 20, 50),
    ("Tom Mid", 20, 47),
    ("Tom Lo", 20, 43),
];
const SEQ: [(&str, i64, u8); 10] = [
    ("Kick", 1, 36),
    ("Snare", 2, 38),
    ("Hi-Hat", 4, 42),
    ("Clap", 3, 39),
    ("Tom", 20, 45),
    ("Crash", 22, 49),
    ("Open Hat", 5, 46),
    ("Ride", 23, 51),
    ("Perc", 7, 75),
    ("Shaker", 15, 82),
];
#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq, Eq, Hash)]
pub enum Kind {
    #[default]
    Stack,
    Pattern,
    Kit,
    Scene,
}
impl Kind {
    pub fn id(self) -> &'static str {
        match self {
            Self::Stack => "stack",
            Self::Kit => "kit",
            Self::Pattern => "pattern",
            Self::Scene => "scene",
        }
    }
    pub fn title(self) -> &'static str {
        match self {
            Self::Stack => "Stacks 灵感叠层",
            Self::Kit => "打击垫",
            Self::Pattern => "步进音序器",
            Self::Scene => "影视场景",
        }
    }
}
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Asset {
    pub id: i64,
    pub name: String,
    pub path: String,
    pub modified: i64,
    pub bpm: f32,
    pub key: String,
    pub origin: String,
    pub license: String,
}
impl From<&Sample> for Asset {
    fn from(r: &Sample) -> Self {
        Self {
            id: r.id,
            name: r.title().into(),
            path: r.path.clone(),
            modified: r.modified,
            bpm: r.bpm,
            key: r.key.clone(),
            origin: "本地".into(),
            license: String::new(),
        }
    }
}
impl Asset {
    pub fn file(path: &Path) -> Self {
        let name = path
            .file_stem()
            .unwrap_or_default()
            .to_string_lossy()
            .to_string();
        let (bpm, key) = musical_hints(&name);
        Self {
            name,
            path: path.to_string_lossy().into_owned(),
            bpm: bpm.unwrap_or_default(),
            key: key.unwrap_or_default(),
            origin: "文件".into(),
            ..Default::default()
        }
    }
}
/// A sequence sent to Stacks. Keep the source cycle separate from the
/// destination's meter so switching the stack length does not erase notes.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Rhythm {
    pub velocities: Vec<u8>,
    pub swing: f32,
    pub built_in: bool,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Track {
    pub cue: crate::scene::Cue,
    pub name: String,
    pub category: i64,
    pub note: u8,
    pub asset: Option<Asset>,
    pub fx: Fx,
    pub locked: bool,
    pub steps: Vec<u8>,
    /// Per-bar beat offsets from shared one-shot recipes, kept at substep precision.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub triggers: Vec<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rhythm: Option<Rhythm>,
    pub cycle: usize,
    pub start: f32,
    pub end: f32,
    pub at: f32,
    pub fade_in: f32,
    pub fade_out: f32,
    pub follow_key: bool,
    pub follow_tempo: bool,
    pub looping: bool,
}
impl Default for Track {
    fn default() -> Self {
        Self {
            cue: Default::default(),
            name: "Track".into(),
            category: 18,
            note: 36,
            asset: None,
            fx: Fx::default(),
            locked: false,
            steps: vec![0; 16],
            triggers: vec![],
            rhythm: None,
            cycle: 16,
            start: 0.,
            end: 1.,
            at: 0.,
            fade_in: 0.,
            fade_out: 0.,
            follow_key: false,
            follow_tempo: false,
            looping: false,
        }
    }
}
impl Track {
    pub fn new(k: Kind, n: usize) -> Self {
        let (name, cat, note) = match k {
            Kind::Stack => {
                let (name, cat) = LAYERS[n % 8];
                (name, cat, 36 + n as u8)
            }
            Kind::Kit => KIT[n % 9],
            Kind::Pattern => SEQ[n % 10],
            Kind::Scene => (
                ["对白", "环境", "拟音", "音效", "音乐", "旁白"][n % 6],
                12,
                36 + n as u8,
            ),
        };
        let role = if k == Kind::Scene {
            use crate::scene::Role;
            [
                Role::Dialogue,
                Role::Bg,
                Role::Foley,
                Role::Sfx,
                Role::Music,
                Role::Dialogue,
            ][n % 6]
        } else {
            Default::default()
        };
        Self {
            cue: crate::scene::Cue {
                role,
                ..Default::default()
            },
            name: name.into(),
            category: cat,
            note,
            fx: Fx {
                gain: match k {
                    Kind::Stack if n > 0 => 0.5,
                    Kind::Pattern | Kind::Kit => 0.8,
                    _ => 1.,
                },
                ..Fx::default()
            },
            follow_key: k == Kind::Stack && !matches!(cat, 12..=14),
            follow_tempo: k == Kind::Stack,
            looping: k == Kind::Stack,
            ..Default::default()
        }
    }
    pub fn label(&self) -> &str {
        self.asset
            .as_ref()
            .map(|a| a.name.as_str())
            .unwrap_or(&self.name)
    }
    pub fn pitch(&self, key: &str) -> f32 {
        self.fx.pitch
            + if self.follow_key {
                self.asset
                    .as_ref()
                    .map_or(0., |a| key_delta(&a.key, key) as f32)
            } else {
                0.
            }
    }
    pub fn sound(&self) -> bool {
        self.asset.is_some() || self.rhythm.as_ref().is_some_and(|r| r.built_in)
    }
    fn normalize(&mut self, total: usize) {
        if let Some(r) = &mut self.rhythm {
            r.velocities.truncate(112);
            r.velocities.iter_mut().for_each(|v| *v = (*v).min(127));
            r.swing = r.swing.clamp(0., 1.);
            if r.velocities.is_empty() {
                self.rhythm = None;
            }
        }
        self.triggers.retain(|b| (0.0..7.0).contains(b));
        self.triggers.truncate(64);
        self.steps.resize(total, 0);
        for v in &mut self.steps {
            *v = (*v).min(127);
        }
        self.cycle = self.cycle.clamp(1, total);
        self.note = self.note.min(127);
        self.start = self.start.clamp(0., 0.999);
        self.end = self.end.clamp(self.start + 0.0001, 1.);
        self.at = self.at.clamp(0., 60.);
        self.fade_in = self.fade_in.clamp(0., 30.);
        self.fade_out = self.fade_out.clamp(0., 30.);
        self.fx.gain = self.fx.gain.clamp(0., 2.);
        self.fx.pan = self.fx.pan.clamp(-1., 1.);
        self.fx.delay = self.fx.delay.clamp(0., 1.);
        self.fx.reverb = self.fx.reverb.clamp(0., 1.);
        self.fx.pitch = self.fx.pitch.clamp(-24., 24.);
        if let Some(a) = &mut self.asset {
            a.bpm = a.bpm.clamp(0., 360.);
        }
    }
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Project {
    #[serde(skip)]
    pub id: i64,
    pub title: String,
    pub kind: Kind,
    pub bpm: f32,
    pub key: String,
    pub beats: u8,
    pub bars: u8,
    pub swing: f32,
    pub master: f32,
    pub tracks: Vec<Track>,
    pub seconds: f32,
    pub prompt: String,
    pub fps: f64,
    pub scene: crate::scene::Board,
}
impl Default for Project {
    fn default() -> Self {
        Self::new(Kind::Stack)
    }
}
impl Project {
    pub fn new(kind: Kind) -> Self {
        let (len, title, bars) = match kind {
            Kind::Kit => (9, "Drum Kit", 1),
            Kind::Pattern => (6, "Pattern 01", 1),
            Kind::Stack => (0, "未命名 Stack", 4),
            Kind::Scene => (0, "新建场景", 1),
        };
        Self {
            id: 0,
            title: title.into(),
            kind,
            bpm: 120.,
            key: "Am".into(),
            beats: 4,
            bars,
            swing: 0.,
            master: 1.,
            tracks: (0..len).map(|i| Track::new(kind, i)).collect(),
            seconds: 20.,
            prompt: String::new(),
            fps: 24.,
            scene: Default::default(),
        }
    }
    pub fn max(&self) -> usize {
        match self.kind {
            Kind::Stack => 8,
            Kind::Pattern => 10,
            Kind::Kit => 9,
            Kind::Scene => 24,
        }
    }
    pub fn steps(&self) -> usize {
        usize::from(self.bars) * usize::from(self.beats) * 4
    }
    pub fn step_beat(&self, i: usize) -> f64 {
        (i as f64
            + if i % 2 == 1 {
                self.swing as f64 * 0.66
            } else {
                0.
            })
            / 4.
    }
    pub fn step_frame(&self, i: usize) -> usize {
        (self.step_beat(i) * 60. * RATE as f64 / self.bpm as f64).round() as usize
    }
    pub fn len_frames(&self) -> usize {
        if self.kind == Kind::Scene {
            (self.seconds * RATE as f32).round() as usize
        } else {
            self.step_frame(self.steps())
        }
        .clamp(1, LIMIT)
    }
    pub fn position(&self, pos: f32) -> usize {
        let frame = (self.len_frames() as f32 * pos.clamp(0., 1.)) as usize;
        (0..self.steps())
            .rev()
            .find(|i| self.step_frame(*i) <= frame)
            .unwrap_or(0)
    }
    pub fn adjust_meter(&mut self, beats: u8, bars: u8) {
        let old = self.steps();
        self.beats = beats.clamp(2, 7);
        self.bars = bars.clamp(1, if self.kind == Kind::Stack { 16 } else { 4 });
        self.bpm = self
            .bpm
            .clamp((self.bars as f32 * self.beats as f32).max(40.), 260.);
        let total = self.steps();
        for track in &mut self.tracks {
            if track.cycle == old {
                track.cycle = total;
            }
            track.normalize(total);
        }
    }
    pub fn normalize(&mut self) {
        self.tracks.truncate(self.max());
        let min = match self.kind {
            Kind::Kit => 9,
            Kind::Pattern => 1,
            _ => 0,
        };
        while self.tracks.len() < min {
            self.add();
        }
        self.swing = self.swing.clamp(0., 1.);
        self.master = self.master.clamp(0., 1.5);
        self.seconds = self.seconds.clamp(0.1, 60.);
        self.fps = self.fps.clamp(1., 120.);
        if self.kind == Kind::Scene {
            self.normalize_scene();
        }
        if self.title.trim().is_empty() {
            self.title = self.kind.title().into();
        }
        self.adjust_meter(self.beats, self.bars);
    }
    pub fn add(&mut self) -> bool {
        if self.tracks.len() >= self.max() {
            return false;
        }
        let mut track = Track::new(self.kind, self.tracks.len());
        track.cycle = self.steps();
        track.normalize(self.steps());
        self.tracks.push(track);
        true
    }
    pub fn solo(&mut self, n: usize) {
        self.scene.solo = None;
        let solo = !self.tracks[n].fx.solo;
        for (i, t) in self.tracks.iter_mut().enumerate() {
            t.fx.solo = solo && i == n;
        }
        if solo {
            self.tracks[n].fx.muted = false;
        }
    }
    /// Faders, pan, solo, mute and names never require a new render.
    pub fn same_sources(&self, old: &Self) -> bool {
        self.kind == old.kind
            && self.bpm == old.bpm
            && self.key == old.key
            && self.beats == old.beats
            && self.bars == old.bars
            && (self.kind != Kind::Scene
                || self.fps == old.fps && self.scene.snap == old.scene.snap)
            && self.swing == old.swing
            && self.seconds == old.seconds
            && self.tracks.len() == old.tracks.len()
            && self.tracks.iter().zip(&old.tracks).all(|(a, b)| {
                a.note == b.note
                    && a.asset == b.asset
                    && a.fx.reverse == b.fx.reverse
                    && a.fx.pitch == b.fx.pitch
                    && a.fx.reverb == b.fx.reverb
                    && a.fx.delay == b.fx.delay
                    && a.steps == b.steps
                    && a.triggers == b.triggers
                    && a.rhythm == b.rhythm
                    && a.cycle == b.cycle
                    && a.start == b.start
                    && a.end == b.end
                    && a.at == b.at
                    && a.fade_in == b.fade_in
                    && a.fade_out == b.fade_out
                    && a.follow_key == b.follow_key
                    && a.follow_tempo == b.follow_tempo
                    && (self.kind == Kind::Kit || a.looping == b.looping)
            })
    }
    /// True when the trigger clips of a Pattern project are unchanged. Steps,
    /// tempo, swing and meter only drive the live scheduler, so editing them
    /// must not trigger a re-render or interrupt playback.
    pub fn pattern_clips_same(&self, old: &Self) -> bool {
        self.kind == old.kind
            && self.key == old.key
            && self.tracks.len() == old.tracks.len()
            && self.tracks.iter().zip(&old.tracks).all(|(a, b)| {
                a.note == b.note
                    && a.asset == b.asset
                    && a.fx.reverse == b.fx.reverse
                    && a.fx.pitch == b.fx.pitch
                    && a.fx.reverb == b.fx.reverb
                    && a.fx.delay == b.fx.delay
                    && a.start == b.start
                    && a.end == b.end
                    && a.fade_in == b.fade_in
                    && a.fade_out == b.fade_out
                    && a.follow_key == b.follow_key
                    && a.follow_tempo == b.follow_tempo
            })
    }
    pub fn publish_levels(&self, levels: &crate::engine::Levels) {
        for (i, t) in self.tracks.iter().enumerate() {
            let gain = if self.audible(i) {
                t.fx.stereo_gain().map(|v| v * self.master)
            } else {
                [0.; 2]
            };
            levels.set(i, gain);
        }
        for i in self.tracks.len()..self.max() {
            levels.set(i, [0.; 2]);
        }
    }
    pub fn audible(&self, n: usize) -> bool {
        let t = &self.tracks[n];
        let f = t.fx;
        !f.muted
            && (self.kind != Kind::Scene || self.scene.solo.is_none_or(|bus| bus.includes(t.cue)))
            && (f.solo || !self.tracks.iter().any(|t| t.fx.solo))
    }
    pub fn assign(&mut self, n: usize, asset: Asset) -> Result<()> {
        ensure!(
            n <= self.tracks.len() && n < self.max(),
            "轨道已满，请先移除一轨"
        );
        ensure!(self.tracks.get(n).is_none_or(|t| !t.locked), "该轨已锁定");
        if self.kind == Kind::Stack && self.tracks.iter().all(|t| !t.sound()) {
            if (40.0..=260.).contains(&asset.bpm) {
                self.bpm = asset.bpm.round();
            }
            if !asset.key.is_empty() {
                self.key = asset.key.clone();
            }
        }
        if n == self.tracks.len() {
            self.add();
        }
        let t = &mut self.tracks[n];
        t.asset = Some(asset);
        if let Some(r) = &mut t.rhythm {
            r.built_in = false;
        }
        t.start = 0.;
        t.end = 1.;
        Ok(())
    }
    /// Append all sounding tracks atomically. A non-empty stack keeps its own
    /// clock, mix and existing layers. Capacity errors leave both desks intact.
    pub fn append_pattern(&mut self, pattern: &Project) -> Result<usize> {
        ensure!(
            self.kind == Kind::Stack && pattern.kind == Kind::Pattern,
            "请选择音序器工程"
        );
        let mut src = pattern.clone();
        src.normalize();
        let mut tracks = vec![];
        for (i, t) in src.tracks.iter().enumerate() {
            if !src.audible(i) {
                continue;
            }
            let velocities = (0..src.steps())
                .map(|n| t.steps[n % t.cycle])
                .collect::<Vec<_>>();
            if velocities.iter().all(|v| *v == 0) {
                continue;
            }
            let mut copy = t.clone();
            copy.rhythm = Some(Rhythm {
                velocities,
                swing: src.swing,
                built_in: t.asset.is_none(),
            });
            copy.triggers.clear();
            copy.follow_key = false;
            copy.follow_tempo = false;
            copy.looping = false;
            copy.fx.solo = false;
            copy.fx.gain = (t.fx.gain * src.master).min(2.);
            tracks.push(copy);
        }
        let n = tracks.len();
        ensure!(n > 0, "没有可发送的节奏，请检查步进格和静音状态");
        ensure!(
            self.tracks.len() + n <= self.max(),
            "叠层空位不足，请腾出空间或将部分音序轨静音"
        );
        if self.tracks.is_empty() {
            self.bpm = src.bpm;
            self.beats = src.beats;
            self.bars = src.bars;
        }
        self.tracks.extend(tracks);
        self.normalize();
        Ok(n)
    }
    pub fn fill(&mut self, rows: &[Row], only: Option<usize>, seed: u32) -> usize {
        let mut rng = crate::fixture::Lcg(seed);
        let mut used: HashSet<String> = self
            .tracks
            .iter()
            .filter(|t| t.locked || only.is_some())
            .filter_map(|t| t.asset.as_ref().map(|a| a.path.clone()))
            .collect();
        let mut count = 0;
        let terms = crate::catalog::concepts(&self.prompt);
        for i in 0..self.tracks.len() {
            let t = &self.tracks[i];
            if only.is_some_and(|n| i != n) || t.locked {
                continue;
            }
            let mut best = None;
            let mut score = f32::NEG_INFINITY;
            for r in rows {
                if r.missing || r.broken || r.midi || used.contains(&r.path) {
                    continue;
                }
                let cat = category(r.category);
                let mut rank = if r.category == t.category || cat.parent == t.category {
                    5.
                } else if cat.parent != 0 && cat.parent == category(t.category).parent {
                    1.5
                } else {
                    0.
                };
                if self.kind == Kind::Stack {
                    if cat.parent == 104 || r.duration > 1.6 {
                        rank += 1.;
                    }
                    if r.bpm > 0. {
                        rank += 1.5 - (r.bpm - self.bpm).abs().min(60.) / 40.;
                    }
                    if t.follow_key && !r.key.is_empty() {
                        rank += 1. - key_delta(&r.key, &self.key).abs() as f32 * 0.2;
                    }
                } else if r.duration > 4. {
                    rank -= 2.;
                }
                if !terms.is_empty() {
                    let hay = format!("{} {} {}", r.name, r.tags, r.category_name()).to_lowercase();
                    rank += terms
                        .iter()
                        .filter(|g| g.iter().any(|w| hay.contains(w)))
                        .count() as f32
                        * 2.;
                }
                if t.asset.as_ref().is_some_and(|a| a.path == r.path) {
                    rank -= 10.;
                }
                rank += rng.sample() * 1.25;
                if rank > score {
                    score = rank;
                    best = Some(r);
                }
            }
            if let Some(r) = best {
                used.insert(r.path.clone());
                self.tracks[i].asset = Some(Asset::from(r.as_ref()));
                self.tracks[i].start = 0.;
                self.tracks[i].end = 1.;
                count += 1;
            }
        }
        count
    }
    pub fn midi(&self) -> Result<Vec<u8>> {
        let mut notes = vec![];
        for (n, t) in self.tracks.iter().enumerate() {
            if !self.audible(n) {
                continue;
            }
            for i in 0..self.steps() {
                let vel = t.steps[i % t.cycle];
                if vel != 0 {
                    notes.push((self.step_beat(i), 0.125, t.note, vel, 9));
                }
            }
        }
        midi::encode(self.bpm, &notes, self.steps() as f64 / 4.)
    }
    pub fn from_midi(song: &midi::Song) -> Result<Self> {
        ensure!(!song.notes.is_empty(), "MIDI 没有音符");
        let mut out = Self::new(Kind::Pattern);
        out.tracks.clear();
        out.bpm = song.bpm.unwrap_or(120.).clamp(40., 260.);
        let n = (song.duration * out.bpm as f64 / 240.).ceil().clamp(1., 4.) as u8;
        out.adjust_meter(4, n);
        for event in &song.notes {
            let step = (event.start * out.bpm as f64 / 15.).round() as usize;
            if step >= out.steps() {
                continue;
            }
            if !out.tracks.iter().any(|t| t.note == event.pitch) && out.tracks.len() < out.max() {
                let idx = SEQ
                    .iter()
                    .position(|s| s.2 == event.pitch)
                    .unwrap_or(out.tracks.len());
                let mut t = Track::new(Kind::Pattern, idx);
                t.note = event.pitch;
                t.cycle = out.steps();
                t.normalize(t.cycle);
                out.tracks.push(t);
            }
            if let Some(t) = out.tracks.iter_mut().find(|t| t.note == event.pitch) {
                t.steps[step] = event.velocity;
            }
        }
        out.normalize();
        Ok(out)
    }
    pub fn store(&mut self, db: &Connection) -> Result<()> {
        let data = serde_json::to_string(self)?;
        if self.id != 0
            && db.execute(
                "UPDATE projects SET title=?,updated=?,data=? WHERE id=? AND kind=?",
                params![self.title, store::now(), data, self.id, self.kind.id()],
            )? == 1
        {
            return Ok(());
        }
        db.execute(
            "INSERT INTO projects(title,kind,updated,data) VALUES(?,?,?,?)",
            params![self.title, self.kind.id(), store::now(), data],
        )?;
        self.id = db.last_insert_rowid();
        Ok(())
    }
    pub fn read(db: &Connection, id: i64) -> Result<Self> {
        let s: String = db.query_row("SELECT data FROM projects WHERE id=?", [id], |r| r.get(0))?;
        let mut p: Self = serde_json::from_str(&s)?;
        p.normalize();
        p.id = id;
        Ok(p)
    }
    pub fn list(db: &Connection) -> Result<Vec<(i64, String, String)>> {
        let mut s =
            db.prepare("SELECT id,title,kind FROM projects ORDER BY updated DESC,id DESC")?;
        Ok(s.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
            .collect::<rusqlite::Result<_>>()?)
    }
    pub fn import(path: &Path, rows: &[Row]) -> Result<(Self, usize)> {
        ensure!(path.metadata()?.len() < 2_000_000, "配方文件过大");
        let mut project = crate::recipe::decode(&std::fs::read(path)?)?;
        project.normalize();
        let mut missing = 0;
        // Recipes may refer only to user-indexed assets. Never open arbitrary files supplied by JSON.
        for t in &mut project.tracks {
            let Some(asset) = t.asset.as_ref() else {
                continue;
            };
            let row = rows
                .iter()
                .find(|r| {
                    !asset.path.is_empty()
                        && r.path == asset.path
                        && !r.missing
                        && !r.broken
                        && !r.midi
                })
                .or_else(|| {
                    let mut choices = rows
                        .iter()
                        .filter(|r| r.title() == asset.name && !r.missing && !r.broken && !r.midi);
                    let first = choices.next();
                    if choices.next().is_none() {
                        first
                    } else {
                        None
                    }
                });
            if let Some(r) = row {
                // Keep source attribution with a relinked recipe. File paths and
                // identifiers always come from the local index, never the recipe.
                let mut linked = Asset::from(r.as_ref());
                if !asset.origin.trim().is_empty() {
                    linked.origin = asset.origin.chars().take(120).collect();
                }
                linked.license = asset.license.chars().take(2048).collect();
                if linked.bpm <= 0. && (20.0..=360.).contains(&asset.bpm) {
                    linked.bpm = asset.bpm;
                }
                if crate::catalog::key_info(&linked.key).is_none()
                    && asset.key.len() <= 24
                    && crate::catalog::key_info(&asset.key).is_some()
                {
                    linked.key = asset.key.trim().into();
                }
                t.asset = Some(linked);
            } else {
                missing += 1;
                t.asset = None;
                if let Some(rhythm) = &mut t.rhythm {
                    rhythm.built_in = false;
                }
                t.locked = false;
            }
        }
        Ok((project, missing))
    }
}
/// A bounded cache for decoded audio and stretched source loops. Mixer changes reuse both.
#[derive(Default)]
pub struct Renderer {
    decoded: Clips,
    prepared: Clips,
    lanes: Clips,
    triggers: Clips,
}
#[derive(Default)]
struct Clips {
    entries: std::collections::VecDeque<(String, Clip)>,
    frames: usize,
}
impl Clips {
    fn get(&mut self, key: &str) -> Option<Clip> {
        let n = self.entries.iter().position(|(k, _)| k == key)?;
        let pair = self.entries.remove(n)?;
        let c = pair.1.clone();
        self.entries.push_front(pair);
        Some(c)
    }
    fn put(&mut self, key: String, clip: Clip) -> Clip {
        self.frames += clip.len();
        self.entries.push_front((key, clip.clone()));
        while self.frames > 10_000_000 || self.entries.len() > 32 {
            if let Some((_, c)) = self.entries.pop_back() {
                self.frames -= c.len();
            } else {
                break;
            }
        }
        clip
    }
}
#[derive(Clone, Default)]
pub struct Rendered {
    pub mix: Clip,
    pub tracks: Vec<Option<Clip>>,
    pub waves: Vec<Arc<[f32]>>,
    pub levels: Vec<Arc<[f32]>>,
    pub errors: Vec<String>,
}
impl Rendered {
    pub fn meter(&self, n: usize, pos: f32) -> f32 {
        self.levels
            .get(n)
            .and_then(|v| v.get((pos * v.len() as f32) as usize))
            .copied()
            .unwrap_or_default()
    }
}
/// One-shot drum voices with deterministic noise. No score, media files or clock required.
fn hit(note: u8) -> Clip {
    let (secs, hz, noise, decay) = match note {
        35 | 36 => (0.5, 52., 0.01, 12.),
        38 | 40 => (0.32, 192., 0.8, 19.),
        39 => (0.28, 710., 0.95, 23.),
        42 | 44 | 82 => (0.16, 5200., 0.99, 47.),
        46 => (0.66, 6100., 0.99, 10.),
        49 => (1.8, 2680., 0.94, 3.6),
        51 => (1.2, 2980., 0.69, 4.5),
        _ => {
            let freq = match note {
                43 => 90.,
                45 => 112.,
                47 => 138.,
                50 => 178.,
                _ => 358.,
            };
            (0.5, freq, 0.075, 14.)
        }
    };
    let mut rng = crate::fixture::Lcg(579 + note as u32);
    let mut phase = 0.;
    let mut prev = 0.;
    let mut low = 0.;
    let len = (secs * RATE as f32) as usize;
    let mut data = Vec::with_capacity(len);
    for i in 0..len {
        let t = i as f32 / RATE as f32;
        let n = rng.sample();
        let high = (n - prev) * 0.56;
        prev = n;
        low += 0.21 * (n - low);
        let noisy = if hz > 1800. {
            high
        } else {
            n * 0.49 + low * 0.65
        };
        let sweep = if hz < 240. {
            1. + (if hz < 60. { 2.8 } else { 0.52 }) * (-58. * t).exp()
        } else {
            1.
        };
        phase += std::f32::consts::TAU * hz * sweep / RATE as f32;
        let gain =
            (t * 2800.).min(1.) * (-t * decay).exp() * (1. - (i as f32 / len as f32).powi(10));
        let v = ((1. - noise) * phase.sin() + noise * noisy) * gain * 0.73;
        data.push([v, v]);
    }
    Clip::new(data, RATE)
}
fn smooth_edge(data: &mut [[f32; 2]]) {
    let m = (data.len() / 16).min(128);
    if m < 2 {
        return;
    }
    // Converge both sides to a common seam while keeping the downbeat and exact period.
    let end = data.len() - 1;
    for (ch, first) in data[0].into_iter().enumerate() {
        let delta = (first - data[end][ch]) * 0.5;
        for j in 0..m {
            let w = 1. - j as f32 / (m - 1) as f32;
            data[j][ch] -= delta * w * w;
            data[end - j][ch] += delta * w * w;
        }
    }
}
fn add(dst: &mut [[f32; 2]], src: &[[f32; 2]], at: usize, scale: f32, wrap: bool) {
    if at >= dst.len() {
        return;
    }
    let n = src.len().min(dst.len() - at);
    for (d, v) in dst[at..].iter_mut().zip(&src[..n]) {
        d[0] += v[0] * scale;
        d[1] += v[1] * scale;
    }
    if wrap {
        for (d, v) in dst.iter_mut().zip(&src[n..]) {
            d[0] += v[0] * scale;
            d[1] += v[1] * scale;
        }
    }
}
impl Renderer {
    fn source(&mut self, p: &Project, t: &Track) -> Result<(String, Clip)> {
        let key = if let Some(a) = &t.asset {
            let modified = std::fs::metadata(&a.path).and_then(|m| m.modified()).ok();
            format!("file:{}:{}:{modified:?}", a.path, a.modified)
        } else {
            ensure!(
                matches!(p.kind, Kind::Pattern | Kind::Kit) || p.kind == Kind::Stack && t.sound(),
                "未选择采样"
            );
            format!("voice:{}", t.note)
        };
        let tuning = t.pitch(&p.key);
        let tempo = if t.follow_tempo { p.bpm } else { 0. };
        let origin_bpm = t.asset.as_ref().map_or(0., |a| a.bpm);
        let stretch_key = format!("{key}|{}:{}:{tuning}:{tempo}:{origin_bpm}", t.start, t.end);
        if let Some(c) = self.prepared.get(&stretch_key) {
            return Ok((stretch_key, c));
        }
        let mut source = if let Some(c) = self.decoded.get(&key) {
            c
        } else {
            let c = match &t.asset {
                Some(a) => Clip::load(Path::new(&a.path))?,
                None => hit(t.note),
            };
            self.decoded.put(key, c)
        };
        if t.start > 0. || t.end < 1. {
            source = source.trim(t.start, t.end)?;
        }
        ensure!(
            source.duration() <= 60.001,
            "所选片段超过 60 秒，在轨道精调中缩短范围"
        );
        source = source.at_rate(RATE)?;
        let len = if tempo > 0. {
            let estimate =
                source.duration() * if origin_bpm > 0. { origin_bpm } else { tempo } / 60.;
            let beats = if estimate < 1.5 {
                1.
            } else if estimate < 3. {
                2.
            } else {
                (estimate / 4.).round().clamp(1., 16.) * 4.
            };
            ((RATE as f64 * 60. * beats as f64 / tempo as f64).round() as usize).min(LIMIT)
        } else {
            source.len()
        };
        let clip = source.fit(len, tuning)?;
        Ok((stretch_key.clone(), self.prepared.put(stretch_key, clip)))
    }
    fn lane(&mut self, p: &Project, t: &Track) -> Result<Clip> {
        let (source_key, clip) = self.source(p, t)?;
        let mut spec = t.clone();
        spec.fx.solo = false;
        spec.fx.muted = false;
        spec.locked = false;
        let key = format!(
            "{}:{}:{}:{}:{:?}:{}:{}:{}",
            p.kind.id(),
            p.bpm,
            p.len_frames(),
            p.swing,
            source_key,
            clip.len(),
            p.key,
            serde_json::to_string(&spec)?
        );
        if let Some(old) = self.lanes.get(&key) {
            return Ok(old);
        }
        let mut fx = t.fx;
        let mut source = clip.data.as_ref().clone();
        let rate = RATE as f32;
        let fade_in = (t.fade_in * rate) as usize;
        let fade_out = (t.fade_out * rate) as usize;
        if fx.reverse {
            source.reverse();
            fx.reverse = false;
        }
        let len = source.len();
        for (n, frame) in source.iter_mut().take(fade_in).enumerate() {
            for x in frame {
                *x *= n as f32 / fade_in as f32;
            }
        }
        for (n, frame) in source.iter_mut().rev().take(fade_out).enumerate() {
            for x in frame {
                *x *= n as f32 / fade_out as f32;
            }
        }
        if p.kind == Kind::Kit {
            if fx.reverb > 0. || fx.delay > 0. {
                source.resize((len + RATE as usize * 2).min(LIMIT), [0.; 2]);
            }
            fx.process(&mut source, RATE, p.bpm);
            return Ok(self.lanes.put(key, Clip::new(source, RATE)));
        }
        let mut lane = vec![[0.; 2]; p.len_frames()];
        if p.kind == Kind::Pattern {
            for step in 0..p.steps() {
                let v = t.steps[step % t.cycle];
                if v != 0 {
                    add(
                        &mut lane,
                        &source,
                        p.step_frame(step),
                        v as f32 / 127.,
                        true,
                    );
                }
            }
        } else if p.kind == Kind::Stack
            && let Some(rhythm) = &t.rhythm
        {
            for step in 0..p.steps() {
                let v = rhythm.velocities[step % rhythm.velocities.len()];
                if v == 0 {
                    continue;
                }
                let shift = if step % 2 == 1 {
                    f64::from(rhythm.swing) * 0.66
                } else {
                    0.
                };
                let sec = f64::from(t.at) + (step as f64 + shift) * 15. / f64::from(p.bpm);
                add(
                    &mut lane,
                    &source,
                    (sec * f64::from(RATE)).round() as usize,
                    f32::from(v) / 127.,
                    true,
                );
            }
        } else if p.kind == Kind::Stack && !t.triggers.is_empty() {
            for bar in 0..p.bars {
                for beat in t.triggers.iter().filter(|b| **b < f32::from(p.beats)) {
                    let position = f64::from(bar) * f64::from(p.beats) + f64::from(*beat);
                    let sec = f64::from(t.at) + position * 60. / f64::from(p.bpm);
                    let at = (sec * f64::from(RATE)).round() as usize;
                    add(&mut lane, &source, at, 1., true);
                }
            }
        } else {
            let mut n = (t.at * rate).round() as usize;
            if t.looping {
                smooth_edge(&mut source);
            }
            while n < lane.len() && !source.is_empty() {
                add(&mut lane, &source, n, 1., false);
                if !t.looping {
                    break;
                }
                n += len;
            }
        }
        fx.process(&mut lane, RATE, p.bpm);
        if p.kind == Kind::Stack {
            smooth_edge(&mut lane);
        }
        Ok(self.lanes.put(key, Clip::new(lane, RATE)))
    }
    pub fn render(&mut self, project: &Project) -> Result<Rendered> {
        self.render_impl(project, false)
    }
    /// One-shot clip triggered by each active pattern step: source trimmed,
    /// tuned and shaped by reverse/delay/reverb, while gain/pan/mute/solo stay
    /// live through `Levels` and velocity scales each trigger.
    fn pattern_clip(&mut self, p: &Project, t: &Track) -> Result<Clip> {
        let (source_key, clip) = self.source(p, t)?;
        let fx = t.fx;
        let key = format!(
            "trigger:{}:{}:{}:{}:{}:{}:{}",
            source_key, fx.reverse, fx.delay, fx.reverb, p.bpm, t.fade_in, t.fade_out
        );
        if let Some(c) = self.triggers.get(&key) {
            return Ok(c);
        }
        // Same order as `lane`: reverse -> fade on original length -> tail for
        // delay/reverb -> fx, with gain/pan/mute left to the live level bus.
        let mut data = clip.data.as_ref().clone();
        if fx.reverse {
            data.reverse();
        }
        let len = data.len();
        let rate = RATE as f32;
        let fade_in = (t.fade_in * rate) as usize;
        let fade_out = (t.fade_out * rate) as usize;
        for (n, frame) in data.iter_mut().take(fade_in).enumerate() {
            for x in frame {
                *x *= n as f32 / fade_in as f32;
            }
        }
        for (n, frame) in data.iter_mut().rev().take(fade_out).enumerate() {
            for x in frame {
                *x *= n as f32 / fade_out as f32;
            }
        }
        if fx.delay > 0. || fx.reverb > 0. {
            let want = (len + RATE as usize * 2).min(LIMIT);
            if data.len() < want {
                data.resize(want, [0.; 2]);
            }
        }
        let clean = Fx {
            gain: 1.,
            pan: 0.,
            muted: false,
            solo: false,
            reverse: false,
            ..fx
        };
        clean.process(&mut data, RATE, p.bpm);
        Ok(self.triggers.put(key, Clip::new(data, RATE)))
    }
    fn prepare_pattern(&mut self, project: &Project) -> Rendered {
        let mut p = project.clone();
        p.normalize();
        let mut out = Rendered::default();
        for t in &p.tracks {
            match self.pattern_clip(&p, t) {
                Ok(clip) => {
                    out.tracks.push(Some(clip));
                    out.waves.push(Arc::from([]));
                    out.levels.push(Arc::from([]));
                }
                Err(e) => {
                    out.errors.push(format!("{} · {e:#}", t.label()));
                    out.tracks.push(None);
                    out.waves.push(Arc::from([]));
                    out.levels.push(Arc::from([]));
                }
            }
        }
        out
    }
    pub fn prepare_live(&mut self, project: &Project) -> Result<Rendered> {
        if project.kind == Kind::Pattern {
            return Ok(self.prepare_pattern(project));
        }
        self.render_impl(project, true)
    }
    fn render_impl(&mut self, project: &Project, live: bool) -> Result<Rendered> {
        let mut p = project.clone();
        p.normalize();
        if live {
            for t in &mut p.tracks {
                t.fx.gain = 1.;
                t.fx.pan = 0.;
                t.fx.muted = false;
                t.fx.solo = false;
            }
        }
        let kit = p.kind == Kind::Kit || live;
        let mut out = Rendered::default();
        let mut mix = if kit {
            vec![]
        } else {
            vec![[0.; 2]; p.len_frames()]
        };
        for (i, t) in p.tracks.iter().enumerate() {
            let lane = if !t.sound() && matches!(p.kind, Kind::Stack | Kind::Scene) {
                None
            } else {
                match self.lane(&p, t) {
                    Ok(c) => Some(c),
                    Err(e) => {
                        out.errors.push(format!("{} · {e:#}", t.label()));
                        None
                    }
                }
            };
            if let Some(c) = &lane {
                if p.audible(i) && !kit {
                    add(&mut mix, &c.data, 0, p.master, false);
                }
                out.waves.push(c.waveform(640).into());
                let stride = (RATE / 60) as usize;
                out.levels.push(
                    c.data
                        .chunks(stride)
                        .map(|s| s.iter().flatten().fold(0f32, |a, b| a.max(b.abs())))
                        .collect::<Vec<_>>()
                        .into(),
                );
            } else {
                out.waves.push(Arc::from([]));
                out.levels.push(Arc::from([]));
            }
            out.tracks.push(lane);
        }
        limit_peak(&mut mix, 0.985);
        out.mix = Clip::new(mix, RATE);
        Ok(out)
    }
    pub fn audition(&mut self, p: &Project, t: &Track) -> Result<Clip> {
        let mut kit = p.clone();
        kit.kind = Kind::Kit;
        let mut track = t.clone();
        track.fx.gain *= p.master;
        self.lane(&kit, &track)
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Export {
    Mix,
    Stems,
    Originals,
    Recipe,
    Midi,
}
pub fn safe_name(name: &str) -> String {
    let safe: String = name
        .chars()
        .take(78)
        .map(|c| {
            if c.is_control() || "<>:\"/\\|?*".contains(c) {
                '_'
            } else {
                c
            }
        })
        .collect();
    let clean = safe.trim_matches(['.', ' ']);
    if clean.is_empty() {
        "untitled".into()
    } else {
        clean.into()
    }
}
pub fn export(p: &Project, what: Export, path: &Path) -> Result<()> {
    use zip::{ZipWriter, write::SimpleFileOptions};
    let options = SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Stored)
        .large_file(true);
    ensure!(
        !p.tracks
            .iter()
            .filter_map(|t| t.asset.as_ref())
            .any(|a| &a.path == path),
        "不能覆盖源音频"
    );
    if what == Export::Recipe {
        return atomic_file(path, |w| Ok(serde_json::to_writer_pretty(w, p)?));
    }
    if what == Export::Midi {
        return atomic_file(path, |w| Ok(w.write_all(&p.midi()?)?));
    }
    if what == Export::Originals {
        ensure!(
            p.tracks.iter().any(|t| t.asset.is_some()),
            "没有引用原始采样"
        );
    }
    let mut rendered = if what == Export::Originals {
        Rendered::default()
    } else {
        let audio = Renderer::default().render(p)?;
        ensure!(audio.errors.is_empty(), "{}", audio.errors.join("\n"));
        ensure!(audio.tracks.iter().any(Option::is_some), "请先加入采样");
        audio
    };
    if what == Export::Mix {
        ensure!(!rendered.mix.is_empty(), "没有可混音的片段");
        if p.kind == Kind::Scene && p.scene.match_loudness {
            crate::scene::level_mix(&mut rendered.mix, p.scene.target_lufs)?;
        }
        return rendered.mix.save(path);
    }
    atomic_file(path, |w| {
        let mut zip = ZipWriter::new(w);
        let mut manifest = vec![];
        for (i, t) in p.tracks.iter().enumerate() {
            let name = if what == Export::Originals {
                let Some(a) = &t.asset else { continue };
                let file = Path::new(&a.path);
                let name = format!(
                    "{:02}_{}",
                    i + 1,
                    safe_name(&file.file_name().unwrap_or_default().to_string_lossy())
                );
                ensure!(file.is_file(), "无法读取源文件 {}", file.display());
                zip.start_file(&name, options)?;
                std::io::copy(&mut std::fs::File::open(file)?, &mut zip)?;
                name
            } else {
                let Some(c) = &rendered.tracks[i] else {
                    continue;
                };
                let name = format!("{:02}_{}.wav", i + 1, safe_name(t.label()));
                zip.start_file(&name, options)?;
                c.write_wav(&mut zip)?;
                name
            };
            manifest.push(serde_json::json!({"file":name,"role":t.name,"cue":(p.kind==Kind::Scene).then(||p.cue_info(i)),"origin":t.asset.as_ref().map(|a|&a.origin),
                "license":t.asset.as_ref().map(|a|&a.license),"muted":!p.audible(i),"gain":t.fx.gain,"pan":t.fx.pan,"pitch":t.pitch(&p.key)}));
        }
        zip.start_file("manifest.json", options)?;
        serde_json::to_writer_pretty(
            &mut zip,
            &serde_json::json!({"title":p.title,"bpm":p.bpm,"key":p.key,"tracks":manifest,"fps":p.fps,"scene":(p.kind==Kind::Scene).then_some(&p.scene),
            "notice":"各原始采样适用来源许可。分轨导出包含所有轨道，静音及独奏状态见各轨 muted 字段。"}),
        )?;
        zip.finish()?;
        Ok(())
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_onsets_stems_and_midi() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let source = temp.path().join("pulse.wav");
        let mut data = vec![[0., 0.]; 1100];
        data[0] = [0.5, -0.5];
        Clip::new(data, RATE).save(&source)?;
        let mut p = Project::new(Kind::Pattern);
        p.tracks.truncate(1);
        p.bpm = 137.;
        p.swing = 0.33;
        p.assign(0, Asset::file(&source))?;
        p.tracks[0].steps[5] = 127;
        let start = p.step_frame(5);
        let render = Renderer::default().render(&p)?;
        assert!(render.errors.is_empty());
        assert_eq!(
            render.mix.len(),
            (4. * 60. * 48000. / 137f64).round() as usize
        );
        assert_eq!(
            render.mix.data.iter().position(|f| f[0].abs() > 0.01),
            Some(start)
        );
        assert!((render.mix.data[start][1] + 0.4).abs() < 0.0001);
        let song = midi::Song::parse(&p.midi()?)?;
        assert_eq!(song.notes.len(), 1);
        assert!((song.notes[0].start * RATE as f64 - start as f64).abs() < 25.);
        let path = temp.path().join("tracks.zip");
        export(&p, Export::Stems, &path)?;
        let mut zip = zip::ZipArchive::new(std::fs::File::open(path)?)?;
        assert_eq!(
            zip.by_name("01_pulse.wav")?.size(),
            44 + p.len_frames() as u64 * 4
        );
        assert!(zip.by_name("manifest.json").is_ok());
        let wav = temp.path().join("out.wav");
        export(&p, Export::Mix, &wav)?;
        let result = Clip::load(&wav)?;
        assert_eq!(result.rate, RATE);
        assert_eq!(result.len(), p.len_frames());
        assert_eq!(
            result.data.iter().position(|f| f[0].abs() > 0.01),
            Some(start)
        );
        Ok(())
    }
    #[test]
    fn locks_solo_tempo_and_stretch() -> Result<()> {
        let mut p = Project::new(Kind::Stack);
        p.assign(
            0,
            Asset {
                path: "demo://fixtures/1".into(),
                bpm: 95.,
                ..Default::default()
            },
        )?;
        assert_eq!(p.bpm, 95.);
        p.tracks[0].locked = true;
        assert!(p.assign(0, Asset::default()).is_err());
        p.assign(
            1,
            Asset {
                path: "demo://fixtures/2".into(),
                bpm: 113.,
                ..Default::default()
            },
        )?;
        assert_eq!(p.bpm, 95.);
        p.solo(1);
        assert!(!p.audible(0));
        p.solo(0);
        assert!(p.audible(0) && !p.audible(1));
        p.bpm = 132.;
        p.adjust_meter(4, 2);
        let mut cache = Renderer::default();
        let first = cache.render(&p)?;
        assert!(first.errors.is_empty());
        assert_eq!(first.mix.len(), p.step_frame(32));
        assert_eq!(first.mix.data, first.tracks[0].as_ref().unwrap().data);
        p.solo(0);
        let second = cache.render(&p)?;
        assert!(Arc::ptr_eq(
            &first.tracks[0].as_ref().unwrap().data,
            &second.tracks[0].as_ref().unwrap().data
        ));
        assert_ne!(&first.mix.data[104..110], &second.mix.data[104..110]);
        Ok(())
    }
    #[test]
    fn projects_roundtrip_without_untrusted_paths() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let db = store::Store::open(&temp.path().join("db"))?;
        let mut p = Project::new(Kind::Stack);
        p.title = "试听".into();
        p.assign(0, Asset::file(Path::new("/tmp/untrusted.wav")))?;
        p.store(&db.db)?;
        p.master = 0.55;
        p.store(&db.db)?;
        assert_eq!(Project::list(&db.db)?.len(), 1);
        assert_eq!(Project::read(&db.db, p.id)?, p);
        let path = temp.path().join("input.json");
        export(&p, Export::Recipe, &path)?;
        let (p, n) = Project::import(&path, &[])?;
        assert_eq!(n, 1);
        assert!(!p.tracks[0].sound());
        Ok(())
    }
    #[test]
    fn recipe_relinks_only_one_live_match_and_keeps_attribution() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let path = temp.path().join("recipe.json");
        let mut p = Project::new(Kind::Stack);
        let mut asset = Asset::file(Path::new("/previous/Snap.wav"));
        asset.origin = "Workshop".to_owned();
        asset.license = "CC0".to_owned();
        asset.key = "Am".to_owned();
        asset.bpm = 121.;
        p.assign(0, asset)?;
        export(&p, Export::Recipe, &path)?;
        let row = |id, path: &str, missing| {
            Arc::new(Sample {
                id,
                path: path.into(),
                name: "Snap.wav".into(),
                missing,
                ..Default::default()
            })
        };
        let old = row(31, "/previous/Snap.wav", true);
        let fresh = row(7, "/library/Snap.wav", false);
        let (linked, missing) = Project::import(&path, &[old.clone(), fresh.clone()])?;
        let a = linked.tracks[0].asset.as_ref().unwrap();
        assert_eq!(
            (missing, a.id, a.path.as_str()),
            (0, 7, "/library/Snap.wav")
        );
        assert_eq!((a.origin.as_str(), a.license.as_str()), ("Workshop", "CC0"));
        assert_eq!((a.key.as_str(), a.bpm), ("Am", 121.));
        let other = row(99, "/other/Snap.wav", false);
        let (ambiguous, missing) = Project::import(&path, &[old, fresh, other])?;
        assert_eq!(missing, 1);
        assert!(ambiguous.tracks[0].asset.is_none());
        Ok(())
    }
    #[test]
    fn faders_and_mute_do_not_rebuild_audio() -> Result<()> {
        let mut p = Project::new(Kind::Kit);
        let original = p.clone();
        let mut renderer = Renderer::default();
        let rendered = renderer.prepare_live(&p)?;
        let clip = rendered.tracks[0].as_ref().unwrap();
        p.tracks[0].fx.pan = 0.75;
        p.master = 0.5;
        p.tracks[0].fx.gain = 0.4;
        p.solo(0);
        assert!(p.same_sources(&original));
        let next = renderer.prepare_live(&p)?;
        assert!(Arc::ptr_eq(
            &clip.data,
            &next.tracks[0].as_ref().unwrap().data
        ));
        let offline = renderer.audition(&p, &p.tracks[0])?;
        for (a, b) in clip.data.iter().zip(offline.data.iter()) {
            assert!((a[0] * 0.1 - b[0]).abs() < 1e-6);
            assert!((a[1] * 0.2 - b[1]).abs() < 1e-6);
        }
        p.tracks[0].fx.pitch = 1.;
        assert!(!p.same_sources(&original));
        Ok(())
    }
    #[test]
    fn pattern_bridge_preserves_swing_velocities_and_rolls_back_on_overflow() -> Result<()> {
        let mut seq = Project::new(Kind::Pattern);
        seq.bpm = 137.;
        seq.swing = 0.42;
        seq.adjust_meter(3, 2);
        seq.tracks[0].steps[3] = 91;
        seq.tracks[0].cycle = 12;
        seq.tracks[1].steps[4] = 112;
        seq.tracks[1].fx.muted = true;
        seq.tracks[2].steps[19] = 77;
        let mut stack = Project::new(Kind::Stack);
        assert_eq!(stack.append_pattern(&seq)?, 2);
        assert_eq!((stack.bpm, stack.beats, stack.bars), (137., 3, 2));
        assert_eq!(stack.tracks[0].rhythm.as_ref().unwrap().velocities[15], 91);
        let mut renderer = Renderer::default();
        let a = renderer.render(&seq)?;
        let b = renderer.render(&stack)?;
        assert!(a.errors.is_empty() && b.errors.is_empty());
        assert_eq!(a.mix.len(), b.mix.len());
        assert!(
            a.mix
                .data
                .iter()
                .zip(b.mix.data.iter())
                .all(|(a, b)| (a[0] - b[0]).abs() < 1e-5 && (a[1] - b[1]).abs() < 1e-5)
        );
        let tmp = tempfile::tempdir()?;
        let file = tmp.path().join("pattern.json");
        export(&stack, Export::Recipe, &file)?;
        assert_eq!(Project::import(&file, &[])?.0, stack);
        while stack.tracks.len() < 7 {
            stack.add();
        }
        let before = stack.clone();
        assert!(stack.append_pattern(&seq).is_err());
        assert_eq!(before, stack);
        Ok(())
    }
    #[test]
    fn kit_contains_nine_independent_voices() -> Result<()> {
        let p = Project::new(Kind::Kit);
        let out = Renderer::default().render(&p)?;
        assert_eq!(out.tracks.len(), 9);
        assert!(out.errors.is_empty());
        for c in out.tracks.iter().flatten() {
            assert!(c.data.iter().any(|f| f[0].abs() > 0.1));
        }
        Ok(())
    }
}

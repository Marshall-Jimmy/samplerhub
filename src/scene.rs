//! Scene, role and character assignments are metadata. Their audition buses use
//! the live mixer, so changing a solo selection doesn't re-decode the sources.
use crate::{
    audio::{Clip, RATE},
    studio::{Kind, Project},
};
use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use std::sync::Arc;

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
pub enum Role {
    #[default]
    Dialogue,
    Bg,
    Sfx,
    Foley,
    Music,
}
impl Role {
    pub const ALL: [Self; 5] = [
        Self::Dialogue,
        Self::Bg,
        Self::Sfx,
        Self::Foley,
        Self::Music,
    ];
    pub fn code(self) -> &'static str {
        match self {
            Self::Dialogue => "Dialogue",
            Self::Bg => "BG",
            Self::Sfx => "SFX",
            Self::Foley => "Foley",
            Self::Music => "MX Stem",
        }
    }
    pub fn title(self) -> &'static str {
        match self {
            Self::Dialogue => "对白",
            Self::Bg => "环境",
            Self::Sfx => "音效",
            Self::Foley => "拟音",
            Self::Music => "音乐",
        }
    }
    pub fn color(self) -> u32 {
        match self {
            Self::Dialogue => 0x6366f1,
            Self::Bg => 0x10b981,
            Self::Sfx => 0xf59e0b,
            Self::Foley => 0xec4899,
            Self::Music => 0x8b5cf6,
        }
    }
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct Label {
    pub id: u32,
    pub name: String,
    pub color: u32,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub enum Bus {
    Scene(u32),
    Character(u32),
    Role(Role),
}
impl Bus {
    pub fn includes(self, c: Cue) -> bool {
        match self {
            Self::Scene(id) => c.scene == Some(id),
            Self::Character(id) => c.character == Some(id),
            Self::Role(role) => c.role == role,
        }
    }
}
#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default)]
pub struct Cue {
    pub scene: Option<u32>,
    pub character: Option<u32>,
    pub role: Role,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Board {
    pub scenes: Vec<Label>,
    pub characters: Vec<Label>,
    pub target_lufs: f32,
    pub match_loudness: bool,
    pub snap: bool,
    pub solo: Option<Bus>,
}
impl Default for Board {
    fn default() -> Self {
        Self {
            scenes: vec![],
            characters: vec![],
            target_lufs: -24.,
            match_loudness: false,
            snap: true,
            solo: None,
        }
    }
}
impl Board {
    pub fn labels(&self, characters: bool) -> &[Label] {
        if characters {
            &self.characters
        } else {
            &self.scenes
        }
    }
    pub fn label(&self, characters: bool, id: Option<u32>) -> Option<&Label> {
        let id = id?;
        self.labels(characters).iter().find(|l| l.id == id)
    }
    pub fn add(&mut self, character: bool, name: &str) -> u32 {
        let list = if character {
            &mut self.characters
        } else {
            &mut self.scenes
        };
        let id = (1..)
            .find(|n| !list.iter().any(|label| label.id == *n))
            .unwrap();
        let palette: &[u32] = if character {
            &[0xf97316, 0x14b8a6, 0xa855f7, 0xe11d48, 0x0ea5e9, 0x84cc16]
        } else {
            &[
                0x007aff, 0xec4899, 0xf59e0b, 0x10b981, 0x3b82f6, 0x8b5cf6, 0xef4444, 0x06b6d4,
            ]
        };
        let name = if name.trim().is_empty() {
            format!("{} {:02}", if character { "角色" } else { "场景" }, id)
        } else {
            name.trim().to_owned()
        };
        list.push(Label {
            id,
            name,
            color: palette[list.len() % palette.len()],
        });
        id
    }
}
/// Decimal labels map to their exact video frame clocks, e.g. 29.97 = 30000/1001.
/// The timeline uses non-drop numbering. Audio always uses actual elapsed time.
pub fn clock(fps: f64) -> f64 {
    for (label, numerator) in [(23.976, 24000.), (29.97, 30000.), (59.94, 60000.)] {
        if (fps - label).abs() < 0.0005 {
            return numerator / 1001.;
        }
    }
    fps.clamp(1., 120.)
}
pub fn frames(seconds: f32, fps: f64) -> u32 {
    (f64::from(seconds) * clock(fps)).round() as u32
}
pub fn seconds(frame: u32, fps: f64) -> f32 {
    (f64::from(frame) / clock(fps)) as f32
}
pub fn timecode(seconds: f32, fps: f64) -> String {
    let n = frames(seconds, fps);
    let base = clock(fps).round() as u32;
    let sec = n / base;
    format!(
        "{:02}:{:02}:{:02}:{:02}",
        sec / 3600,
        sec / 60 % 60,
        sec % 60,
        n % base
    )
}
impl Project {
    pub fn cue_at(&self, at: f32) -> f32 {
        if self.kind != Kind::Scene {
            return at;
        }
        let last = (self.seconds - 1. / RATE as f32).max(0.);
        if self.scene.snap {
            let limit = (f64::from(last) * clock(self.fps)).floor() as u32;
            seconds(frames(at, self.fps).min(limit), self.fps)
        } else {
            at.clamp(0., last)
        }
    }
    pub fn clear_label(&mut self, character: bool, id: u32) {
        if character {
            self.scene.characters.retain(|l| l.id != id);
        } else {
            self.scene.scenes.retain(|l| l.id != id);
        }
        for track in &mut self.tracks {
            let entry = if character {
                &mut track.cue.character
            } else {
                &mut track.cue.scene
            };
            if *entry == Some(id) {
                *entry = None;
            }
        }
        if self.scene.solo
            == Some(if character {
                Bus::Character(id)
            } else {
                Bus::Scene(id)
            })
        {
            self.scene.solo = None;
        }
    }
    pub fn solo_bus(&mut self, bus: Bus) {
        self.scene.solo = (self.scene.solo != Some(bus)).then_some(bus);
        for track in &mut self.tracks {
            track.fx.solo = false;
        }
    }
    pub(crate) fn normalize_scene(&mut self) {
        self.scene.target_lufs = self.scene.target_lufs.clamp(-60., -5.);
        for i in 0..self.tracks.len() {
            let at = self.cue_at(self.tracks[i].at);
            let t = &mut self.tracks[i];
            t.at = at;
            if self.scene.label(false, t.cue.scene).is_none() {
                t.cue.scene = None;
            }
            if self.scene.label(true, t.cue.character).is_none() {
                t.cue.character = None;
            }
        }
        if let Some(bus) = self.scene.solo
            && !self.tracks.iter().any(|t| bus.includes(t.cue))
        {
            self.scene.solo = None;
        }
    }
    pub fn cue_info(&self, n: usize) -> serde_json::Value {
        let t = &self.tracks[n];
        let at = self.cue_at(t.at);
        serde_json::json!({"scene":self.scene.label(false,t.cue.scene),"character":self.scene.label(true,t.cue.character),
            "role":t.cue.role.code(),"seconds":at,"frame":frames(at,self.fps),"timecode":timecode(at,self.fps)})
    }
}
/// Apply a single gain to the final stereo mix. Limit true peak to -1 dBTP.
pub fn level_mix(clip: &mut Clip, target: f32) -> Result<f64> {
    let (lufs, peak) = crate::production::meter(clip, false)?;
    let gain_db = (f64::from(target) - lufs.context("片段过短或无声，无法测量综合响度")?)
        .min(-1. - peak.context("无法测量真峰值")?)
        .min(30.);
    let gain = 10f64.powf(gain_db / 20.) as f32;
    for sample in Arc::make_mut(&mut clip.data).iter_mut().flatten() {
        *sample *= gain;
    }
    Ok(gain_db)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        audio::Clip,
        studio::{Asset, Export, Renderer, export},
    };
    #[test]
    fn frame_time_and_bus_delivery() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let src = dir.path().join("tap.wav");
        let mut pcm = vec![[0.; 2]; 1000];
        pcm[0] = [0.36; 2];
        Clip::new(pcm, RATE).save(&src)?;
        let mut p = Project::new(Kind::Scene);
        p.seconds = 3.;
        p.fps = 29.97;
        let shot = p.scene.add(false, "入口");
        let actor = p.scene.add(true, "甲");
        for n in 0..2 {
            p.assign(n, Asset::file(&src))?;
            p.tracks[n].cue.scene = Some(shot);
        }
        p.tracks[0].cue.character = Some(actor);
        p.tracks[0].at = 1.002;
        let original = p.clone();
        p.solo_bus(Bus::Character(actor));
        p.normalize();
        assert_eq!(timecode(p.tracks[0].at, p.fps), "00:00:01:00");
        assert_eq!(frames(p.tracks[0].at, p.fps), 30);
        assert!(p.audible(0) && !p.audible(1));
        let out = Renderer::default().render(&p)?;
        assert_eq!(out.mix.data.iter().position(|v| v[0] > 0.1), Some(48048));
        let zip = dir.path().join("stems.zip");
        export(&p, Export::Stems, &zip)?;
        let mut a = zip::ZipArchive::new(std::fs::File::open(&zip)?)?;
        let manifest: serde_json::Value = serde_json::from_reader(a.by_name("manifest.json")?)?;
        assert_eq!(manifest["tracks"][0]["cue"]["character"]["name"], "甲");
        assert_eq!(manifest["tracks"][0]["cue"]["frame"], 30);
        assert_eq!(manifest["tracks"][1]["muted"], true);
        let restored: Project = serde_json::from_str(&serde_json::to_string(&p)?)?;
        assert_eq!(restored, p);
        p.clear_label(true, actor);
        assert!(p.scene.solo.is_none() && p.tracks[0].cue.character.is_none() && p.audible(1));
        assert_eq!(original.tracks.len(), p.tracks.len());
        Ok(())
    }
    #[test]
    fn loudness_preserves_source() -> Result<()> {
        let clip = Clip::probe(crate::fixture::Lcg(123));
        let mut adjusted = clip.clone();
        let old = crate::production::meter(&clip, false)?;
        level_mix(&mut adjusted, -28.)?;
        let (level, peak) = crate::production::meter(&adjusted, false)?;
        assert!((level.unwrap() + 28.).abs() < 0.18 && peak.unwrap() <= -0.99);
        assert_eq!(old, crate::production::meter(&clip, false)?);
        Ok(())
    }
}

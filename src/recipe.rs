//! Decode the two public recipe shapes. Never fetch URLs or open a path from a
//! recipe. Project::import resolves all proposed assets against the user's index.
use crate::{
    catalog::{NOTES, category, key_info, musical_hints},
    studio::{Asset, Kind, Project, Track},
};
use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Legacy {
    name: String,
    #[serde(default)]
    prompt: String,
    bpm: f32,
    target_key: String,
    bars: u8,
    layers: Vec<Layer>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Layer {
    role: String,
    slot_label: Option<String>,
    sample: Descriptor,
    volume: Option<f32>,
    pan: Option<f32>,
    muted: Option<bool>,
    solo: Option<bool>,
    auto_pitch: Option<bool>,
    pitch_offset: Option<f32>,
    step_beats: Option<Vec<f32>>,
}

/// Only these fields need to cross the version boundary. In particular the
/// optional preview and download URLs may contain expired access credentials.
#[derive(Deserialize)]
struct Descriptor {
    name: String,
    source: String,
    license: Option<String>,
    #[serde(default)]
    extras: Value,
}

fn key(input: &str) -> Option<String> {
    key_info(input)
        .map(|(n, minor)| format!("{}{}", NOTES[n as usize], if minor { "m" } else { "" }))
}

impl Descriptor {
    fn asset(self) -> Result<Asset> {
        let name = self
            .name
            .rsplit(['/', '\\'])
            .next()
            .unwrap_or_default()
            .trim();
        ensure!(
            !name.is_empty() && name.len() <= 1024,
            "配方中的采样名称无效"
        );
        let name = match name.rsplit_once('.') {
            Some((name, ext))
                if matches!(
                    ext.to_ascii_lowercase().as_str(),
                    "wav"
                        | "mp3"
                        | "aiff"
                        | "aif"
                        | "flac"
                        | "ogg"
                        | "opus"
                        | "m4a"
                        | "aac"
                        | "wma"
                ) =>
            {
                name
            }
            _ => name,
        };
        let (tempo, tone) = musical_hints(name);
        let bpm = self.extras["bpm"]
            .as_str()
            .and_then(|v| v.parse().ok())
            .or_else(|| self.extras["bpm"].as_f64().map(|n| n as f32))
            .filter(|n| (20.0..=360.).contains(n))
            .or(tempo)
            .unwrap_or_default();
        Ok(Asset {
            name: name.to_owned(),
            path: self.extras["filePath"]
                .as_str()
                .unwrap_or_default()
                .to_owned(),
            bpm,
            key: self.extras["key"]
                .as_str()
                .and_then(key)
                .or(tone)
                .unwrap_or_default(),
            origin: self.source,
            license: self.license.unwrap_or_default(),
            ..Asset::default()
        })
    }
}

impl Layer {
    fn track(self, i: usize) -> Result<Track> {
        let mut t = Track::new(Kind::Stack, i);
        t.category = match self.role.as_str() {
            "kick" => 1,
            "snare" => 2,
            "hat" => 4,
            "perc" => 7,
            "bass" => 101,
            "melody" => 10,
            "vocal" => 11,
            "pad" => 16,
            "fx" => 12,
            _ => t.category,
        };
        t.name = self
            .slot_label
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| category(t.category).name.to_owned())
            .chars()
            .take(64)
            .collect();
        t.fx.gain = self.volume.unwrap_or(0.85).clamp(0., 1.5);
        t.fx.pan = self.pan.unwrap_or_default().clamp(-1., 1.);
        t.fx.muted = self.muted.unwrap_or_default();
        t.fx.solo = self.solo.unwrap_or_default();
        t.fx.pitch = self
            .pitch_offset
            .unwrap_or_default()
            .round()
            .clamp(-12., 12.);
        t.follow_key = self
            .auto_pitch
            .unwrap_or(matches!(t.category, 101 | 10 | 11 | 16));
        t.triggers = self.step_beats.unwrap_or_default();
        ensure!(
            t.triggers.len() <= 64 && t.triggers.iter().all(|b| (0.0..4.).contains(b)),
            "旧版触发位置应在单小节内"
        );
        if !t.triggers.is_empty() || self.sample.extras["category"] == "oneshot" {
            t.follow_tempo = false;
            t.looping = false;
        }
        t.asset = Some(self.sample.asset()?);
        Ok(t)
    }
}

pub(crate) fn decode(bytes: &[u8]) -> Result<Project> {
    let mut root: Value = serde_json::from_slice(bytes)?;
    if let Some(format) = root.get("format") {
        ensure!(
            format == "samplerhub-stack" && root["version"] == 1,
            "不支持的配方格式或版本"
        );
        let old: Legacy = serde_json::from_value(root["project"].take())?;
        ensure!(
            old.layers.len() <= 8 && (1..=16).contains(&old.bars),
            "无效的轨道数或小节数"
        );
        ensure!(
            (40.0..=260.).contains(&old.bpm) && old.bpm >= 4. * f32::from(old.bars),
            "请将原版工程调整至 60 秒内再导入"
        );
        return Ok(Project {
            title: old.name.chars().take(120).collect(),
            kind: Kind::Stack,
            prompt: old.prompt.chars().take(1200).collect(),
            key: key(&old.target_key).context("无效的工程调性")?,
            bpm: old.bpm,
            bars: old.bars,
            tracks: old
                .layers
                .into_iter()
                .enumerate()
                .map(|(i, l)| l.track(i))
                .collect::<Result<_>>()?,
            ..Project::default()
        });
    }
    ensure!(
        root["kind"].is_string() && root["tracks"].is_array(),
        "请选择 SamplerHub 工程配方"
    );
    let project: Project = serde_json::from_value(root)?;
    ensure!(project.tracks.len() <= project.max(), "工程轨道数量超限");
    Ok(project)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        audio::{Clip, RATE},
        library::Sample,
        studio::{Export, Renderer, export},
    };
    use std::{fs, sync::Arc};
    #[test]
    fn transfers_legacy_descriptor_and_fractional_trigger_timings() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let sample = dir.path().join("Tap.wav");
        let mut input = vec![[0.; 2]; 1100];
        input[0] = [0.4, 0.4];
        Clip::new(input, RATE).save(&sample)?;
        let row = Arc::new(Sample {
            id: 4,
            name: "Tap.wav".into(),
            path: sample.to_string_lossy().into_owned(),
            ..Default::default()
        });
        let old = serde_json::json!({
            "format":"samplerhub-stack","version":1,
            "project":{"name":"Import test","bpm":120,"targetKey":"Dbmin","bars":2,"layers":[
                {"role":"perc","slotLabel":"Tap test","volume":0.5,"pan":0,"autoPitch":false,
                "stepBeats":[0.125],"sample":{"id":"old-1","name":"Tap.wav","source":"recording",
                    "extras":{"filePath":"/outside/Tap.wav","bpm":"117","key":"Cmaj"},
                    "previewUrl":"https://example.invalid/ignore","license":"Test only"}}
            ]}
        });
        let path = dir.path().join("input.json");
        fs::write(&path, old.to_string())?;
        let (p, missing) = Project::import(&path, std::slice::from_ref(&row))?;
        assert_eq!(missing, 0);
        assert_eq!(p.title, "Import test");
        assert_eq!(p.key, "C#m");
        assert_eq!(p.tracks[0].name, "Tap test");
        let a = p.tracks[0].asset.as_ref().unwrap();
        assert_eq!((&a.path, a.bpm, a.key.as_str()), (&row.path, 117., "C"));
        assert_eq!(a.license, "Test only");
        let clip = Renderer::default().render(&p)?.mix;
        let hits = clip
            .data
            .iter()
            .enumerate()
            .filter(|(_, f)| f[0].abs() > 0.05)
            .map(|(i, _)| i)
            .collect::<Vec<_>>();
        assert_eq!(hits, [3000, 99000]);
        let copy = dir.path().join("copy.json");
        export(&p, Export::Recipe, &copy)?;
        let output = fs::read_to_string(&copy)?;
        assert!(!output.contains("example.invalid") && !output.contains("/outside"));
        assert_eq!(Project::import(&copy, &[row])?.0, p);
        let (unresolved, n) = Project::import(&path, &[])?;
        assert_eq!(n, 1);
        assert!(unresolved.tracks[0].asset.is_none());
        Ok(())
    }

    #[test]
    fn unrelated_json_cannot_replace_work_with_an_empty_stack() {
        assert!(decode(b"{}").is_err());
        assert!(decode(br#"{"format":"samplerhub-stack","version":2,"project":{}}"#).is_err());
        assert!(decode(br#"{"kind":"Stack","title":"unknown"}"#).is_err());
    }
}

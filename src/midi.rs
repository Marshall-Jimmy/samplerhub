//! Standard MIDI file ingest and sample-accurate event timing shared by the library and sequencer.
use anyhow::{Result, ensure};
use midly::{
    MetaMessage as Meta, MidiMessage as Msg, Smf, Timing, TrackEvent, TrackEventKind as Event,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeSet, HashMap, VecDeque},
    path::Path,
};

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub struct Note {
    pub start: f64,
    pub end: f64,
    pub pitch: u8,
    pub velocity: u8,
    pub channel: u8,
    pub program: u8,
    pub track: u16,
}
#[derive(Default, Clone, Debug, Serialize)]
pub struct Song {
    pub bpm: Option<f32>,
    pub duration: f64,
    pub key: Option<String>,
    pub meter: String,
    pub tracks: usize,
    pub instruments: BTreeSet<String>,
    pub note_count: usize,
    #[serde(skip)]
    pub notes: Vec<Note>,
}
impl Song {
    pub fn load(path: &Path) -> Result<Self> {
        ensure!(
            std::fs::metadata(path)?.len() < 64 * 1024 * 1024,
            "MIDI 文件过大"
        );
        Self::parse(&std::fs::read(path)?)
    }
    pub fn parse(data: &[u8]) -> Result<Self> {
        let smf = Smf::parse(data)?;
        let mut out = Self {
            tracks: smf.tracks.len(),
            meter: "4/4".to_owned(),
            ..Default::default()
        };
        let mut events = vec![];
        let mut last = 0;
        for (track, items) in smf.tracks.iter().enumerate() {
            let mut tick = if smf.header.format == midly::Format::Sequential {
                last
            } else {
                0
            };
            for event in items {
                tick += u64::from(event.delta.as_int());
                events.push((tick, track as u16, event.kind));
            }
            last = last.max(tick);
        }
        events.sort_by_key(|(tick, _, _)| *tick);
        let mut tempo = 500_000.;
        let mut time = 0.0;
        let mut tick = 0;
        let mut program = [0u8; 16];
        let mut pedal = [false; 16];
        let mut active: HashMap<(u16, u8, u8), VecDeque<usize>> = HashMap::new();
        let mut pending: [Vec<usize>; 16] = std::array::from_fn(|_| vec![]);
        for (pos, track, event) in events {
            let scale = match smf.header.timing {
                Timing::Metrical(t) => tempo / (1e6 * t.as_int().max(1) as f64),
                Timing::Timecode(f, d) => 1. / (f.as_f32() as f64 * d.max(1) as f64),
            };
            time += (pos - tick) as f64 * scale;
            tick = pos;
            match event {
                Event::Meta(meta) => match meta {
                    Meta::Tempo(t) if t.as_int() != 0 => {
                        tempo = t.as_int() as f64;
                        if out.bpm.is_none() {
                            out.bpm = Some((60e6 / tempo) as f32);
                        }
                    }
                    Meta::KeySignature(sharps, minor) => {
                        let k = (7 * sharps as i32 + if minor { 9 } else { 0 }).rem_euclid(12);
                        out.key.get_or_insert_with(|| {
                            format!(
                                "{}{}",
                                crate::catalog::NOTES[k as usize],
                                if minor { "m" } else { "" }
                            )
                        });
                    }
                    Meta::TimeSignature(top, bottom, _, _) => {
                        out.meter = format!("{top}/{}", 1u32 << bottom.min(10))
                    }
                    Meta::InstrumentName(name) | Meta::ProgramName(name) => {
                        out.instruments
                            .insert(String::from_utf8_lossy(name).into_owned());
                    }
                    _ => {}
                },
                Event::Midi { channel, message } => {
                    let ch = channel.as_int();
                    let idx = ch as usize;
                    match message {
                        Msg::ProgramChange { program: p } => {
                            program[idx] = p.as_int();
                            out.instruments.insert(format!("GM {}", p.as_int() + 1));
                        }
                        Msg::Controller { controller, value } if controller.as_int() == 64 => {
                            pedal[idx] = value.as_int() >= 64;
                            if !pedal[idx] {
                                for i in pending[idx].drain(..) {
                                    out.notes[i].end = time;
                                }
                            }
                        }
                        Msg::NoteOn { key, vel } if vel.as_int() != 0 => {
                            active
                                .entry((track, ch, key.as_int()))
                                .or_default()
                                .push_back(out.notes.len());
                            out.notes.push(Note {
                                start: time,
                                end: -1.,
                                pitch: key.as_int(),
                                velocity: vel.as_int(),
                                channel: ch,
                                program: program[idx],
                                track,
                            });
                        }
                        Msg::NoteOff { key, .. } | Msg::NoteOn { key, .. } => {
                            if let Some(i) = active
                                .get_mut(&(track, ch, key.as_int()))
                                .and_then(VecDeque::pop_front)
                            {
                                if pedal[idx] {
                                    pending[idx].push(i)
                                } else {
                                    out.notes[i].end = time;
                                }
                            }
                        }
                        _ => {}
                    }
                }
                _ => {}
            }
        }
        out.duration = time;
        for note in &mut out.notes {
            if note.end < note.start {
                note.end = (note.start + 0.12).max(time);
            }
            note.end = note.end.max(note.start + 0.01);
            out.duration = out.duration.max(note.end);
        }
        out.note_count = out.notes.len();
        Ok(out)
    }
    pub fn envelope(&self) -> Vec<f32> {
        let mut wave = vec![0.0f32; 200];
        for note in &self.notes {
            let begin = (note.start / self.duration.max(0.01) * 200.) as usize;
            let end = ((note.end / self.duration.max(0.01) * 200.) as usize)
                .clamp((begin + 1).min(200), 200);
            for v in &mut wave[begin.min(200)..end] {
                *v = (*v).max(note.velocity as f32 / 127.);
            }
        }
        wave
    }
    /// Light polyphonic audition of the user's MIDI, independent of the OS MIDI device.
    pub fn render(&self, rate: u32, max_seconds: f64) -> Result<Vec<[f32; 2]>> {
        ensure!(!self.notes.is_empty(), "MIDI 中没有可播放的音符");
        let frames = ((self.duration + 0.15).min(max_seconds) * rate as f64).ceil() as usize;
        ensure!(frames <= 48_000 * 1200, "MIDI 预览过长");
        let mut out = vec![[0f32; 2]; frames];
        let mut cost = 0usize;
        for note in &self.notes {
            let start = (note.start * rate as f64) as usize;
            if start >= frames {
                continue;
            }
            let stop = ((note.end * rate as f64) as usize).min(frames);
            let stop_tail = (stop + rate as usize / 9).min(frames);
            cost += stop_tail - start;
            ensure!(cost < 250_000_000, "MIDI 复音数量超出预览上限");
            let freq = 440. * 2f32.powf((note.pitch as f32 - 69.) / 12.);
            let delta = std::f32::consts::TAU * freq / rate as f32;
            let amp = 0.20 * note.velocity as f32 / 127.;
            let mut rng = crate::fixture::Lcg(note.pitch as u32 + 1);
            for (k, frame) in out[start..stop_tail].iter_mut().enumerate() {
                let t = k as f32 / rate as f32;
                let phase = k as f32 * delta;
                let release = ((stop_tail - start - k) as f32 * 9. / rate as f32).min(1.);
                let value = if note.channel == 9 {
                    let noise = if note.pitch <= 36 { 0.04 } else { 0.75 };
                    (rng.sample() * noise + (1. - noise) * (phase * 0.8).sin()) * (-26. * t).exp()
                } else {
                    let ratio = if note.program < 8 { 1.8 } else { 0.3 };
                    (phase.sin() + 0.18 * (phase * 2.0).sin() + 0.06 * (phase * 3.0).sin())
                        * (t * 250.).min(1.)
                        * (-ratio * t).exp()
                };
                let val = value * amp * release;
                frame[0] += val;
                frame[1] += val;
            }
        }
        Ok(out)
    }
}
/// Serialize event times in quarter notes, retaining fractional swing and independent velocities.
pub fn encode(bpm: f32, notes: &[(f64, f64, u8, u8, u8)], end_beat: f64) -> Result<Vec<u8>> {
    use midly::{Format, Header};
    ensure!(
        bpm.is_finite() && (4.0..=999.0).contains(&bpm),
        "无效的 MIDI 速度"
    );
    let mut events = vec![(
        0u32,
        Event::Meta(Meta::Tempo(((60e6 / bpm).round() as u32).into())),
    )];
    for &(start, len, key, vel, ch) in notes {
        ensure!(
            start.is_finite()
                && start >= 0.
                && len > 0.
                && (start + len) < 500000.
                && key <= 127
                && vel <= 127
                && ch < 16,
            "MIDI 参数超出范围"
        );
        let start_tick = (start * 480.).round() as u32;
        events.push((
            start_tick,
            Event::Midi {
                channel: ch.into(),
                message: Msg::NoteOn {
                    key: key.into(),
                    vel: vel.into(),
                },
            },
        ));
        events.push((
            ((start + len) * 480.).round().max((start_tick + 1) as f64) as u32,
            Event::Midi {
                channel: ch.into(),
                message: Msg::NoteOff {
                    key: key.into(),
                    vel: 0.into(),
                },
            },
        ));
    }
    events.sort_by_key(|(t, _)| *t);
    let mut last = 0;
    let mut track = Vec::new();
    for (tick, kind) in events {
        track.push(TrackEvent {
            delta: (tick - last).into(),
            kind,
        });
        last = tick;
    }
    track.push(TrackEvent {
        delta: ((end_beat * 480.) as u32).saturating_sub(last).into(),
        kind: Event::Meta(Meta::EndOfTrack),
    });
    let smf = Smf {
        header: Header::new(Format::SingleTrack, Timing::Metrical(480.into())),
        tracks: vec![track],
    };
    let mut output = vec![];
    smf.write_std(&mut output)?;
    Ok(output)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn note_roundtrip() -> Result<()> {
        let data = encode(120., &[(0., 0.25, 36, 98, 9)], 2.)?;
        let song = Song::parse(&data)?;
        assert_eq!(song.duration, 1.0);
        assert_eq!(song.notes[0].end, 0.125);
        assert_eq!(song.bpm, Some(120.));
        assert_eq!(song.notes[0].velocity, 98);
        assert_eq!(song.envelope()[0], 98. / 127.);
        Ok(())
    }
}

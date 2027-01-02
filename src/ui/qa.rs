//! End-to-end smoke test. Only drives the disposable --demo library.
use super::*;
use samplerhub::{
    engine::{BACKING, PAD, SEQ, SEQ_VOICES},
    studio::Kind,
};
const EXPECTED: usize = 73;

pub struct Smoke {
    since: Instant,
    stage: usize,
    ticks: usize,
    times: Vec<f64>,
    outcome: bool,
}
impl Default for Smoke {
    fn default() -> Self {
        Self {
            since: Instant::now(),
            stage: 0,
            ticks: 0,
            times: vec![],
            outcome: false,
        }
    }
}
impl Hub {
    pub(super) fn verify_input(&mut self, raw: &mut RawInput) {
        if self.launch.verify.is_none() || self.smoke.outcome {
            return;
        }
        self.player.muted = true;
        raw.focused = true;
        raw.events.retain(|e| matches!(e, Event::Screenshot { .. }));
        if !self.loaded || !self.waiting.is_empty() {
            return;
        }
        if self.smoke.stage == 21 && self.smoke.ticks == 3 {
            self.close_float(Kind::Pattern);
            if self.studio.float(Kind::Kit).open {
                self.close_float(Kind::Kit);
            }
        }
        let smoke = &mut self.smoke;
        smoke.ticks += 1;
        let click = match smoke.stage {
            0 => Some((308., 240.)),
            1 => Some((80., 764.)),
            2 => Some((810., 240.)),
            3 => Some((1204., 240.)),
            4 => Some((1080., 99.)),
            5 => Some((1113., 99.)),
            6 => Some((1046., 99.)),
            7 => Some((441., 154.)),
            9 => Some((1005., 154.)),
            10 => Some((88., 151.)),
            11 => Some((87., 118.)),
            12 => Some((if cfg!(windows) { 832. } else { 952. }, 26.)),
            14 => Some((620., 300.)),
            15 => Some((300., 740.)),
            16 => Some((1039., 162.)),
            17 => {
                let w = self.studio.float(Kind::Kit).rect;
                let body_top = w.top() + 41.;
                let h = if w.height() - 42. < 560. { 61. } else { 74. };
                let switch_top = body_top + h;
                Some((w.right() - 19. - 57., switch_top + 17.))
            }
            20 => Some((185., 214.)),
            21 => None,
            22 => Some((92., 247.)),
            23 => Some((297., 85.)),
            24 => Some((1139., 249.)),
            25 => Some((1173., 249.)),
            26 => Some((864., 156.)),
            27 => Some((90., 119.)),
            28 => Some((1100., 688.)),
            30 => Some((338., 87.)),
            31 => Some((90., 119.)),
            32 => Some((1233., 240.)),
            33 => Some((1251., 75.)),
            34 => Some((92., 279.)),
            35 => Some((478., 135.)),
            37 => Some((1208., 137.)),
            38 => Some((316., 494.)),
            39 => Some((1202., 448.)),
            40 => Some((1156., 319.)),
            41 => Some((1156., 277.)),
            42 => Some((90., 119.)),
            44 => Some((1125., 184.)),
            45 => Some((1154., 184.)),
            46 => Some((975., 138.)),
            47 => Some((86., 118.)),
            48 => Some((1217., 154.)),
            52 => Some((if cfg!(windows) { 1134. } else { 1254. }, 25.)),
            54 => Some((90., 119.)),
            56 => Some((1196., 124.)),
            57 => Some((1248., 359.)),
            58 => Some((1248., 359.)),
            60 => Some((305., 250.)),
            62 => Some((295., 84.)),
            63 => Some((338., 84.)),
            70 => Some((1118., 154.)),
            71 => Some((429., 331.)),
            _ => None,
        };
        if let Some((x, y)) = click {
            let pos = pos2(x, y);
            raw.events.push(Event::PointerMoved(pos));
            if matches!(smoke.ticks, 3 | 4) {
                raw.events.push(Event::PointerButton {
                    pos,
                    button: PointerButton::Primary,
                    pressed: smoke.ticks == 3,
                    modifiers: Modifiers::NONE,
                });
            }
        }
        if let Some(key) = match smoke.stage {
            13 => Some(Key::Q),
            19 => Some(Key::Space),
            29 => Some(Key::S),
            43 => Some(Key::O),
            49 | 51 | 53 | 59 | 61 | 64 | 66 | 68 | 72 => Some(Key::Escape),
            50 => Some(Key::T),
            55 => Some(Key::P),
            65 => Some(Key::F),
            67 => Some(Key::I),
            69 => Some(Key::Enter),
            _ => None,
        } && matches!(smoke.ticks, 3 | 4)
        {
            let modifiers = match smoke.stage {
                29 | 50 => Modifiers::COMMAND,
                43 | 55 | 65 => Modifiers {
                    shift: true,
                    command: true,
                    ..Modifiers::NONE
                },
                _ => Modifiers::NONE,
            };
            raw.modifiers = modifiers;
            raw.events.push(Event::Key {
                key,
                physical_key: Some(key),
                pressed: smoke.ticks == 3,
                repeat: false,
                modifiers,
            });
        }
        if smoke.stage == 18 && smoke.ticks <= 8 {
            let x = 481. + (smoke.ticks.clamp(3, 6) - 3) as f32 * 45.;
            let pos = pos2(x, 335.);
            raw.events.push(Event::PointerMoved(pos));
            if matches!(smoke.ticks, 3 | 8) {
                raw.events.push(Event::PointerButton {
                    pos,
                    button: PointerButton::Primary,
                    pressed: smoke.ticks == 3,
                    modifiers: Modifiers::NONE,
                });
            }
        }
        if smoke.stage == 36 && smoke.ticks == 3 {
            raw.events
                .push(Event::Text("温暖的贝斯，124 BPM，Am".into()));
        }
        if smoke.stage == 8 && smoke.ticks == 3 {
            raw.events.push(Event::Text("族鼓".into()));
        }
    }
    pub(super) fn verify_tick(&mut self, ctx: &Context) {
        let Some(path) = &self.launch.verify else {
            return;
        };
        let smoke = &mut self.smoke;
        if smoke.outcome {
            return;
        }
        let status = self.audio.status(samplerhub::engine::PREVIEW);
        let pass = smoke.ticks >= 4
            && match smoke.stage {
                0 => self.player.playing && status.playing && status.progress > 0.,
                1 => !self.player.playing && !status.playing,
                2 => self.player.playing && status.playing && status.progress > 0.4,
                3 => self.data.rows.first().is_some_and(|s| s.favorite),
                4 => self.prefs.view == View::Grid,
                5 => self.prefs.view == View::Wave,
                6 => self.prefs.view == View::List,
                7 => ctx.memory(|m| m.has_focus(Id::new("library_search"))),
                8 => self.data.rows.len() == 4166 && self.data.rows[0].id == 5,
                9 => self.data.rows.len() == 25000 && self.filter.text.is_empty(),
                10 => self.page == Page::Favorites && self.data.rows.len() == 1471,
                11 => self.page == Page::Library && self.data.rows.len() == 25000,
                12 => {
                    self.studio.float_open(Kind::Kit)
                        && self.studio.front == Some(Kind::Kit)
                        && self.studio.desk(Kind::Kit).result.is_some()
                }
                13 => self.audio.status(PAD).playing,
                14 => self.audio.status(PAD + 1).playing,
                15 => self.studio.drawer == studio::Drawer::Mixer,
                16 => self.studio.drawer == studio::Drawer::None,
                17 => {
                    self.studio.float_open(Kind::Pattern)
                        && self.studio.front == Some(Kind::Pattern)
                        && self.studio.p(Kind::Pattern).tracks.len() == 9
                }
                18 => {
                    smoke.ticks >= 8
                        && self.studio.p(Kind::Pattern).tracks[0].steps[1..5]
                            .iter()
                            .all(|v| *v > 0)
                }
                19 => {
                    self.studio.active == Some(Kind::Pattern)
                        && self.studio.seq.running
                        && self.studio.seq.voice > 0
                        && (SEQ..SEQ + SEQ_VOICES).any(|i| self.audio.status(i).playing)
                }
                20 => self.studio.active.is_none() && !self.studio.seq.running,
                21 => self.page == Page::Library,
                22 => self.page == Page::Stacks && self.studio.desk(Kind::Stack).result.is_some(),
                23 => self.studio.active == Some(Kind::Stack) && self.audio.status(BACKING).playing,
                24 => self.studio.p(Kind::Stack).tracks[0].fx.muted,
                25 => {
                    self.studio.p(Kind::Stack).tracks[0].fx.solo
                        && !self.studio.p(Kind::Stack).tracks[0].fx.muted
                }
                26 => self.audio.status(BACKING).progress > 0.51,
                27 => self.page == Page::Library && self.audio.status(BACKING).playing,
                28 => self.page == Page::Stacks && self.audio.status(BACKING).playing,
                29 => self.studio.p(Kind::Stack).id > 0,
                30 => self.studio.active.is_none() && !self.audio.status(BACKING).playing,
                31 => self.page == Page::Library,
                32 => self.detail.as_ref().is_some_and(|r| r.id == 6) && self.features.len() == 12,
                33 => self.detail.is_none(),
                34 => self.page == Page::Ai,
                35 => ctx.memory(|m| m.has_focus(Id::new("prompt"))),
                36 => self.finder.prompt.contains("124 BPM"),
                37 => self.finder.result.as_ref().is_some_and(|p| {
                    p.intent.bpm == 124 && p.intent.key == "Am" && !p.groups.is_empty()
                }),
                38 => self.player.playing && status.playing && status.progress > 0.,
                39 => self
                    .finder
                    .result
                    .as_ref()
                    .is_some_and(|p| p.groups[0].start > 0),
                40 => self
                    .data
                    .info
                    .lists
                    .iter()
                    .any(|l| l.name.starts_with("选样") && l.total > 0),
                41 => {
                    self.page == Page::Stacks
                        && self.studio.p(Kind::Stack).bpm == 124.
                        && self.studio.p(Kind::Stack).tracks[0].locked
                }
                42 => self.page == Page::Library,
                43 => self.page == Page::Online,
                44 => !self.discover.saved.presets.is_empty(),
                45 => self.discover.history,
                46 => self.discover.q.source == samplerhub::online::Source::Favorites,
                47 => self.page == Page::Library,
                48 => self.dialog == Dialog::Filters && smoke.ticks >= 10,
                49 | 51 | 53 => self.dialog == Dialog::None,
                50 => self.dialog == Dialog::Tools && smoke.ticks >= 10,
                52 => self.dialog == Dialog::Settings && smoke.ticks >= 10,
                54 => self.page == Page::Library && !self.studio.p(Kind::Stack).tracks.is_empty(),
                55 => self.page == Page::Scene && self.studio.p(Kind::Scene).tracks.len() == 5,
                56 => self.studio.drawer == studio::Drawer::Scene,
                57 => {
                    self.studio.p(Kind::Scene).scene.solo
                        == Some(samplerhub::scene::Bus::Role(
                            samplerhub::scene::Role::Dialogue,
                        ))
                }
                58 => self.studio.p(Kind::Scene).scene.solo.is_none(),
                59 | 61 => self.studio.drawer == studio::Drawer::None,
                60 => self.studio.drawer == studio::Drawer::Details,
                62 => self.studio.active == Some(Kind::Scene) && self.audio.status(BACKING).playing,
                63 => self.studio.active.is_none() && !self.audio.status(BACKING).playing,
                64 => self.page == Page::Library,
                65 => self.dialog == Dialog::Filters,
                66 => self.dialog == Dialog::None,
                67 => self.detail.is_some(),
                68 => self.detail.is_none(),
                69 => self.player.playing && status.playing && status.progress > 0.,
                70 => {
                    self.dialog == Dialog::Similar
                        && smoke.ticks >= 14
                        && self.seed_picker.indices.len() > 100
                }
                71 => {
                    matches!(self.similar, Some(Seed::Library(_, "audio")))
                        && self.data.rows.len() == 100
                        && self.data.scores.len() == 100
                }
                72 => {
                    self.similar.is_none()
                        && self.data.rows.len() == 25000
                        && self.data.scores.is_empty()
                }
                _ => false,
            };
        if pass {
            smoke
                .times
                .push(smoke.since.elapsed().as_secs_f64() * 1000.);
            smoke.since = Instant::now();
            smoke.ticks = 0;
            smoke.stage += 1;
        }
        if smoke.stage >= EXPECTED || smoke.since.elapsed() > Duration::from_secs(8) {
            let report = serde_json::json!({"offscreen":offscreen::active(),"passed":smoke.stage==EXPECTED,"completed":smoke.stage,"page":format!("{:?}",self.page),"drawer":format!("{:?}",self.studio.drawer),"backing":self.audio.status(BACKING).progress,"stepsMs":smoke.times,
                "dialog":format!("{:?}",self.dialog),"lists":self.data.info.lists.len(),"online":format!("{:?}",self.discover.q.source),"rows":self.data.rows.len(),"query":self.filter.text,"device":self.audio.output.as_ref().map(|e|&e.device),
                "message":self.toast.as_ref().map(|t|&t.0),"displayScale":ctx.pixels_per_point()});
            eprintln!("{report}");
            match std::fs::write(path, format!("{report:#}")) {
                Ok(()) => self.output_written = true,
                Err(e) => eprintln!("{e}"),
            }
            smoke.outcome = true;
            ctx.send_viewport_cmd(ViewportCommand::Close);
        }
        ctx.request_repaint_after(Duration::from_millis(12));
    }
}

use super::studio::Drawer;
use super::*;
use samplerhub::{
    engine::PAD,
    studio::{Export, Kind, PADS, Project},
};
pub(super) fn channel(n: usize) -> Color32 {
    rgb([
        0xff573e, 0xffa51a, 0xd5bc18, 0x20c8b2, 0x29b0e9, 0x7e83f2, 0xb67af2, 0xf16eab, 0x28bd87,
        0x5ba1e4,
    ][n % 10])
}
pub(super) fn fader(
    ui: &Ui,
    id: impl std::hash::Hash,
    r: Rect,
    value: &mut f32,
    min: f32,
    max: f32,
    color: Color32,
) -> Response {
    let h = drag_hit(ui, r, id);
    if (h.dragged() || h.clicked() || h.is_pointer_button_down_on())
        && let Some(x) = at_ratio(&h)
    {
        *value = (min + (max - min) * x).clamp(min, max);
    }
    if h.double_clicked() {
        *value = if min < 0. { 0. } else { 1f32.min(max) };
    }
    let p = ui.painter();
    let y = r.center().y;
    let x = r.left() + ((*value - min) / (max - min)).clamp(0., 1.) * r.width();
    p.rect_filled(rect(r.left(), y - 2., r.width(), 4.), 3, tint(color, 50));
    let from = if min < 0. { r.center().x } else { r.left() };
    p.rect_filled(
        rect(x.min(from), y - 2., (x - from).abs(), 4.),
        3,
        tint(color, 178),
    );
    let knob = pos2(x, y);
    p.circle_filled(knob + vec2(0., 1.), 7.8, Color32::from_black_alpha(20));
    p.circle_filled(knob, if h.dragged() { 8. } else { 7.2 }, Color32::WHITE);
    p.circle_stroke(
        knob,
        7.1,
        Stroke::new(0.6_f32, Color32::from_black_alpha(39)),
    );
    h
}
impl Hub {
    pub(super) fn workspace(&mut self, ui: &mut Ui, s: Skin<'_>, r: Rect) {
        let Some(k) = self.page.kind() else {
            self.discovery(ui, s, r);
            return;
        };
        self.studio.slot_rects.clear();
        self.studio.hover = None;
        let open = self.studio.drawer != Drawer::None;
        let width = if open {
            (r.width() * 0.3).clamp(296., 375.)
        } else {
            0.
        };
        let overlay = open
            && r.width() - width
                < if matches!(k, Kind::Stack | Kind::Scene) {
                    665.
                } else {
                    660.
                };
        let main = rect(
            r.left(),
            r.top(),
            r.width() - if overlay { 0. } else { width },
            r.height(),
        );
        let mut body = ui.new_child(UiBuilder::new().id_salt(("studio", k)).max_rect(main));
        body.set_clip_rect(main);
        if overlay {
            body.disable();
        }
        match k {
            Kind::Kit | Kind::Pattern => {
                let pad = k == Kind::Kit;
                let x = main.left() + 22.;
                let w = main.width() - 44.;
                let h = if main.height() < 615. { 67. } else { 81. };
                self.kit_header(&mut body, s, k, rect(x, main.top(), w, h));
                let content = rect(x, main.top() + h, w, main.height() - h - 43.);
                if pad {
                    self.pads(&mut body, s, content);
                } else {
                    self.sequencer(&mut body, s, content);
                }
                let f = rect(main.left(), main.bottom() - 35., main.width(), 35.);
                let c = s.c;
                let p = body.painter();
                p.rect_filled(f, 0, c.title);
                hline(p, f.left(), f.right(), f.top(), c.stroke);
                let y = f.center().y;
                s.icon(p, "equalizer", f.left() + 25., y, 15., c.accent);
                let pro = self.studio.p(k);
                txt(
                    p,
                    pos2(f.left() + 42., y),
                    Align2::LEFT_CENTER,
                    tr("混音台"),
                    strong(12.5),
                    c.text,
                );
                left(
                    p,
                    f.left() + 90.,
                    y,
                    format!("{} 通道", pro.tracks.len()),
                    12.,
                    c.muted,
                );
                let has_fx = pro
                    .tracks
                    .iter()
                    .filter(|t| t.fx.delay > 0. || t.fx.reverb > 0.)
                    .count();
                center(
                    p,
                    f,
                    format!("Delay   ·   Reverb      {has_fx} 路启用"),
                    11.5,
                    c.muted,
                );
                right(
                    p,
                    f.right() - 42.,
                    y,
                    format!("主输出 {:.0}%", pro.master * 100.),
                    12.,
                    c.secondary,
                );
                s.icon(p, "chevronRight", f.right() - 21., y, 14., c.secondary);
                if hit(&body, f, "mixpanel").clicked() {
                    self.studio.panel(Drawer::Mixer, 0);
                }
            }
            Kind::Stack | Kind::Scene => self.stack_view(&mut body, s, k, main),
        }
        if open && self.studio.drawer != Drawer::None {
            if overlay {
                ui.painter()
                    .rect_filled(r, 0, Color32::from_black_alpha(32));
                if hit(
                    ui,
                    rect(r.left(), r.top(), r.width() - width, r.height()),
                    "dismiss_overlay",
                )
                .clicked()
                {
                    self.studio.drawer = Drawer::None;
                }
            }
            self.studio_panel(
                ui,
                s,
                k,
                rect(r.right() - width, r.top(), width, r.height()),
            );
        }
    }
    fn kit_header(&mut self, ui: &mut Ui, s: Skin<'_>, k: Kind, r: Rect) {
        let pad = k == Kind::Kit;
        let c = s.c;
        let p = ui.painter().clone();
        let y = r.center().y;
        let l = self.lang;
        txt(
            &p,
            pos2(r.left(), y - 9.),
            Align2::LEFT_CENTER,
            l.t(if pad { "pad.title" } else { "sequencer.title" }),
            strong(22.),
            c.text,
        );
        left(
            &p,
            r.left(),
            y + 15.,
            if pad {
                tr("点击或按键触发采样")
            } else {
                tr("多轨循环音序器")
            },
            12.,
            c.muted,
        );
        let mut end = r.right();
        let short = r.width() < 840.;
        for (i, (icon, text, width)) in [
            ("undo", tr("重置"), 68.),
            (
                "refresh",
                if pad {
                    tr("换一组")
                } else {
                    tr("随机生成")
                },
                if pad { 80. } else { 96. },
            ),
            (
                "download",
                if pad { tr("导出") } else { tr("导出 MIDI") },
                if pad { 68. } else { 99. },
            ),
            (
                "folder",
                if pad {
                    tr("载入鼓组")
                } else {
                    tr("载入 Pattern")
                },
                114.,
            ),
            (
                "checkmark",
                if pad {
                    tr("保存鼓组")
                } else {
                    tr("保存 Pattern")
                },
                114.,
            ),
            ("stop", tr("停止全部"), 96.),
        ]
        .into_iter()
        .enumerate()
        {
            if i == 5 && !pad {
                continue;
            }
            let width = if short { 33. } else { width };
            end -= width;
            let resp = s
                .button(
                    ui,
                    ("kit_head", i),
                    rect(end, y - 15., width, 30.),
                    icon,
                    if short { "" } else { text },
                    false,
                )
                .on_hover_text(text);
            if resp.clicked() {
                match i {
                    0 => {
                        self.stop_hits();
                        self.stop_studio(true);
                        let id = self.studio.p(k).id;
                        *self.studio.edit(k) = Project::new(k);
                        self.studio.edit(k).id = id;
                    }
                    1 if pad => self.suggest(k, None, 9),
                    1 => self.random_steps(),
                    2 if pad => self.studio.panel(Drawer::Export, 0),
                    2 => self.studio_export(k, Export::Midi),
                    3 => {
                        self.fetch_projects();
                        self.studio.panel(Drawer::Projects, 0);
                    }
                    4 => self.save_project(k, false),
                    _ => {
                        self.stop_hits();
                        self.stop_studio(true);
                        self.stop_preview();
                    }
                }
            }
            end -= 8.;
        }
    }
    fn pads(&mut self, ui: &mut Ui, s: Skin<'_>, r: Rect) {
        let c = s.c;
        let p = ui.painter().clone();
        let k = Kind::Kit;
        let switch = rect(r.left(), r.top(), r.width(), 34.);
        let h = hit(ui, switch, "open_sequence");
        frame(
            &p,
            switch,
            s.radius,
            if h.hovered() { c.hover } else { c.bg },
            c.border,
        );
        s.icon(
            &p,
            "chevronRight",
            r.left() + 18.,
            switch.center().y,
            14.,
            c.accent,
        );
        left(
            &p,
            r.left() + 34.,
            switch.center().y,
            self.lang.t("sequencer.title"),
            12.5,
            c.secondary,
        );
        right(
            &p,
            r.right() - 16.,
            switch.center().y,
            tr("将当前鼓组送入音序器"),
            12.,
            c.muted,
        );
        if h.clicked() {
            let kit = self.studio.p(k).tracks.clone();
            let seq = self.studio.edit(Kind::Pattern);
            let steps = seq.steps();
            let mut next = vec![];
            for mut t in kit {
                t.cycle = steps;
                t.steps = vec![0; steps];
                if let Some(old) = seq.tracks.iter().find(|s| s.note == t.note) {
                    t.steps.clone_from(&old.steps);
                    t.cycle = old.cycle;
                }
                next.push(t);
            }
            seq.tracks = next;
            self.navigate(Page::Sequencer);
            return;
        }
        let tall = r.height() > 528.;
        let pad_top = r.top() + 44.;
        let all_h = r.height() - 44. - if tall { 36. } else { 0. };
        let gap = if all_h > 440. { 10. } else { 6. };
        let w = (r.width() - gap * 2.) / 3.;
        let h = (all_h - gap * 2.) / 3.;
        let compact = h < 138.;
        for (n, hotkey) in PADS.into_iter().enumerate() {
            let x = r.left() + (n % 3) as f32 * (w + gap);
            let y = pad_top + (n / 3) as f32 * (h + gap);
            let card = rect(x, y, w, h);
            let area = rect(
                x + 10.,
                y + 9.,
                w - 20.,
                h - if compact { 45. } else { 99. },
            );
            let color = channel(n);
            self.studio.slot_rects.push(card);
            let active = self.studio.drawer != Drawer::None && self.studio.selected == n;
            frame(&p, card, 14, c.bg, if active { color } else { c.border });
            let tap = hit(ui, area, ("pad", n));
            let flash =
                self.studio.flash[n].is_some_and(|t| t.elapsed() < Duration::from_millis(145));
            let playing = self.audio.status(PAD + n).playing;
            let inner = if flash { area.shrink(1.4) } else { area };
            let fill = if flash {
                82
            } else if tap.hovered() || playing {
                47
            } else if c.dark {
                35
            } else {
                24
            };
            frame(
                &p,
                inner,
                10,
                tint(color, fill),
                tint(color, if playing { 108 } else { 56 }),
            );
            let t = &self.studio.p(k).tracks[n];
            let token = rect(area.left() + 8., area.top() + 7., 22., 20.);
            p.rect_filled(token, 5, tint(c.raised, 225));
            let ink = if n == 2 && !c.dark {
                rgb(0xae8c05)
            } else {
                color
            };
            txt(
                &p,
                token.center(),
                Align2::CENTER_CENTER,
                hotkey,
                strong(11.),
                ink,
            );
            let mode = rect(area.right() - 65., area.top() + 4., 61., 21.);
            center(
                &p,
                mode,
                if t.fx.muted {
                    "MUTE"
                } else if t.looping {
                    "LOOP"
                } else {
                    "1-SHOT"
                },
                9.5,
                c.secondary,
            );
            let mid = area.center();
            let label = if t.asset.is_some() {
                t.label().into()
            } else {
                t.name.to_uppercase()
            };
            if area.height() > 45. {
                s.icon(
                    &p,
                    if t.asset.is_some() {
                        "waveform"
                    } else {
                        "speaker"
                    },
                    mid.x,
                    mid.y - 10.,
                    21.,
                    ink,
                );
            }
            let cap = area.width() - if area.height() < 62. { 139. } else { 28. };
            let size = p
                .layout_no_wrap(label.clone(), strong(12.), c.text)
                .size()
                .x
                .min(cap);
            fit(
                &p,
                centered(
                    mid + vec2(0., if area.height() > 45. { 14. } else { 0. }),
                    size + 1.,
                    18.,
                ),
                &label,
                strong(12.),
                c.text,
            );
            if tap.is_pointer_button_down_on() && ui.input(|i| i.pointer.primary_pressed()) {
                self.trigger(k, n);
            }
            if tap.secondary_clicked() {
                self.studio.panel(Drawer::Details, n);
            }
            if !compact {
                let color = if c.dark { rgb(0xa1a1a7) } else { rgb(0xb0b0b7) };
                let fx = &mut self.studio.edit(k).tracks[n].fx;
                for (j, (name, value, min)) in
                    [("VOL", &mut fx.gain, 0.), ("PAN", &mut fx.pan, -1.)]
                        .into_iter()
                        .enumerate()
                {
                    let yy = area.bottom() + 16. + j as f32 * 20.;
                    left(&p, area.left(), yy, name, 10., c.muted);
                    fader(
                        ui,
                        ("knob", n, j),
                        rect(area.left() + 36., yy - 9.5, area.width() - 74., 19.),
                        value,
                        min,
                        1.,
                        color,
                    );
                    let val = if j == 1 && value.abs() < 0.015 {
                        "C".into()
                    } else {
                        format!("{:.0}", *value * 100.)
                    };
                    right(&p, area.right(), yy, val, 11., c.muted);
                }
            }
            let bw = (area.width() - 8.) / 3.;
            for (i, (ico, label, help)) in [
                ("sliders", tr("精调"), tr("音高、延迟、混响与包络")),
                ("folder", "", tr("载入本地文件")),
                ("waveform", "", tr("从曲库选择")),
            ]
            .into_iter()
            .enumerate()
            {
                let zone = rect(
                    area.left() + i as f32 * (bw + 4.),
                    card.bottom() - 33.,
                    bw,
                    23.,
                );
                if s.button(ui, ("pad_act", n, i), zone, ico, label, false)
                    .on_hover_text(help)
                    .clicked()
                {
                    match i {
                        0 => self.studio.panel(Drawer::Details, n),
                        1 => self.load_file(k, n),
                        _ => self.studio.panel(Drawer::Library, n),
                    }
                }
            }
        }
        if tall {
            let help = rect(r.left(), r.bottom() - 28., r.width(), 28.);
            frame(&p, help, 7, c.surface, c.border);
            center(
                &p,
                help,
                tr("使用键盘 Q / W / E / A / S / D / Z / X / C 触发对应打击垫"),
                12.,
                c.muted,
            );
        }
    }
    pub(super) fn load_file(&mut self, k: Kind, n: usize) {
        if let Some(path) = offscreen::FileDialog::new()
            .add_filter(
                tr("音频 / MIDI"),
                &[
                    "wav", "mp3", "ogg", "m4a", "flac", "aif", "aiff", "aac", "wma", "opus", "mid",
                    "midi",
                ],
            )
            .pick_file()
        {
            self.assign_path(k, n, path);
        }
    }
    fn random_steps(&mut self) {
        let mut rng = samplerhub::fixture::Lcg(samplerhub::store::now() as u32);
        for (n, t) in self
            .studio
            .edit(Kind::Pattern)
            .tracks
            .iter_mut()
            .enumerate()
        {
            if t.locked {
                continue;
            }
            for (step, vel) in t.steps.iter_mut().enumerate() {
                let prob = match n {
                    0 if step % 4 == 0 => 0.91,
                    1 if step % 8 == 4 => 0.9,
                    2 if step % 2 == 0 => 0.82,
                    2 => 0.34,
                    _ => 0.075,
                };
                *vel = if (rng.sample() + 1.) * 0.5 < prob {
                    (94. + rng.sample() * 28.) as u8
                } else {
                    0
                };
            }
        }
    }
    fn sequencer(&mut self, ui: &mut Ui, s: Skin<'_>, r: Rect) {
        let k = Kind::Pattern;
        let p = ui.painter().clone();
        let c = s.c;
        let x = r.left();
        let y = r.top();
        let w = r.width();
        let wide = w > 890.;
        let toolbar = rect(x, y, w, 50.);
        frame(&p, toolbar, 12, c.bg, c.border);
        let playing = self.studio.active == Some(k);
        if s.button(
            ui,
            "pattern-play",
            rect(x + 13., y + 10., 78., 30.),
            if playing { "pause" } else { "play" },
            if playing { tr("暂停") } else { tr("播放") },
            true,
        )
        .clicked()
        {
            self.toggle_studio(k);
        }
        left(&p, x + 105., y + 25., "BPM", 12., c.muted);
        ui.put(
            rect(x + 140., y + 11., 57., 28.),
            DragValue::new(&mut self.studio.edit(k).bpm)
                .speed(0.4)
                .range(40.0..=260.)
                .fixed_decimals(0),
        );
        let (beats, bars) = (self.studio.p(k).beats, self.studio.p(k).bars);
        let mut meter = ui.new_child(
            UiBuilder::new()
                .id_salt("meter")
                .max_rect(rect(x + 209., y + 11., 188., 28.))
                .layout(Layout::left_to_right(Align::Center)),
        );
        meter.spacing_mut().interact_size.y = 27.;
        ComboBox::from_id_salt("denom")
            .width(63.)
            .selected_text(format!("{beats}/4"))
            .show_ui(&mut meter, |ui| {
                for b in 2..=7 {
                    if ui.selectable_label(b == beats, format!("{b}/4")).clicked() {
                        self.studio.edit(k).adjust_meter(b, bars);
                    }
                }
            });
        ComboBox::from_id_salt("length")
            .width(81.)
            .selected_text(format!("{bars} 小节"))
            .show_ui(&mut meter, |ui| {
                for b in 1..=4 {
                    if ui
                        .selectable_label(b == bars, format!("{b} 小节"))
                        .clicked()
                    {
                        self.studio.edit(k).adjust_meter(beats, b);
                    }
                }
            });
        let vol = self.studio.edit(k);
        left(&p, x + 381., y + 25., tr("摇摆"), 12., c.muted);
        let sw = if wide { 100. } else { 64. };
        fader(
            ui,
            "swing",
            rect(x + 422., y + 13., sw, 24.),
            &mut vol.swing,
            0.,
            1.,
            c.accent,
        );
        right(
            &p,
            x + sw + 465.,
            y + 25.,
            format!("{:.0}%", vol.swing * 100.),
            12.,
            c.muted,
        );
        if wide {
            s.icon(&p, "speaker", x + 595., y + 25., 15., c.muted);
            fader(
                ui,
                "seqmaster",
                rect(x + 618., y + 13., 104., 24.),
                &mut vol.master,
                0.,
                1.,
                c.accent,
            );
            right(
                &p,
                x + 772.,
                y + 25.,
                format!("{:.0}%", vol.master * 100.),
                12.,
                c.muted,
            );
        }
        if s.button(
            ui,
            "pattern-export",
            rect(r.right() - 77., y + 10., 64., 30.),
            "download",
            tr("导出"),
            false,
        )
        .clicked()
        {
            self.studio.panel(Drawer::Export, 0);
        }
        p.circle_filled(pos2(x + 5., y + 69.), 2.7, c.accent);
        left(
            &p,
            x + 15.,
            y + 69.,
            if wide {
                tr("拖过空格连续写入，拖过已亮格连续擦除 · 右键调节单步力度")
            } else {
                tr("拖动写入或擦除 · 右键调节力度")
            },
            12.,
            c.muted,
        );
        let steps = self.studio.p(k).steps();
        let shown = (beats as usize * 4).min(steps);
        let active_step = self.studio.p(k).position(self.studio.desk(k).pos);
        if playing && self.studio.brush.is_none() {
            self.studio.page_steps = active_step / shown;
        }
        self.studio.page_steps = self.studio.page_steps.min(bars as usize - 1);
        if bars > 1 {
            for i in 0..bars as usize {
                let zone = rect(
                    r.right() - (bars as usize - i) as f32 * 31.,
                    y + 57.,
                    26.,
                    23.,
                );
                if s.button(
                    ui,
                    ("bar", i),
                    zone,
                    "",
                    &format!("{}", i + 1),
                    self.studio.page_steps == i,
                )
                .clicked()
                {
                    self.studio.page_steps = i;
                    self.studio_seek(k, i as f32 / bars as f32);
                }
            }
        }
        let first = self.studio.page_steps * shown;
        let count = self.studio.p(k).tracks.len();
        let row_h = if r.height() < 445. { 33. } else { 36. };
        let total = 46. + row_h * count as f32 + 68.;
        let holder = rect(x, y + 88., w, r.height() - 88.);
        let view = rect(x, holder.top(), w, holder.height().min(total));
        frame(&p, view, 13, c.bg, c.border);
        scroll(ui, view, "seqRows", &mut self.studio.lane_scroll, total, c);
        let mut sub = ui.new_child(UiBuilder::new().id_salt("seqRows").max_rect(view));
        sub.set_clip_rect(view.shrink(1.));
        let ui = &mut sub;
        let p = ui.painter().clone();
        let origin = view.top() - self.studio.lane_scroll;
        let left_w = if wide { 248. } else { 190. };
        let grid = rect(
            x + left_w + 14.,
            origin + 41.,
            w - left_w - 28.,
            row_h * count as f32,
        );
        let cw = grid.width() / shown as f32;
        let header = rect(grid.left(), origin + 6., grid.width(), 32.);
        for i in 0..shown {
            let cpos = rect(
                grid.left() + i as f32 * cw,
                header.top(),
                cw,
                header.height(),
            );
            if playing && active_step == first + i {
                p.rect_filled(cpos.shrink2(vec2(1., 4.)), 5, c.wash());
            }
            center(
                &p,
                cpos,
                format!("{}", first + i + 1),
                11.,
                if playing && active_step == first + i {
                    c.accent
                } else {
                    c.muted
                },
            );
            if hit(ui, cpos, ("jump", i)).clicked() {
                self.studio_seek(k, (first + i) as f32 / steps as f32);
            }
        }
        hline(&p, x + 14., r.right() - 14., header.bottom(), c.border);
        let mut remove = None;
        for n in 0..count {
            let color = channel([0, 1, 3, 4, 5, 6, 7, 8, 2, 9][n]);
            let top = grid.top() + n as f32 * row_h;
            let track = rect(x + 14., top + 2., left_w - 98., row_h - 4.);
            let rr = rect(x + 13., top, w - 26., row_h);
            self.studio.slot_rects.push(rr);
            if ui.rect_contains_pointer(rr) {
                self.studio.hover = Some(n);
            }
            if !view.intersects(rr) {
                continue;
            }
            let t = &self.studio.p(k).tracks[n];
            p.rect_filled(track, 7, c.surface);
            let launch = rect(track.left(), track.top(), 27., track.height());
            s.icon(
                &p,
                "speaker",
                launch.center().x,
                launch.center().y,
                14.,
                color,
            );
            let label = rect(
                track.left() + 27.,
                track.top(),
                track.width() - 32.,
                track.height(),
            );
            fit(
                &p,
                label,
                t.label(),
                medium(12.5),
                if t.fx.muted { c.muted } else { c.text },
            );
            if hit(ui, launch, ("listen", n))
                .on_hover_text(tr("试听音色"))
                .clicked()
            {
                self.trigger(k, n);
            }
            let name = hit(ui, label, ("edit", n)).on_hover_text(tr("选择采样 · 右键精调"));
            if name.clicked() {
                self.studio.panel(Drawer::Library, n);
            } else if name.secondary_clicked() {
                self.studio.panel(Drawer::Details, n);
            }
            let mut cycle = ui.new_child(UiBuilder::new().id_salt(("cycle", n)).max_rect(rect(
                track.right() + 5.,
                top + 4.,
                52.,
                row_h - 8.,
            )));
            let t = &mut self.studio.edit(k).tracks[n];
            cycle.spacing_mut().interact_size.y = row_h - 8.;
            ComboBox::from_id_salt("cycle")
                .width(52.)
                .selected_text(t.cycle.to_string())
                .show_ui(&mut cycle, |ui| {
                    for j in 1..=steps {
                        ui.selectable_value(&mut t.cycle, j, j.to_string());
                    }
                });
            if s.tool(
                ui,
                ("remove", n),
                centered(pos2(grid.left() - 22., track.center().y), 26., 26.),
                "xmark",
                false,
                tr("移除轨道"),
            )
            .clicked()
            {
                remove = Some(n);
            }
            let t = &self.studio.p(k).tracks[n];
            for i in 0..shown {
                let step = first + i;
                let velocity = t.steps[step % t.cycle];
                let cell = rect(
                    grid.left() + i as f32 * cw + 1.,
                    top + 2.,
                    cw - 2.,
                    row_h - 4.,
                );
                let hover = ui.rect_contains_pointer(cell);
                let bg = if velocity > 0 {
                    let alpha = if t.fx.muted {
                        60
                    } else {
                        (100. + velocity as f32 * 1.30).min(255.) as u8
                    };
                    tint(color, alpha)
                } else if hover {
                    c.selected
                } else if step.is_multiple_of(4) {
                    c.stroke
                } else {
                    c.track
                };
                p.rect_filled(cell, 5, bg);
                if playing && active_step == step {
                    p.rect_stroke(cell, 5, Stroke::new(1.5_f32, c.accent), StrokeKind::Inside);
                }
                if step >= t.cycle {
                    p.rect_filled(cell, 5, tint(c.bg, 130));
                }
            }
        }
        let drag = drag_hit(ui, grid, "brush");
        if let Some(at) = drag.interact_pointer_pos().filter(|p| grid.contains(*p)) {
            let n = (((at.y - grid.top()) / row_h) as usize).min(count - 1);
            let i = first + (((at.x - grid.left()) / cw) as usize).min(shown - 1);
            let val = self.studio.velocity;
            if drag.secondary_clicked() {
                let t = &mut self.studio.edit(k).tracks[n];
                let v = &mut t.steps[i % t.cycle];
                *v = match *v {
                    0..=40 => 72,
                    41..=99 => 127,
                    _ => 38,
                };
                let velocity = *v;
                self.notice(format!("力度  {velocity}"));
            } else if drag.is_pointer_button_down_on() || drag.clicked() {
                let old = self.studio.brush;
                let t = &mut self.studio.edit(k).tracks[n];
                if !t.locked {
                    let (start, v) = match old {
                        Some((prev, j, v)) if prev == n => (j, v),
                        Some((_, _, v)) => (i, v),
                        None => (i, if t.steps[i % t.cycle] == 0 { val } else { 0 }),
                    };
                    for j in start.min(i)..=start.max(i) {
                        t.steps[j % t.cycle] = v;
                    }
                    self.studio.brush = Some((n, i, v));
                }
            }
        }
        let bottom = rect(x + 14., grid.bottom() + 10., w - 28., 51.);
        frame(&p, bottom, 8, c.bg, c.border);
        if s.button(
            ui,
            "add-track",
            rect(bottom.left() + 9., bottom.top() + 10., 137., 30.),
            "plus",
            &format!("添加轨道  {count}/10"),
            false,
        )
        .clicked()
            && !self.studio.edit(k).add()
        {
            self.notice(tr("最多可添加 10 条轨道"));
        }
        right(
            &p,
            bottom.right() - 135.,
            bottom.center().y,
            tr("写入力度"),
            12.,
            c.muted,
        );
        let mut vel = self.studio.velocity as f32;
        fader(
            ui,
            "velocity",
            rect(bottom.right() - 122., bottom.center().y - 12., 76., 24.),
            &mut vel,
            1.,
            127.,
            c.accent,
        );
        self.studio.velocity = vel.round() as u8;
        right(
            &p,
            bottom.right() - 12.,
            bottom.center().y,
            self.studio.velocity.to_string(),
            12.,
            c.secondary,
        );
        if let Some(n) = remove {
            if count > 1 {
                self.studio.edit(k).tracks.remove(n);
                self.studio.drawer = Drawer::None;
            } else {
                self.studio.edit(k).tracks[0].steps.fill(0);
            }
        }
    }
}

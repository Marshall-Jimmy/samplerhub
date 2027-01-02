use super::*;
use super::{studio::Drawer, studio_view::fader};
use samplerhub::scene;
use samplerhub::{catalog::NOTES, studio::Kind};
fn color(n: usize) -> Color32 {
    rgb([
        0xc26071, 0xb5973d, 0x8374c3, 0x498cd2, 0x3c9d93, 0x6ba066, 0xc263a0, 0xcb8257,
    ][n % 8])
}
impl Hub {
    pub(super) fn mini_studio(&mut self, ui: &mut Ui, s: Skin<'_>, r: Rect) {
        let Some(k) = self.studio.active else { return };
        if self.page.kind() == Some(k) || self.studio.float_open(k) || !self.studio.mini {
            return;
        }
        let c = s.c;
        let p = ui.painter().clone();
        let b = rect(r.right() - 332., r.bottom() - 63., 315., 48.);
        shadow(&p, b, 13, 35);
        frame(&p, b, 13, c.raised, c.stroke);
        let y = b.center().y;
        if s.button(
            ui,
            "mini_stop",
            rect(b.left() + 8., y - 16., 32., 32.),
            "pause",
            "",
            true,
        )
        .clicked()
        {
            self.stop_studio(false);
        }
        let title = rect(b.left() + 51., y - 16., 189., 24.);
        fit(&p, title, &self.studio.p(k).title, medium(13.), c.text);
        let progress = self.studio.desk(k).pos;
        p.rect_filled(rect(title.left(), y + 10., title.width(), 3.), 2, c.track);
        p.rect_filled(
            rect(title.left(), y + 10., title.width() * progress, 3.),
            2,
            c.accent,
        );
        if hit(ui, title, "mini_home")
            .on_hover_text(tr(k.title()))
            .clicked()
        {
            self.navigate(Page::from_kind(k));
        }
        if s.tool(
            ui,
            "mini_go",
            rect(b.right() - 69., y - 14., 29., 28.),
            "stack",
            true,
            tr("打开工程"),
        )
        .clicked()
        {
            self.navigate(Page::from_kind(k));
        }
        if s.tool(
            ui,
            "mini_hide",
            rect(b.right() - 36., y - 14., 29., 28.),
            "xmark",
            false,
            tr("隐藏控制条"),
        )
        .clicked()
        {
            self.studio.mini = false;
        }
    }
    pub(super) fn stack_view(&mut self, ui: &mut Ui, s: Skin<'_>, k: Kind, r: Rect) {
        let scene = k == Kind::Scene;
        let narrow = r.width() < 855.;
        let tiny = r.width() < 641.;
        let c = s.c;
        let p = ui.painter().clone();
        let indent = if narrow { 15. } else { 25. };
        let x = r.left() + indent;
        let end = r.right() - indent;
        let y = r.top() + 16.;
        let w = end - x;
        let play = self.studio.active == Some(k);
        if s.button(
            ui,
            "stackplay",
            rect(x, y, 34., 34.),
            if play { "pause" } else { "play" },
            "",
            true,
        )
        .on_hover_text(tr("播放 / 暂停 · Space"))
        .clicked()
        {
            self.toggle_studio(k);
        }
        if s.button(
            ui,
            "stackstop",
            rect(x + 41., y, 34., 34.),
            "stop",
            "",
            false,
        )
        .on_hover_text(tr("停止并回到开头"))
        .clicked()
        {
            self.stop_studio(true);
        }
        let mut at = end;
        for (i, (ico, label, width, tip)) in [
            ("more", "", 32., tr("工程管理")),
            ("download", tr("导出"), 78., tr("导出工程与分轨")),
            (
                "plus",
                if scene { tr("加轨") } else { tr("加层") },
                78.,
                tr("加入采样"),
            ),
            ("redo", "", 30., tr("重做")),
            ("undo", "", 30., tr("撤销")),
        ]
        .into_iter()
        .enumerate()
        {
            if tiny && i > 2 {
                continue;
            }
            let width = if narrow { 32. } else { width };
            at -= width;
            if s.button(
                ui,
                ("stackhead", i),
                rect(at, y, width, 34.),
                ico,
                if narrow { "" } else { label },
                i == 1,
            )
            .on_hover_text(tip)
            .clicked()
            {
                match i {
                    0 => {
                        self.fetch_projects();
                        self.studio.panel_in(None, Drawer::Projects, 0);
                    }
                    1 => self.studio.panel_in(None, Drawer::Export, 0),
                    2 => {
                        let n = self.studio.p(k).tracks.len();
                        if n >= self.studio.p(k).max() {
                            self.notice(tr("轨道已满"));
                        } else {
                            self.studio.panel_in(None, Drawer::Library, n);
                        }
                    }
                    3 => self.studio.get(k).undo(true),
                    _ => self.studio.get(k).undo(false),
                }
            }
            at -= 7.;
        }
        if scene {
            at -= 77.;
            ui.put(
                rect(at, y, 77., 34.),
                DragValue::new(&mut self.studio.edit(k).seconds)
                    .speed(0.05)
                    .range(0.1..=60.)
                    .suffix(tr(" 秒")),
            );
            if !tiny {
                at -= 86.;
                ui.put(
                    rect(at, y, 78., 34.),
                    DragValue::new(&mut self.studio.edit(k).fps)
                        .speed(0.01)
                        .range(1.0..=120.)
                        .max_decimals(3)
                        .suffix(" fps"),
                );
            }
        } else {
            at -= 63.;
            let mut pitch = ui.new_child(
                UiBuilder::new()
                    .id_salt("key-selector")
                    .max_rect(rect(at, y, 63., 34.))
                    .layout(Layout::left_to_right(Align::Center)),
            );
            pitch.spacing_mut().interact_size.y = 33.;
            let key = self.studio.p(k).key.clone();
            ComboBox::from_id_salt("root")
                .width(63.)
                .selected_text(key)
                .show_ui(&mut pitch, |ui| {
                    ui.set_width(123.);
                    for note in NOTES {
                        ui.horizontal(|ui| {
                            for mode in ["", "m"] {
                                let label = format!("{note}{mode}");
                                if ui
                                    .selectable_label(self.studio.p(k).key == label, &label)
                                    .clicked()
                                {
                                    self.studio.edit(k).key = label;
                                    ui.close();
                                }
                            }
                        });
                    }
                });
            at -= if tiny { 65. } else { 96. };
            let width = if tiny { 58. } else { 88. };
            let p = self.studio.edit(k);
            let min = (f32::from(p.bars) * f32::from(p.beats)).max(40.);
            let val = &mut p.bpm;
            let d = ui.put(
                rect(at, y, width, 34.),
                DragValue::new(val)
                    .speed(0.25)
                    .range(min..=260.)
                    .fixed_decimals(0)
                    .suffix(if tiny { "" } else { " BPM" }),
            );
            if d.hovered() {
                let step = ui.input(|i| i.raw_scroll_delta.y.signum());
                if step != 0. {
                    *val = (*val + step).clamp(min, 260.);
                }
            }
            d.on_hover_text(tr("拖动或输入 BPM，滚轮逐拍微调"));
        }
        let title = rect(x + 84., y, at - x - 94., 34.);
        p.rect_filled(title, 9, c.surface);
        ui.put(
            title.shrink2(vec2(11., 6.)),
            TextEdit::singleline(&mut self.studio.edit(k).title)
                .margin(Margin::ZERO)
                .font(strong(13.5))
                .frame(false)
                .hint_text(tr("工程名称"))
                .desired_width(f32::INFINITY),
        );
        let d = self.studio.desk(k);
        let n = d.p.tracks.len();
        let status = if d.rendering {
            tr("正在处理音频")
        } else if d.changed {
            tr("草稿自动保存")
        } else if d.p.id != 0 {
            tr("已保存")
        } else {
            tr("本地草稿")
        };
        let sub = if scene {
            format!(
                "{}    ·    {n}/24 {}    ·    {:.0} LUFS    ·    {status}",
                scene::timecode(d.p.seconds * d.pos, d.p.fps),
                tr("轨"),
                d.p.scene.target_lufs
            )
        } else {
            format!(
                "{status}  ·  {n}/8 {}  ·  {} {}",
                tr("层"),
                d.p.bars,
                tr("小节循环")
            )
        };
        let line_y = y + 55.;
        fit(
            &p,
            rect(x, line_y - 12., (w - 235.).max(80.), 24.),
            &sub,
            font(12.),
            c.muted,
        );
        if !scene {
            let target = rect(end - 111., line_y - 13., 111., 26.);
            left(&p, target.left(), line_y, tr("同步试听"), 12., c.secondary);
            p.rect_filled(
                rect(end - 41., line_y - 10., 38., 21.),
                11,
                if self.studio.sync { c.accent } else { c.stroke },
            );
            p.circle_filled(
                pos2(end - if self.studio.sync { 14. } else { 30. }, line_y + 0.5),
                8.5,
                Color32::WHITE,
            );
            if hit(ui, target, "stacksync").clicked() {
                self.studio.sync = !self.studio.sync;
                if !self.studio.sync {
                    self.stop_sync();
                }
            }
        }
        if scene
            && s.button(
                ui,
                "project_scene",
                rect(end - 119., line_y - 14., 119., 28.),
                "layout",
                tr("场景与角色"),
                self.studio.drawer == Drawer::Scene,
            )
            .clicked()
        {
            self.studio.panel_in(None, Drawer::Scene, 0);
        }
        let mut x2 = end - 145.;
        for (name, which, tip) in [
            ("mic", Drawer::Record, tr("录音")),
            ("sliders", Drawer::Mixer, tr("混音与主音量")),
            ("sparkles", Drawer::Template, tr("模式与模板")),
            ("folder", Drawer::Projects, tr("打开工程")),
        ] {
            if x2 < x + 208. || scene && which == Drawer::Template {
                continue;
            }
            if s.tool(
                ui,
                ("stackaction", name),
                centered(pos2(x2, line_y), 27., 25.),
                name,
                self.studio.drawer == which,
                tip,
            )
            .clicked()
            {
                if which == Drawer::Projects {
                    self.fetch_projects();
                }
                self.studio.panel_in(None, which, 0);
            }
            x2 -= 31.;
        }
        let line = rect(x, y + 75., w, 32.);
        let pos = self.studio.desk(k).pos;
        let count = if scene {
            (self.studio.p(k).seconds / 3.).round().clamp(2., 12.) as usize
        } else {
            self.studio.p(k).bars as usize
        };
        hline(&p, x, end, line.bottom() - 3., c.stroke);
        for n in 0..count {
            let at = x + w * n as f32 / count as f32;
            vline(&p, at, line.bottom() - 9., line.bottom() - 3., c.stroke);
            let label = if scene {
                format!("{:.1}s", self.studio.p(k).seconds * n as f32 / count as f32)
            } else {
                format!("{}", n + 1)
            };
            left(&p, at + 4., line.center().y - 2., label, 10.5, c.muted);
        }
        if pos > 0. {
            p.rect_filled(rect(x, line.bottom() - 4., w * pos, 2.), 1, c.accent);
            p.circle_filled(pos2(x + w * pos, line.bottom() - 3.), 3.5, c.accent);
        }
        let resp = drag_hit(ui, line, "timeline");
        if (resp.clicked() || resp.dragged())
            && let Some(v) = at_ratio(&resp)
        {
            self.studio_seek(k, v);
        }
        let head_y = y + 129.;
        let role = if narrow { 54. } else { 76. };
        let name = (w * 0.22).clamp(93., 235.);
        let mix_width = if narrow { 219. } else { 321. };
        let wx = x + role + name;
        let ww = end - wx - mix_width;
        for (offset, label) in [
            (x, if scene { tr("轨道") } else { tr("角色") }),
            (x + role, tr("采样")),
            (wx, tr("波形")),
        ] {
            if offset == wx && ww < 45. {
                continue;
            }
            left(&p, offset, head_y, label, 12., c.muted);
        }
        right(&p, end, head_y, tr("音量  ·  M / S"), 12., c.muted);
        hline(&p, x, end, head_y + 15., c.border);
        let holder = rect(
            r.left() + 7.,
            head_y + 16.,
            r.width() - 14.,
            r.bottom() - head_y - 17.,
        );
        if n == 0 {
            self.empty_stack(ui, s, k, holder);
            return;
        }
        let row_h = if n >= 7 {
            ((holder.height() - 69.) / n as f32).clamp(52., 68.)
        } else {
            ((holder.height() - 78.) / n as f32).clamp(54., 72.)
        };
        let total = row_h * n as f32 + 85.;
        scroll(
            ui,
            holder,
            "studio-tracks",
            &mut self.studio.lane_scroll,
            total,
            c,
        );
        let mut child = ui.new_child(UiBuilder::new().id_salt("rows").max_rect(holder));
        child.set_clip_rect(holder);
        let ui = &mut child;
        let p = ui.painter().clone();
        let mut remove = None;
        for i in 0..n {
            let row = rect(
                x,
                holder.top() - self.studio.lane_scroll + i as f32 * row_h,
                w,
                row_h,
            );
            self.studio.slot_rects[k as usize].push(row);
            if !row.intersects(holder) {
                continue;
            }
            let muted = !self.studio.p(k).audible(i);
            let mid = row.center().y;
            let col = if scene {
                rgb(self.studio.p(k).tracks[i].cue.role.color())
            } else {
                color(i)
            };
            let hovered = ui.rect_contains_pointer(row);
            if hovered {
                self.studio.hover = Some(i);
                p.rect_filled(row.expand2(vec2(5., -1.)), 7, c.hover);
            }
            let b = rect(x, mid - 10.5, role.min(58.) - 9., 21.);
            p.rect_filled(b, 6, if scene { tint(col, 30) } else { c.surface });
            let t = &self.studio.p(k).tracks[i];
            let text = if self.launch.demo
                || samplerhub::studio::LAYERS
                    .get(i)
                    .is_some_and(|l| l.0 == t.name)
            {
                tr(&t.name)
            } else {
                t.name.as_str()
            };
            if text.chars().count() <= 3 {
                center(&p, b, text, 11.5, c.secondary);
            } else {
                fit(&p, b.shrink2(vec2(3., 0.)), text, font(11.), c.secondary);
            }
            let text_x = x + role;
            let label = if t.sound() {
                t.label()
            } else {
                tr("选择采样")
            };
            fit(
                &p,
                rect(text_x, mid - 20., name - 12., 21.),
                label,
                medium(13.),
                if muted { c.muted } else { c.text },
            );
            let meta = if let Some(a) = &t.asset {
                let mut info = tr(&a.origin).to_owned();
                if scene {
                    let p = self.studio.p(k);
                    info = scene::timecode(p.cue_at(t.at), p.fps);
                    for label in [
                        p.scene.label(false, t.cue.scene),
                        p.scene.label(true, t.cue.character),
                    ]
                    .into_iter()
                    .flatten()
                    {
                        info.push_str(" · ");
                        info.push_str(&label.name);
                    }
                } else {
                    if a.bpm > 0. {
                        info.push_str(&format!(" · {:.0} BPM", a.bpm));
                    }
                    let shift = t.pitch(&self.studio.p(k).key);
                    if shift.abs() >= 0.5 {
                        info.push_str(&format!(" · {shift:+.0} st"));
                    }
                }
                info
            } else if t.sound() {
                tr("音序器 · 内置鼓组").into()
            } else {
                tr("拖入文件或从曲库选择").into()
            };
            fit(
                &p,
                rect(text_x, mid + 3., name - 12., 19.),
                &meta,
                font(11.5),
                c.muted,
            );
            let details = hit(ui, b, ("role", i)).on_hover_text(tr("轨道设置"));
            let choose = drag_hit(ui, rect(text_x, mid - 23., name - 8., 46.), ("choose", i))
                .on_hover_text(label);
            let drag_file = choose
                .drag_started()
                .then(|| t.asset.as_ref().map(|a| PathBuf::from(&a.path)))
                .flatten();
            if let Some(path) = drag_file {
                self.drag_paths.push(path);
                self.drag_internal = false;
            }
            if ww >= 30. {
                let wr = rect(wx, mid - 19., ww - 13., 38.);
                let resp = drag_hit(ui, wr, ("seeklane", i));
                let samples = self
                    .studio
                    .desk(k)
                    .result
                    .as_ref()
                    .and_then(|r| r.waves.get(i))
                    .map(|a| a.as_ref())
                    .unwrap_or_default();
                let palette = Palette {
                    wave: if muted {
                        tint(c.wave, 90)
                    } else if scene {
                        tint(col, 180)
                    } else {
                        c.wave
                    },
                    accent: col,
                    ..c
                };
                if scene && t.asset.is_some() {
                    let project = self.studio.p(k);
                    let x = wr.left() + project.cue_at(t.at) / project.seconds * wr.width();
                    let tag = project
                        .scene
                        .label(false, t.cue.scene)
                        .map(|l| rgb(l.color))
                        .unwrap_or(col);
                    p.rect_filled(
                        rect(x, wr.top(), (wr.right() - x).max(0.), wr.height()),
                        4,
                        tint(tag, 12),
                    );
                    vline(&p, x, wr.top(), wr.bottom(), tag);
                }
                wave(&p, wr, samples, pos, resp.hover_pos().map(|p| p.x), palette);
                if scene && resp.dragged() && !t.locked {
                    // Keep the drag anchor independent of the newly snapped position.
                    let id = resp.id.with("start");
                    let initial = ui
                        .ctx()
                        .data_mut(|d| *d.get_temp_mut_or_insert_with(id, || t.at));
                    let delta = ui
                        .input(|i| i.pointer.press_origin().zip(i.pointer.latest_pos()))
                        .map_or(0., |(a, b)| b.x - a.x);
                    let project = self.studio.edit(k);
                    project.tracks[i].at =
                        project.cue_at(initial + delta / wr.width() * project.seconds);
                } else if (resp.clicked() || !scene && resp.dragged())
                    && let Some(v) = at_ratio(&resp)
                {
                    self.studio_seek(k, v);
                }
                if scene {
                    if resp.drag_stopped() {
                        ui.ctx()
                            .data_mut(|d| d.remove::<f32>(resp.id.with("start")));
                    }
                    resp.on_hover_text(tr("点击定位，拖动波形调整轨道起点"));
                }
            }
            if details.clicked() || choose.secondary_clicked() {
                self.studio.panel_in(None, Drawer::Details, i);
            }
            if choose.clicked() {
                self.studio.panel_in(None, Drawer::Library, i);
            }
            let step = if narrow { 26. } else { 34. };
            let mut xr = end - 14.;
            let t = &self.studio.p(k).tracks[i];
            let locked = t.locked;
            let solo = t.fx.solo;
            let mute = t.fx.muted;
            for (j, (ico, help)) in [
                ("xmark", tr("移除")),
                ("refresh", tr("重新匹配此轨")),
                ("S", tr("独奏")),
                ("M", tr("静音")),
            ]
            .into_iter()
            .enumerate()
            {
                let b = centered(pos2(xr, mid), step - 3., 28.);
                let click = if j < 2 {
                    s.tool(ui, ("lane", i, j), b, ico, false, help).clicked()
                } else {
                    let h = hit(ui, b, ("lane", i, j));
                    let active = if j == 2 { solo } else { mute };
                    if active || h.hovered() {
                        p.rect_filled(
                            b,
                            6,
                            if active {
                                if j == 2 { c.orange } else { c.red }
                            } else {
                                c.track
                            },
                        );
                    }
                    txt(
                        &p,
                        b.center(),
                        Align2::CENTER_CENTER,
                        ico,
                        medium(12.5),
                        if active { Color32::WHITE } else { c.secondary },
                    );
                    h.on_hover_text(help).clicked()
                };
                if click {
                    match j {
                        0 | 1 if locked => self.notice(tr("请先解锁此轨")),
                        0 => remove = Some(i),
                        1 => self.suggest(k, Some(i), n),
                        2 => self.studio.edit(k).solo(i),
                        _ => self.studio.edit(k).tracks[i].fx.muted = !mute,
                    }
                }
                xr -= step;
            }
            let lock = rect(end - mix_width, mid - 14., 27., 28.);
            if s.tool(
                ui,
                ("lock", i),
                lock,
                if locked { "lock" } else { "unlock" },
                locked,
                tr("锁定采样"),
            )
            .clicked()
            {
                self.studio.edit(k).tracks[i].locked = !locked;
            }
            let slider = rect(lock.right() + 11., mid - 11., xr - lock.right() - 31., 22.);
            let gain = &mut self.studio.edit(k).tracks[i].fx.gain;
            fader(ui, ("gain", i), slider, gain, 0., 1.5, col);
            right(
                &p,
                xr + 9.,
                mid,
                format!("{:.0}", *gain * 100.),
                12.,
                c.muted,
            );
            if play && !muted {
                let level = self
                    .studio
                    .desk(k)
                    .result
                    .as_ref()
                    .map_or(0., |r| r.meter(i, pos));
                p.rect_filled(
                    rect(
                        slider.left(),
                        mid + 12.,
                        slider.width() * level.sqrt().min(1.),
                        2.,
                    ),
                    1,
                    if level > 0.95 { c.red } else { c.green },
                );
            }
        }
        let base = holder.top() - self.studio.lane_scroll + row_h * n as f32;
        let bar = rect(x, base + 5., w, 49.);
        frame(&p, bar, 9, c.bg, c.border);
        if s.button(
            ui,
            "assist",
            rect(x + 10., base + 14., 145., 31.),
            if scene { "plus" } else { "sparkles" },
            if scene {
                tr("添加音轨")
            } else {
                tr("智能匹配一层")
            },
            false,
        )
        .clicked()
        {
            if n >= self.studio.p(k).max() {
                self.notice(tr("已达到轨道上限"));
            } else if scene {
                self.studio.panel_in(None, Drawer::Library, n);
            } else {
                self.suggest(k, Some(n), n + 1);
            }
        }
        if s.button(
            ui,
            "replace_all",
            rect(end - 159., base + 14., 149., 31.),
            "refresh",
            tr("替换未锁定采样"),
            false,
        )
        .clicked()
        {
            self.suggest(k, None, n);
        }
        center(
            &p,
            rect(x, base + 58., w, 24.),
            if scene {
                tr("点击轨道标签编辑分组   ·   拖动波形移动起点   ·   M / S 静音或独奏")
            } else {
                tr("空格 播放/暂停   ·   Ctrl/Cmd + Z 撤销   ·   悬停后按 M / S 静音或独奏")
            },
            11.5,
            c.muted,
        );
        if let Some(i) = remove {
            self.studio.edit(k).tracks.remove(i);
            self.studio.drawer = Drawer::None;
        }
    }
    fn empty_stack(&mut self, ui: &mut Ui, s: Skin<'_>, k: Kind, r: Rect) {
        let c = s.c;
        let mid = r.center();
        let p = ui.painter().clone();
        let scene = k == Kind::Scene;
        let box_r = centered(mid, r.width().min(638.) - 28., r.height().min(289.) - 12.);
        frame(&p, box_r, 16, c.surface, c.border);
        if box_r.height() > 195. {
            p.circle_filled(mid - vec2(0., 79.), 24., c.wash());
            s.icon(
                &p,
                if scene { "layout" } else { "stack" },
                mid.x,
                mid.y - 79.,
                22.,
                c.accent,
            );
        }
        txt(
            &p,
            mid - vec2(0., 32.),
            Align2::CENTER_CENTER,
            if scene {
                tr("创建第一个声音场景")
            } else {
                tr("从一段 Loop 开始")
            },
            strong(19.),
            c.text,
        );
        center(
            &p,
            centered(mid, box_r.width(), 23.),
            if scene {
                tr("拖入对白、环境声或拟音，按时间码定位")
            } else {
                tr("拖入文件，或从本地曲库选样。最多叠加 8 层。")
            },
            13.,
            c.secondary,
        );
        if s.button(
            ui,
            "first_loop",
            centered(mid + vec2(-79., 47.), 145., 34.),
            "waveform",
            tr("从曲库选择"),
            true,
        )
        .clicked()
        {
            self.studio.panel_in(None, Drawer::Library, 0);
        }
        if s.button(
            ui,
            "template",
            centered(mid + vec2(79., 47.), 145., 34.),
            if scene { "folder" } else { "sparkles" },
            if scene {
                tr("载入文件")
            } else {
                tr("按描述或模板选样")
            },
            false,
        )
        .clicked()
        {
            if scene {
                self.load_file(k, 0);
            } else {
                self.studio.panel_in(None, Drawer::Template, 0);
            }
        }
    }
}

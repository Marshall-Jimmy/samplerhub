use super::*;
use super::{
    studio::{Drawer, StudioEvent},
    studio_view::{channel, fader},
};
use samplerhub::studio::{Asset, Export, Kind, Project};
impl Hub {
    pub(super) fn studio_panel(&mut self, ui: &mut Ui, s: Skin<'_>, k: Kind, r: Rect) {
        let c = s.c;
        let p = ui.painter().clone();
        let d = self.studio.drawer;
        let n = self.studio.selected;
        let title = match d {
            Drawer::None => return,
            Drawer::Projects => tr("工程管理"),
            Drawer::Mixer => tr("混音台"),
            Drawer::Library => tr("从曲库选样"),
            Drawer::Export => tr("导出"),
            Drawer::Template => tr("按描述或模板选样"),
            Drawer::Details => tr("轨道精调"),
            Drawer::Record => tr("录音"),
            Drawer::Scene => tr("场景与角色"),
        };
        p.rect_filled(r, 0, c.surface);
        vline(&p, r.left(), r.top(), r.bottom(), c.border);
        txt(
            &p,
            pos2(r.left() + 18., r.top() + 26.),
            Align2::LEFT_CENTER,
            title,
            strong(15.),
            c.text,
        );
        if s.tool(
            ui,
            "close_dock",
            rect(r.right() - 44., r.top() + 11., 29., 29.),
            "xmark",
            false,
            tr("关闭"),
        )
        .clicked()
        {
            self.studio.drawer = Drawer::None;
            self.studio.drawer_for = None;
            return;
        }
        let view = rect(
            r.left() + 16.,
            r.top() + 54.,
            r.width() - 32.,
            r.height() - 62.,
        );
        let mut sub = ui.new_child(UiBuilder::new().id_salt(("dock", d, k)).max_rect(view));
        sub.set_clip_rect(view);
        let ui = &mut sub;
        ui.spacing_mut().item_spacing.y = 9.;
        ui.spacing_mut().slider_width = view.width() - 85.;
        if d == Drawer::Library {
            self.asset_browser(ui, s, k, n);
            return;
        }
        ScrollArea::vertical()
            .auto_shrink([false, false])
            .id_salt(("side", d, n))
            .show(ui, |ui| {
                ui.set_min_width(view.width() - 13.);
                match d {
                    Drawer::Scene => self.scene_panel(ui, s),
                    Drawer::Mixer => self.mixer(ui, s, k),
                    Drawer::Projects => self.project_list(ui, s, k),
                    Drawer::Details => self.track_inspector(ui, s, k, n),
                    Drawer::Template => self.templates(ui, s, k),
                    Drawer::Record => self.record_panel(ui, s, k),
                    Drawer::Export => self.export_options(ui, s, k),
                    _ => {}
                }
            });
    }
    fn mixer(&mut self, ui: &mut Ui, s: Skin<'_>, k: Kind) {
        let c = s.c;
        section(ui, s, tr("主输出"), "speaker");
        ui.add(Slider::new(&mut self.studio.edit(k).master, 0.0..=1.5).fixed_decimals(2));
        if k == Kind::Stack {
            let p = self.studio.p(k);
            let beats = p.beats;
            let max = (p.bpm / f32::from(beats)).floor().min(16.) as u8;
            let mut count = p.bars;
            if ui
                .add(Slider::new(&mut count, 1..=max).text(tr("小节")))
                .changed()
            {
                self.studio.edit(k).adjust_meter(beats, count);
            }
        }
        sep(ui, c);
        for n in 0..self.studio.p(k).tracks.len() {
            ui.push_id(n, |ui| {
                let col = channel(n);
                let fx = self.studio.p(k).tracks[n].fx;
                let (r, _) =
                    ui.allocate_exact_size(vec2(ui.available_width(), 25.), Sense::hover());
                ui.painter()
                    .circle_filled(pos2(r.left() + 5., r.center().y), 4., col);
                let rr = rect(r.left() + 16., r.top(), r.width() - 85., r.height());
                fit(
                    ui.painter(),
                    rr,
                    self.studio.p(k).tracks[n].label(),
                    medium(12.5),
                    c.text,
                );
                if hit(ui, rr, "edit").on_hover_text(tr("轨道精调")).clicked() {
                    self.studio.panel(Drawer::Details, n);
                }
                if s.button(
                    ui,
                    "mute",
                    rect(r.right() - 59., r.top(), 26., 24.),
                    "",
                    "M",
                    fx.muted,
                )
                .clicked()
                {
                    self.studio.edit(k).tracks[n].fx.muted = !fx.muted;
                }
                if s.button(
                    ui,
                    "solo",
                    rect(r.right() - 28., r.top(), 26., 24.),
                    "",
                    "S",
                    fx.solo,
                )
                .clicked()
                {
                    self.studio.edit(k).solo(n);
                }
                let (r, _) =
                    ui.allocate_exact_size(vec2(ui.available_width(), 21.), Sense::hover());
                fader(
                    ui,
                    "lane_gain",
                    rect(r.left() + 6., r.top(), r.width() - 58., 21.),
                    &mut self.studio.edit(k).tracks[n].fx.gain,
                    0.,
                    1.5,
                    col,
                );
                right(
                    ui.painter(),
                    r.right(),
                    r.center().y,
                    format!("{:.0}%", fx.gain * 100.),
                    12.,
                    c.muted,
                );
                sep(ui, c);
            });
        }
    }
    fn track_inspector(&mut self, ui: &mut Ui, s: Skin<'_>, k: Kind, n: usize) {
        if n >= self.studio.p(k).tracks.len() {
            self.studio.drawer = Drawer::None;
            self.studio.drawer_for = None;
            return;
        }
        let c = s.c;
        let t = &mut self.studio.edit(k).tracks[n];
        field(ui, c, &mut t.name, tr("轨道名称"));
        if let Some(a) = &t.asset {
            muted(ui, c, &a.name);
        }
        ui.horizontal(|ui| {
            if primary(ui, c, tr("选样")).clicked() {
                self.studio.panel(Drawer::Library, n);
            }
            if secondary(ui, c, tr("载入文件")).clicked() {
                self.load_file(k, n);
            }
            if secondary(ui, c, tr("混音台")).clicked() {
                self.studio.panel(Drawer::Mixer, n);
            }
        });
        sep(ui, c);
        if k == Kind::Scene {
            self.cue_panel(ui, s, n);
            sep(ui, c);
        }
        let t = &mut self.studio.edit(k).tracks[n];
        ui.checkbox(&mut t.locked, tr("锁定采样"));
        if k == Kind::Stack
            && let Some(rhythm) = &t.rhythm
        {
            ui.horizontal(|ui| {
                ui.label(format!("{} · {}", tr("音序步数"), rhythm.velocities.len()));
            });
            if ui.link(tr("清除触发点")).clicked() {
                t.rhythm = None;
            }
        } else if k == Kind::Stack && !t.triggers.is_empty() {
            ui.horizontal(|ui| {
                ui.label(format!("{} · {}", tr("小节内触发点"), t.triggers.len()));
                if ui.link(tr("清除触发点")).clicked() {
                    t.triggers.clear();
                }
            });
        } else {
            ui.checkbox(
                &mut t.looping,
                if k == Kind::Pattern {
                    tr("循环轨道（整段循环播放）")
                } else {
                    tr("循环播放")
                },
            );
        }
        if k == Kind::Stack {
            ui.checkbox(&mut t.follow_key, tr("跟随工程调性"));
            ui.checkbox(&mut t.follow_tempo, tr("跟随工程 BPM"));
            if let Some(a) = &mut t.asset {
                ui.horizontal(|ui| {
                    ui.label(tr("原速"));
                    ui.add(
                        DragValue::new(&mut a.bpm)
                            .speed(0.2)
                            .range(0.0..=360.)
                            .suffix(" BPM"),
                    );
                    ui.add(
                        TextEdit::singleline(&mut a.key)
                            .desired_width(50.)
                            .hint_text(tr("调性")),
                    );
                });
            }
        }
        if k == Kind::Pattern {
            ui.add(Slider::new(&mut t.note, 0..=127).text("MIDI"));
        }
        ui.checkbox(&mut t.fx.reverse, tr("反向播放"));
        sep(ui, c);
        section(ui, s, tr("声音"), "equalizer");
        for (value, min, max, label) in [
            (&mut t.fx.gain, 0., 1.5, tr("音量")),
            (&mut t.fx.pan, -1., 1., tr("声像")),
            (&mut t.fx.pitch, -24., 24., tr("移调 st")),
            (&mut t.fx.delay, 0., 1., tr("延迟")),
            (&mut t.fx.reverb, 0., 1., tr("混响")),
            (&mut t.fade_in, 0., 5., tr("淡入 s")),
            (&mut t.fade_out, 0., 5., tr("淡出 s")),
        ] {
            ui.add(Slider::new(value, min..=max).fixed_decimals(2).text(label));
        }
        ui.add(
            Slider::new(&mut t.start, 0.0..=t.end - 0.001)
                .fixed_decimals(3)
                .text(tr("起始")),
        );
        ui.add(
            Slider::new(&mut t.end, t.start + 0.001..=1.)
                .fixed_decimals(3)
                .text(tr("结束")),
        );
        if secondary(ui, c, tr("重置效果")).clicked() {
            t.fx = Default::default();
            t.start = 0.;
            t.end = 1.;
            t.fade_in = 0.;
            t.fade_out = 0.;
        }
        if !t.locked && t.sound() && secondary(ui, c, tr("移除采样")).clicked() {
            t.asset = None;
            if let Some(rhythm) = &mut t.rhythm {
                rhythm.built_in = false;
            }
        }
        if k == Kind::Kit || k == Kind::Pattern {
            if primary(ui, c, tr("试听")).clicked() {
                self.trigger(k, n);
            }
        } else if primary(ui, c, tr("播放工程")).clicked() {
            self.toggle_studio(k);
        }
    }
    fn asset_browser(&mut self, ui: &mut Ui, s: Skin<'_>, k: Kind, n: usize) {
        let c = s.c;
        let count = self.studio.p(k).tracks.len();
        let label = self
            .studio
            .p(k)
            .tracks
            .get(n)
            .map_or(tr("添加新轨"), |t| t.name.as_str());
        let locked = self.studio.p(k).tracks.get(n).is_some_and(|t| t.locked);
        let text = format!("{} · {}", n + 1, label);
        ui.horizontal(|ui| {
            ComboBox::from_id_salt("destination")
                .width(127.)
                .selected_text(text)
                .show_ui(ui, |ui| {
                    ui.set_width(187.);
                    for i in 0..count {
                        let name = format!("{} · {}", i + 1, self.studio.p(k).tracks[i].name);
                        if ui.selectable_label(n == i, name).clicked() {
                            self.studio.selected = i;
                        }
                    }
                    if count < self.studio.p(k).max()
                        && ui.selectable_label(n == count, tr("添加新轨")).clicked()
                    {
                        self.studio.selected = count;
                    }
                });
            if secondary(ui, c, tr("本地文件")).clicked() {
                self.load_file(k, n);
            }
        });
        if locked {
            ui.horizontal(|ui| {
                muted(ui, c, tr("当前轨道已锁定"));
                if ui.link(tr("解锁")).clicked() {
                    self.studio.edit(k).tracks[n].locked = false;
                }
            });
        }
        if k == Kind::Stack {
            ui.horizontal(|ui| {
                ui.selectable_value(&mut self.discover.dock_splice, false, tr("本地曲库"));
                ui.selectable_value(&mut self.discover.dock_splice, true, "Splice");
            });
            if self.discover.dock_splice {
                self.splice_dock(ui, s, locked);
                return;
            }
        }
        field(ui, c, &mut self.studio.search, tr("搜索采样、标签、调性"));
        ui.horizontal(|ui| {
            let cat = self.studio.local_category;
            ComboBox::from_id_salt("local_cat")
                .width(138.)
                .selected_text(if cat == 0 {
                    tr("全部分类")
                } else {
                    category(cat).name
                })
                .show_ui(ui, |ui| {
                    ui.set_width(198.);
                    ui.selectable_value(&mut self.studio.local_category, 0, tr("全部分类"));
                    for cat in CATEGORIES {
                        ui.selectable_value(&mut self.studio.local_category, cat.id, cat.name);
                    }
                });
            ui.checkbox(&mut self.studio.local_loops, "Loop");
        });
        let all = self.data.all.clone();
        let query = self.studio.search.to_lowercase();
        let cat = self.studio.local_category;
        let loops = self.studio.local_loops;
        let cache = ui.id().with("matched");
        type Cached = (String, i64, bool, usize, Arc<Vec<usize>>);
        let old = ui.data(|d| d.get_temp::<Cached>(cache));
        let ptr = Arc::as_ptr(&all) as usize;
        let rows = if let Some((q, ca, l, id, v)) = old
            && q == query
            && ca == cat
            && l == loops
            && id == ptr
        {
            v
        } else {
            let v: Arc<Vec<usize>> = Arc::new(
                all.iter()
                    .enumerate()
                    .filter(|(_, r)| {
                        !r.broken
                            && !r.missing
                            && (cat == 0 || r.category == cat || category(r.category).parent == cat)
                            && (!loops
                                || category(r.category).parent == 104
                                || r.duration >= 1.8 && r.bpm > 0.)
                            && (query.is_empty()
                                || r.name.to_lowercase().contains(&query)
                                || r.tags.to_lowercase().contains(&query)
                                || r.key.to_lowercase() == query)
                    })
                    .map(|(i, _)| i)
                    .collect(),
            );
            ui.data_mut(|d| d.insert_temp(cache, (query, cat, loops, ptr, v.clone())));
            v
        };
        muted(
            ui,
            c,
            format!(
                "{} 个结果 · 点击名称试听，＋ 载入",
                pretty_count(rows.len())
            ),
        );
        if rows.is_empty() {
            if secondary(ui, c, tr("添加采样文件夹")).clicked() {
                self.choose_folder();
            }
            return;
        }
        ui.spacing_mut().item_spacing.y = 1.;
        ScrollArea::vertical()
            .auto_shrink([false, false])
            .id_salt("asset_results")
            .show_rows(ui, 50., rows.len(), |ui, range| {
                for i in range {
                    let Some(row) = all.get(rows[i]).cloned() else {
                        continue;
                    };
                    let (r, _) =
                        ui.allocate_exact_size(vec2(ui.available_width(), 50.), Sense::hover());
                    let p = ui.painter().clone();
                    let playing = self.player.playing
                        && self.player.row.as_ref().is_some_and(|v| v.id == row.id)
                        || self.studio.preview.as_ref().is_some_and(|v| v.id == row.id);
                    let resp = drag_hit(
                        ui,
                        rect(r.left(), r.top(), r.width() - 36., r.height()),
                        ("asset", row.id),
                    );
                    if resp.hovered() || playing {
                        p.rect_filled(
                            r,
                            s.radius.saturating_sub(1),
                            if playing { c.wash() } else { c.raised },
                        );
                    }
                    s.icon(
                        &p,
                        if playing { "pause" } else { "play" },
                        r.left() + 14.,
                        r.center().y,
                        14.,
                        c.accent,
                    );
                    fit(
                        &p,
                        rect(r.left() + 29., r.top() + 4., r.width() - 69., 22.),
                        row.title(),
                        medium(12.5),
                        c.text,
                    );
                    fit(
                        &p,
                        rect(r.left() + 29., r.top() + 24., r.width() - 69., 19.),
                        &format!(
                            "{}  ·  {} BPM  ·  {}",
                            row.category_name(),
                            row.tempo(),
                            row.key
                        ),
                        font(11.),
                        c.muted,
                    );
                    if resp.clicked() {
                        if playing {
                            self.stop_preview();
                            self.stop_sync();
                        } else {
                            self.audition_asset(k, row.clone());
                        }
                    }
                    if resp.drag_started() {
                        self.drag_paths.push(row.file().into());
                        self.drag_internal = true;
                    }
                    if s.tool(
                        ui,
                        ("send", i),
                        rect(r.right() - 34., r.top() + 10., 30., 30.),
                        "plus",
                        false,
                        tr("放入当前轨道"),
                    )
                    .clicked()
                    {
                        self.assign(k, n, Asset::from(row.as_ref()));
                    }
                }
            });
    }
    pub(super) fn audition_asset(&mut self, k: Kind, row: Row) {
        if k == Kind::Stack && self.studio.sync && self.studio.active == Some(k) {
            self.sync_preview(row);
        } else {
            self.play(row, 0.);
        }
    }
    fn export_options(&mut self, ui: &mut Ui, s: Skin<'_>, k: Kind) {
        let c = s.c;
        muted(ui, c, &self.studio.p(k).title);
        if k == Kind::Pattern {
            ui.horizontal_wrapped(|ui| {
                if primary(ui, c, tr("新建 Stack 并同步 BPM")).clicked() {
                    self.pattern_to_stacks(true);
                }
                if secondary(ui, c, tr("叠加到当前 Stacks")).clicked() {
                    self.pattern_to_stacks(false);
                }
                if secondary(ui, c, tr("到鼓垫")).clicked() {
                    self.pattern_to_kit();
                    self.open_float(Kind::Kit);
                }
            });
            muted(
                ui,
                c,
                tr(
                    "新建 Stack 会使用音序器 BPM；叠加到当前 Stacks 会保留力度与摇摆并贴合现有律动。",
                ),
            );
            sep(ui, c);
        }
        if k == Kind::Kit {
            ui.horizontal_wrapped(|ui| {
                if primary(ui, c, tr("新建 Stack 并同步 BPM")).clicked() {
                    self.kit_to_pattern();
                    self.pattern_to_stacks(true);
                }
                if secondary(ui, c, tr("叠加到当前 Stacks")).clicked() {
                    self.kit_to_pattern();
                    self.pattern_to_stacks(false);
                }
            });
            muted(ui, c, tr("把当前鼓组音色与步进节奏导出为 Stacks 叠层。"));
            sep(ui, c);
        }
        for (kind, name, detail) in [
            (
                Export::Mix,
                tr("立体声混音 · WAV"),
                tr("48 kHz / 16 bit，使用主输出及静音、独奏设置"),
            ),
            (
                Export::Stems,
                tr("分轨包 · ZIP"),
                tr("每轨独立 WAV，包含轨道参数与授权说明"),
            ),
            (
                Export::Originals,
                tr("原始采样 · ZIP"),
                tr("仅打包已引用的本地文件"),
            ),
            (
                Export::Recipe,
                tr("工程配方 · JSON"),
                tr("保存编排和参数，不内嵌音频"),
            ),
            (
                Export::Midi,
                tr("节奏 · MIDI"),
                tr("按音符、力度和摇摆导出"),
            ),
        ] {
            if k == Kind::Kit && kind == Export::Mix || kind == Export::Midi && k != Kind::Pattern {
                continue;
            }
            if primary(ui, c, name).clicked() {
                self.studio_export(k, kind);
            }
            muted(ui, c, detail);
            sep(ui, c);
        }
    }
    fn project_list(&mut self, ui: &mut Ui, s: Skin<'_>, k: Kind) {
        let c = s.c;
        field(ui, c, &mut self.studio.edit(k).title, tr("工程名称"));
        ui.horizontal_wrapped(|ui| {
            if primary(ui, c, tr("保存")).clicked() {
                self.save_project(k, false);
            }
            if secondary(ui, c, tr("另存为新工程")).clicked() {
                self.save_project(k, true);
            }
            if secondary(ui, c, tr("新建")).clicked() {
                self.stop_studio(true);
                let d = self.studio.get(k);
                d.p = Project::new(k);
                d.pos = 0.;
                self.studio.drawer = Drawer::None;
                self.studio.drawer_for = None;
            }
        });
        ui.horizontal_wrapped(|ui| {
            if secondary(ui, c, tr("从文件导入…")).clicked()
                && let Some(path) = offscreen::FileDialog::new()
                    .add_filter("JSON", &["json"])
                    .pick_file()
            {
                self.assign_path(k, 0, path);
            }
            if k == Kind::Pattern
                && secondary(ui, c, tr("导入 MIDI"))
                    .on_hover_text(tr("取前四小节，量化到十六分音符，最多十轨"))
                    .clicked()
                && let Some(path) = offscreen::FileDialog::new()
                    .add_filter("MIDI", &["mid", "midi"])
                    .pick_file()
            {
                self.assign_path(k, 0, path);
            }
            if secondary(ui, c, tr("导出配方到文件…")).clicked() {
                self.studio_export(k, Export::Recipe);
            }
        });
        sep(ui, c);
        section(ui, s, tr("已保存的工程"), "folder");
        let projects = self.studio.projects.clone();
        if projects.is_empty() {
            muted(ui, c, tr("使用 Ctrl / Cmd + S 保存当前工程"));
        }
        for (id, title, kind) in projects {
            ui.push_id(id, |ui| {
                let (r, _) =
                    ui.allocate_exact_size(vec2(ui.available_width(), 43.), Sense::hover());
                let p = ui.painter().clone();
                let active = id == self.studio.p(k).id;
                frame(
                    &p,
                    r,
                    s.radius,
                    if active { c.wash() } else { c.raised },
                    c.border,
                );
                if self.studio.rename_id == id {
                    let resp = ui.put(
                        rect(r.left() + 8., r.top() + 5., r.width() - 92., 30.),
                        TextEdit::singleline(&mut self.studio.rename_text)
                            .desired_width(r.width() - 96.),
                    );
                    let enter = resp.lost_focus() && ui.input(|i| i.key_pressed(Key::Enter));
                    if ui
                        .put(
                            rect(r.right() - 78., r.top() + 8., 36., 26.),
                            Button::new(RichText::new(tr("确定")).size(11.5)),
                        )
                        .clicked()
                        || enter
                    {
                        let name = self.studio.rename_text.trim().to_owned();
                        if !name.is_empty() {
                            self.rename_saved_project(id, name);
                        }
                        self.studio.rename_id = 0;
                    }
                    return;
                }
                fit(
                    &p,
                    rect(r.left() + 10., r.top() + 2., r.width() - 112., 23.),
                    &title,
                    medium(13.),
                    c.text,
                );
                left(&p, r.left() + 10., r.top() + 31., &kind, 10.5, c.muted);
                if hit(
                    ui,
                    rect(r.left(), r.top(), r.width() - 108., r.height()),
                    "load",
                )
                .on_hover_text(tr("载入此工程"))
                .clicked()
                {
                    self.backend.job(move |db| {
                        Ok(Reply::Studio(Box::new(StudioEvent::Loaded(
                            Project::read(&db.db, id)?,
                            0,
                        ))))
                    });
                }
                if s.tool(
                    ui,
                    "rename",
                    rect(r.right() - 98., r.top() + 7., 26., 28.),
                    "more",
                    false,
                    tr("重命名"),
                )
                .on_hover_text(tr("重命名"))
                .clicked()
                {
                    self.studio.rename_id = id;
                    self.studio.rename_text = title.clone();
                }
                if s.tool(
                    ui,
                    "copy",
                    rect(r.right() - 68., r.top() + 7., 26., 28.),
                    "stack",
                    false,
                    tr("创建副本"),
                )
                .on_hover_text(tr("创建副本"))
                .clicked()
                {
                    self.duplicate_saved_project(id);
                }
                if s.tool(
                    ui,
                    "dispose",
                    rect(r.right() - 38., r.top() + 6., 30., 30.),
                    "trash",
                    false,
                    tr("删除保存的版本"),
                )
                .clicked()
                {
                    self.studio.request_delete = id;
                }
                if self.studio.request_delete == id {
                    ui.horizontal(|ui| {
                        if ui
                            .button(RichText::new(tr("确认删除")).color(c.red))
                            .clicked()
                        {
                            self.backend.job(move |db| {
                                db.db.execute("DELETE FROM projects WHERE id=?", [id])?;
                                Ok(Reply::Studio(Box::new(StudioEvent::History(
                                    Project::list(&db.db)?,
                                ))))
                            });
                            if active {
                                self.studio.edit(k).id = 0;
                            }
                            self.studio.request_delete = 0;
                        }
                        if ui.button(tr("取消")).clicked() {
                            self.studio.request_delete = 0;
                        }
                    });
                }
            });
        }
    }
    fn templates(&mut self, ui: &mut Ui, s: Skin<'_>, k: Kind) {
        let c = s.c;
        muted(
            ui,
            c,
            tr("根据本地采样名、标签、BPM 与调性匹配，保留锁定轨。"),
        );
        ui.add(
            TextEdit::multiline(&mut self.studio.edit(k).prompt)
                .desired_rows(3)
                .desired_width(f32::INFINITY)
                .hint_text(tr("例如，温暖的贝斯和轻柔的鼓")),
        );
        if primary(ui, c, tr("匹配六层")).clicked() {
            self.suggest(k, None, 6);
        }
        sep(ui, c);
        section(ui, s, tr("模板"), "sparkles");
        for (title, bpm, key, prompt) in [
            (tr("轻柔低保真"), 86., "Dm", "lofi soft warm jazz"),
            (tr("旋律浩室"), 122., "Am", "house melodic synth"),
            (tr("氛围电子"), 96., "Em", "ambient texture pad"),
            (tr("律动贝斯"), 110., "Fm", "bass funk groove"),
            (tr("极简打击"), 128., "Cm", "dry drum perc minimal"),
        ] {
            if secondary(ui, c, &format!("{title}   ·   {bpm} BPM   ·   {key}")).clicked() {
                let d = self.studio.get(k);
                d.p.prompt = prompt.into();
                d.p.bpm = bpm;
                d.p.key = key.into();
                self.suggest(k, None, 6);
            }
        }
    }
    pub(super) fn sync_preview(&mut self, row: Row) {
        let mut p = self.studio.p(Kind::Stack).clone();
        p.tracks.clear();
        let mut t = samplerhub::studio::Track::new(Kind::Stack, 3);
        t.asset = Some(Asset::from(row.as_ref()));
        p.tracks.push(t);
        self.studio.preview_id += 1;
        let id = self.studio.preview_id;
        self.stop_preview();
        self.backend.mail.background(move || {
            let render = samplerhub::studio::Renderer::default().render(&p)?;
            anyhow::ensure!(render.errors.is_empty(), "{}", render.errors.join(" · "));
            Ok(Reply::Studio(Box::new(StudioEvent::Synced(
                id, row, render.mix,
            ))))
        });
    }
}
impl Hub {
    pub(super) fn record_panel(&mut self, ui: &mut Ui, s: Skin<'_>, k: Kind) {
        use samplerhub::{audio::RATE, recording};
        let c = s.c;
        section(ui, s, tr("音频输入"), "mic");
        if let Some(control) = &self.studio.rec {
            let (progress, peak) = control.status();
            ui.label(
                RichText::new(format!(
                    "●  剩余  {:.1} s",
                    self.studio.capture_secs * (1. - progress)
                ))
                .color(c.red),
            );
            ui.add(ProgressBar::new(progress).fill(c.red));
            ui.add(
                ProgressBar::new(peak.sqrt().clamp(0., 1.))
                    .fill(c.green)
                    .text(tr("输入电平")),
            );
            ui.horizontal(|ui| {
                if primary(ui, c, tr("提前结束并保留")).clicked() {
                    control.finish();
                }
                if secondary(ui, c, tr("取消")).clicked() {
                    control.cancel();
                }
            });
            return;
        }
        ComboBox::from_id_salt("mic")
            .width(ui.available_width() - 6.)
            .selected_text(if self.studio.mic.is_empty() {
                tr("系统默认输入")
            } else {
                &self.studio.mic
            })
            .show_ui(ui, |ui| {
                ui.set_width(170.);
                ui.selectable_value(&mut self.studio.mic, String::new(), tr("系统默认输入"));
                for name in recording::devices() {
                    ui.selectable_value(&mut self.studio.mic, name.clone(), name);
                }
            });
        if k == Kind::Stack {
            ui.horizontal(|ui| {
                for bars in [1u8, 2, 4, 8] {
                    ui.selectable_value(&mut self.studio.bars, bars, format!("{bars} 小节"));
                }
            });
        }
        let bpm = self.studio.p(k).bpm;
        let frames = if k == Kind::Scene {
            self.studio.p(k).len_frames()
        } else {
            self.studio.p(k).step_frame(self.studio.bars as usize * 16)
        };
        let secs = frames as f32 / RATE as f32;
        muted(ui, c, format!("{secs:.2} 秒   ·   48 kHz   ·   WAV"));
        muted(
            ui,
            c,
            tr("点击开始后才会打开麦克风。到时自动结束，录音只保存在本机。"),
        );
        sep(ui, c);
        if self.studio.p(k).tracks.len() >= self.studio.p(k).max() {
            muted(ui, c, tr("请先腾出一个轨道。"));
            return;
        }
        if ui
            .add(
                Button::new(RichText::new(tr("●   开始录音")).color(Color32::WHITE))
                    .fill(c.red)
                    .min_size(vec2(119., 33.)),
            )
            .clicked()
        {
            if offscreen::active() {
                return;
            }
            let control = Arc::new(recording::Control::default());
            self.studio.rec = Some(control.clone());
            self.studio.capture_secs = secs;
            let mic = self.studio.mic.clone();
            let path = self
                .launch
                .profile
                .join("Recordings")
                .join(format!("Take-{}.wav", samplerhub::store::now()));
            self.backend.mail.background(move || {
                let result = (|| -> anyhow::Result<Option<Asset>> {
                    let Some(clip) = recording::take(&mic, frames, control)? else {
                        return Ok(None);
                    };
                    clip.save(&path)?;
                    let mut a = Asset::file(&path);
                    a.bpm = bpm;
                    a.origin = tr("录音").into();
                    Ok(Some(a))
                })()
                .map_err(|e| format!("录音失败 · {e:#}"));
                Ok(Reply::Studio(Box::new(StudioEvent::Recording(k, result))))
            });
        }
    }
}

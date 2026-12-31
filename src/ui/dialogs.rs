use super::*;
use samplerhub::prefs::Layout;
/// Cache the list only while its immutable catalog and filter stay the same.
/// Weak ownership lets old catalog generations drop even while the modal is closed.
#[derive(Default)]
pub(super) struct SeedPicker {
    catalog: std::sync::Weak<Vec<Row>>,
    query: String,
    pub(super) indices: Vec<usize>,
    pub(super) selected: Option<usize>,
}
impl SeedPicker {
    fn update(&mut self, rows: &Arc<Vec<Row>>, input: &str) -> bool {
        let current = Arc::downgrade(rows);
        let changed = !current.ptr_eq(&self.catalog);
        if changed {
            self.selected = None;
            self.catalog = current;
        }
        if !changed && self.query == input {
            return false;
        }
        self.query.clear();
        self.query.push_str(input);
        let key = input.trim().to_lowercase();
        self.indices.clear();
        self.indices
            .extend(rows.iter().enumerate().filter_map(|(i, r)| {
                (!r.midi && !r.missing && !r.broken && r.matches_text(&key)).then_some(i)
            }));
        true
    }
}
impl Dialog {
    fn title(self) -> (&'static str, &'static str) {
        match self {
            Self::Filters => ("sliders", "library.filter"),
            Self::NewList => ("list", "sidebar.newPlaylist"),
            Self::NewSmart => ("sparkles", "sidebar.newSmartFolder"),
            Self::Rename => ("tag", "sidebar.rename"),
            Self::Tags => ("tag", "library.batch.addTag"),
            Self::Settings => ("gearshape", "toolbar.settings"),
            Self::Help => ("question", tr("快捷键")),
            Self::Docs => ("book", tr("SamplerHub 使用指南")),
            Self::Layout => ("layout", tr("布局定制")),
            Self::Stats => ("equalizer", tr("曲库统计")),
            Self::Similar => ("waveform", "similar.title"),
            Self::Remove => ("trash", tr("从曲库移除")),
            Self::History => ("clock", "library.searchHistory"),
            Self::Playback => ("speaker", tr("播放与移调")),
            Self::Tools => ("grid", tr("曲库工具")),
            Self::None => ("", ""),
        }
    }
}
impl Hub {
    pub(super) fn dialogs(&mut self, ctx: &Context, s: Skin<'_>) {
        let dlg = self.dialog;
        if dlg == Dialog::None {
            return;
        }
        let c = s.c;
        let lang = self.lang;
        let top = ctx.content_rect();
        let (width, max_h): (f32, f32) = match dlg {
            Dialog::Settings => (920., 760.),
            Dialog::Stats => (680., 668.),
            Dialog::Tools => (760., 650.),
            Dialog::Help | Dialog::Docs => (620., 592.),
            Dialog::Filters => (520., 608.),
            Dialog::Similar => (546., 580.),
            Dialog::Layout => (460., 500.),
            Dialog::Playback => (480., 540.),
            _ => (414., 475.),
        };
        let w = width.min(top.width() - 58.);
        let h = max_h.min(top.height() - 64.);
        let frame = Frame::NONE
            .fill(c.bg)
            .corner_radius(15)
            .inner_margin(Margin::same(0))
            .stroke(Stroke::new(0.8_f32, c.border))
            .shadow(epaint::Shadow {
                offset: [0, 12],
                blur: 44,
                spread: 2,
                color: Color32::from_black_alpha(64),
            });
        let modal = Modal::new(Id::new(("dialog", dlg as u8)))
            .frame(frame)
            .backdrop_color(if dlg == Dialog::Layout {
                Color32::from_black_alpha(12)
            } else {
                Color32::from_black_alpha(64)
            })
            .show(ctx, |ui| {
                ui.set_width(w);
                let (icon, caption) = dlg.title();
                let (head, _) = ui.allocate_exact_size(
                    vec2(w, if dlg == Dialog::Settings { 72. } else { 58. }),
                    Sense::hover(),
                );
                let p = ui.painter();
                let y = head.center().y;
                let badge = centered(pos2(head.left() + 34., y), 28., 28.);
                p.rect_filled(
                    badge,
                    8,
                    if dlg == Dialog::Remove {
                        c.red
                    } else {
                        c.accent
                    },
                );
                s.icons.draw(p, icon, badge.center(), 16., Color32::WHITE);
                let label_y = if dlg == Dialog::Settings { y - 9. } else { y };
                txt(
                    p,
                    pos2(head.left() + 59., label_y),
                    Align2::LEFT_CENTER,
                    lang.t(caption),
                    strong(15.),
                    c.text,
                );
                if dlg == Dialog::Settings {
                    left(
                        p,
                        head.left() + 59.,
                        y + 11.,
                        tr("外观、音频与工作流程 · 更改会自动保存"),
                        12.,
                        c.muted,
                    );
                }
                if s.tool(
                    ui,
                    "dismiss",
                    centered(pos2(head.right() - 34., y), 28., 28.),
                    "xmark",
                    false,
                    tr("关闭"),
                )
                .clicked()
                {
                    self.dialog = Dialog::None;
                }
                hline(p, head.left(), head.right(), head.bottom() - 0.5, c.border);
                if dlg == Dialog::Settings {
                    self.settings(ui, s, w, h - head.height() - 7.);
                    return;
                }
                Frame::NONE
                    .inner_margin(Margin::symmetric(20, 12))
                    .show(ui, |ui| {
                        ui.set_width(w - 40.);
                        ScrollArea::vertical()
                            .id_salt(("dlg", dlg as u8))
                            .max_height((h - head.height() - 45.).max(175.))
                            .auto_shrink([false, true])
                            .show(ui, |ui| {
                                ui.spacing_mut().item_spacing.y = 9.;
                                match dlg {
                                    Dialog::Filters => self.filter_panel(ui, s),
                                    Dialog::NewList
                                    | Dialog::NewSmart
                                    | Dialog::Rename
                                    | Dialog::Tags
                                    | Dialog::Remove => self.entry(ui, s, dlg),
                                    Dialog::Layout => self.layout(ui, s),
                                    Dialog::Playback => self.playback_options(ui, s),
                                    Dialog::Similar => self.similar_dialog(ui, s),
                                    Dialog::History => self.history(ui, s),
                                    Dialog::Stats => self.stats(ui, s),
                                    Dialog::Tools => self.tools(ui, s),
                                    Dialog::Help | Dialog::Docs => {
                                        self.help(ui, s, dlg == Dialog::Help)
                                    }
                                    _ => {}
                                }
                                ui.add_space(12.);
                            });
                        ui.add_space(5.);
                    });
            });
        if modal.should_close() && self.dialog == dlg {
            self.dialog = Dialog::None;
        }
    }
    fn entry(&mut self, ui: &mut Ui, s: Skin<'_>, dlg: Dialog) {
        let c = s.c;
        let ids: Vec<_> = self
            .data
            .rows
            .iter()
            .filter(|r| self.selected.contains(&r.id))
            .map(|r| r.id)
            .collect();
        let mut submit = false;
        if dlg == Dialog::Remove {
            ui.label(format!("将 {} 项从曲库移除，保留磁盘原文件。", ids.len()));
            muted(ui, c, tr("可以用撤销快捷键恢复。"));
        } else {
            let hint = if dlg == Dialog::Tags {
                tr("标签名称")
            } else {
                tr("名称")
            };
            let response = field(ui, c, &mut self.input, hint);
            if !ui.ctx().wants_keyboard_input() {
                response.request_focus();
            }
            submit = response.lost_focus() && ui.input(|i| i.key_pressed(Key::Enter));
            if dlg == Dialog::NewSmart {
                muted(
                    ui,
                    c,
                    format!(
                        "保存当前搜索和筛选条件。现在匹配 {} 项。",
                        pretty_count(self.data.rows.len())
                    ),
                );
            } else if dlg == Dialog::NewList && !ids.is_empty() {
                muted(ui, c, format!("会同时加入已选择的 {} 项。", ids.len()));
            } else if dlg == Dialog::Tags {
                ui.horizontal_wrapped(|ui| {
                    for t in self.data.info.tags.keys().take(40) {
                        if ui.selectable_label(t == &self.input, t).clicked() {
                            self.input = t.clone();
                        }
                    }
                });
            }
        }
        sep(ui, c);
        ui.with_layout(egui::Layout::right_to_left(Align::Center), |ui| {
            let ok = dlg == Dialog::Remove || !self.input.trim().is_empty();
            let colour = if dlg == Dialog::Remove {
                Palette { accent: c.red, ..c }
            } else {
                c
            };
            let text = match dlg {
                Dialog::Remove => tr("确认移除"),
                Dialog::Tags => tr("添加"),
                Dialog::Rename => tr("保存"),
                _ => tr("创建"),
            };
            let response = ui.add_enabled_ui(ok, |ui| primary(ui, colour, text)).inner;
            if ok && (submit || response.clicked()) {
                let name = self.input.trim().to_string();
                match dlg {
                    Dialog::NewList => {
                        self.backend.job(move |store| {
                            store.apply(Operation::Create(name, None))?;
                            let id = store.db.last_insert_rowid();
                            if !ids.is_empty() {
                                store.apply(Operation::Edit(ids, Edit::AddTo(id)))?;
                            }
                            Ok(Reply::Refresh)
                        });
                        self.list_scroll = f32::MAX;
                    }
                    Dialog::NewSmart => self
                        .backend
                        .edit(Operation::Create(name, Some(self.filter.clone()))),
                    Dialog::Rename => self.backend.edit(Operation::Rename(self.list_id, name)),
                    Dialog::Tags => self
                        .backend
                        .edit(Operation::Edit(ids, Edit::Tag(name, true))),
                    Dialog::Remove => {
                        self.undo.push(ids.clone());
                        self.redo.clear();
                        self.backend.edit(Operation::Edit(ids, Edit::Remove));
                        self.selected.clear();
                        self.focus = None;
                        self.detail = None;
                    }
                    _ => {}
                }
                self.dialog = Dialog::None;
            }
            if secondary(ui, c, tr("取消")).clicked() {
                self.dialog = Dialog::None;
            }
        });
    }
    fn history(&mut self, ui: &mut Ui, s: Skin<'_>) {
        if self.prefs.history.is_empty() {
            muted(ui, s.c, tr("在搜索栏按回车保存搜索。"));
        }
        for term in self.prefs.history.clone() {
            if ui
                .selectable_label(self.filter.text == term, &term)
                .clicked()
            {
                self.filter.text = term;
                self.dialog = Dialog::None;
                self.refresh(true);
            }
        }
        if !self.prefs.history.is_empty() && secondary(ui, s.c, tr("清空搜索历史")).clicked()
        {
            self.prefs.history.clear();
        }
    }
    fn filter_panel(&mut self, ui: &mut Ui, s: Skin<'_>) {
        let c = s.c;
        let mut f = self.filter.clone();
        let old = f.clone();
        section(ui, s, tr("速度与调性"), "equalizer");
        ui.horizontal_wrapped(|ui| {
            ui.label("BPM");
            ui.add(
                DragValue::new(&mut f.bpm_min)
                    .range(0..=400)
                    .prefix(tr("从 ")),
            );
            ui.label("–");
            ui.add(
                DragValue::new(&mut f.bpm_max)
                    .range(0..=400)
                    .prefix(tr("到 ")),
            );
            ui.separator();
            ui.label("KEY");
            ComboBox::from_id_salt("filterkey")
                .width(75.)
                .selected_text(if f.key.is_empty() {
                    tr("全部")
                } else {
                    &f.key
                })
                .show_ui(ui, |ui| {
                    ui.selectable_value(&mut f.key, String::new(), tr("全部"));
                    for key in samplerhub::catalog::NOTES {
                        for suffix in ["", "m"] {
                            let v = format!("{key}{suffix}");
                            ui.selectable_value(&mut f.key, v.clone(), v);
                        }
                    }
                });
            ui.checkbox(&mut f.exact_key, tr("精确"));
        });
        section(ui, s, tr("音频属性"), "waveform");
        ui.horizontal_wrapped(|ui| {
            ui.label(tr("时长"));
            ui.add(
                DragValue::new(&mut f.duration_min)
                    .range(0.0..=36000.)
                    .speed(0.1)
                    .suffix(" s"),
            );
            ui.label("–");
            ui.add(
                DragValue::new(&mut f.duration_max)
                    .range(0.0..=36000.)
                    .speed(0.1)
                    .suffix(" s"),
            );
            muted(ui, c, tr("0 表示不限"));
        });
        ui.horizontal_wrapped(|ui| {
            ComboBox::from_id_salt("samplerate")
                .selected_text(if f.rate == 0 {
                    tr("采样率").into()
                } else {
                    format!("{} Hz", f.rate)
                })
                .show_ui(ui, |ui| {
                    ui.selectable_value(&mut f.rate, 0, tr("全部"));
                    for hz in [
                        8000, 16000, 22050, 24000, 32000, 44100, 48000, 88200, 96000, 176400,
                        192000,
                    ] {
                        ui.selectable_value(&mut f.rate, hz, format!("{hz} Hz"));
                    }
                });
            ComboBox::from_id_salt("channels")
                .selected_text(match f.channels {
                    1 => tr("单声道"),
                    2 => tr("立体声"),
                    _ => tr("全部声道"),
                })
                .show_ui(ui, |ui| {
                    for (n, name) in [(0, tr("全部")), (1, tr("单声道")), (2, tr("立体声"))]
                    {
                        ui.selectable_value(&mut f.channels, n, name);
                    }
                });
            ComboBox::from_id_salt("format")
                .selected_text(if f.extension.is_empty() {
                    tr("全部格式")
                } else {
                    &f.extension
                })
                .show_ui(ui, |ui| {
                    ui.selectable_value(&mut f.extension, String::new(), tr("全部格式"));
                    for k in self.data.info.formats.keys() {
                        ui.selectable_value(&mut f.extension, k.clone(), k);
                    }
                });
        });
        section(ui, s, tr("标签与状态"), "tag");
        ui.horizontal_wrapped(|ui| {
            ComboBox::from_id_salt("tagfilter")
                .selected_text(if f.tag.is_empty() {
                    tr("全部标签")
                } else {
                    &f.tag
                })
                .show_ui(ui, |ui| {
                    ui.selectable_value(&mut f.tag, String::new(), tr("全部标签"));
                    for k in self.data.info.tags.keys() {
                        ui.selectable_value(&mut f.tag, k.clone(), k);
                    }
                });
            ui.add(Slider::new(&mut f.rating, 0..=5).text(tr("最低评分")));
        });
        ui.horizontal_wrapped(|ui| {
            ui.checkbox(&mut f.favorite, tr("仅收藏"));
            ui.checkbox(&mut f.auto, tr("自动分类"));
            ui.checkbox(&mut f.duplicate, tr("重复文件"));
            ui.checkbox(&mut f.broken, tr("解码异常"));
            ui.checkbox(&mut f.missing, tr("路径缺失"));
        });
        section(ui, s, tr("排序"), "list");
        ui.horizontal_wrapped(|ui| {
            for (order, label) in [
                (Sort::Name, tr("名称")),
                (Sort::Created, tr("添加时间")),
                (Sort::Plays, tr("播放次数")),
                (Sort::Rate, tr("采样率")),
                (Sort::Size, tr("文件大小")),
                (Sort::Rating, tr("评分")),
                (Sort::Played, tr("最近使用")),
            ] {
                ui.selectable_value(&mut f.sort, order, label);
            }
            ui.checkbox(&mut f.desc, tr("降序"));
        });
        sep(ui, c);
        ui.horizontal_wrapped(|ui| {
            if secondary(ui, c, tr("清除筛选")).clicked() {
                f.clear_facets();
                f.favorite = self.page == Page::Favorites;
            }
            if secondary(ui, c, tr("保存为智能文件夹")).clicked() {
                self.open(Dialog::NewSmart);
            }
            ui.with_layout(egui::Layout::right_to_left(Align::Center), |ui| {
                if primary(
                    ui,
                    c,
                    &format!("查看 {} 项", pretty_count(self.data.rows.len())),
                )
                .clicked()
                {
                    self.dialog = Dialog::None;
                }
            });
        });
        if f != old {
            self.filter = f;
            self.similar = None;
            self.refresh(true);
        }
    }
    fn layout(&mut self, ui: &mut Ui, s: Skin<'_>) {
        let c = s.c;
        let layout = &mut self.prefs.layout;
        self.layout_backup.get_or_insert_with(|| layout.clone());
        ui.horizontal_wrapped(|ui| {
            for (n, side, detail, row, radius, scale) in [
                (tr("紧凑"), 214., 275., 41., 6, 0.9),
                (tr("默认"), 256., 320., 50., 8, 1.),
                (tr("舒展"), 278., 358., 60., 11, 1.05),
                (tr("大字"), 285., 360., 62., 12, 1.2),
            ] {
                if secondary(ui, c, n).clicked() {
                    *layout = Layout {
                        sidebar: side,
                        detail,
                        row,
                        radius,
                        scale,
                        ..Default::default()
                    };
                }
            }
        });
        sep(ui, c);
        ui.spacing_mut().slider_width = 210.;
        let mut percent = (layout.scale * 100.).round() as i32;
        if ui
            .add(
                Slider::new(&mut percent, 80..=125)
                    .suffix("%")
                    .text(tr("界面缩放")),
            )
            .changed()
        {
            layout.scale = percent as f32 / 100.;
        }
        ui.add(
            Slider::new(&mut layout.sidebar, 190.0..=360.)
                .integer()
                .text(tr("侧栏宽度")),
        );
        ui.add(
            Slider::new(&mut layout.detail, 265.0..=480.)
                .integer()
                .text(tr("详情宽度")),
        );
        ui.add(
            Slider::new(&mut layout.row, 40.0..=80.)
                .integer()
                .text(tr("列表行高")),
        );
        ui.add(Slider::new(&mut layout.radius, 0..=16).text(tr("圆角")));
        toggle(ui, c, &mut layout.show_sidebar, tr("显示侧栏"));
        toggle(ui, c, &mut layout.show_player, tr("底部播放栏"));
        sep(ui, c);
        ui.horizontal(|ui| {
            if secondary(ui, c, tr("撤销本次调整")).clicked() {
                *layout = self.layout_backup.clone().unwrap_or_default();
            }
            ui.with_layout(egui::Layout::right_to_left(Align::Center), |ui| {
                if primary(ui, c, tr("完成")).clicked() {
                    self.dialog = Dialog::None;
                }
            });
        });
    }
    fn playback_options(&mut self, ui: &mut Ui, s: Skin<'_>) {
        let c = s.c;
        let row = self.player.row.clone().or_else(|| self.current());
        if let Some(r) = &row {
            ui.label(RichText::new(&r.name).font(medium(14.)));
        } else {
            muted(ui, c, tr("请先选择采样"));
        }
        ui.spacing_mut().slider_width = 228.;
        ui.add(
            Slider::new(&mut self.prefs.preview_speed, 0.25..=3.)
                .step_by(0.05)
                .suffix("×")
                .text(tr("播放速度")),
        );
        ui.add(
            Slider::new(&mut self.prefs.preview_pitch, -24.0..=24.)
                .step_by(1.)
                .suffix(" st")
                .text(tr("移调")),
        );
        ui.horizontal(|ui| {
            if secondary(ui, c, tr("恢复原速与音高")).clicked() {
                self.prefs.preview_pitch = 0.;
                self.prefs.preview_speed = 1.;
            }
            if primary(
                ui,
                c,
                if self.player.playing {
                    tr("暂停")
                } else {
                    tr("试听")
                },
            )
            .clicked()
            {
                self.toggle_play();
            }
        });
        sep(ui, c);
        toggle(ui, c, &mut self.prefs.looping, tr("整曲循环"));
        let pos = self.player.progress;
        ui.horizontal_wrapped(|ui| {
            if secondary(
                ui,
                c,
                &format!(
                    "A  {}",
                    self.player
                        .ab
                        .0
                        .map(|v| format!("{:.1}%", v * 100.))
                        .unwrap_or(tr("设置起点").into())
                ),
            )
            .clicked()
            {
                self.player.ab = (Some(pos), None);
            }
            if secondary(
                ui,
                c,
                &format!(
                    "B  {}",
                    self.player
                        .ab
                        .1
                        .map(|v| format!("{:.1}%", v * 100.))
                        .unwrap_or(tr("设置终点").into())
                ),
            )
            .clicked()
                && pos > self.player.ab.0.unwrap_or(0.)
            {
                self.player.ab = (Some(self.player.ab.0.unwrap_or(0.)), Some(pos));
            }
            if secondary(ui, c, tr("清除")).clicked() {
                self.player.ab = (None, None);
            }
        });
        let mut from = self.player.ab.0.unwrap_or(0.);
        let mut to = self.player.ab.1.unwrap_or(1.);
        if ui
            .add(Slider::new(&mut from, 0.0..=to - 0.001).text("A"))
            .changed()
            | ui.add(Slider::new(&mut to, from + 0.001..=1.).text("B"))
                .changed()
        {
            self.player.ab = (Some(from), Some(to));
            self.seek(from);
        }
        if let Some(r) = row {
            sep(ui, c);
            if primary(ui, c, tr("导出处理后的 WAV")).clicked()
                && let Some(path) = offscreen::FileDialog::new()
                    .set_file_name(format!("{}_edit.wav", r.title()))
                    .save_file()
            {
                let speed = self.prefs.preview_speed;
                let pitch = self.prefs.preview_pitch;
                self.backend.mail.background(move || {
                    let out = samplerhub::audio::Clip::load(r.file())?
                        .trim(from, to)?
                        .at_rate(48000)?
                        .tempo_pitch(speed, pitch)?;
                    out.save(&path)?;
                    Ok(Reply::Notice(format!("已导出 {}", path.display())))
                });
            }
        }
    }
}
impl Hub {
    fn similar_dialog(&mut self, ui: &mut Ui, s: Skin<'_>) {
        let c = s.c;
        let lang = self.lang;
        let rows = self.data.all.clone();
        let reset = self.seed_picker.update(&rows, &self.input);
        let choice = self
            .seed_picker
            .selected
            .and_then(|idx| rows.get(idx))
            .cloned()
            .or_else(|| {
                self.current()
                    .filter(|r| !r.midi && !r.missing && !r.broken)
            });
        let selected = choice.as_ref().map(|r| r.id);
        if let Some(row) = choice {
            let wf = self.wave(row.id).unwrap_or_default();
            let (r, _) = ui.allocate_exact_size(vec2(ui.available_width(), 102.), Sense::hover());
            frame(ui.painter(), r, 11, c.surface, c.border);
            fit(
                ui.painter(),
                rect(r.left() + 13., r.top() + 7., r.width() - 26., 25.),
                row.title(),
                strong(14.),
                c.text,
            );
            wave(
                ui.painter(),
                rect(r.left() + 13., r.top() + 40., r.width() - 26., 46.),
                &wf,
                0.,
                None,
                c,
            );
            ui.horizontal_wrapped(|ui| {
                if primary(ui, c, tr("按音色检索")).clicked() {
                    self.show_matches(Seed::Library(row.id, "audio"));
                }
                if secondary(ui, c, tr("CLAP 向量"))
                    .on_hover_text(tr("使用已导入的 CLAP 音频向量"))
                    .clicked()
                {
                    self.show_matches(Seed::Library(row.id, "clap"));
                }
                if secondary(ui, c, tr("文本向量"))
                    .on_hover_text(tr("使用已导入的文字嵌入"))
                    .clicked()
                {
                    self.show_matches(Seed::Library(row.id, "text"));
                }
            });
        }
        sep(ui, c);
        ui.horizontal(|ui| {
            if secondary(ui, c, tr("选择外部音频")).clicked()
                && let Some(path) = offscreen::FileDialog::new()
                    .add_filter(
                        tr("音频"),
                        &[
                            "wav", "flac", "aif", "aiff", "mp3", "ogg", "opus", "m4a", "aac", "wma",
                        ],
                    )
                    .pick_file()
            {
                self.external_similar(path);
            }
            if let Some(control) = self.sound_input.clone() {
                if self.matching_file {
                    ui.spinner();
                    ui.label(tr("正在处理音频"));
                } else {
                    let (progress, peak) = control.status();
                    if secondary(ui, c, lang.t("similar.recordStop")).clicked() {
                        control.finish();
                    }
                    ui.add(
                        ProgressBar::new(progress)
                            .desired_width(88.)
                            .fill(if peak > 0.92 { c.red } else { c.green })
                            .text(format!("{:.1} s", 5. * progress)),
                    );
                }
                if ui.link(tr("取消")).clicked() {
                    control.cancel();
                    self.sound_input = None;
                }
                ui.ctx().request_repaint_after(Duration::from_millis(33));
            } else if ui
                .add_enabled_ui(!offscreen::active() && self.studio.rec.is_none(), |ui| {
                    secondary(ui, c, lang.t("similar.record")).on_hover_text(
                        if lang.id == "zh-CN" {
                            "仅在本机提取声音特征，录音不会写入磁盘"
                        } else {
                            "Audio stays in memory and is discarded after analysis"
                        },
                    )
                })
                .inner
                .clicked()
            {
                self.capture_seed(None);
            }
        });
        field(ui, c, &mut self.input, lang.t("library.search"));
        let mut list = ScrollArea::vertical()
            .max_height(202.)
            .id_salt("similar_seed");
        let picker = &mut self.seed_picker;
        if picker.update(&rows, &self.input) || reset {
            list = list.vertical_scroll_offset(0.);
        }
        let height = ui.spacing().interact_size.y.max(25.);
        list.show_rows(ui, height, picker.indices.len(), |ui, visible| {
            for &idx in &picker.indices[visible] {
                let row = &rows[idx];
                let option = Button::selectable(selected == Some(row.id), &row.name).truncate();
                if ui
                    .add_sized([ui.available_width(), height], option)
                    .on_hover_text(&row.path)
                    .clicked()
                {
                    picker.selected = Some(idx);
                }
            }
        });
    }
    pub(super) fn show_matches(&mut self, seed: Seed) {
        self.dialog = Dialog::None;
        self.page = Page::Library;
        self.detail = None;
        self.filter = Filter::default();
        self.similar = Some(seed);
        self.refresh(true);
    }
    pub(super) fn external_similar(&mut self, path: PathBuf) {
        self.capture_seed(Some(path));
    }
    /// Decoding and microphone input run away from the database thread. Closing
    /// this modal invalidates the ticket even if a previous decoder is finishing.
    fn capture_seed(&mut self, file: Option<PathBuf>) {
        use samplerhub::{audio::RATE, recording};
        if file.is_none() && (offscreen::active() || self.studio.rec.is_some()) {
            return;
        }
        if let Some(input) = self.sound_input.take() {
            input.cancel()
        }
        if file.is_none() {
            self.stop_preview();
            self.stop_hits();
            self.stop_studio(true);
        }
        let control = Arc::new(recording::Control::default());
        self.matching_file = file.is_some();
        self.sound_input = Some(control.clone());
        self.backend.mail.background(move || {
            let result = std::panic::catch_unwind(|| -> anyhow::Result<_> {
                if let Some(path) = file {
                    let audio = samplerhub::decode::decode_mono(&path, 30.)?;
                    Ok(Some(recording::sound_query(&audio.pcm, audio.rate)?))
                } else if let Some(clip) = recording::take("", 5 * RATE as usize, control.clone())?
                {
                    Ok(Some(recording::sound_query(&clip.mono(), clip.rate)?))
                } else {
                    Ok(None)
                }
            })
            .unwrap_or_else(|_| Err(anyhow::anyhow!("音频分析失败")))
            .map_err(|e| format!("{e:#}"));
            Ok(Reply::Captured(control, result))
        });
    }
    fn stats(&mut self, ui: &mut Ui, s: Skin<'_>) {
        let c = s.c;
        let data = self.data.info.clone();
        let (r, _) = ui.allocate_exact_size(vec2(ui.available_width(), 65.), Sense::hover());
        let step = (r.width() + 8.) / 4.;
        for (i, (key, value)) in [
            (tr("采样总数"), pretty_count(self.data.all.len())),
            (tr("收藏"), pretty_count(data.favorites)),
            (tr("总时长"), duration(data.seconds as f32)),
            (tr("文件大小"), format!("{:.2} GB", data.size as f64 / 1e9)),
        ]
        .into_iter()
        .enumerate()
        {
            metric(
                ui.painter(),
                c,
                rect(r.left() + i as f32 * step, r.top(), step - 8., 65.),
                key,
                &value,
            );
        }
        section(ui, s, tr("BPM 分布"), "waveform");
        chart(
            ui,
            c,
            &data.tempos,
            &[
                "<60", "60", "70", "80", "90", "100", "110", "120", "130", "140", "150", "160+",
            ],
        );
        section(ui, s, tr("调性分布"), "music");
        chart(ui, c, &data.pitches, &samplerhub::catalog::NOTES);
        sep(ui, c);
        ui.horizontal_wrapped(|ui| {
            for (k, n) in &data.formats {
                if secondary(ui, c, &format!("{k}  {n}")).clicked() {
                    self.navigate(Page::Library);
                    self.filter.extension = k.clone();
                    self.refresh(true);
                }
            }
        });
        muted(
            ui,
            c,
            format!(
                "播放 {} 次    ·    {} 个文件夹    ·    {} 个标签",
                data.plays,
                data.folders.len(),
                data.tags.len()
            ),
        );
        if primary(ui, c, tr("检查曲库与导出")).clicked() {
            self.open(Dialog::Tools);
        }
    }
    fn help(&mut self, ui: &mut Ui, s: Skin<'_>, shortcuts: bool) {
        let c = s.c;
        if shortcuts {
            for (key, label) in [
                ("Space", tr("播放或暂停")),
                ("↑  ↓", tr("上一个 / 下一个采样")),
                ("←  →", tr("跳转 5%")),
                ("Enter", tr("试听所选采样")),
                ("I", tr("查看详情")),
                ("F", tr("收藏 / 取消收藏")),
                ("L", tr("整曲循环")),
                ("M", tr("静音")),
                (tr("⌘ / Ctrl + F 或 K"), tr("搜索")),
                ("⌘ / Ctrl + Shift + F", tr("筛选")),
                ("⌘ / Ctrl + Shift + P", tr("影视场景")),
                ("⌘ / Ctrl + ↑ / ↓", tr("调节音量")),
                ("⌘ / Ctrl + ← / →", tr("上 / 下一条")),
                ("⌘ / Ctrl + O", tr("添加文件夹")),
                ("⌘ / Ctrl + Shift + O", tr("在线采样")),
                ("⌘ / Ctrl + T", tr("曲库工具")),
                ("⌘ / Ctrl + A", tr("全选")),
                ("⌘ / Ctrl + Z", tr("撤销移除")),
                ("⌘ / Ctrl + Shift + Z", tr("恢复移除")),
                ("QWE · ASD · ZXC", tr("打击垫触发")),
                ("Esc", tr("收起面板")),
            ] {
                ui.horizontal(|ui| {
                    ui.add_sized(
                        [215., 23.],
                        Label::new(RichText::new(key).font(medium(12.5)).color(c.accent)),
                    );
                    ui.label(label);
                });
            }
        } else {
            for (ico, title, body) in [
                (
                    "folderPlus",
                    tr("开始整理"),
                    tr(
                        "添加音频文件夹，或把音频、MIDI 拖进窗口。右击添加文件夹可以选择单个文件和迁移旧库。扫描时点击顶部进度可停止。",
                    ),
                ),
                (
                    "search",
                    tr("浏览与选择"),
                    tr(
                        "从左侧切换分类或文件夹。搜索栏支持文件名、标签和备注，星光按钮会展开近义词。按回车保存搜索。双击采样查看详情。",
                    ),
                ),
                (
                    "speaker",
                    tr("试听与拖出"),
                    tr(
                        "点击波形定位试听。右击顶部扬声器或底部循环图标，设置独立变速、移调和 A/B 循环。拖动文件名可将原始文件送到 DAW。",
                    ),
                ),
                (
                    "list",
                    tr("整理采样"),
                    tr(
                        "按住 Shift 连选或用 ⌘ / Ctrl 多选，右击可管理收藏、列表或批量标签。智能文件夹会随曲库变化自动更新。",
                    ),
                ),
                (
                    "grid",
                    tr("创作工具"),
                    tr(
                        "在打击垫、音序器和 Stacks 中选择本地采样。锁定满意的轨道，再替换其余素材。导出前可试听混音。",
                    ),
                ),
                (
                    "gearshape",
                    tr("数据与备份"),
                    tr(
                        "点击侧栏底部查看统计。设置中可管理文件夹、数据备份和主题。移除曲库记录会保留磁盘上的文件。",
                    ),
                ),
            ] {
                section(ui, s, title, ico);
                ui.label(
                    RichText::new(body)
                        .color(c.secondary)
                        .line_height(Some(20.)),
                );
                ui.add_space(3.);
            }
        }
    }
}

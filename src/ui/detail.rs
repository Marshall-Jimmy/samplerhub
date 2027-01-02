use super::actions::reveal;
use super::*;
fn radar(ui: &mut Ui, c: Palette, data: &[f32]) {
    if data.len() < 12 {
        return;
    }
    let labels = [
        tr("明亮度"),
        tr("高频"),
        tr("噪声感"),
        tr("能量"),
        tr("低频"),
        tr("中频"),
    ];
    let values = [
        data[0] * 2.6,
        data[11] * 3.,
        data[2] * 2.,
        data[5] * 4.,
        data[7] * 2.,
        data[9] * 2.,
    ];
    let (r, _) = ui.allocate_exact_size(vec2(ui.available_width(), 132.), Sense::hover());
    let p = ui.painter();
    let mid = r.center();
    let radius = (r.width() * 0.27).min(44.);
    let point = |i: usize, t: f32| {
        mid + Vec2::angled(std::f32::consts::TAU * (i as f32 / 6. - 0.25)) * (radius * t)
    };
    for k in 1..=4 {
        let points = (0..6).map(|i| point(i, k as f32 / 4.)).collect();
        p.add(Shape::closed_line(points, Stroke::new(0.8_f32, c.stroke)));
    }
    for (i, label) in labels.iter().enumerate() {
        line(p, mid, point(i, 1.), c.border);
        txt(
            p,
            point(i, 1.27) + vec2((point(i, 1.).x - mid.x) * 0.32, 0.),
            Align2::CENTER_CENTER,
            *label,
            font(10.5),
            c.muted,
        );
    }
    let coords: Vec<_> = values
        .iter()
        .enumerate()
        .map(|(i, v)| point(i, v.abs().clamp(0.04, 1.)))
        .collect();
    for i in 0..6 {
        p.add(Shape::convex_polygon(
            vec![mid, coords[i], coords[(i + 1) % 6]],
            tint(c.accent, 38),
            Stroke::NONE,
        ));
        p.circle_filled(coords[i], 2.8, c.accent);
    }
    p.add(Shape::closed_line(coords, Stroke::new(1.5_f32, c.accent)));
}
impl Hub {
    fn event_controls(&mut self, ui: &mut Ui, s: Skin<'_>, row: &Row) {
        let cues = self.cues.clone();
        let c = s.c;
        if let Some(m) = &cues.game {
            let mut details = vec![];
            if let Some(bits) = m.bits {
                details.push(format!("{bits} bit"))
            }
            if let Some(loudness) = m.loudness {
                details.push(format!("{loudness:.1} LUFS"))
            }
            if let Some(dc) = m.dc {
                details.push(format!("DC {dc:.3}"))
            }
            if !details.is_empty() {
                muted(ui, c, details.join("  ·  "));
            }
            if let (true, Some(start), Some(end)) = (m.looped, m.loop_start, m.loop_end)
                && row.rate > 0
                && row.duration > 0.
                && end > start
                && start >= 0
            {
                let f = row.rate as f32;
                if ui
                    .link(format!(
                        "{}  {:.2} – {:.2} s",
                        tr("循环播放"),
                        start as f32 / f,
                        end as f32 / f
                    ))
                    .clicked()
                {
                    self.audition_event(row, start as f32 / f, end as f32 / f);
                }
            }
        }
        if cues.events.is_empty() || row.duration <= 0. {
            return;
        }
        let label = if self.lang.id == "zh-CN" {
            "声音片段"
        } else {
            "Sound events"
        };
        ui.collapsing(format!("{label}  ·  {}", cues.events.len()), |ui| {
            let max_h = ui.available_height().clamp(60., 178.);
            ScrollArea::vertical()
                .id_salt(("sound_events", row.id))
                .max_height(max_h)
                .show_rows(ui, 25., cues.events.len(), |ui, range| {
                    for i in range {
                        let event = &cues.events[i];
                        let (rect, h) =
                            ui.allocate_exact_size(vec2(ui.available_width(), 25.), Sense::click());
                        if h.hovered() {
                            ui.painter().rect_filled(rect, 6, c.wash());
                        }
                        let label = if self.lang.id == "zh-CN" || event.label.is_empty() {
                            &event.name
                        } else {
                            &event.label
                        };
                        let mid = rect.center().y;
                        s.icon(ui.painter(), "play", rect.left() + 10., mid, 13., c.accent);
                        fit(
                            ui.painter(),
                            Rect::from_min_max(
                                pos2(rect.left() + 21., rect.top()),
                                pos2(rect.right() - 104., rect.bottom()),
                            ),
                            label,
                            medium(12.5),
                            c.text,
                        );
                        right(
                            ui.painter(),
                            rect.right() - 4.,
                            mid,
                            format!("{:.2}–{:.2} s", event.start, event.end),
                            11.5,
                            c.secondary,
                        );
                        if h.on_hover_text(format!("{} · {:.0}%", event.label, event.score * 100.))
                            .on_hover_cursor(CursorIcon::PointingHand)
                            .clicked()
                        {
                            self.audition_event(row, event.start, event.end);
                        }
                    }
                });
        });
    }
    fn audition_event(&mut self, row: &Row, start: f32, end: f32) {
        if row.duration <= 0. {
            return;
        }
        let a = (start / row.duration).clamp(0., 1.);
        let b = (end / row.duration).clamp(0., 1.);
        if b > a {
            self.play(row.clone(), a);
            self.player.ab = (Some(a), Some(b));
        }
    }
    pub(super) fn detail_panel(&mut self, ui: &mut Ui, s: Skin<'_>, r: Rect) {
        let Some(row) = self.detail.clone() else {
            return;
        };
        let c = s.c;
        let p = ui.painter_at(r);
        let l = self.lang;
        p.rect_filled(r, 0, c.bg);
        vline(&p, r.left() + 0.5, r.top(), r.bottom(), c.border);
        let drag = ui
            .interact(
                rect(r.left() - 3., r.top(), 6., r.height()),
                ui.id().with("resize_detail"),
                Sense::drag(),
            )
            .on_hover_cursor(CursorIcon::ResizeHorizontal)
            .on_hover_text(tr("拖动调整详情栏宽度"));
        if drag.dragged() {
            self.prefs.layout.detail =
                (self.prefs.layout.detail - drag.drag_delta().x).clamp(265., 480.);
        }
        if drag.hovered() || drag.dragged() {
            p.rect_filled(
                rect(r.left() - 1., r.top() + 1., 2., r.height() - 2.),
                1,
                c.accent,
            );
        }
        let x = r.left() + 18.;
        let y = r.top() + 24.;
        s.icon(&p, "waveform", x + 8., y, 16., c.accent);
        txt(
            &p,
            pos2(x + 23., y),
            Align2::LEFT_CENTER,
            l.t("detail.title"),
            strong(14.),
            c.text,
        );
        if s.tool(
            ui,
            "detailclose",
            rect(r.right() - 42., y - 13., 27., 27.),
            "xmark",
            false,
            tr("关闭"),
        )
        .clicked()
        {
            self.detail = None;
            return;
        }
        let inner = rect(x, r.top() + 48., r.width() - 36., r.height() - 58.);
        let mut child = ui.new_child(UiBuilder::new().id_salt("details").max_rect(inner));
        child.set_clip_rect(inner);
        let wf = self.wave(row.id).unwrap_or_default();
        ScrollArea::vertical()
            .id_salt(("details_view", row.id))
            .auto_shrink([false, false])
            .show(&mut child, |ui| {
                ui.spacing_mut().item_spacing.y = 5.;
                ui.label(RichText::new(&row.name).font(strong(15.)));
                ui.add(
                    Label::new(RichText::new(row.folder()).size(11.5).color(c.muted)).truncate(),
                )
                .on_hover_text(&row.path);
                let (wr, seek) = ui
                    .allocate_exact_size(vec2(ui.available_width(), 62.), Sense::click_and_drag());
                frame(ui.painter(), wr, 10, c.surface, c.border);
                let selected = self.player.row.as_ref().is_some_and(|r| r.id == row.id);
                wave(
                    ui.painter(),
                    wr.shrink(9.),
                    &wf,
                    if selected { self.player.progress } else { 0. },
                    seek.hover_pos().map(|p| p.x),
                    c,
                );
                if (seek.clicked() || seek.dragged())
                    && let Some(t) = at_ratio(&seek)
                {
                    if selected && self.player.playing {
                        self.seek(t);
                    } else {
                        self.play(row.clone(), t);
                    }
                }
                let (r, _) =
                    ui.allocate_exact_size(vec2(ui.available_width(), 59.), Sense::hover());
                let step = (r.width() + 7.) / 3.;
                for (i, (label, value)) in [
                    ("BPM", row.tempo()),
                    (
                        "KEY",
                        if row.key.is_empty() {
                            "—".into()
                        } else {
                            row.key.clone()
                        },
                    ),
                    (l.t("detail.duration"), row.seconds()),
                ]
                .into_iter()
                .enumerate()
                {
                    metric(
                        ui.painter(),
                        c,
                        rect(r.left() + i as f32 * step, r.top(), step - 7., 59.),
                        label,
                        &value,
                    );
                }
                ui.horizontal_wrapped(|ui| {
                    if primary(ui, c, tr("相似音检索")).clicked() {
                        self.show_matches(Seed::Library(row.id, "audio"));
                    }
                    if secondary(ui, c, tr("播放设置")).clicked() {
                        self.open(Dialog::Playback);
                    }
                    let (r, _) = ui.allocate_exact_size(vec2(28., 27.), Sense::hover());
                    if s.tool(ui, "reveal", r, "folder", false, l.t("detail.openFolder"))
                        .clicked()
                        && let Err(e) = reveal(row.file())
                    {
                        self.notice(e.to_string());
                    }
                });
                if row.broken || row.missing {
                    ui.colored_label(
                        c.red,
                        if row.missing {
                            tr("原始文件当前不可用")
                        } else {
                            tr("解码未完成，请检查原文件")
                        },
                    );
                }
                if !row.midi && self.features.len() >= 12 {
                    radar(ui, c, &self.features);
                }
                if row.midi
                    && let Some(song) = &self.midi_preview
                {
                    let (r, _) =
                        ui.allocate_exact_size(vec2(ui.available_width(), 97.), Sense::hover());
                    ui.painter().rect_filled(r, 8, c.surface);
                    for n in song.notes.iter().take(5000) {
                        let scale = r.width() / song.duration.max(0.01) as f32;
                        let px = r.left() + n.start as f32 * scale;
                        let py = r.bottom() - 5. - n.pitch as f32 / 127. * (r.height() - 10.);
                        ui.painter().rect_filled(
                            rect(px, py, ((n.end - n.start) as f32 * scale).max(1.), 2.),
                            1,
                            c.accent,
                        );
                    }
                    muted(
                        ui,
                        c,
                        format!(
                            "{} {} · {} {} · {}",
                            song.tracks,
                            tr("轨"),
                            song.note_count,
                            tr("个音符"),
                            song.meter
                        ),
                    );
                } else {
                    muted(
                        ui,
                        c,
                        format!(
                            "{} Hz   ·   {} ch   ·   {:.2} MB   ·   {} {}",
                            row.rate,
                            row.channels,
                            row.size as f64 / 1e6,
                            row.plays,
                            if row.plays == 1 && l.id == "en" {
                                "play"
                            } else {
                                tr("次播放")
                            }
                        ),
                    );
                }
                self.event_controls(ui, s, &row);
                sep(ui, c);
                if let Some(d) = self.draft.as_mut() {
                    let mut apply = false;
                    ui.horizontal(|ui| {
                        ui.label("BPM");
                        ui.add(
                            DragValue::new(&mut d.bpm)
                                .speed(0.5)
                                .range(0.0..=999.0)
                                .max_decimals(2),
                        );
                        ui.label("KEY");
                        ui.add(TextEdit::singleline(&mut d.key).desired_width(60.));
                    });
                    ui.horizontal(|ui| {
                        ui.label(l.t("detail.category"));
                        ComboBox::from_id_salt("edit_cat")
                            .width(148.)
                            .selected_text(d.category_name())
                            .show_ui(ui, |ui| {
                                ui.set_width(208.);
                                for cat in CATEGORIES {
                                    ui.selectable_value(&mut d.category, cat.id, cat.name);
                                }
                            });
                    });
                    ui.horizontal(|ui| {
                        ui.label(tr("评分"));
                        for n in 1..=5 {
                            let (r, h) = ui.allocate_exact_size(vec2(20., 22.), Sense::click());
                            s.icons.draw(
                                ui.painter(),
                                if d.rating >= n {
                                    "heartFilled"
                                } else {
                                    "heart"
                                },
                                r.center(),
                                17.,
                                if d.rating >= n || h.hovered() {
                                    c.red
                                } else {
                                    c.muted
                                },
                            );
                            if h.clicked() {
                                d.rating = if d.rating == n { 0 } else { n };
                            }
                        }
                    });
                    field(ui, c, &mut d.tags, tr("标签，用逗号分隔"));
                    if !row.auto_tags.is_empty() {
                        ui.horizontal_wrapped(|ui| {
                            ui.label(RichText::new(tr("自动标签")).size(11.5).color(c.muted));
                            for tag in row.auto_tags.split(", ").filter(|t| !t.is_empty()) {
                                let conf = row.auto_confidence_for(tag).unwrap_or(0.0);
                                let key = format!("autotag.tags.{tag}");
                                let label = tr(&key);
                                let label = if label == key { tag } else { label };
                                let text = if conf > 0.0 {
                                    format!("{label} {:.0}%", conf * 100.0)
                                } else {
                                    label.to_string()
                                };
                                if ui
                                    .link(text)
                                    .on_hover_text(tr("点击采纳为手动标签（保存后生效）"))
                                    .clicked()
                                {
                                    let present = d
                                        .tags
                                        .split([',', ';', '、', '，', '|'])
                                        .map(str::trim)
                                        .any(|t| t.eq_ignore_ascii_case(tag));
                                    if !present {
                                        if !d.tags.trim().is_empty() {
                                            d.tags.push_str(", ");
                                        }
                                        d.tags.push_str(tag);
                                    }
                                }
                                if ui
                                    .small_button("×")
                                    .on_hover_text(tr("不再建议此标签"))
                                    .clicked()
                                {
                                    let id = row.id;
                                    let tag = tag.to_owned();
                                    self.backend.edit(Operation::AutoTagFeedback {
                                        id,
                                        tag,
                                        accept: false,
                                    });
                                }
                            }
                        });
                    }
                    if row.auto_category != 0 {
                        muted(
                            ui,
                            c,
                            format!(
                                "{} · {:.0}%",
                                tr("自动分类置信度"),
                                row.auto_confidence * 100.0
                            ),
                        );
                    }
                    if row.category == 106 && row.auto_suggested != 0 {
                        ui.horizontal_wrapped(|ui| {
                            ui.label(RichText::new(tr("疑似分类")).size(11.5).color(c.muted));
                            ui.label(format!(
                                "{} {:.0}%",
                                samplerhub::catalog::category(row.auto_suggested).name,
                                row.auto_suggested_confidence * 100.0
                            ));
                            if secondary(ui, c, tr("采纳")).clicked() {
                                self.backend.edit(Operation::Edit(
                                    vec![row.id],
                                    Edit::Category(row.auto_suggested),
                                ));
                            }
                            if ui
                                .link(tr("忽略"))
                                .on_hover_text(tr("不再为此样本建议分类"))
                                .clicked()
                            {
                                self.backend
                                    .edit(Operation::DismissSuggestion { id: row.id });
                            }
                        });
                    }
                    ui.add(
                        TextEdit::multiline(&mut d.notes)
                            .desired_rows(2)
                            .desired_width(f32::INFINITY)
                            .margin(Margin::same(5))
                            .hint_text(tr("备注")),
                    );
                    ui.horizontal(|ui| {
                        apply = primary(ui, c, tr("保存修改")).clicked();
                        if secondary(ui, c, tr("复制路径")).clicked() {
                            ui.ctx().copy_text(row.path.clone());
                        }
                    });
                    if apply {
                        self.backend.edit(Operation::Edit(
                            vec![row.id],
                            Edit::Metadata {
                                bpm: d.bpm,
                                key: d.key.trim().into(),
                                category: d.category,
                                tags: d.tags.clone(),
                                notes: d.notes.clone(),
                                rating: d.rating,
                            },
                        ));
                        self.notice(tr("已提交修改"));
                    }
                }
                if ui.link(tr("重新分析此文件")).clicked() {
                    self.retry_analysis(vec![row.file().into()]);
                }
                ui.add_space(10.);
            });
    }
}

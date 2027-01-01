use super::*;

struct Columns {
    name: f32,
    wave: f32,
    end: f32,
    bpm: f32,
    key: f32,
    time: f32,
    compact: bool,
}
impl Columns {
    fn new(b: Rect) -> Self {
        let compact = b.width() < 745.;
        let x = b.left();
        let end = b.right() - if compact { 186. } else { 276. };
        let name = x + if compact { 42. } else { 60. };
        let wave = (name + (end - name) * 0.47 + 1.).round();
        Self {
            name,
            wave,
            end,
            bpm: end + if compact { 40. } else { 69. },
            key: end + 133.,
            time: b.right() - 84.,
            compact,
        }
    }
}
impl Hub {
    pub(super) fn headline(&self) -> String {
        let f = &self.filter;
        if self.similar.is_some() {
            return self.lang.t("similar.title").into();
        }
        if f.playlist != 0
            && let Some(l) = self.data.info.lists.iter().find(|v| v.id == f.playlist)
        {
            return l.name.clone();
        }
        if f.category != 0 {
            return category(f.category).name.into();
        }
        if !f.folder.is_empty() {
            return f
                .folder
                .rsplit(['\\', '/'])
                .next()
                .unwrap_or(&f.folder)
                .into();
        }
        self.lang
            .t(match self.page {
                Page::Favorites => "sidebar.favorites",
                Page::Recent => "sidebar.recent",
                Page::Midi => "sidebar.midi",
                _ => "sidebar.library",
            })
            .into()
    }
    pub(super) fn browser(&mut self, ui: &mut Ui, s: Skin<'_>, mut body: Rect) {
        if self.detail.is_some() {
            let dw = self.prefs.layout.detail.min(body.width() * 0.48);
            if body.width() - dw >= 465. {
                self.detail_panel(
                    ui,
                    s,
                    rect(body.right() - dw, body.top(), dw, body.height()),
                );
                body.max.x -= dw;
            } else {
                // On a small screen the editor replaces the list until it is closed.
                self.detail_panel(ui, s, body);
                return;
            }
        }
        let c = s.c;
        let l = self.lang;
        let p = ui.painter_at(body);
        let x = body.left() + 20.;
        let y = body.top();
        let right = body.right() - 20.;
        let width = right - x;
        let b = rect(x, y, width, body.height());
        let cols = Columns::new(b);
        let title = self.headline();
        let back = self.similar.is_some()
            || self.filter.category != 0
            || self.filter.playlist != 0
            || !self.filter.folder.is_empty();
        let tx = x + 2. + if back { 29. } else { 0. };
        if back
            && s.tool(
                ui,
                "lib_back",
                rect(x, y + 22., 26., 29.),
                "undo",
                false,
                tr("返回采样库"),
            )
            .clicked()
        {
            self.navigate(Page::Library);
        }
        let game = self.prefs.mode == 1 && width > 590.;
        if game
            && s.button(
                ui,
                "delivery",
                rect(right - 350., y + 32., 106., 30.),
                "grid",
                tr("交付工具"),
                false,
            )
            .clicked()
        {
            self.open(Dialog::Tools);
        }
        fit(
            &p,
            rect(
                tx,
                y + 20.,
                right - tx - if game { 367. } else { 241. },
                32.,
            ),
            &title,
            strong(23.),
            c.text,
        );
        let count = l
            .t("library.sampleCount")
            .replace("{{count}}", &pretty_count(self.data.rows.len()));
        left(
            &p,
            tx,
            y + 64.,
            if self.loaded {
                count
            } else {
                l.t("library.scanning").into()
            },
            12.5,
            c.secondary,
        );
        let bx = right - 119.;
        let segment = rect(bx - 112., y + 33., 102., 28.);
        p.rect_filled(segment, s.radius, c.track);
        for (i, (view, key, tooltip)) in [
            (View::List, "list", "library.view.list"),
            (View::Grid, "grid", "library.view.grid"),
            (View::Wave, "waveform", "library.view.waveform"),
        ]
        .into_iter()
        .enumerate()
        {
            let b = rect(
                segment.left() + 2. + 33. * i as f32,
                segment.top() + 2.,
                32.,
                24.,
            );
            let h = hit(ui, b, ("mode", i));
            if self.prefs.view == view {
                shadow(&p, b, 6, 35);
                p.rect_filled(b, 6, c.raised);
            }
            s.icons.draw(
                &p,
                key,
                b.center(),
                14.,
                if self.prefs.view == view || h.hovered() {
                    c.text
                } else {
                    c.secondary
                },
            );
            if h.on_hover_text(l.t(tooltip)).clicked() {
                self.prefs.view = view;
                self.scroll = 0.;
            }
        }
        let add = s.button(
            ui,
            "add",
            rect(bx, y + 32., 117., 30.),
            "folderPlus",
            l.t("library.addFolder"),
            true,
        );
        if add.clicked() {
            self.choose_folder();
        }
        add.context_menu(|ui| {
            if ui.button(tr("添加音频或 MIDI 文件")).clicked() {
                self.choose_files();
                ui.close();
            }
            if ui.button(tr("质检、命名与批量导出")).clicked() {
                self.open(Dialog::Tools);
                ui.close();
            }
            if ui.button(tr("从原版曲库导入")).clicked() {
                self.pick_legacy();
                ui.close();
            }
        });
        let narrow = width < 610.;
        let q = rect(
            x + 1.,
            y + 85.,
            width - if narrow { 146. } else { 241. },
            34.,
        );
        let id = Id::new("library_search");
        let focused = ui.memory(|m| m.has_focus(id));
        frame(
            &p,
            q,
            s.radius.saturating_add(2),
            c.field,
            if focused { c.accent } else { c.border },
        );
        if focused {
            p.rect_stroke(
                q.expand(1.),
                s.radius + 2,
                Stroke::new(2_f32, tint(c.accent, 35)),
                StrokeKind::Outside,
            );
        }
        let search_icon = hit(ui, rect(q.left() + 3., q.top() + 3., 29., 28.), "past");
        s.icon(&p, "search", q.left() + 20., q.center().y, 14., c.muted);
        if search_icon
            .on_hover_text(l.t("library.searchHistory"))
            .clicked()
        {
            self.open(Dialog::History);
        }
        let search = rect(q.left() + 35., q.top() + 6., q.width() - 61., 22.);
        let resp = ui.put(
            search,
            TextEdit::singleline(&mut self.filter.text)
                .id(id)
                .margin(Margin::ZERO)
                .font(font(13.))
                .text_color(c.text)
                .hint_text(RichText::new(l.t("library.search")).color(c.muted))
                .frame(false)
                .vertical_align(Align::Center)
                .desired_width(search.width()),
        );
        if resp.changed() {
            self.similar = None;
            if self.filter.semantic && self.semantic.model.is_some() && !self.filter.text.is_empty()
            {
                self.query_due = Some(Instant::now() + Duration::from_millis(60));
                ui.ctx().request_repaint_after(Duration::from_millis(60));
            } else {
                self.refresh(true);
            }
        }
        if resp.lost_focus() && ui.input(|i| i.key_pressed(Key::Enter)) {
            self.prefs.remember(&self.filter.text);
            self.refresh(true);
        }
        if !self.filter.text.is_empty()
            && s.tool(
                ui,
                "erase",
                rect(q.right() - 26., q.top() + 5., 22., 24.),
                "xmark",
                false,
                tr("清空"),
            )
            .clicked()
        {
            self.filter.text.clear();
            self.refresh(true);
        }
        let smart = s.button(
            ui,
            "semantic",
            rect(q.right() + 7., q.top() + 2., 39., 30.),
            "sparkles",
            "",
            self.filter.semantic,
        );
        if smart.on_hover_text(l.t("library.semanticSearch")).clicked() {
            self.filter.semantic = !self.filter.semantic;
            self.refresh(true);
        }
        let sw = if narrow { 38. } else { 107. };
        let sim = s.button(
            ui,
            "similar",
            rect(q.right() + 54., q.top() + 2., sw, 30.),
            "waveform",
            if narrow { "" } else { tr("相似音检索") },
            self.similar.is_some(),
        );
        if sim.on_hover_text(l.t("similar.title")).clicked() {
            self.open(Dialog::Similar);
        }
        let fx = q.right() + 62. + sw;
        let filters = s.button(
            ui,
            "filter",
            rect(fx, q.top() + 2., right - 2. - fx, 30.),
            "sliders",
            if narrow { "" } else { l.t("library.filter") },
            self.filter.has_facets(),
        );
        if filters.on_hover_text(l.t("library.filter")).clicked() {
            self.open(Dialog::Filters);
        }
        let mut list_y = y + 127.;
        if self.prefs.view == View::List {
            let hy = y + 142.;
            for (key, sort, xw, w) in [
                ("library.sort.name", Sort::Name, cols.name, 130.),
                (
                    "BPM",
                    Sort::Bpm,
                    cols.bpm - if cols.compact { 30. } else { 46. },
                    48.,
                ),
                ("KEY", Sort::Key, cols.key - 44., 48.),
                ("library.sort.time", Sort::Duration, cols.time - 43., 55.),
            ] {
                if cols.compact && sort == Sort::Key {
                    continue;
                }
                let active = self.filter.sort == sort;
                let h = hit(ui, rect(xw - 3., hy - 13., w, 27.), ("col", key));
                let color = if active || h.hovered() {
                    c.accent
                } else {
                    c.muted
                };
                let label = txt(
                    &p,
                    pos2(xw, hy),
                    Align2::LEFT_CENTER,
                    l.t(key),
                    medium(11.),
                    color,
                );
                if active {
                    s.icon(
                        &p,
                        if self.filter.desc { "down" } else { "up" },
                        label.right() + 8.,
                        hy,
                        10.,
                        color,
                    );
                }
                if h.clicked() {
                    self.filter.desc = if active {
                        !self.filter.desc
                    } else {
                        sort != Sort::Name
                    };
                    self.filter.sort = sort;
                    self.refresh(true);
                }
            }
            txt(
                &p,
                pos2(cols.wave - 4., hy),
                Align2::LEFT_CENTER,
                l.t("library.waveformLabel"),
                medium(11.),
                c.muted,
            );
            list_y = y + 160.;
            hline(&p, x, right, list_y - 0.5, c.border);
            // Direct row-height grip on the list header: drag vertically to
            // change list density without opening the layout dialog.
            let grip = rect(x, list_y - 5., 78., 11.);
            let rh = ui
                .interact(grip, ui.id().with("row_resize"), Sense::drag())
                .on_hover_cursor(CursorIcon::ResizeVertical)
                .on_hover_text(tr("拖动调整列表行高"));
            if rh.dragged() {
                self.prefs.layout.row = (self.prefs.layout.row + rh.drag_delta().y).clamp(40., 80.);
            }
            if rh.hovered() || rh.dragged() {
                p.rect_filled(rect(x, list_y - 1.5, 78., 3.), 2, c.accent);
            }
            for i in 0..3 {
                p.rect_filled(
                    rect(x + 4., list_y + 4. + i as f32 * 3., 70., 1.),
                    1,
                    if rh.hovered() || rh.dragged() {
                        c.accent
                    } else {
                        c.border
                    },
                );
            }
        }
        let view = rect(
            x,
            list_y,
            width,
            body.bottom()
                - list_y
                - if self.prefs.view == View::List {
                    8.
                } else {
                    20.
                },
        );
        if self.data.rows.is_empty() {
            if self.loaded {
                self.empty(ui, s, view);
            }
        } else {
            let row_h = self.prefs.layout.row;
            let grid = self.prefs.view == View::Grid;
            let cols_count = if grid {
                ((view.width() - 8.) / 233.).floor().max(1.) as usize
            } else {
                1
            };
            self.viewport_height = view.height();
            self.viewport_cols = cols_count;
            let h = match self.prefs.view {
                View::List => row_h,
                View::Wave => row_h + 14.,
                View::Grid => 216.,
            };
            let total = self.data.rows.len().div_ceil(cols_count);
            let mut sub = ui.new_child(UiBuilder::new().id_salt("sample_rows").max_rect(view));
            sub.set_clip_rect(view);
            scroll(
                &sub,
                view,
                "lib",
                &mut self.scroll,
                total as f32 * h + if grid { 7. } else { 4. },
                c,
            );
            let first = (self.scroll / h).floor() as usize;
            let end = (first + (view.height() / h).ceil() as usize + 2).min(total);
            let step = if grid {
                (view.width() - 6.) / cols_count as f32
            } else {
                view.width()
            };
            let rows = self.data.rows.clone();
            for line in first..end {
                for cell in 0..cols_count {
                    let i = line * cols_count + cell;
                    if let Some(row) = rows.get(i) {
                        let b = rect(
                            view.left() + cell as f32 * step,
                            view.top() + line as f32 * h - self.scroll,
                            step,
                            h,
                        );
                        if b.intersects(view) {
                            self.render_row(&sub, s, b, &cols, row, i);
                        }
                    }
                }
            }
            if self.selected.len() > 1 {
                self.batch(ui, s, view);
            }
        }
        if self.detail.is_some() && body.width() < 610. && body.right() == ui.max_rect().right() {
            let w = self.prefs.layout.detail.min(body.width());
            self.detail_panel(ui, s, rect(body.right() - w, body.top(), w, body.height()));
        }
    }
    fn empty(&mut self, ui: &Ui, s: Skin<'_>, r: Rect) {
        let c = s.c;
        let p = ui.painter_at(r);
        let l = self.lang;
        let center = r.center() - vec2(0., 12.);
        p.circle_filled(center - vec2(0., 58.), 36., c.wash());
        s.icons.draw(
            &p,
            if self.data.all.is_empty() {
                "folderPlus"
            } else {
                "search"
            },
            center - vec2(0., 58.),
            32.,
            c.accent,
        );
        let no_files = self.data.all.is_empty();
        txt(
            &p,
            center,
            Align2::CENTER_CENTER,
            if no_files {
                tr("添加你的采样库")
            } else {
                l.t("library.noResults")
            },
            strong(18.),
            c.text,
        );
        txt(
            &p,
            center + vec2(0., 28.),
            Align2::CENTER_CENTER,
            if no_files {
                tr("拖入音频、MIDI 或文件夹，原文件保留在原处")
            } else {
                tr("试试其他关键词或清除筛选条件")
            },
            font(13.),
            c.secondary,
        );
        if s.button(
            ui,
            "empty_add",
            centered(center + vec2(0., 77.), 140., 34.),
            if no_files { "folderPlus" } else { "refresh" },
            if no_files {
                l.t("sidebar.addFolder")
            } else {
                tr("清除筛选")
            },
            true,
        )
        .clicked()
        {
            if no_files {
                self.choose_folder();
            } else {
                self.navigate(Page::Library);
            }
        }
        if no_files {
            let b = centered(center + vec2(0., 116.), 195., 24.);
            if hit(ui, b, "legacy").clicked() {
                self.pick_legacy();
            }
            txt(
                &p,
                b.center(),
                Align2::CENTER_CENTER,
                tr("从原版 SamplerHub 导入"),
                font(12.5),
                c.accent,
            );
        }
    }
    fn render_row(
        &mut self,
        ui: &Ui,
        s: Skin<'_>,
        b: Rect,
        cols: &Columns,
        row: &Row,
        index: usize,
    ) {
        let p = ui.painter_at(b);
        let c = s.c;
        let x = b.left();
        let y = b.top();
        let end = b.right();
        let mid = b.center().y;
        let id = row.id;
        let selected = self.selected.contains(&id);
        let current = self.player.row.as_ref().is_some_and(|r| r.id == id);
        let playing = current && self.player.playing;
        let progress = if current { self.player.progress } else { 0. };
        let fg = if row.broken || row.missing {
            c.red
        } else if current {
            c.accent
        } else {
            c.text
        };
        let hover = ui.rect_contains_pointer(b);
        let h = drag_hit(ui, b, ("row", id));
        let color = category_color(row.category);
        let wav = if self.prefs.waveform {
            self.wave(id).unwrap_or_default()
        } else {
            Arc::default()
        };
        let grid = self.prefs.view == View::Grid;
        let mut icon = None;
        let mut fav = None;
        let mut tag = None;
        let wave_rect;
        if !grid && (selected || hover) {
            p.rect_filled(
                b.shrink2(vec2(0., 1.)),
                s.radius,
                if selected { c.wash() } else { c.hover },
            );
        }
        let fmt = row.format().to_uppercase();
        let badge = |x: f32, y: f32| {
            let r = rect(x, y - 7., 32., 14.);
            p.rect_filled(r, 4, if c.dark { c.track } else { rgb(0xf2f2f4) });
            txt(
                &p,
                r.center(),
                Align2::CENTER_CENTER,
                &fmt,
                strong(8.5),
                c.secondary,
            );
        };
        match self.prefs.view {
            View::List => {
                let cy = mid + 2.5;
                icon = Some(pos2(cols.name - 28., cy));
                fit(
                    &p,
                    rect(cols.name + 1., cy - 19., cols.wave - cols.name - 12., 20.),
                    row.title(),
                    medium(13.5),
                    fg,
                );
                let sub_y = cy + 11.;
                let cat = txt(
                    &p,
                    pos2(cols.name + 1., sub_y),
                    Align2::LEFT_CENTER,
                    row.category_name(),
                    font(11.25),
                    c.muted,
                );
                if cat.right() + 42. < cols.wave {
                    badge(cat.right() + 8., sub_y);
                }
                if let Some(score) = self.data.scores.get(&id) {
                    right(
                        &p,
                        cols.wave - 12.,
                        sub_y,
                        format!("{:.0}%", score * 100.),
                        11.,
                        c.accent,
                    );
                }
                wave_rect = rect(cols.wave, cy - 15., cols.end - cols.wave, 30.);
                right(&p, cols.bpm, cy, row.tempo(), 12.5, c.secondary);
                if !cols.compact {
                    right(
                        &p,
                        cols.key,
                        cy,
                        if row.key.is_empty() { "—" } else { &row.key },
                        12.5,
                        c.secondary,
                    );
                }
                right(&p, cols.time, cy, row.seconds(), 12.5, c.secondary);
                fav = Some(pos2(end - 56., cy));
                tag = Some(pos2(end - 27., cy));
            }
            View::Wave => {
                hline(&p, x + 4., end - 4., b.bottom() - 0.5, c.border);
                icon = Some(pos2(x + 24., mid));
                let badge_rect = rect(x + 52., mid - 14., 28., 28.);
                p.rect_filled(badge_rect, s.radius, tint(color, 22));
                s.icons
                    .category(&p, row.category_name(), badge_rect.center(), 15., color);
                let wx = x + (b.width() * 0.354).max(206.);
                fit(
                    &p,
                    rect(x + 94., mid - 18., wx - x - 106., 19.),
                    row.title(),
                    medium(13.5),
                    fg,
                );
                let meta = txt(
                    &p,
                    pos2(x + 94., mid + 11.),
                    Align2::LEFT_CENTER,
                    format!("{} BPM", row.tempo()),
                    font(11.5),
                    c.muted,
                );
                let key = txt(
                    &p,
                    pos2(meta.right() + 8., mid + 11.),
                    Align2::LEFT_CENTER,
                    &row.key,
                    font(11.5),
                    c.green,
                );
                badge(key.right() + 8., mid + 11.);
                wave_rect = rect(wx, mid - 15., end - wx - 120., 30.);
                right(&p, end - 47., mid, row.seconds(), 12., c.secondary);
                if hover || row.favorite {
                    fav = Some(pos2(end - 21., mid));
                }
            }
            View::Grid => {
                let card = rect(x + 6., y + 6., b.width() - 12., 206.);
                if hover {
                    shadow(&p, card, 14, 22);
                }
                frame(
                    &p,
                    card,
                    14,
                    if selected { c.wash() } else { c.bg },
                    if selected || hover {
                        c.accent
                    } else {
                        c.border
                    },
                );
                let tag = rect(
                    card.left() + 13.,
                    y + 18.,
                    (row.category_name().len() as f32 * 6.2 + 29.).min(card.width() - 55.),
                    20.,
                );
                p.rect_filled(tag, 10, c.track);
                s.icons.category(
                    &p,
                    row.category_name(),
                    pos2(tag.left() + 12., tag.center().y),
                    12.,
                    color,
                );
                left(
                    &p,
                    tag.left() + 23.,
                    tag.center().y,
                    row.category_name(),
                    11.,
                    color,
                );
                let box_r = rect(card.left() + 13., y + 48., card.width() - 26., 104.);
                frame(&p, box_r, 8, c.surface, c.border);
                wave_rect = box_r.shrink(9.);
                fit(
                    &p,
                    rect(card.left() + 13., y + 159., card.width() - 26., 21.),
                    row.title(),
                    medium(13.5),
                    fg,
                );
                left(
                    &p,
                    card.left() + 13.,
                    y + 192.,
                    format!("{} BPM  {}", row.tempo(), row.key),
                    11.5,
                    c.secondary,
                );
                right(
                    &p,
                    card.right() - 13.,
                    y + 192.,
                    format!("{:.1}s", row.duration),
                    11.5,
                    c.muted,
                );
                if hover || row.favorite {
                    fav = Some(pos2(card.right() - 20., y + 28.));
                }
            }
        }
        if let Some(at) = icon {
            let btn = hit(ui, centered(at, 26., 28.), ("play", id));
            s.icons.draw(
                &p,
                if playing { "pause" } else { "play" },
                at,
                if btn.hovered() { 15. } else { 12. },
                if btn.hovered() || current {
                    c.accent
                } else {
                    c.secondary
                },
            );
            if btn.clicked() {
                if current {
                    self.toggle_play();
                } else {
                    self.play(row.clone(), 0.);
                }
            }
        }
        let wh = drag_hit(ui, wave_rect, ("seek", id));
        if self.prefs.waveform {
            wave(
                &p,
                wave_rect,
                &wav,
                progress,
                wh.hover_pos().map(|p| p.x),
                c,
            );
        } else {
            fit(&p, wave_rect, &row.tags, font(12.), c.secondary);
        }
        if (wh.clicked() || wh.dragged())
            && let Some(t) = at_ratio(&wh)
        {
            if current && self.player.playing {
                self.seek(t);
            } else {
                self.play(row.clone(), t);
            }
        }
        let idle = if hover || selected {
            c.secondary
        } else {
            tint(c.muted, 158)
        };
        if let Some(at) = fav {
            let h = hit(ui, centered(at, 24., 26.), ("favorite", id));
            s.icons.draw(
                &p,
                if row.favorite { "heartFilled" } else { "heart" },
                at,
                15.,
                if h.hovered() || row.favorite {
                    c.red
                } else {
                    idle
                },
            );
            if h.clicked() {
                self.backend
                    .edit(Operation::Edit(vec![id], Edit::Favorite(!row.favorite)));
            }
        }
        if let Some(at) = tag {
            let h = hit(ui, centered(at, 24., 26.), ("tag", id));
            s.icons.draw(
                &p,
                "tag",
                at,
                14.,
                if h.hovered() { c.accent } else { idle },
            );
            if h.clicked() {
                self.select_one(id);
                self.details(row.clone());
            }
        }
        if h.double_clicked() {
            self.select_one(id);
            self.details(row.clone());
        } else if h.clicked() {
            let modifiers = ui.input(|i| i.modifiers);
            if modifiers.shift
                && let Some(from) = self
                    .anchor
                    .and_then(|id| self.data.rows.iter().position(|s| s.id == id))
            {
                self.selected = self.data.rows[from.min(index)..=from.max(index)]
                    .iter()
                    .map(|s| s.id)
                    .collect();
                self.focus = Some(id);
            } else if modifiers.command {
                if !self.selected.remove(&id) {
                    self.selected.insert(id);
                }
                self.focus = Some(id);
                self.anchor = Some(id);
            } else {
                self.select_one(id);
                if self.detail.is_some() {
                    self.details(row.clone());
                }
                if self.prefs.auto_play {
                    self.play(row.clone(), 0.);
                }
            }
        }
        if h.drag_started() {
            if !selected {
                self.select_one(id);
            }
            self.drag_selected();
        }
        if h.secondary_clicked() && !selected {
            self.select_one(id);
        }
        h.context_menu(|ui| self.row_menu(ui, row));
    }
}

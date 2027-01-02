use super::*;
impl Hub {
    pub(super) fn edges(&self, ui: &Ui, r: Rect) {
        use ResizeDirection::*;
        if ui.input(|i| i.viewport().maximized == Some(true)) {
            return;
        }
        let (w, h) = (r.width(), r.height());
        for (zone, dir, cursor) in [
            (rect(7., 0., w - 14., 4.), North, CursorIcon::ResizeVertical),
            (
                rect(7., h - 4., w - 14., 4.),
                South,
                CursorIcon::ResizeVertical,
            ),
            (
                rect(0., 7., 4., h - 14.),
                West,
                CursorIcon::ResizeHorizontal,
            ),
            (
                rect(w - 4., 7., 4., h - 14.),
                East,
                CursorIcon::ResizeHorizontal,
            ),
            (rect(0., 0., 7., 7.), NorthWest, CursorIcon::ResizeNwSe),
            (
                rect(w - 7., h - 7., 7., 7.),
                SouthEast,
                CursorIcon::ResizeNwSe,
            ),
            (rect(w - 7., 0., 7., 7.), NorthEast, CursorIcon::ResizeNeSw),
            (rect(0., h - 7., 7., 7.), SouthWest, CursorIcon::ResizeNeSw),
        ] {
            let res = ui
                .interact(zone, ui.id().with(("edge", dir as u8)), Sense::drag())
                .on_hover_cursor(cursor);
            if res.drag_started() {
                ui.ctx()
                    .send_viewport_cmd(ViewportCommand::BeginResize(dir));
            }
        }
    }
    pub(super) fn topbar(&mut self, ui: &mut Ui, s: Skin<'_>, r: Rect) {
        let c = s.c;
        let p = ui.painter().clone();
        let l = self.lang;
        let w = r.width();
        let y = r.center().y;
        p.rect_filled(r, 0, c.title);
        hline(&p, 0., w, r.bottom() - 0.5, c.stroke);
        let drag = ui.interact(r, ui.id().with("title"), Sense::click_and_drag());
        if drag.drag_started() {
            ui.ctx().send_viewport_cmd(ViewportCommand::StartDrag);
        }
        let max = ui.input(|i| i.viewport().maximized == Some(true));
        if drag.double_clicked() {
            ui.ctx().send_viewport_cmd(ViewportCommand::Maximized(!max));
        }
        let controls = r.right() - if cfg!(windows) { 120. } else { 0. };
        #[cfg(any(windows, target_os = "macos"))]
        let close = if self.tray.is_some() {
            ViewportCommand::Minimized(true)
        } else {
            ViewportCommand::Close
        };
        #[cfg(not(any(windows, target_os = "macos")))]
        let close = ViewportCommand::Close;
        let base = if cfg!(windows) { -72. } else { 0. };
        for (index, (col, symbol, cmd)) in [
            (0xff5f57, "×", close),
            (0xfebc2e, "−", ViewportCommand::Minimized(true)),
            (0x28c840, "+", ViewportCommand::Maximized(!max)),
        ]
        .into_iter()
        .enumerate()
        {
            let x = 26. + index as f32 * 20.;
            if cfg!(windows) {
                let i = [0, 2, 1][index];
                let b = rect(w - 38. * (i + 1) as f32, 0., 38., r.height() - 1.);
                let h = hit(ui, b, ("os", index));
                if h.hovered() {
                    p.rect_filled(b, 0, if index == 0 { c.red } else { c.track });
                }
                center(
                    &p,
                    b,
                    if index == 2 { "□" } else { symbol },
                    17.,
                    if index == 0 && h.hovered() {
                        Color32::WHITE
                    } else {
                        c.text
                    },
                );
                if h.clicked() {
                    ui.ctx().send_viewport_cmd(cmd);
                }
            } else {
                let h = hit(ui, centered(pos2(x, y), 18., 20.), ("os", index));
                p.circle_filled(pos2(x, y), 6., rgb(col));
                p.circle_stroke(
                    pos2(x, y),
                    5.8,
                    Stroke::new(0.5_f32, Color32::from_black_alpha(25)),
                );
                if ui.rect_contains_pointer(rect(15., y - 10., 62., 20.)) {
                    center(&p, h.rect, symbol, 11., Color32::from_black_alpha(160));
                }
                if h.clicked() {
                    ui.ctx().send_viewport_cmd(cmd);
                }
            }
        }
        if s.tool(
            ui,
            "side",
            rect(base + 86., 12., 28., 28.),
            "sidebar",
            !self.prefs.layout.show_sidebar,
            l.t("toolbar.collapseSidebar"),
        )
        .clicked()
        {
            self.prefs.layout.show_sidebar = !self.prefs.layout.show_sidebar;
        }
        s.icon(&p, "brand", base + 138., y - 0.5, 22., rgb(0x00aefa));
        let first = txt(
            &p,
            pos2(base + 156., y),
            Align2::LEFT_CENTER,
            "Jima's",
            strong(13.5),
            c.accent,
        );
        txt(
            &p,
            pos2(first.right() + 4., y),
            Align2::LEFT_CENTER,
            "SamplerHub",
            strong(13.5),
            c.text,
        );
        let wide = controls > 930.;
        let button_width = |key: &str, min: f32| {
            if !wide {
                34.
            } else if l.id == "zh-CN" {
                min
            } else {
                (40. + p
                    .layout_no_wrap(l.t(key).to_owned(), medium(12.), c.secondary)
                    .size()
                    .x
                    .ceil())
                .clamp(min, 173.)
            }
        };
        let pad_w = button_width("pad.title", 78.);
        let seq_w = button_width("sequencer.title", 103.);
        let panel = pad_w + seq_w;
        let start = controls - 182. - panel;
        let mid = ((start + base + 280.) * 0.5).max(310. + base);
        let text = if !self.busy.is_empty() {
            &self.busy
        } else if let Some(row) = &self.player.row {
            row.title()
        } else {
            l.t("toolbar.readyToPlay")
        };
        let max_width = (start - 300. - base).max(0.);
        if max_width > 65. {
            let size = p
                .layout_no_wrap(text.to_string(), medium(12.5), c.secondary)
                .size()
                .x
                .min(max_width - 20.);
            let x = mid - size / 2. + 5.;
            p.circle_filled(
                pos2(x - 10., y),
                2.6,
                if self.player.playing {
                    c.green
                } else if !self.busy.is_empty() {
                    c.accent
                } else {
                    c.muted.gamma_multiply(0.44)
                },
            );
            fit(
                &p,
                rect(x, y - 12., size + 2., 24.),
                text,
                medium(12.5),
                c.secondary,
            );
            if hit(ui, centered(pos2(mid, y), size + 26., 26.), "topstatus")
                .on_hover_text(if self.ingest.active() {
                    tr("点击停止分析")
                } else {
                    tr("曲库统计")
                })
                .clicked()
            {
                if self.ingest.active() {
                    self.ingest.cancel();
                } else {
                    self.open(Dialog::Stats);
                }
            }
        }
        p.rect_filled(
            rect(start, 12., panel, 28.),
            s.radius,
            if c.dark { c.track } else { rgb(0xe8e8eb) },
        );
        let mut x = start;
        for (kind, label, ico, bw) in [
            (Kind::Kit, "pad.title", "grid", pad_w),
            (Kind::Pattern, "sequencer.title", "equalizer", seq_w),
        ] {
            let b = rect(x, 12., bw, 28.);
            let h = hit(ui, b, ("studio", ico));
            let open = self.studio.float_open(kind);
            if h.hovered() || open {
                p.rect_filled(b.shrink(2.), 6, c.raised);
            }
            s.icon(&p, ico, x + if wide { 18. } else { 17. }, y, 14., c.accent);
            if wide {
                fit(
                    &p,
                    rect(x + 31., y - 12., bw - 35., 24.),
                    l.t(label),
                    medium(12.),
                    c.secondary,
                );
            }
            let resp = h.on_hover_text(l.t(label));
            if resp.clicked() {
                self.toggle_float(kind);
            }
            resp.context_menu(|ui| {
                if ui.button(l.t(label)).clicked() {
                    self.open_float(kind);
                    ui.close();
                }
                if ui
                    .checkbox(&mut self.studio.float_mut(kind).pinned, tr("置顶窗口"))
                    .changed()
                {
                    self.save_float(kind);
                    self.prefs_due = Some(Instant::now());
                    let pinned = self.studio.float(kind).pinned;
                    ui.ctx().send_viewport_cmd_to(
                        super::studio::tool_viewport_id(kind),
                        egui::ViewportCommand::WindowLevel(if pinned {
                            egui::WindowLevel::AlwaysOnTop
                        } else {
                            egui::WindowLevel::Normal
                        }),
                    );
                }
                if self.studio.float(kind).open && ui.button(tr("关闭窗口")).clicked() {
                    self.close_float(kind);
                    ui.close();
                }
            });
            x += bw;
        }
        vline(&p, x + 9., 17., 35., c.stroke);
        for (i, (ico, hint, mode)) in [
            ("speaker", "toolbar.togglePlayer", Dialog::Playback),
            ("question", "toolbar.help", Dialog::Help),
            ("book", "toolbar.docs", Dialog::Docs),
            ("layout", tr("布局定制"), Dialog::Layout),
            ("gearshape", "toolbar.settings", Dialog::Settings),
        ]
        .into_iter()
        .enumerate()
        {
            let active = if i == 0 {
                self.prefs.layout.show_player
            } else {
                self.dialog == mode
            };
            let b = rect(controls - 164. + i as f32 * 31., 12., 28., 28.);
            let h = s.tool(ui, ("toolbar", i), b, ico, active, l.t(hint));
            if h.clicked() {
                if i == 0 {
                    self.prefs.layout.show_player = !self.prefs.layout.show_player;
                } else {
                    self.open(mode);
                }
            } else if h.secondary_clicked() && i == 0 {
                self.open(Dialog::Playback);
            }
        }
    }

    pub(super) fn sidebar(&mut self, ui: &mut Ui, s: Skin<'_>, r: Rect) {
        let c = s.c;
        let l = self.lang;
        let p = ui.painter_at(r);
        let w = r.width();
        let y = r.top();
        p.rect_filled(r, 0, c.sidebar);
        vline(&p, r.right() - 0.5, y, r.bottom(), c.stroke);
        if s.button(
            ui,
            "addside",
            rect(10., y + 12., w - 21., 28.),
            "folderPlus",
            l.t("sidebar.addFolder"),
            false,
        )
        .clicked()
        {
            self.choose_folder();
        }
        let compact = r.height() < 514.;
        let tiny = r.height() < 398.;
        let nav_height = if tiny {
            24.
        } else if compact {
            27.
        } else {
            32.
        };
        let mut ny = y + if compact { 45. } else { 52. };
        let nav = [
            (Page::Library, "waveform", "sidebar.library"),
            (Page::Favorites, "heart", "sidebar.favorites"),
            (Page::Recent, "clock", "sidebar.recent"),
            (Page::Midi, "music", "sidebar.midi"),
            (Page::Scene, "layout", tr("影视场景")),
            (Page::Online, "cloud", "sidebar.onlineSample"),
            (Page::Stacks, "stack", "sidebar.stacks"),
            (Page::Ai, "sparkles", "sidebar.aiFinder"),
        ];
        for (pg, icon, title) in nav {
            if pg == Page::Scene && self.prefs.mode != 2 && self.page != Page::Scene {
                continue;
            }
            if pg == Page::Online && !self.prefs.show_online && self.page != Page::Online {
                continue;
            }
            let b = rect(8., ny, w - 17., nav_height - 2.);
            let active = self.page == pg
                && self.filter.category == 0
                && self.filter.folder.is_empty()
                && self.filter.playlist == 0;
            let h = hit(ui, b, ("nav", icon));
            if active || h.hovered() {
                p.rect_filled(
                    b,
                    s.radius.saturating_sub(1),
                    if active {
                        c.selected
                    } else {
                        tint(c.muted, 20)
                    },
                );
            }
            s.icon(&p, icon, 27., b.center().y, 16., c.accent);
            fit(
                &p,
                rect(45., ny, w - 58., b.height()),
                l.t(title),
                if active { strong(13.) } else { font(13.) },
                c.text,
            );
            if h.clicked() {
                self.navigate(pg);
            }
            h.context_menu(|ui| {
                if pg == Page::Recent && ui.button(tr("清空最近播放")).clicked() {
                    self.backend.edit(Operation::ClearRecent);
                    ui.close();
                }
                if ui.button(l.t("sidebar.onlineSample")).clicked() {
                    self.navigate(Page::Online);
                    ui.close();
                }
                if ui.button(tr("曲库统计")).clicked() {
                    self.open(Dialog::Stats);
                    ui.close();
                }
                if ui.button(tr("曲库工具")).clicked() {
                    self.open(Dialog::Tools);
                    ui.close();
                }
            });
            ny += nav_height;
        }
        let y0 = ny + 7.5;
        hline(&p, 0., w, y0, c.stroke);
        let info = self.data.info.clone();
        let has_lists = !info.lists.is_empty();
        let bottom = r.bottom() - if compact { 0. } else { 37. };
        let available = (bottom - y0 - 37.).max(0.);
        let reserved = if has_lists { 160_f32 } else { 116_f32 }.min((available * 0.48).max(42.));
        let split = (bottom - reserved).max(y0 + 37.).min(bottom);
        let header = rect(10., y0 + 6., w - 112., 31.);
        let toggle = hit(ui, header, "navtoggle");
        s.icon(
            &p,
            if self.nav_open {
                "chevronDown"
            } else {
                "chevronRight"
            },
            23.,
            y0 + 22.,
            12.,
            c.muted,
        );
        txt(
            &p,
            pos2(50., y0 + 22.),
            Align2::LEFT_CENTER,
            if self.nav_files {
                l.t("sidebar.files")
            } else {
                l.t("sidebar.categories")
            },
            medium(11.5),
            c.muted,
        );
        if toggle.clicked() {
            self.nav_open = !self.nav_open;
        }
        let change = hit(ui, rect(w - 106., y0 + 8., 25., 27.), "swapnav");
        if change.hovered() || self.nav_files || !info.roots.is_empty() {
            s.icon(
                &p,
                if self.nav_files { "grid" } else { "folder" },
                w - 93.,
                y0 + 22.,
                14.,
                c.muted,
            );
        }
        if change.on_hover_text(tr("切换分类 / 文件夹")).clicked() {
            self.nav_files = !self.nav_files;
            self.nav_open = true;
            self.nav_scroll = 0.;
        }
        let expand = hit(ui, rect(w - 82., y0 + 8., 77., 27.), "expandcats");
        let groups = || {
            CATEGORIES
                .iter()
                .filter(|c| c.parent == 0 && c.id != 106)
                .map(|c| c.id)
        };
        let expanded_all = groups().all(|id| self.expanded.contains(&id));
        let label = if self.nav_files {
            tr("刷新")
        } else if expanded_all {
            tr("收起全部")
        } else {
            tr("展开全部")
        };
        let tone = if expand.hovered() { c.accent } else { c.muted };
        let text = l.t(label);
        if p.layout_no_wrap(text.into(), font(11.5), tone).size().x > 70. || w < 228. {
            s.icon(
                &p,
                if self.nav_files {
                    "refresh"
                } else if expanded_all {
                    "chevronUp"
                } else {
                    "chevronDown"
                },
                w - 25.,
                y0 + 22.,
                14.,
                tone,
            );
        } else {
            right(&p, w - 15., y0 + 22., text, 11.5, tone);
        }
        let expand = expand.on_hover_text(text);
        if expand.clicked() {
            if self.nav_files {
                self.import(info.roots.iter().map(PathBuf::from).collect());
            } else if expanded_all {
                self.expanded.clear();
            } else {
                self.expanded = groups().collect();
            }
        }
        let tree = rect(0., y0 + 37., w - 1., split - y0 - 37.);
        if self.nav_open && tree.height() > 0. {
            let mut child = ui.new_child(UiBuilder::new().id_salt("tree").max_rect(tree));
            child.set_clip_rect(tree);
            let ui = &child;
            let p = ui.painter_at(tree);
            if self.nav_files {
                let folders = &info.folders;
                scroll(
                    ui,
                    tree,
                    "folders",
                    &mut self.nav_scroll,
                    folders.len() as f32 * 28.,
                    c,
                );
                let start = (self.nav_scroll / 28.).floor() as usize;
                for (i, (path, n)) in folders
                    .iter()
                    .enumerate()
                    .skip(start)
                    .take((tree.height() / 28.).ceil() as usize + 1)
                {
                    let b = rect(
                        7.,
                        tree.top() + i as f32 * 28. - self.nav_scroll,
                        w - 16.,
                        28.,
                    );
                    if !tree.intersects(b) || b.center().y > tree.bottom() + 2. {
                        continue;
                    }
                    let h = hit(ui, b, ("folder", i));
                    if h.hovered() || self.filter.folder == path.as_str() {
                        p.rect_filled(b, 6, c.selected);
                    }
                    s.icon(&p, "folder", 23., b.center().y, 16., c.accent);
                    fit(
                        &p,
                        rect(39., b.top(), w - 90., 28.),
                        path.rsplit(['\\', '/']).next().unwrap_or(path),
                        font(12.5),
                        c.text,
                    );
                    right(&p, w - 12., b.center().y, n.to_string(), 11., c.muted);
                    if h.on_hover_text(path.as_str()).clicked() {
                        self.navigate(Page::Library);
                        self.filter.folder = path.clone();
                        self.refresh(true);
                    }
                }
                if folders.is_empty() {
                    center(&p, tree, l.t("sidebar.addFolder"), 12., c.muted);
                }
            } else {
                let visible: Vec<_> = CATEGORIES
                    .iter()
                    .filter(|cat| cat.parent == 0 || self.expanded.contains(&cat.parent))
                    .collect();
                scroll(
                    ui,
                    tree,
                    "cats",
                    &mut self.nav_scroll,
                    visible.len() as f32 * 28.,
                    c,
                );
                for (i, cat) in visible.iter().enumerate() {
                    let parent = cat.parent == 0;
                    let b = rect(
                        7.,
                        tree.top() + i as f32 * 28. - self.nav_scroll,
                        w - 11.,
                        28.,
                    );
                    if !tree.intersects(b) || b.center().y > tree.bottom() + 2. {
                        continue;
                    }
                    let mid = b.center().y;
                    let h = hit(ui, b, ("cat", cat.id));
                    let active = self.filter.category == cat.id;
                    if h.hovered() || active {
                        p.rect_filled(b, 6, if active { c.wash() } else { tint(c.muted, 19) });
                    }
                    let can_expand = parent && cat.id != 106;
                    if can_expand {
                        let expanded = self.expanded.contains(&cat.id);
                        s.icon(
                            &p,
                            if expanded {
                                "chevronDown"
                            } else {
                                "chevronRight"
                            },
                            18.,
                            mid,
                            12.,
                            c.muted.gamma_multiply(0.7),
                        );
                    }
                    let x = if parent { 43.5 } else { 48. };
                    s.icons
                        .category(&p, cat.name, pos2(x, mid), 14., category_color(cat.id));
                    fit(
                        &p,
                        rect(x + 18., b.top(), w - 109., 28.),
                        cat.name,
                        font(12.5),
                        if active { c.accent } else { c.text },
                    );
                    let n = info.count(cat.id);
                    if n > 0 {
                        let label = if n >= 10000 && self.prefs.compact_numbers {
                            format!("{}k", (n + 500) / 1000)
                        } else if n >= 1000 && self.prefs.compact_numbers {
                            format!("{:.1}", n as f32 / 1000.)
                                .trim_end_matches(".0")
                                .to_string()
                                + "k"
                        } else {
                            pretty_count(n)
                        };
                        right(&p, w - 12., mid, label, 11.5, c.muted);
                    }
                    if h.clicked() {
                        if can_expand && h.interact_pointer_pos().is_some_and(|q| q.x < 34.) {
                            if !self.expanded.remove(&cat.id) {
                                self.expanded.insert(cat.id);
                            }
                        } else {
                            self.navigate(Page::Library);
                            if !active {
                                self.filter.category = cat.id;
                            }
                            if can_expand {
                                self.expanded.insert(cat.id);
                            }
                            self.refresh(true);
                        }
                    }
                }
            }
        }
        if bottom - split >= 30. {
            let lists_rect = rect(0., split, w - 1., bottom - split);
            let mut area = ui.new_child(UiBuilder::new().id_salt("sets").max_rect(lists_rect));
            area.set_clip_rect(lists_rect);
            let ui = &area;
            let p = ui.painter_at(lists_rect);
            let smart = info.lists.iter().filter(|v| v.smart.is_some()).count();
            let height = 84. + (info.lists.len() + usize::from(smart == 0)) as f32 * 31.;
            scroll(ui, lists_rect, "sets", &mut self.list_scroll, height, c);
            let mut y = split - self.list_scroll;
            for (is_smart, key, new) in [
                (true, "sidebar.smartFolders", Dialog::NewSmart),
                (false, "sidebar.playlists", Dialog::NewList),
            ] {
                hline(&p, 0., w, y + 0.5, c.stroke);
                txt(
                    &p,
                    pos2(18., y + 22.),
                    Align2::LEFT_CENTER,
                    l.t(key),
                    medium(11.5),
                    c.muted,
                );
                if s.tool(
                    ui,
                    ("addlist", is_smart),
                    rect(w - 44., y + 8., 28., 28.),
                    "plus",
                    false,
                    l.t(key),
                )
                .clicked()
                {
                    self.open(new);
                }
                y += 42.;
                if is_smart && smart == 0 {
                    let h = hit(ui, rect(9., y, w - 20., 31.), "newsmart");
                    left(
                        &p,
                        28.,
                        y + 12.,
                        l.t("sidebar.noSmartFolders"),
                        11.5,
                        if h.hovered() { c.accent } else { c.muted },
                    );
                    if h.clicked() {
                        self.open(new);
                    }
                    y += 31.;
                }
                for list in info.lists.iter().filter(|v| v.smart.is_some() == is_smart) {
                    let b = rect(8., y, w - 18., 30.);
                    let id = list.id;
                    let h = hit(ui, b, ("list", id));
                    if h.hovered() || self.filter.playlist == id {
                        p.rect_filled(b, 6, c.selected);
                    }
                    s.icon(
                        &p,
                        if is_smart { "sparkles" } else { "list" },
                        27.,
                        y + 15.,
                        14.,
                        c.accent,
                    );
                    fit(
                        &p,
                        rect(44., y, w - 98., 30.),
                        &list.name,
                        font(12.5),
                        c.text,
                    );
                    if !is_smart {
                        right(&p, w - 17., y + 15., list.total.to_string(), 11., c.muted);
                    }
                    if h.clicked() {
                        self.navigate(Page::Library);
                        self.filter = list.smart.clone().unwrap_or(Filter {
                            playlist: id,
                            sort: Sort::Manual,
                            ..Default::default()
                        });
                        self.refresh(true);
                    }
                    h.context_menu(|ui| {
                        if ui.button(l.t("sidebar.rename")).clicked() {
                            self.open(Dialog::Rename);
                            self.list_id = id;
                            self.input = list.name.clone();
                            ui.close();
                        }
                        if !is_smart && ui.button(l.t("sidebar.exportM3U")).clicked() {
                            self.export_playlist(id);
                            ui.close();
                        }
                        if is_smart && ui.button(tr("替换为当前筛选")).clicked() {
                            self.backend
                                .edit(Operation::UpdateFilter(id, self.filter.clone()));
                            ui.close();
                        }
                        if ui.button(l.t("sidebar.delete")).clicked() {
                            self.backend.edit(Operation::Delete(id));
                            if self.filter.playlist == id {
                                self.navigate(Page::Library);
                            }
                            ui.close();
                        }
                    });
                    y += 31.;
                }
            }
        }
        if !compact {
            hline(&p, 0., w, bottom + 0.5, c.stroke);
            left(
                &p,
                16.,
                bottom + 19.,
                "SamplerHub",
                11.5,
                c.muted.gamma_multiply(0.64),
            );
            let vr = rect(w - 68., bottom + 11., 50., 16.);
            p.rect_filled(vr, 5, c.raised);
            txt(
                &p,
                vr.center(),
                Align2::CENTER_CENTER,
                concat!("v", env!("CARGO_PKG_VERSION")),
                FontId::monospace(10.),
                c.muted,
            );
            if hit(ui, rect(4., bottom, w - 8., 36.), "about").clicked() {
                self.open(Dialog::Stats);
            }
        }
        let resize = ui
            .interact(
                rect(w - 3., r.top(), 6., r.height()),
                ui.id().with("side_resize"),
                Sense::drag(),
            )
            .on_hover_cursor(CursorIcon::ResizeHorizontal)
            .on_hover_text(tr("拖动调整侧栏宽度"));
        if resize.dragged() {
            self.prefs.layout.sidebar =
                (self.prefs.layout.sidebar + resize.drag_delta().x).clamp(190., 360.);
        }
        if resize.hovered() || resize.dragged() {
            p.rect_filled(
                rect(w - 1.5, r.top() + 1., 2., r.height() - 2.),
                1,
                c.accent,
            );
        }
    }
}
impl Hub {
    pub(super) fn playerbar(&mut self, ui: &Ui, s: Skin<'_>, r: Rect) {
        let p = ui.painter_at(r);
        let c = s.c;
        let l = self.lang;
        let w = r.width();
        let top = r.top();
        let h = r.height();
        let y = top + h * 0.5;
        let resize = ui
            .interact(
                rect(0., top - 3., w, 7.),
                ui.id().with("player_resize"),
                Sense::drag(),
            )
            .on_hover_cursor(CursorIcon::ResizeVertical)
            .on_hover_text(tr("拖动调整播放栏高度"));
        if resize.dragged() {
            self.prefs.layout.player =
                (self.prefs.layout.player - resize.drag_delta().y).clamp(56., 110.);
        }
        p.rect_filled(r, 0, c.bg);
        hline(&p, 0., w, top + 0.5, c.border);
        if resize.hovered() || resize.dragged() {
            p.rect_filled(rect(w * 0.5 - 26., top - 1., 52., 3.), 2, c.accent);
        }
        for (i, (x, icon, help)) in [
            (40., "backward", "player.prev"),
            (
                80.,
                if self.player.playing { "pause" } else { "play" },
                "player.play",
            ),
            (118., "forward", "player.next"),
        ]
        .into_iter()
        .enumerate()
        {
            let b = centered(pos2(x, y), 34., 34.);
            let resp = hit(ui, b, ("transport", i));
            if resp.hovered() {
                p.circle_filled(b.center(), 17., c.track);
            }
            s.icon(&p, icon, x, y, if i == 1 { 23. } else { 18. }, c.text);
            if resp.on_hover_text(l.t(help)).clicked() {
                match i {
                    0 => self.step(-1),
                    1 => self.toggle_play(),
                    _ => self.step(1),
                }
            }
        }
        let xr = w - 257.;
        let x = 158.;
        let row = self.player.row.clone();
        let playing = row
            .as_ref()
            .map_or(l.t("toolbar.readyToPlay"), |r| r.title());
        let b = rect(x, top + 3., (xr - x - 92.).max(50.), 24.);
        fit(
            &p,
            b,
            playing,
            medium(12.5),
            if row.is_some() { c.text } else { c.muted },
        );
        if hit(ui, b, "now").clicked()
            && let Some(r) = &row
        {
            self.details(r.clone());
        }
        if row.is_some() {
            let rate = rect(xr - 87., top + 3., 86., 21.);
            let resp = hit(ui, rate, "rate");
            right(
                &p,
                xr,
                rate.center().y,
                format!(
                    "{:.2}×   {:+.0} st",
                    self.prefs.preview_speed, self.prefs.preview_pitch
                ),
                11.,
                if resp.hovered() { c.accent } else { c.muted },
            );
            if resp.clicked() {
                self.open(Dialog::Playback);
            }
        }
        let wr = rect(x, top + 26., xr - x, (h - 43.).max(16.));
        let seek = drag_hit(ui, wr, "playerseek");
        let wf = row
            .as_ref()
            .and_then(|r| self.wave(r.id))
            .unwrap_or_default();
        wave(
            &p,
            wr,
            &wf,
            self.player.progress,
            seek.hover_pos().map(|q| q.x),
            c,
        );
        if (seek.clicked() || seek.dragged())
            && let Some(t) = at_ratio(&seek)
        {
            self.seek(t);
        }
        let time = row.as_ref().map_or(0., |r| r.duration);
        let time_y = top + h - 10.;
        left(
            &p,
            x,
            time_y,
            duration(time * self.player.progress),
            11.,
            c.muted,
        );
        right(&p, xr, time_y, duration(time), 11., c.muted);
        if let (Some(a), end) = self.player.ab {
            p.rect_filled(
                rect(
                    x + a * wr.width(),
                    wr.top(),
                    (end.unwrap_or(1.) - a) * wr.width(),
                    wr.height(),
                ),
                3,
                c.wash(),
            );
        }
        let repeat = s.tool(
            ui,
            "repeat",
            centered(pos2(w - 219., y), 30., 28.),
            "repeat",
            self.prefs.looping,
            l.t("player.loop"),
        );
        if repeat.clicked() {
            self.prefs.looping = !self.prefs.looping;
        }
        if repeat.secondary_clicked() {
            self.open(Dialog::Playback);
        }
        let volume = rect(w - 195., y - 14., 171., 28.);
        p.rect_filled(volume, s.radius, c.track);
        let mute = hit(ui, rect(volume.left() + 2., y - 14., 30., 28.), "mute");
        s.icon(
            &p,
            "speaker",
            w - 178.,
            y,
            16.,
            if self.player.muted {
                c.red
            } else {
                c.secondary
            },
        );
        if self.player.muted {
            line(&p, pos2(w - 185., y + 6.), pos2(w - 171., y - 6.), c.red);
        }
        if mute.clicked() {
            self.player.muted = !self.player.muted;
        }
        let slider = rect(w - 159., y - 12., 88., 24.);
        let h = drag_hit(ui, slider, "volume");
        if (h.dragged() || h.clicked() || h.is_pointer_button_down_on())
            && let Some(v) = at_ratio(&h)
        {
            self.prefs.volume = v;
            self.player.muted = false;
        }
        if h.hovered() {
            self.prefs.volume =
                (self.prefs.volume + ui.input(|i| i.smooth_scroll_delta.y) * 0.002).clamp(0., 1.);
        }
        let v = if self.player.muted {
            0.
        } else {
            self.prefs.volume
        };
        let vx = slider.left() + v * slider.width();
        p.rect_filled(
            rect(slider.left(), y - 2., slider.width(), 4.),
            3,
            tint(c.muted, 70),
        );
        p.rect_filled(
            rect(slider.left(), y - 2., v * slider.width(), 4.),
            3,
            c.accent,
        );
        let knob = centered(pos2(vx, y), 14., 14.);
        shadow(&p, knob, 7, 50);
        p.circle_filled(knob.center(), 7., Color32::WHITE);
        txt(
            &p,
            pos2(w - 46., y),
            Align2::CENTER_CENTER,
            format!("{:.0}%", v * 100.),
            medium(11.5),
            c.muted,
        );
    }
}

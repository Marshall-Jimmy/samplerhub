use super::*;
use std::path::Path;

pub fn reveal(path: &Path) -> anyhow::Result<()> {
    if offscreen::active() {
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    std::process::Command::new("open")
        .arg("-R")
        .arg(path)
        .spawn()?;
    #[cfg(windows)]
    std::process::Command::new("explorer.exe")
        .arg(format!("/select,{}", path.display()))
        .spawn()?;
    #[cfg(not(any(target_os = "macos", windows)))]
    std::process::Command::new("xdg-open")
        .arg(path.parent().unwrap_or(path))
        .spawn()?;
    Ok(())
}
impl Hub {
    pub(super) fn select_one(&mut self, id: i64) {
        self.selected.clear();
        self.selected.insert(id);
        self.focus = Some(id);
        self.anchor = Some(id);
    }
    pub(super) fn choose_folder(&mut self) {
        if let Some(paths) = offscreen::FileDialog::new()
            .set_title(tr("添加采样文件夹"))
            .pick_folders()
        {
            self.import(paths);
        }
    }
    pub(super) fn choose_files(&mut self) {
        if let Some(paths) = offscreen::FileDialog::new()
            .add_filter(
                tr("音频 / MIDI"),
                &samplerhub::import::EXT.split(',').collect::<Vec<_>>(),
            )
            .pick_files()
        {
            self.import(paths);
        }
    }
    pub(super) fn drag_selected(&mut self) {
        self.drag_paths = self
            .data
            .rows
            .iter()
            .filter(|r| self.selected.contains(&r.id))
            .map(|r| PathBuf::from(&r.path))
            .collect();
        self.drag_internal = true;
        self.drag_ticks = 0;
    }
    fn native_drag_now(&mut self, frame: &eframe::Frame) {
        if self.drag_paths.is_empty() {
            return;
        }
        self.drag_internal = false;
        self.drag_ticks = 0;
        let paths: Vec<PathBuf> = std::mem::take(&mut self.drag_paths)
            .into_iter()
            .filter(|p| p.is_file())
            .collect();
        if paths.is_empty() {
            return;
        }
        // Guard in-library files so releasing them back into our own windows is
        // always treated as an internal drop, never as a new file import.
        let in_lib: std::collections::HashSet<PathBuf> = self
            .data
            .all
            .iter()
            .map(|r| PathBuf::from(&r.path))
            .collect();
        let own: std::collections::HashSet<PathBuf> = paths
            .iter()
            .filter(|p| in_lib.contains(*p))
            .cloned()
            .collect();
        if !own.is_empty() {
            let guard = self
                .own_drag_guard
                .get_or_insert_with(|| (std::collections::HashSet::new(), Instant::now()));
            guard.0.extend(own);
            // Generous window covering the blocking OLE DoDragDrop call.
            guard.1 = Instant::now() + Duration::from_secs(180);
        }
        #[cfg(any(windows, target_os = "macos"))]
        {
            let r = drag::start_drag(
                frame,
                drag::DragItem::Files(paths),
                drag::Image::Raw(include_bytes!("../../assets/tray-32.png").to_vec()),
                |_, _| {},
                drag::Options::default(),
            );
            if let Err(e) = r {
                eprintln!("drag out: {e}");
            }
        }
        #[cfg(not(any(windows, target_os = "macos")))]
        {
            let _ = frame;
            if let Err(e) = reveal(&paths[0]) {
                self.notice(e.to_string());
            }
        }
        if let Some(g) = &mut self.own_drag_guard {
            g.1 = Instant::now() + Duration::from_secs(8);
        }
    }
    fn split_own_drag(&mut self, paths: Vec<PathBuf>) -> (Vec<PathBuf>, Vec<PathBuf>) {
        if self
            .own_drag_guard
            .as_ref()
            .is_some_and(|(_, until)| Instant::now() > *until)
        {
            self.own_drag_guard = None;
        }
        let mut foreign = Vec::new();
        let mut own = Vec::new();
        for p in paths {
            let is_own = self
                .own_drag_guard
                .as_mut()
                .is_some_and(|(set, _)| set.remove(&p));
            if is_own {
                own.push(p);
            } else {
                foreign.push(p);
            }
        }
        if self
            .own_drag_guard
            .as_ref()
            .is_some_and(|(set, _)| set.is_empty())
        {
            self.own_drag_guard = None;
        }
        (foreign, own)
    }
    fn draw_drag_chip(&self, ctx: &Context, pos: Pos2) {
        if self.drag_paths.is_empty() {
            return;
        }
        let text = if self.drag_paths.len() == 1 {
            self.drag_paths[0]
                .file_stem()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_default()
        } else {
            format!("{} 个采样", self.drag_paths.len())
        };
        let painter = ctx.layer_painter(egui::LayerId::new(
            egui::Order::Tooltip,
            egui::Id::new("internal_drag_chip"),
        ));
        let g = painter.layout_no_wrap(text.clone(), medium(12.), Color32::WHITE);
        let w = g.size().x + 34.;
        let r = rect(pos.x + 16., pos.y - 44., w, 30.);
        painter.rect_filled(r.translate(vec2(0., 2.)), 8, Color32::from_black_alpha(40));
        painter.rect_filled(r, 8, Color32::from_rgba_unmultiplied(38, 40, 48, 236));
        painter.circle_filled(pos2(r.left() + 13., r.center().y), 3., self.colors.accent);
        painter.galley(
            r.min + vec2(23., (r.height() - g.size().y) * 0.5),
            g,
            Color32::WHITE,
        );
    }
    pub(super) fn update_drag(&mut self, ctx: &Context, frame: Option<&eframe::Frame>) {
        if self.drag_internal {
            self.drag_ticks += 1;
            let root_r = ctx.content_rect();
            let hover = ctx.input(|i| i.pointer.hover_pos());
            // When the cursor leaves this HWND, winit sends PointerGone so
            // `hover_pos()` becomes None (last_pos stays stale). Treat gone as
            // outside once the drag has had a few frames to establish.
            let outside = match hover {
                Some(p) => !root_r.contains(p),
                None => self.drag_ticks > 3,
            };
            if outside {
                if let Some(frame) = frame {
                    // Pointer left the main window (independent tool window or
                    // external app): hand off to OS drag, guarded against self-import.
                    self.drag_internal = false;
                    self.drag_ticks = 0;
                    self.native_drag_now(frame);
                } else {
                    self.drag_paths.clear();
                    self.drag_internal = false;
                    self.drag_ticks = 0;
                }
                return;
            }
            if let Some(p) = hover {
                self.draw_drag_chip(ctx, p);
                let painter = ctx.layer_painter(egui::LayerId::new(
                    egui::Order::Tooltip,
                    egui::Id::new("internal_drag_highlight"),
                ));
                for k in [Kind::Kit, Kind::Pattern, Kind::Stack, Kind::Scene] {
                    let show = if matches!(k, Kind::Kit | Kind::Pattern) {
                        ctx.embed_viewports() && self.studio.float(k).open
                    } else {
                        self.page.kind() == Some(k)
                    };
                    if !show {
                        continue;
                    }
                    for r in &self.studio.slot_rects[k as usize] {
                        if r.contains(p) {
                            painter.rect_stroke(
                                *r,
                                8,
                                Stroke::new(2.0_f32, self.colors.accent),
                                StrokeKind::Inside,
                            );
                        }
                    }
                }
            }
            let released = ctx.input(|i| i.pointer.any_released())
                || (self.drag_ticks > 5 && !ctx.input(|i| i.pointer.primary_down()));
            if released {
                let paths = std::mem::take(&mut self.drag_paths);
                self.drag_internal = false;
                self.drag_ticks = 0;
                let mut handled = false;
                if !paths.is_empty()
                    && let Some(p) = hover
                {
                    if ctx.embed_viewports() {
                        for k in [Kind::Kit, Kind::Pattern] {
                            if self.studio.float(k).open && self.studio.float(k).rect.contains(p) {
                                self.studio_drop(k, ctx, paths.clone());
                                handled = true;
                                break;
                            }
                        }
                    }
                    if !handled && let Some(k) = self.page.kind() {
                        let on_slot = self.studio.slot_rects[k as usize]
                            .iter()
                            .any(|r| r.contains(p));
                        let on_lib_drawer = self.studio.drawer_for.is_none()
                            && self.studio.drawer == studio::Drawer::Library;
                        if on_slot || on_lib_drawer {
                            self.studio_drop(k, ctx, paths);
                            handled = true;
                        }
                    }
                }
                // Released elsewhere (library rows, search, empty space): silent
                // no-op. Never import, never show a toast.
                let _ = handled;
                ctx.request_repaint();
            }
            return;
        }
        if !self.drag_paths.is_empty() {
            if let Some(frame) = frame {
                self.native_drag_now(frame);
            } else {
                self.drag_paths.clear();
            }
        }
    }
    pub(super) fn handle_root_drop(&mut self, ctx: &Context, dropped: Vec<PathBuf>) {
        if dropped.is_empty() {
            return;
        }
        let (foreign, own) = self.split_own_drag(dropped);
        if !foreign.is_empty() {
            if self.dialog == Dialog::Similar {
                self.external_similar(foreign[0].clone());
            } else if let Some(k) = self.drop_target(ctx) {
                self.studio_drop(k, ctx, foreign);
            } else {
                self.ingest.quiet = true;
                self.import(foreign);
            }
        }
        if !own.is_empty() {
            // Library samples dropped back onto our main window: never import and
            // never prompt. Assign only when released on an explicit studio slot.
            let at = ctx.input(|i| i.pointer.hover_pos().or_else(|| i.pointer.latest_pos()));
            if let Some(p) = at {
                if let Some(k) = self.page.kind() {
                    let on_slot = self.studio.slot_rects[k as usize]
                        .iter()
                        .any(|r| r.contains(p));
                    if on_slot {
                        self.studio_drop(k, ctx, own);
                        return;
                    }
                }
                if ctx.embed_viewports() {
                    for k in [Kind::Kit, Kind::Pattern] {
                        if self.studio.float(k).open
                            && self.studio.float(k).rect.contains(p)
                            && self.studio.slot_rects[k as usize]
                                .iter()
                                .any(|r| r.contains(p))
                        {
                            self.studio_drop(k, ctx, own);
                            return;
                        }
                    }
                }
            }
        }
    }
    pub(super) fn export_playlist(&mut self, id: i64) {
        let Some(path) = offscreen::FileDialog::new()
            .set_file_name("SamplerHub.m3u8")
            .save_file()
        else {
            return;
        };
        self.backend.job(move |db| {
            let view = db.index.search(&Filter {
                playlist: id,
                sort: Sort::Manual,
                ..Default::default()
            });
            let mut out = String::from("#EXTM3U\n");
            for row in view.rows.iter() {
                out.push_str(&format!(
                    "#EXTINF:{},{}\n{}\n",
                    row.duration.round(),
                    row.name.replace(['\n', '\r'], ""),
                    row.path.replace(['\n', '\r'], "")
                ));
            }
            std::fs::write(&path, out)?;
            Ok(Reply::Notice(format!("已导出 {} 项", view.rows.len())))
        });
    }
    pub(super) fn row_menu(&mut self, ui: &mut Ui, row: &Row) {
        ui.set_min_width(174.);
        let l = self.lang;
        let ids = self.selected.iter().copied().collect::<Vec<_>>();
        self.send_menu(ui, row);
        if ui.button(tr("试听")).clicked() {
            self.play(row.clone(), 0.);
            ui.close();
        }
        if ui.button(tr("查看详情 / 编辑标签")).clicked() {
            self.details(row.clone());
            ui.close();
        }
        if ui
            .button(if row.favorite {
                tr("取消收藏")
            } else {
                tr("加入收藏")
            })
            .clicked()
        {
            self.backend
                .edit(Operation::Edit(ids.clone(), Edit::Favorite(!row.favorite)));
            ui.close();
        }
        if ui.button(l.t("similar.title")).clicked() {
            self.show_matches(Seed::Library(row.id, "audio"));
            ui.close();
        }
        ui.separator();
        if ui.button(l.t("library.batch.addTag")).clicked() {
            self.open(Dialog::Tags);
            ui.close();
        }
        ui.menu_button(l.t("library.batch.addToList"), |ui| {
            for list in self.data.info.lists.iter().filter(|l| l.smart.is_none()) {
                if ui.button(&list.name).clicked() {
                    self.backend
                        .edit(Operation::Edit(ids.clone(), Edit::AddTo(list.id)));
                    ui.close();
                }
            }
            if ui.button(l.t("sidebar.newPlaylist")).clicked() {
                self.open(Dialog::NewList);
                ui.close();
            }
        });
        if self.filter.playlist != 0 {
            let list = self.filter.playlist;
            if ui.button(tr("从播放列表移除")).clicked() {
                self.backend
                    .edit(Operation::Edit(ids.clone(), Edit::RemoveFrom(list)));
                ui.close();
            }
            for (label, d) in [(tr("向上移动"), -1), (tr("向下移动"), 1)] {
                if ui.button(label).clicked() {
                    self.backend.edit(Operation::Move(list, row.id, d));
                    ui.close();
                }
            }
        }
        ui.menu_button(l.t("library.batch.moveCategory"), |ui| {
            for group in CATEGORIES.iter().filter(|cat| cat.parent == 0) {
                ui.menu_button(group.name, |ui| {
                    for cat in CATEGORIES
                        .iter()
                        .filter(|cat| cat.parent == group.id || cat.id == group.id)
                    {
                        if ui.button(cat.name).clicked() {
                            self.backend
                                .edit(Operation::Edit(ids.clone(), Edit::Category(cat.id)));
                            ui.close();
                        }
                    }
                });
            }
        });
        ui.separator();
        if ui.button(tr("在文件夹中显示")).clicked() {
            if let Err(e) = reveal(row.file()) {
                self.notice(e.to_string());
            }
            ui.close();
        }
        if ui.button(tr("复制文件路径")).clicked() {
            ui.ctx().copy_text(row.path.clone());
            ui.close();
        }
        if ui.button(tr("导出所选文件")).clicked() {
            self.open(Dialog::Tools);
            ui.close();
        }
        if ui
            .button(RichText::new(tr("从曲库移除")).color(self.colors.red))
            .clicked()
        {
            self.open(Dialog::Remove);
            ui.close();
        }
    }
    pub(super) fn step(&mut self, delta: isize) {
        let rows = self.data.rows.clone();
        if rows.is_empty() {
            return;
        }
        let at = self
            .focus
            .or_else(|| self.player.row.as_ref().map(|s| s.id))
            .and_then(|id| rows.iter().position(|s| s.id == id));
        let index = at.map_or(0, |i| {
            (i as isize + delta).rem_euclid(rows.len() as isize) as usize
        });
        let row = rows[index].clone();
        self.select_one(row.id);
        if self.detail.is_some() {
            self.details(row.clone());
        }
        if self.prefs.auto_play || self.player.playing {
            self.play(row, 0.);
        }
        let h = match self.prefs.view {
            View::List => self.prefs.layout.row,
            View::Wave => self.prefs.layout.row + 14.,
            View::Grid => 216.,
        };
        let y = (index / self.viewport_cols.max(1)) as f32 * h;
        let height = self.viewport_height.max(h);
        if y < self.scroll {
            self.scroll = y;
        } else if y + h > self.scroll + height {
            self.scroll = (y + h - height).max(0.);
        }
    }
    pub(super) fn batch(&mut self, ui: &Ui, s: Skin<'_>, view: Rect) {
        let b = centered(pos2(view.center().x, view.bottom() - 31.), 380., 48.);
        let c = s.c;
        let p = ui.painter_at(view);
        shadow(&p, b, 13, 36);
        frame(&p, b, 13, c.raised, c.stroke);
        left(
            &p,
            b.left() + 14.,
            b.center().y,
            format!("已选 {} 项", self.selected.len()),
            12.5,
            c.text,
        );
        for (i, (ico, help)) in [
            ("heart", tr("加入收藏")),
            ("tag", tr("添加标签")),
            ("list", tr("播放列表")),
            ("download", tr("导出")),
            ("trash", tr("从曲库移除")),
            ("xmark", tr("取消选择")),
        ]
        .into_iter()
        .enumerate()
        {
            let rr = rect(b.right() - 241. + i as f32 * 39., b.top() + 8., 32., 32.);
            if s.tool(ui, ("batch", i), rr, ico, false, help).clicked() {
                match i {
                    0 => self.backend.edit(Operation::Edit(
                        self.selected.iter().copied().collect(),
                        Edit::Favorite(true),
                    )),
                    1 => self.open(Dialog::Tags),
                    2 => self.open(Dialog::NewList),
                    3 => self.open(Dialog::Tools),
                    4 => self.open(Dialog::Remove),
                    _ => self.selected.clear(),
                }
            }
        }
    }
    pub(super) fn keyboard(&mut self, ctx: &Context) {
        if ctx.input(|i| i.key_pressed(Key::Escape)) {
            if self.dialog != Dialog::None {
                if self.dialog == Dialog::Layout
                    && let Some(backup) = self.layout_backup.take()
                {
                    self.prefs.layout = backup;
                }
                self.dialog = Dialog::None;
            } else if self.studio.drawer != studio::Drawer::None {
                self.studio.drawer = studio::Drawer::None;
            } else if self.page.kind().is_some() {
                self.navigate(Page::Library);
            } else if self.detail.is_some() {
                self.detail = None;
            } else if self.similar.is_some() {
                self.similar = None;
                self.refresh(true);
            } else {
                self.selected.clear();
            }
            return;
        }
        if self.dialog != Dialog::None || ctx.wants_keyboard_input() {
            return;
        }
        if ctx.embed_viewports()
            && let Some(k) = self
                .studio
                .front
                .filter(|k| self.studio.float(*k).open && !self.studio.float(*k).minimized)
        {
            self.studio_keys(ctx, k);
            return;
        }
        if let Some(k) = self.page.kind() {
            self.studio_keys(ctx, k);
            return;
        }
        let key = |k| ctx.input(|i| i.key_pressed(k));
        let mods = ctx.input(|i| i.modifiers);
        if mods.command {
            if key(Key::F) && mods.shift {
                self.open(Dialog::Filters);
            } else if key(Key::F) || key(Key::K) {
                if !matches!(
                    self.page,
                    Page::Library | Page::Favorites | Page::Recent | Page::Midi
                ) {
                    self.navigate(Page::Library);
                }
                self.detail = None;
                ctx.memory_mut(|m| m.request_focus(Id::new("library_search")));
            }
            if key(Key::P) && mods.shift {
                self.navigate(Page::Scene);
            }
            if key(Key::ArrowLeft) {
                self.step(-1);
            }
            if key(Key::ArrowRight) {
                self.step(1);
            }
            if key(Key::ArrowUp) {
                self.prefs.volume = (self.prefs.volume + 0.05).min(1.);
            }
            if key(Key::ArrowDown) {
                self.prefs.volume = (self.prefs.volume - 0.05).max(0.);
            }
            if key(Key::O) {
                if mods.shift {
                    self.navigate(Page::Online);
                } else {
                    self.choose_folder();
                }
            }
            if key(Key::T) {
                self.open(Dialog::Tools);
            }
            if key(Key::Comma) {
                self.open(Dialog::Settings);
            }
            if key(Key::A) {
                self.selected = self.data.rows.iter().map(|r| r.id).collect();
            }
            if key(Key::Z) {
                if mods.shift {
                    if let Some(ids) = self.redo.pop() {
                        self.backend
                            .edit(Operation::Edit(ids.clone(), Edit::Remove));
                        self.undo.push(ids);
                    }
                } else if let Some(ids) = self.undo.pop() {
                    self.backend
                        .edit(Operation::Edit(ids.clone(), Edit::Restore));
                    self.redo.push(ids);
                }
            }
            return;
        }
        if key(self.bound("help", Key::F1)) {
            self.open(Dialog::Help);
        }
        if key(self.bound("toggle", Key::Space)) {
            self.toggle_play();
        }
        if key(self.bound("down", Key::ArrowDown)) {
            self.step(1);
        }
        if key(self.bound("up", Key::ArrowUp)) {
            self.step(-1);
        }
        if key(self.bound("left", Key::ArrowLeft)) {
            self.seek((self.player.progress - 0.05).max(0.));
        }
        if key(self.bound("right", Key::ArrowRight)) {
            self.seek((self.player.progress + 0.05).min(1.));
        }
        if key(self.bound("play", Key::Enter))
            && let Some(r) = self.current()
        {
            self.play(r, 0.);
        }
        if key(self.bound("detail", Key::I))
            && let Some(s) = self.current()
        {
            self.details(s);
        }
        if (key(Key::Backspace) || key(Key::Delete)) && !self.selected.is_empty() {
            self.open(Dialog::Remove);
        }
        if key(self.bound("favorite", Key::F))
            && let Some(r) = self.current()
        {
            self.backend
                .edit(Operation::Edit(vec![r.id], Edit::Favorite(!r.favorite)));
        }
        if key(self.bound("loop", Key::L)) {
            self.prefs.looping = !self.prefs.looping;
        }
        if key(self.bound("mute", Key::M)) {
            self.player.muted = !self.player.muted;
        }
    }
}

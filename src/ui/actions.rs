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
    }
    pub(super) fn native_drag(&mut self, frame: &eframe::Frame) {
        if self.drag_paths.is_empty() {
            return;
        }
        let paths = std::mem::take(&mut self.drag_paths);
        if paths.iter().any(|p| !p.is_file()) {
            self.notice(tr("找不到原始文件，请检查文件路径"));
            return;
        }
        #[cfg(any(windows, target_os = "macos"))]
        if let Err(e) = drag::start_drag(
            frame,
            drag::DragItem::Files(paths),
            drag::Image::Raw(include_bytes!("../../assets/tray-32.png").to_vec()),
            |_, _| {},
            drag::Options::default(),
        ) {
            self.notice(e.to_string());
        }
        #[cfg(not(any(windows, target_os = "macos")))]
        {
            let _ = frame;
            if let Err(e) = reveal(&paths[0]) {
                self.notice(e.to_string());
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
            } else if let Some(k) = self
                .studio
                .front
                .filter(|k| self.studio.float(*k).open && !self.studio.float(*k).minimized)
            {
                self.close_float(k);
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
        if let Some(k) = self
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

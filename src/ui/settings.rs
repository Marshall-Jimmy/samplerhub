use super::*;
use samplerhub::{
    catalog::{Classifier, Rule},
    prefs::{LANGS, Module, Theme},
};
use std::{io::Write, path::Path};
pub(super) const SHORTCUTS: [(&str, &str, Key); 11] = [
    ("toggle", "播放与暂停", Key::Space),
    ("up", "上一条", Key::ArrowUp),
    ("down", "下一条", Key::ArrowDown),
    ("left", "向后跳转", Key::ArrowLeft),
    ("right", "向前跳转", Key::ArrowRight),
    ("play", "试听所选采样", Key::Enter),
    ("detail", "打开详情", Key::I),
    ("favorite", "切换收藏", Key::F),
    ("loop", "切换循环", Key::L),
    ("mute", "静音", Key::M),
    ("help", "快捷键帮助", Key::F1),
];
fn save_json(path: &Path, value: &impl serde::Serialize) -> anyhow::Result<()> {
    samplerhub::audio::atomic_file(path, |out| {
        out.write_all(&serde_json::to_vec_pretty(value)?)?;
        Ok(())
    })
}
fn preview(
    ui: &mut Ui,
    colors: Palette,
    dark: bool,
    active: bool,
    label: &str,
    w: f32,
) -> Response {
    let (area, res) = ui.allocate_exact_size(vec2(w, 94.), Sense::click());
    let p = ui.painter();
    frame(
        p,
        area,
        12,
        if active { colors.wash() } else { colors.raised },
        if active || res.hovered() {
            colors.accent
        } else {
            colors.border
        },
    );
    if active {
        p.rect_stroke(
            area,
            12,
            Stroke::new(1.6_f32, colors.accent),
            StrokeKind::Inside,
        );
    }
    let c = Palette::new(dark, 0);
    let r = rect(area.left() + 7., area.top() + 7., area.width() - 14., 57.);
    frame(p, r, 6, c.sidebar, c.stroke);
    let x = r.left();
    let y = r.top();
    p.rect_filled(
        rect(x + 1., y + 1., r.width() * 0.22, 55.),
        CornerRadius {
            nw: 5,
            sw: 5,
            ..Default::default()
        },
        c.bg,
    );
    for i in 0..3 {
        p.rect_filled(
            rect(
                x + 5.,
                y + 7. + 9. * i as f32,
                if i == 0 { 14. } else { 21. },
                3.,
            ),
            2,
            if i == 0 { c.accent } else { c.track },
        );
    }
    let x = x + r.width() * 0.27;
    p.rect_filled(rect(x, y + 8., 26., 4.), 2, c.muted);
    p.rect_filled(rect(r.right() - 21., y + 7., 14., 6.), 3, c.accent);
    for j in 0..2 {
        p.rect_filled(
            rect(x, y + 19. + 17. * j as f32, r.right() - x - 9., 12.),
            3,
            c.bg,
        );
    }
    for i in 0..15 {
        let h = 2. + ((i * 7 + 3) % 9) as f32;
        p.rect_filled(
            rect(x + 5. + 3. * i as f32, y + 25. - h * 0.5, 1.6, h),
            1,
            if i < 8 { c.accent } else { c.green },
        );
    }
    left(
        p,
        area.left() + 9.,
        area.bottom() - 15.,
        label,
        12.5,
        if active { colors.accent } else { colors.text },
    );
    if active {
        let at = pos2(area.right() - 20., area.bottom() - 15.);
        p.circle_filled(at, 7., colors.accent);
        line(p, at + vec2(-3., 0.), at + vec2(-1., 2.), Color32::WHITE);
        line(p, at + vec2(-1., 2.), at + vec2(3., -2.), Color32::WHITE);
    }
    res.on_hover_cursor(CursorIcon::PointingHand)
}
impl Hub {
    pub(super) fn settings(&mut self, ui: &mut Ui, s: Skin<'_>, w: f32, h: f32) {
        let c = s.c;
        let l = self.lang;
        let (body, _) = ui.allocate_exact_size(vec2(w, h), Sense::hover());
        let side = if w > 745. { 210. } else { 158. };
        let p = ui.painter_at(body);
        let sidebar = rect(body.left(), body.top(), side, body.height());
        p.rect_filled(
            sidebar,
            CornerRadius {
                sw: 14,
                ..Default::default()
            },
            c.sidebar,
        );
        p.rect_filled(
            rect(sidebar.right(), body.top(), w - side, h),
            CornerRadius {
                se: 14,
                ..Default::default()
            },
            c.surface,
        );
        vline(
            &p,
            sidebar.right() - 0.5,
            body.top(),
            body.bottom(),
            c.stroke,
        );
        for (i, (icon, key)) in [
            ("sliders", "settings.general"),
            ("command", "settings.shortcuts"),
            ("list", "settings.rules"),
            ("grid", tr("模组")),
            ("sparkles", "settings.aiAssistant"),
            ("folder", tr("曲库与备份")),
            ("speaker", tr("音频与性能")),
            ("question", "settings.about"),
        ]
        .into_iter()
        .enumerate()
        {
            let r = rect(
                sidebar.left() + 9.,
                body.top() + 11. + i as f32 * 35.,
                side - 18.,
                32.,
            );
            let b = hit(ui, r, ("setting", i));
            let active = self.settings_tab == i;
            if active || b.hovered() {
                p.rect_filled(
                    r,
                    7,
                    if active {
                        c.selected
                    } else {
                        tint(c.muted, 20)
                    },
                );
            }
            s.icon(&p, icon, r.left() + 17., r.center().y, 15., c.accent);
            fit(
                &p,
                rect(r.left() + 35., r.top(), r.width() - 40., r.height()),
                l.t(key),
                if active { strong(13.) } else { font(13.) },
                c.text,
            );
            if b.clicked() {
                self.settings_tab = i;
                self.key_target = None;
                self.input.clear();
                self.aux.clear();
            }
        }
        if h > 359. {
            let ar = rect(sidebar.left() + 12., body.bottom() - 87., side - 24., 75.);
            frame(&p, ar, 10, c.surface, c.border);
            fit(
                &p,
                rect(ar.left() + 11., ar.top() + 8., ar.width() - 17., 20.),
                tr("侧栏、行高与界面缩放"),
                font(11.5),
                c.secondary,
            );
            if s.button(
                ui,
                "gotolayout",
                ar.shrink2(vec2(9., 23.)).translate(vec2(0., 12.)),
                "layout",
                tr("布局定制"),
                false,
            )
            .clicked()
            {
                self.open(Dialog::Layout);
            }
        }
        let inner = rect(
            sidebar.right() + 24.,
            body.top() + 15.,
            w - side - 47.,
            h - 28.,
        );
        let mut panel = ui.new_child(UiBuilder::new().max_rect(inner).id_salt("content_settings"));
        panel.set_clip_rect(inner);
        ScrollArea::vertical()
            .id_salt(("settings_tab", self.settings_tab))
            .auto_shrink([false, false])
            .show(&mut panel, |ui| {
                ui.set_width((inner.width() - 8.).max(150.));
                ui.spacing_mut().item_spacing.y = 8.;
                match self.settings_tab {
                    0 => self.general(ui, s),
                    1 => self.shortcuts(ui, s),
                    2 => self.rules(ui, s),
                    3 => self.modules(ui, s),
                    4 => self.ai_settings(ui, s),
                    5 => self.storage_settings(ui, s),
                    6 => self.device_settings(ui, s),
                    _ => self.about(ui, s),
                }
                ui.add_space(20.);
            });
    }
    fn run_auto_tags(&mut self) {
        let prefs = self.prefs.clone();
        self.busy = tr("自动分类与标签").to_string();
        self.backend.job(move |store| {
            let stats = samplerhub::understanding::run(&store.db, &prefs)?;
            Ok(Reply::AutoTags(stats))
        });
    }
    fn general(&mut self, ui: &mut Ui, s: Skin<'_>) {
        let c = s.c;
        let l = self.lang;
        section(ui, s, l.t("settings.playback"), "speaker");
        ui.horizontal(|ui| {
            ui.label(l.t("settings.volume"));
            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                ui.spacing_mut().slider_width = 162.;
                ui.label(format!("{}%", (self.prefs.volume * 100.).round() as i32));
                ui.add(
                    Slider::new(&mut self.prefs.volume, 0.0..=1.)
                        .step_by(0.01)
                        .show_value(false)
                        .trailing_fill(true),
                );
            });
        });
        toggle(
            ui,
            c,
            &mut self.prefs.auto_next,
            l.t("settings.autoPlayNext"),
        );
        toggle(
            ui,
            c,
            &mut self.prefs.waveform,
            l.t("settings.waveformEnabled"),
        );
        toggle(
            ui,
            c,
            &mut self.prefs.show_online,
            l.t("sidebar.onlineSample"),
        );
        ui.add_space(4.);
        let mut splice_on = self.prefs.online_license == samplerhub::online::CONSENT;
        let before = splice_on;
        toggle(ui, c, &mut splice_on, tr("Splice 在线采样"));
        if splice_on != before {
            if splice_on {
                self.enable_splice();
            } else {
                self.revoke_splice();
            }
        }
        muted(
            ui,
            c,
            tr(
                "默认启用并记住同意：搜索词、标签与速度范围会发送至 Splice。关闭后仅云端条目不可用。",
            ),
        );
        section(ui, s, tr("自动分类与标签"), "waveform");
        muted(
            ui,
            c,
            tr(
                "本地听感分析：根据声学特征与同文件夹样本，为未分类文件自动填充分类并生成自动标签；不会覆盖手动修改。",
            ),
        );
        ui.add_space(4.);
        ui.horizontal_wrapped(|ui| {
            if secondary(ui, c, tr("立即运行自动分类与标签")).clicked() {
                self.run_auto_tags();
            }
            let roots = self.data.info.roots.clone();
            if !roots.is_empty()
                && secondary(ui, c, tr("重新分析全部音频（升级听感描述）"))
                    .on_hover_text(tr(
                        "重新解码并分析监听目录内的音频，为旧库补齐富声学描述；可能耗时数分钟。",
                    ))
                    .clicked()
            {
                self.retry_analysis(roots.into_iter().map(std::path::PathBuf::from).collect());
            }
        });
        section(ui, s, tr("工作模式"), "grid");
        ui.horizontal_wrapped(|ui| {
            for (i, (label, subtitle, ico)) in [
                (tr("音乐"), tr("音乐制作"), "music"),
                (tr("游戏"), tr("游戏音效"), "grid"),
                (tr("影视"), tr("影视后期"), "layout"),
            ]
            .into_iter()
            .enumerate()
            {
                let width = if l.id == "zh-CN" { 107. } else { 144. };
                let (b, h) = ui.allocate_exact_size(vec2(width, 48.), Sense::click());
                let active = self.prefs.mode == i as u8;
                let p = ui.painter();
                frame(
                    p,
                    b,
                    9,
                    if active { c.wash() } else { c.raised },
                    if active { c.accent } else { c.stroke },
                );
                s.icon(
                    p,
                    ico,
                    b.left() + 22.,
                    b.center().y,
                    17.,
                    if active { c.accent } else { c.muted },
                );
                fit(
                    p,
                    rect(b.left() + 41., b.top() + 7., b.width() - 46., 20.),
                    label,
                    strong(12.5),
                    c.text,
                );
                fit(
                    p,
                    rect(b.left() + 41., b.top() + 24., b.width() - 46., 18.),
                    subtitle,
                    font(11.),
                    c.muted,
                );
                if h.on_hover_cursor(CursorIcon::PointingHand).clicked() {
                    self.prefs.mode = i as u8;
                }
            }
        });
        sep(ui, c);
        section(ui, s, l.t("settings.theme"), "sparkles");
        ui.horizontal_wrapped(|ui| {
            let dark = self.prefs.dark;
            let width = ((ui.available_width() - 14.) / 2.).min(178.);
            for (d, name) in [(false, tr("浅色")), (true, tr("深色"))] {
                if preview(ui, c, d, dark == d, l.t(name), width).clicked() {
                    self.prefs.dark = d;
                }
            }
        });
        ui.horizontal_wrapped(|ui| {
            for hue in [
                0, 0x5856d6, 0x9650ca, 0xde3c73, 0xd75337, 0x07896e, 0x247caa,
            ] {
                let (r, h) = ui.allocate_exact_size(vec2(23., 26.), Sense::click());
                let v = Palette::new(self.prefs.dark, hue).accent;
                ui.painter().circle_filled(r.center(), 8.5, v);
                if self.prefs.accent == hue {
                    ui.painter()
                        .circle_stroke(r.center(), 10.7, Stroke::new(1.4_f32, v));
                }
                if h.on_hover_cursor(CursorIcon::PointingHand).clicked() {
                    self.prefs.accent = hue;
                }
            }
            ui.menu_button(l.t("settings.customTheme"), |ui| {
                let mut col = c.accent.to_array()[..3].try_into().unwrap();
                if ui.color_edit_button_srgb(&mut col).changed() {
                    self.prefs.accent = u32::from_be_bytes([0, col[0], col[1], col[2]]);
                }
                field(ui, c, &mut self.aux, tr("主题名称"));
                if primary(ui, c, tr("保存主题")).clicked() && !self.aux.trim().is_empty() {
                    self.prefs.themes.push(Theme {
                        name: self.aux.trim().into(),
                        dark: self.prefs.dark,
                        accent: self.prefs.accent,
                    });
                    self.aux.clear();
                    ui.close();
                }
                if ui.button(tr("导出配色")).clicked()
                    && let Some(p) = offscreen::FileDialog::new()
                        .set_file_name("palette.json")
                        .save_file()
                {
                    if let Err(e) = save_json(&p, &self.prefs.themes) {
                        self.notice(e.to_string());
                    }
                    ui.close();
                }
                if ui.button(tr("导入配色")).clicked()
                    && let Some(p) = offscreen::FileDialog::new()
                        .add_filter("JSON", &["json"])
                        .pick_file()
                {
                    if let Some(items) = std::fs::read(p)
                        .ok()
                        .and_then(|b| serde_json::from_slice::<Vec<Theme>>(&b).ok())
                    {
                        self.prefs.themes.extend(items.into_iter().take(128));
                    } else {
                        self.notice(tr("无法读取配色文件"));
                    }
                    ui.close();
                }
            });
        });
        ui.horizontal_wrapped(|ui| {
            let mut remove = None;
            for (i, t) in self.prefs.themes.iter().enumerate() {
                let h = ui.button(&t.name);
                if h.clicked() {
                    self.prefs.dark = t.dark;
                    self.prefs.accent = t.accent;
                }
                h.context_menu(|ui| {
                    if ui.button(tr("移除主题")).clicked() {
                        remove = Some(i);
                        ui.close();
                    }
                });
            }
            if let Some(i) = remove {
                self.prefs.themes.remove(i);
            }
        });
        sep(ui, c);
        ui.horizontal(|ui| {
            ui.label(RichText::new(l.t("settings.language")).font(strong(13.5)));
            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                let current = LANGS
                    .iter()
                    .find(|(k, _)| *k == self.prefs.lang)
                    .map_or(tr("简体中文"), |v| v.1);
                ComboBox::from_id_salt("languages")
                    .width(162.)
                    .selected_text(current)
                    .show_ui(ui, |ui| {
                        ui.set_width(222.);
                        for (code, name) in LANGS {
                            ui.selectable_value(&mut self.prefs.lang, code.to_owned(), name);
                        }
                    });
            });
        });
        sep(ui, c);
        self.folders(ui, s);
    }
    fn folders(&mut self, ui: &mut Ui, s: Skin<'_>) {
        let l = self.lang;
        let info = self.data.info.clone();
        let c = s.c;
        section(ui, s, l.t("settings.watchedFolders"), "folder");
        ui.horizontal_wrapped(|ui| {
            if secondary(ui, c, l.t("sidebar.addFolder")).clicked() {
                self.choose_folder();
            }
            if secondary(ui, c, tr("添加文件")).clicked() {
                self.choose_files();
            }
            if self.ingest.active() {
                if secondary(ui, c, tr("停止扫描")).clicked() {
                    self.ingest.cancel();
                }
            } else if !info.roots.is_empty() && secondary(ui, c, l.t("settings.rescan")).clicked() {
                self.import(info.roots.iter().map(PathBuf::from).collect());
            }
        });
        toggle(ui, c, &mut self.prefs.watch, tr("文件变化时自动更新曲库"));
        if info.roots.is_empty() {
            muted(ui, c, l.t("settings.noFolders"));
        }
        for root in &info.roots {
            ui.horizontal(|ui| {
                ui.add_sized(
                    [ui.available_width() - 95., 27.],
                    Label::new(root).truncate(),
                )
                .on_hover_text(root);
                if ui.small_button(tr("刷新")).clicked() {
                    self.import(vec![root.into()]);
                }
                ui.menu_button("•••", |ui| {
                    if ui.button(tr("显示目录")).clicked() {
                        let _ = super::actions::reveal(Path::new(root));
                        ui.close();
                    }
                    if ui.button(tr("重新分析")).clicked() {
                        self.retry_analysis(vec![root.into()]);
                        ui.close();
                    }
                    if ui.button(tr("重新定位")).clicked()
                        && let Some(dir) = offscreen::FileDialog::new().pick_folder()
                    {
                        self.backend.edit(Operation::Relocate(
                            root.clone(),
                            dir.to_string_lossy().into_owned(),
                        ));
                        ui.close();
                    }
                    if ui.button(tr("停止监听")).clicked() {
                        self.backend
                            .edit(Operation::ForgetRoot(root.clone(), false));
                        ui.close();
                    }
                    if ui.button(tr("移除目录及库内记录")).clicked() {
                        self.backend.edit(Operation::ForgetRoot(root.clone(), true));
                        ui.close();
                    }
                });
            });
        }
    }
    fn storage_settings(&mut self, ui: &mut Ui, s: Skin<'_>) {
        let c = s.c;
        self.folders(ui, s);
        sep(ui, c);
        section(ui, s, tr("曲库维护"), "refresh");
        let info = self.data.info.clone();
        ui.horizontal_wrapped(|ui| {
            for (name, count, kind) in [
                (tr("重复"), info.duplicates.len(), 0),
                (tr("解码异常"), info.issues, 1),
                (tr("路径缺失"), info.missing, 2),
            ] {
                if secondary(ui, c, &format!("{name}  {count}")).clicked() {
                    self.navigate(Page::Library);
                    self.filter.duplicate = kind == 0;
                    self.filter.broken = kind == 1;
                    self.filter.missing = kind == 2;
                    self.refresh(true);
                }
            }
            if info.removed > 0
                && secondary(ui, c, &format!("恢复已移除的 {} 项", info.removed)).clicked()
            {
                self.backend.edit(Operation::RestoreAll);
            }
            if secondary(ui, c, tr("曲库工具")).clicked() {
                self.open(Dialog::Tools);
            }
        });
        sep(ui, c);
        section(ui, s, tr("导入与备份"), "download");
        muted(
            ui,
            c,
            tr("备份记录、标签、列表、设置和工程。音频原文件保持在各自目录中。"),
        );
        ui.horizontal_wrapped(|ui| {
            if primary(ui, c, tr("导入原版曲库")).clicked() {
                self.pick_legacy();
            }
            if secondary(ui, c, tr("立即备份")).clicked() {
                self.backup();
            }
            if secondary(ui, c, tr("恢复备份")).clicked() {
                self.restore();
            }
            if secondary(ui, c, tr("显示数据库")).clicked() {
                let _ = super::actions::reveal(&self.launch.profile.join(FILE));
            }
        });
        toggle(
            ui,
            c,
            &mut self.prefs.automatic_backup,
            tr("启动时自动备份，每天一次"),
        );
        ui.add(Slider::new(&mut self.prefs.backup_count, 1..=30).text(tr("保留备份数量")));
        if let Ok(entries) = std::fs::read_dir(self.launch.profile.join("backups")) {
            for path in entries.flatten().map(|e| e.path()).take(30) {
                if ui
                    .link(
                        path.file_name()
                            .unwrap_or_default()
                            .to_string_lossy()
                            .as_ref(),
                    )
                    .clicked()
                {
                    let _ = super::actions::reveal(&path);
                }
            }
        }
    }
    fn device_settings(&mut self, ui: &mut Ui, s: Skin<'_>) {
        let c = s.c;
        section(ui, s, tr("输出设备"), "speaker");
        let label = if self.prefs.output_device.is_empty() {
            tr("跟随系统输出").to_string()
        } else {
            self.prefs.output_device.clone()
        };
        ComboBox::from_id_salt("device")
            .width(268.)
            .selected_text(label)
            .show_ui(ui, |ui| {
                ui.set_width(328.);
                ui.selectable_value(
                    &mut self.prefs.output_device,
                    String::new(),
                    tr("跟随系统输出"),
                );
                for name in samplerhub::engine::output_devices() {
                    ui.selectable_value(&mut self.prefs.output_device, name.clone(), name);
                }
            });
        if let Some(e) = &self.audio.output {
            muted(ui, c, format!("{}  ·  {} Hz", e.device, e.rate));
        }
        toggle(ui, c, &mut self.prefs.auto_play, tr("单击文件名自动试听"));
        toggle(ui, c, &mut self.prefs.looping, tr("循环播放"));
        if secondary(ui, c, tr("移调与速度设置")).clicked() {
            self.open(Dialog::Playback);
        }
        sep(ui, c);
        section(ui, s, tr("分析与显示"), "equalizer");
        let threads = std::thread::available_parallelism().map_or(1, |n| n.get());
        ui.add(Slider::new(&mut self.prefs.threads, 0..=threads.min(32)).text(tr("后台分析线程")));
        muted(
            ui,
            c,
            tr("设为 0 时根据处理器自动选择，在下一次扫描时生效。"),
        );
        toggle(ui, c, &mut self.prefs.compact_numbers, tr("简写分类数量"));
        #[cfg(any(windows, target_os = "macos"))]
        toggle(
            ui,
            c,
            &mut self.prefs.close_to_tray,
            tr("关闭时最小化，启用托盘菜单"),
        );
        muted(
            ui,
            c,
            format!(
                "{} 条采样 · 已缓存 {} 个波形 · {} 个逻辑核心",
                self.data.all.len(),
                self.waves.len(),
                threads
            ),
        );
        if secondary(ui, c, tr("清空内存波形缓存")).clicked() {
            self.waves.clear();
        }
    }
}
impl Hub {
    pub(super) fn bound(&self, action: &str, key: Key) -> Key {
        self.prefs
            .shortcuts
            .get(action)
            .and_then(|s| Key::from_name(s))
            .unwrap_or(key)
    }
    fn shortcuts(&mut self, ui: &mut Ui, s: Skin<'_>) {
        let c = s.c;
        section(ui, s, tr("快捷键设置"), "command");
        muted(ui, c, tr("点击右侧按键后按下新键。重复键会交换位置。"));
        for (id, name, key) in SHORTCUTS {
            let current = self.bound(id, key);
            let listening = self.key_target.as_deref() == Some(id);
            ui.horizontal(|ui| {
                ui.label(tr(name));
                ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                    if ui
                        .add_sized(
                            [112., 27.],
                            Button::new(if listening {
                                tr("按任意键…")
                            } else {
                                current.name()
                            }),
                        )
                        .clicked()
                    {
                        self.key_target = Some(id.into());
                    }
                });
            });
            if listening
                && let Some(new) = ui.input(|i| {
                    i.events.iter().find_map(|e| match e {
                        Event::Key {
                            key,
                            pressed: true,
                            repeat: false,
                            modifiers,
                            ..
                        } if !modifiers.command && *key != Key::Escape => Some(*key),
                        _ => None,
                    })
                })
            {
                for (k, _, v) in SHORTCUTS {
                    if self.bound(k, v) == new {
                        self.prefs
                            .shortcuts
                            .insert(k.to_string(), current.name().into());
                    }
                }
                self.prefs.shortcuts.insert(id.into(), new.name().into());
                self.key_target = None;
            }
        }
        sep(ui, c);
        if secondary(ui, c, tr("恢复快捷键默认值")).clicked() {
            self.prefs.shortcuts.clear();
            self.key_target = None;
        }
    }
    fn rules(&mut self, ui: &mut Ui, s: Skin<'_>) {
        let c = s.c;
        section(ui, s, tr("分类规则"), "list");
        muted(
            ui,
            c,
            tr("优先匹配上方规则，再使用内置分类。支持正则表达式。"),
        );
        let mut remove = None;
        let mut shift = None;
        for (i, rule) in self.prefs.rules.iter_mut().enumerate() {
            ui.push_id(i, |ui| {
                ui.horizontal_wrapped(|ui| {
                    ui.checkbox(&mut rule.enabled, tr("启用"));
                    ui.add(
                        TextEdit::singleline(&mut rule.pattern)
                            .hint_text("kick|bd")
                            .desired_width(145.),
                    );
                    ui.checkbox(&mut rule.keywords, tr("关键词"))
                        .on_hover_text(tr("用 | 分隔关键词，关闭后使用正则表达式"));
                    ui.checkbox(&mut rule.directory, tr("匹配目录"));
                    ComboBox::from_id_salt("target")
                        .width(125.)
                        .selected_text(category(rule.category).name)
                        .show_ui(ui, |ui| {
                            ui.set_width(185.);
                            for cat in CATEGORIES {
                                ui.selectable_value(&mut rule.category, cat.id, cat.name);
                            }
                        });
                    if i > 0 && ui.small_button("↑").clicked() {
                        shift = Some(i);
                    }
                    if ui.small_button(tr("移除")).clicked() {
                        remove = Some(i);
                    }
                });
            });
        }
        if let Some(i) = remove {
            self.prefs.rules.remove(i);
        }
        if let Some(i) = shift {
            self.prefs.rules.swap(i, i - 1);
        }
        if secondary(ui, c, tr("＋ 添加规则")).clicked() {
            self.prefs.rules.push(Rule {
                pattern: String::new(),
                category: 1,
                directory: false,
                keywords: false,
                enabled: true,
            });
        }
        sep(ui, c);
        field(
            ui,
            c,
            &mut self.input,
            tr("输入文件名测试，例如 Kick_126_Fm.wav"),
        );
        // Editing a large migrated rule set should not compile every regex per frame.
        type RuleCache = (Vec<Rule>, Result<Arc<Classifier>, String>);
        let cache_id = ui.id().with("compiled_rules");
        let cached = ui.data(|d| d.get_temp::<Arc<RuleCache>>(cache_id));
        let entry = cached
            .filter(|r| r.0 == self.prefs.rules)
            .unwrap_or_else(|| {
                let rules = &self.prefs.rules;
                let entry = Arc::new((
                    rules.clone(),
                    Classifier::compile(rules)
                        .map(Arc::new)
                        .map_err(|e| e.to_string()),
                ));
                ui.data_mut(|d| d.insert_temp(cache_id, entry.clone()));
                entry
            });
        match entry.1.clone() {
            Ok(classifier) => {
                if !self.input.is_empty() {
                    let (path, name) = self
                        .input
                        .rsplit_once(['/', '\\'])
                        .unwrap_or(("", &self.input));
                    ui.label(format!(
                        "匹配到  {}",
                        category(classifier.classify(name, path)).name
                    ));
                }
                if primary(ui, c, tr("重分类未手动编辑的采样")).clicked() {
                    self.backend.job(move |store| {
                        let tx = store.db.transaction()?;
                        let mut n = 0;
                        {
                            let mut q = tx.prepare(
                                "UPDATE media SET category=? WHERE id=? AND (custom&1)=0",
                            )?;
                            for row in store.index.all.iter() {
                                let cat = classifier.classify(&row.name, row.folder());
                                if cat != row.category {
                                    n += q.execute([cat, row.id])?;
                                }
                            }
                        }
                        tx.commit()?;
                        store.refresh()?;
                        Ok(Reply::Done(format!("已更新 {n} 项分类")))
                    });
                }
            }
            Err(e) => {
                ui.colored_label(c.red, e.to_string());
            }
        }
        sep(ui, c);
        for root in CATEGORIES.iter().filter(|r| r.parent == 0) {
            ui.collapsing(root.name, |ui| {
                for cat in CATEGORIES.iter().filter(|r| r.parent == root.id) {
                    ui.label(RichText::new(cat.name).font(medium(13.)));
                    muted(ui, c, cat.aliases.replace('|', " / "));
                }
            });
        }
    }
    fn modules(&mut self, ui: &mut Ui, s: Skin<'_>) {
        let c = s.c;
        section(ui, s, tr("工作流模组"), "grid");
        muted(
            ui,
            c,
            tr("将搜索条件、布局与分类规则组合成可复用的配置。只读取配置数据，不运行第三方脚本。"),
        );
        field(ui, c, &mut self.input, tr("模组名称"));
        field(ui, c, &mut self.aux, tr("用途说明"));
        ui.horizontal_wrapped(|ui| {
            if primary(ui, c, tr("保存当前配置")).clicked() && !self.input.trim().is_empty() {
                self.prefs.modules.push(Module {
                    name: self.input.trim().to_string(),
                    description: self.aux.clone(),
                    filter: self.filter.clone(),
                    layout: Some(self.prefs.layout.clone()),
                    rules: self.prefs.rules.clone(),
                });
                self.input.clear();
                self.aux.clear();
            }
            if secondary(ui, c, tr("导入模组")).clicked()
                && let Some(path) = offscreen::FileDialog::new()
                    .add_filter("SamplerHub", &["json"])
                    .pick_file()
            {
                match Module::read(&path) {
                    Ok(m) => self.prefs.modules.push(m),
                    Err(e) => self.notice(e.to_string()),
                }
            }
        });
        sep(ui, c);
        let mut remove = None;
        for (i, m) in self.prefs.modules.clone().into_iter().enumerate() {
            ui.label(RichText::new(&m.name).font(strong(14.)));
            muted(ui, c, &m.description);
            ui.horizontal(|ui| {
                if primary(ui, c, tr("应用")).clicked() {
                    self.navigate(Page::Library);
                    self.filter = m.filter.clone();
                    if let Some(layout) = &m.layout {
                        self.prefs.layout = layout.clone();
                    }
                    self.prefs.rules = m.rules.clone();
                    self.prefs.sanitize();
                    self.refresh(true);
                }
                if secondary(ui, c, tr("导出")).clicked()
                    && let Some(path) = offscreen::FileDialog::new()
                        .set_file_name("samplerhub-module.json")
                        .save_file()
                    && let Err(e) = save_json(&path, &m)
                {
                    self.notice(e.to_string());
                }
                if secondary(ui, c, tr("移除")).clicked() {
                    remove = Some(i);
                }
            });
        }
        if let Some(i) = remove {
            self.prefs.modules.remove(i);
        }
    }
    fn ai_settings(&mut self, ui: &mut Ui, s: Skin<'_>) {
        let c = s.c;
        section(ui, s, tr("AI 选样"), "sparkles");
        muted(
            ui,
            c,
            tr(
                "默认在本地按名称、分类和标签匹配。配置兼容 OpenAI 的接口后，可以在选样时请求模型解析描述。",
            ),
        );
        ui.label(tr("模型接口"));
        field(
            ui,
            c,
            &mut self.prefs.endpoint,
            tr("https://…/v1 或本地服务地址"),
        );
        ui.label(tr("模型名称"));
        field(ui, c, &mut self.prefs.model, tr("模型 ID"));
        for (id, name) in [
            ("ai", tr("模型 API Key")),
            ("freesound", "Freesound API Key"),
        ] {
            ui.label(name);
            ui.add(
                TextEdit::singleline(self.secrets.entry(id.into()).or_default())
                    .password(true)
                    .desired_width(f32::INFINITY)
                    .margin(Margin::symmetric(9, 6))
                    .hint_text(tr("仅在当前会话使用")),
            );
        }
        if secondary(ui, c, tr("清空会话密钥")).clicked() {
            self.secrets.clear();
        }
        sep(ui, c);
        if primary(ui, c, tr("打开 AI 选样")).clicked() {
            self.navigate(Page::Ai);
        }
        if secondary(ui, c, tr("打开在线采样")).clicked() {
            self.navigate(Page::Online);
        }
        sep(ui, c);
        self.semantic_settings(ui, s);
    }
    fn about(&mut self, ui: &mut Ui, s: Skin<'_>) {
        let c = s.c;
        ui.label(RichText::new("Jima’s SamplerHub").font(strong(23.)));
        muted(
            ui,
            c,
            format!(
                "v{}   ·   Rust   ·   {} / {}",
                env!("CARGO_PKG_VERSION"),
                std::env::consts::OS,
                std::env::consts::ARCH
            ),
        );
        sep(ui, c);
        ui.label("Copyright © 2024–2026 jimmma");
        ui.hyperlink_to(
            tr("上游项目与发布记录"),
            "https://github.com/Marshall-Jimmy/samplerhub",
        );
        ui.collapsing("MIT License", |ui| {
            muted(ui, c, include_str!("../../LICENSE"));
        });
        ui.collapsing("karbon-audio-lgpl · LGPL 2.1+", |ui| {
            muted(ui, c, include_str!("../../licenses/karbon-audio-lgpl.txt"));
        });
        sep(ui, c);
        if secondary(ui, c, tr("使用指南")).clicked() {
            self.open(Dialog::Docs);
        }
        if secondary(ui, c, tr("快捷键")).clicked() {
            self.open(Dialog::Help);
        }
    }
}

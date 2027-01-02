use super::*;
use rayon::prelude::*;
use samplerhub::{
    audio::atomic_file,
    library::Rows,
    production::{Delivery, Quality, TAXONOMY, Target, quality},
};
use std::sync::atomic::{AtomicBool, AtomicUsize};
pub(super) enum ToolEvent {
    Quality(Vec<Quality>),
    Complete(Result<PathBuf, String>),
    Cancelled,
}
#[derive(Default)]
pub(super) struct Tools {
    tab: u8,
    rows: Rows,
    opt: Delivery,
    report: Vec<Quality>,
    done: Arc<AtomicUsize>,
    running: Option<Arc<AtomicBool>>,
    label: String,
    pub path: Option<PathBuf>,
    only_errors: bool,
    tag: String,
    name: String,
    color: [u8; 3],
    confirm: bool,
}
impl Hub {
    pub(super) fn prepare_tools(&mut self) {
        let tools = &mut self.tools_state;
        if tools.running.is_some() {
            return;
        }
        let rows = self.data.rows.clone();
        let subset = if self.selected.is_empty() {
            rows
        } else {
            Arc::new(
                rows.iter()
                    .filter(|r| self.selected.contains(&r.id))
                    .cloned()
                    .collect(),
            )
        };
        if tools.rows.len() != subset.len()
            || !tools
                .rows
                .iter()
                .zip(subset.iter())
                .all(|(a, b)| a.id == b.id && a.modified == b.modified)
        {
            tools.report.clear();
            tools.path = None;
        }
        tools.rows = subset;
        tools.confirm = false;
        tools.opt.template = self.prefs.template.clone();
        if tools.color == [0; 3] {
            tools.color = [0, 122, 255];
        }
    }
    pub(super) fn delivery_event(&mut self, event: ToolEvent) {
        let t = &mut self.tools_state;
        t.running = None;
        let message = match event {
            ToolEvent::Quality(v) => {
                let n = v.len();
                t.report = v;
                t.tab = 2;
                format!("已检查 {n} 个文件")
            }
            ToolEvent::Complete(Ok(p)) => {
                let msg = format!("已导出 · {}", p.display());
                t.path = Some(p);
                msg
            }
            ToolEvent::Complete(Err(e)) => e,
            ToolEvent::Cancelled => tr("已取消").into(),
        };
        self.notice(message);
    }
    fn start_delivery(&mut self) {
        let t = &mut self.tools_state;
        if t.rows.is_empty() || t.running.is_some() {
            return;
        }
        let rows = t.rows.clone();
        let opt = t.opt.clone();
        let ext = opt.target.ext();
        let d = offscreen::FileDialog::new().set_title(tr("选择导出位置"));
        let Some(path) = (if ext.is_empty() {
            d.pick_folder()
        } else {
            d.add_filter(ext, &[ext])
                .set_file_name(format!("SamplerHub.{ext}"))
                .save_file()
        }) else {
            return;
        };
        let cancel = Arc::new(AtomicBool::new(false));
        let done = Arc::new(AtomicUsize::new(0));
        t.running = Some(cancel.clone());
        t.done = done.clone();
        t.label = tr("正在导出").into();
        t.path = None;
        self.backend.mail.background(move || {
            let result = opt
                .deliver(&rows, &path, &cancel, |i| done.store(i, Ordering::Release))
                .map_err(|e| format!("{e:#}"));
            Ok(Reply::Delivery(ToolEvent::Complete(result)))
        });
    }
    fn start_quality(&mut self) {
        let t = &mut self.tools_state;
        if t.rows.is_empty() || t.running.is_some() {
            return;
        }
        let cancel = Arc::new(AtomicBool::new(false));
        let done = Arc::new(AtomicUsize::new(0));
        t.running = Some(cancel.clone());
        t.done = done.clone();
        t.label = tr("检查音频").into();
        t.report.clear();
        let rows = t.rows.clone();
        let parallel = self.prefs.threads.clamp(1, 4);
        self.backend.mail.background(move || {
            let pool = match rayon::ThreadPoolBuilder::new()
                .num_threads(parallel)
                .build()
            {
                Ok(pool) => pool,
                Err(e) => return Ok(Reply::Delivery(ToolEvent::Complete(Err(e.to_string())))),
            };
            let data = pool.install(|| {
                rows.par_iter()
                    .map(|r| {
                        if cancel.load(Ordering::Acquire) {
                            return None;
                        }
                        let report =
                            std::panic::catch_unwind(|| quality(r)).unwrap_or_else(|_| Quality {
                                id: r.id,
                                file: r.name.clone(),
                                fault: vec![tr("文件解码异常").into()],
                                ..Default::default()
                            });
                        done.fetch_add(1, Ordering::AcqRel);
                        Some(report)
                    })
                    .collect::<Option<Vec<_>>>()
            });
            Ok(Reply::Delivery(
                data.map_or(ToolEvent::Cancelled, ToolEvent::Quality),
            ))
        });
    }
    pub(super) fn tools(&mut self, ui: &mut Ui, s: Skin<'_>) {
        let c = s.c;
        let t = &mut self.tools_state;
        ui.horizontal_wrapped(|ui| {
            for (i, label) in [
                tr("批量导出"),
                tr("命名与分类"),
                tr("音频质检"),
                tr("标签管理"),
            ]
            .into_iter()
            .enumerate()
            {
                if ui
                    .selectable_label(i == t.tab as usize, RichText::new(label).font(medium(13.)))
                    .clicked()
                {
                    t.tab = i as u8;
                    t.confirm = false;
                }
            }
            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                muted(
                    ui,
                    c,
                    format!(
                        "{}  ·  {} 项",
                        if self.selected.is_empty() {
                            tr("当前结果")
                        } else {
                            tr("已选择")
                        },
                        pretty_count(t.rows.len())
                    ),
                );
            });
        });
        sep(ui, c);
        if let Some(cancel) = t.running.as_ref() {
            let current = t.done.load(Ordering::Acquire);
            let total = t.rows.len();
            ui.horizontal(|ui| {
                ui.add(
                    ProgressBar::new(current as f32 / total.max(1) as f32)
                        .text(format!("{}   {current} / {total}", t.label))
                        .desired_width(ui.available_width() - 80.),
                );
                if secondary(ui, c, tr("取消")).clicked() {
                    cancel.store(true, Ordering::Release);
                }
            });
            ui.ctx().request_repaint_after(Duration::from_millis(80));
            return;
        }
        if let Some(path) = &t.path
            && ui.link(format!("定位文件   {}", path.display())).clicked()
        {
            let _ = super::actions::reveal(path);
        }
        if t.rows.is_empty() && t.tab != 3 {
            muted(ui, c, tr("暂无文件。先添加采样或清除筛选。"));
            return;
        }
        match t.tab {
            0 => self.export_dialog(ui, s),
            1 => self.ucs_dialog(ui, s),
            2 => self.qa_dialog(ui, s),
            _ => self.tags_dialog(ui, s),
        }
    }
    fn export_dialog(&mut self, ui: &mut Ui, s: Skin<'_>) {
        let c = s.c;
        let t = &mut self.tools_state;
        let o = &mut t.opt;
        section(ui, s, tr("交付格式"), "download");
        ui.horizontal_wrapped(|ui| {
            for (v, name) in [
                (Target::Folder, tr("文件夹")),
                (Target::Zip, "ZIP"),
                (Target::Unity, "Unity"),
                (Target::Unreal, "Unreal"),
                (Target::Godot, "Godot"),
                (Target::Csv, "CSV"),
                (Target::Json, "JSON"),
                (Target::Playlist, "M3U8"),
            ] {
                ui.selectable_value(&mut o.target, v, name);
            }
        });
        if !o.target.prefix().is_empty() {
            muted(
                ui,
                c,
                format!("{}   ·   按 UCS 分组，附清单", o.target.prefix()),
            );
        }
        let audio = matches!(
            o.target,
            Target::Folder | Target::Zip | Target::Unity | Target::Unreal | Target::Godot
        );
        if audio {
            sep(ui, c);
            ui.horizontal(|ui| {
                ui.selectable_value(&mut o.wav, false, tr("复制原文件"));
                ui.selectable_value(&mut o.wav, true, tr("转换为 PCM WAV"));
                ui.checkbox(&mut o.rename, tr("按模板命名"));
                if ui.link(tr("编辑命名规则")).clicked() {
                    t.tab = 1;
                }
            });
            if o.wav {
                ui.horizontal_wrapped(|ui| {
                    ui.label(tr("采样率"));
                    for rate in [44100, 48000, 96000] {
                        ui.selectable_value(&mut o.rate, rate, format!("{rate} Hz"));
                    }
                    ui.separator();
                    ui.selectable_value(&mut o.bits, 16, "16 bit");
                    ui.selectable_value(&mut o.bits, 24, "24 bit");
                });
                ui.horizontal_wrapped(|ui| {
                    ui.checkbox(&mut o.mono, tr("单声道"));
                    ui.checkbox(&mut o.trim, tr("修剪首尾静音"));
                    ui.checkbox(&mut o.dc, tr("去直流偏移"));
                    ui.checkbox(&mut o.normalize, tr("响度归一化"));
                    if o.normalize {
                        ui.add(
                            DragValue::new(&mut o.loudness)
                                .range(-40.0..=-5.0)
                                .suffix(" LUFS"),
                        );
                    }
                });
                ui.horizontal_wrapped(|ui| {
                    ui.add(
                        Slider::new(&mut o.speed, 0.5..=2.)
                            .text(tr("倍速"))
                            .fixed_decimals(2),
                    );
                    ui.add(
                        Slider::new(&mut o.pitch, -12.0..=12.)
                            .text(tr("半音"))
                            .fixed_decimals(1),
                    );
                    if ui.link(tr("重置")).clicked() {
                        o.speed = 1.;
                        o.pitch = 0.;
                    }
                });
                muted(
                    ui,
                    c,
                    tr("归一化以 −1 dBTP 为上限，极短片段使用真峰值。MIDI 保留原文件。"),
                );
            }
            sep(ui, c);
            Self::naming_preview(ui, s, o, &t.rows);
            muted(ui, c, tr("输出为新文件，遇到同名自动加序号。"));
        } else {
            muted(ui, c, tr("只导出文件信息与路径，原音频保持不变。"));
        }
        sep(ui, c);
        if primary(ui, c, tr("选择位置并导出")).clicked() {
            self.start_delivery();
        }
    }
    fn naming_preview(ui: &mut Ui, s: Skin<'_>, o: &Delivery, rows: &[Row]) {
        let c = s.c;
        let count = rows.len().min(4);
        let items = o.plan(&rows[..count], None);
        for item in items {
            let (r, _) = ui.allocate_exact_size(vec2(ui.available_width(), 23.), Sense::hover());
            let w = r.width() * 0.34;
            fit(
                ui.painter(),
                rect(r.left(), r.top(), w - 12., 23.),
                &item.name,
                font(12.),
                c.secondary,
            );
            s.icon(
                ui.painter(),
                "chevronRight",
                r.left() + w,
                r.center().y,
                13.,
                c.muted,
            );
            fit(
                ui.painter(),
                rect(r.left() + w + 16., r.top(), r.width() - w - 19., 23.),
                &item.file,
                medium(12.),
                c.text,
            );
            hit(ui, r, ("file-preview", item.id)).on_hover_text(&item.file);
        }
    }
    fn ucs_dialog(&mut self, ui: &mut Ui, s: Skin<'_>) {
        let c = s.c;
        let t = &mut self.tools_state;
        let o = &mut t.opt;
        section(ui, s, tr("UCS 音效分类"), "grid");
        ui.horizontal_wrapped(|ui| {
            ComboBox::from_id_salt("delivery_ucs")
                .width(216.)
                .selected_text(if o.ucs.is_empty() {
                    tr("按标签和文件名匹配")
                } else {
                    &o.ucs
                })
                .show_ui(ui, |ui| {
                    ui.set_width(276.);
                    ui.selectable_value(&mut o.ucs, String::new(), tr("按标签和文件名匹配"));
                    for cat in TAXONOMY.iter() {
                        ui.selectable_value(
                            &mut o.ucs,
                            cat.code.clone(),
                            format!("{}    {}", cat.zh, cat.code),
                        );
                        for sub in &cat.subs {
                            ui.selectable_value(
                                &mut o.ucs,
                                sub.code.clone(),
                                format!("     {}    {}", sub.zh, sub.name),
                            );
                        }
                    }
                });
            if secondary(ui, c, tr("写入曲库标签")).clicked() {
                t.confirm = true;
            }
            if t.confirm && primary(ui, c, &format!("确认更新 {} 项", t.rows.len())).clicked()
            {
                t.confirm = false;
                let rows = t.rows.clone();
                let code = o.ucs.clone();
                self.backend.job(move |db| {
                    let count = db.tag_ucs(&rows, &code)?;
                    Ok(Reply::Done(format!("已更新 {count} 个采样的分类")))
                });
            }
        });
        sep(ui, c);
        section(ui, s, tr("副本命名模板"), "tag");
        field(ui, c, &mut o.template, "{CAT}_{SUB}_{VAR}_{CHANNEL}");
        ui.horizontal_wrapped(|ui| {
            for token in [
                "CAT", "SUB", "MATERIAL", "ACTION", "VAR", "CHANNEL", "RATE", "category", "name",
                "bpm", "key",
            ] {
                if ui.small_button(token).clicked() {
                    if !o.template.is_empty() && !o.template.ends_with('_') {
                        o.template.push('_');
                    }
                    o.template.push_str(&format!("{{{token}}}"));
                }
            }
        });
        ui.horizontal(|ui| {
            ui.label(tr("材质"));
            ui.add(
                TextEdit::singleline(&mut o.material)
                    .desired_width(116.)
                    .hint_text("METAL"),
            );
            ui.label(tr("动作"));
            ui.add(
                TextEdit::singleline(&mut o.action)
                    .desired_width(116.)
                    .hint_text("HIT"),
            );
            if secondary(ui, c, tr("UCS 模板")).clicked() {
                o.template = "{CAT}_{SUB}_{VAR}_{CHANNEL}".into();
            }
            if secondary(ui, c, tr("音乐模板")).clicked() {
                o.template = "{category}_{name}_{bpm}_{key}".into();
            }
        });
        sep(ui, c);
        let mut preview = o.clone();
        preview.rename = true;
        Self::naming_preview(ui, s, &preview, &t.rows);
        if primary(ui, c, tr("使用模板并返回导出")).clicked() {
            self.prefs.template = o.template.clone();
            o.rename = true;
            t.tab = 0;
            if !matches!(
                o.target,
                Target::Zip | Target::Godot | Target::Unreal | Target::Unity
            ) {
                o.target = Target::Folder;
            }
        }
    }
    fn qa_dialog(&mut self, ui: &mut Ui, s: Skin<'_>) {
        let c = s.c;
        ui.horizontal_wrapped(|ui| {
            if primary(ui, c, tr("开始质检")).clicked() {
                self.start_quality();
            }
            let t = &mut self.tools_state;
            if !t.report.is_empty() {
                ui.checkbox(&mut t.only_errors, tr("只显示问题"));
                if secondary(ui, c, tr("保存报告")).clicked()
                    && let Some(path) = offscreen::FileDialog::new()
                        .set_file_name("SamplerHub-QA.json")
                        .save_file()
                {
                    let report = t.report.clone();
                    self.backend.mail.background(move || {
                        atomic_file(&path, |w| Ok(serde_json::to_writer_pretty(w, &report)?))?;
                        Ok(Reply::Notice(tr("质检报告已保存").into()))
                    });
                }
            }
        });
        muted(
            ui,
            c,
            tr("检查位深、采样率、声道、命名、静音、直流偏移、响度和真峰值。质检仅分析文件。"),
        );
        let t = &self.tools_state;
        if t.report.is_empty() {
            return;
        }
        let bad = t.report.iter().filter(|q| !q.fault.is_empty()).count();
        let warn = t.report.iter().filter(|q| !q.warnings.is_empty()).count();
        ui.label(
            RichText::new(format!(
                "{} 项   ·   {} 项有错误   ·   {} 项有建议",
                t.report.len(),
                bad,
                warn
            ))
            .font(strong(13.)),
        );
        let relevant = t
            .report
            .iter()
            .filter(|q| !t.only_errors || !q.fault.is_empty() || !q.warnings.is_empty())
            .collect::<Vec<_>>();
        let mut play = None;
        ScrollArea::vertical()
            .max_height(320.)
            .id_salt("qa_results")
            .show_rows(ui, 53., relevant.len(), |ui, range| {
                for i in range {
                    let q = relevant[i];
                    let (r, _) =
                        ui.allocate_exact_size(vec2(ui.available_width(), 53.), Sense::hover());
                    let p = ui.painter();
                    let col = if !q.fault.is_empty() {
                        c.red
                    } else if !q.warnings.is_empty() {
                        c.orange
                    } else {
                        c.green
                    };
                    p.circle_filled(pos2(r.left() + 7., r.top() + 15.), 4., col);
                    fit(
                        p,
                        rect(r.left() + 21., r.top() + 2., r.width() - 201., 23.),
                        &q.file,
                        medium(12.5),
                        c.text,
                    );
                    let label = |v: Option<f64>| v.map_or("—".into(), |x| format!("{x:.1}"));
                    right(
                        p,
                        r.right() - 4.,
                        r.top() + 16.,
                        format!("{} LUFS  ·  {} dBTP", label(q.lufs), label(q.true_peak_db)),
                        12.,
                        c.secondary,
                    );
                    let mut msg = q
                        .fault
                        .iter()
                        .chain(q.warnings.iter())
                        .cloned()
                        .collect::<Vec<_>>()
                        .join("  ·  ");
                    if msg.is_empty() {
                        msg = tr("通过").into();
                    }
                    fit(
                        p,
                        rect(r.left() + 21., r.top() + 25., r.width() - 26., 21.),
                        &msg,
                        font(11.5),
                        c.muted,
                    );
                    if hit(ui, r, ("qa_item", q.id)).on_hover_text(msg).clicked() {
                        play = Some(q.id);
                    }
                    hline(p, r.left(), r.right(), r.bottom(), c.border);
                }
            });
        if let Some(id) = play
            && let Some(row) = t.rows.iter().find(|r| r.id == id)
        {
            self.play(row.clone(), 0.);
        }
    }
    fn tags_dialog(&mut self, ui: &mut Ui, s: Skin<'_>) {
        let c = s.c;
        let t = &mut self.tools_state;
        section(ui, s, tr("曲库标签"), "tag");
        ui.horizontal_wrapped(|ui| {
            ui.add(
                TextEdit::singleline(&mut t.name)
                    .desired_width(174.)
                    .hint_text(tr("标签名称")),
            );
            ui.color_edit_button_srgb(&mut t.color);
            if primary(
                ui,
                c,
                if t.tag.is_empty() {
                    tr("新建标签")
                } else {
                    tr("保存修改")
                },
            )
            .clicked()
                && !t.name.trim().is_empty()
            {
                let name = t.name.trim().to_owned();
                if !t.tag.is_empty() && t.tag != name {
                    self.backend
                        .edit(Operation::RenameLabel(t.tag.clone(), name.clone()));
                }
                let [r, g, b] = t.color;
                self.backend
                    .edit(Operation::Label(name, u32::from_be_bytes([0, r, g, b])));
                t.tag.clear();
                t.name.clear();
            }
            if !t.tag.is_empty() {
                if secondary(ui, c, tr("取消")).clicked() {
                    t.tag.clear();
                    t.name.clear();
                }
                if secondary(ui, c, tr("删除标签")).clicked() {
                    t.confirm = true;
                }
                if t.confirm && primary(ui, c, tr("从所有采样移除")).clicked() {
                    self.backend
                        .edit(Operation::RenameLabel(t.tag.clone(), String::new()));
                    t.name.clear();
                    t.tag.clear();
                    t.confirm = false;
                }
            }
        });
        sep(ui, c);
        let info = self.data.info.clone();
        let mut names = info
            .tags
            .keys()
            .chain(info.tag_colors.keys())
            .collect::<Vec<_>>();
        names.sort_unstable();
        names.dedup();
        ui.horizontal_wrapped(|ui| {
            for key in names {
                let n = info.tags.get(key).copied().unwrap_or_default();
                let color = info
                    .tag_colors
                    .get(key)
                    .copied()
                    .map(rgb)
                    .unwrap_or(c.accent);
                let resp = ui.add(
                    Button::new(RichText::new(format!("{key}   {n}")).color(c.text))
                        .fill(tint(color, 33))
                        .stroke(Stroke::new(0.7_f32, tint(color, 120))),
                );
                if resp.clicked() {
                    t.name = key.clone();
                    t.tag = key.clone();
                    t.confirm = false;
                    t.color = [color.r(), color.g(), color.b()];
                }
            }
        });
    }
}

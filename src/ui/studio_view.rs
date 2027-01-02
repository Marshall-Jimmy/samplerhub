use super::studio::Drawer;
use super::*;
use samplerhub::{
    engine::PAD,
    studio::{Export, Kind, PADS, Project},
};
pub(super) fn channel(n: usize) -> Color32 {
    rgb([
        0xff573e, 0xffa51a, 0xd5bc18, 0x20c8b2, 0x29b0e9, 0x7e83f2, 0xb67af2, 0xf16eab, 0x28bd87,
        0x5ba1e4,
    ][n % 10])
}
pub(super) fn fader(
    ui: &Ui,
    id: impl std::hash::Hash,
    r: Rect,
    value: &mut f32,
    min: f32,
    max: f32,
    color: Color32,
) -> Response {
    let h = drag_hit(ui, r, id);
    if (h.dragged() || h.clicked() || h.is_pointer_button_down_on())
        && let Some(x) = at_ratio(&h)
    {
        *value = (min + (max - min) * x).clamp(min, max);
    }
    if h.double_clicked() {
        *value = if min < 0. { 0. } else { 1f32.min(max) };
    }
    let p = ui.painter();
    let y = r.center().y;
    let x = r.left() + ((*value - min) / (max - min)).clamp(0., 1.) * r.width();
    p.rect_filled(rect(r.left(), y - 2., r.width(), 4.), 3, tint(color, 50));
    let from = if min < 0. { r.center().x } else { r.left() };
    p.rect_filled(
        rect(x.min(from), y - 2., (x - from).abs(), 4.),
        3,
        tint(color, 178),
    );
    let knob = pos2(x, y);
    p.circle_filled(knob + vec2(0., 1.), 7.8, Color32::from_black_alpha(20));
    p.circle_filled(knob, if h.dragged() { 8. } else { 7.2 }, Color32::WHITE);
    p.circle_stroke(
        knob,
        7.1,
        Stroke::new(0.6_f32, Color32::from_black_alpha(39)),
    );
    h
}
fn clamp_float(r: Rect, screen: Rect, min_w: f32, min_h: f32) -> Rect {
    let max_w = (screen.width() - 16.).max(240.);
    let max_h = (screen.height() - 16.).max(240.);
    let w = r.width().clamp(min_w.min(max_w), max_w);
    let h = r.height().clamp(min_h.min(max_h), max_h);
    let x = r.left().clamp(
        screen.left() + 8.,
        (screen.right() - 8. - w).max(screen.left() + 8.),
    );
    let y = r.top().clamp(
        screen.top() + 8.,
        (screen.bottom() - 8. - h).max(screen.top() + 8.),
    );
    rect(x, y, w, h)
}
impl Hub {
    pub(super) fn workspace(&mut self, ui: &mut Ui, s: Skin<'_>, r: Rect) {
        let Some(k) = self.page.kind() else {
            self.discovery(ui, s, r);
            return;
        };
        self.studio.slot_rects[k as usize].clear();
        self.studio.hover = None;
        let open = self.studio.drawer != Drawer::None && self.studio.drawer_for.is_none();
        let width = if open {
            (r.width() * 0.3).clamp(296., 375.)
        } else {
            0.
        };
        let overlay = open && r.width() - width < 665.;
        let main = rect(
            r.left(),
            r.top(),
            r.width() - if overlay { 0. } else { width },
            r.height(),
        );
        let mut body = ui.new_child(UiBuilder::new().id_salt(("studio", k)).max_rect(main));
        body.set_clip_rect(main);
        if overlay {
            body.disable();
        }
        match k {
            Kind::Stack | Kind::Scene => self.stack_view(&mut body, s, k, main),
            _ => {}
        }
        if open && self.studio.drawer != Drawer::None {
            if overlay {
                ui.painter()
                    .rect_filled(r, 0, Color32::from_black_alpha(32));
                if hit(
                    ui,
                    rect(r.left(), r.top(), r.width() - width, r.height()),
                    "dismiss_overlay",
                )
                .clicked()
                {
                    self.studio.drawer = Drawer::None;
                    self.studio.drawer_for = None;
                }
            }
            self.studio_panel(
                ui,
                s,
                k,
                rect(r.right() - width, r.top(), width, r.height()),
            );
        }
    }
    fn tool_content(&mut self, ui: &mut Ui, s: Skin<'_>, k: Kind, main: Rect) {
        self.studio.slot_rects[k as usize].clear();
        let pad = k == Kind::Kit;
        let x = main.left() + 18.;
        let w = (main.width() - 36.).max(1.);
        let h = if main.height() < 560. { 61. } else { 74. };
        self.kit_header(ui, s, k, rect(x, main.top(), w, h));
        let content = rect(x, main.top() + h, w, (main.height() - h - 38.).max(1.));
        if pad {
            self.pads(ui, s, content);
        } else {
            self.sequencer(ui, s, content);
        }
        let f = rect(main.left(), main.bottom() - 33., main.width(), 33.);
        let c = s.c;
        let p = ui.painter();
        p.rect_filled(f, 0, c.title);
        hline(p, f.left(), f.right(), f.top(), c.stroke);
        let y = f.center().y;
        s.icon(p, "equalizer", f.left() + 22., y, 14., c.accent);
        let pro = self.studio.p(k);
        txt(
            p,
            pos2(f.left() + 38., y),
            Align2::LEFT_CENTER,
            tr("混音台"),
            strong(12.),
            c.text,
        );
        left(
            p,
            f.left() + 85.,
            y,
            format!("{} 通道", pro.tracks.len()),
            11.5,
            c.muted,
        );
        let has_fx = pro
            .tracks
            .iter()
            .filter(|t| t.fx.delay > 0. || t.fx.reverb > 0.)
            .count();
        center(
            p,
            f,
            format!("Delay  ·  Reverb    {has_fx} 路启用"),
            11.,
            c.muted,
        );
        right(
            p,
            f.right() - 34.,
            y,
            format!("主输出 {:.0}%", pro.master * 100.),
            11.5,
            c.secondary,
        );
        s.icon(p, "chevronRight", f.right() - 17., y, 13., c.secondary);
        if hit(ui, f, ("mixpanel", k as u8)).clicked() {
            self.studio.panel_in(Some(k), Drawer::Mixer, 0);
        }
    }
    /// Floating Pad / Sequencer windows drawn over the library and every page.
    /// Independent native OS windows for Pad and Step Sequencer (embedded
    /// floating card only when running offscreen / in unit tests).
    pub(super) fn draw_floats(&mut self, ctx: &Context, s: Skin<'_>, screen: Rect) {
        for k in [Kind::Kit, Kind::Pattern] {
            if !self.studio.float(k).open {
                continue;
            }
            let w = self.studio.float(k).clone();
            let (min_w, min_h, fallback) = if k == Kind::Kit {
                (660., 540., [180., 96., 960., 680.])
            } else {
                (880., 520., [120., 80., 1120., 680.])
            };
            let saved = if k == Kind::Kit {
                self.prefs.pad_window
            } else {
                self.prefs.seq_window
            };
            let init = saved.get(fallback);
            let x = init[0].clamp(-8000., 24000.);
            let y = init[1].clamp(-8000., 24000.);
            let win_w = init[2].clamp(min_w, 3840.);
            let win_h = init[3].clamp(min_h, 2160.);
            let title = format!(
                "{} · {}",
                self.lang.t(if k == Kind::Kit {
                    "pad.title"
                } else {
                    "sequencer.title"
                }),
                self.studio.p(k).title
            );
            let app_id = if k == Kind::Kit {
                "site.samplerhub.pad"
            } else {
                "site.samplerhub.sequencer"
            };
            let mut builder = egui::ViewportBuilder::default()
                .with_title(title)
                .with_app_id(app_id)
                .with_decorations(true)
                .with_resizable(true)
                .with_inner_size(vec2(win_w, win_h))
                .with_position(pos2(x, y))
                .with_min_inner_size(vec2(min_w, min_h))
                .with_icon(self.studio.icon.clone());
            if w.pinned {
                builder = builder.with_window_level(egui::WindowLevel::AlwaysOnTop);
            }
            ctx.show_viewport_immediate(
                super::studio::tool_viewport_id(k),
                builder,
                |c_ctx, class| {
                    let icons = self.icons.clone();
                    let skin = Skin {
                        c: self.colors,
                        icons: &icons,
                        radius: self.prefs.layout.radius,
                    };
                    if class == egui::ViewportClass::Embedded {
                        self.run_embedded_tool(c_ctx, k, skin, screen);
                    } else {
                        self.run_native_tool(c_ctx, k, skin);
                    }
                },
            );
        }
        let _ = s;
    }

    fn run_native_tool(&mut self, c_ctx: &Context, k: Kind, s: Skin<'_>) {
        let (close_req, focused, minimized, outer, inner) = c_ctx.input(|i| {
            (
                i.viewport().close_requested(),
                i.viewport().focused,
                i.viewport().minimized,
                i.viewport().outer_rect,
                i.viewport().inner_rect,
            )
        });
        if close_req {
            self.close_float(k);
            return;
        }
        {
            let fw = self.studio.float_mut(k);
            fw.minimized = minimized.unwrap_or(false);
            if fw.want_focus {
                c_ctx.send_viewport_cmd(egui::ViewportCommand::Minimized(false));
                c_ctx.send_viewport_cmd(egui::ViewportCommand::Focus);
                fw.want_focus = false;
                self.studio.front = Some(k);
            } else if focused == Some(true) {
                self.studio.front = Some(k);
            }
        }
        if minimized != Some(true)
            && let (Some(outer), Some(inner)) = (outer, inner)
        {
            let fw = self.studio.float_mut(k);
            fw.rect = outer;
            let slot = if k == Kind::Kit {
                &mut self.prefs.pad_window
            } else {
                &mut self.prefs.seq_window
            };
            let changed = (slot.x - outer.left()).abs() > 0.5
                || (slot.y - outer.top()).abs() > 0.5
                || (slot.w - inner.width()).abs() > 0.5
                || (slot.h - inner.height()).abs() > 0.5;
            slot.x = outer.left();
            slot.y = outer.top();
            slot.w = inner.width();
            slot.h = inner.height();
            slot.pinned = self.studio.float(k).pinned;
            if changed {
                self.prefs_due = Some(Instant::now());
            }
        }
        egui::CentralPanel::default()
            .frame(egui::Frame::NONE.fill(s.c.bg))
            .show(c_ctx, |ui| {
                let r = ui.max_rect();
                self.tool_window_layout(ui, s, k, r);
            });
        self.tool_window_input(c_ctx, k);
        self.draw_stacks_menu(c_ctx, k, s);
    }

    fn run_embedded_tool(&mut self, ctx: &Context, k: Kind, s: Skin<'_>, screen: Rect) {
        let win = self.studio.float(k).clone();
        if win.minimized {
            return;
        }
        let min_w = if k == Kind::Kit { 610. } else { 760. };
        let min_h = if k == Kind::Kit { 480. } else { 520. };
        let mut rect_now = clamp_float(win.rect, screen, min_w, min_h);
        let before = rect_now;
        let idnum = k as u8;
        let c = s.c;
        let title_key = if k == Kind::Kit {
            "pad.title"
        } else {
            "sequencer.title"
        };
        let title_icon = if k == Kind::Kit { "grid" } else { "equalizer" };
        let active = self.studio.front == Some(k);
        let project = self.studio.p(k).title.clone();
        let lang = self.lang;
        let shown = Area::new(Id::new(("embedded_tool", idnum)))
            .order(Order::Foreground)
            .fixed_pos(rect_now.min)
            .show(ctx, |ui| {
                let (box_r, _) = ui.allocate_exact_size(rect_now.size(), Sense::hover());
                let title = rect(box_r.left(), box_r.top(), box_r.width(), 40.);
                let drag_area = rect(
                    title.left() + 12.,
                    title.top(),
                    (title.width() - 118.).max(1.),
                    40.,
                );
                let drag = ui.interact(
                    drag_area,
                    ui.id().with("float_drag"),
                    Sense::click_and_drag(),
                );
                if drag.dragged() {
                    rect_now =
                        clamp_float(rect_now.translate(drag.drag_delta()), screen, min_w, min_h);
                }
                if ui.input(|i| i.pointer.any_pressed())
                    && ui.input(|i| i.pointer.interact_pos().is_some_and(|p| box_r.contains(p)))
                    && self.studio.front != Some(k)
                {
                    self.studio.front = Some(k);
                }
                let corner = rect(box_r.right() - 16., box_r.bottom() - 16., 16., 16.);
                let rr = ui
                    .interact(
                        rect(
                            box_r.right() - 6.,
                            box_r.top() + 40.,
                            6.,
                            box_r.height() - 56.,
                        ),
                        ui.id().with("float_r"),
                        Sense::drag(),
                    )
                    .on_hover_cursor(CursorIcon::ResizeHorizontal);
                if rr.dragged() {
                    rect_now.max.x = (rect_now.right() + rr.drag_delta().x)
                        .max(rect_now.left() + min_w.min(screen.width() - 16.));
                    rect_now = clamp_float(rect_now, screen, min_w, min_h);
                }
                let rb = ui
                    .interact(
                        rect(box_r.left(), box_r.bottom() - 6., box_r.width() - 16., 6.),
                        ui.id().with("float_b"),
                        Sense::drag(),
                    )
                    .on_hover_cursor(CursorIcon::ResizeVertical);
                if rb.dragged() {
                    rect_now.max.y = (rect_now.bottom() + rb.drag_delta().y)
                        .max(rect_now.top() + min_h.min(screen.height() - 16.));
                    rect_now = clamp_float(rect_now, screen, min_w, min_h);
                }
                let rc = ui
                    .interact(corner, ui.id().with("float_c"), Sense::drag())
                    .on_hover_cursor(CursorIcon::ResizeNwSe);
                if rc.dragged() {
                    let d = rc.drag_delta();
                    rect_now.max.x += d.x;
                    rect_now.max.y += d.y;
                    rect_now = clamp_float(rect_now, screen, min_w, min_h);
                }
                let p = ui.painter();
                shadow(p, box_r, s.radius, 26);
                p.rect(
                    box_r,
                    s.radius,
                    c.bg,
                    Stroke::new(1.0_f32, c.border),
                    StrokeKind::Inside,
                );
                p.rect_filled(
                    title,
                    CornerRadius {
                        nw: s.radius,
                        ne: s.radius,
                        ..Default::default()
                    },
                    c.title,
                );
                hline(p, box_r.left(), box_r.right(), title.bottom(), c.stroke);
                s.icon(
                    p,
                    title_icon,
                    title.left() + 22.,
                    title.center().y,
                    15.,
                    c.accent,
                );
                txt(
                    p,
                    pos2(title.left() + 36., title.center().y),
                    Align2::LEFT_CENTER,
                    lang.t(title_key),
                    strong(13.),
                    c.text,
                );
                let tw = p
                    .layout_no_wrap(lang.t(title_key).to_owned(), strong(13.), c.text)
                    .size()
                    .x;
                let rest = title.width() - 118. - (36. + tw + 10.);
                if rest > 40. {
                    fit(
                        p,
                        rect(
                            title.left() + 36. + tw + 10.,
                            title.center().y - 10.,
                            rest,
                            20.,
                        ),
                        &project,
                        font(11.5),
                        c.muted,
                    );
                }
                let close = rect(title.right() - 40., title.top() + 7., 28., 26.);
                let min = rect(title.right() - 72., title.top() + 7., 28., 26.);
                let ch = hit(ui, close, "float_close");
                if ch.hovered() {
                    p.rect_filled(close, 6, c.red);
                }
                center(
                    p,
                    close,
                    "×",
                    17.,
                    if ch.hovered() {
                        Color32::WHITE
                    } else {
                        c.secondary
                    },
                );
                let mh = hit(ui, min, "float_min");
                if mh.hovered() {
                    p.rect_filled(min, 6, c.track);
                }
                center(
                    p,
                    min,
                    "−",
                    16.,
                    if mh.hovered() { c.text } else { c.secondary },
                );
                let body = rect(
                    box_r.left() + 1.,
                    title.bottom() + 1.,
                    box_r.width() - 2.,
                    box_r.height() - 42.,
                );
                self.tool_window_layout(ui, s, k, body);
                (ch.clicked(), mh.clicked())
            });
        if active {
            ctx.move_to_top(shown.response.layer_id);
        }
        if rect_now != before {
            self.studio.float_mut(k).rect = rect_now;
            self.save_float(k);
        }
        if shown.inner.0 {
            self.close_float(k);
        } else if shown.inner.1 {
            self.studio.float_mut(k).minimized = true;
        }
    }

    fn tool_window_layout(&mut self, ui: &mut Ui, s: Skin<'_>, k: Kind, body: Rect) {
        self.studio.hover = None;
        let drawer_open = self.studio.drawer != Drawer::None && self.studio.drawer_for == Some(k);
        let panel_w = if drawer_open {
            (body.width() * 0.34)
                .clamp(270., 340.)
                .min((body.width() - 310.).max(200.))
        } else {
            0.
        };
        let has_panel = drawer_open && panel_w >= 200.;
        let main_r = rect(
            body.left(),
            body.top(),
            body.width() - if has_panel { panel_w + 1. } else { 0. },
            body.height(),
        );
        let mut child = ui.new_child(
            UiBuilder::new()
                .id_salt(("tool_box", k as u8))
                .max_rect(body),
        );
        child.set_clip_rect(body);
        {
            let mut main_ui = child.new_child(
                UiBuilder::new()
                    .id_salt(("tool_main", k as u8))
                    .max_rect(main_r),
            );
            main_ui.set_clip_rect(main_r);
            self.tool_content(&mut main_ui, s, k, main_r);
        }
        if has_panel {
            let panel_r = rect(main_r.right() + 1., body.top(), panel_w, body.height());
            let mut panel_ui = child.new_child(
                UiBuilder::new()
                    .id_salt(("tool_dock", k as u8))
                    .max_rect(panel_r),
            );
            panel_ui.set_clip_rect(panel_r);
            self.studio_panel(&mut panel_ui, s, k, panel_r);
        }
    }

    fn tool_window_input(&mut self, c_ctx: &Context, k: Kind) {
        let dropped: Vec<std::path::PathBuf> = c_ctx.input(|i| {
            i.raw
                .dropped_files
                .iter()
                .filter_map(|f| f.path.clone())
                .collect()
        });
        if !dropped.is_empty() {
            self.tool_file_drop(k, c_ctx, dropped);
        }
        if self.dialog != Dialog::None {
            return;
        }
        if !c_ctx.input(|i| i.viewport().focused).unwrap_or(false) {
            return;
        }
        if c_ctx.input(|i| i.key_pressed(Key::Escape)) && !c_ctx.wants_keyboard_input() {
            if self.studio.drawer_for == Some(k) && self.studio.drawer != Drawer::None {
                self.studio.drawer = Drawer::None;
                self.studio.drawer_for = None;
            } else {
                self.close_float(k);
            }
            return;
        }
        self.studio_keys(c_ctx, k);
    }

    fn tool_file_drop(&mut self, k: Kind, c_ctx: &Context, paths: Vec<std::path::PathBuf>) {
        let at = c_ctx.input(|i| i.pointer.hover_pos().or_else(|| i.pointer.latest_pos()));
        let slots = &self.studio.slot_rects[k as usize];
        let hovered = at.and_then(|p| slots.iter().position(|r| r.contains(p)));
        let max = self.studio.p(k).max();
        let count = self.studio.p(k).tracks.len();
        let mut idx = hovered
            .unwrap_or_else(|| self.studio.selected.min(count.saturating_sub(1)))
            .min(max.saturating_sub(1));
        for path in paths {
            if idx >= self.studio.p(k).tracks.len() {
                if k == Kind::Pattern && self.studio.edit(k).add() {
                    self.assign_path(k, idx, path);
                    idx += 1;
                    continue;
                }
                break;
            }
            self.assign_path(k, idx, path);
            idx += 1;
        }
    }

    fn draw_stacks_menu(&mut self, ctx: &Context, k: Kind, s: Skin<'_>) {
        let Some(anchor) = self.studio.stacks_menu else {
            return;
        };
        if !self.studio.float_open(k) {
            self.studio.stacks_menu = None;
            return;
        }
        let items = if k == Kind::Pattern { 3 } else { 2 };
        let w = 286_f32.min(ctx.content_rect().width() - 20.);
        let h = 12. + items as f32 * 34.;
        let x = anchor
            .left()
            .min(ctx.content_rect().right() - w - 8.)
            .max(8.);
        let y = (anchor.bottom() + 4.)
            .min(ctx.content_rect().bottom() - h - 8.)
            .max(8.);
        let mut action = None;
        let shown = Area::new(Id::new(("stacks_menu", k as u8)))
            .order(Order::Foreground)
            .fixed_pos(pos2(x, y))
            .show(ctx, |ui| {
                let (r, _) = ui.allocate_exact_size(vec2(w, h), Sense::hover());
                shadow(ui.painter(), r, 10, 26);
                frame(ui.painter(), r, s.radius, s.c.surface, s.c.border);
                let labels = [
                    tr("新建 Stack 并同步 BPM"),
                    tr("叠加到当前 Stacks"),
                    tr("发送音色与节奏到鼓垫"),
                ];
                for (i, label) in labels.iter().take(items).enumerate() {
                    let row = rect(r.left() + 5., r.top() + 6. + i as f32 * 34., w - 10., 32.);
                    let hit_row = hit(ui, row, ("stacks_opt", i));
                    if hit_row.hovered() {
                        ui.painter().rect_filled(row, 6, s.c.raised);
                    }
                    left(
                        ui.painter(),
                        row.left() + 10.,
                        row.center().y,
                        label,
                        12.,
                        s.c.text,
                    );
                    if hit_row.clicked() {
                        action = Some(i);
                    }
                }
            });
        let _ = shown;
        if let Some(a) = action {
            self.studio.stacks_menu = None;
            match a {
                0 => self.pattern_to_stacks(true),
                1 => self.pattern_to_stacks(false),
                _ => {
                    self.pattern_to_kit();
                    self.open_float(Kind::Kit);
                }
            }
        } else if ctx.input(|i| i.pointer.any_pressed())
            && let Some(p) = ctx.input(|i| i.pointer.interact_pos())
            && !rect(x, y, w, h).contains(p)
            && !anchor.contains(p)
        {
            self.studio.stacks_menu = None;
        }
    }

    fn kit_header(&mut self, ui: &mut Ui, s: Skin<'_>, k: Kind, r: Rect) {
        let pad = k == Kind::Kit;
        let c = s.c;
        let p = ui.painter().clone();
        let y = r.center().y;
        let l = self.lang;
        txt(
            &p,
            pos2(r.left(), y - 9.),
            Align2::LEFT_CENTER,
            l.t(if pad { "pad.title" } else { "sequencer.title" }),
            strong(22.),
            c.text,
        );
        left(
            &p,
            r.left(),
            y + 15.,
            if pad {
                tr("点击或按键触发采样")
            } else {
                tr("多轨循环音序器")
            },
            12.,
            c.muted,
        );
        let items: [(&str, &str, f32); 6] = [
            ("undo", tr("重置"), 68.),
            (
                "refresh",
                if pad {
                    tr("换一组")
                } else {
                    tr("随机生成")
                },
                if pad { 80. } else { 96. },
            ),
            (
                "download",
                if pad { tr("导出") } else { tr("导出 MIDI") },
                if pad { 68. } else { 99. },
            ),
            (
                "folder",
                if pad {
                    tr("载入鼓组")
                } else {
                    tr("载入 Pattern")
                },
                114.,
            ),
            (
                "checkmark",
                if pad {
                    tr("保存鼓组")
                } else {
                    tr("保存 Pattern")
                },
                114.,
            ),
            if pad {
                ("stop", tr("停止全部"), 96.)
            } else {
                ("stack", tr("到 Stacks"), 96.)
            },
        ];
        // Compute full width from right: pin (32) + 6 buttons + spacing, reserving
        // room on the left for the title block so buttons never cover the title.
        let full_w: f32 = 32. + items.iter().map(|x| x.2).sum::<f32>() + 6. * 7.;
        let title_reserve = if r.width() > 420. { 180. } else { 60. };
        let compact = full_w > (r.width() - title_reserve).max(180.);
        let mut end = r.right();
        // Pin button sits at the far right next to reset? Put pin first from right so always accessible.
        end -= 32.;
        let pin_r = rect(end, y - 14., 30., 28.);
        let pinned = self.studio.float(k).pinned;
        let pin_hov = hit(ui, pin_r, ("float_pin", k as u8)).hovered();
        frame(
            &p,
            pin_r,
            s.radius.saturating_sub(1),
            if pinned {
                c.wash()
            } else if pin_hov {
                c.track
            } else {
                c.surface
            },
            if pinned {
                tint(c.accent, 110)
            } else {
                c.border
            },
        );
        s.icon(
            &p,
            "pin",
            pin_r.center().x,
            pin_r.center().y,
            14.,
            if pinned { c.accent } else { c.secondary },
        );
        if hit(ui, pin_r, ("float_pin", k as u8))
            .on_hover_text(if pinned {
                tr("取消置顶")
            } else {
                tr("置顶窗口")
            })
            .clicked()
        {
            self.toggle_pin(ui.ctx(), k);
        }
        end -= 7.;
        let mut menu_anchor = None;
        for (i, (icon, text, width)) in items.into_iter().enumerate() {
            let width = if compact { 32. } else { width };
            end -= width;
            let resp = s
                .button(
                    ui,
                    ("kit_head", k as u8, i),
                    rect(end, y - 15., width, 30.),
                    icon,
                    if compact { "" } else { text },
                    false,
                )
                .on_hover_text(text);
            if resp.clicked() {
                match i {
                    0 => {
                        self.stop_hits();
                        self.stop_pad_seq();
                        self.stop_studio(true);
                        let id = self.studio.p(k).id;
                        *self.studio.edit(k) = Project::new(k);
                        self.studio.edit(k).id = id;
                    }
                    1 if pad => self.suggest(k, None, 9),
                    1 => self.random_steps(),
                    2 if pad => self.studio.panel_in(Some(k), Drawer::Export, 0),
                    2 => self.studio_export(k, Export::Midi),
                    3 => {
                        self.fetch_projects();
                        self.studio.panel_in(Some(k), Drawer::Projects, 0);
                    }
                    4 => self.save_project(k, false),
                    5 if !pad => {
                        menu_anchor = Some(rect(end, y - 15., width, 30.));
                    }
                    _ => {
                        self.stop_hits();
                        self.stop_pad_seq();
                        self.stop_studio(true);
                        self.stop_preview();
                    }
                }
            }
            end -= 7.;
        }
        if pad {
            self.studio.stacks_menu = None;
        } else if let Some(a) = menu_anchor {
            self.studio.stacks_menu = if self.studio.stacks_menu == Some(a) {
                None
            } else {
                Some(a)
            };
        }
    }
    fn pads(&mut self, ui: &mut Ui, s: Skin<'_>, r: Rect) {
        let switch = rect(r.left(), r.top(), r.width(), 34.);
        let toggle_r = rect(r.left(), r.top(), (r.width() - 120.).max(80.), 34.);
        let open = self.studio.pad_seq_open;
        let h = hit(ui, toggle_r, "toggle_kit_seq");
        frame(
            ui.painter(),
            switch,
            s.radius,
            if h.hovered() { s.c.hover } else { s.c.bg },
            s.c.border,
        );
        ui.painter().rect_filled(
            rect(
                switch.left() + 1.,
                switch.top() + 1.,
                (r.width() - 120.).max(80.),
                32.,
            ),
            s.radius.saturating_sub(1),
            if h.hovered() { s.c.hover } else { s.c.bg },
        );
        s.icon(
            ui.painter(),
            if open { "chevronDown" } else { "chevronRight" },
            r.left() + 18.,
            switch.center().y,
            14.,
            s.c.accent,
        );
        left(
            ui.painter(),
            r.left() + 34.,
            switch.center().y,
            self.lang.t("sequencer.title"),
            12.5,
            s.c.text,
        );
        let lw = ui
            .painter()
            .layout_no_wrap(
                self.lang.t("sequencer.title").to_owned(),
                font(12.5),
                s.c.text,
            )
            .size()
            .x;
        if r.width() > 460. {
            left(
                ui.painter(),
                r.left() + 40. + lw,
                switch.center().y,
                if open {
                    tr("左键点亮/擦除 · 右键调力度")
                } else {
                    tr("展开内嵌步进音序器")
                },
                11.5,
                s.c.muted,
            );
        }
        let h = h.on_hover_text(tr("展开或收起鼓垫步进音序器"));
        if h.clicked() {
            self.studio.pad_seq_open = !self.studio.pad_seq_open;
            self.studio.brush = None;
        }
        if s.button(
            ui,
            "kit_to_seq",
            rect(r.right() - 108., r.top() + 3., 102., 28.),
            "equalizer",
            tr("到音序器"),
            false,
        )
        .on_hover_text(tr("将当前鼓组音色与步进节奏送入步进音序器窗口"))
        .clicked()
        {
            self.kit_to_pattern();
            self.open_float(Kind::Pattern);
            return;
        }

        if open {
            let ms_h = 252.;
            let ms = rect(r.left(), switch.bottom() + 6., r.width(), ms_h);
            self.kit_mini_sequencer(ui, s, ms);
            let area = rect(
                r.left(),
                ms.bottom() + 8.,
                r.width(),
                (r.bottom() - ms.bottom() - 8.).max(80.),
            );
            scroll(
                ui,
                area,
                "kit_pad_scroll",
                &mut self.studio.kit_pad_scroll,
                3. * 148. + 16.,
                s.c,
            );
            let origin = pos2(r.left(), area.top() - self.studio.kit_pad_scroll);
            let mut sub = ui.new_child(UiBuilder::new().id_salt("kit_pad_grid").max_rect(area));
            sub.set_clip_rect(area.shrink(1.));
            self.pad_cards(&mut sub, s, origin, area.width() - 12., 148., area.width());
        } else {
            let origin_y = switch.bottom() + 6.;
            let avail = (r.bottom() - origin_y).max(280.);
            let show_help = (avail - 34. - 24.) / 3. >= 124.;
            let card_h = ((avail - if show_help { 34. } else { 0. } - 24.) / 3.).max(110.);
            let origin = pos2(r.left(), origin_y);
            self.pad_cards(ui, s, origin, r.width(), card_h, r.width());
            if show_help {
                let top = origin_y + card_h * 3. + 16. + 6.;
                let help = rect(r.left(), top, r.width(), 28.);
                frame(
                    ui.painter(),
                    help,
                    s.radius.saturating_sub(1),
                    s.c.surface,
                    s.c.border,
                );
                center(
                    ui.painter(),
                    help,
                    tr("使用键盘 Q / W / E / A / S / D / Z / X / C 触发对应打击垫"),
                    12.,
                    s.c.muted,
                );
            }
        }
    }

    fn kit_mini_sequencer(&mut self, ui: &mut Ui, s: Skin<'_>, ms: Rect) {
        let c = s.c;
        let p = ui.painter().clone();
        let k = Kind::Kit;
        frame(&p, ms, s.radius, c.bg, c.border);
        let playing = self.studio.pad_seq.running;
        if s.button(
            ui,
            "kit_seq_play",
            rect(ms.left() + 10., ms.top() + 8., 80., 28.),
            if playing { "stop" } else { "play" },
            if playing { tr("停止") } else { tr("播放") },
            playing,
        )
        .clicked()
        {
            self.toggle_pad_seq();
        }
        left(
            &p,
            ms.left() + 98.,
            ms.top() + 22.,
            tr("16 步循环 · 点亮即试听"),
            11.5,
            c.muted,
        );
        right(
            &p,
            ms.right() - 160.,
            ms.top() + 22.,
            tr("写入力度"),
            11.,
            c.muted,
        );
        let mut vel = self.studio.velocity as f32;
        fader(
            ui,
            "kit_seq_vel",
            rect(ms.right() - 140., ms.top() + 10., 60., 24.),
            &mut vel,
            1.,
            127.,
            c.accent,
        );
        self.studio.velocity = vel.round() as u8;
        right(
            &p,
            ms.right() - 68.,
            ms.top() + 22.,
            self.studio.velocity.to_string(),
            11.,
            c.secondary,
        );
        let label_w = 118_f32.min(ms.width() * 0.28);
        let grid_x = ms.left() + label_w + 12.;
        let grid_w = (ms.right() - 12. - grid_x).max(40.);
        let cw = grid_w / 16.;
        for i in 0..16usize {
            let rr = rect(grid_x + i as f32 * cw, ms.top() + 42., cw, 18.);
            let active = playing && self.studio.pad_seq.active_step == Some(i);
            if active {
                p.rect_filled(rect(rr.left(), rr.top(), cw, 196.), 3, tint(c.accent, 22));
            }
            center(
                &p,
                rr,
                format!("{}", i + 1),
                10.,
                if active { c.accent } else { c.muted },
            );
        }
        for (n, hotkey) in PADS.iter().copied().enumerate() {
            let row_y = ms.top() + 63. + n as f32 * 20.;
            let color = channel(n);
            let track_label = format!("{hotkey} · {}", self.studio.p(k).tracks[n].label());
            fit(
                &p,
                rect(ms.left() + 12., row_y, label_w - 10., 18.),
                &track_label,
                medium(10.5),
                c.text,
            );
            for i in 0..16usize {
                let cell = rect(grid_x + i as f32 * cw + 1., row_y, cw - 2., 18.);
                let cur = self.studio.p(k).tracks[n]
                    .steps
                    .get(i)
                    .copied()
                    .unwrap_or(0);
                let bg = if cur > 0 {
                    tint(color, (110. + cur as f32 * 1.1).min(255.) as u8)
                } else if i % 4 == 0 {
                    c.stroke
                } else {
                    c.track
                };
                p.rect_filled(cell, 3.5, bg);
                let ch = drag_hit(ui, cell, ("kstep", n, i));
                if ch.secondary_clicked() {
                    let next = match cur {
                        0..=40 => 72,
                        41..=99 => 127,
                        _ => 38,
                    };
                    let t = &mut self.studio.edit(k).tracks[n];
                    if t.steps.len() < 16 {
                        t.steps.resize(16, 0);
                    }
                    t.steps[i] = next;
                    if next > 0 {
                        self.trigger(k, n);
                    }
                } else if ch.clicked() {
                    let next = if cur == 0 { self.studio.velocity } else { 0 };
                    let t = &mut self.studio.edit(k).tracks[n];
                    if t.steps.len() < 16 {
                        t.steps.resize(16, 0);
                    }
                    t.steps[i] = next;
                    if next > 0 {
                        self.trigger(k, n);
                    }
                }
            }
        }
    }

    fn pad_cards(
        &mut self,
        ui: &mut Ui,
        s: Skin<'_>,
        origin: Pos2,
        width: f32,
        card_h: f32,
        _full_w: f32,
    ) {
        let c = s.c;
        let k = Kind::Kit;
        let gap = 9.;
        let w = (width - gap * 2.) / 3.;
        let show_sliders = card_h >= 124.;
        for (n, hotkey) in PADS.into_iter().enumerate() {
            let x = origin.x + (n % 3) as f32 * (w + gap);
            let y = origin.y + (n / 3) as f32 * (card_h + gap);
            let card = rect(x, y, w, card_h);
            self.studio.slot_rects[k as usize].push(card);
            let active = self.studio.drawer_for == Some(k)
                && self.studio.drawer != Drawer::None
                && self.studio.selected == n;
            let color = channel(n);
            frame(
                ui.painter(),
                card,
                s.radius,
                c.bg,
                if active { tint(color, 120) } else { c.border },
            );
            let buttons_top = card.bottom() - 26.;
            let zone_bottom = if show_sliders {
                buttons_top - 36.
            } else {
                buttons_top - 6.
            };
            let zone = rect(
                x + 9.,
                card.top() + 7.,
                w - 18.,
                (zone_bottom - (card.top() + 7.)).max(24.),
            );
            let tap = hit(ui, zone, ("pad", n));
            let flash =
                self.studio.flash[n].is_some_and(|t| t.elapsed() < Duration::from_millis(145));
            let playing = self.audio.status(PAD + n).playing;
            let inner = if flash { zone.shrink(1.4) } else { zone };
            let fill = if flash {
                82
            } else if tap.hovered() || playing {
                47
            } else if c.dark {
                35
            } else {
                24
            };
            frame(
                ui.painter(),
                inner,
                s.radius.saturating_sub(2),
                tint(color, fill),
                tint(color, if playing { 108 } else { 56 }),
            );
            let token = rect(inner.left() + 7., inner.top() + 6., 22., 19.);
            ui.painter().rect_filled(token, 5, tint(c.raised, 225));
            let ink = if n == 2 && !c.dark {
                rgb(0xae8c05)
            } else {
                color
            };
            txt(
                ui.painter(),
                token.center(),
                Align2::CENTER_CENTER,
                hotkey,
                strong(10.5),
                ink,
            );
            let t = &self.studio.p(k).tracks[n];
            let mode = rect(inner.right() - 61., inner.top() + 6., 54., 19.);
            let mode_hit = hit(ui, mode, ("pad_mode", n));
            if mode_hit.hovered() {
                ui.painter().rect_filled(mode, 5, tint(c.text, 28));
            }
            center(
                ui.painter(),
                mode,
                if t.fx.muted {
                    "MUTE"
                } else if t.looping {
                    "LOOP"
                } else {
                    "1-SHOT"
                },
                9.,
                if mode_hit.hovered() {
                    c.text
                } else {
                    c.secondary
                },
            );
            let label = if t.asset.is_some() {
                t.label().into()
            } else {
                t.name.to_uppercase()
            };
            if inner.height() >= 66. {
                let big = inner.height() >= 86.;
                let icy = inner.top() + if big { 44. } else { 36. };
                s.icon(
                    ui.painter(),
                    if t.asset.is_some() {
                        "waveform"
                    } else {
                        "speaker"
                    },
                    inner.center().x,
                    icy,
                    if big { 19. } else { 15. },
                    ink,
                );
                let lcy = inner.bottom() - if big { 14. } else { 12. };
                fit(
                    ui.painter(),
                    centered(
                        pos2(inner.center().x, lcy),
                        (inner.width() - 20.).max(24.),
                        18.,
                    ),
                    &label,
                    strong(11.5),
                    c.text,
                );
            } else {
                let lcy = inner.bottom() - 12.;
                fit(
                    ui.painter(),
                    centered(
                        pos2(inner.center().x, lcy),
                        (inner.width() - 20.).max(24.),
                        18.,
                    ),
                    &label,
                    strong(11.5),
                    c.text,
                );
            }
            let over_mode = ui
                .input(|i| i.pointer.interact_pos())
                .is_some_and(|pos| mode.contains(pos));
            if tap.is_pointer_button_down_on()
                && ui.input(|i| i.pointer.primary_pressed())
                && !over_mode
            {
                self.trigger(k, n);
            }
            if mode_hit.on_hover_text(tr("切换单次 / 循环")).clicked() {
                let t = &mut self.studio.edit(k).tracks[n];
                t.looping = !t.looping;
                if !t.looping {
                    self.audio.stop(PAD + n);
                }
            }
            if tap.secondary_clicked() {
                self.studio.panel_in(Some(k), Drawer::Details, n);
            }
            if show_sliders {
                let fx = &mut self.studio.edit(k).tracks[n].fx;
                for (j, (name, value, min)) in
                    [("VOL", &mut fx.gain, 0.), ("PAN", &mut fx.pan, -1.)]
                        .into_iter()
                        .enumerate()
                {
                    let yy = buttons_top - 25. + j as f32 * 16.;
                    left(ui.painter(), card.left() + 10., yy, name, 9.5, c.muted);
                    fader(
                        ui,
                        ("knob", n, j),
                        rect(card.left() + 42., yy - 7., w - 86., 14.),
                        value,
                        min,
                        1.,
                        if c.dark { rgb(0xa1a1a7) } else { rgb(0xb0b0b7) },
                    );
                    let val = if j == 1 && value.abs() < 0.015 {
                        "C".into()
                    } else {
                        format!("{:.0}", *value * 100.)
                    };
                    right(ui.painter(), card.right() - 10., yy, val, 10., c.muted);
                }
            }
            let bw = (w - 24. - 8.) / 3.;
            for (i, (ico, label, help)) in [
                ("sliders", tr("精调"), tr("音高、延迟、混响与包络")),
                ("folder", "", tr("载入本地文件")),
                ("waveform", "", tr("从曲库选择")),
            ]
            .into_iter()
            .enumerate()
            {
                let zone_b = rect(
                    card.left() + 10. + i as f32 * (bw + 4.),
                    buttons_top,
                    bw,
                    23.,
                );
                if s.button(ui, ("pad_act", n, i), zone_b, ico, label, false)
                    .on_hover_text(help)
                    .clicked()
                {
                    match i {
                        0 => self.studio.panel_in(Some(k), Drawer::Details, n),
                        1 => self.load_file(k, n),
                        _ => self.studio.panel_in(Some(k), Drawer::Library, n),
                    }
                }
            }
        }
    }
    pub(super) fn load_file(&mut self, k: Kind, n: usize) {
        if let Some(path) = offscreen::FileDialog::new()
            .add_filter(
                tr("音频 / MIDI"),
                &[
                    "wav", "mp3", "ogg", "m4a", "flac", "aif", "aiff", "aac", "wma", "opus", "mid",
                    "midi",
                ],
            )
            .pick_file()
        {
            self.assign_path(k, n, path);
        }
    }
    fn random_steps(&mut self) {
        let mut rng = samplerhub::fixture::Lcg(samplerhub::store::now() as u32);
        for (n, t) in self
            .studio
            .edit(Kind::Pattern)
            .tracks
            .iter_mut()
            .enumerate()
        {
            if t.locked {
                continue;
            }
            for (step, vel) in t.steps.iter_mut().enumerate() {
                let prob = match n {
                    0 if step % 4 == 0 => 0.91,
                    1 if step % 8 == 4 => 0.9,
                    2 if step % 2 == 0 => 0.82,
                    2 => 0.34,
                    _ => 0.075,
                };
                *vel = if (rng.sample() + 1.) * 0.5 < prob {
                    (94. + rng.sample() * 28.) as u8
                } else {
                    0
                };
            }
        }
    }
    fn sequencer(&mut self, ui: &mut Ui, s: Skin<'_>, r: Rect) {
        let k = Kind::Pattern;
        let c = s.c;
        let x = r.left();
        let y = r.top();
        let w = r.width();
        let toolbar = rect(x, y, w, 50.);
        frame(ui.painter(), toolbar, s.radius, c.bg, c.border);
        let playing = self.studio.active == Some(k);
        let mut cx = x + 12.;
        let play_r = rect(cx, y + 10., 78., 30.);
        if s.button(
            ui,
            "pattern-play",
            play_r,
            if playing { "pause" } else { "play" },
            if playing { tr("暂停") } else { tr("播放") },
            true,
        )
        .clicked()
        {
            self.toggle_studio(k);
        }
        cx = play_r.right() + 11.;
        left(ui.painter(), cx, y + 25., "BPM", 12., c.muted);
        cx += 28.;
        ui.put(
            rect(cx, y + 11., 56., 28.),
            DragValue::new(&mut self.studio.edit(k).bpm)
                .speed(0.4)
                .range(40.0..=260.)
                .fixed_decimals(0),
        );
        cx += 56. + 9.;
        // Meter combos in a child row; advance cursor by their real rendered width
        // so BPM/meter/swing never collide at any window width or language.
        let (beats, bars) = (self.studio.p(k).beats, self.studio.p(k).bars);
        let meter_row = rect(cx, y + 11., (r.right() - 88. - cx).max(40.), 28.);
        let mut meter_ui = ui.new_child(
            UiBuilder::new()
                .id_salt("meter_row")
                .max_rect(meter_row)
                .layout(Layout::left_to_right(Align::Center)),
        );
        meter_ui.spacing_mut().item_spacing.x = 7.;
        meter_ui.spacing_mut().interact_size.y = 27.;
        let denom_resp = ComboBox::from_id_salt("denom")
            .width(44.)
            .selected_text(format!("{beats}/4"))
            .show_ui(&mut meter_ui, |ui| {
                ui.set_width(92.);
                for b in 2..=7 {
                    if ui.selectable_label(b == beats, format!("{b}/4")).clicked() {
                        self.studio.edit(k).adjust_meter(b, bars);
                    }
                }
            });
        let length_resp = ComboBox::from_id_salt("length")
            .width(54.)
            .selected_text(format!("{bars} 小节"))
            .show_ui(&mut meter_ui, |ui| {
                ui.set_width(108.);
                for b in 1..=4 {
                    if ui
                        .selectable_label(b == bars, format!("{b} 小节"))
                        .clicked()
                    {
                        self.studio.edit(k).adjust_meter(beats, b);
                    }
                }
            });
        cx = length_resp
            .response
            .rect
            .right()
            .max(denom_resp.response.rect.right())
            + 14.;
        let right_limit = r.right() - 86.;
        let sw = if right_limit - cx > 420. { 88. } else { 56. };
        left(ui.painter(), cx, y + 25., tr("摇摆"), 12., c.muted);
        cx += 30.;
        fader(
            ui,
            "swing",
            rect(cx, y + 13., sw, 24.),
            &mut self.studio.edit(k).swing,
            0.,
            1.,
            c.accent,
        );
        cx += sw + 6.;
        let swing_txt = format!("{:.0}%", self.studio.p(k).swing * 100.);
        left(ui.painter(), cx, y + 25., &swing_txt, 11.5, c.muted);
        cx += 36.;
        if right_limit - cx > 175. {
            s.icon(ui.painter(), "speaker", cx + 7., y + 25., 14., c.muted);
            fader(
                ui,
                "seqmaster",
                rect(cx + 20., y + 13., 82., 24.),
                &mut self.studio.edit(k).master,
                0.,
                1.,
                c.accent,
            );
            let master_txt = format!("{:.0}%", self.studio.p(k).master * 100.);
            left(ui.painter(), cx + 118., y + 25., master_txt, 11.5, c.muted);
        }
        if s.button(
            ui,
            "pattern-export",
            rect(r.right() - 76., y + 10., 64., 30.),
            "download",
            tr("导出"),
            false,
        )
        .clicked()
        {
            self.studio.panel_in(Some(k), Drawer::Export, 0);
        }
        let wide = w > 860.;
        ui.painter()
            .circle_filled(pos2(x + 5., y + 69.), 2.7, c.accent);
        left(
            ui.painter(),
            x + 15.,
            y + 69.,
            if wide {
                tr("拖过空格连续写入，拖过已亮格连续擦除 · 右键调节单步力度 · 空格播放/停止")
            } else {
                tr("拖动写入或擦除 · 右键调节力度")
            },
            11.5,
            c.muted,
        );
        let steps = self.studio.p(k).steps();
        let shown = (beats as usize * 4).min(steps);
        let active_step = if playing {
            self.studio
                .seq
                .active_step
                .unwrap_or_else(|| self.studio.p(k).position(self.studio.desk(k).pos))
        } else {
            self.studio.p(k).position(self.studio.desk(k).pos)
        };
        if playing && self.studio.brush.is_none() {
            self.studio.page_steps = active_step / shown;
        }
        self.studio.page_steps = self.studio.page_steps.min(bars as usize - 1);
        if bars > 1 {
            for i in 0..bars as usize {
                let zone = rect(
                    r.right() - (bars as usize - i) as f32 * 31.,
                    y + 57.,
                    26.,
                    23.,
                );
                if s.button(
                    ui,
                    ("bar", i),
                    zone,
                    "",
                    &format!("{}", i + 1),
                    self.studio.page_steps == i,
                )
                .clicked()
                {
                    self.studio.page_steps = i;
                    self.studio_seek(k, i as f32 / bars as f32);
                }
            }
        }
        let first = self.studio.page_steps * shown;
        let count = self.studio.p(k).tracks.len();
        let row_h = if r.height() < 445. { 33. } else { 36. };
        let total = 46. + row_h * count as f32 + 68.;
        let holder = rect(x, y + 88., w, (r.height() - 88.).max(80.));
        let view = rect(x, holder.top(), w, holder.height().min(total));
        frame(ui.painter(), view, s.radius, c.bg, c.border);
        scroll(ui, view, "seqRows", &mut self.studio.lane_scroll, total, c);
        let mut sub = ui.new_child(UiBuilder::new().id_salt("seqRows").max_rect(view));
        sub.set_clip_rect(view.shrink(1.));
        let ui = &mut sub;
        let p = ui.painter().clone();
        let origin = view.top() - self.studio.lane_scroll;
        let left_w = (w * 0.28).clamp(232., 282.);
        let grid_x = x + left_w + 14.;
        let grid = rect(
            grid_x,
            origin + 41.,
            (w - left_w - 28.).max(60.),
            row_h * count as f32,
        );
        let cw = grid.width() / shown as f32;
        let header = rect(grid.left(), origin + 6., grid.width(), 32.);
        for i in 0..shown {
            let cpos = rect(
                grid.left() + i as f32 * cw,
                header.top(),
                cw,
                header.height(),
            );
            if playing && active_step == first + i {
                p.rect_filled(
                    cpos.shrink2(vec2(1., 4.)),
                    s.radius.saturating_sub(2),
                    c.wash(),
                );
            }
            center(
                &p,
                cpos,
                format!("{}", first + i + 1),
                11.,
                if playing && active_step == first + i {
                    c.accent
                } else {
                    c.muted
                },
            );
            if hit(ui, cpos, ("jump", first + i))
                .on_hover_text(tr("跳到此步播放"))
                .clicked()
            {
                self.studio_seek(k, (first + i) as f32 / steps as f32);
            }
        }
        hline(&p, x + 14., r.right() - 14., header.bottom(), c.border);
        let mut remove = None;
        let mut clear_steps = None;
        for n in 0..count {
            let color = channel([0, 1, 3, 4, 5, 6, 7, 8, 2, 9][n]);
            let top = grid.top() + n as f32 * row_h;
            let card_w = left_w - 114.;
            let track = rect(x + 14., top + 2., card_w, row_h - 4.);
            let rr = rect(x + 13., top, w - 26., row_h);
            self.studio.slot_rects[k as usize].push(rr);
            if ui.rect_contains_pointer(rr) {
                self.studio.hover = Some(n);
            }
            if !view.intersects(rr) {
                continue;
            }
            let (muted, solo, locked, looping, label) = {
                let t = &self.studio.p(k).tracks[n];
                (
                    t.fx.muted,
                    t.fx.solo,
                    t.locked,
                    t.looping,
                    t.label().to_owned(),
                )
            };
            p.rect_filled(track, s.radius.saturating_sub(2), c.surface);
            let launch = rect(track.left(), track.top(), 26., track.height());
            s.icon(
                &p,
                "speaker",
                launch.center().x,
                launch.center().y,
                13.,
                if muted { c.muted } else { color },
            );
            if hit(ui, launch, ("listen", n))
                .on_hover_text(tr("试听音色"))
                .clicked()
            {
                self.trigger(k, n);
            }
            // M / S quick toggle pills inside the track card.
            let s_r = rect(
                track.right() - 24.,
                track.top() + 4.,
                21.,
                track.height() - 8.,
            );
            let m_r = rect(
                track.right() - 47.,
                track.top() + 4.,
                21.,
                track.height() - 8.,
            );
            let mh = hit(ui, m_r, ("track_m", n)).on_hover_text(tr("静音"));
            let sh = hit(ui, s_r, ("track_s", n)).on_hover_text(tr("独奏"));
            for (rr_b, on, txt_s) in [(m_r, muted, "M"), (s_r, solo, "S")] {
                p.rect_filled(
                    rr_b,
                    4,
                    if on {
                        tint(c.accent, 60)
                    } else {
                        tint(c.muted, 12)
                    },
                );
                center(&p, rr_b, txt_s, 9.5, if on { c.accent } else { c.muted });
            }
            if mh.clicked() {
                let f = &mut self.studio.edit(k).tracks[n].fx;
                f.muted = !f.muted;
            }
            if sh.clicked() {
                self.studio.edit(k).solo(n);
            }
            let label_r = rect(
                track.left() + 26.,
                track.top(),
                (m_r.left() - track.left() - 28.).max(16.),
                track.height(),
            );
            fit(
                &p,
                label_r,
                &label,
                medium(12.),
                if muted { c.muted } else { c.text },
            );
            let name = drag_hit(ui, label_r, ("edit", n))
                .on_hover_text(tr("点击选择采样 · 右键更多操作 · 拖动文件到轨道"));
            if name.clicked() {
                self.studio.panel_in(Some(k), Drawer::Library, n);
            }
            name.context_menu(|ui| {
                if ui.button(tr("试听音色")).clicked() {
                    self.trigger(k, n);
                    ui.close();
                }
                if ui.button(tr("选择采样")).clicked() {
                    self.studio.panel_in(Some(k), Drawer::Library, n);
                    ui.close();
                }
                if ui.button(tr("轨道精调")).clicked() {
                    self.studio.panel_in(Some(k), Drawer::Details, n);
                    ui.close();
                }
                ui.separator();
                if ui
                    .button(if muted {
                        tr("取消静音")
                    } else {
                        tr("静音")
                    })
                    .clicked()
                {
                    let f = &mut self.studio.edit(k).tracks[n].fx;
                    f.muted = !f.muted;
                    ui.close();
                }
                if ui
                    .button(if solo {
                        tr("取消独奏")
                    } else {
                        tr("独奏")
                    })
                    .clicked()
                {
                    self.studio.edit(k).solo(n);
                    ui.close();
                }
                if ui
                    .button(if locked {
                        tr("解锁轨道")
                    } else {
                        tr("锁定轨道")
                    })
                    .clicked()
                {
                    self.studio.edit(k).tracks[n].locked = !locked;
                    ui.close();
                }
                if ui
                    .button(if looping {
                        tr("切换为步进轨")
                    } else {
                        tr("切换为循环轨")
                    })
                    .clicked()
                {
                    self.studio.edit(k).tracks[n].looping = !looping;
                    ui.close();
                }
                if ui
                    .add_enabled(!looping, Button::new(tr("清空本轨步进")))
                    .clicked()
                {
                    clear_steps = Some(n);
                    ui.close();
                }
                ui.separator();
                if ui
                    .button(RichText::new(tr("删除轨道")).color(c.red))
                    .clicked()
                {
                    remove = Some(n);
                    ui.close();
                }
            });
            if looping {
                center(
                    &p,
                    rect(track.right() + 4., top + 4., 48., row_h - 8.),
                    "LOOP",
                    9.5,
                    color,
                );
            } else {
                let cycle_rect = rect(track.right() + 4., top + 4., 50., row_h - 8.);
                let mut cycle = ui.new_child(
                    UiBuilder::new()
                        .id_salt(("cycle", n))
                        .max_rect(cycle_rect)
                        .layout(Layout::left_to_right(Align::Center)),
                );
                let t = &mut self.studio.edit(k).tracks[n];
                cycle.spacing_mut().interact_size.y = row_h - 8.;
                ComboBox::from_id_salt("cycle")
                    .width(30.)
                    .selected_text(t.cycle.to_string())
                    .show_ui(&mut cycle, |ui| {
                        ui.set_width(68.);
                        for j in 1..=steps {
                            ui.selectable_value(&mut t.cycle, j, j.to_string());
                        }
                    });
            }
            if s.tool(
                ui,
                ("remove", n),
                centered(pos2(grid.left() - 13., track.center().y), 22., 24.),
                "xmark",
                false,
                tr("移除轨道"),
            )
            .clicked()
            {
                remove = Some(n);
            }
            let t = &self.studio.p(k).tracks[n];
            if t.looping {
                let lane = rect(
                    grid.left() + 1.,
                    top + 2.,
                    (grid.width() - 2.).max(4.),
                    row_h - 4.,
                );
                let hover = ui.rect_contains_pointer(lane);
                frame(
                    &p,
                    lane,
                    6,
                    tint(
                        color,
                        if t.fx.muted {
                            20
                        } else if hover {
                            46
                        } else {
                            32
                        },
                    ),
                    tint(color, if hover { 130 } else { 62 }),
                );
                s.icon(&p, "repeat", lane.left() + 15., lane.center().y, 13., color);
                left(
                    &p,
                    lane.left() + 30.,
                    lane.center().y,
                    if t.asset.is_some() {
                        format!("LOOP  ·  {}  ·  持续循环", t.label())
                    } else {
                        tr("LOOP  ·  点击选择循环采样").to_string()
                    },
                    11.5,
                    if t.fx.muted { c.muted } else { c.secondary },
                );
                let lane_hit = hit(ui, lane, ("loop_pick", n)).on_hover_text(tr("选择循环采样"));
                if lane_hit.clicked() {
                    self.studio.panel_in(Some(k), Drawer::Library, n);
                } else if lane_hit.secondary_clicked() {
                    self.studio.panel_in(Some(k), Drawer::Details, n);
                }
            } else {
                for i in 0..shown {
                    let step = first + i;
                    let velocity = t.steps[step % t.cycle];
                    let cell = rect(
                        grid.left() + i as f32 * cw + 1.,
                        top + 2.,
                        (cw - 2.).max(2.),
                        row_h - 4.,
                    );
                    let hover = ui.rect_contains_pointer(cell);
                    let bg = if velocity > 0 {
                        let alpha = if t.fx.muted {
                            60
                        } else {
                            (100. + velocity as f32 * 1.30).min(255.) as u8
                        };
                        tint(color, alpha)
                    } else if hover {
                        c.selected
                    } else if step.is_multiple_of(4) {
                        c.stroke
                    } else {
                        c.track
                    };
                    p.rect_filled(cell, s.radius.min(5), bg);
                    if playing && active_step == step {
                        p.rect_stroke(
                            cell,
                            s.radius.min(5),
                            Stroke::new(1.5_f32, c.accent),
                            StrokeKind::Inside,
                        );
                    }
                    if step >= t.cycle {
                        p.rect_filled(cell, s.radius.min(5), tint(c.bg, 130));
                    }
                }
            }
        }
        let drag = drag_hit(ui, grid, "brush");
        if let Some(at) = drag.interact_pointer_pos().filter(|p| grid.contains(*p)) {
            let n = (((at.y - grid.top()) / row_h) as usize).min(count - 1);
            let i = first + (((at.x - grid.left()) / cw) as usize).min(shown - 1);
            let val = self.studio.velocity;
            let looping = self.studio.p(k).tracks[n].looping;
            if drag.secondary_clicked() && !looping {
                let t = &mut self.studio.edit(k).tracks[n];
                let v = &mut t.steps[i % t.cycle];
                *v = match *v {
                    0..=40 => 72,
                    41..=99 => 127,
                    _ => 38,
                };
                let velocity = *v;
                self.notice(format!("力度  {velocity}"));
            } else if (drag.is_pointer_button_down_on() || drag.clicked()) && !looping {
                let old = self.studio.brush;
                let t = &mut self.studio.edit(k).tracks[n];
                let mut audition = false;
                if !t.locked {
                    let (start, v) = match old {
                        Some((prev, j, v)) if prev == n => (j, v),
                        Some((_, _, v)) => (i, v),
                        None => (i, if t.steps[i % t.cycle] == 0 { val } else { 0 }),
                    };
                    for j in start.min(i)..=start.max(i) {
                        let idx = j % t.cycle;
                        if t.steps[idx] != v {
                            t.steps[idx] = v;
                            if v > 0 {
                                audition = true;
                            }
                        }
                    }
                    self.studio.brush = Some((n, i, v));
                }
                if audition {
                    self.trigger(k, n);
                }
            }
        }
        if let Some(n) = clear_steps {
            let steps = &mut self.studio.edit(k).tracks[n].steps;
            steps.fill(0);
        }
        let bottom = rect(x + 14., grid.bottom() + 10., w - 28., 51.);
        frame(&p, bottom, s.radius.saturating_sub(1), c.bg, c.border);
        if s.button(
            ui,
            "add-track",
            rect(bottom.left() + 9., bottom.top() + 10., 137., 30.),
            "plus",
            &format!("添加轨道  {count}/10"),
            false,
        )
        .clicked()
            && !self.studio.edit(k).add()
        {
            self.notice(tr("最多可添加 10 条轨道"));
        }
        if s.button(
            ui,
            "add-loop-track",
            rect(bottom.left() + 153., bottom.top() + 10., 112., 30.),
            "repeat",
            tr("添加循环轨"),
            false,
        )
        .on_hover_text(tr("整段采样持续循环，不参与步进触发"))
        .clicked()
        {
            let p_mut = self.studio.edit(k);
            if !p_mut.add() {
                self.notice(tr("最多可添加 10 条轨道"));
            } else {
                let n = p_mut.tracks.len() - 1;
                p_mut.tracks[n].looping = true;
                p_mut.tracks[n].name = "Loop".into();
                self.studio.selected = n;
                self.studio.panel_in(Some(k), Drawer::Library, n);
            }
        }
        if bottom.width() > 500. {
            right(
                &p,
                bottom.right() - 135.,
                bottom.center().y,
                tr("写入力度"),
                12.,
                c.muted,
            );
            let mut vel = self.studio.velocity as f32;
            fader(
                ui,
                "velocity",
                rect(bottom.right() - 122., bottom.center().y - 12., 76., 24.),
                &mut vel,
                1.,
                127.,
                c.accent,
            );
            self.studio.velocity = vel.round() as u8;
            right(
                &p,
                bottom.right() - 12.,
                bottom.center().y,
                self.studio.velocity.to_string(),
                12.,
                c.secondary,
            );
        }
        if let Some(n) = remove {
            if count > 1 {
                self.studio.edit(k).tracks.remove(n);
                self.studio.drawer = Drawer::None;
                self.studio.drawer_for = None;
            } else {
                self.studio.edit(k).tracks[0].steps.fill(0);
            }
        }
    }
}

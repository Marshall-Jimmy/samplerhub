use super::studio::Drawer;
use super::*;
use samplerhub::{
    scene::{self, Bus, Role},
    studio::Kind,
};

impl Hub {
    pub(super) fn scene_panel(&mut self, ui: &mut Ui, s: Skin<'_>) {
        let c = s.c;
        let p = self.studio.edit(Kind::Scene);
        section(ui, s, tr("时间与交付"), "sliders");
        ui.horizontal(|ui| {
            ui.label(tr("帧率"));
            ComboBox::from_id_salt("fps")
                .width(100.)
                .selected_text(format!("{} fps", p.fps))
                .show_ui(ui, |ui| {
                    ui.set_width(160.);
                    for f in [23.976, 24., 25., 29.97, 30., 48., 50., 59.94, 60.] {
                        ui.selectable_value(&mut p.fps, f, format!("{f} fps"));
                    }
                });
            ui.checkbox(&mut p.scene.snap, tr("吸附到帧"));
        });
        muted(
            ui,
            c,
            format!("非丢帧时间码  ·  {}", scene::timecode(p.seconds, p.fps)),
        );
        ui.checkbox(&mut p.scene.match_loudness, tr("导出混音时匹配响度"));
        ui.horizontal(|ui| {
            ui.add(
                DragValue::new(&mut p.scene.target_lufs)
                    .speed(0.1)
                    .range(-60.0..=-5.0)
                    .fixed_decimals(1)
                    .suffix(" LUFS"),
            );
            for level in [-27., -24., -23., -14.] {
                if ui
                    .selectable_label(p.scene.target_lufs == level, format!("{level}"))
                    .clicked()
                {
                    p.scene.target_lufs = level;
                }
            }
        });
        muted(ui, c, tr("真峰值上限 −1 dBTP。分轨保留各自的电平。"));
        sep(ui, c);
        section(ui, s, tr("分组试听"), "equalizer");
        let mut solo = None;
        for role in Role::ALL {
            let bus = Bus::Role(role);
            let count = p.tracks.iter().filter(|t| bus.includes(t.cue)).count();
            let (r, _) = ui.allocate_exact_size(vec2(ui.available_width(), 23.), Sense::hover());
            ui.painter()
                .circle_filled(pos2(r.left() + 5., r.center().y), 4., rgb(role.color()));
            left(
                ui.painter(),
                r.left() + 18.,
                r.center().y,
                format!("{}  ·  {}", role.title(), role.code()),
                12.5,
                c.text,
            );
            right(
                ui.painter(),
                r.right() - 42.,
                r.center().y,
                format!("{count} 轨"),
                11.5,
                c.secondary,
            );
            if count > 0
                && s.button(
                    ui,
                    ("solo_role", role as u8),
                    rect(r.right() - 30., r.top(), 28., 23.),
                    "",
                    "S",
                    p.scene.solo == Some(bus),
                )
                .on_hover_text(tr("独奏这一组"))
                .clicked()
            {
                solo = Some(bus);
            }
        }
        if let Some(bus) = solo {
            p.solo_bus(bus);
        }
        if p.scene.solo.is_some() && secondary(ui, c, tr("退出分组独奏")).clicked() {
            p.scene.solo = None;
        }
        for character in [false, true] {
            sep(ui, c);
            ui.push_id(character, |ui| {
                let title = if character {
                    tr("角色")
                } else {
                    tr("场景")
                };
                ui.horizontal(|ui| {
                    ui.label(RichText::new(title).font(strong(14.)).color(c.text));
                    ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                        if secondary(ui, c, tr("＋ 添加")).clicked() {
                            p.scene.add(character, "");
                        }
                    });
                });
                if p.scene.labels(character).is_empty() {
                    muted(ui, c, format!("添加{title}后，在轨道精调中分配。"));
                }
                let mut remove = None;
                let mut solo = None;
                let list = if character {
                    &mut p.scene.characters
                } else {
                    &mut p.scene.scenes
                };
                for label in list {
                    ui.push_id(label.id, |ui| {
                        ui.horizontal(|ui| {
                            let color = rgb(label.color).to_array();
                            let mut v = [color[0], color[1], color[2]];
                            if ui.color_edit_button_srgb(&mut v).changed() {
                                label.color = u32::from_be_bytes([0, v[0], v[1], v[2]]);
                            }
                            ui.add(
                                TextEdit::singleline(&mut label.name)
                                    .desired_width((ui.available_width() - 80.).max(55.))
                                    .hint_text(title),
                            );
                            let bus = if character {
                                Bus::Character(label.id)
                            } else {
                                Bus::Scene(label.id)
                            };
                            let count = p.tracks.iter().filter(|t| bus.includes(t.cue)).count();
                            if ui
                                .add_enabled(
                                    count > 0,
                                    Button::new("S").selected(p.scene.solo == Some(bus)),
                                )
                                .on_hover_text(format!("独奏 {count} 轨"))
                                .clicked()
                            {
                                solo = Some(bus);
                            }
                            if ui
                                .small_button("×")
                                .on_hover_text(tr("移除标签，保留音轨"))
                                .clicked()
                            {
                                remove = Some(label.id);
                            }
                        })
                    });
                }
                if let Some(id) = remove {
                    p.clear_label(character, id);
                }
                if let Some(bus) = solo {
                    p.solo_bus(bus);
                }
            });
        }
    }

    pub(super) fn cue_panel(&mut self, ui: &mut Ui, s: Skin<'_>, index: usize) {
        let c = s.c;
        let p = self.studio.edit(Kind::Scene);
        let tag = p.tracks[index].cue;
        let mut next = tag;
        ui.horizontal(|ui| {
            ui.label(tr("分组"));
            ComboBox::from_id_salt(("role", index))
                .width(164.)
                .selected_text(format!("{}  ·  {}", tag.role.title(), tag.role.code()))
                .show_ui(ui, |ui| {
                    ui.set_width(224.);
                    for role in Role::ALL {
                        ui.selectable_value(
                            &mut next.role,
                            role,
                            format!("{}  ·  {}", role.title(), role.code()),
                        );
                    }
                });
        });
        for character in [false, true] {
            ui.horizontal(|ui| {
                ui.label(if character {
                    tr("角色")
                } else {
                    tr("场景")
                });
                let id = if character {
                    &mut next.character
                } else {
                    &mut next.scene
                };
                let label = p
                    .scene
                    .label(character, *id)
                    .map_or(tr("未指定"), |s| s.name.as_str());
                ComboBox::from_id_salt(("label", index, character))
                    .width(164.)
                    .selected_text(label)
                    .show_ui(ui, |ui| {
                        ui.set_width(224.);
                        ui.selectable_value(id, None, tr("未指定"));
                        for item in p.scene.labels(character) {
                            ui.selectable_value(id, Some(item.id), &item.name);
                        }
                    });
            });
        }
        if next.role != tag.role && p.tracks[index].name == tag.role.title() {
            p.tracks[index].name = next.role.title().into();
        }
        p.tracks[index].cue = next;
        let mut at = p.cue_at(p.tracks[index].at);
        ui.horizontal(|ui| {
            ui.label(tr("起点"));
            if p.scene.snap {
                let mut n = scene::frames(at, p.fps);
                if ui
                    .add(
                        DragValue::new(&mut n)
                            .speed(0.3)
                            .range(0..=scene::frames(p.seconds, p.fps))
                            .suffix(tr(" 帧")),
                    )
                    .changed()
                {
                    at = scene::seconds(n, p.fps);
                }
            } else {
                ui.add(
                    DragValue::new(&mut at)
                        .speed(0.002)
                        .range(0.0..=p.seconds)
                        .fixed_decimals(3)
                        .suffix(" s"),
                );
            }
            ui.label(
                RichText::new(scene::timecode(at, p.fps))
                    .monospace()
                    .color(c.secondary),
            );
        });
        p.tracks[index].at = p.cue_at(at);
        if secondary(ui, c, tr("管理场景与角色")).clicked() {
            self.studio.panel_in(None, Drawer::Scene, index);
        }
    }
}

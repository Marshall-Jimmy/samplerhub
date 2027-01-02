use super::online::Action;
use super::*;
use samplerhub::{
    finder::{self, PRESETS, Plan, Request},
    online::{Item, Source},
    studio::{Asset, Kind, Project},
};
pub(super) enum Event {
    Plan(u64, Result<Plan, String>),
}
pub(super) struct Finder {
    pub busy: bool,
    pub prompt: String,
    provider: Source,
    model: bool,
    harmonic: bool,
    scope: u8,
    pub result: Option<Plan>,
    rev: u64,
    offset: f32,
    first: bool,
}
impl Finder {
    pub(super) fn revoke_splice(&mut self) {
        if self.provider == Source::Splice {
            self.rev += 1;
            self.busy = false;
            self.result = None;
        }
    }
}
impl Default for Finder {
    fn default() -> Self {
        Self {
            busy: false,
            prompt: String::new(),
            provider: Source::Lots,
            model: false,
            harmonic: true,
            scope: 0,
            result: None,
            rev: 0,
            offset: 0.,
            first: true,
        }
    }
}
impl Hub {
    pub(super) fn finder_event(&mut self, event: Event) {
        let Event::Plan(id, plan) = event;
        if id != self.finder.rev {
            return;
        }
        self.finder.busy = false;
        match plan {
            Ok(result) => {
                self.finder.offset = 0.;
                self.finder.result = Some(result);
                self.relink_splice();
            }
            Err(message) => self.notice(message),
        }
    }
    fn request_plan(&mut self) {
        if self.finder.prompt.trim().is_empty() {
            self.notice(tr("输入描述，或选择一个风格模板"));
            return;
        }
        if self.finder.scope != 0
            && self.finder.provider == Source::Splice
            && self.prefs.online_license != samplerhub::online::CONSENT
        {
            self.offer_splice();
            return;
        }
        let f = &mut self.finder;
        f.rev += 1;
        f.busy = true;
        let q = Request {
            text: f.prompt.clone(),
            select: f.scope,
            source: f.provider,
            endpoint: self.prefs.endpoint.clone(),
            model: self.prefs.model.clone(),
            use_ai: f.model,
            token: self.secrets.get("ai").cloned().unwrap_or_default(),
            freesound: self.secrets.get("freesound").cloned().unwrap_or_default(),
            harmonic: f.harmonic,
            splice_consent: self.prefs.online_license.clone(),
        };
        let rev = f.rev;
        let all = self.data.all.clone();
        self.backend.mail.background(move || {
            let plan = finder::find(&q, &all).map_err(|e| format!("{e:#}"));
            Ok(Reply::Finder(Box::new(Event::Plan(rev, plan))))
        });
    }
    fn make_selection(&mut self, list: bool) {
        let Some(result) = &self.finder.result else {
            return;
        };
        let mut used = HashSet::new();
        let mut chosen = vec![];
        for group in &result.groups {
            if group.items.is_empty() {
                continue;
            }
            for offset in 0..group.items.len() {
                let index = (group.start + offset) % group.items.len();
                let item = &group.items[index].0;
                if item.index > 0 && used.insert(item.index) {
                    if let Some(row) = self.data.all.iter().find(|r| r.id == item.index) {
                        chosen.push((group.role.clone(), row.clone()));
                    }
                    break;
                }
            }
        }
        if chosen.is_empty() {
            self.notice(tr("请先将在线结果加入本地曲库或单独送入 Stacks"));
            return;
        }
        let title = result.intent.title.clone();
        if list {
            let ids = chosen.iter().map(|(_, s)| s.id).collect();
            self.backend.job(move |db| {
                db.apply(Operation::Create(format!("选样 · {title}"), None))?;
                let id = db.db.last_insert_rowid();
                db.apply(Operation::Edit(ids, Edit::AddTo(id)))?;
                Ok(Reply::Done(tr("已保存到播放列表").into()))
            });
            return;
        }
        let mut stack = Project::new(Kind::Stack);
        stack.title = title;
        let mut iter = chosen.iter();
        for n in 0..8 {
            if let Some(existing) = self.studio.p(Kind::Stack).tracks.get(n)
                && existing.locked
            {
                stack.tracks.push(existing.clone());
                continue;
            }
            let Some((role, row)) = iter.next() else {
                if self
                    .studio
                    .p(Kind::Stack)
                    .tracks
                    .iter()
                    .skip(n + 1)
                    .any(|t| t.locked)
                {
                    stack.add();
                    continue;
                }
                break;
            };
            if stack.assign(n, Asset::from(row.as_ref())).is_ok() {
                let track = &mut stack.tracks[n];
                track.category = row.category;
                track.name = role.clone();
                track.follow_key = category(row.category).parent != 100;
                track.follow_tempo = category(row.category).parent == 104 || row.duration > 1.5;
            }
        }
        if result.intent.bpm > 0 {
            stack.bpm = result.intent.bpm as f32;
        }
        if !result.intent.key.is_empty() {
            stack.key = result.intent.key.clone();
        }
        self.stop_studio(true);
        self.stop_preview();
        *self.studio.edit(Kind::Stack) = stack;
        self.navigate(Page::Stacks);
    }
    pub(super) fn finder_view(&mut self, ui: &mut Ui, s: Skin<'_>, r: Rect) {
        if self.finder.first && self.loaded {
            self.finder.first = false;
            if self.launch.view == "ai" && !self.launch.query.is_empty() {
                self.finder.prompt = self.launch.query.clone();
                if self.launch.demo {
                    self.request_plan();
                }
            }
        }
        let c = s.c;
        let p = ui.painter_at(r);
        let x = r.left() + 22.;
        let y = r.top() + 20.;
        let w = r.width() - 44.;
        let end = x + w;
        let narrow = w < 756.;
        let small = w < 630.;
        txt(
            &p,
            pos2(x, y + 14.),
            Align2::LEFT_CENTER,
            self.lang.t("sidebar.aiFinder"),
            strong(22.),
            c.text,
        );
        let connected =
            !self.prefs.endpoint.trim().is_empty() && !self.prefs.model.trim().is_empty();
        if s.button(
            ui,
            "configure_model",
            rect(end - 111., y, 111., 29.),
            "gearshape",
            tr("配置模型"),
            false,
        )
        .clicked()
        {
            self.settings_tab = 4;
            self.open(Dialog::Settings);
        }
        if connected {
            let toggle = rect(end - 265., y, 142., 29.);
            if s.button(
                ui,
                "choose_endpoint",
                toggle,
                "sparkles",
                if self.finder.model {
                    tr("使用模型")
                } else {
                    tr("仅本地解析")
                },
                self.finder.model,
            )
            .on_hover_text(&self.prefs.endpoint)
            .clicked()
            {
                self.finder.model = !self.finder.model;
            }
        }
        let box_r = rect(x, y + 45., w - 112., 38.);
        frame(
            &p,
            box_r,
            10,
            c.field,
            if ui.memory(|m| m.has_focus(Id::new("prompt"))) {
                c.accent
            } else {
                c.stroke
            },
        );
        s.icon(&p, "sparkles", x + 21., box_r.center().y, 16., c.accent);
        let field = box_r.shrink2(vec2(12., 6.));
        let input = rect(x + 39., field.top(), field.width() - 29., field.height());
        let text = ui.put(
            input,
            TextEdit::singleline(&mut self.finder.prompt)
                .id(Id::new("prompt"))
                .hint_text(tr("描述音色、速度或调性，例如温暖的贝斯，124 BPM，Am"))
                .font(font(13.))
                .vertical_align(Align::Center)
                .frame(false)
                .margin(Margin::ZERO)
                .desired_width(input.width()),
        );
        if s.button(
            ui,
            "send_prompt",
            rect(end - 102., box_r.top(), 102., box_r.height()),
            "search",
            if self.finder.busy {
                tr("取消")
            } else {
                tr("开始选样")
            },
            true,
        )
        .clicked()
            || text.lost_focus() && ui.input(|i| i.key_pressed(Key::Enter))
        {
            if self.finder.busy {
                self.finder.rev += 1;
                self.finder.busy = false;
            } else {
                self.request_plan();
            }
        }
        let ty = y + 98.;
        let width = if small { 218. } else { 270. };
        p.rect_filled(rect(x, ty, width, 32.), 8, c.track);
        for (i, name) in [tr("本地曲库"), tr("在线采样"), tr("本地 + 在线")]
            .into_iter()
            .enumerate()
        {
            let b = rect(
                x + 2. + width / 3. * i as f32,
                ty + 2.,
                width / 3. - 4.,
                28.,
            );
            let active = self.finder.scope == i as u8;
            if active {
                shadow(&p, b, 6, 20);
                frame(&p, b, 6, c.raised, c.stroke);
            }
            center(
                &p,
                b,
                name,
                if small { 11. } else { 12.5 },
                if active { c.text } else { c.secondary },
            );
            if hit(ui, b, ("findScope", i)).clicked() {
                self.finder.scope = i as u8;
            }
        }
        if self.finder.scope != 0 {
            let mut choice = ui.new_child(UiBuilder::new().id_salt("source").max_rect(rect(
                x + width + 15.,
                ty + 2.,
                154.,
                30.,
            )));
            choice.spacing_mut().interact_size.y = 28.;
            ComboBox::from_id_salt("findProvider")
                .width(144.)
                .selected_text(self.finder.provider.name())
                .show_ui(&mut choice, |ui| {
                    ui.set_width(204.);
                    for src in [Source::Splice, Source::Lots, Source::Freesound] {
                        ui.selectable_value(&mut self.finder.provider, src, src.name());
                    }
                });
        }
        if !small {
            let b = rect(end - 178., ty, 178., 31.);
            ui.put(
                b,
                Checkbox::new(&mut self.finder.harmonic, tr("优先同调或近关系调")),
            );
        }
        let sub = if self.finder.model {
            tr("描述发送至所选接口，曲库在本地匹配")
        } else if self.finder.scope == 0 {
            tr("本地匹配使用采样名、分类、标签、BPM 与调性")
        } else if self.finder.provider == Source::Splice {
            tr("在 Splice 官方页面试听，已同步的文件可直接加入 Stacks")
        } else {
            tr("仅向所选来源发送搜索词。可直接试听，或把结果加入 Stacks。")
        };
        fit(&p, rect(x, ty + 40., w, 20.), sub, font(12.), c.muted);
        let body = rect(x, ty + 73., w, r.bottom() - ty - 80.);
        if self.finder.busy {
            let mid = body.center();
            ui.put(
                centered(mid - vec2(0., 20.), 23., 23.),
                Spinner::new().color(c.accent),
            );
            center(
                &p,
                centered(mid + vec2(0., 16.), w, 30.),
                tr("正在整理候选采样…"),
                13.,
                c.muted,
            );
            return;
        }
        if self.finder.result.is_none() {
            let mut child = ui.new_child(UiBuilder::new().id_salt("templates").max_rect(body));
            child.set_clip_rect(body);
            let cols = if narrow { 2 } else { 3 };
            let gap = 12.;
            let cw = (w - gap * (cols - 1) as f32) / cols as f32;
            let total = 36. + (6 / cols) as f32 * 125.;
            scroll(&child, body, "styles", &mut self.finder.offset, total, c);
            let y0 = body.top() - self.finder.offset;
            let p = child.painter().clone();
            txt(
                &p,
                pos2(x, y0 + 14.),
                Align2::LEFT_CENTER,
                tr("从风格开始"),
                strong(15.),
                c.text,
            );
            for (i, (name, terms, bpm, key)) in PRESETS.into_iter().enumerate() {
                let zone = rect(
                    x + (i % cols) as f32 * (cw + gap),
                    y0 + 39. + (i / cols) as f32 * 125.,
                    cw,
                    111.,
                );
                let h = hit(&child, zone, ("preset", i));
                let tone = super::studio_view::channel([4, 6, 3, 0, 7, 5][i]);
                frame(
                    &p,
                    zone,
                    12,
                    if h.hovered() {
                        tint(tone, 20)
                    } else {
                        c.surface
                    },
                    if h.hovered() { tone } else { c.border },
                );
                let a = zone.left() + 15.;
                let top = zone.top();
                let icon = rect(a, top + 14., 31., 31.);
                p.rect_filled(icon, 8, tint(tone, 28));
                s.icons.draw(
                    &p,
                    ["c_synth", "c_piano", "c_pad", "c_fx", "c_bass", "c_drums"][i],
                    icon.center(),
                    19.,
                    tone,
                );
                txt(
                    &p,
                    pos2(a + 42., top + 29.),
                    Align2::LEFT_CENTER,
                    name,
                    strong(14.),
                    c.text,
                );
                fit(
                    &p,
                    rect(a, top + 52., cw - 33., 22.),
                    terms,
                    font(12.),
                    c.secondary,
                );
                left(
                    &p,
                    a,
                    top + 89.,
                    format!("{bpm} BPM   ·   {key}"),
                    12.,
                    c.muted,
                );
                s.icon(
                    &p,
                    "chevronRight",
                    zone.right() - 20.,
                    top + 88.,
                    14.,
                    c.muted,
                );
                if h.clicked() {
                    self.finder.prompt = format!("{name} {bpm} BPM {key}");
                    self.request_plan();
                }
            }
            return;
        }
        self.plan_cards(ui, s, body);
    }
    fn plan_cards(&mut self, ui: &mut Ui, s: Skin<'_>, r: Rect) {
        let c = s.c;
        let narrow = r.width() < 712.;
        let x = r.left();
        let w = r.width() - 6.;
        let end = x + w;
        let groups = self.finder.result.as_ref().map_or(0, |p| p.groups.len());
        let total = 181. + groups as f32 * 206.;
        scroll(ui, r, "plan", &mut self.finder.offset, total, c);
        let y = r.top() - self.finder.offset;
        let mut child = ui.new_child(UiBuilder::new().id_salt("plan_body").max_rect(r));
        child.set_clip_rect(r);
        let ui = &mut child;
        let p = ui.painter().clone();
        let plan = self.finder.result.as_ref().unwrap();
        let summary = rect(x, y, w, 167.);
        frame(&p, summary, 14, c.bg, c.border);
        let ax = x + 20.;
        let right_x = end - if narrow { 160. } else { 207. };
        let title = &plan.intent.title;
        fit(
            &p,
            rect(ax, y + 13., right_x - ax - 135., 32.),
            if title.is_empty() {
                tr("选样方案")
            } else {
                title
            },
            strong(19.),
            c.text,
        );
        let badge = rect(right_x - 127., y + 18., 106., 21.);
        p.rect_filled(badge, 6, c.wash());
        fit(
            &p,
            badge.shrink2(vec2(8., 0.)),
            &plan.provider,
            medium(11.5),
            c.accent,
        );
        let desc = if plan.intent.note.is_empty() {
            plan.intent.terms.join("  ·  ")
        } else {
            plan.intent.note.clone()
        };
        fit(
            &p,
            rect(ax, y + 45., right_x - ax - 19., 21.),
            &desc,
            font(12.5),
            c.secondary,
        );
        let stats = rect(ax, y + 74., right_x - ax - 15., 57.);
        p.rect_filled(stats, 10, c.surface);
        left(&p, ax + 13., y + 89., tr("速度"), 11., c.muted);
        let tempo = if plan.intent.bpm > 0 {
            format!("{} BPM", plan.intent.bpm)
        } else {
            tr("不限").into()
        };
        txt(
            &p,
            pos2(ax + 13., y + 112.),
            Align2::LEFT_CENTER,
            tempo,
            strong(15.),
            c.accent,
        );
        vline(&p, ax + 109., y + 83., y + 122., c.stroke);
        left(&p, ax + 125., y + 89., tr("调性与近关系调"), 11., c.muted);
        let related = finder::related(&plan.intent.key);
        if related.is_empty() {
            left(&p, ax + 125., y + 111., tr("不限"), 12., c.secondary);
        }
        for (i, key) in related.iter().enumerate() {
            let b = rect(ax + 125. + i as f32 * 47., y + 101., 40., 21.);
            if b.right() > stats.right() - 5. {
                break;
            }
            frame(&p, b, 5, c.raised, c.border);
            center(&p, b, key, 12., if i == 0 { c.accent } else { c.text });
        }
        let msg = if !plan.warning.is_empty() {
            plan.warning.as_str()
        } else if groups == 0 {
            tr("未匹配到采样，尝试调整描述或导入文件")
        } else {
            tr("点击试听，拖动名称可发送到工作站")
        };
        fit(
            &p,
            rect(ax, y + 136., right_x - ax - 15., 21.),
            msg,
            font(11.5),
            if plan.warning.is_empty() {
                c.muted
            } else {
                c.orange
            },
        );
        let has_local = plan.groups.iter().any(|g| g.category != 0);
        vline(&p, right_x, y + 17., y + 149., c.border);
        let width = end - right_x - 31.;
        let bx = right_x + 15.;
        if has_local
            && s.button(
                ui,
                "to_stack",
                rect(bx, y + 20., width, 32.),
                "stack",
                tr("组成 Stacks"),
                true,
            )
            .clicked()
        {
            self.make_selection(false);
            return;
        }
        if has_local
            && s.button(
                ui,
                "to_playlist",
                rect(bx, y + 61., width, 32.),
                "list",
                tr("存为播放列表"),
                false,
            )
            .clicked()
        {
            self.make_selection(true);
        }
        if s.button(
            ui,
            "restart",
            rect(bx, y + 111., width, 32.),
            "undo",
            tr("返回风格列表"),
            false,
        )
        .clicked()
        {
            self.finder.result = None;
            self.finder.offset = 0.;
            return;
        }
        let cols = if narrow {
            2
        } else if w > 875. {
            4
        } else {
            3
        };
        for i in 0..groups {
            let top = y + 181. + 206. * i as f32;
            let holder = rect(x, top, w, 192.);
            if !holder.intersects(r) {
                continue;
            }
            let group = &self.finder.result.as_ref().unwrap().groups[i];
            frame(&p, holder, 13, c.bg, c.border);
            let name = txt(
                &p,
                pos2(ax, top + 25.),
                Align2::LEFT_CENTER,
                &group.role,
                strong(14.),
                c.text,
            );
            left(
                &p,
                name.right() + 12.,
                top + 25.,
                format!(
                    "{}  ·  {} 份候选",
                    if group.category == 0 {
                        tr("在线")
                    } else {
                        tr("本地")
                    },
                    group.items.len()
                ),
                11.5,
                c.muted,
            );
            let count = group.items.len();
            if count > cols
                && s.button(
                    ui,
                    ("shuffle", i),
                    rect(end - 95., top + 11., 79., 27.),
                    "refresh",
                    tr("换一批"),
                    false,
                )
                .clicked()
            {
                let group = &mut self.finder.result.as_mut().unwrap().groups[i];
                group.start = (group.start + cols) % count;
            }
            let cw = (w - 32. - (cols - 1) as f32 * 10.) / cols as f32;
            for j in 0..cols.min(count) {
                let group = &self.finder.result.as_ref().unwrap().groups[i];
                let (item, score) = group.items[(group.start + j) % count].clone();
                let cell = rect(x + 16. + j as f32 * (cw + 10.), top + 49., cw, 129.);
                self.candidate(ui, s, cell, &item, score, (i, j));
            }
        }
    }
    fn candidate(
        &mut self,
        ui: &mut Ui,
        s: Skin<'_>,
        r: Rect,
        item: &Item,
        score: f32,
        id: (usize, usize),
    ) {
        let c = s.c;
        let p = ui.painter().clone();
        let x = r.left() + 11.;
        let y = r.top();
        let w = r.width() - 22.;
        let play = self.item_progress(item);
        let local = item.index > 0;
        frame(
            &p,
            r,
            10,
            if play.is_some() { c.wash() } else { c.surface },
            c.border,
        );
        let launch = centered(pos2(x + 14., y + 22.), 28., 28.);
        shadow(&p, launch, 14, 18);
        p.circle_filled(launch.center(), 14., c.raised);
        s.icons.draw(
            &p,
            if play.is_some() { "pause" } else { "play" },
            launch.center(),
            14.,
            c.text,
        );
        let meta = if local {
            format!("{}   ·   {}", item.author, item.key)
        } else {
            item.source.name().into()
        };
        fit(
            &p,
            rect(x + 38., y + 11., w - 40., 21.),
            &meta,
            font(11.),
            c.secondary,
        );
        let name = rect(x, y + 41., w, 20.);
        fit(&p, name, &item.name, medium(12.), c.text);
        let drag = drag_hit(ui, name, ("pick", id)).on_hover_text(&item.name);
        if drag.drag_started() {
            self.online_action(item.clone(), Action::Drag);
        }
        if hit(ui, launch, ("play", id)).clicked() || drag.clicked() {
            if local {
                if let Some(row) = self.data.all.iter().find(|r| r.id == item.index).cloned() {
                    if play.is_some() {
                        self.stop_preview();
                        self.stop_sync();
                    } else {
                        self.audition_asset(Kind::Stack, row);
                    }
                }
            } else {
                self.online_action(item.clone(), Action::Play(0.));
            }
        }
        let wave_data = self.item_wave(item);
        let wr = rect(x, y + 64., w, 26.);
        wave(&p, wr, &wave_data, play.unwrap_or(0.), None, c);
        let stats = if local {
            format!("{} BPM   ·   {:.1}s", item.bpm.round(), item.seconds)
        } else {
            format!("{:.1}s", item.seconds)
        };
        fit(
            &p,
            rect(x, y + 97., w - 89., 23.),
            &stats,
            font(10.5),
            c.muted,
        );
        if score > 0. && w > 170. {
            right(
                &p,
                r.right() - 78.,
                y + 109.,
                format!("{:.0} 分", score * 100.),
                10.5,
                c.accent,
            );
        }
        let b = rect(r.right() - 66., y + 97., 57., 22.);
        p.rect_filled(b, 6, c.wash());
        center(&p, b, "+ Stack", 11., c.accent);
        if hit(ui, b, ("add", id)).clicked() {
            if local {
                if let Some(row) = self.data.all.iter().find(|r| r.id == item.index).cloned() {
                    self.assign(
                        Kind::Stack,
                        self.studio.p(Kind::Stack).tracks.len(),
                        Asset::from(row.as_ref()),
                    );
                }
            } else {
                self.online_action(item.clone(), Action::Stack);
            }
        }
    }
}

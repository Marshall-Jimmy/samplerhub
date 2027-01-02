mod actions;
mod benchmark;
mod browser;
mod bus;
mod chrome;
mod detail;
mod dialogs;
mod finder;
mod frost;
mod ingest;
pub(crate) mod offscreen;
mod online;
mod playback;
mod qa;
mod scenes;
mod semantic;
mod settings;
mod stacks;
mod studio;
mod studio_panel;
mod studio_view;
mod style;
mod tools;
#[cfg(any(windows, target_os = "macos"))]
mod tray;
use bus::*;
use egui::*;
use samplerhub::{
    catalog::{CATEGORIES, category},
    library::{Filter, Row, Sample, Snapshot, Sort, duration, pretty_count},
    prefs::{Language, Preferences, View},
    store::{Edit, FILE, Operation},
    studio::Kind,
};
use std::{
    collections::{HashMap, HashSet},
    path::PathBuf,
    sync::{Arc, atomic::Ordering},
    time::{Duration, Instant},
};
use style::*;

#[derive(Clone, Copy, Default, Debug, PartialEq, Eq)]
enum Page {
    #[default]
    Library,
    Favorites,
    Recent,
    Midi,
    Stacks,
    Online,
    Ai,
    Scene,
}
#[derive(Clone, Copy, Default, Debug, PartialEq, Eq)]
enum Dialog {
    #[default]
    None,
    Filters,
    NewList,
    NewSmart,
    Rename,
    Tags,
    Settings,
    Help,
    Docs,
    Layout,
    Stats,
    Similar,
    Remove,
    History,
    Playback,
    Tools,
}
#[derive(Default)]
struct Transport {
    row: Option<Row>,
    count: bool,
    playing: bool,
    progress: f32,
    muted: bool,
    ab: (Option<f32>, Option<f32>),
}
pub(crate) struct Hub {
    #[cfg(any(windows, target_os = "macos"))]
    tray: Option<tray::Tray>,
    semantic: semantic::Semantic,
    discover: online::Discovery,
    finder: finder::Finder,
    tools_state: tools::Tools,
    studio: studio::Studio,
    backdrop: frost::Backdrop,
    smoke: qa::Smoke,
    audio: playback::Playback,
    ingest: ingest::Ingest,
    launch: crate::Launch,
    prefs: Preferences,
    saved: Preferences,
    lang: &'static Language,
    icons: Arc<Icons>,
    colors: Palette,
    backend: Backend,
    data: Snapshot,
    loaded: bool,
    page: Page,
    dialog: Dialog,
    filter: Filter,
    similar: Option<Seed>,
    sound_input: Option<Arc<samplerhub::recording::Control>>,
    matching_file: bool,
    seed_picker: dialogs::SeedPicker,
    waves: lru::LruCache<i64, Arc<[f32]>>,
    waiting: HashSet<i64>,
    ask: Vec<i64>,
    viewport_height: f32,
    viewport_cols: usize,
    scroll: f32,
    nav_scroll: f32,
    list_scroll: f32,
    expanded: HashSet<i64>,
    nav_files: bool,
    nav_open: bool,
    selected: HashSet<i64>,
    anchor: Option<i64>,
    focus: Option<i64>,
    detail: Option<Row>,
    midi_preview: Option<Arc<samplerhub::midi::Song>>,
    features: Vec<f32>,
    cues: Arc<samplerhub::migration::Cues>,
    player: Transport,
    query_due: Option<Instant>,
    prefs_due: Option<Instant>,
    toast: Option<(String, Instant)>,
    busy: String,
    input: String,
    aux: String,
    list_id: i64,
    undo: Vec<Vec<i64>>,
    redo: Vec<Vec<i64>>,
    ready_at: Option<Instant>,
    view_ready: u32,
    capture_sent: bool,
    output_written: bool,
    drag_paths: Vec<PathBuf>,
    drag_internal: bool,
    drag_ticks: u32,
    own_drag_guard: Option<(std::collections::HashSet<PathBuf>, Instant)>,
    start: Instant,
    secrets: HashMap<String, String>,
    key_target: Option<String>,
    settings_tab: usize,
    layout_backup: Option<samplerhub::prefs::Layout>,
    draft: Option<Sample>,
}
impl Hub {
    pub fn new(
        cc: &eframe::CreationContext<'_>,
        launch: crate::Launch,
        prefs: Preferences,
    ) -> Self {
        Self::create(&cc.egui_ctx, launch, prefs)
    }
    fn create(ctx: &Context, launch: crate::Launch, prefs: Preferences) -> Self {
        let start = Instant::now();
        let backend = Backend::new(ctx, launch.profile.join(FILE));
        let filter = Filter {
            text: launch.query.clone(),
            semantic: launch.view == "semantic",
            ..Default::default()
        };
        backend.query(filter.clone(), None, None);
        if prefs.automatic_backup && !launch.demo {
            let n = prefs.backup_count;
            backend.job(move |db| {
                db.automatic_backup(n)?;
                Ok(Reply::None)
            });
        }
        ctx.set_zoom_factor(prefs.layout.scale);
        install_fonts(ctx);
        let colors = Palette::new(prefs.dark, prefs.accent);
        colors.apply(ctx);
        let icons = Arc::new(Icons::new(ctx));
        let lang = activate_labels(&prefs.lang);
        let padseq_view = launch.view == "padseq";
        let mut open_tool = None;
        let page = match launch.view.as_str() {
            "scene" | "board" | "cue" => Page::Scene,
            "stacks" => Page::Stacks,
            "pad" => {
                open_tool = Some(Kind::Kit);
                Page::Library
            }
            "padseq" => {
                open_tool = Some(Kind::Kit);
                Page::Library
            }
            "sequencer" => {
                open_tool = Some(Kind::Pattern);
                Page::Library
            }
            "ai" => Page::Ai,
            "online" | "splice" => Page::Online,
            _ => Page::Library,
        };
        let dialog = match launch.view.as_str() {
            "tools" => Dialog::Tools,
            "settings" | "model" => Dialog::Settings,
            "stats" => Dialog::Stats,
            "filters" => Dialog::Filters,
            "layout" => Dialog::Layout,
            "similar" => Dialog::Similar,
            "help" => Dialog::Help,
            _ => Dialog::None,
        };
        let settings_tab = if launch.view == "model" { 4 } else { 0 };
        let mut studio = studio::Studio::new(&backend);
        studio.init_floats(&prefs);
        let mut hub = Self {
            #[cfg(any(windows, target_os = "macos"))]
            tray: None,
            semantic: Default::default(),
            discover: online::Discovery::new(&backend, &launch),
            finder: Default::default(),
            tools_state: Default::default(),
            studio,
            backdrop: Default::default(),
            smoke: Default::default(),
            audio: playback::Playback::new(backend.mail.clone()),
            ingest: Default::default(),
            launch,
            saved: prefs.clone(),
            prefs,
            lang,
            icons,
            colors,
            backend,
            data: Snapshot::default(),
            loaded: false,
            page,
            dialog,
            filter,
            similar: None,
            sound_input: None,
            matching_file: false,
            seed_picker: Default::default(),
            waves: lru::LruCache::new(2400.try_into().unwrap()),
            waiting: HashSet::new(),
            ask: vec![],
            viewport_height: 450.,
            viewport_cols: 1,
            scroll: 0.,
            nav_scroll: 0.,
            list_scroll: 0.,
            expanded: HashSet::from([100]),
            nav_files: false,
            nav_open: true,
            selected: HashSet::new(),
            anchor: None,
            focus: None,
            detail: None,
            midi_preview: None,
            features: vec![],
            cues: Default::default(),
            player: Transport::default(),
            query_due: None,
            prefs_due: None,
            toast: None,
            busy: String::new(),
            input: String::new(),
            aux: String::new(),
            list_id: 0,
            undo: vec![],
            redo: vec![],
            ready_at: None,
            view_ready: 0,
            capture_sent: false,
            output_written: false,
            drag_paths: vec![],
            drag_internal: false,
            drag_ticks: 0,
            own_drag_guard: None,
            start,
            secrets: HashMap::new(),
            key_target: None,
            settings_tab,
            layout_backup: None,
            draft: None,
        };
        if let Some(k) = open_tool {
            hub.open_float(k);
            if padseq_view {
                hub.studio.pad_seq_open = true;
            }
        }
        hub
    }
    fn notice(&mut self, s: impl Into<String>) {
        let s = s.into();
        let message = if self.lang.id == "zh-CN" {
            s
        } else {
            self.lang.t(&s).to_string()
        };
        self.toast = Some((message, Instant::now() + Duration::from_secs(4)));
    }
    fn refresh(&mut self, reset: bool) {
        if reset {
            self.scroll = 0.;
            self.selected.clear();
            self.anchor = None;
            self.focus = None;
        }
        self.query_due = None;
        self.backend.query(
            self.filter.clone(),
            self.similar.clone(),
            self.semantic.model.clone(),
        );
    }
    fn navigate(&mut self, page: Page) {
        self.discover.cancel_play();
        self.studio.reset_panel();
        self.page = page;
        self.discover.entered = false;
        self.similar = None;
        self.detail = None;
        self.dialog = Dialog::None;
        self.filter = match page {
            Page::Favorites => Filter {
                favorite: true,
                ..Default::default()
            },
            Page::Recent => Filter {
                recent: true,
                sort: Sort::Played,
                desc: true,
                ..Default::default()
            },
            Page::Midi => Filter {
                midi: Some(true),
                ..Default::default()
            },
            _ => Filter::default(),
        };
        self.refresh(true);
    }
    fn open(&mut self, dialog: Dialog) {
        if dialog == Dialog::Tools {
            self.prepare_tools();
        }
        if dialog == Dialog::Similar {
            self.seed_picker.selected = None;
        }
        self.dialog = dialog;
        self.input.clear();
        self.aux.clear();
        if dialog == Dialog::Layout {
            self.layout_backup = Some(self.prefs.layout.clone());
        }
    }
    fn current(&self) -> Option<Row> {
        self.focus
            .and_then(|id| self.data.rows.iter().find(|s| s.id == id).cloned())
            .or_else(|| self.player.row.clone())
            .or_else(|| self.data.rows.first().cloned())
    }
    fn details(&mut self, row: Row) {
        let id = row.id;
        self.detail = Some(row.clone());
        self.draft = Some((*row).clone());
        self.features.clear();
        self.cues = Default::default();
        let midi_source = self.detail.clone().unwrap();
        self.midi_preview = None;
        self.backend.job(move |s| {
            let midi = if midi_source.midi {
                samplerhub::midi::Song::load(midi_source.file())
                    .ok()
                    .map(Arc::new)
            } else {
                None
            };
            Ok(Reply::Details(
                id,
                s.features(id)?,
                Arc::new(s.annotations(id)?),
                midi,
            ))
        });
    }
    fn wave(&mut self, id: i64) -> Option<Arc<[f32]>> {
        if let Some(w) = self.waves.get(&id) {
            return Some(w.clone());
        }
        if self.waiting.insert(id) {
            self.ask.push(id);
        }
        None
    }
    fn requests(&mut self) {
        if !self.ask.is_empty() {
            let ids = std::mem::take(&mut self.ask);
            self.backend.job(move |s| {
                let mut results = s.waveforms(&ids)?;
                for (id, wave) in &mut results {
                    if wave.is_empty()
                        && let Some(row) = s.index.get(*id)
                        && row.path.starts_with("demo://fixtures/")
                    {
                        *wave = samplerhub::audio::Clip::load(row.file())?
                            .waveform(200)
                            .into();
                    }
                }
                Ok(Reply::Waves(results))
            });
        }
    }
    fn drain(&mut self, ctx: &Context) {
        while let Ok(ev) = self.backend.rx.try_recv() {
            match ev {
                Reply::Captured(control, result) => {
                    if self
                        .sound_input
                        .as_ref()
                        .is_some_and(|p| Arc::ptr_eq(p, &control))
                    {
                        self.sound_input = None;
                        if self.dialog == Dialog::Similar && !control.cancel.load(Ordering::Acquire)
                        {
                            match result {
                                Ok(Some(features)) => self.show_matches(Seed::Features(features)),
                                Ok(None) => {}
                                Err(e) => self.notice(e),
                            }
                        }
                    }
                }
                Reply::Semantic(ev) => self.semantic_event(ev),
                Reply::Studio(ev) => self.studio_event(*ev),
                Reply::Delivery(ev) => self.delivery_event(ev),
                Reply::Network(ev) => self.network_event(*ev, ctx),
                Reply::Finder(ev) => self.finder_event(*ev),
                Reply::Data(id, view) => {
                    if id != self.backend.rev.load(Ordering::Acquire) {
                        continue;
                    }
                    if view.rows.is_empty() && self.similar.is_some() {
                        self.notice(tr("没有可比较的向量，请检查分析状态或改用音色检索"));
                    }
                    self.data = view;
                    if !self.loaded {
                        self.loaded = true;
                        self.init_studio_demo();
                        if self.launch.view == "board" {
                            self.studio.panel_in(None, studio::Drawer::Scene, 0);
                        }
                        if self.launch.view == "cue" {
                            self.studio.panel_in(None, studio::Drawer::Details, 0);
                        }
                        if self.dialog == Dialog::Tools {
                            self.prepare_tools();
                        }
                        if let Some(id) = self.launch.selected
                            && let Some(r) = self.data.all.iter().find(|r| r.id == id).cloned()
                        {
                            self.focus = Some(id);
                            self.selected.insert(id);
                            self.details(r);
                        }
                        if !self.launch.imports.is_empty() {
                            let imports = std::mem::take(&mut self.launch.imports);
                            self.import(imports);
                        }
                    }
                    if let Some(detail) = &self.detail
                        && detail.id > 0
                    {
                        self.detail = self.data.all.iter().find(|s| s.id == detail.id).cloned();
                    }
                }
                Reply::Waves(w) => {
                    for (id, wave) in w {
                        self.waiting.remove(&id);
                        self.waves.put(id, wave);
                    }
                }
                Reply::Details(id, f, s, midi) => {
                    if self.detail.as_ref().is_some_and(|d| d.id == id) {
                        self.features = f;
                        self.cues = s;
                        self.midi_preview = midi;
                    }
                }
                Reply::Refresh => self.refresh(false),
                Reply::Decoded(id, res) => self.decoded(id, res),
                Reply::Output(res) => self.got_output(res),
                Reply::Notice(s) => self.notice(s),
                Reply::Changed(paths) => self.ingest.changed(paths),
                Reply::Scan(label, reload) => {
                    self.busy = label;
                    if reload {
                        self.resync();
                    }
                }
                Reply::Imported(msg) => self.imported(msg),
                Reply::AutoTags(stats) => {
                    self.busy.clear();
                    self.notice(format!(
                        "自动分类与标签完成：{} 个候选 · 新分类 {} · 自动标签 {} 行（{:.1} 秒）",
                        stats.candidates,
                        stats.assigned + stats.revised,
                        stats.tagged,
                        stats.elapsed_ms / 1000.0
                    ));
                    self.refresh(false);
                }
                Reply::Migrated(batch) => {
                    self.busy.clear();
                    let mut extra = 0;
                    for rule in batch.rules {
                        if !self.prefs.rules.contains(&rule) {
                            self.prefs.rules.push(rule);
                            extra += 1;
                        }
                    }
                    self.waves.clear();
                    self.waiting.clear();
                    self.refresh(true);
                    self.notice(if self.lang.id=="zh-CN" {
                        format!("导入 {} 项 · 已存在 {} 项 · 波形 {} · 片段 {} · 列表 {} · 规则 {} · 向量 {}",
                          batch.added,batch.existing,batch.waveforms,batch.segments,batch.lists,extra,batch.embeddings)
                    } else {
                        format!("{} imported · {} existing · {} waveforms · {} events · {} lists · {} rules · {} vectors",
                          batch.added,batch.existing,batch.waveforms,batch.segments,batch.lists,extra,batch.embeddings)
                    });
                }
                Reply::Restored(mut prefs, safety) => {
                    prefs.sanitize();
                    self.prefs = *prefs;
                    self.prefs_due = None;
                    self.undo.clear();
                    self.redo.clear();
                    self.stop_hits();
                    self.stop_studio(true);
                    self.semantic.reset();
                    self.studio = studio::Studio::new(&self.backend);
                    self.studio.init_floats(&self.prefs);
                    self.discover = online::Discovery::new(&self.backend, &self.launch);
                    self.finder = Default::default();
                    self.tools_state = Default::default();
                    self.waves.clear();
                    self.waiting.clear();
                    self.busy.clear();
                    self.stop_preview();
                    self.player = Transport::default();
                    self.navigate(Page::Library);
                    self.notice(format!("已恢复，之前的曲库保存在 {}", safety.display()));
                }
                Reply::Done(s) => {
                    self.busy.clear();
                    self.notice(s);
                    self.refresh(false);
                }
                Reply::Error(s) => {
                    self.busy.clear();
                    self.notice(s);
                }
                Reply::None => {}
            }
        }
        if let Some(deadline) = self.query_due {
            if Instant::now() >= deadline {
                self.refresh(true)
            } else {
                ctx.request_repaint_after(deadline.saturating_duration_since(Instant::now()));
            }
        }
        if self.saved != self.prefs {
            if self.saved.dark != self.prefs.dark || self.saved.accent != self.prefs.accent {
                self.colors = Palette::new(self.prefs.dark, self.prefs.accent);
                self.colors.apply(ctx);
            }
            if self.saved.lang != self.prefs.lang {
                self.lang = activate_labels(&self.prefs.lang);
            }
            if self.saved.layout.scale != self.prefs.layout.scale {
                ctx.set_zoom_factor(self.prefs.layout.scale);
            }
            self.saved = self.prefs.clone();
            self.prefs_due = Some(Instant::now() + Duration::from_millis(400));
        }
        if let Some(when) = self.prefs_due {
            if Instant::now() >= when {
                self.backend.save(self.prefs.clone());
                self.prefs_due = None;
            } else {
                ctx.request_repaint_after(when.saturating_duration_since(Instant::now()));
            }
        }
        if (ctx.pixels_per_point().clamp(1., 4.) - self.icons.density).abs() > 0.01 {
            self.icons = Arc::new(Icons::new(ctx));
        }
    }
    fn capture(&mut self, ctx: &Context) {
        if self.launch.bench.is_some() {
            self.benchmark_tick(ctx);
            return;
        }
        if let Some(path) = self.launch.measure.as_ref() {
            if self.loaded && self.waiting.is_empty() && !self.capture_sent {
                let report = serde_json::json!({"rows":self.data.rows.len(),"scale":ctx.pixels_per_point(),
                    "offscreen":offscreen::active(),"uiReadyMs":self.start.elapsed().as_secs_f64()*1000.,"waves":self.waves.len()});
                self.capture_sent = true;
                self.ready_at = Some(Instant::now());
                match std::fs::write(path, report.to_string()) {
                    Ok(()) => self.output_written = true,
                    Err(e) => eprintln!("{e}"),
                }
            }
            if self
                .ready_at
                .is_some_and(|t| t.elapsed() >= Duration::from_millis(450))
                || self.start.elapsed() > Duration::from_secs(25)
            {
                ctx.send_viewport_cmd(ViewportCommand::Close);
            } else {
                ctx.request_repaint_after(Duration::from_millis(30));
            }
            return;
        }
        let Some(path) = self.launch.capture.as_ref() else {
            return;
        };
        if let Some(img) = ctx.input(|i| {
            i.events.iter().find_map(|e| {
                if let Event::Screenshot {
                    image, user_data, ..
                } = e
                    && user_data.data.is_none()
                {
                    Some(image.clone())
                } else {
                    None
                }
            })
        }) {
            let wh = img.size;
            let rgba: Vec<u8> = img.pixels.iter().flat_map(|p| p.to_array()).collect();
            match image::save_buffer(
                path,
                &rgba,
                wh[0] as u32,
                wh[1] as u32,
                image::ColorType::Rgba8,
            ) {
                Ok(()) => {
                    self.output_written = true;
                    eprintln!(
                        "{} × {} @{}x → {}",
                        wh[0],
                        wh[1],
                        ctx.pixels_per_point(),
                        path.display()
                    )
                }
                Err(e) => eprintln!("capture failed {e}"),
            }
            ctx.send_viewport_cmd(ViewportCommand::Close);
            return;
        }
        if self.loaded
            && self.waiting.is_empty()
            && self.busy.is_empty()
            && !self.discover.wait_for_capture()
            && !self.finder.busy
            && !self.semantic.running()
            && self.page.kind().is_none_or(|k| {
                let d = self.studio.desk(k);
                !d.rendering && d.result.is_some()
            })
        {
            self.view_ready += 1;
            if self.view_ready == 1 {
                eprintln!(
                    "First complete frame submitted in {:.1} ms",
                    self.start.elapsed().as_secs_f64() * 1e3
                );
            }
            if self.view_ready >= 14
                && self.start.elapsed() > Duration::from_millis(850)
                && !self.capture_sent
            {
                self.capture_sent = true;
                ctx.send_viewport_cmd(ViewportCommand::Screenshot(Default::default()));
            }
        }
        if self.start.elapsed() > Duration::from_secs(90) {
            eprintln!("capture timeout");
            ctx.send_viewport_cmd(ViewportCommand::Close);
        }
        ctx.request_repaint_after(Duration::from_millis(30));
    }
}
impl Hub {
    /// Where a dropped file should land: topmost floating tool under the
    /// pointer wins, otherwise the active stack/scene workspace.
    fn drop_target(&self, ctx: &Context) -> Option<Kind> {
        let pos = ctx.input(|i| i.pointer.hover_pos().or_else(|| i.pointer.latest_pos()));
        if let Some(p) = pos {
            let mut order = [Kind::Kit, Kind::Pattern];
            if self.studio.front == Some(Kind::Pattern) {
                order.swap(0, 1);
            }
            for k in order {
                let w = self.studio.float(k);
                if w.open && !w.minimized && w.rect.contains(p) {
                    return Some(k);
                }
            }
        }
        self.page.kind()
    }
    fn draw_frame(&mut self, ctx: &Context, frame: Option<&mut eframe::Frame>) {
        #[cfg(any(windows, target_os = "macos"))]
        self.tray_tick(ctx);
        self.drain(ctx);
        if self.discover.linked_revision != self.data.info.revision {
            self.relink_splice();
        }
        self.watch(ctx);
        self.semantic_tick(ctx);
        self.audio_tick(ctx);
        if !ctx.embed_viewports() {
            if ctx.input(|i| i.viewport().focused).unwrap_or(false) {
                self.studio.front = None;
            }
        } else if ctx.input(|i| i.pointer.any_pressed())
            && let Some(pos) = ctx.input(|i| i.pointer.interact_pos())
            && pos.y > 52.
            && !self
                .studio
                .floats
                .iter()
                .any(|w| w.open && !w.minimized && w.rect.contains(pos))
        {
            self.studio.front = None;
        }
        self.keyboard(ctx);
        let dropped = ctx.input(|i| {
            i.raw
                .dropped_files
                .iter()
                .filter_map(|s| s.path.clone())
                .collect::<Vec<_>>()
        });
        if !dropped.is_empty() {
            self.handle_root_drop(ctx, dropped);
        }
        let icons = self.icons.clone();
        let skin = Skin {
            c: self.colors,
            icons: &icons,
            radius: self.prefs.layout.radius,
        };
        CentralPanel::default()
            .frame(Frame::NONE.fill(skin.c.bg))
            .show(ctx, |ui| {
                let r = ui.max_rect();
                let top = 52.;
                let bottom = if self.prefs.layout.show_player {
                    self.prefs.layout.player
                } else {
                    0.
                };
                let side = if self.prefs.layout.show_sidebar {
                    self.prefs.layout.sidebar.min(r.width() * 0.335)
                } else {
                    0.
                };
                let body = rect(side, top, r.width() - side, r.height() - top - bottom);
                self.topbar(ui, skin, rect(0., 0., r.width(), top));
                if side > 0. {
                    self.sidebar(ui, skin, rect(0., top, side, body.height()));
                }
                if bottom > 0. {
                    self.playerbar(ui, skin, rect(0., r.bottom() - bottom, r.width(), bottom));
                }
                match self.page {
                    Page::Library | Page::Favorites | Page::Recent | Page::Midi => {
                        self.browser(ui, skin, body)
                    }
                    _ => self.workspace(ui, skin, body),
                }
                self.mini_studio(ui, skin, body);
                self.edges(ui, r);
            });
        self.draw_floats(ctx, skin, ctx.content_rect());
        if self
            .backdrop
            .draw(ctx, self.dialog, self.loaded && self.waiting.is_empty())
        {
            self.dialogs(ctx, skin);
        }
        if let Some((msg, until)) = &self.toast {
            let now = Instant::now();
            if now < *until {
                let area = ctx.content_rect();
                let p = ctx.layer_painter(LayerId::new(Order::Tooltip, Id::new("feedback")));
                let g = p.layout(
                    msg.clone(),
                    font(13.),
                    Color32::WHITE,
                    area.width().min(620.) - 40.,
                );
                let r = centered(
                    pos2(area.center().x, area.bottom() - 110.),
                    g.size().x + 30.,
                    g.size().y + 18.,
                );
                shadow(&p, r, 10, 30);
                p.rect_filled(r, 10, rgb(0x303035));
                p.galley(r.min + vec2(15., 9.), g, Color32::WHITE);
                ctx.request_repaint_after(*until - now);
            } else {
                self.toast = None;
            }
        }
        if self.dialog != Dialog::Similar
            && let Some(input) = self.sound_input.take()
        {
            input.cancel();
        }
        self.studio_tick(ctx);
        self.requests();
        self.update_drag(ctx, frame.as_deref());
        self.capture(ctx);
        self.verify_tick(ctx);
    }
}
impl eframe::App for Hub {
    fn update(&mut self, ctx: &Context, frame: &mut eframe::Frame) {
        self.draw_frame(ctx, Some(frame));
    }
    fn raw_input_hook(&mut self, _: &egui::Context, raw: &mut RawInput) {
        self.verify_input(raw);
    }
    fn on_exit(&mut self, _: Option<&eframe::glow::Context>) {
        if let Some(input) = self.sound_input.take() {
            input.cancel()
        }
        if let Some(rec) = &self.studio.rec {
            rec.cancel();
        }
        if self.launch.capture.is_none() && self.launch.measure.is_none() {
            self.save_drafts();
            self.backend.save(self.prefs.clone());
        }
    }
}

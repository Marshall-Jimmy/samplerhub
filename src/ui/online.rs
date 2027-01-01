use super::*;
use samplerhub::{
    catalog::NOTES,
    online::{self, Browse, CONSENT, Item, ORDERS, Ready, Results, SOURCES, Saved, Source},
    store,
    studio::{Asset, Kind},
};

#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) enum Action {
    Play(f32),
    Import,
    Stack,
    Track { slot: usize, revision: u64 },
    Wave,
    Drag,
}
#[derive(Default)]
struct Pending {
    play: Option<(u64, f32)>,
    save: Option<Action>,
}
impl Pending {
    fn add(&mut self, serial: u64, action: Action) {
        match action {
            Action::Play(at) => self.play = Some((serial, at)),
            Action::Stack | Action::Track { .. } => self.save = Some(action),
            Action::Import if self.save.is_none() => self.save = Some(Action::Import),
            _ => {}
        }
    }
}
type Prepared = Result<(Box<Ready>, Option<(PathBuf, bool)>), String>;
pub(super) enum Network {
    Loaded(Box<Saved>),
    Found(u64, Result<Results, String>),
    Suggestions(u64, String, Vec<String>),
    Visual(String, Option<online::splice::Pixels>),
    Prepared(String, u64, Action, Prepared),
}
pub(super) struct Discovery {
    pub saved: Saved,
    pub q: Browse,
    pub results: Results,
    view: Vec<usize>,
    filtered: Option<Browse>,
    loaded: bool,
    pub entered: bool,
    search: u64,
    play: u64,
    pub busy: bool,
    pub status: String,
    pub history: bool,
    consent: bool,
    suggest_due: Option<Instant>,
    filter_due: Option<Instant>,
    suggestions: Vec<String>,
    pub dock_splice: bool,
    pub linked_revision: u64,
    scroll: f32,
    show_local: bool,
    preload: bool,
    requests: HashSet<String>,
    queued: HashMap<String, Pending>,
    failed: HashSet<String>,
    pub waves: HashMap<String, Arc<[f32]>>,
    covers: lru::LruCache<String, TextureHandle>,
    peaks: lru::LruCache<String, Arc<[f32]>>,
    capture: bool,
    root_generation: usize,
}
impl Discovery {
    pub fn new(backend: &Backend, l: &crate::Launch) -> Self {
        backend.job(|s| {
            Ok(Reply::Network(Box::new(Network::Loaded(Box::new(
                store::load(&s.db, "online_state").unwrap_or_default(),
            )))))
        });
        let test = (l.demo && l.view == "online" || l.view == "splice")
            && l.capture.is_some()
            && !l.query.is_empty();
        Self {
            q: Browse {
                source: if l.view == "online" && test {
                    Source::Lots
                } else {
                    Source::Splice
                },
                text: if matches!(l.view.as_str(), "online" | "splice") {
                    l.query.clone()
                } else {
                    String::new()
                },
                page: 1,
                ..Default::default()
            },
            saved: Saved::default(),
            results: Default::default(),
            view: vec![],
            filtered: None,
            loaded: false,
            entered: false,
            search: 0,
            play: 0,
            busy: false,
            status: String::new(),
            history: false,
            consent: false,
            suggest_due: None,
            filter_due: None,
            suggestions: vec![],
            dock_splice: false,
            linked_revision: 0,
            scroll: 0.,
            show_local: false,
            preload: test && l.view == "online",
            requests: HashSet::new(),
            queued: HashMap::new(),
            failed: HashSet::new(),
            waves: HashMap::new(),
            covers: lru::LruCache::new(200.try_into().unwrap()),
            peaks: lru::LruCache::new(800.try_into().unwrap()),
            capture: test,
            root_generation: 0,
        }
    }
    pub fn wait_for_capture(&self) -> bool {
        self.capture && (!self.entered || self.busy || !self.requests.is_empty())
    }
    fn refresh(&mut self) {
        let local = self.show_local || !self.q.source.remote();
        self.view = self.q.filter(&self.results.items, local);
        self.filtered = Some(self.q.clone());
        self.scroll = 0.;
    }
    pub fn cancel_play(&mut self) {
        self.play += 1;
        self.queued.retain(|_, pending| {
            pending.play = None;
            pending.save.is_some()
        });
    }
    pub fn loading(&self, item: &Item) -> bool {
        self.requests.contains(&item.uid())
    }
}
impl Hub {
    fn save_discovery(&mut self) {
        let saved = self.discover.saved.clone();
        self.backend.job(move |s| {
            store::save(&s.db, "online_state", &saved)?;
            Ok(Reply::None)
        });
    }
    pub(super) fn network_event(&mut self, event: Network, ctx: &Context) {
        match event {
            Network::Visual(key, result) => {
                self.discover.requests.remove(&key);
                if self.prefs.online_license != CONSENT {
                    return;
                }
                match result {
                    Some(online::splice::Pixels::Wave(values)) => {
                        self.discover.peaks.put(key, values);
                    }
                    Some(online::splice::Pixels::Cover(image)) => {
                        let tex = ctx.load_texture(
                            &key,
                            ColorImage::from_rgba_unmultiplied(
                                [image.width() as usize, image.height() as usize],
                                image.as_raw(),
                            ),
                            TextureOptions::LINEAR,
                        );
                        self.discover.covers.put(key, tex);
                    }
                    None => {
                        self.discover.failed.insert(key);
                    }
                }
            }
            Network::Loaded(saved) => {
                self.discover.saved = *saved;
                self.discover.loaded = true;
            }
            Network::Suggestions(serial, query, suggestions) => {
                if serial == self.discover.search
                    && self.discover.q.text == query
                    && self.prefs.online_license == CONSENT
                    && self.discover.q.source == Source::Splice
                    && !self.discover.show_local
                {
                    self.discover.suggestions = suggestions;
                }
            }
            Network::Found(serial, result) => {
                if serial != self.discover.search {
                    return;
                }
                self.discover.busy = false;
                match result {
                    Ok(r) => {
                        self.discover.status = r.info.clone();
                        self.discover.results = r;
                        self.relink_splice();
                    }
                    Err(msg) => {
                        self.discover.status = msg;
                        self.discover.results = Default::default();
                    }
                }
                self.discover.refresh();
            }
            Network::Prepared(uid, serial, action, result) => {
                self.discover.requests.remove(&uid);
                let queued = self.discover.queued.remove(&uid);
                let (ready, saved) = match result {
                    Ok(data) => data,
                    Err(e) => {
                        self.discover.failed.insert(uid);
                        if action != Action::Wave || queued.is_some() {
                            self.notice(e);
                        }
                        return;
                    }
                };
                let item = &ready.item;
                self.discover.failed.remove(&uid);
                // A waveform, save and audition can share one download. Seeking never
                // cancels a requested Stack insertion or library import.
                let mut pending = Pending::default();
                pending.add(serial, action);
                if let Some(extra) = queued {
                    if let Some((id, pos)) = extra.play {
                        pending.add(id, Action::Play(pos));
                    }
                    if let Some(save) = extra.save {
                        pending.add(serial, save);
                    }
                }
                if saved.is_none()
                    && let Some(save) = pending.save
                {
                    self.online_action(item.clone(), save);
                }
                let row = item.row(&ready.file);
                self.waves.put(row.id, ready.wave.clone());
                if self.discover.waves.len() > 420 {
                    self.discover.waves.clear();
                }
                self.discover.waves.insert(uid.clone(), ready.wave.clone());
                if let Some((path, existing)) = saved {
                    self.discover
                        .saved
                        .files
                        .insert(uid.clone(), path.to_string_lossy().into_owned());
                    self.discover.saved.sources.insert(uid, item.clone());
                    if item.source == Source::Splice {
                        self.relink_splice();
                    }
                    self.save_discovery();
                    if !self.data.all.iter().any(|r| r.file() == path) {
                        self.import(vec![path.clone()]);
                    }
                    if let Some(save @ (Action::Stack | Action::Track { .. })) = pending.save {
                        let mut asset = Asset::file(&path);
                        asset.name = item.name.clone();
                        asset.bpm = item.bpm;
                        asset.key = item.key.clone();
                        asset.origin = item.source.name().into();
                        asset.license = item.license.clone();
                        let desk = self.studio.desk(Kind::Stack);
                        match save {
                            Action::Track { slot, revision } if revision == desk.rev => {
                                self.assign(Kind::Stack, slot, asset);
                            }
                            Action::Track { .. } => {
                                self.notice(tr("轨道已改变，文件已关联，请重新载入"))
                            }
                            _ => self.assign(Kind::Stack, desk.p.tracks.len(), asset),
                        }
                    } else {
                        self.notice(if existing {
                            tr("内容已存在，复用已有文件").to_string()
                        } else {
                            format!("保存至 {}", path.display())
                        });
                    }
                }
                if let Some((ticket, pos)) = pending.play
                    && ticket == self.discover.play
                {
                    if self.studio.sync && self.studio.active == Some(Kind::Stack) {
                        self.sync_preview(row);
                    } else {
                        self.play(row, pos);
                    }
                }
            }
        }
    }
    fn local_sources(&mut self) {
        let q = &self.discover.q;
        let src = q.source;
        let saved = &self.discover.saved;
        let all = self.data.all.clone();
        self.discover.root_generation = Arc::as_ptr(&all) as usize;
        let mut list = vec![];
        if src == Source::Favorites {
            list = saved.favorites.clone();
            online::splice::connect(
                &mut list,
                &all,
                saved.roots.get(&Source::Splice).map(String::as_str),
            );
        } else {
            if let Some(root) = saved.roots.get(&src) {
                for r in all.iter().filter(|r| {
                    !r.missing && !r.broken && samplerhub::library::in_folder(&r.path, root)
                }) {
                    list.push(Item::indexed(r, src));
                }
            }
            for (id, item) in &saved.sources {
                if item.source == src
                    && let Some(file) = saved.files.get(id)
                    && !list.iter().any(|x| x.local.as_ref() == Some(file))
                {
                    let mut copy = item.clone();
                    copy.local = Some(file.clone());
                    list.push(copy);
                }
            }
        }
        self.discover.status = if src == Source::Favorites {
            tr("跨来源收藏").into()
        } else {
            format!("{}  ·  本地已授权的采样", src.name())
        };
        self.discover.results = Results {
            total: list.len(),
            items: list,
            ..Default::default()
        };
        self.discover.refresh();
    }
    pub(super) fn relink_splice(&mut self) {
        let root = self
            .discover
            .saved
            .roots
            .get(&Source::Splice)
            .map(String::as_str);
        let data = &self.data.all;
        online::splice::connect(&mut self.discover.results.items, data, root);
        if let Some(plan) = &mut self.finder.result {
            for group in &mut plan.groups {
                if !group.items.iter().any(|(i, _)| i.source == Source::Splice) {
                    continue;
                }
                let mut entries = group
                    .items
                    .iter()
                    .map(|(i, _)| i.clone())
                    .collect::<Vec<_>>();
                online::splice::connect(&mut entries, data, root);
                for ((item, _), row) in group.items.iter_mut().zip(entries) {
                    *item = row;
                }
            }
        }
        for item in &mut self.discover.results.items {
            if item.cloud_splice()
                && let Some(path) = self.discover.saved.files.get(&item.uid())
                && std::path::Path::new(path).is_file()
            {
                item.local = Some(path.clone());
            }
        }
        self.discover.linked_revision = self.data.info.revision;
    }
    fn start_online(&mut self, page: u32) {
        let state = &mut self.discover;
        state.history = false;
        state.search += 1;
        state.busy = false;
        state.q.page = page.max(1);
        state.suggestions.clear();
        state.suggest_due = None;
        state.filter_due = None;
        if state.q.source == Source::Splice && !state.show_local {
            if self.prefs.online_license != CONSENT {
                state.consent = true;
                return;
            }
            if page <= 1 && state.q.order == 9 {
                state.q.shuffle = store::now() as u64;
            }
        }
        if state.q.max != 0 && state.q.min > state.q.max {
            std::mem::swap(&mut state.q.min, &mut state.q.max);
        }
        let q = state.q.clone();
        let serial = state.search;
        if !q.text.trim().is_empty() {
            state.saved.remember(q.clone(), false);
        }
        let remote = q.source.remote() && !state.show_local;
        if self.launch.capture.is_none() {
            self.save_discovery();
        }
        if !remote {
            self.local_sources();
            return;
        }
        self.discover.busy = true;
        self.discover.status = tr("正在检索…").into();
        let key = if q.source == Source::Freesound {
            self.secrets.get("freesound").cloned().unwrap_or_default()
        } else {
            String::new()
        };
        let consent = self.prefs.online_license.clone();
        self.backend.mail.background(move || {
            let result =
                online::search_with_consent(&q, &key, &consent).map_err(|e| format!("{e:#}"));
            Ok(Reply::Network(Box::new(Network::Found(serial, result))))
        });
    }
    pub(super) fn online_action(&mut self, mut item: Item, action: Action) {
        let uid = item.uid();
        if item.local.is_none()
            && let Some(path) = self.discover.saved.files.get(&uid)
            && std::path::Path::new(path).is_file()
        {
            item.local = Some(path.clone());
        }
        // Preserve the intended slot through asynchronous decode and import. Never
        // replace a different track if the project changes while the file loads.
        let action = if action == Action::Stack
            && item.source == Source::Splice
            && self.page == Page::Stacks
            && self.discover.dock_splice
        {
            Action::Track {
                slot: self.studio.selected,
                revision: self.studio.desk(Kind::Stack).rev,
            }
        } else {
            action
        };
        if item.cloud_splice() {
            if action == Action::Wave {
                return;
            }
            if self.prefs.online_license != CONSENT {
                self.offer_splice();
                return;
            }
            if action == Action::Import {
                // Full-quality use needs a license: the official page handles
                // sign-in and checkout, then the synced folder or a linked file
                // brings the real audio into the library.
                self.official_sample(&item);
                return;
            }
            // Play / Stack / Track / Drag share the preview pipeline below. The
            // first audition descrambles and caches the preview MP3, which then
            // plays, stacks and drags like a cached preview of any other source.
        }
        if item.source == Source::Splice
            && item.index > 0
            && let Some(row) = self
                .data
                .all
                .iter()
                .find(|r| {
                    r.id == item.index
                        && Some(&r.path) == item.local.as_ref()
                        && !r.broken
                        && !r.missing
                })
                .cloned()
        {
            match action {
                Action::Stack | Action::Track { .. } => {
                    let desk = self.studio.desk(Kind::Stack);
                    let n = match action {
                        Action::Track { slot, revision } if revision == desk.rev => slot,
                        Action::Track { .. } => {
                            self.notice(tr("轨道已改变，请重新载入"));
                            return;
                        }
                        _ => desk.p.tracks.len(),
                    };
                    self.assign(Kind::Stack, n, Asset::from(row.as_ref()));
                    return;
                }
                Action::Drag => {
                    self.drag_paths.push(row.file().into());
                    return;
                }
                Action::Import => {
                    self.notice(tr("已入库"));
                    return;
                }
                Action::Wave => return,
                _ => {}
            }
        }
        let cache = self.launch.profile.join("Preview Cache");
        if action == Action::Drag {
            let file = item
                .local
                .as_ref()
                .map(PathBuf::from)
                .unwrap_or_else(|| item.cache(&cache));
            if file.is_file() {
                self.drag_paths.push(file);
            } else {
                self.notice(tr("先点击试听，再拖到工作站"));
            }
            return;
        }
        let sample = item.row_id();
        let key = if item.source == Source::Freesound {
            self.secrets.get("freesound").cloned().unwrap_or_default()
        } else {
            String::new()
        };
        if let Action::Play(pos) = action {
            self.discover.play += 1;
            if self.player.row.as_ref().is_some_and(|r| r.id == sample) && self.player.playing {
                if pos > 0. {
                    self.seek(pos);
                } else {
                    self.toggle_play();
                }
                return;
            }
            if self.studio.preview.as_ref().is_some_and(|r| r.id == sample) {
                self.stop_sync();
                return;
            }
        }
        if self.discover.loading(&item) {
            if action != Action::Wave {
                self.discover
                    .queued
                    .entry(uid)
                    .or_default()
                    .add(self.discover.play, action);
            }
            return;
        }
        let rows = self.data.all.clone();
        let default_dir = self
            .data
            .info
            .roots
            .first()
            .map(PathBuf::from)
            .filter(|p| p.is_dir())
            .unwrap_or_else(|| self.launch.profile.clone())
            .join("SamplerHub Downloads");
        let target = if self.prefs.download_dir.is_empty() {
            default_dir
        } else {
            PathBuf::from(&self.prefs.download_dir)
        };
        let serial = self.discover.play;
        self.discover.requests.insert(uid.clone());
        self.backend.mail.background(move || {
            let result = (|| -> anyhow::Result<_> {
                let ready = online::prepare_with_refresh(item, &cache, &key)?;
                let imported = if matches!(
                    action,
                    Action::Import | Action::Stack | Action::Track { .. }
                ) {
                    Some(online::archive(&ready, &target, &rows)?)
                } else {
                    None
                };
                Ok((Box::new(ready), imported))
            })()
            .map_err(|e| format!("{e:#}"));
            Ok(Reply::Network(Box::new(Network::Prepared(
                uid, serial, action, result,
            ))))
        });
    }
    pub(super) fn star_online(&mut self, item: &Item) {
        self.discover.saved.toggle(item);
        self.save_discovery();
        if self.discover.q.source == Source::Favorites {
            self.local_sources();
        }
    }
    fn select_source(&mut self, src: Source) {
        self.discover.cancel_play();
        self.discover.search += 1;
        self.discover.busy = false;
        self.discover.show_local = !src.remote();
        self.discover.status.clear();
        self.discover.results = Default::default();
        self.discover.view.clear();
        self.discover.history = false;
        self.discover.consent = false;
        self.discover.suggestions.clear();
        self.discover.suggest_due = None;
        self.discover.filter_due = None;
        self.discover.q.splice_tags.clear();
        if src != Source::Splice && self.discover.q.order >= ORDERS.len() {
            self.discover.q.order = 0;
        }
        self.discover.q.source = src;
        self.discover.q.page = 1;
        self.discover.filtered = None;
        if !src.remote() {
            self.local_sources();
        }
    }
    fn open_site(&mut self) {
        let q = &self.discover.q;
        if q.source == Source::Splice && self.prefs.online_license != CONSENT {
            self.discover.consent = true;
            return;
        }
        if let Ok(u) = q.source.site(&q.text)
            && let Err(e) = offscreen::open_url(u.as_str())
        {
            self.notice(e.to_string());
        }
    }
    fn set_source_directory(&mut self) {
        if let Some(folder) = offscreen::FileDialog::new()
            .set_title(tr("连接已授权下载目录"))
            .pick_folder()
        {
            let src = self.discover.q.source;
            self.discover
                .saved
                .roots
                .insert(src, folder.to_string_lossy().into_owned());
            self.save_discovery();
            self.import(vec![folder]);
            self.discover.show_local = true;
            self.discover.consent = false;
            self.local_sources();
        }
    }
    pub(super) fn discovery(&mut self, ui: &mut Ui, s: Skin<'_>, r: Rect) {
        if self.page == Page::Ai {
            self.finder_view(ui, s, r);
            return;
        }
        if !self.discover.entered && self.discover.loaded && self.loaded {
            self.discover.entered = true;
            if self.discover.capture {
                self.start_online(1);
            }
        }
        let c = s.c;
        let l = self.lang;
        let p = ui.painter_at(r);
        let src = self.discover.q.source;
        let local = self.discover.show_local || !src.remote();
        if local && self.discover.root_generation != Arc::as_ptr(&self.data.all) as usize {
            self.local_sources();
        }
        let x = r.left() + 21.;
        let end = r.right() - 21.;
        let w = end - x;
        let y = r.top() + 22.;
        let narrow = w < 785.;
        let tiny = w < 610.;
        txt(
            &p,
            pos2(x, y + 15.),
            Align2::LEFT_CENTER,
            l.t("sidebar.onlineSample"),
            strong(22.),
            c.text,
        );
        if s.button(
            ui,
            "cfg_online",
            rect(end - 97., y, 97., 29.),
            "gearshape",
            tr("渠道配置"),
            false,
        )
        .clicked()
        {
            self.settings_tab = if src == Source::Splice { 0 } else { 4 };
            self.open(Dialog::Settings);
        }
        let download = if self.prefs.download_dir.is_empty() {
            tr("默认下载目录")
        } else {
            self.prefs
                .download_dir
                .rsplit(['\\', '/'])
                .next()
                .unwrap_or_default()
        };
        if !tiny {
            let area = rect(end - 324., y, 218., 29.);
            p.rect_filled(area, 7, c.surface);
            s.icon(
                &p,
                "folder",
                area.left() + 17.,
                area.center().y,
                14.,
                c.secondary,
            );
            fit(
                &p,
                rect(area.left() + 31., area.top(), 130., area.height()),
                download,
                font(12.),
                c.secondary,
            );
            right(
                &p,
                area.right() - 12.,
                area.center().y,
                tr("更改"),
                12.,
                c.accent,
            );
            if hit(ui, area, "online_dir").clicked()
                && let Some(path) = offscreen::FileDialog::new().pick_folder()
            {
                self.prefs.download_dir = path.to_string_lossy().into();
            }
        }
        let bar = rect(x, y + 46., w.min(760.), 36.);
        p.rect_filled(bar, 10, c.track);
        for (i, source) in SOURCES.into_iter().enumerate() {
            let bw = bar.width() / 6.;
            let zone = rect(
                bar.left() + bw * i as f32 + 2.,
                bar.top() + 2.,
                bw - 4.,
                32.,
            );
            let h = hit(ui, zone, ("provider", source));
            if src == source {
                shadow(&p, zone, 7, 24);
                frame(&p, zone, 7, c.raised, c.border);
            } else if h.hovered() {
                p.rect_filled(zone, 7, c.hover);
            }
            let (icon, col) = [
                ("waveform", rgb(0xef4c75)),
                ("cloud", rgb(0x06aeca)),
                ("speaker", c.green),
                ("c_oneshot", rgb(0x9960df)),
                ("music", c.orange),
                ("heart", c.red),
            ][i];
            let size = if narrow { 11. } else { 12.5 };
            let label = if narrow && source == Source::Lots {
                "Lots"
            } else {
                source.name()
            };
            let width = p
                .layout_no_wrap(label.into(), medium(size), c.text)
                .size()
                .x;
            let ix = zone.center().x - (width + 18.) / 2.;
            if !tiny {
                s.icon(&p, icon, ix + 6., zone.center().y, 14., col);
            }
            txt(
                &p,
                zone.center() + vec2(if tiny { 0. } else { 9. }, 0.),
                Align2::CENTER_CENTER,
                label,
                medium(size),
                if src == source { c.text } else { c.secondary },
            );
            if h.clicked() {
                self.select_source(source);
                return;
            }
        }
        let edit = rect(x, y + 93., w - 85., 35.);
        let search_id = Id::new("online_search");
        frame(
            &p,
            edit,
            9,
            c.field,
            if ui.memory(|m| m.has_focus(search_id)) {
                c.accent
            } else {
                c.stroke
            },
        );
        s.icon(
            &p,
            "search",
            edit.left() + 18.,
            edit.center().y,
            15.,
            c.muted,
        );
        let prompt = format!("搜索 {} 采样、标签或音效", src.name());
        let input = rect(x + 34., edit.top() + 6., edit.width() - 101., 23.);
        let text = ui.put(
            input,
            TextEdit::singleline(&mut self.discover.q.text)
                .id(search_id)
                .margin(Margin::ZERO)
                .font(font(13.))
                .text_color(c.text)
                .hint_text(prompt)
                .frame(false)
                .vertical_align(Align::Center)
                .desired_width(input.width()),
        );
        if s.tool(
            ui,
            "online_history",
            rect(edit.right() - 33., edit.top() + 3., 28., 28.),
            "clock",
            self.discover.history,
            tr("历史和预设"),
        )
        .clicked()
        {
            self.discover.history = !self.discover.history;
        }
        if s.tool(
            ui,
            "new_preset",
            rect(edit.right() - 63., edit.top() + 3., 28., 28.),
            "plus",
            false,
            tr("保存当前筛选预设"),
        )
        .clicked()
        {
            self.discover.saved.remember(self.discover.q.clone(), true);
            self.save_discovery();
            self.notice(tr("已保存筛选预设"));
        }
        if text.changed() && src == Source::Splice {
            self.discover.q.splice_tags.clear();
            self.splice_input(ui.ctx());
        }
        if src == Source::Splice && !local {
            self.suggestion_tick(ui.ctx());
        }
        let site_only = !src.remote()
            && src != Source::Favorites
            && !self.discover.saved.roots.contains_key(&src);
        if s.button(
            ui,
            "online_go",
            rect(end - 77., edit.top(), 77., 35.),
            "",
            if site_only {
                tr("官网搜索")
            } else {
                tr("搜索")
            },
            true,
        )
        .clicked()
            || text.lost_focus() && ui.input(|i| i.key_pressed(Key::Enter))
        {
            if site_only {
                self.open_site();
            } else {
                self.start_online(1);
            }
        }
        let toolbar = rect(x, y + 139., w, 31.);
        let remote_splice = src == Source::Splice
            && !local
            && self.prefs.online_license == CONSENT
            && !offscreen::active();
        let before = remote_splice.then(|| self.discover.q.clone());
        self.online_filters(ui, s, toolbar);
        if let Some(before) = before {
            if before != self.discover.q {
                self.discover.filter_due = Some(Instant::now() + Duration::from_millis(300));
            }
            if let Some(due) = self.discover.filter_due {
                let left = due.saturating_duration_since(Instant::now());
                if left.is_zero() {
                    self.start_online(1);
                } else {
                    ui.ctx().request_repaint_after(left);
                }
            }
        }
        let hot = rect(x, y + 177., w, 28.);
        self.hot_tags(ui, s, hot);
        let body = rect(x, y + 214., w, r.bottom() - y - 218.);
        if self.discover.history {
            self.saved_searches(ui, s, body);
            return;
        }
        if self.discover.consent
            || (src == Source::Splice && !local && self.prefs.online_license != CONSENT)
        {
            self.agreement(ui, s, body);
            return;
        }
        if self.discover.filtered.as_ref() != Some(&self.discover.q) {
            self.discover.refresh();
        }
        self.online_body(ui, s, body);
    }
    fn online_filters(&mut self, ui: &mut Ui, s: Skin<'_>, r: Rect) {
        let c = s.c;
        let p = ui.painter().clone();
        let w = r.width();
        let y = r.center().y;
        let small = w < 710.;
        let q = &mut self.discover.q;
        let x = r.left();
        let bw = if small { 151. } else { 189. };
        p.rect_filled(rect(x, r.top(), bw, 31.), 8, c.track);
        for (i, (offset, width, name)) in [
            (0., 0.27, tr("全部")),
            (0.27, 0.30, "Loop"),
            (0.57, 0.43, "One-shot"),
        ]
        .into_iter()
        .enumerate()
        {
            let zone = rect(x + offset * bw + 2., r.top() + 2., width * bw - 4., 27.);
            if q.kind == i as u8 {
                shadow(&p, zone, 6, 19);
                p.rect_filled(zone, 6, c.raised);
            }
            center(
                &p,
                zone,
                name,
                if small { 11. } else { 12. },
                if q.kind == i as u8 {
                    c.text
                } else {
                    c.secondary
                },
            );
            if hit(ui, zone, ("type", i)).clicked() {
                q.kind = i as u8;
            }
        }
        let mut sub = ui.new_child(
            UiBuilder::new()
                .id_salt("filters_online")
                .max_rect(rect(x + bw + 9., r.top(), w - bw - 9., 31.))
                .layout(Layout::left_to_right(Align::Center)),
        );
        sub.spacing_mut().interact_size.y = 28.;
        sub.spacing_mut().item_spacing.x = 7.;
        let orders: &[&str] = if q.source == Source::Splice && !self.discover.show_local {
            &online::SPLICE_ORDERS
        } else {
            &ORDERS
        };
        ComboBox::from_id_salt("order")
            .width(86.)
            .selected_text(tr(orders.get(q.order).unwrap_or(&orders[0])))
            .show_ui(&mut sub, |ui| {
                ui.set_width(160.);
                for (i, label) in orders.iter().enumerate() {
                    ui.selectable_value(&mut q.order, i, tr(label));
                }
            });
        ComboBox::from_id_salt("tonal")
            .width(95.)
            .selected_text(if q.key.is_empty() {
                tr("全部调性")
            } else {
                &q.key
            })
            .show_ui(&mut sub, |ui| {
                ui.set_width(190.);
                ui.selectable_value(&mut q.key, String::new(), tr("全部调性"));
                for key in NOTES {
                    ui.horizontal(|ui| {
                        for suffix in ["", "M", "m"] {
                            let text = format!("{key}{suffix}");
                            if ui.selectable_label(q.key == text, text.clone()).clicked() {
                                q.key = text;
                                ui.close();
                            }
                        }
                    });
                }
            });
        if w > 536. {
            for (i, val) in [&mut q.min, &mut q.max].into_iter().enumerate() {
                if i == 1 {
                    muted(&mut sub, c, "–");
                }
                sub.add_sized(
                    [if small { 64. } else { 80. }, 28.],
                    DragValue::new(val)
                        .range(0..=320)
                        .speed(0.65)
                        .custom_formatter(move |v, _| {
                            if v == 0. {
                                if i == 0 {
                                    tr("BPM 最小").into()
                                } else {
                                    tr("BPM 最大").into()
                                }
                            } else {
                                format!("{v:.0} BPM")
                            }
                        }),
                );
            }
        }
        let count = self.discover.results.total;
        if w > 797. {
            let msg = if self.discover.busy {
                tr("搜索中…").into()
            } else if count > 0 {
                format!("找到 {} 个采样", pretty_count(count))
            } else {
                String::new()
            };
            right(&p, r.right(), y, msg, 12., c.muted);
        }
    }
    fn hot_tags(&mut self, ui: &mut Ui, s: Skin<'_>, r: Rect) {
        let c = s.c;
        let src = self.discover.q.source;
        if src == Source::Splice {
            self.splice_facets(ui, s, r);
            return;
        }
        let mut x = r.left();
        let list = &[
            "click",
            "rain",
            "wood",
            "impact",
            "footsteps",
            "water",
            "wind",
            "UI",
            "door",
            "ocean",
            "forest",
            "nature",
            "city",
            "machine",
        ];
        let (end, link) = if src == Source::Favorites {
            (r.right(), false)
        } else {
            (r.right() - 154., true)
        };
        for &tag in list {
            let width = ui
                .painter()
                .layout_no_wrap(tag.into(), font(12.), c.text)
                .size()
                .x
                + 21.;
            if x + width > end {
                break;
            }
            let zone = rect(x, r.top() + 2., width, 24.);
            let h = hit(ui, zone, ("quick", tag));
            let active = self.discover.q.text == tag;
            if h.hovered() || active {
                ui.painter()
                    .rect_filled(zone, 6, if active { c.wash() } else { c.surface });
            }
            center(
                ui.painter(),
                zone,
                tag,
                12.,
                if active { c.accent } else { c.secondary },
            );
            if h.clicked() {
                self.discover.q.text = tag.into();
                self.start_online(1);
            }
            x += width + 2.;
        }
        if !link {
            return;
        }
        if src.remote() {
            if s.tool(
                ui,
                "offline_results",
                rect(end + 3., r.top(), 27., 27.),
                "folder",
                self.discover.show_local,
                tr("本地 / 网络"),
            )
            .clicked()
            {
                self.discover.show_local = !self.discover.show_local;
                self.start_online(1);
            }
            if s.tool(
                ui,
                "online_wave",
                rect(end + 34., r.top(), 27., 27.),
                "waveform",
                self.discover.preload,
                tr("预载当前可见的公开音效波形"),
            )
            .clicked()
            {
                self.discover.preload = !self.discover.preload;
                self.discover.failed.clear();
            }
        } else if s
            .button(
                ui,
                "connect",
                rect(end, r.top(), 74., 27.),
                "folder",
                tr("连接"),
                false,
            )
            .on_hover_text(tr("连接已授权的下载目录"))
            .clicked()
        {
            self.set_source_directory();
        }
        if s.button(
            ui,
            "site",
            rect(r.right() - 73., r.top(), 73., 27.),
            "cloud",
            tr("官网"),
            false,
        )
        .clicked()
        {
            self.open_site();
        }
    }
    pub(super) fn splice_dock(&mut self, ui: &mut Ui, s: Skin<'_>, locked: bool) {
        let c = s.c;
        if self.prefs.online_license != CONSENT {
            muted(
                ui,
                c,
                tr("启用后可在轨道旁搜索，试听和关联已授权的本地采样。"),
            );
            if primary(ui, c, tr("启用 Splice 在线采样")).clicked() {
                self.offer_splice();
            }
            return;
        }
        if self.discover.q.source != Source::Splice || self.discover.show_local {
            self.select_source(Source::Splice);
        }
        let input = field(ui, c, &mut self.discover.q.text, tr("搜索 Splice"));
        if input.changed() {
            self.discover.q.splice_tags.clear();
            self.discover.filter_due = None;
            self.discover.suggest_due = None;
            self.discover.suggestions.clear();
        }
        let enter = input.lost_focus() && ui.input(|i| i.key_pressed(Key::Enter));
        ui.horizontal_wrapped(|ui| {
            if primary(ui, c, tr("搜索")).clicked() || enter {
                self.start_online(1);
            }
            if self.discover.busy {
                ui.spinner();
            } else {
                let page = self.discover.q.page.max(1);
                if page > 1 && secondary(ui, c, "‹").on_hover_text(tr("上一页")).clicked() {
                    self.start_online(page - 1);
                }
                if self.discover.results.more
                    && secondary(ui, c, "›").on_hover_text(tr("下一页")).clicked()
                {
                    self.start_online(page + 1);
                }
            }
            if ui.link(tr("全部筛选")).clicked() {
                self.navigate(Page::Online);
            }
        });
        let count = self.discover.view.len();
        if count == 0 {
            muted(ui, c, &self.discover.status);
            return;
        }
        ui.spacing_mut().item_spacing.y = 2.;
        ScrollArea::vertical()
            .auto_shrink([false, false])
            .id_salt(("splice_dock", self.discover.search))
            .show_rows(ui, 54., count, |ui, range| {
                for i in range {
                    let item = self.discover.results.items[self.discover.view[i]].clone();
                    let uid = item.uid();
                    let (r, _) =
                        ui.allocate_exact_size(vec2(ui.available_width(), 54.), Sense::hover());
                    let p = ui.painter_at(r);
                    let y = r.center().y;
                    let width = (r.width() - 95.).max(12.);
                    let title = rect(r.left(), r.top(), width + 26., r.height());
                    let play = hit(ui, title, ("dock_play", &uid)).on_hover_text(&item.name);
                    if play.hovered() {
                        p.rect_filled(r, 7, c.raised);
                    }
                    s.icon(&p, "play", r.left() + 12., y, 14., c.accent);
                    fit(
                        &p,
                        rect(r.left() + 26., r.top() + 5., width, 22.),
                        &item.name,
                        medium(12.5),
                        c.text,
                    );
                    let mut meta = vec![if item.cloud_splice() {
                        "Splice".to_owned()
                    } else {
                        tr("本地").to_owned()
                    }];
                    if item.bpm > 0. {
                        meta.push(format!("{:.0} BPM", item.bpm));
                    }
                    if !item.key.is_empty() {
                        meta.push(item.key.clone());
                    }
                    meta.push(format!("{:.1} s", item.seconds));
                    fit(
                        &p,
                        rect(r.left() + 26., y, width, 20.),
                        &meta.join(" · "),
                        font(11.),
                        c.secondary,
                    );
                    if play.clicked() {
                        self.online_action(item.clone(), Action::Play(0.));
                    }
                    let star = self.discover.saved.starred(&item);
                    if s.tool(
                        ui,
                        ("dock_star", &uid),
                        centered(pos2(r.right() - 48., y), 28., 28.),
                        if star { "heartFilled" } else { "heart" },
                        star,
                        tr("收藏"),
                    )
                    .clicked()
                    {
                        self.star_online(&item);
                    }
                    if locked {
                        s.icon(&p, "lock", r.right() - 17., y, 14., c.secondary);
                    } else if s
                        .tool(
                            ui,
                            ("dock_add", &uid),
                            centered(pos2(r.right() - 17., y), 28., 28.),
                            "plus",
                            false,
                            if item.cloud_splice() {
                                tr("选择已授权文件加入 Stacks")
                            } else {
                                tr("载入当前轨道")
                            },
                        )
                        .clicked()
                    {
                        self.online_action(item, Action::Stack);
                    }
                }
            });
    }
    pub(super) fn offer_splice(&mut self) {
        self.navigate(Page::Online);
        self.select_source(Source::Splice);
        self.discover.consent = self.prefs.online_license != CONSENT;
    }
    /// Settings-page shortcut: remember the consent, mark it as a positive
    /// choice and refresh the Splice sources immediately.
    pub(super) fn enable_splice(&mut self) {
        self.prefs.online_license = CONSENT.into();
        self.prefs.splice_off = false;
        self.discover.consent = false;
        self.discover.show_local = false;
        self.start_online(1);
    }
    pub(super) fn revoke_splice(&mut self) {
        self.prefs.online_license.clear();
        self.prefs.splice_off = true;
        self.discover.suggestions.clear();
        self.discover.suggest_due = None;
        self.discover.dock_splice = false;
        self.discover.filter_due = None;
        self.discover.covers.clear();
        self.discover.peaks.clear();
        if self.discover.q.source == Source::Splice {
            self.select_source(Source::Splice);
        }
        self.finder.revoke_splice();
    }
    fn splice_input(&mut self, ctx: &Context) {
        let d = &mut self.discover;
        d.suggestions.clear();
        d.suggest_due = None;
        d.filter_due = None;
        if !d.show_local
            && self.prefs.online_license == CONSENT
            && d.q.text.trim().chars().count() >= 2
            && !offscreen::active()
        {
            d.suggest_due = Some(Instant::now() + Duration::from_millis(480));
            ctx.request_repaint_after(Duration::from_millis(480));
        }
    }
    fn suggestion_tick(&mut self, ctx: &Context) {
        let d = &mut self.discover;
        if let Some(when) = d.suggest_due {
            if when > Instant::now() {
                ctx.request_repaint_after(when.saturating_duration_since(Instant::now()));
                return;
            }
            d.suggest_due = None;
            if self.prefs.online_license != CONSENT
                || d.show_local
                || d.q.source != Source::Splice
                || offscreen::active()
            {
                return;
            }
            let query = d.q.text.clone();
            let serial = d.search;
            let consent = self.prefs.online_license.clone();
            self.backend.mail.background(move || {
                let list = online::splice::suggestions(&query, &consent).unwrap_or_default();
                Ok(Reply::Network(Box::new(Network::Suggestions(
                    serial, query, list,
                ))))
            });
        }
    }
    fn official_sample(&mut self, item: &Item) {
        if self.prefs.online_license != CONSENT {
            self.offer_splice();
            return;
        }
        if let Ok(url) = item.page()
            && online::splice::official_page(url.as_str())
            && let Err(e) = offscreen::open_url(url.as_str())
        {
            self.notice(e.to_string());
        }
    }
    fn choose_splice_file(&mut self, mut item: Item, action: Action) {
        if let Some(path) = offscreen::FileDialog::new()
            .set_title(&format!("{} · {}", tr("关联已授权的本地文件"), item.name))
            .add_filter(
                "Audio",
                &["aif", "aiff", "wav", "wave", "mp3", "flac", "m4a", "ogg"],
            )
            .pick_file()
        {
            item.local = Some(path.to_string_lossy().into_owned());
            self.online_action(item, action);
        }
    }
    fn splice_facets(&mut self, ui: &mut Ui, s: Skin<'_>, r: Rect) {
        let c = s.c;
        let local = self.discover.show_local;
        let end = r.right() - 241.;
        let mut x = r.left();
        let mut entries = Vec::new();
        if !local {
            entries.extend(self.discover.q.splice_tags.clone());
            if !self.discover.suggestions.is_empty() {
                entries.extend(
                    self.discover
                        .suggestions
                        .iter()
                        .map(|t| (String::new(), t.clone())),
                );
            } else {
                for t in &self.discover.results.facets {
                    if !entries.contains(t) {
                        entries.push(t.clone());
                    }
                }
            }
        }
        if entries.is_empty() {
            entries = [
                "kick", "snare", "drums", "bass", "synth", "foley", "ambient", "door", "fx",
            ]
            .iter()
            .map(|s| (String::new(), s.to_string()))
            .collect();
        }
        for (i, t) in entries.iter().enumerate() {
            let selected = if t.0.is_empty() {
                self.discover.q.text == t.1
            } else {
                self.discover.q.splice_tags.contains(t)
            };
            let title = if selected && !t.0.is_empty() {
                format!("{} ×", t.1)
            } else {
                t.1.clone()
            };
            let width = (ui
                .painter()
                .layout_no_wrap(title.clone(), font(12.), c.text)
                .size()
                .x
                + 20.)
                .min(142.);
            if x + width > end {
                break;
            }
            let zone = rect(x, r.top() + 2., width, 24.);
            let h = hit(ui, zone, ("splice_tag", i));
            ui.painter().rect_filled(
                zone,
                7,
                if selected {
                    c.wash()
                } else if h.hovered() {
                    c.track
                } else {
                    c.surface
                },
            );
            fit(
                ui.painter(),
                zone.shrink2(vec2(9., 0.)),
                &title,
                font(12.),
                if selected { c.accent } else { c.secondary },
            );
            if h.on_hover_text(&title).clicked() {
                let q = &mut self.discover.q;
                if t.0.is_empty() {
                    q.text = t.1.clone();
                    q.splice_tags.clear();
                } else if selected {
                    q.splice_tags.retain(|v| v != t);
                } else if q.splice_tags.len() < 12 {
                    q.splice_tags.push(t.clone());
                }
                self.start_online(1);
                return;
            }
            x += width + 5.;
        }
        if s.button(
            ui,
            "splice_local",
            rect(end + 5., r.top(), 79., 27.),
            if local { "cloud" } else { "folder" },
            if local { tr("在线") } else { tr("本地") },
            false,
        )
        .clicked()
        {
            self.discover.show_local = !local;
            self.discover.consent = false;
            self.start_online(1);
        }
        if s.button(
            ui,
            "splice_folder",
            rect(end + 89., r.top(), 78., 27.),
            "folder",
            tr("连接"),
            false,
        )
        .on_hover_text(tr("连接 Splice 同步目录"))
        .clicked()
        {
            self.set_source_directory();
        }
        if s.button(
            ui,
            "splice_site",
            rect(r.right() - 69., r.top(), 69., 27.),
            "cloud",
            tr("官网"),
            false,
        )
        .clicked()
        {
            self.open_site();
        }
    }
    fn load_visual(&mut self, file: &online::splice::Graphic) {
        let d = &mut self.discover;
        if self.prefs.online_license != CONSENT
            || d.requests.len() >= 24
            || d.failed.contains(&file.key)
            || !d.requests.insert(file.key.clone())
        {
            return;
        }
        let f = file.clone();
        let consent = self.prefs.online_license.clone();
        let cache = self.launch.profile.join("Visual Cache");
        self.backend.mail.background(move || {
            let data = f.load_cached(&consent, Some(&cache)).ok();
            Ok(Reply::Network(Box::new(Network::Visual(f.key, data))))
        });
    }
    fn splice_card(&mut self, ui: &mut Ui, s: Skin<'_>, r: Rect, item: &Item) {
        let c = s.c;
        let p = ui.painter_at(r);
        let uid = item.uid();
        let y = r.center().y;
        let color = if item.looping() {
            rgb(0x8466df)
        } else {
            rgb(0x14aa7a)
        };
        let compact = r.width() < 655.;
        let gap = if compact { 31. } else { 39. };
        let bound = r.right() - 4. * gap - 15.;
        let x = r.left() + 82.;
        let w = bound - x;
        frame(
            &p,
            r,
            12,
            if ui.rect_contains_pointer(r) {
                c.hover
            } else {
                c.bg
            },
            c.border,
        );
        let tile = centered(pos2(r.left() + 41., y), 54., 54.);
        frame(&p, tile, 10, tint(color, 27), tint(color, 46));
        if let Some(art) = &item.visuals.cover {
            if let Some(cover) = self.discover.covers.get(&art.key) {
                egui::Image::new((cover.id(), tile.size()))
                    .corner_radius(8)
                    .paint_at(ui, tile);
            } else {
                self.load_visual(art);
            }
        }
        let play = hit(ui, tile, ("splice_play", &uid));
        p.circle_filled(
            tile.center(),
            16.,
            if play.hovered() { color } else { c.raised },
        );
        s.icon(
            &p,
            "play",
            tile.center().x + 1.,
            y,
            15.,
            if play.hovered() {
                Color32::WHITE
            } else {
                color
            },
        );
        let title_w = p
            .layout_no_wrap(item.name.clone(), strong(14.), c.text)
            .size()
            .x
            .min((w - 87.).max(58.));
        let title = rect(x, r.top() + 8., title_w + 1., 24.);
        let badge = rect(title.right() + 9., title.top() + 3., 68., 18.);
        p.rect_filled(badge, 6, tint(color, 25));
        center(
            &p,
            badge,
            if item.looping() { "LOOP" } else { "ONE-SHOT" },
            10.5,
            color,
        );
        fit(&p, title, &item.name, strong(14.), c.text);
        if play.on_hover_text(tr("点击试听预览")).clicked()
            || hit(ui, title, ("splice_title", &uid))
                .on_hover_text(&item.name)
                .clicked()
        {
            self.online_action(item.clone(), Action::Play(0.));
        }
        let mut line = vec![format!("{:.1} s", item.seconds)];
        let wave_width = if w > 595. {
            w * 0.69
        } else if w > 390. {
            w * 0.62
        } else {
            w
        };
        let zone = rect(x, y - 16., wave_width, 32.);
        let jump = hit(ui, zone, ("visual_splice", &uid));
        let values = self.item_wave(item);
        super::style::wave(&p, zone, &values, 0., jump.hover_pos().map(|p| p.x), c);
        if jump.on_hover_text(tr("点击试听预览")).clicked() {
            self.online_action(item.clone(), Action::Play(0.));
        }
        if item.bpm > 0. {
            line.push(format!("{:.0} BPM", item.bpm));
        }
        if !item.key.is_empty() {
            line.push(item.key.clone());
        }
        if !item.author.is_empty() {
            line.push(item.author.clone());
        }
        fit(
            &p,
            rect(x, r.bottom() - 33., w, 22.),
            &line.join("   ·   "),
            font(12.),
            c.secondary,
        );
        let mut tx = x + wave_width + 15.;
        for (j, tag) in item.tags.iter().take(7).enumerate().skip(1) {
            let text = tag.to_owned();
            let width = p.layout_no_wrap(text.clone(), medium(10.5), color).size().x + 17.;
            if tx + width > bound {
                break;
            }
            let b = rect(tx, y - 10., width, 20.);
            p.rect_filled(b, 6, c.surface);
            center(&p, b, text, 10.5, c.secondary);
            if hit(ui, b, ("splice_card_tag", &uid, j)).clicked() {
                if self.discover.q.source != Source::Splice {
                    self.select_source(Source::Splice);
                }
                self.discover.q.text = tag.clone();
                self.discover.q.splice_tags.clear();
                self.start_online(1);
            }
            tx += width + 5.;
        }
        let star = self.discover.saved.starred(item);
        for (j, (icon, tip)) in [
            ("cloud", tr("在官网获取 / 登录")),
            ("plus", tr("选择已授权文件加入 Stacks")),
            (if star { "heartFilled" } else { "heart" }, tr("收藏")),
            ("folder", tr("关联已授权的本地文件")),
        ]
        .into_iter()
        .enumerate()
        {
            let zone = centered(pos2(r.right() - 24. - j as f32 * gap, y), 29., 30.);
            if s.tool(ui, ("splice_ctl", &uid, j), zone, icon, j == 2 && star, tip)
                .clicked()
            {
                match j {
                    0 => self.official_sample(item),
                    1 => self.online_action(item.clone(), Action::Stack),
                    2 => self.star_online(item),
                    _ => self.choose_splice_file(item.clone(), Action::Import),
                }
            }
        }
    }

    fn agreement(&mut self, ui: &mut Ui, s: Skin<'_>, r: Rect) {
        let c = s.c;
        let area = centered(
            r.center(),
            (r.width() - 20.).min(610.),
            (r.height() - 8.).min(244.),
        );
        frame(ui.painter(), area, 14, c.surface, c.border);
        let mut inner = ui.new_child(
            UiBuilder::new()
                .id_salt("splice_consent")
                .max_rect(area.shrink(18.)),
        );
        inner.set_clip_rect(area.shrink(8.));
        ScrollArea::vertical().show(&mut inner,|ui|{
            section(ui,s,tr("启用 Splice 在线采样"),"cloud");
            ui.add_space(7.);
            ui.label(tr("搜索和自动补全会将输入的关键词、标签、调性和速度范围发送至 Splice。不会发送曲库、账户凭据或本地文件。"));
            ui.add_space(7.);
            muted(ui,c,tr("点击结果即可直接试听低分辨率预览（仅供评估，非无损）。获取授权请用官网页或连接同步目录，本地文件可无损播放、加入 Stacks 或拖入工作站。可在设置中随时关闭在线检索。"));
            ui.add_space(12.);
            ui.horizontal_wrapped(|ui|{
                if primary(ui,c,tr("同意并启用")).clicked(){
                    self.prefs.online_license=CONSENT.into();
                    self.discover.consent=false;
                    self.discover.show_local=false;
                    self.start_online(1);
                }
                if secondary(ui,c,tr("只看本地")).clicked(){
                    self.discover.consent=false;
                    self.discover.show_local=true;
                    self.local_sources();
                }
                if ui.link(tr("Splice 使用条款")).clicked(){let _=offscreen::open_url("https://splice.com/terms");}
            });
        });
    }
    fn saved_searches(&mut self, ui: &mut Ui, s: Skin<'_>, r: Rect) {
        let c = s.c;
        let mut inner = ui.new_child(UiBuilder::new().id_salt("online_past").max_rect(r));
        inner.set_clip_rect(r);
        ScrollArea::vertical().show(&mut inner, |ui| {
            for preset in [true, false] {
                section(
                    ui,
                    s,
                    if preset {
                        tr("筛选预设")
                    } else {
                        tr("搜索历史")
                    },
                    if preset { "pin" } else { "clock" },
                );
                let saved = if preset {
                    self.discover.saved.presets.clone()
                } else {
                    self.discover.saved.history.clone()
                };
                if saved.is_empty() {
                    muted(
                        ui,
                        c,
                        if preset {
                            tr("在搜索栏点击 ＋ 保存当前条件")
                        } else {
                            tr("暂无记录")
                        },
                    );
                }
                for (idx, q) in saved.into_iter().enumerate() {
                    let (r, _) =
                        ui.allocate_exact_size(vec2(ui.available_width(), 35.), Sense::hover());
                    let h = hit(
                        ui,
                        rect(r.left(), r.top(), r.width() - 44., r.height()),
                        ("saved", preset, idx),
                    );
                    if h.hovered() {
                        ui.painter().rect_filled(r, 7, c.hover);
                    }
                    left(
                        ui.painter(),
                        r.left() + 6.,
                        r.center().y,
                        q.source.name(),
                        12.,
                        c.accent,
                    );
                    let bpm = if q.min == 0 && q.max == 0 {
                        String::new()
                    } else {
                        format!("{}–{} BPM", q.min, if q.max == 0 { 320 } else { q.max })
                    };
                    fit(
                        ui.painter(),
                        rect(r.left() + 125., r.top(), r.width() - 172., 35.),
                        &format!(
                            "{}    {}    {}    {}",
                            q.text,
                            [tr("全部"), "Loop", "One-shot"]
                                .get(q.kind as usize)
                                .unwrap_or(&tr("全部")),
                            q.key,
                            bpm
                        ),
                        medium(13.),
                        c.text,
                    );
                    if h.clicked() {
                        self.select_source(q.source);
                        self.discover.q = q;
                        self.start_online(1);
                        return;
                    }
                    if s.tool(
                        ui,
                        ("forget", preset, idx),
                        rect(r.right() - 35., r.top() + 2., 28., 28.),
                        "xmark",
                        false,
                        tr("移除"),
                    )
                    .clicked()
                    {
                        let set = if preset {
                            &mut self.discover.saved.presets
                        } else {
                            &mut self.discover.saved.history
                        };
                        set.remove(idx);
                        self.save_discovery();
                        return;
                    }
                }
                sep(ui, c);
            }
        });
    }
    fn online_body(&mut self, ui: &mut Ui, s: Skin<'_>, area: Rect) {
        let p = ui.painter_at(area);
        let c = s.c;
        let src = self.discover.q.source;
        let local = !src.remote() || self.discover.show_local;
        if self.discover.view.is_empty() {
            let mid = area.center();
            let circle = pos2(mid.x, mid.y - 66.);
            p.circle_filled(circle, 26., c.wash());
            s.icon(
                &p,
                if src == Source::Favorites {
                    "heart"
                } else {
                    "cloud"
                },
                circle.x,
                circle.y,
                22.,
                c.accent,
            );
            let (title, sub) = if self.discover.busy {
                (tr("正在搜索…"), tr("可以切换页面，结果会留在这里"))
            } else if !self.discover.results.items.is_empty() {
                (tr("当前筛选无结果"), tr("尝试放宽调性、速度或采样类型"))
            } else if src == Source::Favorites {
                (tr("还没有收藏"), tr("点击采样旁的心形按钮即可跨来源收藏"))
            } else if local {
                (
                    tr("连接已授权的下载目录"),
                    tr("在官网获取音效后，目录中的新文件可自动入库"),
                )
            } else if !self.discover.status.is_empty() {
                (tr("没有获取到结果"), self.discover.status.as_str())
            } else if src == Source::Splice {
                (
                    tr("Splice 在线采样"),
                    tr("输入关键词或选择标签，点击直接试听"),
                )
            } else if src == Source::Freesound {
                (
                    tr("Freesound 公开音效"),
                    tr("在渠道配置中填写本次会话使用的 API Key"),
                )
            } else {
                (tr("搜索公开音效"), tr("输入关键词，或选择上面的快捷标签"))
            };
            txt(
                &p,
                mid - vec2(0., 15.),
                Align2::CENTER_CENTER,
                title,
                strong(17.),
                c.text,
            );
            center(
                &p,
                centered(mid + vec2(0., 15.), area.width() - 40., 25.),
                sub,
                12.5,
                c.secondary,
            );
            if !self.discover.busy && src != Source::Favorites {
                if local {
                    if s.button(
                        ui,
                        "connect_here",
                        centered(mid + vec2(-76., 60.), 138., 32.),
                        "folder",
                        tr("连接下载目录"),
                        true,
                    )
                    .clicked()
                    {
                        self.set_source_directory();
                    }
                    if s.button(
                        ui,
                        "official",
                        centered(mid + vec2(76., 60.), 138., 32.),
                        "cloud",
                        tr("前往官网"),
                        false,
                    )
                    .clicked()
                    {
                        self.open_site();
                    }
                } else if !self.discover.results.items.is_empty() {
                    if s.button(
                        ui,
                        "reset_online",
                        centered(mid + vec2(0., 60.), 144., 32.),
                        "refresh",
                        tr("重置筛选"),
                        true,
                    )
                    .clicked()
                    {
                        let q = &mut self.discover.q;
                        q.min = 0;
                        q.max = 0;
                        q.key.clear();
                        q.kind = 0;
                        q.splice_tags.clear();
                        if src == Source::Splice {
                            self.start_online(1);
                        }
                    }
                } else if src == Source::Freesound
                    && self.secrets.get("freesound").is_none_or(String::is_empty)
                {
                    if s.button(
                        ui,
                        "fs_key",
                        centered(mid + vec2(0., 60.), 137., 32.),
                        "gearshape",
                        tr("设置密钥"),
                        true,
                    )
                    .clicked()
                    {
                        self.settings_tab = 4;
                        self.open(Dialog::Settings);
                    }
                } else if s
                    .button(
                        ui,
                        "browse_all",
                        centered(mid + vec2(0., 60.), 138., 32.),
                        "search",
                        tr("浏览样本集"),
                        true,
                    )
                    .clicked()
                {
                    self.start_online(1);
                }
            }
            return;
        }
        let page = self.discover.q.page;
        let paging = page > 1 || self.discover.results.more;
        let r = rect(
            area.left(),
            area.top(),
            area.width(),
            area.height() - if paging { 40. } else { 0. },
        );
        let count = self.discover.view.len();
        let row_h = 114.;
        scroll(
            ui,
            r,
            "online_list",
            &mut self.discover.scroll,
            row_h * count as f32,
            c,
        );
        let start = (self.discover.scroll / row_h).floor() as usize;
        let mut sub = ui.new_child(UiBuilder::new().id_salt("online_cards").max_rect(r));
        sub.set_clip_rect(r);
        for i in start..(start + (r.height() / row_h) as usize + 2).min(count) {
            let item = self.discover.results.items[self.discover.view[i]].clone();
            let b = rect(
                r.left() + 1.,
                r.top() + i as f32 * row_h - self.discover.scroll + 1.,
                r.width() - 10.,
                106.,
            );
            if !b.intersects(r) {
                continue;
            }
            self.online_item(&mut sub, s, b, &item);
            if src == Source::Favorites && self.discover.view.len() != count {
                break;
            }
        }
        if paging {
            let y = area.bottom() - 36.;
            if page > 1
                && s.button(
                    ui,
                    "previous",
                    rect(area.right() - 193., y, 89., 28.),
                    "",
                    tr("上一页"),
                    false,
                )
                .clicked()
            {
                self.start_online(page - 1);
            }
            if self.discover.results.more
                && s.button(
                    ui,
                    "next",
                    rect(area.right() - 93., y, 89., 28.),
                    "",
                    tr("下一页"),
                    true,
                )
                .clicked()
            {
                self.start_online(page + 1);
            }
            left(
                &p,
                area.left(),
                y + 14.,
                format!("{}   ·   第 {} 页", self.discover.status, page),
                12.,
                c.muted,
            );
        }
    }
    pub(super) fn item_wave(&mut self, item: &Item) -> Arc<[f32]> {
        if item.cloud_splice() {
            if let Some(file) = &item.visuals.wave {
                if let Some(values) = self.discover.peaks.get(&file.key) {
                    return values.clone();
                }
                self.load_visual(file);
            }
            return Arc::from([]);
        }
        if item.index > 0 {
            return self.wave(item.index).unwrap_or_default();
        }
        let uid = item.uid();
        if let Some(wave) = self.discover.waves.get(&uid) {
            return wave.clone();
        }
        if self.discover.preload
            && self.discover.requests.len() < 4
            && !self.discover.failed.contains(&uid)
            && !self.discover.loading(item)
        {
            self.online_action(item.clone(), Action::Wave);
        }
        Arc::from([])
    }
    pub(super) fn item_progress(&self, item: &Item) -> Option<f32> {
        let id = item.row_id();
        if self.player.row.as_ref().is_some_and(|r| r.id == id) && self.player.playing {
            Some(self.player.progress)
        } else if self.studio.preview.as_ref().is_some_and(|r| r.id == id) {
            Some(self.studio.desk(Kind::Stack).pos)
        } else {
            None
        }
    }
    fn online_item(&mut self, ui: &mut Ui, s: Skin<'_>, r: Rect, item: &Item) {
        let c = s.c;
        let p = ui.painter().clone();
        let mid = r.center().y;
        let x = r.left();
        let end = r.right();
        let uid = item.uid();
        if item.cloud_splice() {
            self.splice_card(ui, s, r, item);
            return;
        }
        let small = r.width() < 690.;
        let progress = self.item_progress(item);
        let accent = if item.looping() {
            rgb(0x8466df)
        } else {
            rgb(0x14aa7a)
        };
        let hovered = ui.rect_contains_pointer(r);
        frame(
            &p,
            r,
            12,
            if progress.is_some() {
                c.wash()
            } else if hovered {
                c.hover
            } else {
                c.bg
            },
            if progress.is_some() {
                tint(c.accent, 95)
            } else {
                c.border
            },
        );
        let art = centered(pos2(x + 45., mid), 58., 58.);
        let id = item.cache_key().as_bytes()[0] as usize;
        let tone = super::studio_view::channel(id);
        frame(&p, art, 10, tint(tone, 37), tint(tone, 50));
        let wave = self.item_wave(item);
        let art_wave = if wave.is_empty() {
            vec![]
        } else {
            peaks(&wave, 14)
        };
        if art_wave.is_empty() {
            s.icon(&p, "waveform", art.center().x, mid, 22., tone);
        } else {
            for (i, v) in art_wave.iter().enumerate() {
                p.rect_filled(
                    centered(
                        pos2(art.left() + 4. + i as f32 * 3.8, mid),
                        2.3,
                        4. + v * 40.,
                    ),
                    2,
                    tint(tone, 150),
                );
            }
        }
        p.circle_filled(art.center(), 14., tint(c.raised, 238));
        s.icon(
            &p,
            if progress.is_some() { "pause" } else { "play" },
            art.center().x + 0.5,
            mid,
            15.,
            c.text,
        );
        let launch = drag_hit(ui, art, ("audition", &uid));
        if launch.clicked() {
            self.online_action(item.clone(), Action::Play(0.));
        }
        if launch.drag_started() {
            self.online_action(item.clone(), Action::Drag);
        }
        let sx = x + 90.;
        let right_bound = end - if small { 138. } else { 172. };
        let text_width = p
            .layout_no_wrap(item.name.clone(), medium(13.5), c.text)
            .size()
            .x
            .min((right_bound - sx - 94.).max(34.));
        let label = rect(sx, r.top() + 10., text_width + 1., 23.);
        fit(&p, label, &item.name, medium(13.5), c.text);
        if hit(ui, label, ("openitem", &uid))
            .on_hover_text(tr("在来源页面查看"))
            .clicked()
        {
            if let Some(file) = &item.local {
                let _ = super::actions::reveal(std::path::Path::new(file));
            } else if let Ok(u) = item.page() {
                let _ = offscreen::open_url(u.as_str());
            }
        }
        let badge = rect(label.right() + 10., r.top() + 13., 69., 18.);
        p.rect_filled(badge, 5, tint(accent, 26));
        center(
            &p,
            badge,
            if item.looping() { "LOOP" } else { "ONE-SHOT" },
            10.5,
            accent,
        );
        let wr = rect(sx, mid - 15., right_bound - sx, 32.);
        let jump = drag_hit(ui, wr, ("seek", &uid));
        super::style::wave(
            &p,
            wr,
            &wave,
            progress.unwrap_or(0.),
            jump.hover_pos().map(|p| p.x),
            c,
        );
        if jump.clicked()
            && let Some(t) = at_ratio(&jump)
        {
            self.online_action(item.clone(), Action::Play(t));
        }
        if jump.drag_started() {
            self.online_action(item.clone(), Action::Drag);
        }
        let mut meta = vec![
            item.source.name().to_string(),
            format!("{:.1} s", item.seconds),
        ];
        if item.bpm > 0. {
            meta.push(format!("{:.0} BPM", item.bpm));
        }
        if !item.key.is_empty() {
            meta.push(item.key.clone());
        }
        if !item.license.is_empty() {
            meta.push(if item.license.contains("zero") {
                "CC0".into()
            } else {
                item.license.clone()
            });
        }
        if self.discover.loading(item) {
            meta.push(tr("载入中…").into());
        } else if self.discover.saved.files.contains_key(&uid) {
            meta.push(tr("已入库").into());
        }
        let desc = meta.join("   ·   ");
        let base = r.bottom() - 21.;
        fit(
            &p,
            rect(sx, base - 10., right_bound - sx, 20.),
            &desc,
            font(11.5),
            c.muted,
        );
        let mut tag_x = sx + p.layout_no_wrap(desc, font(11.5), c.muted).size().x + 16.;
        for tag in item.tags.iter().take(4) {
            let width = p.layout_no_wrap(tag.clone(), font(11.), c.muted).size().x + 17.;
            if tag_x + width > right_bound {
                break;
            }
            let b = rect(tag_x, base - 9., width, 18.);
            p.rect_filled(b, 8, c.surface);
            center(&p, b, tag, 11., c.secondary);
            tag_x += width + 4.;
        }
        let star = self.discover.saved.starred(item);
        let step = if small { 31. } else { 38. };
        for (j, (icon, tip)) in [
            ("download", tr("保存并导入曲库")),
            ("plus", tr("加入 Stacks")),
            (if star { "heartFilled" } else { "heart" }, tr("收藏")),
            ("grip", tr("拖入 DAW")),
        ]
        .into_iter()
        .enumerate()
        {
            let zone = centered(pos2(end - 25. - j as f32 * step, mid), 29., 30.);
            if j == 3 {
                s.icon(&p, "grip", zone.center().x, mid, 15., c.muted);
                if drag_hit(ui, zone, ("drag_online", &uid))
                    .on_hover_text(tip)
                    .drag_started()
                {
                    self.online_action(item.clone(), Action::Drag);
                }
            } else if s
                .tool(ui, ("oa", &uid, j), zone, icon, j == 2 && star, tip)
                .clicked()
            {
                match j {
                    0 => self.online_action(item.clone(), Action::Import),
                    1 => self.online_action(item.clone(), Action::Stack),
                    _ => self.star_online(item),
                }
            }
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn order_popup_keeps_a_fixed_width_across_repaints() {
        let dir = tempfile::tempdir().unwrap();
        let ctx = Context::default();
        let launch = crate::Launch {
            profile: dir.path().to_path_buf(),
            view: "online".into(),
            ..Default::default()
        };
        let mut prefs = Preferences::default();
        prefs.layout.sidebar = 256.;
        let mut hub = Hub::create(&ctx, launch, prefs);
        let mut raw = RawInput {
            screen_rect: Some(Rect::from_min_size(Pos2::ZERO, vec2(1280., 800.))),
            focused: true,
            ..Default::default()
        };
        for frame in 0..200 {
            raw.time = Some(frame as f64 * 0.01);
            let _ = ctx.run(raw.clone(), |ctx| hub.draw_frame(ctx, None));
            if hub.loaded {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(2));
        }
        assert!(hub.loaded);
        let item = samplerhub::online::Item {
            id: "layout-1".into(),
            name: "Layout Kick".into(),
            source: samplerhub::online::Source::Lots,
            seconds: 3.,
            ..Default::default()
        };
        hub.page = Page::Online;
        hub.discover.q.source = samplerhub::online::Source::Lots;
        hub.discover.q.order = 0;
        hub.discover.show_local = false;
        hub.discover.results.items = vec![item.clone()];
        hub.discover.results.total = 1;
        hub.discover.view = vec![0];
        hub.discover.filtered = Some(hub.discover.q.clone());
        hub.player.row = Some(item.row(std::path::Path::new("missing.mp3")));
        hub.discover
            .waves
            .insert(item.uid(), Arc::from(vec![0.4f32; 200]));
        let mut events = vec![];
        let mut widths = vec![];
        for frame in 0..80 {
            raw.time = Some(frame as f64 * 0.02);
            if frame == 8 {
                events.push(Event::PointerButton {
                    pos: pos2(518., 228.),
                    button: PointerButton::Primary,
                    pressed: true,
                    modifiers: Modifiers::NONE,
                });
            } else if frame == 9 {
                events.push(Event::PointerButton {
                    pos: pos2(518., 228.),
                    button: PointerButton::Primary,
                    pressed: false,
                    modifiers: Modifiers::NONE,
                });
            }
            raw.events = std::mem::take(&mut events);
            hub.player.progress = frame as f32 / 80.;
            let out = ctx.run(raw.clone(), |ctx| hub.draw_frame(ctx, None));
            if let Some(r) = out.shapes.iter().find_map(|cs| match &cs.shape {
                egui::Shape::Rect(r)
                    if (r.rect.min.x - 482.).abs() < 1. && r.rect.width() > 20. =>
                {
                    Some(r.rect)
                }
                _ => None,
            }) {
                widths.push(r.width());
            }
        }
        assert!(widths.len() > 20, "popup did not open: {widths:?}");
        let first = widths[0];
        assert!(
            widths.iter().all(|w| (w - first).abs() < 0.01),
            "popup width drifted: {widths:?}"
        );
    }

    #[test]
    fn queue_preserves_stack_and_latest_seek() {
        let mut p = Pending::default();
        for (ticket, action) in [
            (1, Action::Wave),
            (2, Action::Play(0.)),
            (2, Action::Stack),
            (3, Action::Play(0.4)),
            (3, Action::Import),
        ] {
            p.add(ticket, action);
        }
        assert_eq!(p.save, Some(Action::Stack));
        assert_eq!(p.play, Some((3, 0.4)));
        let target = Action::Track {
            slot: 2,
            revision: 6,
        };
        p.add(4, target);
        p.add(5, Action::Import);
        assert_eq!(p.save, Some(target));
    }
}

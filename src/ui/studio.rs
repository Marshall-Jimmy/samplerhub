use super::*;
use crossbeam_channel::Sender;
use samplerhub::{
    engine::{BACKING, Levels, PAD, Sound},
    store,
    studio::{Asset, Export, Kind, PADS, Project, Rendered, Renderer, export, safe_name},
};
use std::{collections::VecDeque, sync::atomic::AtomicU64};

const KINDS: [Kind; 4] = [Kind::Stack, Kind::Pattern, Kind::Kit, Kind::Scene];
impl Page {
    pub(super) fn kind(self) -> Option<Kind> {
        match self {
            Self::Stacks => Some(Kind::Stack),
            Self::Pad => Some(Kind::Kit),
            Self::Sequencer => Some(Kind::Pattern),
            Self::Scene => Some(Kind::Scene),
            _ => None,
        }
    }
    pub(super) fn from_kind(k: Kind) -> Self {
        match k {
            Kind::Stack => Self::Stacks,
            Kind::Kit => Self::Pad,
            Kind::Pattern => Self::Sequencer,
            Kind::Scene => Self::Scene,
        }
    }
}
pub(super) enum StudioEvent {
    Recording(Kind, Result<Option<Asset>, String>),
    Render(Kind, u64, Result<Rendered, String>),
    History(Vec<(i64, String, String)>),
    Saved(Kind, u64, i64),
    Loaded(Project, usize),
    Suggested(Kind, u64, Project, usize),
    Sound(usize, samplerhub::audio::Clip),
    Drafts(Vec<Project>),
    Synced(u64, Row, samplerhub::audio::Clip),
}
#[derive(Default, PartialEq, Eq, Clone, Copy, Debug, Hash)]
pub(super) enum Drawer {
    #[default]
    None,
    Projects,
    Mixer,
    Library,
    Export,
    Template,
    Details,
    Record,
    Scene,
}
struct RenderJob {
    p: Project,
    id: u64,
    valid: Arc<AtomicU64>,
}
pub(super) struct Desk {
    pub p: Project,
    previous: Project,
    undo: VecDeque<Project>,
    redo: Vec<Project>,
    gesture: bool,
    pub rev: u64,
    render_rev: u64,
    levels: Arc<Levels>,
    epoch: u64,
    valid: Arc<AtomicU64>,
    pub result: Option<Rendered>,
    pub rendering: bool,
    pub changed: bool,
    render_at: Option<Instant>,
    save_at: Option<Instant>,
    pub pos: f32,
}
impl Desk {
    fn new(k: Kind) -> Self {
        let p = Project::new(k);
        let levels = Arc::new(Levels::default());
        p.publish_levels(&levels);
        Self {
            previous: p.clone(),
            levels,
            render_rev: 0,
            p,
            undo: VecDeque::new(),
            redo: vec![],
            gesture: false,
            rev: 0,
            epoch: 0,
            valid: Arc::new(AtomicU64::new(0)),
            result: None,
            rendering: false,
            changed: false,
            render_at: None,
            save_at: None,
            pos: 0.,
        }
    }
    fn update(&mut self, held: bool) {
        if self.p != self.previous {
            if !self.gesture {
                self.undo.push_back(self.previous.clone());
                if self.undo.len() > 80 {
                    self.undo.pop_front();
                }
                self.redo.clear();
            }
            let rebuild = !self.p.same_sources(&self.previous);
            self.previous = self.p.clone();
            self.gesture = held;
            if rebuild {
                self.dirty(held);
            } else {
                self.metadata_changed();
            }
        }
        if !held {
            self.gesture = false;
        }
    }
    fn metadata_changed(&mut self) {
        self.p.publish_levels(&self.levels);
        self.changed = true;
        self.rev += 1;
        self.save_at = Some(Instant::now() + Duration::from_millis(680));
    }
    fn dirty(&mut self, held: bool) {
        self.metadata_changed();
        self.render_rev += 1;
        self.valid.store(self.render_rev, Ordering::Release);
        self.render_at = Some(Instant::now() + Duration::from_millis(if held { 36 } else { 0 }));
    }
    fn group(&self) -> anyhow::Result<Sound> {
        let result = self
            .result
            .as_ref()
            .ok_or_else(|| anyhow::anyhow!("正在准备分轨"))?;
        Sound::group(
            result
                .tracks
                .iter()
                .enumerate()
                .filter_map(|(i, c)| c.clone().map(|c| (i, c))),
            self.levels.clone(),
        )
    }
    pub fn undo(&mut self, redo: bool) {
        let back = if redo {
            self.redo.pop()
        } else {
            self.undo.pop_back()
        };
        if let Some(mut p) = back {
            p.id = self.p.id;
            let old = std::mem::replace(&mut self.p, p);
            if redo {
                self.undo.push_back(old);
            } else {
                self.redo.push(old);
            }
            self.update_after_undo();
        }
    }
    fn update_after_undo(&mut self) {
        let rebuild = !self.p.same_sources(&self.previous);
        self.previous = self.p.clone();
        if rebuild {
            self.dirty(false);
        } else {
            self.metadata_changed();
        }
    }
    pub fn replace(&mut self, p: Project) {
        self.epoch += 1;
        self.undo.clear();
        self.redo.clear();
        self.previous = p.clone();
        self.p = p;
        self.gesture = false;
        self.result = None;
        self.pos = 0.;
        self.dirty(false);
        self.changed = false;
    }
}
pub(super) struct Studio {
    desks: [Desk; 4],
    tx: Sender<RenderJob>,
    pub active: Option<Kind>,
    pub drawer: Drawer,
    pub selected: usize,
    pub lane_scroll: f32,
    pub panel_scroll: f32,
    pub search: String,
    pub local_category: i64,
    pub local_loops: bool,
    pub projects: Vec<(i64, String, String)>,
    pub pinned: bool,
    pub brush: Option<(usize, usize, u8)>,
    pub velocity: u8,
    pub armed: u16,
    pub sync: bool,
    pub flash: [Option<Instant>; 10],
    pub hover: Option<usize>,
    pub preview_id: u64,
    pub preview: Option<Row>,
    pub rec: Option<Arc<samplerhub::recording::Control>>,
    pub mic: String,
    pub bars: u8,
    pub capture_secs: f32,
    pub mini: bool,
    pub slot_rects: Vec<Rect>,
    pub ready: bool,
    pub request_delete: i64,
    pub page_steps: usize,
}
impl Studio {
    pub fn new(backend: &Backend) -> Self {
        let (tx, rx) = crossbeam_channel::unbounded::<RenderJob>();
        let mail = backend.mail.clone();
        std::thread::Builder::new()
            .name("studio-render".into())
            .spawn(move || {
                let mut cache = Renderer::default();
                while let Ok(job) = rx.recv() {
                    if job.valid.load(Ordering::Acquire) != job.id {
                        continue;
                    }
                    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                        cache.prepare_live(&job.p)
                    }))
                    .unwrap_or_else(|_| Err(anyhow::anyhow!("渲染异常，请检查所选文件")))
                    .map_err(|e| format!("{e:#}"));
                    if job.valid.load(Ordering::Acquire) == job.id {
                        mail.post(Reply::Studio(Box::new(StudioEvent::Render(
                            job.p.kind, job.id, result,
                        ))));
                    }
                }
            })
            .expect("studio render worker");
        backend.job(|db| {
            let mut drafts: Vec<Project> = store::load(&db.db, "studio_drafts")?;
            let ids: Vec<i64> = store::load(&db.db, "studio_draft_ids")?;
            for (i, d) in drafts.iter_mut().enumerate() {
                d.normalize();
                d.id = ids.get(i).copied().unwrap_or_default();
            }
            Ok(Reply::Studio(Box::new(StudioEvent::Drafts(drafts))))
        });
        Self {
            desks: KINDS.map(Desk::new),
            tx,
            active: None,
            drawer: Drawer::None,
            selected: 0,
            lane_scroll: 0.,
            panel_scroll: 0.,
            search: String::new(),
            local_category: 0,
            local_loops: false,
            projects: vec![],
            pinned: false,
            brush: None,
            velocity: 112,
            armed: 0,
            sync: true,
            flash: [None; 10],
            hover: None,
            preview_id: 0,
            preview: None,
            rec: None,
            mic: String::new(),
            bars: 1,
            capture_secs: 0.,
            mini: true,
            slot_rects: vec![],
            ready: false,
            request_delete: 0,
            page_steps: 0,
        }
    }
    pub fn desk(&self, k: Kind) -> &Desk {
        &self.desks[k as usize]
    }
    pub fn get(&mut self, k: Kind) -> &mut Desk {
        &mut self.desks[k as usize]
    }
    pub fn p(&self, k: Kind) -> &Project {
        &self.desk(k).p
    }
    pub fn edit(&mut self, k: Kind) -> &mut Project {
        &mut self.get(k).p
    }
    fn schedule(&mut self, k: Kind) {
        let d = &mut self.desks[k as usize];
        d.rendering = true;
        d.render_at = None;
        let _ = self.tx.send(RenderJob {
            p: d.p.clone(),
            id: d.render_rev,
            valid: d.valid.clone(),
        });
    }
    pub fn panel(&mut self, d: Drawer, n: usize) {
        let same = self.drawer == d && self.selected == n;
        self.drawer = if same { Drawer::None } else { d };
        self.selected = n;
        self.panel_scroll = 0.;
        self.request_delete = 0;
        if self.drawer == Drawer::Library {
            self.search.clear();
            self.local_category = 0;
        }
    }
    pub fn reset_panel(&mut self) {
        self.drawer = Drawer::None;
        self.selected = 0;
        self.lane_scroll = 0.;
        self.page_steps = 0;
        self.slot_rects.clear();
        self.hover = None;
        self.brush = None;
    }
}
impl Hub {
    pub(super) fn studio_event(&mut self, e: StudioEvent) {
        match e {
            StudioEvent::Recording(k, v) => {
                self.studio.rec = None;
                match v {
                    Ok(Some(a)) => {
                        let path = PathBuf::from(&a.path);
                        let n = self.studio.p(k).tracks.len();
                        let p = self.studio.edit(k);
                        if p.assign(n, a).is_ok() {
                            p.tracks[n].follow_key = false;
                            p.tracks[n].name = tr("录音").into();
                            self.notice(tr("录音已加入工程并保存到曲库"));
                        } else {
                            self.notice(tr("工程已满，录音已保存到曲库"));
                        }
                        self.import(vec![path]);
                    }
                    Ok(None) => self.notice(tr("已取消录音")),
                    Err(e) => self.notice(e),
                }
            }
            StudioEvent::Drafts(drafts) => {
                for p in drafts {
                    let d = self.studio.get(p.kind);
                    if d.rev == 0 {
                        d.replace(p);
                        d.save_at = None;
                    }
                }
                self.studio.ready = true;
            }
            StudioEvent::Render(k, id, result) => {
                if self.studio.desk(k).render_rev != id {
                    return;
                }
                self.studio.get(k).rendering = false;
                match result {
                    Ok(rendered) => {
                        if let Some(err) = rendered.errors.first() {
                            self.notice(err.clone());
                        }
                        self.studio.get(k).result = Some(rendered);
                        if self.studio.active == Some(k) {
                            self.start_group(k, true);
                        }
                        if k == Kind::Kit {
                            let mask = std::mem::take(&mut self.studio.armed);
                            for n in 0..9 {
                                if mask & (1 << n) != 0 {
                                    self.trigger(k, n);
                                }
                            }
                        }
                    }
                    Err(msg) => {
                        self.stop_studio(false);
                        self.notice(msg);
                    }
                }
            }
            StudioEvent::History(v) => self.studio.projects = v,
            StudioEvent::Saved(k, epoch, id) => {
                let d = self.studio.get(k);
                if d.epoch == epoch {
                    d.p.id = id;
                    d.previous.id = id;
                    d.changed = false;
                    d.save_at = Some(Instant::now());
                }
                self.notice(tr("工程已保存"));
                self.fetch_projects();
            }
            StudioEvent::Loaded(p, missing) => {
                let k = p.kind;
                self.stop_studio(true);
                self.studio.get(k).replace(p);
                self.navigate(Page::from_kind(k));
                if missing != 0 {
                    self.notice(format!("{missing} 个采样未匹配，请从曲库重新关联"));
                }
            }
            StudioEvent::Suggested(k, rev, p, count) => {
                self.busy.clear();
                if rev == self.studio.desk(k).rev {
                    self.studio.get(k).p = p;
                    self.notice(if count > 0 {
                        format!("已从曲库匹配 {count} 轨")
                    } else {
                        tr("没有其他可用采样").into()
                    });
                }
            }
            StudioEvent::Synced(id, row, clip) => {
                if self.studio.preview_id == id && self.studio.active == Some(Kind::Stack) {
                    self.studio.preview = Some(row);
                    self.play_buffer(samplerhub::engine::SYNC, clip, id, 0., true, true);
                }
            }
            StudioEvent::Sound(n, clip) => {
                self.play_buffer(PAD + n, clip, store::now() as u64, 0., false, false)
            }
        }
    }
    pub(super) fn init_studio_demo(&mut self) {
        if !self.launch.demo {
            return;
        }
        let stack = self.studio.edit(Kind::Stack);
        stack.title = tr("本地试听 Stack").into();
        stack.bpm = 122.;
        for (n, id) in [13, 14, 6, 10, 27, 16].into_iter().enumerate() {
            if let Some(row) = self.data.all.iter().find(|r| r.id == id) {
                let _ = stack.assign(n, Asset::from(row.as_ref()));
                if let Some(a) = &mut stack.tracks[n].asset {
                    a.name = [
                        "Drum Loop · Kit 01",
                        "Hi-Hat Loop",
                        "Bass Loop",
                        "Synth Lead",
                        "Electric Piano",
                        "Warm Pad",
                    ][n]
                        .into();
                }
                stack.tracks[n].fx.gain = [0.66, 0.33, 0.51, 0.42, 0.35, 0.4][n];
                stack.tracks[n].locked = n == 0;
            }
        }
        stack.bpm = 122.;
        if self.page == Page::Scene || self.launch.verify.is_some() {
            let p = self.studio.edit(Kind::Scene);
            p.title = tr("雨夜 · 车站").into();
            p.seconds = 8.;
            p.fps = 23.976;
            let street = p.scene.add(false, tr("站台"));
            let train = p.scene.add(false, tr("车厢"));
            let actor = p.scene.add(true, tr("旅客"));
            for (n, id) in [6, 10, 15, 8, 13].into_iter().enumerate() {
                if let Some(row) = self.data.all.iter().find(|r| r.id == id) {
                    let _ = p.assign(n, Asset::from(row.as_ref()));
                    let track = &mut p.tracks[n];
                    track.cue.scene = Some(if n < 3 { street } else { train });
                    if n == 0 {
                        track.cue.character = Some(actor);
                    }
                    if let Some(a) = &mut track.asset {
                        a.name = [
                            tr("对白 · Take 03"),
                            tr("雨声 · 远景"),
                            tr("脚步 · 石板路"),
                            tr("车门闭合"),
                            tr("低频氛围"),
                        ][n]
                            .into();
                    }
                    track.at = [0.5, 0., 2., 4.6, 5.3][n];
                    track.looping = n == 1 || n == 4;
                    track.fx.gain = [0.85, 0.28, 0.5, 0.68, 0.4][n];
                }
            }
            p.normalize();
            let d = self.studio.get(Kind::Scene);
            d.previous = d.p.clone();
            d.dirty(false);
            d.changed = false;
        }
        let pattern = self.studio.edit(Kind::Pattern);
        for (n, t) in pattern.tracks.iter_mut().enumerate() {
            for step in [
                [0, 4, 8, 12],
                [4, 12, 99, 99],
                [1, 6, 10, 14],
                [3, 7, 11, 15],
                [0, 99, 99, 99],
                [8, 99, 99, 99],
            ][n]
            {
                if step < t.steps.len() {
                    t.steps[step] = 112;
                }
            }
        }
        for k in [Kind::Stack, Kind::Pattern] {
            let d = self.studio.get(k);
            d.previous = d.p.clone();
            d.dirty(false);
            d.changed = false;
        }
    }
    pub(super) fn save_drafts(&mut self) {
        if self.launch.demo || !self.studio.ready {
            return;
        }
        let list = self
            .studio
            .desks
            .iter()
            .map(|d| d.p.clone())
            .collect::<Vec<_>>();
        let ids = list.iter().map(|p| p.id).collect::<Vec<_>>();
        self.backend.job(move |db| {
            let tx = db.db.transaction()?;
            store::save(&tx, "studio_drafts", &list)?;
            store::save(&tx, "studio_draft_ids", &ids)?;
            tx.commit()?;
            Ok(Reply::None)
        });
    }
    pub(super) fn studio_tick(&mut self, ctx: &Context) {
        let now = Instant::now();
        let held = ctx.input(|i| i.pointer.primary_down());
        let mut save = false;
        if !held {
            self.studio.brush = None;
        }
        for k in KINDS {
            let visible = self.page.kind() == Some(k) || self.studio.active == Some(k);
            let d = self.studio.get(k);
            if k == Kind::Kit && d.p != d.previous {
                for (i, (t, old)) in d.p.tracks.iter().zip(&d.previous.tracks).enumerate() {
                    if t.asset != old.asset || t.fx.pitch != old.fx.pitch {
                        self.audio.stop(PAD + i);
                    } else if t.looping != old.looping
                        && let Some(e) = &self.audio.output
                    {
                        e.repeat(PAD + i, t.looping.then_some((0., 1.)));
                    }
                }
            }
            d.update(held);
            if let Some(at) = d.save_at {
                if at <= now {
                    d.save_at = None;
                    save = true;
                } else {
                    ctx.request_repaint_after(at - now);
                }
            }
            if visible {
                if d.render_at.is_some_and(|when| when <= now)
                    || (!d.rendering && d.result.is_none() && d.render_at.is_none())
                {
                    self.studio.schedule(k);
                } else if let Some(when) = d.render_at {
                    ctx.request_repaint_after(when.saturating_duration_since(now));
                }
            }
        }
        if save {
            self.save_drafts();
        }
        if let Some(ctl) = &self.studio.rec {
            let (progress, _) = ctl.status();
            if self.studio.drawer != Drawer::Record {
                let mut stop = false;
                Area::new(Id::new("stop_mic"))
                    .order(Order::Foreground)
                    .anchor(Align2::CENTER_TOP, [0., 55.])
                    .show(ctx, |ui| {
                        stop = ui
                            .add(
                                Button::new(
                                    RichText::new(format!(
                                        "●  正在录音   {:.1} s   停止",
                                        self.studio.capture_secs * (1. - progress)
                                    ))
                                    .color(Color32::WHITE),
                                )
                                .fill(self.colors.red),
                            )
                            .clicked();
                    });
                if stop {
                    ctl.finish();
                }
            }
            ctx.request_repaint_after(Duration::from_millis(32));
        }
        if let Some(k) = self.studio.active {
            let state = self.audio.status(BACKING);
            if state.playing {
                self.studio.get(k).pos = state.progress;
            }
        }
        if self
            .studio
            .flash
            .iter()
            .flatten()
            .any(|t| now.saturating_duration_since(*t) < Duration::from_millis(220))
        {
            ctx.request_repaint_after(Duration::from_millis(16));
        }
    }
    pub(super) fn stop_studio(&mut self, reset: bool) {
        if let Some(k) = self.studio.active.take() {
            let pos = self.audio.status(BACKING).progress;
            self.studio.get(k).pos = if reset { 0. } else { pos };
        } else if reset && let Some(k) = self.page.kind() {
            self.studio.get(k).pos = 0.;
        }
        self.audio.stop(BACKING);
        self.stop_sync();
    }
    pub(super) fn stop_sync(&mut self) {
        self.audio.stop(samplerhub::engine::SYNC);
        self.studio.preview_id += 1;
        self.studio.preview = None;
    }
    fn start_group(&mut self, k: Kind, sync: bool) {
        let d = self.studio.desk(k);
        match d.group() {
            Ok(sound) => self.play_buffer(BACKING, sound, d.render_rev + 1, d.pos, true, sync),
            Err(e) => {
                self.stop_studio(true);
                self.notice(e.to_string());
            }
        }
    }
    pub(super) fn toggle_studio(&mut self, k: Kind) {
        if self.studio.active == Some(k) {
            self.stop_studio(false);
            return;
        }
        if k == Kind::Kit {
            self.stop_hits();
            return;
        }
        if self.studio.p(k).tracks.is_empty()
            || matches!(k, Kind::Stack | Kind::Scene)
                && self.studio.p(k).tracks.iter().all(|t| !t.sound())
        {
            self.studio.panel(Drawer::Library, 0);
            self.notice(tr("先为轨道选择一个采样"));
            return;
        }
        self.stop_preview();
        self.stop_studio(false);
        self.ensure_audio();
        self.studio.active = Some(k);
        self.studio.mini = true;
        let d = self.studio.desk(k);
        if d.result.is_some() && d.render_at.is_none() && !d.rendering && d.previous == d.p {
            self.start_group(k, false);
        } else if !d.rendering {
            self.studio.schedule(k);
        }
    }
    pub(super) fn studio_seek(&mut self, k: Kind, pos: f32) {
        let pos = pos.clamp(0., 0.99999);
        self.studio.get(k).pos = pos;
        if self.studio.active == Some(k)
            && let Some(e) = &self.audio.output
        {
            e.seek(BACKING, pos);
            e.seek(samplerhub::engine::SYNC, pos);
        }
    }
    pub(super) fn stop_hits(&mut self) {
        for i in 0..10 {
            self.audio.stop(PAD + i);
        }
        self.studio.flash = [None; 10];
        self.studio.armed = 0;
    }
    pub(super) fn trigger(&mut self, k: Kind, n: usize) {
        let p = self.studio.p(k);
        if n >= p.tracks.len() || n >= self.studio.flash.len() || !p.audible(n) {
            return;
        }
        self.studio.flash[n] = Some(Instant::now());
        if k == Kind::Kit {
            if self.studio.p(k).tracks[n].looping && self.audio.status(PAD + n).playing {
                self.audio.stop(PAD + n);
                return;
            }
            let d = self.studio.desk(k);
            if d.result.is_none() || d.rendering || d.render_at.is_some() {
                let rendering = d.rendering;
                self.studio.armed |= 1 << n;
                if !rendering {
                    self.studio.schedule(k);
                }
                return;
            }
            if let Some(c) = d
                .result
                .as_ref()
                .and_then(|r| r.tracks.get(n))
                .and_then(Clone::clone)
            {
                match Sound::group([(n, c)], d.levels.clone()) {
                    Ok(sound) => self.play_buffer(
                        PAD + n,
                        sound,
                        store::now() as u64,
                        0.,
                        d.p.tracks[n].looping,
                        false,
                    ),
                    Err(e) => self.notice(e.to_string()),
                }
            }
        } else {
            let p = self.studio.p(k).clone();
            self.backend.mail.background(move || {
                let c = Renderer::default().audition(&p, &p.tracks[n])?;
                Ok(Reply::Studio(Box::new(StudioEvent::Sound(n, c))))
            });
        }
    }
    pub(super) fn save_project(&mut self, k: Kind, copy: bool) {
        let d = self.studio.desk(k);
        let mut p = d.p.clone();
        p.normalize();
        let epoch = d.epoch;
        if copy {
            p.id = 0;
        }
        self.backend.job(move |db| {
            p.store(&db.db)?;
            Ok(Reply::Studio(Box::new(StudioEvent::Saved(k, epoch, p.id))))
        });
    }
    pub(super) fn fetch_projects(&mut self) {
        self.backend.job(|db| {
            Ok(Reply::Studio(Box::new(StudioEvent::History(
                Project::list(&db.db)?,
            ))))
        });
    }
    pub(super) fn studio_export(&mut self, k: Kind, what: Export) {
        let p = self.studio.p(k).clone();
        let ext = match what {
            Export::Midi => "mid",
            Export::Mix => "wav",
            Export::Recipe => "json",
            _ => "zip",
        };
        let filename = format!("{}.{}", safe_name(&p.title), ext);
        let Some(path) = offscreen::FileDialog::new()
            .set_file_name(filename)
            .add_filter(ext, &[ext])
            .save_file()
        else {
            return;
        };
        self.busy = tr("正在导出工程…").into();
        self.backend.mail.background(move || {
            export(&p, what, &path)?;
            Ok(Reply::Done(format!("导出完成 · {}", path.display())))
        });
    }
    pub(super) fn suggest(&mut self, k: Kind, one: Option<usize>, len: usize) {
        let d = self.studio.desk(k);
        let mut p = d.p.clone();
        let rev = d.rev;
        let rows = self.data.all.clone();
        if rows.is_empty() {
            self.notice(tr("先添加本地采样或文件夹"));
            return;
        }
        self.busy = tr("正在匹配曲库…").into();
        self.backend.mail.background(move || {
            while p.tracks.len() < len && p.add() {}
            let n = p.fill(&rows, one, store::now() as u32);
            Ok(Reply::Studio(Box::new(StudioEvent::Suggested(
                k, rev, p, n,
            ))))
        });
    }
    pub(super) fn assign(&mut self, k: Kind, n: usize, a: Asset) {
        if let Err(e) = self.studio.edit(k).assign(n, a) {
            self.notice(e.to_string());
            return;
        }
        self.studio.selected = n;
        self.stop_sync();
        if self.page.kind() != Some(k) {
            self.navigate(Page::from_kind(k));
        }
    }
    pub(super) fn assign_path(&mut self, k: Kind, n: usize, path: PathBuf) {
        if path
            .extension()
            .and_then(|v| v.to_str())
            .is_some_and(|ext| ext.eq_ignore_ascii_case("json"))
        {
            let rows = self.data.all.clone();
            self.backend.mail.background(move || {
                let (p, count) = Project::import(&path, &rows)?;
                Ok(Reply::Studio(Box::new(StudioEvent::Loaded(p, count))))
            });
            return;
        }
        if k == Kind::Pattern
            && path
                .extension()
                .and_then(|v| v.to_str())
                .is_some_and(|ext| matches!(ext.to_lowercase().as_str(), "mid" | "midi"))
        {
            self.backend.mail.background(move || {
                let song = samplerhub::midi::Song::load(&path)?;
                Ok(Reply::Studio(Box::new(StudioEvent::Loaded(
                    Project::from_midi(&song)?,
                    0,
                ))))
            });
            return;
        }
        let asset = self
            .data
            .all
            .iter()
            .find(|r| r.file() == path)
            .map(|r| Asset::from(r.as_ref()))
            .unwrap_or_else(|| Asset::file(&path));
        self.assign(k, n, asset);
    }
    pub(super) fn studio_drop(&mut self, k: Kind, ctx: &Context, paths: Vec<PathBuf>) {
        let pos = ctx.input(|i| i.pointer.hover_pos().or(i.pointer.latest_pos()));
        let next = self.studio.p(k).tracks.len();
        let n = pos
            .and_then(|at| self.studio.slot_rects.iter().position(|r| r.contains(at)))
            .unwrap_or_else(|| {
                if self.studio.drawer == Drawer::Library || matches!(k, Kind::Kit | Kind::Pattern) {
                    self.studio.selected
                } else {
                    next
                }
            });
        for (target, path) in (n..).zip(paths) {
            self.assign_path(k, target, path);
        }
    }
    pub(super) fn studio_keys(&mut self, ctx: &Context, k: Kind) {
        let mods = ctx.input(|i| i.modifiers);
        let pressed = |key| {
            ctx.input(|i| {
                i.events
                    .iter()
                    .any(|e| matches!(e,Event::Key{key:k,pressed:true,repeat:false,..}if *k==key))
            })
        };
        if mods.command {
            if pressed(Key::S) {
                self.save_project(k, mods.shift);
            }
            if pressed(Key::Z) {
                self.studio.get(k).undo(mods.shift);
            }
            if pressed(Key::O) {
                self.fetch_projects();
                self.studio.panel(Drawer::Projects, 0);
            }
            if pressed(Key::Comma) {
                self.open(Dialog::Settings);
            }
            return;
        }
        if pressed(self.bound("toggle", Key::Space)) {
            self.toggle_studio(k);
        }
        if pressed(Key::F1) {
            self.open(Dialog::Help);
        }
        if k == Kind::Kit {
            for (n, key) in [
                Key::Q,
                Key::W,
                Key::E,
                Key::A,
                Key::S,
                Key::D,
                Key::Z,
                Key::X,
                Key::C,
            ]
            .into_iter()
            .enumerate()
            {
                if pressed(key) {
                    self.trigger(k, n);
                }
            }
        } else if let Some(i) = self.studio.hover
            && i < self.studio.p(k).tracks.len()
        {
            if pressed(Key::M) {
                let f = &mut self.studio.edit(k).tracks[i].fx;
                f.muted = !f.muted;
            }
            if pressed(Key::S) {
                self.studio.edit(k).solo(i);
            }
        }
    }
    pub(super) fn send_menu(&mut self, ui: &mut Ui, row: &Row) {
        ui.menu_button(tr("发送到工作室"), |ui| {
            for k in [Kind::Stack, Kind::Kit, Kind::Pattern, Kind::Scene] {
                ui.menu_button(k.title(), |ui| {
                    let len = self.studio.p(k).tracks.len();
                    for n in 0..len {
                        let t = &self.studio.p(k).tracks[n];
                        let key = if k == Kind::Kit {
                            PADS.get(n).copied().unwrap_or("–").into()
                        } else {
                            format!("{}", n + 1)
                        };
                        if ui
                            .add_enabled(!t.locked, Button::new(format!("{key}   {}", t.name)))
                            .clicked()
                        {
                            self.assign(k, n, Asset::from(row.as_ref()));
                            ui.close();
                        }
                    }
                    if len < self.studio.p(k).max() && ui.button(tr("＋ 新增一轨")).clicked() {
                        self.assign(k, len, Asset::from(row.as_ref()));
                        ui.close();
                    }
                });
            }
        });
    }
}

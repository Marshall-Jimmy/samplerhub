use super::*;
use crossbeam_channel::Sender;
use samplerhub::{
    engine::{BACKING, Levels, PAD, SEQ, SEQ_LOOP, SEQ_VOICES, Sound},
    store,
    studio::{Asset, Export, Kind, PADS, Project, Rendered, Renderer, export, safe_name},
};
use std::{collections::VecDeque, sync::atomic::AtomicU64};

const KINDS: [Kind; 4] = [Kind::Stack, Kind::Pattern, Kind::Kit, Kind::Scene];
impl Page {
    pub(super) fn kind(self) -> Option<Kind> {
        match self {
            Self::Stacks => Some(Kind::Stack),
            Self::Scene => Some(Kind::Scene),
            _ => None,
        }
    }
    pub(super) fn from_kind(k: Kind) -> Self {
        match k {
            Kind::Stack => Self::Stacks,
            Kind::Kit | Kind::Pattern | Kind::Scene => Self::Scene,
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
            // Pattern steps, tempo, swing and meter are scheduled live, so they
            // never invalidate the prepared trigger clips.
            let clips_same =
                self.p.kind == Kind::Pattern && self.p.pattern_clips_same(&self.previous);
            self.previous = self.p.clone();
            self.gesture = held;
            if rebuild && !clips_same {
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
/// State of the real-time pattern scheduler. Steps are scheduled against the
/// audio output clock with a look-ahead window, like the original Web Audio
/// engine, so editing while playing never restarts or re-renders the loop.
#[derive(Default)]
pub(super) struct SeqState {
    pub running: bool,
    pub next_step: usize,
    pub next_frame: u64,
    pub frac: f64,
    pub active_step: Option<usize>,
    pub anchors: VecDeque<(u64, usize)>,
    pub last_step_frame: u64,
    pub last_step: usize,
    pub loop_sig: [Option<(usize, usize)>; 10],
    pub voice: usize,
    pub ticket: u64,
}
#[derive(Clone)]
pub(super) struct FloatWin {
    pub open: bool,
    pub minimized: bool,
    pub rect: Rect,
}
impl Default for FloatWin {
    fn default() -> Self {
        Self {
            open: false,
            minimized: false,
            rect: Rect::NOTHING,
        }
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
    pub floats: [FloatWin; 4],
    pub front: Option<Kind>,
    pub seq: SeqState,
    pub bars: u8,
    pub capture_secs: f32,
    pub mini: bool,
    pub slot_rects: [Vec<Rect>; 4],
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
            floats: std::array::from_fn(|_| FloatWin::default()),
            front: None,
            seq: SeqState::default(),
            bars: 1,
            capture_secs: 0.,
            mini: true,
            slot_rects: std::array::from_fn(|_| Vec::new()),
            ready: false,
            request_delete: 0,
            page_steps: 0,
        }
    }
    pub fn init_floats(&mut self, prefs: &Preferences) {
        let pad = prefs.pad_window.get([170., 96., 900., 660.]);
        let seq = prefs.seq_window.get([96., 74., 1080., 660.]);
        self.floats[Kind::Kit as usize].rect = rect(pad[0], pad[1], pad[2], pad[3]);
        self.floats[Kind::Pattern as usize].rect = rect(seq[0], seq[1], seq[2], seq[3]);
    }
    pub fn float(&self, k: Kind) -> &FloatWin {
        &self.floats[k as usize]
    }
    pub fn float_mut(&mut self, k: Kind) -> &mut FloatWin {
        &mut self.floats[k as usize]
    }
    pub fn float_open(&self, k: Kind) -> bool {
        matches!(k, Kind::Kit | Kind::Pattern)
            && self.floats[k as usize].open
            && !self.floats[k as usize].minimized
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
        self.slot_rects = std::array::from_fn(|_| Vec::new());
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
                        if self.studio.active == Some(k) && k != Kind::Pattern {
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
                if k == Kind::Kit || k == Kind::Pattern {
                    self.open_float(k);
                } else {
                    self.navigate(Page::from_kind(k));
                }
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
        self.pattern_tick(ctx);
        let now = Instant::now();
        let held = ctx.input(|i| i.pointer.primary_down());
        let mut save = false;
        if !held {
            self.studio.brush = None;
        }
        for k in KINDS {
            let visible = match k {
                Kind::Kit | Kind::Pattern => {
                    self.studio.float_open(k) || self.studio.active == Some(k)
                }
                _ => self.page.kind() == Some(k) || self.studio.active == Some(k),
            };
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
        if let Some(k) = self.studio.active
            && k != Kind::Pattern
        {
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
    /// Open a floating tool window over the current page (or bring it to front).
    /// Copy the current kit's sounds and any matching pattern steps into the
    /// pattern project (old Pad -> Sequencer bridge).
    pub(super) fn kit_to_pattern(&mut self) {
        let kit = self.studio.p(Kind::Kit).tracks.clone();
        let seq = self.studio.edit(Kind::Pattern);
        let steps = seq.steps();
        let mut next = vec![];
        for mut t in kit {
            t.cycle = steps;
            t.steps = vec![0; steps];
            t.looping = false;
            if let Some(old) = seq.tracks.iter().find(|s| s.note == t.note) {
                t.steps.clone_from(&old.steps);
                t.cycle = old.cycle;
                t.looping = old.looping;
            }
            next.push(t);
        }
        seq.tracks = next;
        self.studio.selected = 0;
    }
    pub(super) fn send_pattern_to_stacks(&mut self) {
        let current = self.studio.p(Kind::Pattern).clone();
        match self.studio.edit(Kind::Stack).append_pattern(&current) {
            Ok(_) => {
                self.stop_studio(true);
                self.navigate(Page::Stacks);
                self.notice(tr("已追加音序轨"));
            }
            Err(e) => self.notice(e.to_string()),
        }
    }
    /// Copy the first nine sequencer drum tracks into the pad kit (old
    /// Sequencer -> Pad bridge). Locked tracks are respected.
    pub(super) fn pattern_to_kit(&mut self) {
        let tracks = self.studio.p(Kind::Pattern).tracks.clone();
        let kit = self.studio.edit(Kind::Kit);
        for (n, src) in tracks.into_iter().take(9).enumerate() {
            if n >= kit.tracks.len() || kit.tracks[n].locked {
                continue;
            }
            let dst = &mut kit.tracks[n];
            dst.asset = src.asset;
            dst.name = src.name;
            dst.note = src.note;
            dst.fx.gain = src.fx.gain;
            dst.fx.pan = src.fx.pan;
            dst.fx.pitch = src.fx.pitch;
            dst.looping = false;
            dst.locked = false;
        }
        self.studio.selected = 0;
    }
    pub(super) fn send_kit_to_stacks(&mut self) {
        self.kit_to_pattern();
        self.send_pattern_to_stacks();
    }
    pub(super) fn open_float(&mut self, k: Kind) {
        if !matches!(k, Kind::Kit | Kind::Pattern) {
            self.navigate(Page::from_kind(k));
            return;
        }
        let w = self.studio.float_mut(k);
        w.open = true;
        w.minimized = false;
        self.studio.front = Some(k);
        // Make sure the project result exists so the window paints immediately.
        let d = self.studio.desk(k);
        if d.result.is_none() && !d.rendering && d.render_at.is_none() {
            self.studio.schedule(k);
        }
    }
    pub(super) fn close_float(&mut self, k: Kind) {
        if !matches!(k, Kind::Kit | Kind::Pattern) {
            return;
        }
        if self.studio.active == Some(k) {
            self.stop_studio(true);
        }
        if k == Kind::Kit {
            self.stop_hits();
        }
        let save = self.save_float(k);
        let w = self.studio.float_mut(k);
        w.open = false;
        w.minimized = false;
        if self.studio.front == Some(k) {
            self.studio.front = KINDS.iter().copied().find(|o| {
                *o != k && self.studio.float(*o).open && !self.studio.float(*o).minimized
            });
        }
        if save {
            self.prefs_due = Some(Instant::now());
        }
    }
    pub(super) fn toggle_float(&mut self, k: Kind) {
        let w = self.studio.float(k);
        if w.open && !w.minimized && self.studio.front == Some(k) {
            self.studio.front = KINDS.iter().copied().find(|o| {
                *o != k && self.studio.float(*o).open && !self.studio.float(*o).minimized
            });
            self.studio.float_mut(k).minimized = true;
            self.save_float(k);
        } else {
            self.open_float(k);
        }
    }
    pub(super) fn save_float(&mut self, k: Kind) -> bool {
        let r = self.studio.float(k).rect;
        if !r.is_finite() || r.width() <= 0. || r.height() <= 0. {
            return false;
        }
        let slot = match k {
            Kind::Kit => &mut self.prefs.pad_window,
            Kind::Pattern => &mut self.prefs.seq_window,
            _ => return false,
        };
        let next = samplerhub::prefs::FloatPrefs {
            x: r.left(),
            y: r.top(),
            w: r.width(),
            h: r.height(),
        };
        if *slot != next {
            *slot = next;
            true
        } else {
            false
        }
    }
    fn pattern_tick(&mut self, ctx: &Context) {
        let k = Kind::Pattern;
        if self.studio.active != Some(k) {
            if self.studio.seq.running
                || self.studio.seq.active_step.is_some()
                || !self.studio.seq.anchors.is_empty()
            {
                self.stop_seq();
            }
            return;
        }
        let Some(engine) = self.audio.output.clone() else {
            ctx.request_repaint_after(Duration::from_millis(16));
            return;
        };
        let (p, clips, levels) = {
            let d = self.studio.desk(k);
            if d.result.is_none() {
                ctx.request_repaint_after(Duration::from_millis(16));
                return;
            }
            (
                d.p.clone(),
                d.result
                    .as_ref()
                    .map(|r| r.tracks.clone())
                    .unwrap_or_default(),
                d.levels.clone(),
            )
        };
        let rate = engine.rate as f64;
        let now = engine.frames();
        let steps = p.steps().max(1);
        let step_frames = (rate * 60. / p.bpm.clamp(40., 260.) as f64 / 4.).max(1.);
        let lookahead = (rate * 0.18) as u64;
        let mut seq = std::mem::take(&mut self.studio.seq);
        if !seq.running {
            seq.running = true;
        }
        if seq.next_frame == 0 {
            seq.next_frame = now + (rate * 0.035).max(1.) as u64;
            seq.next_step %= steps;
            seq.anchors.clear();
        }
        // Continuously looping pattern tracks use dedicated slots and restart
        // when their assigned clip changes.
        for n in 0..p.tracks.len().min(10) {
            let desired = if p.tracks[n].looping {
                clips
                    .get(n)
                    .and_then(|o| o.as_ref())
                    .map(|c| (c.data.as_ptr() as usize, c.data.len()))
            } else {
                None
            };
            if seq.loop_sig[n] != desired {
                if seq.loop_sig[n].is_some() {
                    engine.stop(SEQ_LOOP + n);
                }
                if desired.is_some()
                    && let Some(Some(clip)) = clips.get(n)
                    && let Ok(sound) = Sound::group([(n, clip.clone())], levels.clone())
                {
                    let _ = engine.play_sound_at(
                        SEQ_LOOP + n,
                        sound,
                        now,
                        0.,
                        Some((0., 1.)),
                        false,
                        now + 1,
                    );
                }
                seq.loop_sig[n] = desired;
            }
        }
        let mut guard = 0;
        while seq.next_frame < now + lookahead && guard < 64 {
            guard += 1;
            if seq.next_frame + ((step_frames * 0.75) as u64) < now {
                let skip = (((now - seq.next_frame) as f64) / step_frames).floor() as usize;
                let skip = skip.max(1);
                seq.next_step = (seq.next_step + skip) % steps;
                seq.next_frame += (skip as f64 * step_frames).round() as u64;
                continue;
            }
            let step = seq.next_step % steps;
            let swing = if step % 2 == 1 {
                (step_frames * f64::from(p.swing) * 0.66).round() as u64
            } else {
                0
            };
            let at = (seq.next_frame + swing).max(now);
            for n in 0..p.tracks.len().min(10) {
                let t = &p.tracks[n];
                if t.looping {
                    continue;
                }
                let cycle = t.cycle.clamp(1, steps);
                let v = t.steps.get(step % cycle).copied().unwrap_or(0);
                if v == 0 {
                    continue;
                }
                let Some(Some(clip)) = clips.get(n) else {
                    continue;
                };
                if let Ok(sound) = Sound::group([(n, clip.clone())], levels.clone()) {
                    let slot = SEQ + (seq.voice % SEQ_VOICES);
                    seq.voice = seq.voice.wrapping_add(1);
                    seq.ticket = seq.ticket.wrapping_add(1).max(1);
                    let _ = engine.play_sound_at(
                        slot,
                        sound.gain(v as f32 / 127.),
                        seq.ticket,
                        0.,
                        None,
                        false,
                        at,
                    );
                }
            }
            seq.anchors.push_back((at, step));
            if seq.anchors.len() > 64 {
                seq.anchors.pop_front();
            }
            let advance = step_frames.floor() as u64;
            seq.frac += step_frames - advance as f64;
            let extra = if seq.frac >= 1. {
                seq.frac -= 1.;
                1
            } else {
                0
            };
            seq.next_frame += advance + extra;
            seq.next_step = (step + 1) % steps;
        }
        while let Some(&(at, step)) = seq.anchors.front() {
            if at <= now {
                seq.active_step = Some(step);
                seq.last_step = step;
                seq.last_step_frame = at;
                seq.anchors.pop_front();
            } else {
                break;
            }
        }
        let elapsed = now.saturating_sub(seq.last_step_frame) as f64;
        let frac = (elapsed / step_frames).clamp(0., 1.);
        let pos = ((seq.last_step as f64 + frac) / steps as f64).clamp(0., 0.9999) as f32;
        self.studio.desks[k as usize].pos = pos;
        self.studio.seq = seq;
        ctx.request_repaint_after(Duration::from_millis(10));
    }
    pub(super) fn stop_studio(&mut self, reset: bool) {
        if let Some(k) = self.studio.active.take() {
            let pos = if k == Kind::Pattern {
                self.studio.desk(k).pos
            } else {
                self.audio.status(BACKING).progress
            };
            self.studio.get(k).pos = if reset { 0. } else { pos };
        } else if reset && let Some(k) = self.page.kind() {
            self.studio.get(k).pos = 0.;
        }
        self.stop_seq();
        self.audio.stop(BACKING);
        self.stop_sync();
    }
    /// Silence the real-time pattern voices and forget the scheduler state.
    pub(super) fn stop_seq(&mut self) {
        if let Some(engine) = self.audio.output.clone() {
            engine.stop_sequence();
        }
        self.studio.seq = SeqState::default();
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
        if k == Kind::Pattern {
            let (start, need) = {
                let d = self.studio.desk(k);
                (
                    if d.pos > 0. { d.p.position(d.pos) } else { 0 },
                    d.result.is_none() && !d.rendering,
                )
            };
            self.studio.seq = SeqState {
                running: true,
                next_step: start,
                active_step: Some(start),
                ..Default::default()
            };
            if need {
                self.studio.schedule(k);
            }
            return;
        }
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
        if self.studio.active == Some(k) {
            if k == Kind::Pattern {
                if let Some(e) = &self.audio.output {
                    e.stop_sequence();
                }
                let step = self.studio.p(k).position(pos);
                self.studio.seq = SeqState {
                    running: true,
                    next_step: step,
                    active_step: Some(step),
                    ..Default::default()
                };
                return;
            }
            if let Some(e) = &self.audio.output {
                e.seek(BACKING, pos);
                e.seek(samplerhub::engine::SYNC, pos);
            }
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
        } else if k == Kind::Pattern
            && let Some(clip) = self
                .studio
                .desk(k)
                .result
                .as_ref()
                .and_then(|r| r.tracks.get(n))
                .and_then(Clone::clone)
        {
            // Audition the already prepared pattern trigger clip: no render job
            // and no decode, so painting steps stays instant.
            let levels = self.studio.desk(k).levels.clone();
            if let Ok(sound) = Sound::group([(n, clip)], levels) {
                self.play_buffer(PAD + n, sound, store::now() as u64, 0., false, false);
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
        if k == Kind::Kit || k == Kind::Pattern {
            self.open_float(k);
        } else if self.page.kind() != Some(k) {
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
            .and_then(|at| {
                self.studio.slot_rects[k as usize]
                    .iter()
                    .position(|r| r.contains(at))
            })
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

#[cfg(test)]
mod tests {
    use super::*;

    fn frame(ctx: &Context, hub: &mut Hub, raw: &mut RawInput, events: Vec<Event>, t: f64) {
        raw.time = Some(t);
        raw.events = events;
        let _ = ctx.run(raw.clone(), |ctx| hub.draw_frame(ctx, None));
    }

    fn press(pos: Pos2, pressed: bool) -> Event {
        Event::PointerButton {
            pos,
            button: PointerButton::Primary,
            pressed,
            modifiers: Modifiers::NONE,
        }
    }

    fn setup(view: &str) -> (tempfile::TempDir, Context, Hub, RawInput) {
        let dir = tempfile::tempdir().unwrap();
        let ctx = Context::default();
        let launch = crate::Launch {
            profile: dir.path().to_path_buf(),
            view: view.into(),
            demo: true,
            ..Default::default()
        };
        let mut hub = Hub::create(&ctx, launch, Preferences::default());
        let mut raw = RawInput {
            screen_rect: Some(Rect::from_min_size(Pos2::ZERO, vec2(1280., 800.))),
            focused: true,
            ..Default::default()
        };
        for i in 0..80 {
            frame(&ctx, &mut hub, &mut raw, vec![], i as f64 * 0.01);
        }
        (dir, ctx, hub, raw)
    }

    #[test]
    fn floating_pad_drags_resizes_minimizes_and_closes_over_library() {
        let (_dir, ctx, mut hub, mut raw) = setup("pad");
        assert_eq!(hub.page, Page::Library);
        assert!(hub.studio.float_open(Kind::Kit));
        let r0 = hub.studio.float(Kind::Kit).rect;
        // Drag the floating title bar.
        frame(
            &ctx,
            &mut hub,
            &mut raw,
            vec![Event::PointerMoved(pos2(300., 116.))],
            1.0,
        );
        frame(
            &ctx,
            &mut hub,
            &mut raw,
            vec![press(pos2(300., 116.), true)],
            1.02,
        );
        for i in 1..=6 {
            frame(
                &ctx,
                &mut hub,
                &mut raw,
                vec![Event::PointerMoved(pos2(
                    300. + i as f32 * 10.,
                    116. + i as f32 * 5.,
                ))],
                1.02 + i as f64 * 0.02,
            );
        }
        frame(
            &ctx,
            &mut hub,
            &mut raw,
            vec![press(pos2(360., 146.), false)],
            1.16,
        );
        let r1 = hub.studio.float(Kind::Kit).rect;
        assert!(r1.left() > r0.left() + 20., "{r0:?} -> {r1:?}");
        assert!(r1.top() > r0.top() + 10., "{r0:?} -> {r1:?}");
        assert_eq!(hub.prefs.pad_window.x, r1.left());

        // Drag the resize corner.
        let c = r1.max - vec2(4., 4.);
        frame(&ctx, &mut hub, &mut raw, vec![Event::PointerMoved(c)], 2.0);
        frame(&ctx, &mut hub, &mut raw, vec![press(c, true)], 2.02);
        for i in 1..=5 {
            let p = c + vec2(i as f32 * 6., i as f32 * 4.);
            frame(
                &ctx,
                &mut hub,
                &mut raw,
                vec![Event::PointerMoved(p)],
                2.02 + i as f64 * 0.02,
            );
        }
        frame(
            &ctx,
            &mut hub,
            &mut raw,
            vec![press(c + vec2(30., 20.), false)],
            2.2,
        );
        let r2 = hub.studio.float(Kind::Kit).rect;
        assert!(r2.width() > r1.width() + 10., "{r1:?} -> {r2:?}");
        assert!(r2.height() > r1.height() + 5., "{r1:?} -> {r2:?}");
        assert_eq!(hub.prefs.pad_window.w, r2.width());

        // Minimize and restore from the toolbar entry point.
        let min = pos2(r2.right() - 58., r2.top() + 20.);
        frame(
            &ctx,
            &mut hub,
            &mut raw,
            vec![Event::PointerMoved(min)],
            3.0,
        );
        frame(&ctx, &mut hub, &mut raw, vec![press(min, true)], 3.02);
        frame(&ctx, &mut hub, &mut raw, vec![press(min, false)], 3.04);
        assert!(hub.studio.float(Kind::Kit).minimized);
        assert!(!hub.studio.float_open(Kind::Kit));
        hub.open_float(Kind::Kit);
        assert!(hub.studio.float_open(Kind::Kit));

        // Close from the title bar, keeping the library page underneath.
        let r3 = hub.studio.float(Kind::Kit).rect;
        let close = pos2(r3.right() - 26., r3.top() + 20.);
        frame(
            &ctx,
            &mut hub,
            &mut raw,
            vec![Event::PointerMoved(close)],
            4.0,
        );
        frame(&ctx, &mut hub, &mut raw, vec![press(close, true)], 4.02);
        frame(&ctx, &mut hub, &mut raw, vec![press(close, false)], 4.04);
        assert!(!hub.studio.float(Kind::Kit).open);
        assert_eq!(hub.page, Page::Library);
    }

    #[test]
    fn layout_preview_handles_directly_update_layout() {
        let (_dir, ctx, mut hub, mut raw) = setup("layout");
        assert_eq!(hub.dialog, Dialog::Layout);
        let before = hub.prefs.layout.sidebar;
        // Preview geometry: modal 900x640 centred in 1280x800, content starts at
        // (210, 150) after header and margin; preview is 620px wide on the right.
        let scale = 620. / 1280.;
        let prev_left = 210. + 860. - 620.;
        let prev_top = 150.;
        let playable_h = 640. - 58. - 24. - 30. - 100.;
        let side_x = prev_left + before * scale;
        let y = prev_top + 30. + playable_h * 0.35;
        frame(
            &ctx,
            &mut hub,
            &mut raw,
            vec![Event::PointerMoved(pos2(side_x, y))],
            1.0,
        );
        frame(
            &ctx,
            &mut hub,
            &mut raw,
            vec![press(pos2(side_x, y), true)],
            1.02,
        );
        for i in 1..=6 {
            frame(
                &ctx,
                &mut hub,
                &mut raw,
                vec![Event::PointerMoved(pos2(side_x + i as f32 * 5., y))],
                1.02 + i as f64 * 0.02,
            );
        }
        frame(
            &ctx,
            &mut hub,
            &mut raw,
            vec![press(pos2(side_x + 30., y), false)],
            1.2,
        );
        assert!(
            hub.prefs.layout.sidebar > before + 20.,
            "sidebar {} -> {}",
            before,
            hub.prefs.layout.sidebar
        );
    }

    #[test]
    fn player_bar_height_is_directly_draggable() {
        let (_dir, ctx, mut hub, mut raw) = setup("");
        let before = hub.prefs.layout.player;
        let top = 800. - before;
        frame(
            &ctx,
            &mut hub,
            &mut raw,
            vec![Event::PointerMoved(pos2(400., top))],
            1.0,
        );
        frame(
            &ctx,
            &mut hub,
            &mut raw,
            vec![press(pos2(400., top), true)],
            1.02,
        );
        for i in 1..=5 {
            frame(
                &ctx,
                &mut hub,
                &mut raw,
                vec![Event::PointerMoved(pos2(400., top - i as f32 * 4.))],
                1.02 + i as f64 * 0.02,
            );
        }
        frame(
            &ctx,
            &mut hub,
            &mut raw,
            vec![press(pos2(400., top - 20.), false)],
            1.2,
        );
        assert!(
            hub.prefs.layout.player > before + 8.,
            "player height {} -> {}",
            before,
            hub.prefs.layout.player
        );
    }
}

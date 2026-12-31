use anyhow::Result;
use crossbeam_channel::{Receiver, Sender};
use samplerhub::{
    library::{Filter, Snapshot, Waves},
    prefs::Preferences,
    store::{Operation, Store},
};
use std::{
    path::PathBuf,
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
    thread::{self, JoinHandle},
};

#[derive(Clone)]
pub enum Seed {
    Library(i64, &'static str),
    Features(Arc<[f32]>),
}
pub enum Reply {
    Captured(
        Arc<samplerhub::recording::Control>,
        Result<Option<Arc<[f32]>>, String>,
    ),
    Semantic(super::semantic::Event),
    Network(Box<super::online::Network>),
    Finder(Box<super::finder::Event>),
    Studio(Box<super::studio::StudioEvent>),
    Delivery(super::tools::ToolEvent),
    Decoded(u64, Result<samplerhub::audio::Clip, String>),
    Output(Result<samplerhub::engine::Engine, String>),
    Changed(Vec<PathBuf>),
    Scan(String, bool),
    Imported(String),
    AutoTags(samplerhub::understanding::Stats),
    Migrated(Box<samplerhub::migration::Migration>),
    Data(u64, Snapshot),
    Waves(Waves),
    Details(
        i64,
        Vec<f32>,
        Arc<samplerhub::migration::Cues>,
        Option<Arc<samplerhub::midi::Song>>,
    ),
    Notice(String),
    Error(String),
    Refresh,
    Restored(Box<Preferences>, PathBuf),
    Done(String),
    None,
}
type Job = Box<dyn FnOnce(&mut Store) -> Result<Reply> + Send>;
enum Request {
    Work(Job),
    Exit,
}
#[derive(Clone)]
pub struct Mail {
    ctx: egui::Context,
    tx: Sender<Reply>,
}
impl Mail {
    pub fn post(&self, r: Reply) {
        if self.tx.send(r).is_ok() {
            self.ctx.request_repaint();
        }
    }
    pub fn background(&self, job: impl FnOnce() -> Result<Reply> + Send + 'static) {
        let m = self.clone();
        thread::spawn(move || m.post(job().unwrap_or_else(|e| Reply::Error(format!("{e:#}")))));
    }
}
pub struct Backend {
    tx: Sender<Request>,
    pub rx: Receiver<Reply>,
    pub mail: Mail,
    pub rev: Arc<AtomicU64>,
    worker: Option<JoinHandle<()>>,
}
impl Backend {
    pub fn new(ctx: &egui::Context, path: PathBuf) -> Self {
        let (tx, requests) = crossbeam_channel::unbounded();
        let (out, rx) = crossbeam_channel::unbounded();
        let mail = Mail {
            ctx: ctx.clone(),
            tx: out,
        };
        let writer = mail.clone();
        let worker = thread::spawn(move || {
            let mut store = match Store::open(&path) {
                Ok(s) => s,
                Err(e) => {
                    writer.post(Reply::Error(format!("{e:#}")));
                    return;
                }
            };
            while let Ok(Request::Work(job)) = requests.recv() {
                let reply =
                    std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| job(&mut store)));
                match reply {
                    Ok(Ok(Reply::None)) => {}
                    Ok(Ok(result)) => writer.post(result),
                    Ok(Err(e)) => writer.post(Reply::Error(format!("{e:#}"))),
                    Err(_) => writer.post(Reply::Error("曲库操作异常，已中止本次操作".into())),
                }
            }
        });
        Self {
            tx,
            rx,
            mail,
            rev: Arc::new(AtomicU64::new(0)),
            worker: Some(worker),
        }
    }
    pub fn job(&self, work: impl FnOnce(&mut Store) -> Result<Reply> + Send + 'static) {
        let _ = self.tx.send(Request::Work(Box::new(work)));
    }
    pub fn query(
        &self,
        filter: Filter,
        similar: Option<Seed>,
        model: Option<Arc<samplerhub::embedding::MiniLm>>,
    ) {
        self.query_with_limit(filter, similar, model, 100);
    }
    pub(super) fn query_with_limit(
        &self,
        filter: Filter,
        similar: Option<Seed>,
        model: Option<Arc<samplerhub::embedding::MiniLm>>,
        limit: usize,
    ) {
        let rev = self.rev.clone();
        let id = rev.fetch_add(1, Ordering::AcqRel) + 1;
        self.job(move |db| {
            if id != rev.load(Ordering::Acquire) {
                return Ok(Reply::None);
            }
            let view = if let Some(seed) = similar {
                match seed {
                    Seed::Library(id, model) => db.similar(id, model, limit)?,
                    Seed::Features(features) => {
                        let hits = db.matrix("audio")?.search(&features, None, limit);
                        db.index.scored(hits)
                    }
                }
            } else if filter.semantic
                && !filter.text.trim().is_empty()
                && let Some(model) = model
            {
                db.semantic(&filter, &model.query(&filter.text))?
            } else {
                db.index.search(&filter)
            };
            Ok(Reply::Data(id, view))
        });
    }
    pub fn edit(&self, op: Operation) {
        self.job(move |s| {
            s.apply(op)?;
            Ok(Reply::Refresh)
        });
    }
    pub fn save(&self, prefs: Preferences) {
        self.job(move |s| {
            samplerhub::store::save(&s.db, "preferences", &prefs)?;
            Ok(Reply::None)
        });
    }
}
impl Drop for Backend {
    fn drop(&mut self) {
        let _ = self.tx.send(Request::Exit);
        if let Some(h) = self.worker.take() {
            let _ = h.join();
        }
    }
}

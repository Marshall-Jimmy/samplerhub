use super::*;
use samplerhub::embedding::{self, MiniLm, Progress};
use std::sync::atomic::{AtomicBool, AtomicU64};

pub(super) enum Event {
    Model(u64, PathBuf, Result<Arc<MiniLm>, String>),
    Indexed(u64, Result<Progress, String>),
}
#[derive(Default)]
pub(super) struct Semantic {
    pub model: Option<Arc<MiniLm>>,
    active: Option<Arc<AtomicBool>>,
    progress: Arc<[AtomicU64; 2]>,
    operation: String,
    notice: String,
    pending: Option<Instant>,
    revision: u64,
    epoch: u64,
    attempted: bool,
    paused: bool,
}
impl Semantic {
    pub fn running(&self) -> bool {
        self.active.is_some()
    }
    fn begin(&mut self, label: &str) -> (u64, Arc<AtomicBool>, Arc<[AtomicU64; 2]>) {
        self.epoch += 1;
        let flag = Arc::new(AtomicBool::new(false));
        self.active = Some(flag.clone());
        self.progress = Default::default();
        self.notice.clear();
        self.operation = label.into();
        self.paused = false;
        self.pending = None;
        (self.epoch, flag, self.progress.clone())
    }
    pub fn reset(&mut self) {
        if let Some(c) = self.active.take() {
            c.store(true, Ordering::Release);
        }
        let epoch = self.epoch + 1;
        *self = Self::default();
        self.epoch = epoch;
    }
}
impl Drop for Semantic {
    fn drop(&mut self) {
        if let Some(c) = &self.active {
            c.store(true, Ordering::Release);
        }
    }
}
impl Hub {
    fn load_model(&mut self, dir: PathBuf, download: bool) {
        if self.semantic.running() {
            return;
        }
        self.semantic.attempted = true;
        let (epoch, flag, progress) = self.semantic.begin(if download {
            tr("下载与校验模型")
        } else {
            tr("读取本地模型")
        });
        self.backend.mail.background(move || {
            let result = std::panic::catch_unwind(|| -> anyhow::Result<_> {
                if download {
                    embedding::install(&dir, &flag, |n, total| {
                        progress[0].store(n, Ordering::Relaxed);
                        progress[1].store(total, Ordering::Release);
                    })?;
                }
                let model = MiniLm::load(&dir)?;
                anyhow::ensure!(!flag.load(Ordering::Acquire), tr("已取消"));
                Ok(Arc::new(model))
            })
            .unwrap_or_else(|_| Err(anyhow::anyhow!("无法加载模型")))
            .map_err(|e| format!("{e:#}"));
            Ok(Reply::Semantic(Event::Model(epoch, dir, result)))
        });
    }
    fn index_model(&mut self) {
        if self.semantic.running() {
            return;
        }
        let Some(model) = self.semantic.model.clone() else {
            return;
        };
        let rows = self.data.all.clone();
        let file = self.launch.profile.join(FILE);
        let (epoch, flag, counters) = self.semantic.begin(tr("本地语义索引"));
        self.semantic.revision = self.data.info.revision;
        self.backend.mail.background(move || {
            let result = std::panic::catch_unwind(|| {
                embedding::index(&file, &model, &rows, &flag, |p| {
                    counters[0].store(p.done as u64, Ordering::Relaxed);
                    counters[1].store(p.total as u64, Ordering::Release);
                })
            })
            .unwrap_or_else(|_| Err(anyhow::anyhow!("语义索引异常")))
            .map_err(|e| format!("{e:#}"));
            Ok(Reply::Semantic(Event::Indexed(epoch, result)))
        });
    }
    pub(super) fn semantic_event(&mut self, ev: Event) {
        match ev {
            Event::Model(epoch, dir, result) => {
                if self.semantic.epoch != epoch {
                    return;
                }
                self.semantic.active = None;
                match result {
                    Ok(model) => {
                        self.prefs.model_path = dir.to_string_lossy().into_owned();
                        self.semantic.model = Some(model);
                        self.index_model();
                    }
                    Err(e) => {
                        self.semantic.notice = e.clone();
                        self.notice(e);
                    }
                }
            }
            Event::Indexed(epoch, result) => {
                if self.semantic.epoch != epoch {
                    return;
                }
                self.semantic.active = None;
                self.semantic.notice = match result {
                    Ok(p) => {
                        self.semantic.paused = p.cancelled;
                        let label = if p.cancelled {
                            tr("已暂停")
                        } else {
                            tr("已有索引")
                        };
                        format!("{label} {}/{}，本次复用 {} 条", p.done, p.total, p.reused)
                    }
                    Err(e) => {
                        self.semantic.paused = true;
                        e
                    }
                };
                self.backend.job(|db| {
                    db.invalidate_text();
                    Ok(Reply::None)
                });
                if self.filter.semantic {
                    self.refresh(false);
                }
            }
        }
    }
    pub(super) fn semantic_tick(&mut self, ctx: &Context) {
        if !self.loaded {
            return;
        }
        if self.semantic.running() {
            if self.dialog == Dialog::Settings {
                ctx.request_repaint_after(Duration::from_millis(140));
            }
            return;
        }
        if !self.semantic.attempted && !self.prefs.model_path.is_empty() {
            self.load_model(self.prefs.model_path.clone().into(), false);
            return;
        }
        if self.semantic.paused || self.semantic.model.is_none() {
            return;
        }
        let now = Instant::now();
        if self.semantic.revision != self.data.info.revision {
            self.semantic.revision = self.data.info.revision;
            self.semantic.pending = Some(now + Duration::from_millis(950));
        }
        if let Some(when) = self.semantic.pending {
            if when > now {
                ctx.request_repaint_after(when - now);
            } else if !self.ingest.active() {
                self.index_model();
            }
        }
    }
    pub(super) fn semantic_settings(&mut self, ui: &mut Ui, s: Skin<'_>) {
        let c = s.c;
        section(ui, s, tr("离线语义搜索"), "search");
        muted(
            ui,
            c,
            tr(
                "启用后，采样库的星光按钮会同时按词义检索。模型只处理文件名、标签和分类，中文检索会先匹配中英文同义词。",
            ),
        );
        ui.hyperlink_to(
            tr("all-MiniLM-L6-v2  ·  384 维  ·  Apache 2.0"),
            embedding::CARD,
        );
        let state = &self.semantic;
        if let Some(flag) = &state.active {
            let max = state.progress[1].load(Ordering::Acquire);
            let done = state.progress[0].load(Ordering::Relaxed);
            let f = done as f32 / max.max(1) as f32;
            ui.horizontal(|ui| {
                ui.add(
                    ProgressBar::new(f)
                        .text(format!("{}   {:.0}%", state.operation, 100. * f))
                        .desired_width(ui.available_width() - 75.),
                );
                if secondary(ui, c, tr("取消")).clicked() {
                    flag.store(true, Ordering::Release);
                }
            });
            return;
        }
        if !state.notice.is_empty() {
            muted(ui, c, state.notice.clone());
        }
        if state.model.is_some() {
            ui.horizontal_wrapped(|ui| {
                if secondary(ui, c, tr("更新索引")).clicked() {
                    self.index_model();
                }
                if secondary(ui, c, tr("停用并释放模型")).clicked() {
                    self.semantic.reset();
                    self.prefs.model_path.clear();
                    self.backend.job(|db| {
                        db.invalidate_text();
                        Ok(Reply::None)
                    });
                    if self.filter.semantic {
                        self.refresh(false);
                    }
                }
            });
        } else {
            ui.horizontal_wrapped(|ui| {
                if secondary(ui, c, tr("下载并启用 · 91 MB")).clicked() {
                    self.load_model(
                        self.launch.profile.join("Models").join(embedding::MODEL),
                        true,
                    );
                }
                if secondary(ui, c, tr("选择本地模型"))
                    .on_hover_text(tr("选择同时包含 model.safetensors 和 vocab.txt 的目录"))
                    .clicked()
                    && let Some(dir) = offscreen::FileDialog::new().pick_folder()
                {
                    self.load_model(dir, false);
                }
                if !self.prefs.model_path.is_empty() && secondary(ui, c, tr("忘记路径")).clicked()
                {
                    self.prefs.model_path.clear();
                }
            });
        }
    }
}

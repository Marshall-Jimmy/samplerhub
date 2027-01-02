use super::*;
use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use samplerhub::import;
use std::{sync::atomic::AtomicBool, thread::JoinHandle};

#[derive(Default)]
pub(super) struct Ingest {
    watcher: Option<RecommendedWatcher>,
    roots: Vec<String>,
    in_flight: Option<(Arc<AtomicBool>, JoinHandle<()>)>,
    pub pending: Vec<PathBuf>,
    dirty: HashSet<PathBuf>,
    deadline: Option<Instant>,
    force: bool,
    pub quiet: bool,
}
impl Drop for Ingest {
    fn drop(&mut self) {
        if let Some((flag, job)) = self.in_flight.take() {
            flag.store(true, Ordering::Release);
            let _ = job.join();
        }
    }
}
impl Ingest {
    pub fn active(&self) -> bool {
        self.in_flight.is_some()
    }
    pub fn cancel(&mut self) {
        self.pending.clear();
        self.dirty.clear();
        self.deadline = None;
        self.force = false;
        if let Some((flag, _)) = &self.in_flight {
            flag.store(true, Ordering::Release);
        }
    }
    pub fn changed(&mut self, paths: Vec<PathBuf>) {
        for path in paths {
            let Some(root) = self.roots.iter().find(|root| path.starts_with(root)) else {
                continue;
            };
            if path.strip_prefix(root).is_ok_and(|tail| {
                tail.components()
                    .any(|part| part.as_os_str().to_string_lossy().starts_with('.'))
            }) {
                continue;
            }
            if !import::supported(&path) && !path.exists() {
                // A directory was removed. Reconcile its nearest remaining watched parent.
                if let Some(parent) = path
                    .ancestors()
                    .skip(1)
                    .find(|p| p.starts_with(root) && p.is_dir())
                {
                    self.dirty.insert(parent.to_owned());
                }
            } else {
                self.dirty.insert(path);
            }
        }
        if !self.dirty.is_empty() {
            self.deadline = Some(Instant::now() + Duration::from_millis(650));
        }
    }
    fn update_watch(&mut self, roots: &[String], mail: &Mail) -> anyhow::Result<()> {
        if self.roots == roots {
            return Ok(());
        }
        self.watcher = None;
        self.roots = roots.to_vec();
        self.dirty
            .retain(|path| roots.iter().any(|root| path.starts_with(root)));
        if roots.is_empty() {
            return Ok(());
        }
        let target = mail.clone();
        let mut watcher =
            notify::recommended_watcher(move |res: notify::Result<notify::Event>| match res {
                Ok(ev)
                    if matches!(
                        ev.kind,
                        EventKind::Create(_)
                            | EventKind::Remove(_)
                            | EventKind::Modify(_)
                            | EventKind::Any
                    ) =>
                {
                    let deletion = matches!(
                        ev.kind,
                        EventKind::Remove(notify::event::RemoveKind::Folder)
                            | EventKind::Modify(notify::event::ModifyKind::Name(_))
                    );
                    let paths: Vec<_> = ev
                        .paths
                        .into_iter()
                        .filter(|p| {
                            deletion
                                || import::supported(p)
                                || p.is_dir()
                                || p.extension().is_none()
                        })
                        .collect();
                    if !paths.is_empty() {
                        target.post(Reply::Changed(paths));
                    }
                }
                Err(e) => target.post(Reply::Notice(format!("文件监听 {e}"))),
                _ => {}
            })?;
        for path in roots {
            if std::path::Path::new(path).is_dir()
                && let Err(e) = watcher.watch(path.as_ref(), RecursiveMode::Recursive)
            {
                mail.post(Reply::Notice(format!("未能监听 {path} · {e}")));
            }
        }
        self.watcher = Some(watcher);
        Ok(())
    }
}
impl Hub {
    pub(super) fn import(&mut self, paths: Vec<PathBuf>) {
        if paths.is_empty() {
            return;
        }
        for p in paths {
            if !self.ingest.pending.contains(&p) {
                self.ingest.pending.push(p);
            }
        }
        self.start_import();
    }
    pub(super) fn retry_analysis(&mut self, paths: Vec<PathBuf>) {
        self.ingest.force = true;
        self.import(paths);
    }
    fn start_import(&mut self) {
        if self.ingest.active() {
            return;
        }
        let manual = !self.ingest.pending.is_empty();
        let paths = if manual {
            std::mem::take(&mut self.ingest.pending)
        } else if self.ingest.deadline.is_some_and(|t| Instant::now() >= t) {
            self.ingest.deadline = None;
            let dirty = std::mem::take(&mut self.ingest.dirty);
            dirty
                .iter()
                .filter(|p| !p.ancestors().skip(1).any(|dir| dirty.contains(dir)))
                .cloned()
                .collect()
        } else {
            return;
        };
        if paths.is_empty() {
            return;
        }
        let force = std::mem::take(&mut self.ingest.force);
        let quiet = std::mem::take(&mut self.ingest.quiet);
        let path = self.launch.profile.join(FILE);
        let prefs = self.prefs.clone();
        let cancel = Arc::new(AtomicBool::new(false));
        let flag = cancel.clone();
        let mail = self.backend.mail.clone();
        self.busy = tr("正在扫描文件…").into();
        let job = std::thread::spawn(move || {
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                let progress = |p: &import::Progress, refresh| {
                    mail.post(Reply::Scan(
                        format!("正在分析  {} / {}", p.done, p.total),
                        refresh,
                    ))
                };
                if manual {
                    import::import(&path, &paths, &prefs, force, &flag, progress)
                } else {
                    import::watch_changes(&path, &paths, &prefs, &flag, progress)
                }
            }));
            let msg = match result {
                Ok(Ok(p))
                    if !manual
                        && p.added
                            + p.updated
                            + p.recovered
                            + p.missing
                            + p.damaged
                            + p.unavailable
                            == 0 =>
                {
                    String::new()
                }
                Ok(Ok(p)) if quiet && p.added == 0 && p.updated == 0 && p.recovered == 0 => {
                    String::new()
                }
                Ok(Ok(p)) => p.describe(),
                Ok(Err(e)) => format!("扫描未完成 · {e:#}"),
                Err(_) => tr("扫描发生异常，已保留已完成的记录").into(),
            };
            mail.post(Reply::Imported(msg));
        });
        self.ingest.in_flight = Some((cancel, job));
    }
    pub(super) fn watch(&mut self, ctx: &Context) {
        let roots = if self.prefs.watch {
            self.data.info.roots.as_slice()
        } else {
            &[]
        };
        if let Err(e) = self.ingest.update_watch(roots, &self.backend.mail) {
            self.notice(e.to_string());
        }
        if let Some(t) = self.ingest.deadline {
            if Instant::now() >= t {
                self.start_import();
            } else {
                ctx.request_repaint_after(t.saturating_duration_since(Instant::now()));
            }
        }
    }
    pub(super) fn resync(&mut self) {
        self.waves.clear();
        self.waiting.clear();
        self.backend.job(|s| {
            s.refresh()?;
            Ok(Reply::Refresh)
        });
    }
    pub(super) fn imported(&mut self, msg: String) {
        if let Some((_, job)) = self.ingest.in_flight.take() {
            let _ = job.join();
        }
        self.busy.clear();
        if !msg.is_empty() {
            self.resync();
            self.notice(msg);
        }
        self.start_import();
    }
}
impl Hub {
    pub(super) fn pick_legacy(&mut self) {
        if self.ingest.active() {
            self.notice(tr("请先完成当前扫描"));
            return;
        }
        if let Some(path) = offscreen::FileDialog::new()
            .set_title(tr("选择原版 samplerhub.db"))
            .add_filter("SamplerHub", &["db", "sqlite", "sqlite3"])
            .pick_file()
        {
            self.busy = tr("正在读取原版曲库…").into();
            self.backend.job(move |store| {
                let r = store.migrate_legacy(&path)?;
                Ok(Reply::Migrated(Box::new(r)))
            });
        }
    }
    pub(super) fn backup(&mut self) {
        let name = format!("SamplerHub-{}.db", samplerhub::store::now());
        if let Some(path) = offscreen::FileDialog::new()
            .set_title(tr("备份曲库"))
            .set_file_name(name)
            .save_file()
        {
            self.busy = tr("正在备份…").into();
            self.backend.job(move |s| {
                s.backup(&path)?;
                Ok(Reply::Done(format!("已备份到 {}", path.display())))
            });
        }
    }
    pub(super) fn restore(&mut self) {
        if self.semantic.running() {
            self.notice(tr("先等待语义索引完成，或在 AI 设置中取消"));
            return;
        }
        if self.ingest.active() {
            self.notice(tr("请先完成当前扫描"));
            return;
        }
        let Some(path) = offscreen::FileDialog::new()
            .set_title(tr("恢复 Rust 版曲库"))
            .add_filter("SamplerHub", &["db"])
            .pick_file()
        else {
            return;
        };
        if rfd::MessageDialog::new()
            .set_title(tr("恢复曲库"))
            .set_description(tr(
                "当前曲库会先自动备份，再恢复所选备份。原始音频文件不会改动。",
            ))
            .set_buttons(rfd::MessageButtons::OkCancel)
            .show()
            != rfd::MessageDialogResult::Ok
        {
            return;
        }
        self.busy = tr("正在校验并恢复曲库…").into();
        self.backend.job(move |s| {
            let safety = s.restore(&path)?;
            Ok(Reply::Restored(
                Box::new(samplerhub::store::load(&s.db, "preferences")?),
                safety,
            ))
        });
    }
}

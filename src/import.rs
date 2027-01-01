//! Inventory and processing are separate phases. No media file is modified or deleted.
use crate::{
    analyze::{self, AnalyzeConfig, ManifestFile},
    catalog::{Classifier, musical_hints},
    library::in_folder,
    midi::Song,
    prefs::Preferences,
    scan::{self, ScanFile},
    store::{bytes, connect, now},
};
use anyhow::{Context, Result, ensure};
use rayon::prelude::*;
use rusqlite::{Connection, OptionalExtension, params};
use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};
pub const EXT: &str = "wav,mp3,flac,ogg,aiff,aif,m4a,aac,wma,mid,midi,opus,wave,alac";
pub fn supported(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|s| EXT.split(',').any(|ext| s.eq_ignore_ascii_case(ext)))
}
fn is_midi(s: &str) -> bool {
    s.rsplit_once('.')
        .is_some_and(|(_, ext)| ext.eq_ignore_ascii_case("mid") || ext.eq_ignore_ascii_case("midi"))
}
pub fn fingerprint(path: &Path) -> Result<String> {
    let mut h = blake3::Hasher::new();
    h.update_reader(std::io::BufReader::new(std::fs::File::open(path)?))?;
    Ok(h.finalize().to_hex().to_string())
}
#[derive(Default, Clone, Debug)]
pub struct Progress {
    pub total: usize,
    pub done: usize,
    pub added: usize,
    pub updated: usize,
    pub skipped: usize,
    pub unavailable: usize,
    pub missing: usize,
    pub recovered: usize,
    pub damaged: usize,
    pub canceled: bool,
}
impl Progress {
    pub fn describe(&self) -> String {
        let mut msg = format!(
            "{}  新增 {} · 更新 {} · 跳过 {}",
            if self.canceled {
                "已暂停"
            } else {
                "导入完成"
            },
            self.added,
            self.updated,
            self.skipped
        );
        for (n, key) in [
            (self.recovered, "找回"),
            (self.missing, "缺失"),
            (self.unavailable, "无法读取"),
            (self.damaged, "待检查"),
        ] {
            if n > 0 {
                msg.push_str(&format!(" · {key} {n}"));
            }
        }
        msg
    }
}
#[derive(Default)]
struct Analysis {
    rate: u32,
    bitrate: u32,
    channels: u32,
    duration: f64,
    bpm: f32,
    key: String,
    hash: String,
    wave: Vec<u8>,
    features: Vec<u8>,
    desc: Vec<u8>,
    meta: String,
    broken: bool,
}
fn extract(file: &ScanFile) -> Result<Analysis> {
    let path = Path::new(&file.path);
    let hints = musical_hints(&file.name);
    // WAV dominates typical libraries and is decoded from the first 30 s.
    // Reading the file once serves both the content fingerprint and the
    // decoder, avoiding a second full pass over tens of gigabytes of audio.
    const PREFETCH_LIMIT: u64 = 48 * 1024 * 1024;
    let is_wav = path
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("wav"));
    let mut prefetched: Option<Vec<u8>> = None;
    let hash = if is_wav && file.size <= PREFETCH_LIMIT {
        let bytes = std::fs::read(path).context("文件已移走")?;
        let hash = blake3::hash(&bytes).to_hex().to_string();
        prefetched = Some(bytes);
        hash
    } else {
        fingerprint(path)?
    };
    let mut result = if is_midi(&file.name) {
        let song = Song::load(path)?;
        Analysis {
            bpm: hints.0.or(song.bpm).unwrap_or_default(),
            duration: song.duration,
            key: hints.1.or_else(|| song.key.clone()).unwrap_or_default(),
            meta: serde_json::to_string(&song)?,
            wave: bytes(&song.envelope()),
            hash,
            ..Default::default()
        }
    } else {
        let manifest = ManifestFile {
            path: file.path.clone(),
            name: file.name.clone(),
        };
        let cfg = AnalyzeConfig {
            // `analysis.peaks` is not read by the app; only the CLI
            // analyzer still emits it, so skip computing it on import.
            with_peaks: false,
            // A filename BPM/key hint wins over the analysis result, so the
            // expensive tempo/key FFTs are unnecessary for those files.
            want_bpm: hints.0.is_none(),
            want_key: hints.1.is_none(),
            ..Default::default()
        };
        let r = match prefetched.as_deref() {
            Some(bytes) => analyze::analyze_one_prefetched(&manifest, &cfg, bytes),
            None => analyze::analyze_one_safe(&manifest, &cfg),
        };
        let waveform = r.waveform.unwrap_or_default();
        // Compact engine descriptor blob (features + envelope + rich v2).
        let desc = r
            .features
            .as_ref()
            .and_then(|f| crate::analyze::descriptor_blob(f, &waveform))
            .unwrap_or_default();
        let meta = if let Some(ref err) = r.error {
            err.clone()
        } else {
            String::new()
        };
        Analysis {
            rate: r.sample_rate,
            bitrate: r.bit_rate,
            channels: r.channels,
            duration: r.duration,
            bpm: hints
                .0
                .or(r.tag_bpm.or(r.bpm).map(|v| v as f32))
                .unwrap_or_default(),
            key: hints.1.or(r.tag_key).or(r.key).unwrap_or_default(),
            hash,
            wave: bytes(&waveform),
            features: bytes(&r.features.map(|f| f.feature_vector).unwrap_or_default()),
            desc,
            meta,
            broken: r.corrupted || !r.ok,
        }
    };
    if result.key.len() > 32 {
        result.key.clear();
    }
    let after = scan::file_info(path).context("文件已移走")?;
    ensure!(
        after.size == file.size && after.modified_at_ms == file.modified_at_ms,
        "文件正在写入，请稍后重试"
    );
    Ok(result)
}
struct Known {
    size: u64,
    time: u64,
    missing: bool,
    removed: bool,
    broken: bool,
    analyzed: bool,
    legacy_time: bool,
}
fn known(db: &Connection, files: &[ScanFile], all: bool) -> Result<HashMap<String, Known>> {
    // A row only counts as analysed when the v2 rich descriptors are present
    // (audio details carry `"mfcc"`; MIDI rows carry their song metadata), so
    // libraries analysed by older builds upgrade automatically on the next
    // scan/import instead of silently staying on the 19-dim fallback.
    let select = "SELECT path,size,modified,missing,removed!=0,broken,EXISTS(SELECT 1 FROM analysis a WHERE a.id=m.id AND length(wave)>0 AND (m.midi=1 OR a.details LIKE '%\"mfcc\"%' OR EXISTS(SELECT 1 FROM descriptors d WHERE d.id=m.id))),custom&8!=0 FROM media m";
    let decode = |r: &rusqlite::Row<'_>| {
        Ok((
            r.get(0)?,
            Known {
                size: r.get(1)?,
                time: r.get(2)?,
                missing: r.get(3)?,
                removed: r.get(4)?,
                broken: r.get(5)?,
                analyzed: r.get(6)?,
                legacy_time: r.get(7)?,
            },
        ))
    };
    if all || files.len() > 2048 {
        let mut q = db.prepare(select)?;
        return Ok(q.query_map([], decode)?.collect::<rusqlite::Result<_>>()?);
    }
    // Point updates from a directory watcher should not load every row of a large library.
    let mut q = db.prepare(&format!("{select} WHERE path=?1"))?;
    let mut known = HashMap::with_capacity(files.len());
    for f in files {
        if let Some((path, state)) = q.query_row([&f.path], decode).optional()? {
            known.insert(path, state);
        }
    }
    Ok(known)
}
pub fn import(
    db_path: &Path,
    paths: &[PathBuf],
    prefs: &Preferences,
    force: bool,
    cancel: &AtomicBool,
    report: impl FnMut(&Progress, bool),
) -> Result<Progress> {
    batch(db_path, paths, prefs, Some(force), cancel, report)
}
/// Watcher updates never register temporary subdirectories as new roots.
pub fn watch_changes(
    db_path: &Path,
    paths: &[PathBuf],
    prefs: &Preferences,
    cancel: &AtomicBool,
    report: impl FnMut(&Progress, bool),
) -> Result<Progress> {
    batch(db_path, paths, prefs, None, cancel, report)
}
fn batch(
    db_path: &Path,
    paths: &[PathBuf],
    prefs: &Preferences,
    manual: Option<bool>,
    cancel: &AtomicBool,
    mut report: impl FnMut(&Progress, bool),
) -> Result<Progress> {
    let force = manual.unwrap_or_default();
    let mut db = connect(db_path)?;
    crate::store::ensure_auto_schema(&db)?;
    let mut p = Progress::default();
    let mut seen = HashSet::new();
    let mut roots = vec![];
    let mut files = vec![];
    let mut missing = vec![];
    for path in paths {
        let path = std::path::absolute(path)?;
        if manual.is_none()
            && matches!(path.try_exists(), Ok(false))
            && path.parent().is_some_and(Path::is_dir)
            && supported(&path)
        {
            missing.push(path);
            continue;
        }
        if path.is_dir() {
            let norm = scan::normalize_root(path.to_str().context("无效的文件夹名称")?)
                .map_err(anyhow::Error::msg)?;
            if !roots.contains(&norm) {
                roots.push(norm);
            }
        } else if supported(&path) {
            if let Some(info) = scan::file_info(&path) {
                files.push(info);
            } else {
                p.unavailable += 1;
            }
        } else if !path.exists() {
            p.unavailable += 1;
        } else {
            p.skipped += 1;
        }
    }
    let classifier = Classifier::compile(&prefs.rules)?;
    // Scale with the machine: analysis is CPU-bound once WAVs are read once.
    // Leave two logical cores for the UI/OS and cap at 24 to bound memory.
    // Scale with the machine: analysis is CPU-bound once WAVs are read once.
    // Measured optimum on a 28-thread/14-core host was 20 workers (leaving
    // headroom for the UI and avoiding hyper-thread contention); cap at 20.
    let default_threads =
        std::thread::available_parallelism().map_or(2, |n| n.get().saturating_sub(2).clamp(1, 20));
    let threads = if prefs.threads > 0 {
        prefs.threads.min(32)
    } else {
        default_threads
    };
    let pool = rayon::ThreadPoolBuilder::new()
        .num_threads(threads)
        .thread_name(|i| format!("analysis-{i}"))
        .build()?;
    let previous = known(&db, &files, !roots.is_empty())?;
    let (found, _, partial) = pool
        .install(|| scan::scan_multi(&roots, EXT))
        .map_err(anyhow::Error::msg)?;
    p.unavailable += partial as usize;
    files.extend(found);
    if cancel.load(Ordering::Relaxed) {
        p.canceled = true;
        return Ok(p);
    }
    let mut work = vec![];
    {
        let tx = db.transaction()?;
        if manual.is_some() {
            for root in &roots {
                tx.execute("INSERT OR IGNORE INTO roots VALUES(?)", [root])?;
            }
        }
        for gone in missing {
            if matches!(gone.try_exists(), Ok(false)) {
                p.missing += tx
                    .prepare_cached(
                        "UPDATE media SET missing=1 WHERE path=? AND removed=0 AND missing=0",
                    )?
                    .execute([gone.to_string_lossy().as_ref()])?;
            }
        }
        {
            let mut save=tx.prepare("INSERT INTO media(path,name,size,modified,created,category,midi) VALUES(?1,?2,?3,?4,?5,?6,?7)
                ON CONFLICT(path) DO UPDATE SET size=excluded.size,modified=excluded.modified,missing=0,midi=excluded.midi,
                custom=custom&~8, category=CASE WHEN custom&1=1 THEN media.category ELSE excluded.category END")?;
            let timestamp = now();
            for file in &files {
                if !seen.insert(file.path.as_str()) {
                    p.skipped += 1;
                    continue;
                }
                if let Some(k) = previous.get(&file.path) {
                    if k.removed {
                        p.skipped += 1;
                        continue;
                    }
                    if k.missing {
                        p.recovered += 1;
                        tx.execute("UPDATE media SET missing=0 WHERE path=?", [&file.path])?;
                    }
                    let same = file.size == k.size
                        && (file.modified_at_ms == k.time
                            || k.legacy_time && file.modified_at_ms / 1000 == k.time / 1000);
                    if same && k.legacy_time {
                        // v1 uses whole seconds. Recover precision on first local scan.
                        tx.execute(
                            "UPDATE media SET modified=?1,custom=custom&~8 WHERE path=?2",
                            params![file.modified_at_ms, file.path],
                        )?;
                    }
                    if !force && same && k.analyzed && !k.broken {
                        p.skipped += 1;
                        continue;
                    }
                    p.updated += 1;
                } else {
                    p.added += 1;
                }
                let folder = file
                    .path
                    .rsplit_once(['\\', '/'])
                    .map_or("", |(dir, _)| dir);
                let cat = classifier.classify(&file.name, folder);
                save.execute(params![
                    file.path,
                    file.name,
                    file.size,
                    file.modified_at_ms,
                    timestamp,
                    cat,
                    is_midi(&file.name)
                ])?;
                if previous.contains_key(&file.path) {
                    tx.execute(
                        "DELETE FROM analysis WHERE id=(SELECT id FROM media WHERE path=?)",
                        [&file.path],
                    )?;
                    let k = &previous[&file.path];
                    let changed = file.size != k.size
                        || (file.modified_at_ms != k.time
                            && (!k.legacy_time || file.modified_at_ms / 1000 != k.time / 1000));
                    if changed {
                        tx.execute("DELETE FROM vectors WHERE model!='text' AND id=(SELECT id FROM media WHERE path=?)",
                            [&file.path])?;
                        tx.execute(
                            "DELETE FROM annotations WHERE id=(SELECT id FROM media WHERE path=?)",
                            [&file.path],
                        )?;
                    }
                }
                work.push(file);
            }
        }
        if partial == 0 && !roots.is_empty() {
            for (path, data) in &previous {
                if !data.removed
                    && !data.missing
                    && !seen.contains(path.as_str())
                    && roots.iter().any(|root| in_folder(path, root))
                    && matches!(Path::new(path).try_exists(), Ok(false))
                {
                    tx.execute("UPDATE media SET missing=1 WHERE path=?", [path])?;
                    p.missing += 1;
                }
            }
        }
        tx.commit()?;
    }
    // Largest files first (LPT): keeps the occasional 100 MB WAV from
    // becoming a straggler in the final chunk, while row ids stay in the
    // original scan order (assigned above).
    p.total = work.len();
    if p.total > threads * 4 {
        report(&p, true);
    }
    let mut last = Instant::now();
    // Chunks stay in scan order (size-sorted batches measured slower because
    // simultaneous large reads saturate the disk) and are sized at ~4 files
    // per worker to amortise the serial write transaction without long tails.
    for chunk in work.chunks((threads * 4).clamp(8, 128)) {
        if cancel.load(Ordering::Acquire) {
            p.canceled = true;
            break;
        }
        let prepared: Vec<_> = pool.install(|| {
            chunk
                .par_iter()
                .map(|&file| {
                    if cancel.load(Ordering::Relaxed) {
                        return None;
                    }
                    let analyzed = std::panic::catch_unwind(|| extract(file))
                        .unwrap_or_else(|_| Err(anyhow::anyhow!("解码失败")));
                    Some((file, analyzed))
                })
                .collect()
        });
        let tx = db.transaction()?;
        {
            let mut update=tx.prepare("UPDATE media SET duration=?1,rate=?2,channels=?3,bitrate=?4,
                bpm=CASE WHEN custom&2=2 THEN bpm ELSE ?5 END,key=CASE WHEN custom&4=4 THEN key ELSE ?6 END,
                hash=?7,broken=?8 WHERE path=?9 AND modified=?10 AND size=?11 RETURNING id")?;
            let mut write = tx.prepare(
                "INSERT OR REPLACE INTO analysis(id,wave,features,details) VALUES(?,?,?,?)",
            )?;
            let mut write_desc =
                tx.prepare("INSERT OR REPLACE INTO descriptors(id,data) VALUES(?,?)")?;
            let mut delete_desc = tx.prepare("DELETE FROM descriptors WHERE id=?")?;
            for (file, result) in prepared.into_iter().flatten() {
                let a = result.unwrap_or_else(|e| Analysis {
                    broken: true,
                    meta: e.to_string(),
                    ..Default::default()
                });
                if a.broken {
                    p.damaged += 1;
                }
                let mut ids = update.query(params![
                    a.duration,
                    a.rate,
                    a.channels,
                    a.bitrate,
                    a.bpm,
                    a.key,
                    a.hash,
                    a.broken,
                    file.path,
                    file.modified_at_ms,
                    file.size
                ])?;
                if let Some(r) = ids.next()? {
                    let id: i64 = r.get(0)?;
                    write.execute(params![id, a.wave, a.features, a.meta])?;
                    // MIDI files carry no audio descriptor; drop any stale row.
                    if a.desc.is_empty() {
                        delete_desc.execute([id])?;
                    } else {
                        write_desc.execute(params![id, a.desc])?;
                    }
                }
                p.done += 1;
            }
        }
        tx.commit()?;
        let refresh = last.elapsed() > Duration::from_millis(850);
        report(&p, refresh);
        if refresh {
            last = Instant::now();
        }
    }
    p.canceled |= cancel.load(Ordering::Relaxed);
    if !p.canceled {
        // Local listening layer: fill unclassified rows and derive auto tags
        // from the freshly analysed features. Deterministic and offline.
        crate::understanding::run(&db, prefs)?;
    }
    Ok(p)
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::{Edit, Operation, Store};
    #[test]
    fn targeted_watch_updates_preserve_roots_and_edits() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path().join("media");
        std::fs::create_dir(&root)?;
        let path = dir.path().join("data.db");
        let mut s = Store::open(&path)?;
        let prefs = Preferences::default();
        let stop = AtomicBool::new(false);
        let one = |p: &Path| watch_changes(&path, &[p.to_owned()], &prefs, &stop, |_, _| {});
        import(
            &path,
            std::slice::from_ref(&root),
            &prefs,
            false,
            &stop,
            |_, _| {},
        )?;
        let nested = root.join("kit");
        std::fs::create_dir(&nested)?;
        let probe = nested.join("noise.wav");
        let c = crate::audio::Clip::probe(crate::fixture::Lcg(201));
        c.save(&probe)?;
        assert_eq!(one(&nested)?.added, 1);
        s.refresh()?;
        assert_eq!(s.index.info.roots.len(), 1);
        let id = s.index.all[0].id;
        s.apply(Operation::Edit(vec![id], Edit::Favorite(true)))?;
        assert_eq!(one(&probe)?.skipped, 1);
        std::fs::remove_file(&probe)?;
        assert_eq!(one(&probe)?.missing, 1);
        s.refresh()?;
        assert!(s.index.get(id).unwrap().missing);
        c.trim(0., 0.5)?.save(&probe)?;
        assert_eq!(one(&probe)?.updated, 1);
        s.refresh()?;
        let row = s.index.get(id).unwrap();
        assert!(!row.missing && row.favorite && (row.duration - 0.5).abs() < 0.001);
        Ok(())
    }
    #[test]
    fn incremental() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path().join("samples");
        std::fs::create_dir(&root)?;
        let db_file = dir.path().join("library.db");
        let mut db = Store::open(&db_file)?;
        let midi = crate::midi::encode(100., &[(0., 0.25, 37, 96, 9)], 2.)?;
        let probe = root.join("Snare_100.mid");
        std::fs::write(&probe, &midi)?;
        std::fs::write(root.join("kick_126.midi"), &midi)?;
        std::fs::write(root.join("broken.wav"), b"not a wave file")?;
        let run = || {
            import(
                &db_file,
                std::slice::from_ref(&root),
                &Preferences::default(),
                false,
                &AtomicBool::new(false),
                |_, _| {},
            )
        };
        let p = run()?;
        assert_eq!(p.added, 3);
        assert_eq!(p.damaged, 1);
        db.refresh()?;
        assert_eq!(db.index.info.duplicates.len(), 2);
        assert_eq!(db.index.info.midi, 2);
        let r = db
            .index
            .all
            .iter()
            .find(|s| s.path == probe.to_string_lossy())
            .unwrap()
            .clone();
        db.apply(Operation::Edit(vec![r.id], Edit::Favorite(true)))?;
        let p = run()?;
        assert_eq!(p.skipped, 2);
        assert_eq!(p.updated, 1);
        std::fs::write(&probe, crate::midi::encode(95., &[], 1.)?)?;
        let p = run()?;
        assert_eq!(p.updated, 2);
        db.refresh()?;
        assert!(db.index.get(r.id).unwrap().favorite);
        std::fs::remove_file(&probe)?;
        assert_eq!(run()?.missing, 1);
        std::fs::rename(&root, dir.path().join("offline"))?;
        assert_eq!(run()?.unavailable, 1);
        db.refresh()?;
        assert_eq!(db.index.all.len(), 3);
        assert_eq!(db.index.info.missing, 1);
        Ok(())
    }
}

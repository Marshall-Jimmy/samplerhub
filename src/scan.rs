use rayon::prelude::*;
use serde::Serialize;
use std::fs;
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
// (Arc/Mutex used for batched sink serialization)
use std::time::{Instant, UNIX_EPOCH};

#[derive(Serialize, Clone)]
pub struct ScanFile {
    pub path: String,
    pub name: String,
    pub size: u64,
    #[serde(rename = "modifiedAtMs")]
    pub modified_at_ms: u64,
    pub hash: String,
}

pub fn normalize_root(input: &str) -> Result<String, String> {
    let abs =
        std::path::absolute(Path::new(input)).map_err(|e| format!("cannot resolve root: {e}"))?;
    let mut s = abs.to_string_lossy().to_string();
    // Strip Windows verbatim prefix if the OS returned one.
    if let Some(rest) = s.strip_prefix(r"\\?\")
        && rest.len() >= 2
        && rest.as_bytes()[1] == b':'
    {
        s = rest.to_string();
    }
    // Mirror Node's path.resolve: no trailing separator (except a drive/fs root).
    while s.len() > 3 && (s.ends_with('\\') || s.ends_with('/')) {
        s.pop();
    }
    Ok(s)
}

fn ext_matches(name: &str, exts: &[String]) -> bool {
    match name.rfind('.') {
        Some(idx) => {
            let ext = name[idx + 1..].to_ascii_lowercase();
            exts.contains(&ext)
        }
        None => false,
    }
}

fn is_system_dir(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower == "$recycle.bin" || lower == "system volume information" || lower == "recovery"
}

/// Reads one directory. Uses DirEntry::metadata() so Windows reuses the file
/// attributes already returned by FindNextFile (no extra stat syscall per file).
fn walk_dir(dir: &Path, exts: &[String]) -> (Vec<ScanFile>, Vec<PathBuf>, bool) {
    let entries = match fs::read_dir(dir) {
        Ok(e) => e,
        Err(_) => return (Vec::new(), Vec::new(), true),
    };
    let mut files = Vec::new();
    let mut dirs = Vec::new();
    let mut partial = false;
    for result in entries {
        let entry = match result {
            Ok(e) => e,
            Err(_) => {
                partial = true;
                continue;
            }
        };
        let name_os = entry.file_name();
        let name = name_os.to_string_lossy();
        if name.starts_with('.') || is_system_dir(&name) {
            continue;
        }
        let file_type = match entry.file_type() {
            Ok(t) => t,
            Err(_) => {
                partial = true;
                continue;
            }
        };
        if file_type.is_symlink() {
            // Do not follow directory symlinks: avoids reparse-point cycles on Windows.
            continue;
        }
        if file_type.is_dir() {
            dirs.push(entry.path());
        } else if file_type.is_file() && ext_matches(&name, exts) {
            if let Some(f) = make_scan_file(entry.path(), &name, &entry) {
                files.push(f);
            } else {
                partial = true;
            }
        }
    }
    (files, dirs, partial)
}

fn make_scan_file(path_buf: PathBuf, name: &str, entry: &fs::DirEntry) -> Option<ScanFile> {
    let meta = entry.metadata().ok()?;
    if !meta.is_file() {
        return None;
    }
    build_from_meta(path_buf.to_string_lossy().to_string(), name, &meta)
}

/// Millisecond modification time matching `build_from_meta`'s fingerprint input.
pub(crate) fn modified_ms(meta: &fs::Metadata) -> Option<(u64, f64)> {
    let modified = meta.modified().ok()?;
    let dur = modified.duration_since(UNIX_EPOCH).ok()?;
    let f = dur.as_secs() as f64 * 1000.0 + dur.subsec_nanos() as f64 / 1_000_000.0;
    Some((f.trunc() as u64, f))
}

fn build_from_meta(path: String, name: &str, meta: &fs::Metadata) -> Option<ScanFile> {
    let size = meta.len();
    let (modified_at_ms, mtime_ms_f) = modified_ms(meta)?;
    // Matches scanFileSystem.ts computeFileFingerprint:
    // md5(`${filePath}:${fileSize}:${mtimeMs}`).
    let payload = format!("{}:{}:{}", path, size, mtime_ms_f);
    let hash = format!("{:x}", md5::compute(payload.as_bytes()));
    Some(ScanFile {
        path,
        name: name.to_string(),
        size,
        modified_at_ms,
        hash,
    })
}

pub fn file_info(path: &Path) -> Option<ScanFile> {
    let path = std::path::absolute(path).ok()?;
    let meta = path.metadata().ok()?;
    if !meta.is_file() {
        return None;
    }
    build_from_meta(
        path.to_str()?.to_owned(),
        path.file_name()?.to_str()?,
        &meta,
    )
}
fn parse_exts(exts_csv: &str) -> Vec<String> {
    exts_csv
        .split(',')
        .map(|s| s.trim().trim_start_matches('.').to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .collect()
}

/// Parallel breadth-first traversal over one or more roots. Directory levels are
/// walked with rayon's work-stealing pool so multi-thousand-directory trees saturate
/// CPU cores instead of doing readdir serially.
pub fn scan_multi(roots: &[String], exts_csv: &str) -> Result<(Vec<ScanFile>, u64, u64), String> {
    let out: Arc<Mutex<Vec<ScanFile>>> = Arc::new(Mutex::new(Vec::new()));
    let out2 = Arc::clone(&out);
    let (count, failed_dirs) = run_parallel(
        roots,
        exts_csv,
        5000,
        move |batch| {
            out2.lock().unwrap().extend(batch);
        },
        true,
    )?;
    let files = Arc::try_unwrap(out)
        .map_err(|_| "internal scan buffer shared".to_string())?
        .into_inner()
        .map_err(|_| "scan buffer poisoned".to_string())?;
    Ok((files, count, failed_dirs))
}

/// Runs a parallel BFS scan; `emit` receives batches of scanned files. Root
/// directories that exist and are readable are always scanned; when
/// `fail_on_root_error` is set an unreadable/missing root returns Err immediately.
pub fn run_parallel<F>(
    roots: &[String],
    exts_csv: &str,
    batch_size: usize,
    mut emit: F,
    fail_on_root_error: bool,
) -> Result<(u64, u64), String>
where
    F: FnMut(Vec<ScanFile>) + Send,
{
    let exts = Arc::new(parse_exts(exts_csv));
    let mut level: Vec<PathBuf> = Vec::new();
    let mut root_failed = 0u64;
    for r in roots {
        let norm = normalize_root(r)?;
        match fs::metadata(&norm) {
            Ok(m) if m.is_dir() => level.push(PathBuf::from(norm)),
            _ => {
                if fail_on_root_error {
                    return Err(format!("cannot read root directory: {}", r));
                }
                root_failed += 1;
            }
        }
    }

    let emit_mutex = Mutex::new(&mut emit);
    let total_found = AtomicU64::new(0);
    let failed_dirs = AtomicU64::new(root_failed);
    let bs = batch_size.max(1);

    while !level.is_empty() {
        let results: Vec<(Vec<ScanFile>, Vec<PathBuf>)> = level
            .par_iter()
            .with_min_len(8)
            .map(|dir| {
                let (files, dirs, failed) = walk_dir(dir, &exts);
                if failed {
                    failed_dirs.fetch_add(1, Ordering::Relaxed);
                }
                (files, dirs)
            })
            .collect();

        let mut next_level: Vec<PathBuf> = Vec::new();
        let mut out_batch: Vec<ScanFile> = Vec::with_capacity(bs);
        for (files, dirs) in results {
            next_level.extend(dirs);
            if files.is_empty() {
                continue;
            }
            for f in files {
                out_batch.push(f);
                if out_batch.len() >= bs {
                    let ready = std::mem::replace(&mut out_batch, Vec::with_capacity(bs));
                    total_found.fetch_add(ready.len() as u64, Ordering::Relaxed);
                    let mut g = emit_mutex.lock().unwrap();
                    (*g)(ready);
                }
            }
        }
        if !out_batch.is_empty() {
            total_found.fetch_add(out_batch.len() as u64, Ordering::Relaxed);
            let mut g = emit_mutex.lock().unwrap();
            (*g)(out_batch);
        }
        level = next_level;
    }

    Ok((
        total_found.load(Ordering::Relaxed),
        failed_dirs.load(Ordering::Relaxed),
    ))
}

pub fn run_scan_stream(
    roots: &[String],
    exts_csv: &str,
    batch_size: usize,
    out: Arc<Mutex<BufWriter<std::io::Stdout>>>,
) -> Result<(), String> {
    let started = Instant::now();
    let (count, failed_dirs) = run_parallel(
        roots,
        exts_csv,
        batch_size,
        |batch: Vec<ScanFile>| {
            let line = serde_json::json!({ "type": "batch", "files": batch });
            if let Ok(s) = serde_json::to_string(&line) {
                let mut w = out.lock().unwrap();
                let _ = writeln!(w, "{}", s);
                let _ = w.flush();
            }
        },
        false,
    )?;
    let done = serde_json::json!({
        "type": "done",
        "count": count,
        "failedDirs": failed_dirs,
        "elapsedMs": started.elapsed().as_secs_f64() * 1000.0,
    });
    let mut w = out.lock().unwrap();
    writeln!(
        w,
        "{}",
        serde_json::to_string(&done).map_err(|e| e.to_string())?
    )
    .map_err(|e| e.to_string())?;
    w.flush().map_err(|e| e.to_string())?;
    Ok(())
}

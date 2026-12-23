use rayon::prelude::*;
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

#[derive(Serialize, Clone)]
pub struct ScanFile {
    pub path: String,
    pub name: String,
    pub size: u64,
    #[serde(rename = "modifiedAtMs")]
    pub modified_at_ms: u64,
    pub hash: String,
}

fn normalize_root(input: &str) -> Result<String, String> {
    let abs = std::path::absolute(Path::new(input)).map_err(|e| format!("cannot resolve root: {e}"))?;
    let mut s = abs.to_string_lossy().to_string();
    // Strip Windows verbatim prefix if the OS returned one.
    if let Some(rest) = s.strip_prefix(r"\\?\") {
        if rest.len() >= 2 && rest.as_bytes()[1] == b':' {
            s = rest.to_string();
        }
    }
    // Mirror Node's path.resolve: no trailing separator (except a drive/fs root).
    while s.len() > 3 && (s.ends_with('\\') || s.ends_with('/')) {
        s.pop();
    }
    Ok(s)
}

fn is_supported(name: &str, exts: &[String]) -> bool {
    match name.rfind('.') {
        Some(idx) => {
            let ext = name[idx + 1..].to_ascii_lowercase();
            exts.iter().any(|e| *e == ext)
        }
        None => false,
    }
}

#[derive(Clone)]
struct Candidate {
    path: String,
    name: String,
}

fn collect(root: &str, exts: &[String]) -> Result<Vec<Candidate>, String> {
    let mut out = Vec::new();
    let mut stack: Vec<PathBuf> = vec![PathBuf::from(root)];
    while let Some(dir) = stack.pop() {
        let entries = match fs::read_dir(&dir) {
            Ok(e) => e,
            Err(_) if dir == Path::new(root) => {
                return Err(format!("cannot read root directory: {}", root));
            }
            Err(_) => continue,
        };
        for entry in entries.flatten() {
            let name = entry.file_name();
            let name = name.to_string_lossy();
            // Match the JS scanner: hidden entries are skipped.
            if name.starts_with('.') {
                continue;
            }
            let file_type = match entry.file_type() {
                Ok(t) => t,
                Err(_) => continue,
            };
            if file_type.is_dir() {
                stack.push(entry.path());
            } else if file_type.is_file() && is_supported(&name, exts) {
                let path = entry.path().to_string_lossy().to_string();
                out.push(Candidate { path, name: name.to_string() });
            }
        }
    }
    Ok(out)
}

fn fingerprint(path: &str, size: u64, mtime_ms: f64) -> String {
    // Matches scanFileSystem.ts computeFileFingerprint:
    // md5(`${filePath}:${fileSize}:${mtimeMs}`) with JS shortest float formatting.
    let payload = format!("{}:{}:{}", path, size, mtime_ms);
    format!("{:x}", md5::compute(payload.as_bytes()))
}

pub fn scan(root: &str, exts_csv: &str) -> Result<Vec<ScanFile>, String> {
    let root = normalize_root(root)?;
    let exts: Vec<String> = exts_csv
        .split(',')
        .map(|s| s.trim().trim_start_matches('.').to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .collect();
    let candidates = collect(&root, &exts)?;

    let files: Vec<Option<ScanFile>> = candidates
        .into_par_iter()
        .map(|c| {
            let meta = fs::metadata(&c.path).ok()?;
            if !meta.is_file() {
                return None;
            }
            let size = meta.len();
            let modified = meta.modified().ok()?;
            let dur = modified.duration_since(UNIX_EPOCH).ok()?;
            let mtime_ms_f = dur.as_secs() as f64 * 1000.0 + dur.subsec_nanos() as f64 / 1_000_000.0;
            let modified_at_ms = mtime_ms_f.trunc() as u64;
            let hash = fingerprint(&c.path, size, mtime_ms_f);
            Some(ScanFile {
                path: c.path,
                name: c.name,
                size,
                modified_at_ms,
                hash,
            })
        })
        .collect();

    Ok(files.into_iter().flatten().collect())
}

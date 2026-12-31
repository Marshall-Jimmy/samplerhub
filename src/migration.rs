//! Non-destructive v1 library import. The source connection is read-only throughout.
use crate::{
    library::Filter,
    store::{Store, bytes, now},
};
use anyhow::{Context, Result, ensure};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use rusqlite::{
    Connection, OpenFlags, OptionalExtension, Row, params,
    types::{FromSql, ValueRef},
};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    time::Duration,
};

fn source(path: &Path) -> Result<Connection> {
    ensure!(path.is_file(), "未找到曲库文件");
    let db = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    db.busy_timeout(Duration::from_secs(3))?;
    db.execute_batch("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; BEGIN;")?;
    let ok: String = db.query_row("PRAGMA quick_check(1)", [], |r| r.get(0))?;
    ensure!(ok == "ok", "曲库完整性检查失败");
    Ok(db)
}
fn table(db: &Connection, name: &str) -> Result<bool> {
    Ok(db.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?1)",
        [name],
        |r| r.get(0),
    )?)
}
fn get<T: FromSql + Default>(r: &Row<'_>, name: &str) -> T {
    r.get(name).unwrap_or_default()
}
fn date(v: i64) -> i64 {
    if v > 0 && v < 100_000_000_000 {
        v * 1000
    } else {
        v
    }
}
fn vector(r: &Row<'_>, name: &str) -> Vec<u8> {
    let out = match r.get_ref(name) {
        Ok(ValueRef::Blob(v)) if v.len() <= 2_000_000 => v.to_vec(),
        Ok(ValueRef::Text(v)) if v.len() <= 4_000_000 => {
            if v.starts_with(b"[") {
                bytes(&serde_json::from_slice::<Vec<f32>>(v).unwrap_or_default())
            } else {
                STANDARD.decode(v).unwrap_or_default()
            }
        }
        _ => vec![],
    };
    if out.len() % 4 == 0 && out.len() <= 2_000_000 {
        out
    } else {
        vec![]
    }
}
fn labels(raw: &str) -> Vec<String> {
    serde_json::from_str::<Vec<String>>(raw).unwrap_or_else(|_| {
        raw.split([',', ';', '、', '，', '|'])
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .collect()
    })
}
/// v1 writes float32 cache files next to samplerhub.db. Restrict reads
/// to a real sibling directory and numeric record IDs.
fn sidecar(root: Option<&Path>, id: i64, ext: &str) -> Vec<u8> {
    let Some(dir) = root else { return vec![] };
    let file = dir.join(format!("{id}.{ext}"));
    let Ok(meta) = file.symlink_metadata() else {
        return vec![];
    };
    let bytes = meta.len();
    if !meta.is_file()
        || bytes == 0
        || bytes > 2_000_000
        || bytes % 4 != 0
        || (ext == "peak" && bytes % 8 != 0)
    {
        return vec![];
    }
    use std::io::Read;
    let mut data = Vec::with_capacity(bytes as usize);
    if std::fs::File::open(file)
        .and_then(|f| f.take(bytes + 1).read_to_end(&mut data))
        .is_err()
        || data.len() != bytes as usize
        || data
            .as_chunks::<4>()
            .0
            .iter()
            .any(|x| !f32::from_le_bytes(*x).is_finite())
    {
        return vec![];
    }
    data
}
#[derive(Debug, Default, Clone, serde::Serialize, serde::Deserialize)]
#[serde(default)]
pub struct Cues {
    pub events: Vec<Event>,
    pub game: Option<GameAnalysis>,
}
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct Event {
    pub name: String,
    pub label: String,
    pub start: f32,
    pub end: f32,
    pub score: f32,
}
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct GameAnalysis {
    pub loudness: Option<f32>,
    pub bits: Option<u16>,
    pub dc: Option<f32>,
    pub looped: bool,
    pub loop_start: Option<i64>,
    pub loop_end: Option<i64>,
    pub leading: Option<f32>,
    pub trailing: Option<f32>,
    pub mono: bool,
    pub resample: bool,
}
fn annotations(old: &Connection) -> Result<HashMap<i64, Cues>> {
    let mut all = HashMap::<i64, Cues>::new();
    if table(old, "audio_segments")? {
        let mut q = old.prepare("SELECT * FROM audio_segments ORDER BY sample_id,start_time")?;
        let mut rows = q.query([])?;
        while let Some(r) = rows.next()? {
            let start = get::<f32>(r, "start_time");
            let end = get::<f32>(r, "end_time");
            if !(start.is_finite() && end.is_finite() && start >= 0. && end > start) {
                continue;
            }
            let label = get::<String>(r, "label");
            let display = get::<String>(r, "display_label");
            all.entry(r.get("sample_id")?)
                .or_default()
                .events
                .push(Event {
                    name: if display.trim().is_empty() {
                        label.clone()
                    } else {
                        display
                    },
                    label,
                    start,
                    end,
                    score: get::<f32>(r, "peak_prob").clamp(0., 1.),
                });
        }
    }
    if table(old, "game_metadata")? {
        let mut q = old.prepare("SELECT * FROM game_metadata")?;
        let mut rows = q.query([])?;
        while let Some(r) = rows.next()? {
            all.entry(r.get("sample_id")?).or_default().game = Some(GameAnalysis {
                loudness: get(r, "lufs_integrated"),
                bits: get(r, "bit_depth"),
                dc: get(r, "dc_offset"),
                looped: get(r, "is_loop"),
                loop_start: get(r, "loop_begin_sample"),
                loop_end: get(r, "loop_end_sample"),
                leading: get(r, "leading_silence_sec"),
                trailing: get(r, "trailing_silence_sec"),
                mono: get(r, "suggest_mono"),
                resample: get(r, "suggest_resample"),
            });
        }
    }
    Ok(all)
}
fn load_ucs(old: &Connection, tags: &mut HashMap<i64, Vec<String>>) -> Result<()> {
    if !table(old, "sample_ucs_tags")?
        || !table(old, "ucs_categories")?
        || !table(old, "ucs_subcategories")?
    {
        return Ok(());
    }
    let mut s = old.prepare(
        "SELECT st.sample_id, COALESCE(s.code,c.cat_code)
        FROM sample_ucs_tags st LEFT JOIN ucs_categories c ON c.id=st.ucs_cat_id
        LEFT JOIN ucs_subcategories s ON s.id=st.ucs_sub_id",
    )?;
    let mut rows = s.query([])?;
    while let Some(r) = rows.next()? {
        if let Some(code) = r.get::<_, Option<String>>(1)?
            && !code.is_empty()
            && code.len() <= 100
            && code.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
        {
            tags.entry(r.get(0)?)
                .or_default()
                .push(format!("UCS:{code}"));
        }
    }
    Ok(())
}
fn old_rules(old: &Connection) -> Result<Vec<crate::catalog::Rule>> {
    use crate::catalog::{Classifier, Rule};
    let mut out = vec![];
    if table(old, "classification_rules")? {
        let mut s =
            old.prepare("SELECT * FROM classification_rules ORDER BY priority DESC,id LIMIT 512")?;
        let mut rows = s.query([])?;
        while let Some(r) = rows.next()? {
            let mode: String = get(r, "rule_type");
            let pattern: String = get(r, "pattern");
            if pattern.is_empty()
                || pattern.len() > 4096
                || !matches!(mode.as_str(), "regex" | "folder" | "keyword")
            {
                continue;
            }
            let rule = Rule {
                pattern,
                keywords: mode != "regex",
                category: get(r, "target_category_id"),
                directory: mode == "folder",
                enabled: get(r, "is_active"),
            };
            if !out.contains(&rule) && Classifier::compile(std::slice::from_ref(&rule)).is_ok() {
                out.push(rule)
            }
        }
    }
    Ok(out)
}
fn legacy_filter(text: String, raw: &str, names: &HashMap<i64, String>) -> Filter {
    use crate::library::Sort;
    let v: serde_json::Value = serde_json::from_str(raw).unwrap_or_default();
    let ids = |key: &str| {
        v[key]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|n| {
                n.as_i64()
                    .or_else(|| n.as_str().and_then(|s| s.parse().ok()))
            })
            .filter(|id| *id > 0)
            .collect::<Vec<_>>()
    };
    let sort = match v["sortField"].as_str().unwrap_or("") {
        "fileName" => Sort::Name,
        "duration" => Sort::Duration,
        "key" => Sort::Key,
        "bpm" => Sort::Bpm,
        "sampleRate" => Sort::Rate,
        "fileSize" => Sort::Size,
        "isFavorite" => Sort::Favorite,
        "createdAt" => Sort::Created,
        _ => Sort::Plays,
    };
    let favorite = v["isFavorite"].as_bool();
    let broken = v["isCorrupted"].as_bool();
    Filter {
        text: if text.trim().is_empty() {
            v["query"].as_str().unwrap_or_default().into()
        } else {
            text
        },
        bpm_min: v["bpmMin"].as_u64().unwrap_or_default().min(999) as u16,
        bpm_max: v["bpmMax"].as_u64().unwrap_or_default().min(999) as u16,
        key: v["key"].as_str().unwrap_or_default().into(),
        category: match v["categoryId"].as_i64().unwrap_or_default() {
            19 => 106,
            n => n,
        },
        categories: ids("categoryIds")
            .into_iter()
            .map(|i| if i == 19 { 106 } else { i })
            .collect(),
        tags_any: ids("tagIds")
            .iter()
            .filter_map(|id| names.get(id).cloned())
            .collect(),
        duration_min: v["durationMin"].as_f64().unwrap_or_default() as f32,
        duration_max: v["durationMax"].as_f64().unwrap_or_default() as f32,
        favorite: favorite == Some(true),
        exclude_favorites: favorite == Some(false),
        broken: broken == Some(true),
        exclude_broken: broken == Some(false),
        rate: v["sampleRate"].as_u64().unwrap_or_default() as u32,
        channels: v["channels"].as_u64().unwrap_or_default() as u16,
        midi: match v["fileType"].as_str() {
            Some("audio") => Some(false),
            Some("midi") => Some(true),
            _ => None,
        },
        folder: v["folderPath"].as_str().unwrap_or_default().to_string(),
        sort,
        desc: match v["sortDirection"].as_str() {
            Some("asc") => false,
            Some("desc") => true,
            _ => sort != Sort::Name,
        },
        ..Default::default()
    }
}
#[derive(Default, Debug)]
pub struct Migration {
    pub added: usize,
    pub existing: usize,
    pub lists: usize,
    pub roots: usize,
    pub embeddings: usize,
    pub waveforms: usize,
    pub segments: usize,
    pub rules: Vec<crate::catalog::Rule>,
}
impl Store {
    pub fn annotations(&self, id: i64) -> Result<Cues> {
        let raw: Option<String> = self
            .db
            .query_row("SELECT data FROM annotations WHERE id=?", [id], |r| {
                r.get(0)
            })
            .optional()?;
        Ok(raw
            .map(|s| serde_json::from_str(&s))
            .transpose()?
            .unwrap_or_default())
    }
    pub fn migrate_legacy(&mut self, path: &Path) -> Result<Migration> {
        let old = source(path)?;
        ensure!(
            table(&old, "samples")?,
            "请选择原版 samplerhub.db，原生版备份请从设置恢复"
        );
        let mut out = Migration {
            rules: old_rules(&old)?,
            ..Default::default()
        };
        let location = path.canonicalize()?;
        let source_key = blake3::hash(location.as_os_str().as_encoded_bytes())
            .to_hex()
            .to_string();
        let cache = location
            .parent()
            .map(|dir| dir.join("waveforms"))
            .filter(|p| p.symlink_metadata().is_ok_and(|m| m.is_dir()));
        let mut notes_by_id = annotations(&old)?;
        let mut names = HashMap::new();
        let mut tags: HashMap<i64, Vec<String>> = HashMap::new();
        let mut ids = HashMap::new();
        load_ucs(&old, &mut tags)?;
        let tx = self.db.transaction()?;
        if table(&old, "tags")? {
            let mut q = old.prepare("SELECT * FROM tags")?;
            let mut rows = q.query([])?;
            while let Some(r) = rows.next()? {
                names.insert(r.get::<_, i64>("id")?, r.get::<_, String>("name")?);
                let color: String = get(r, "color");
                let color =
                    u32::from_str_radix(color.trim_start_matches('#'), 16).unwrap_or(0x007aff);
                tx.execute(
                    "INSERT OR IGNORE INTO labels VALUES(?,?)",
                    params![r.get::<_, String>("name")?, color],
                )?;
            }
            if table(&old, "sample_tags")? {
                let mut q = old.prepare(
                    "SELECT s.sample_id,t.name FROM sample_tags s JOIN tags t ON t.id=s.tag_id",
                )?;
                let mut rows = q.query([])?;
                while let Some(r) = rows.next()? {
                    tags.entry(r.get(0)?).or_default().push(r.get(1)?);
                }
            }
        }
        {
            let mut q = old.prepare("SELECT * FROM samples ORDER BY id")?;
            let mut rows = q.query([])?;
            let mut put=tx.prepare("INSERT INTO media(path,name,size,modified,created,duration,rate,channels,bitrate,bpm,key,category,
                tags,favorite,plays,played,midi,broken,rating,notes,custom) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")?;
            let mut lookup = tx.prepare("SELECT id FROM media WHERE path=?")?;
            let mut data = tx.prepare(
                "INSERT INTO analysis(id,wave,peaks,features,details) VALUES(?,?,?,?,?)",
            )?;
            let mut embedding =
                tx.prepare("INSERT OR IGNORE INTO vectors(id,model,data) VALUES(?,?,?)")?;
            while let Some(r) = rows.next()? {
                let original: i64 = r.get("id")?;
                let path: String = r.get("file_path")?;
                ensure!(!path.trim().is_empty(), "旧曲库存在空文件路径");
                if let Some(existing) = lookup
                    .query_row([&path], |r| r.get::<_, i64>(0))
                    .optional()?
                {
                    ids.insert(original, existing);
                    out.existing += 1;
                    continue;
                }
                let name = r.get::<_, String>("file_name")?;
                let filetype = get::<String>(r, "file_type");
                let midi = filetype.eq_ignore_ascii_case("midi")
                    || matches!(
                        name.to_ascii_lowercase().rsplit('.').next(),
                        Some("mid" | "midi")
                    );
                let mut terms = labels(&get::<String>(r, "tags"));
                terms.extend(tags.remove(&original).unwrap_or_default());
                terms.sort_unstable();
                terms.dedup();
                let category = match get::<i64>(r, "category_id") {
                    0 | 19 => 106,
                    c => c,
                };
                let raw_time: i64 = get(r, "modified_at");
                let modified = date(raw_time);
                let bpm = get::<f32>(r, "bpm");
                let key = get::<String>(r, "key");
                let custom = i64::from(
                    r.get::<_, bool>("category_locked")
                        .unwrap_or(category != 106),
                ) | (i64::from(bpm > 0.) << 1)
                    | (i64::from(!key.is_empty()) << 2)
                    | (i64::from(modified != raw_time) << 3);
                let created = date(get(r, "created_at"));
                let favorite = get::<bool>(r, "is_favorite");
                let notes = get::<String>(r, "notes");
                put.execute(params![
                    path,
                    name,
                    get::<i64>(r, "file_size").max(0),
                    modified,
                    created,
                    get::<f64>(r, "duration").max(0.),
                    get::<u32>(r, "sample_rate"),
                    get::<u16>(r, "channels"),
                    get::<u32>(r, "bit_rate"),
                    bpm,
                    key,
                    category,
                    terms.join(", "),
                    favorite,
                    get::<u32>(r, "play_count"),
                    date(get(r, "last_played_at")),
                    midi,
                    get::<bool>(r, "is_corrupted"),
                    get::<u8>(r, "rating").min(5),
                    notes,
                    custom
                ])?;
                let id = tx.last_insert_rowid();
                ids.insert(original, id);
                out.added += 1;
                if let Some(extra) = notes_by_id.remove(&original) {
                    out.segments += extra.events.len();
                    tx.prepare_cached("INSERT INTO annotations(id,data) VALUES(?,?)")?
                        .execute(params![id, serde_json::to_string(&extra)?])?;
                }
                let mut wave = sidecar(cache.as_deref(), original, "wf");
                let peaks = sidecar(cache.as_deref(), original, "peak");
                if wave.is_empty() {
                    wave = vector(r, "waveform_data");
                }
                if wave.is_empty() && !peaks.is_empty() {
                    let v = crate::store::floats(&peaks);
                    wave = bytes(
                        &v.as_chunks::<2>()
                            .0
                            .iter()
                            .map(|p| p[0].abs().max(p[1].abs()))
                            .collect::<Vec<_>>(),
                    );
                }
                out.waveforms += usize::from(!wave.is_empty());
                let features = vector(r, "feature_vector");
                let details = if midi {
                    serde_json::json!({"tracks":get::<i64>(r,"midi_track_count"),"note_count":get::<i64>(r,"midi_note_count"),
                    "meter":get::<String>(r,"midi_time_signature"),"instruments":get::<String>(r,"midi_instruments")}).to_string()
                } else {
                    String::new()
                };
                if !wave.is_empty() || !features.is_empty() || midi {
                    data.execute(params![id, wave, peaks, features, details])?;
                }
                for model in ["text", "clap"] {
                    let blob = vector(r, &format!("{model}_embedding"));
                    if !blob.is_empty() && blob.len() <= 65536 {
                        embedding.execute(params![id, model, blob])?;
                        out.embeddings += 1;
                    }
                }
            }
        }
        if table(&old, "watched_folders")? {
            let mut q = old.prepare("SELECT * FROM watched_folders")?;
            let mut rows = q.query([])?;
            while let Some(r) = rows.next()? {
                if r.get::<_, bool>("is_active").unwrap_or(true) {
                    out.roots += tx.execute(
                        "INSERT OR IGNORE INTO roots VALUES(?)",
                        [r.get::<_, String>("path")?],
                    )?;
                }
            }
        }
        for (tbl, smart) in [("playlists", false), ("smart_folders", true)] {
            if !table(&old, tbl)? {
                continue;
            }
            let mut q = old.prepare(&format!("SELECT * FROM {tbl} ORDER BY id"))?;
            let mut rows = q.query([])?;
            let members = !smart && table(&old, "playlist_items")?;
            while let Some(r) = rows.next()? {
                let name: String = r.get("name")?;
                let source_id: i64 = r.get("id")?;
                let rule = if smart {
                    Some(serde_json::to_string(&legacy_filter(
                        get(r, "query"),
                        &get::<String>(r, "filters"),
                        &names,
                    ))?)
                } else {
                    None
                };
                let dest = tx
                    .query_row(
                        "SELECT dest FROM imported_lists WHERE source=? AND kind=? AND original=?",
                        params![source_key, tbl, source_id],
                        |r| r.get::<_, i64>(0),
                    )
                    .optional()?;
                let dest = match dest {
                    Some(n) => n,
                    None => {
                        let mut unique = name.clone();
                        let mut n = 2;
                        while tx.query_row(
                            "SELECT EXISTS(SELECT 1 FROM lists WHERE name=?)",
                            [&unique],
                            |r| r.get::<_, bool>(0),
                        )? {
                            unique = format!("{name} ({n})");
                            n += 1;
                        }
                        tx.execute(
                            "INSERT INTO lists(name,rule) VALUES(?,?)",
                            params![unique, rule],
                        )?;
                        let dest = tx.last_insert_rowid();
                        tx.execute(
                            "INSERT INTO imported_lists(source,kind,original,dest) VALUES(?,?,?,?)",
                            params![source_key, tbl, source_id, dest],
                        )?;
                        out.lists += 1;
                        dest
                    }
                };
                if members {
                    let mut q=old.prepare("SELECT sample_id FROM playlist_items WHERE playlist_id=? ORDER BY sort_order")?;
                    let mut rows = q.query([source_id])?;
                    while let Some(r) = rows.next()? {
                        let old_id: i64 = r.get(0)?;
                        if let Some(&id) = ids.get(&old_id) {
                            tx.prepare_cached("INSERT OR IGNORE INTO members(list,media,pos) SELECT ?1,?2,COALESCE(max(pos)+1,0) FROM members WHERE list=?1")?.execute(params![dest,id])?;
                        }
                    }
                }
            }
        }
        tx.commit()?;
        self.refresh()?;
        Ok(out)
    }
    pub fn backup_folder(&self) -> Result<PathBuf> {
        let dir = self
            .path
            .parent()
            .context("无效的曲库目录")?
            .join("backups");
        std::fs::create_dir_all(&dir)?;
        Ok(dir)
    }
    pub fn automatic_backup(&self, count: usize) -> Result<Option<PathBuf>> {
        let dir = self.backup_folder()?;
        let mut files: Vec<(i64, PathBuf)> = std::fs::read_dir(&dir)?
            .flatten()
            .filter_map(|f| {
                let name = f.file_name().to_str()?.to_string();
                let stamp = name
                    .strip_prefix("auto-")?
                    .strip_suffix(".db")?
                    .parse::<i64>()
                    .ok()?;
                (f.file_type().ok()?.is_file() && stamp > 0).then_some((stamp, f.path()))
            })
            .collect();
        files.sort_unstable_by_key(|(t, _)| *t);
        let time = now();
        if files.last().is_some_and(|(t, _)| time - t < 86400000) {
            return Ok(None);
        }
        let path = dir.join(format!("auto-{time}.db"));
        self.backup(&path)?;
        let prune = (files.len() + 1).saturating_sub(count.clamp(1, 30));
        for (_, old) in files.into_iter().take(prune) {
            std::fs::remove_file(old)?;
        }
        Ok(Some(path))
    }
    pub fn restore(&mut self, path: &Path) -> Result<PathBuf> {
        ensure!(
            std::fs::canonicalize(path)? != std::fs::canonicalize(&self.path)?,
            "不能将当前曲库作为恢复来源"
        );
        let src = source(path)?;
        let id: i64 = src.query_row("PRAGMA application_id", [], |r| r.get(0))?;
        let version: i64 = src.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        ensure!(
            id == crate::store::APPLICATION_ID
                && version == crate::store::VERSION
                && table(&src, "media")?,
            "不是支持的 SamplerHub 原生备份"
        );
        ensure!(
            src.prepare("PRAGMA foreign_key_check")?
                .query([])?
                .next()?
                .is_none(),
            "备份存在失效引用"
        );
        let _ = Self::read_index(&src)?;
        let _: crate::prefs::Preferences = crate::store::load(&src, "preferences")?;
        let snapshot = self
            .backup_folder()?
            .join(format!("pre-restore-{}.db", now()));
        self.backup(&snapshot)?;
        rusqlite::backup::Backup::new(&src, &mut self.db)?.run_to_completion(
            256,
            Duration::from_millis(5),
            None,
        )?;
        crate::store::schema(&self.db)?;
        self.refresh()?;
        Ok(snapshot)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn migrate_cached_audio_annotations_rules_and_duplicate_playlist_names() -> Result<()> {
        use crate::{audio::Clip, fixture::Lcg, import, prefs::Preferences, scan};
        let tmp = tempfile::tempdir()?;
        let root = tmp.path();
        let input = root.join("samplerhub.db");
        let output = root.join("new.db");
        let clip = root.join("Bead.wav");
        Clip::probe(Lcg(42)).save(&clip)?;
        let info = scan::file_info(&clip).unwrap();
        let cache = root.join("waveforms");
        std::fs::create_dir(&cache)?;
        let wave = bytes(&[0.02, 0.94, 0.45]);
        std::fs::write(cache.join("8.wf"), &wave)?;
        std::fs::write(cache.join("8.peak"), bytes(&[-0.6, 0.5]))?;
        std::fs::write(cache.join("9.peak"), bytes(&[-0.6, 0.5, -0.2, 0.9]))?;
        let db = Connection::open(&input)?;
        db.execute_batch("CREATE TABLE samples(id,file_path,file_name,modified_at,file_size,category_id,
                category_locked,bpm,key,is_favorite,channels,is_corrupted,clap_embedding);
            CREATE TABLE tags(id,name,color);INSERT INTO tags VALUES(1,'wood','#010203');
            CREATE TABLE sample_tags(sample_id,tag_id);INSERT INTO sample_tags VALUES(8,1);
            CREATE TABLE classification_rules(id,rule_type,pattern,priority,target_category_id,is_active);
            INSERT INTO classification_rules VALUES(1,'keyword','Drum.Kick|bd|hat|铜锣',20,1,1);
            CREATE TABLE audio_segments(sample_id,label,display_label,start_time,end_time,peak_prob);
            INSERT INTO audio_segments VALUES(8,'Click','瞬态',0.1,0.3,0.73),(8,'Bad','无效',1,-2,1);
            CREATE TABLE game_metadata(sample_id,lufs_integrated,bit_depth,loop_begin_sample,loop_end_sample,is_loop);
            INSERT INTO game_metadata VALUES(8,-18,24,256,512,1);
            CREATE TABLE ucs_categories(id,cat_code); INSERT INTO ucs_categories VALUES(1,'IMPACT');
            CREATE TABLE ucs_subcategories(id,code); INSERT INTO ucs_subcategories VALUES(3,'IMPACT_METAL_HIT');
            CREATE TABLE sample_ucs_tags(sample_id,ucs_cat_id,ucs_sub_id); INSERT INTO sample_ucs_tags VALUES(8,1,3);
            CREATE TABLE playlists(id,name);INSERT INTO playlists VALUES(1,'A'),(2,'A');
            CREATE TABLE playlist_items(playlist_id,sample_id,sort_order);
            INSERT INTO playlist_items VALUES(1,8,0),(2,9,1);
            CREATE TABLE smart_folders(id,name,query,filters);")?;
        db.execute(
            "INSERT INTO samples VALUES(8,?,'Bead.wav',?,?,1,1,141,'Gm',0,2,0,?)",
            params![
                info.path,
                info.modified_at_ms / 1000,
                info.size,
                STANDARD.encode(bytes(&[0.1, 0.5]))
            ],
        )?;
        db.execute(
            "INSERT INTO samples VALUES(9,'x.wav','x.wav',0,1,7,0,85,'Am',0,1,0,NULL)",
            [],
        )?;
        db.execute("INSERT INTO smart_folders VALUES(3,'picks','',?)",
            [r#"{"categoryIds":[100],"tagIds":[1],"isFavorite":false,"channels":2,"isCorrupted":false,"sortField":"bpm"}"#])?;
        drop(db);
        let old = std::fs::read(&input)?;
        let mut s = Store::open(&output)?;
        s.db.execute("INSERT INTO lists(name) VALUES('A')", [])?;
        let batch = s.migrate_legacy(&input)?;
        assert_eq!(
            (
                batch.added,
                batch.waveforms,
                batch.segments,
                batch.lists,
                batch.rules.len()
            ),
            (2, 2, 1, 3, 1)
        );
        assert!(batch.rules[0].keywords);
        let classifier = crate::catalog::Classifier::compile(&batch.rules)?;
        for name in [
            "Drum.Kick.wav",
            "Drum_Kick01.aif",
            "DrumKick.wav",
            "bd_03.wav",
            "Hats.wav",
            "小铜锣.wav",
        ] {
            assert_eq!(classifier.classify(name, ""), 1, "{name}");
        }
        for name in [
            "DrumXKick.wav",
            "Thatch.wav",
            "hatchet.wav",
            "abduction.wav",
            "hat.mid",
        ] {
            assert_ne!(classifier.classify(name, ""), 1, "{name}");
        }
        assert_eq!(s.migrate_legacy(&input)?.lists, 0);
        assert_eq!(s.index.info.lists.len(), 4);
        let smart = s
            .index
            .info
            .lists
            .iter()
            .find_map(|l| l.smart.clone())
            .unwrap();
        let matches = s.index.search(&smart);
        assert_eq!(matches.rows.len(), 1);
        let id = matches.rows[0].id;
        assert!(matches.rows[0].tags.contains("UCS:IMPACT_METAL_HIT"));
        assert_eq!(s.index.info.order.len(), 2);
        assert_eq!(&*s.waveforms(&[id])?[0].1, &[0.02, 0.94, 0.45]);
        let other = s.index.all.iter().find(|r| r.id != id).unwrap().id;
        assert_eq!(&*s.waveforms(&[other])?[0].1, &[0.6, 0.9]);
        let cues = s.annotations(id)?;
        assert_eq!(cues.events[0].name, "瞬态");
        assert_eq!(cues.game.unwrap().bits, Some(24));
        let scan = |force| {
            import::import(
                &output,
                std::slice::from_ref(&clip),
                &Preferences::default(),
                force,
                &std::sync::atomic::AtomicBool::new(false),
                |_, _| {},
            )
        };
        // Old analyses without the v2 rich descriptors are refreshed once on
        // the next scan; afterwards unchanged files are skipped again.
        let refresh = scan(false)?;
        assert_eq!(refresh.updated, 1, "stale descriptor refresh: {refresh:?}");
        assert_eq!(scan(false)?.skipped, 1);
        assert_eq!(scan(true)?.done, 1);
        s.refresh()?;
        let r = s.index.get(id).unwrap();
        assert_eq!((r.category, r.bpm, r.key.as_str()), (1, 141., "Gm"));
        assert_eq!(
            s.db.query_row("SELECT COUNT(*) FROM vectors", [], |r| r.get::<_, i64>(0))?,
            1
        );
        assert_eq!(s.annotations(id)?.events.len(), 1);
        assert_eq!(std::fs::read(&input)?, old);
        assert_eq!(std::fs::read(cache.join("8.wf"))?, wave);
        Ok(())
    }
    #[test]
    fn cache_ignores_invalid_floats_and_truncated_files() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        for data in [vec![1, 2, 3], bytes(&[f32::NAN]), bytes(&[f32::INFINITY])] {
            std::fs::write(tmp.path().join("2.wf"), data)?;
            assert!(sidecar(Some(tmp.path()), 2, "wf").is_empty());
        }
        Ok(())
    }
    #[test]
    fn failed_legacy_import_rolls_back_even_after_valid_rows() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let file = temp.path().join("v1.db");
        let db = Connection::open(&file)?;
        db.execute_batch(
            "CREATE TABLE samples(id,file_path,file_name);
             INSERT INTO samples VALUES(1,'x.wav','x.wav'),(2,'','corrupt.wav');",
        )?;
        drop(db);
        let mut s = Store::open(&temp.path().join("new.db"))?;
        assert!(s.migrate_legacy(&file).is_err());
        s.refresh()?;
        assert!(s.index.all.is_empty());
        Ok(())
    }
    #[test]
    fn legacy_read_only_merge_and_restore() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let old = dir.path().join("samplerhub.db");
        let dest = dir.path().join("native.db");
        let db = Connection::open(&old)?;
        db.execute_batch("CREATE TABLE samples(id,file_path,file_name,modified_at,tags,bpm,key,is_favorite,feature_vector);
            INSERT INTO samples VALUES(42,'/a/t.wav','t.wav',1700000000,'dry',127,'Am',1,'[1,2,3]');
            CREATE TABLE tags(id,name,color);INSERT INTO tags VALUES(1,'test','#aabbcc');
            CREATE TABLE sample_tags(sample_id,tag_id);INSERT INTO sample_tags VALUES(42,1);
            CREATE TABLE playlists(id,name);INSERT INTO playlists VALUES(7,'my list');
            CREATE TABLE playlist_items(playlist_id,sample_id,sort_order);INSERT INTO playlist_items VALUES(7,42,0);")?;
        drop(db);
        let before = std::fs::read(&old)?;
        let mut store = Store::open(&dest)?;
        assert_eq!(store.migrate_legacy(&old)?.added, 1);
        assert_eq!(store.migrate_legacy(&old)?.added, 0);
        assert_eq!(std::fs::read(&old)?, before);
        let r = &store.index.all[0];
        assert!(r.favorite);
        assert_eq!(r.tags, "dry, test");
        assert_eq!(store.index.info.lists[0].total, 1);
        assert_eq!(store.index.info.lists.len(), 1);
        assert_eq!(store.features(r.id)?, vec![1., 2., 3.]);
        let saved = store.automatic_backup(5)?.unwrap();
        assert!(store.automatic_backup(5)?.is_none());
        store.db.execute("DELETE FROM media", [])?;
        assert!(store.restore(&old).is_err());
        let safety = store.restore(&saved)?;
        assert!(safety.exists());
        assert_eq!(store.index.all.len(), 1);
        Ok(())
    }
}

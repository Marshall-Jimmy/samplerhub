use crate::library::*;
use anyhow::{Context, Result, ensure};
use rusqlite::{Connection, OptionalExtension, params};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

pub const FILE: &str = "samplerhub-native.db";
pub(crate) const APPLICATION_ID: i64 = 1_397_249_346;
pub(crate) const VERSION: i64 = 1;
pub fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}
pub fn floats(blob: &[u8]) -> Vec<f32> {
    blob.as_chunks::<4>()
        .0
        .iter()
        .copied()
        .map(f32::from_le_bytes)
        .map(|f| if f.is_finite() { f } else { 0. })
        .collect()
}
pub fn bytes(values: &[f32]) -> Vec<u8> {
    values.iter().flat_map(|n| n.to_le_bytes()).collect()
}
pub fn connect(path: &Path) -> Result<Connection> {
    let db = Connection::open(path)?;
    db.busy_timeout(Duration::from_secs(8))?;
    db.execute_batch(
        "PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY;",
    )?;
    // WAL is persistent. Check ownership before making even a journaling change.
    validate_database(&db)?;
    db.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA cache_size=-8192; PRAGMA mmap_size=134217728;")?;
    Ok(db)
}
fn validate_database(db: &Connection) -> Result<()> {
    let id: i64 = db.query_row("PRAGMA application_id", [], |r| r.get(0))?;
    let version: i64 = db.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    ensure!(version <= VERSION, "此曲库由更新的版本创建，请升级后打开");
    let valid = if id == APPLICATION_ID && version == VERSION {
        db.query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='media')",
            [],
            |r| r.get::<_, bool>(0),
        )?
    } else {
        id == 0
            && version == 0
            && !db.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master)", [], |r| {
                r.get::<_, bool>(0)
            })?
    };
    ensure!(valid, "请选择一个新的配置目录；原版曲库应通过导入功能读取");
    Ok(())
}
/// Machine-generated classification and tags live beside the manual columns so
/// provenance, confidence and engine version stay inspectable. The tables are
/// additive (no schema version bump): existing v1 libraries get them on open.
pub const AUTO_SCHEMA: &str = r#"
    CREATE TABLE IF NOT EXISTS descriptors(
        id INTEGER PRIMARY KEY REFERENCES media ON DELETE CASCADE,
        data BLOB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS auto_media(
        media INTEGER PRIMARY KEY REFERENCES media ON DELETE CASCADE,
        category INTEGER NOT NULL DEFAULT 0,
        confidence REAL NOT NULL DEFAULT 0,
        tags TEXT NOT NULL DEFAULT '',
        scores TEXT NOT NULL DEFAULT '',
        engine TEXT NOT NULL DEFAULT '',
        updated INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS auto_media_category ON auto_media(category);
    CREATE TRIGGER IF NOT EXISTS auto_text_dirty_insert AFTER INSERT ON auto_media
        BEGIN DELETE FROM vectors WHERE model='text' AND id=NEW.media; END;
    CREATE TRIGGER IF NOT EXISTS auto_text_dirty_update AFTER UPDATE ON auto_media
        BEGIN DELETE FROM vectors WHERE model='text' AND id=NEW.media; END;
    CREATE TRIGGER IF NOT EXISTS auto_text_dirty_delete AFTER DELETE ON auto_media
        BEGIN DELETE FROM vectors WHERE model='text' AND id=OLD.media; END;
    CREATE TABLE IF NOT EXISTS auto_feedback(
        media INTEGER NOT NULL REFERENCES media ON DELETE CASCADE,
        tag TEXT NOT NULL,
        verdict INTEGER NOT NULL,
        ts INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(media, tag)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS auto_suggest(
        media INTEGER PRIMARY KEY REFERENCES media ON DELETE CASCADE,
        category INTEGER NOT NULL,
        confidence REAL NOT NULL DEFAULT 0,
        engine TEXT NOT NULL DEFAULT '',
        updated INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS auto_suggest_dismissed(
        media INTEGER PRIMARY KEY REFERENCES media ON DELETE CASCADE,
        ts INTEGER NOT NULL DEFAULT 0
    );
"#;

/// Idempotently create the auto-classification tables (used by import and the
/// background auto-tag job even when the caller only holds a raw connection).
pub fn ensure_auto_schema(db: &Connection) -> Result<()> {
    let ready: bool = db.query_row(
        "SELECT (SELECT count(*) FROM sqlite_master WHERE type='table' AND name IN (
            'descriptors','auto_media','auto_feedback','auto_suggest','auto_suggest_dismissed')) = 5
         AND (SELECT count(*) FROM sqlite_master WHERE type='trigger' AND name IN (
            'auto_text_dirty_insert','auto_text_dirty_update','auto_text_dirty_delete')) = 3",
        [],
        |r| r.get(0),
    )?;
    if !ready {
        db.execute_batch(AUTO_SCHEMA)?;
    }
    reclaim_dead_blobs(db)?;
    Ok(())
}

/// Free legacy write-only blobs the Rust app never reads: `analysis.peaks`
/// (2000 min/max pairs = 16 KB per row) was inherited from the Electron
/// sidecar cache and made up ~80% of a large library's file. Clears them once
/// and compacts the file, so opening an older library shrinks it dramatically.
/// Returns true when rows were cleared. A busy VACUUM is left for a later
/// open; correctness does not depend on it.
pub fn reclaim_dead_blobs(db: &Connection) -> Result<bool> {
    let has_peaks_table: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='analysis')",
        [],
        |r| r.get(0),
    )?;
    if !has_peaks_table {
        return Ok(false);
    }
    // One-time marker: checking a 12k-row table for non-NULL peaks on every
    // open cost several milliseconds. Existing cleaned libraries get the
    // marker on their first open; legacy libraries are cleaned and marked.
    let has_kv: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='kv')",
        [],
        |r| r.get(0),
    )?;
    if has_kv
        && db
            .query_row(
                "SELECT 1 FROM kv WHERE key='peaks_cleared' LIMIT 1",
                [],
                |r| r.get::<_, i64>(0),
            )
            .optional()?
            .is_some()
    {
        return Ok(false);
    }
    let stale: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM analysis WHERE peaks IS NOT NULL AND length(peaks)>0)",
        [],
        |r| r.get(0),
    )?;
    if stale {
        db.execute_batch(
            "BEGIN IMMEDIATE; UPDATE analysis SET peaks=NULL WHERE peaks IS NOT NULL; COMMIT;",
        )?;
        let _ = db.execute_batch("VACUUM");
    }
    if has_kv {
        let _ = db.execute(
            "INSERT OR REPLACE INTO kv(key,value) VALUES('peaks_cleared','1')",
            [],
        );
    }
    Ok(stale)
}

/// Engine-facing descriptor projection. One narrow table that the listening
/// layer scans instead of `analysis`, whose rows also carry the bulky peaks
/// and waveform blobs. Layout of `descriptors.data` (little-endian f32):
///   12 stored features + 6 envelope + optional 87 rich descriptors.
/// 18 floats = base descriptor (legacy analysis), 105 floats = rich v2.
pub const DESC_FEATURES: usize = 12;
pub const DESC_ENV: usize = 6;
pub const DESC_RICH: usize = 87;
pub const DESC_BASE_FLOATS: usize = DESC_FEATURES + DESC_ENV;
pub const DESC_RICH_FLOATS: usize = DESC_BASE_FLOATS + DESC_RICH;
pub const DESC_BASE_BYTES: usize = DESC_BASE_FLOATS * 4;
pub const DESC_RICH_BYTES: usize = DESC_RICH_FLOATS * 4;

/// True when the full schema (tables, auto-classification tables and the
/// vector invalidation triggers) is already installed. Re-running the DDL
/// batch takes a write transaction and several milliseconds on every open;
/// a fresh library still runs it once.
fn schema_ready(db: &Connection) -> Result<bool> {
    Ok(db.query_row(
        "SELECT (SELECT count(*) FROM sqlite_master WHERE type='table' AND name IN (
            'media','analysis','descriptors','vectors','roots','labels','lists','members',
            'kv','annotations','imported_lists','projects',
            'auto_media','auto_feedback','auto_suggest','auto_suggest_dismissed')) = 16
         AND (SELECT count(*) FROM sqlite_master WHERE type='trigger' AND name IN (
            'text_vector_dirty','auto_text_dirty_insert','auto_text_dirty_update',
            'auto_text_dirty_delete')) = 4",
        [],
        |r| r.get(0),
    )?)
}

pub fn schema(db: &Connection) -> Result<()> {
    validate_database(db)?;
    if schema_ready(db)? {
        reclaim_dead_blobs(db)?;
        return Ok(());
    }
    db.execute_batch(&format!("BEGIN IMMEDIATE;
    CREATE TABLE IF NOT EXISTS media(
        id INTEGER PRIMARY KEY, path TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
        size INTEGER NOT NULL DEFAULT 0, modified INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL DEFAULT 0,
        duration REAL NOT NULL DEFAULT 0, rate INTEGER NOT NULL DEFAULT 0, channels INTEGER NOT NULL DEFAULT 0,
        bitrate INTEGER NOT NULL DEFAULT 0, bpm REAL NOT NULL DEFAULT 0, key TEXT NOT NULL DEFAULT '',
        category INTEGER NOT NULL DEFAULT 106, tags TEXT NOT NULL DEFAULT '', favorite INTEGER NOT NULL DEFAULT 0,
        plays INTEGER NOT NULL DEFAULT 0, played INTEGER NOT NULL DEFAULT 0, midi INTEGER NOT NULL DEFAULT 0,
        broken INTEGER NOT NULL DEFAULT 0, rating INTEGER NOT NULL DEFAULT 0, notes TEXT NOT NULL DEFAULT '',
        missing INTEGER NOT NULL DEFAULT 0, hash TEXT NOT NULL DEFAULT '', removed INTEGER NOT NULL DEFAULT 0,
        custom INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS media_name ON media(removed,name);
    CREATE INDEX IF NOT EXISTS media_hash ON media(hash) WHERE hash!='';
    CREATE TABLE IF NOT EXISTS analysis(
        id INTEGER PRIMARY KEY REFERENCES media ON DELETE CASCADE,wave BLOB,peaks BLOB,features BLOB,details TEXT
    );
    CREATE TABLE IF NOT EXISTS descriptors(
        id INTEGER PRIMARY KEY REFERENCES media ON DELETE CASCADE,
        data BLOB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS vectors(
        id INTEGER NOT NULL REFERENCES media ON DELETE CASCADE,model TEXT NOT NULL,data BLOB NOT NULL,PRIMARY KEY(model,id)
    ) WITHOUT ROWID;
    CREATE TRIGGER IF NOT EXISTS text_vector_dirty AFTER UPDATE OF name,tags,category ON media
        WHEN OLD.name!=NEW.name OR OLD.tags!=NEW.tags OR OLD.category!=NEW.category
        BEGIN DELETE FROM vectors WHERE model='text' AND id=NEW.id; END;
    CREATE TABLE IF NOT EXISTS roots(path TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS labels(name TEXT PRIMARY KEY,color INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS lists(id INTEGER PRIMARY KEY,name TEXT NOT NULL,rule TEXT);
    CREATE TABLE IF NOT EXISTS members(list INTEGER NOT NULL REFERENCES lists ON DELETE CASCADE,
        media INTEGER NOT NULL REFERENCES media ON DELETE CASCADE,pos INTEGER NOT NULL,PRIMARY KEY(list,media));
    CREATE INDEX IF NOT EXISTS members_order ON members(list,pos);
    CREATE TABLE IF NOT EXISTS kv(key TEXT PRIMARY KEY,value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS annotations(
        id INTEGER PRIMARY KEY REFERENCES media ON DELETE CASCADE, data TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS imported_lists(
        source TEXT NOT NULL,kind TEXT NOT NULL,original INTEGER NOT NULL,
        dest INTEGER NOT NULL REFERENCES lists ON DELETE CASCADE,
        PRIMARY KEY(source,kind,original)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS projects(id INTEGER PRIMARY KEY,title TEXT NOT NULL,kind TEXT NOT NULL,updated INTEGER NOT NULL,data TEXT NOT NULL);
    {AUTO_SCHEMA}
    PRAGMA application_id={APPLICATION_ID}; PRAGMA user_version={VERSION}; COMMIT;"))?;
    reclaim_dead_blobs(db)?;
    Ok(())
}
pub struct Store {
    pub path: PathBuf,
    pub db: Connection,
    pub index: Index,
    matrices: HashMap<String, Matrix>,
}
#[derive(Clone, Debug)]
pub enum Edit {
    Favorite(bool),
    MarkPlayed,
    Metadata {
        bpm: f32,
        key: String,
        category: i64,
        tags: String,
        rating: u8,
        notes: String,
    },
    Tag(String, bool),
    Category(i64),
    Remove,
    Restore,
    AddTo(i64),
    RemoveFrom(i64),
    ClearHistory,
}
#[derive(Debug)]
pub enum Operation {
    Edit(Vec<i64>, Edit),
    Create(String, Option<Filter>),
    Rename(i64, String),
    Delete(i64),
    Move(i64, i64, i32),
    UpdateFilter(i64, Filter),
    Label(String, u32),
    RenameLabel(String, String),
    ClearRecent,
    RestoreAll,
    ForgetRoot(String, bool),
    Relocate(String, String),
    /// Accept or reject an auto-suggested tag for one sample. Rejections are
    /// remembered in `auto_feedback` so the engine stops suggesting that tag.
    AutoTagFeedback {
        id: i64,
        tag: String,
        accept: bool,
    },
    /// Remember that the user dismissed an auto-suggested category so the
    /// engine stops re-suggesting it for this sample.
    DismissSuggestion {
        id: i64,
    },
}
impl Store {
    pub fn open(path: &Path) -> Result<Self> {
        if let Some(dir) = path.parent().filter(|p| !p.as_os_str().is_empty()) {
            std::fs::create_dir_all(dir)?;
        }
        let db = connect(path)?;
        schema(&db)?;
        let index = Self::read_index(&db)?;
        Ok(Self {
            path: path.into(),
            db,
            index,
            matrices: HashMap::new(),
        })
    }
    pub fn refresh(&mut self) -> Result<()> {
        self.index = Self::read_index(&self.db)?;
        self.matrices.clear();
        Ok(())
    }
    pub(crate) fn read_index(db: &Connection) -> Result<Index> {
        let mut info = Summary::default();
        let mut q=db.prepare("SELECT m.id,m.path,m.name,m.size,m.modified,m.created,m.duration,m.rate,m.channels,m.bitrate,m.bpm,m.key,
            m.category,m.tags,m.favorite,m.plays,m.played,m.midi,m.broken,m.rating,m.notes,m.missing,m.hash,
            COALESCE(a.tags,''),COALESCE(a.category,0),COALESCE(a.confidence,0),COALESCE(a.scores,''),
            COALESCE(s.category,0),COALESCE(s.confidence,0)
            FROM media m LEFT JOIN auto_media a ON a.media=m.id
            LEFT JOIN auto_suggest s ON s.media=m.id
            WHERE m.removed=0 ORDER BY m.name,m.id")?;
        let rows = q
            .query_map([], |r| {
                let mut item = Sample {
                    id: r.get(0)?,
                    path: r.get(1)?,
                    name: r.get(2)?,
                    size: r.get(3)?,
                    modified: r.get(4)?,
                    created: r.get(5)?,
                    duration: r.get(6)?,
                    rate: r.get(7)?,
                    channels: r.get(8)?,
                    bitrate: r.get(9)?,
                    bpm: r.get(10)?,
                    key: r.get(11)?,
                    category: r.get(12)?,
                    tags: r.get(13)?,
                    favorite: r.get(14)?,
                    plays: r.get(15)?,
                    played: r.get(16)?,
                    midi: r.get(17)?,
                    broken: r.get(18)?,
                    rating: r.get(19)?,
                    notes: r.get(20)?,
                    missing: r.get(21)?,
                    hash: r.get(22)?,
                    auto_tags: r.get(23)?,
                    auto_category: r.get(24)?,
                    auto_confidence: r.get(25)?,
                    auto_scores: r.get(26)?,
                    auto_suggested: r.get(27)?,
                    auto_suggested_confidence: r.get(28)?,
                    search: String::new(),
                };
                item.prepare();
                Ok(Arc::new(item))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        info.roots = db
            .prepare("SELECT path FROM roots ORDER BY path")?
            .query_map([], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        info.removed = db.query_row("SELECT count(*) FROM media WHERE removed!=0", [], |r| {
            r.get(0)
        })?;
        info.tag_colors = db
            .prepare("SELECT name,color FROM labels")?
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        info.order=db.prepare("SELECT list,media,pos FROM members m JOIN media s ON s.id=m.media WHERE s.removed=0")?
            .query_map([],|r|Ok(((r.get(0)?,r.get(1)?),r.get(2)?)))?.collect::<rusqlite::Result<_>>()?;
        info.lists = db
            .prepare("SELECT id,name,rule FROM lists ORDER BY id")?
            .query_map([], |r| {
                let id = r.get(0)?;
                let rule: Option<String> = r.get(2)?;
                Ok(List {
                    id,
                    name: r.get(1)?,
                    smart: rule.and_then(|s| serde_json::from_str(&s).ok()),
                    total: info.order.keys().filter(|(l, _)| *l == id).count(),
                })
            })?
            .collect::<rusqlite::Result<_>>()?;
        Ok(Index::new(rows, info))
    }
    pub fn waveforms(&self, ids: &[i64]) -> Result<Waves> {
        let mut q = self
            .db
            .prepare_cached("SELECT wave FROM analysis WHERE id=?1")?;
        ids.iter()
            .map(|&id| {
                let wave = q
                    .query_row([id], |r| {
                        Ok(r.get_ref(0)?.as_blob().map(floats).unwrap_or_default())
                    })
                    .optional()?
                    .unwrap_or_default();
                Ok((id, Arc::from(wave)))
            })
            .collect()
    }
    pub fn features(&self, id: i64) -> Result<Vec<f32>> {
        Ok(self
            .db
            .query_row("SELECT features FROM analysis WHERE id=?1", [id], |r| {
                Ok(r.get_ref(0)?.as_blob().map(floats).unwrap_or_default())
            })
            .optional()?
            .unwrap_or_default())
    }
    pub fn details(&self, id: i64) -> Result<String> {
        Ok(self
            .db
            .query_row(
                "SELECT COALESCE(details,'') FROM analysis WHERE id=?1",
                [id],
                |r| r.get(0),
            )
            .optional()?
            .unwrap_or_default())
    }
    pub fn matrix(&mut self, model: &str) -> Result<&Matrix> {
        if !self.matrices.contains_key(model) {
            let mut m = Matrix::default();
            let sql = if model == "audio" {
                "SELECT a.id,a.features FROM analysis a JOIN media s ON s.id=a.id WHERE s.removed=0 AND a.features IS NOT NULL AND ?1='audio'"
            } else {
                "SELECT v.id,v.data FROM vectors v JOIN media s ON s.id=v.id WHERE s.removed=0 AND v.model=?1"
            };
            let mut q = self.db.prepare(sql)?;
            let mut rows = q.query([model])?;
            while let Some(r) = rows.next()? {
                if let Ok(blob) = r.get_ref(1)?.as_blob()
                    && blob.len() <= 65536
                    && blob.len() % 4 == 0
                {
                    m.push_blob(r.get(0)?, blob);
                }
            }
            self.matrices.insert(model.to_owned(), m);
        }
        Ok(&self.matrices[model])
    }
    pub fn invalidate_text(&mut self) {
        self.matrices.remove("text");
    }
    pub fn semantic(&mut self, f: &Filter, query: &[f32]) -> Result<Snapshot> {
        let mut lexical = self.index.search(f);
        self.matrix("text")?;
        let model = &self.matrices["text"];
        let hits = model.search_matching(query, 300, |id| {
            self.index
                .get(id)
                .is_some_and(|row| f.matches(row, &self.index.info))
        });
        if hits.is_empty() {
            return Ok(lexical);
        }
        let scores = Arc::make_mut(&mut lexical.scores);
        let rows = Arc::make_mut(&mut lexical.rows);
        for (id, sim) in hits {
            if let Some(score) = scores.get_mut(&id) {
                *score = 0.64 * *score + 0.36 * sim.max(0.);
            } else if sim >= 0.28
                && let Some(row) = self.index.get(id)
            {
                scores.insert(id, sim * 0.78);
                rows.push(row.clone());
            }
        }
        rows.sort_by(|a, b| {
            scores
                .get(&b.id)
                .copied()
                .unwrap_or_default()
                .total_cmp(&scores.get(&a.id).copied().unwrap_or_default())
        });
        Ok(lexical)
    }
    pub fn similar(&mut self, id: i64, model: &str, k: usize) -> Result<Snapshot> {
        let hits = self.matrix(model)?.nearest(id, k);
        Ok(self.index.scored(hits))
    }
    pub fn apply(&mut self, op: Operation) -> Result<()> {
        if let Operation::Edit(
            ids,
            op @ (crate::store::Edit::MarkPlayed
            | crate::store::Edit::ClearHistory
            | crate::store::Edit::Favorite(_)),
        ) = &op
        {
            let tx = self.db.transaction()?;
            let time = now();
            let mut updates = Vec::with_capacity(ids.len());
            for &id in ids {
                let (fav, played) = match op {
                    crate::store::Edit::Favorite(f) => {
                        tx.prepare_cached("UPDATE media SET favorite=? WHERE id=?")?
                            .execute(params![f, id])?;
                        (Some(*f), None)
                    }
                    crate::store::Edit::ClearHistory => {
                        tx.prepare_cached("UPDATE media SET played=0 WHERE id=?")?
                            .execute([id])?;
                        (None, Some(0))
                    }
                    _ => {
                        tx.prepare_cached("UPDATE media SET plays=plays+1,played=? WHERE id=?")?
                            .execute(params![time, id])?;
                        (None, Some(time))
                    }
                };
                updates.push((id, fav, played));
            }
            tx.commit()?;
            self.index.patch(&updates);
            return Ok(());
        }
        use Operation::*;
        let tx = self.db.transaction()?;
        match op {
            Edit(ids, op) => edit_many(&tx, &ids, &op)?,
            Create(name, filter) => {
                let rule = filter.map(|v| serde_json::to_string(&v)).transpose()?;
                tx.execute(
                    "INSERT INTO lists(name,rule) VALUES(?1,?2)",
                    params![validate(&name)?, rule],
                )?;
            }
            Rename(id, name) => {
                tx.execute(
                    "UPDATE lists SET name=?1 WHERE id=?2",
                    params![validate(&name)?, id],
                )?;
            }
            UpdateFilter(id, rule) => {
                tx.execute(
                    "UPDATE lists SET rule=?1 WHERE id=?2 AND rule IS NOT NULL",
                    params![serde_json::to_string(&rule)?, id],
                )?;
            }
            Delete(id) => {
                tx.execute("DELETE FROM lists WHERE id=?", [id])?;
            }
            Move(list, id, amount) => {
                let mut ids = tx
                    .prepare("SELECT media FROM members WHERE list=? ORDER BY pos")?
                    .query_map([list], |r| r.get::<_, i64>(0))?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                if let Some(i) = ids.iter().position(|x| *x == id) {
                    let to = (i as i64 + amount as i64).clamp(0, ids.len() as i64 - 1) as usize;
                    ids.remove(i);
                    ids.insert(to, id);
                    for (pos, item) in ids.into_iter().enumerate() {
                        tx.prepare_cached("UPDATE members SET pos=? WHERE list=? AND media=?")?
                            .execute(params![pos, list, item])?;
                    }
                }
            }
            Label(name, color) => {
                tx.execute(
                    "INSERT OR REPLACE INTO labels VALUES(?,?)",
                    params![validate(&name)?, color],
                )?;
            }
            RenameLabel(old, new) => {
                let color = self
                    .index
                    .info
                    .tag_colors
                    .get(&old)
                    .copied()
                    .unwrap_or(0x0084ff);
                let ids: Vec<_> = self
                    .index
                    .all
                    .iter()
                    .filter(|r| r.labels().any(|t| t == old))
                    .map(|s| s.id)
                    .collect();
                edit_many(&tx, &ids, &crate::store::Edit::Tag(old.clone(), false))?;
                tx.execute("DELETE FROM labels WHERE name=?", [old])?;
                if !new.trim().is_empty() {
                    edit_many(&tx, &ids, &crate::store::Edit::Tag(new.clone(), true))?;
                    tx.execute(
                        "INSERT OR IGNORE INTO labels VALUES(?,?)",
                        params![validate(&new)?, color],
                    )?;
                }
            }
            ClearRecent => {
                tx.execute("UPDATE media SET played=0 WHERE played>0", [])?;
            }
            RestoreAll => {
                tx.execute("UPDATE media SET removed=0 WHERE removed!=0", [])?;
            }
            ForgetRoot(path, remove) => {
                tx.execute("DELETE FROM roots WHERE path=?", [&path])?;
                if remove {
                    let ids: Vec<_> = self
                        .index
                        .all
                        .iter()
                        .filter(|r| in_folder(&r.path, &path))
                        .map(|s| s.id)
                        .collect();
                    edit_many(&tx, &ids, &crate::store::Edit::Remove)?;
                }
            }
            AutoTagFeedback { id, tag, accept } => {
                let tag = validate(&tag)?.to_owned();
                let old: Option<(String, String)> = tx
                    .query_row(
                        "SELECT tags,scores FROM auto_media WHERE media=?1",
                        [id],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .optional()?;
                if let Some((old_tags, old_scores)) = old {
                    let kept: Vec<&str> = old_tags
                        .split(',')
                        .map(str::trim)
                        .filter(|t| !t.is_empty() && !t.eq_ignore_ascii_case(&tag))
                        .collect();
                    let new_tags = kept.join(", ");
                    let mut map: std::collections::BTreeMap<String, f32> =
                        serde_json::from_str(&old_scores).unwrap_or_default();
                    map.retain(|k, _| !k.eq_ignore_ascii_case(&tag));
                    let new_scores = if map.is_empty() {
                        String::new()
                    } else {
                        serde_json::to_string(&map)?
                    };
                    if new_tags.is_empty() && new_scores.is_empty() {
                        tx.execute("DELETE FROM auto_media WHERE media=?1", [id])?;
                    } else {
                        tx.execute(
                            "UPDATE auto_media SET tags=?1,scores=?2,updated=?3 WHERE media=?4",
                            params![new_tags, new_scores, now(), id],
                        )?;
                    }
                }
                if accept {
                    edit_many(&tx, &[id], &crate::store::Edit::Tag(tag.clone(), true))?;
                }
                tx.execute(
                    "INSERT OR REPLACE INTO auto_feedback(media,tag,verdict,ts) VALUES(?1,?2,?3,?4)",
                    params![id, tag, i32::from(accept), now()],
                )?;
            }
            DismissSuggestion { id } => {
                tx.execute(
                    "INSERT OR REPLACE INTO auto_suggest_dismissed(media,ts) VALUES(?1,?2)",
                    params![id, now()],
                )?;
                tx.execute("DELETE FROM auto_suggest WHERE media=?1", [id])?;
            }
            Relocate(old, new) => {
                ensure!(Path::new(&new).is_dir(), "找不到目标文件夹");
                for r in self.index.all.iter().filter(|r| in_folder(&r.path, &old)) {
                    let path = Path::new(&new).join(
                        r.path[old.len()..]
                            .trim_start_matches(['\\', '/'])
                            .replace(['\\', '/'], std::path::MAIN_SEPARATOR_STR),
                    );
                    tx.prepare_cached("UPDATE media SET path=?,missing=? WHERE id=?")?
                        .execute(params![path.to_string_lossy(), !path.is_file(), r.id])?;
                }
                tx.execute("DELETE FROM roots WHERE path=?", [old])?;
                tx.execute("INSERT OR IGNORE INTO roots VALUES(?)", [new])?;
            }
        }
        tx.commit()?;
        self.refresh()
    }
    pub fn backup(&self, path: &Path) -> Result<()> {
        ensure!(
            path != self.path && !path.exists(),
            "备份目标已存在，请选择新文件名"
        );
        let tmp = tempfile::NamedTempFile::new_in(path.parent().context("无效路径")?)?;
        self.db
            .backup("main", tmp.path(), None::<fn(rusqlite::backup::Progress)>)?;
        // A standalone backup must not require writable WAL or shared-memory siblings.
        {
            let backup = Connection::open(tmp.path())?;
            let mode: String = backup.query_row("PRAGMA journal_mode=DELETE", [], |r| r.get(0))?;
            ensure!(
                mode.eq_ignore_ascii_case("delete"),
                "无法切换到独立备份模式"
            );
            let check: String = backup.query_row("PRAGMA quick_check(1)", [], |r| r.get(0))?;
            ensure!(check == "ok", "备份校验失败");
        }
        tmp.as_file().sync_all()?;
        tmp.persist_noclobber(path)?;
        Ok(())
    }
}
fn validate(name: &str) -> Result<&str> {
    ensure!(
        !name.trim().is_empty() && name.len() < 2048,
        "请输入有效名称"
    );
    Ok(name.trim())
}
fn edit_many(tx: &Connection, ids: &[i64], op: &Edit) -> Result<()> {
    for &id in ids {
        match op{
            Edit::Favorite(v)=>tx.prepare_cached("UPDATE media SET favorite=? WHERE id=?")?.execute(params![v,id])?,
            Edit::MarkPlayed=>tx.prepare_cached("UPDATE media SET plays=plays+1,played=? WHERE id=?")?.execute(params![now(),id])?,
            Edit::Category(c)=>tx.prepare_cached("UPDATE media SET category=?,custom=custom|1 WHERE id=?")?.execute(params![c,id])?,
            Edit::Metadata{bpm,key,category,tags,rating,notes}=>{
                ensure!((0.0..=999.0).contains(bpm)&& *rating<=5,"无效的速度或评分");
                tx.prepare_cached("UPDATE media SET bpm=?,key=?,category=?,tags=?,rating=?,notes=?,custom=custom|7 WHERE id=?")?
                    .execute(params![bpm,key,category,tags,rating,notes,id])?
            }
            Edit::Tag(name,add)=>{
                let name=validate(name)?;
                let tags:String=tx.prepare_cached("SELECT tags FROM media WHERE id=?")?.query_row([id],|r|r.get(0))?;
                let mut labels:Vec<_>=tags.split([',',';','，','、','|']).map(str::trim).filter(|t|!t.is_empty()&&*t!=name).collect();
                if *add{labels.push(name);}
                tx.prepare_cached("UPDATE media SET tags=? WHERE id=?")?.execute(params![labels.join(", "),id])?
            }
            Edit::Remove=>tx.prepare_cached("UPDATE media SET removed=? WHERE id=?")?.execute(params![now(),id])?,
            Edit::Restore=>tx.prepare_cached("UPDATE media SET removed=0 WHERE id=?")?.execute([id])?,
            Edit::ClearHistory=>tx.prepare_cached("UPDATE media SET played=0 WHERE id=?")?.execute([id])?,
            Edit::AddTo(list)=>tx.prepare_cached("INSERT OR IGNORE INTO members(list,media,pos) SELECT ?1,?2,COALESCE(max(pos)+1,0) FROM members WHERE list=?1")?.execute(params![list,id])?,
            Edit::RemoveFrom(list)=>tx.prepare_cached("DELETE FROM members WHERE list=? AND media=?")?.execute(params![list,id])?,
        };
    }
    Ok(())
}
pub fn save<T: serde::Serialize>(db: &Connection, key: &str, value: &T) -> Result<()> {
    db.execute(
        "INSERT OR REPLACE INTO kv(key,value) VALUES(?1,?2)",
        params![key, serde_json::to_string(value)?],
    )?;
    Ok(())
}
pub fn load<T: serde::de::DeserializeOwned + Default>(db: &Connection, key: &str) -> Result<T> {
    let v: Option<String> = db
        .query_row("SELECT value FROM kv WHERE key=?1", [key], |r| r.get(0))
        .optional()?;
    Ok(match v {
        Some(s) => serde_json::from_str(&s)?,
        None => T::default(),
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reject_foreign_or_newer_profiles_before_wal() -> Result<()> {
        let dir = tempfile::tempdir()?;
        for (i, sql) in [
            "CREATE TABLE samples(id INTEGER PRIMARY KEY)",
            "PRAGMA application_id=1234",
            "CREATE TABLE notes(text TEXT); INSERT INTO notes VALUES ('personal')",
            "PRAGMA application_id=1397249346; PRAGMA user_version=2; CREATE TABLE media(id INTEGER)",
        ].iter().enumerate() {
            let path = dir.path().join(format!("test-{i}.db"));
            Connection::open(&path)?.execute_batch(sql)?;
            let before = std::fs::read(&path)?;
            assert!(Store::open(&path).is_err());
            assert_eq!(std::fs::read(&path)?, before);
            assert!(!path.with_extension("db-wal").exists());
        }
        Ok(())
    }
}

//! Typed catalogue adapters. Credentials stay out of projects, SQLite and logs.
use crate::{
    audio::Clip,
    catalog::{key_info, musical_hints},
    library::{Row, Sample},
    studio::safe_name,
};
use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::BTreeMap,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::Arc,
};
use url::Url;
/// A decoded ureq 3 response (`http::Response<Body>`).
type UResponse = ureq::http::Response<ureq::Body>;
pub mod splice;
const LOS: &str = "https://api.lotsofsounds.com";
const FS: &str = "https://freesound.org";
pub const CONSENT: &str = "splice-catalogue-v1";
#[derive(
    Clone, Copy, Serialize, Deserialize, Default, Debug, PartialEq, Eq, PartialOrd, Ord, Hash,
)]
pub enum Source {
    Splice,
    Pixabay,
    Freesound,
    #[default]
    Lots,
    Snd,
    Favorites,
}
pub const SOURCES: [Source; 6] = [
    Source::Splice,
    Source::Pixabay,
    Source::Freesound,
    Source::Lots,
    Source::Snd,
    Source::Favorites,
];
impl Source {
    pub fn name(self) -> &'static str {
        match self {
            Self::Splice => "Splice",
            Self::Pixabay => "Pixabay",
            Self::Freesound => "Freesound",
            Self::Lots => "Lots of Sounds",
            Self::Snd => "SND.dev",
            Self::Favorites => "收藏",
        }
    }
    pub fn remote(self) -> bool {
        matches!(self, Self::Lots | Self::Freesound | Self::Splice)
    }
    pub fn site(self, q: &str) -> Result<Url> {
        let mut url = Url::parse(match self {
            Self::Splice => "https://splice.com/sounds/search/samples",
            Self::Pixabay => "https://pixabay.com/sound-effects/search/",
            Self::Lots => "https://www.lotsofsounds.com/sounds",
            Self::Snd => "https://snd.dev/",
            Self::Freesound => "https://freesound.org/search/",
            Self::Favorites => bail!("请选择来源"),
        })?;
        let text = q.trim();
        if !text.is_empty() {
            match self {
                Self::Pixabay => {
                    url.path_segments_mut()
                        .unwrap()
                        .pop_if_empty()
                        .push(&text.split_whitespace().collect::<Vec<_>>().join("-"))
                        .push("");
                }
                Self::Snd => {}
                _ => {
                    url.query_pairs_mut().append_pair(
                        if self == Self::Splice {
                            "searchTerm"
                        } else {
                            "q"
                        },
                        text,
                    );
                }
            }
        }
        Ok(url)
    }
}
#[derive(Clone, Serialize, Deserialize, Default, PartialEq, Debug)]
#[serde(default)]
pub struct Browse {
    pub source: Source,
    pub text: String,
    pub key: String,
    pub min: u16,
    pub max: u16,
    pub kind: u8,
    pub order: usize,
    pub page: u32,
    pub splice_tags: Vec<(String, String)>,
    pub shuffle: u64,
}
pub const SPLICE_ORDERS: [&str; 12] = [
    "相关度",
    "最新",
    "名称 A–Z",
    "名称 Z–A",
    "时长 ↑",
    "时长 ↓",
    "BPM ↑",
    "BPM ↓",
    "热门",
    "随机",
    "调性 ↑",
    "调性 ↓",
];
pub const ORDERS: [&str; 8] = [
    "相关度",
    "最新",
    "名称 A–Z",
    "名称 Z–A",
    "时长 ↑",
    "时长 ↓",
    "BPM ↑",
    "BPM ↓",
];
#[derive(Clone, Serialize, Deserialize, Default, Debug)]
#[serde(default)]
pub struct Item {
    pub id: String,
    pub name: String,
    pub author: String,
    pub source: Source,
    pub tags: Vec<String>,
    pub seconds: f32,
    pub bpm: f32,
    pub key: String,
    pub link: String,
    pub preview: String,
    pub license: String,
    pub local: Option<String>,
    pub index: i64,
    pub date: String,
    #[serde(skip)]
    pub visuals: splice::Visuals,
}
impl Item {
    pub fn uid(&self) -> String {
        format!("{}:{}", self.source.name(), self.id)
    }
    pub fn cloud_splice(&self) -> bool {
        self.source == Source::Splice && self.local.is_none()
    }
    pub fn looping(&self) -> bool {
        if self.source == Source::Splice && self.tags.iter().any(|s| s == "one-shot") {
            return false;
        }
        self.tags.iter().any(|s| s.eq_ignore_ascii_case("loop"))
            || self.name.to_lowercase().contains("loop")
    }
    pub fn indexed(row: &Row, source: Source) -> Self {
        Self {
            id: format!("local-{}", row.id),
            name: row.name.clone(),
            source,
            tags: row.labels().map(str::to_owned).collect(),
            seconds: row.duration,
            bpm: row.bpm,
            key: row.key.clone(),
            local: Some(row.path.clone()),
            index: row.id,
            license: "本地文件".into(),
            author: row.category_name().into(),
            ..Default::default()
        }
    }
    pub fn cache_key(&self) -> String {
        blake3::hash(self.uid().as_bytes()).to_hex().to_string()
    }
    pub fn cache(&self, dir: &Path) -> PathBuf {
        dir.join(format!("{}.mp3", self.cache_key()))
    }
    pub fn page(&self) -> Result<Url> {
        if self.source == Source::Splice {
            return splice::sample_url(&self.id);
        }
        if let Ok(u) = Url::parse(&self.link)
            && allowed(&u, self.source)
        {
            return Ok(u);
        }
        self.source.site(&self.name)
    }
    pub fn row_id(&self) -> i64 {
        if self.index > 0 {
            return self.index;
        }
        // Keep remote IDs negative and stable across restarts and the on-disk cache.
        let mut digest = blake3::Hasher::new();
        digest
            .update(self.source.name().as_bytes())
            .update(b":")
            .update(self.id.as_bytes());
        let bytes = *digest.finalize().as_bytes();
        -1 - (u64::from_be_bytes(bytes[..8].try_into().unwrap()) >> 8) as i64
    }
    pub fn row(&self, path: &Path) -> Row {
        let mut r = Sample {
            id: self.row_id(),
            name: self.name.clone(),
            path: path.to_string_lossy().into_owned(),
            duration: self.seconds,
            bpm: self.bpm,
            key: self.key.clone(),
            tags: self.tags.join(", "),
            category: crate::catalog::Classifier::default().classify(&self.name, ""),
            ..Sample::default()
        };
        r.prepare();
        Arc::new(r)
    }
}
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Saved {
    pub favorites: Vec<Item>,
    pub presets: Vec<Browse>,
    pub history: Vec<Browse>,
    pub roots: BTreeMap<Source, String>,
    pub files: BTreeMap<String, String>,
    pub sources: BTreeMap<String, Item>,
}
impl Saved {
    pub fn remember(&mut self, mut b: Browse, preset: bool) {
        b.page = 1;
        let list = if preset {
            &mut self.presets
        } else {
            &mut self.history
        };
        list.retain(|x| *x != b);
        list.insert(0, b);
        list.truncate(if preset { 32 } else { 48 });
    }
    pub fn starred(&self, item: &Item) -> bool {
        self.favorites
            .iter()
            .any(|v| v.id == item.id && v.source == item.source)
    }
    pub fn toggle(&mut self, item: &Item) {
        if self.starred(item) {
            self.favorites
                .retain(|v| v.id != item.id || v.source != item.source);
        } else {
            self.favorites.insert(0, item.clone());
        }
    }
}
#[derive(Default, Debug)]
pub struct Results {
    pub items: Vec<Item>,
    pub total: usize,
    pub more: bool,
    pub info: String,
    pub facets: Vec<(String, String)>,
}
impl Browse {
    pub fn filter(&self, items: &[Item], local: bool) -> Vec<usize> {
        let query = self.text.trim().to_lowercase();
        let words = query.split_whitespace().collect::<Vec<_>>();
        let mut ids: Vec<usize> = items
            .iter()
            .enumerate()
            .filter(|(_, t)| {
                (self.kind == 0 || (self.kind == 1) == t.looping())
                    && (self.min == 0 || t.bpm >= self.min as f32)
                    && (self.max == 0 || t.bpm > 0. && t.bpm <= self.max as f32)
                    && (self.key.is_empty()
                        || if let (Some((n, m)), Some((a, b))) =
                            (key_info(&self.key), key_info(&t.key))
                        {
                            n == a && (!self.key.ends_with(['m', 'M']) || m == b)
                        } else {
                            false
                        })
                    && (!local || words.is_empty() || {
                        let text =
                            format!("{} {} {} {}", t.name, t.author, t.key, t.tags.join(" "))
                                .to_lowercase();
                        words.iter().all(|w| text.contains(w))
                    })
            })
            .map(|(i, _)| i)
            .collect();
        if (1..=7).contains(&self.order) && (self.source != Source::Splice || local) {
            ids.sort_by(|&a, &b| {
                let (a, b) = (&items[a], &items[b]);
                match self.order {
                    1 => b.date.cmp(&a.date),
                    2 => a.name.cmp(&b.name),
                    3 => b.name.cmp(&a.name),
                    4 => a.seconds.total_cmp(&b.seconds),
                    5 => b.seconds.total_cmp(&a.seconds),
                    6 => a.bpm.total_cmp(&b.bpm),
                    _ => b.bpm.total_cmp(&a.bpm),
                }
            });
        }
        ids
    }
}
fn allowed(u: &Url, source: Source) -> bool {
    if u.scheme() != "https"
        || !u.username().is_empty()
        || u.password().is_some()
        || u.port().is_some()
    {
        return false;
    }
    let Some(host) = u.host_str() else {
        return false;
    };
    match source {
        Source::Freesound => matches!(
            host,
            "freesound.org" | "cdn.freesound.org" | "www.freesound.org"
        ),
        Source::Lots => matches!(
            host,
            "files.lotsofsounds.com" | "api.lotsofsounds.com" | "www.lotsofsounds.com"
        ),
        Source::Splice => {
            // Signed preview/waveform assets under /audio_samples/ only. The
            // catalogue endpoint itself has its own hard-coded host.
            (host == "spliceblob.splice.com" || host.ends_with(".amazonaws.com"))
                && u.path().starts_with("/audio_samples/")
        }
        _ => false,
    }
}
fn client() -> ureq::Agent {
    crate::net::ureq_agent(
        crate::net::resolve,
        true,
        0,
        8,
        22,
        0,
        Some(concat!("SamplerHub/", env!("CARGO_PKG_VERSION"))),
    )
}
fn response(agent: &ureq::Agent, u: &Url, source: Source, token: &str) -> Result<UResponse> {
    let mut url = u.clone();
    for _ in 0..4 {
        ensure!(allowed(&url, source), "采样地址不属于所选来源");
        let mut req = agent.get(url.as_str());
        if !token.is_empty() && url.host_str() == Some("freesound.org") {
            req = req.header("Authorization", format!("Token {token}"));
        }
        let res = match req.call() {
            Ok(resp) => resp,
            Err(ureq::Error::StatusCode(code)) => {
                bail!("{} 返回 HTTP {code}，请检查权限或稍后重试", source.name())
            }
            Err(_) => bail!("无法连接 {}，请检查网络", source.name()),
        };
        if (300..400).contains(&res.status().as_u16()) {
            let location = res
                .headers()
                .get("location")
                .and_then(|v| v.to_str().ok())
                .context("缺失跳转地址")?;
            url = url.join(location)?;
            continue;
        }
        return Ok(res);
    }
    bail!("重定向过多")
}
fn read_json(res: UResponse) -> Result<Value> {
    let mut data = vec![];
    res.into_body()
        .into_reader()
        .take(4_000_001)
        .read_to_end(&mut data)?;
    ensure!(data.len() <= 4_000_000, "结果过大，请缩小搜索范围");
    Ok(serde_json::from_slice(&data)?)
}
fn string(v: &Value, key: &str) -> String {
    v[key]
        .as_str()
        .unwrap_or_default()
        .chars()
        .filter(|c| !c.is_control())
        .take(480)
        .collect()
}
fn parse(source: Source, v: &Value, page: u32) -> Result<Results> {
    let fs = source == Source::Freesound;
    let data = v[if fs { "results" } else { "data" }]
        .as_array()
        .context("搜索结果格式已变更")?;
    let mut items = vec![];
    for value in data.iter().take(100) {
        let id = if let Some(n) = value["id"].as_i64() {
            n.to_string()
        } else {
            string(value, "id")
        };
        let name = string(value, "name");
        if id.is_empty() || name.is_empty() {
            continue;
        }
        let tags = value["tags"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .take(30)
            .map(|s| s.chars().take(64).collect::<String>())
            .collect::<Vec<_>>();
        let (tempo, key) = musical_hints(&format!("{} {}", name, tags.join(" ")));
        let preview = if fs {
            let high = string(&value["previews"], "preview-hq-mp3");
            if high.is_empty() {
                string(&value["previews"], "preview-lq-mp3")
            } else {
                high
            }
        } else {
            Url::parse(LOS)?.join(&string(value, "stream_url"))?.into()
        };
        let link = if fs {
            string(value, "url")
        } else {
            Source::Lots.site(&name)?.into()
        };
        let license = if fs {
            string(value, "license")
        } else {
            "CC0".into()
        };
        items.push(Item {
            id,
            name,
            source,
            tags,
            seconds: value["duration"]
                .as_f64()
                .unwrap_or_default()
                .clamp(0., 86400.) as f32,
            preview,
            link,
            license,
            bpm: tempo.unwrap_or_default(),
            key: key.unwrap_or_default(),
            date: string(value, "created"),
            author: string(value, "username"),
            ..Default::default()
        });
    }
    let total = if fs {
        v["count"].as_u64()
    } else {
        v["pagination"]["total"].as_u64()
    }
    .map_or(items.len(), |v| v as usize);
    let more = if fs {
        v["next"].is_string()
    } else {
        v["pagination"]["totalPages"]
            .as_u64()
            .is_some_and(|n| n > page as u64)
    };
    Ok(Results {
        facets: vec![],
        items,
        total,
        more,
        info: if fs {
            "Freesound 公开音效 · CC0".into()
        } else {
            "Lots of Sounds 公开样本集 · CC0".into()
        },
    })
}
pub fn search(b: &Browse, key: &str) -> Result<Results> {
    search_with_consent(b, key, "")
}
pub fn search_with_consent(b: &Browse, key: &str, consent: &str) -> Result<Results> {
    if b.source == Source::Splice {
        return splice::catalogue(b, consent);
    }
    let page = b.page.clamp(1, 10000);
    let query = b.text.trim().chars().take(180).collect::<String>();
    let mut u;
    match b.source {
        Source::Lots => {
            u = Url::parse(&format!("{LOS}/api/v1/sounds/sample"))?;
            u.query_pairs_mut()
                .append_pair("q", &query)
                .append_pair("page", &page.to_string())
                .append_pair("limit", "30");
        }
        Source::Freesound => {
            ensure!(
                !key.trim().is_empty(),
                "先在「设置 → AI 助手」填入 Freesound API Key"
            );
            u = Url::parse(&format!("{FS}/apiv2/search/"))?;
            u.query_pairs_mut()
                .append_pair("query", &query)
                .append_pair(
                    "fields",
                    "id,name,tags,duration,previews,license,url,username,created",
                )
                .append_pair("page_size", "30")
                .append_pair("page", &page.to_string())
                .append_pair("filter", "license:\"Creative Commons 0\"")
                .append_pair(
                    "sort",
                    match b.order {
                        1 => "created_desc",
                        4 => "duration_asc",
                        5 => "duration_desc",
                        _ => "score",
                    },
                );
        }
        _ => bail!("该来源通过官网和本地授权目录使用"),
    }
    parse(
        b.source,
        &read_json(response(&client(), &u, b.source, key)?)?,
        page,
    )
}
pub struct Ready {
    pub item: Item,
    pub file: PathBuf,
    pub wave: Arc<[f32]>,
    pub hash: String,
}
/// Download a preview into the durable cache. Splice previews arrive as a
/// scrambled container and are descrambled in memory before the MP3 is probed
/// and persisted; every other source keeps the plain streaming path. Callers
/// gate Splice on the catalogue consent (the UI checks it per action).
fn fetch(item: &Item, folder: &Path) -> Result<PathBuf> {
    let mut url = Url::parse(&item.preview).context("此条目未提供音频地址")?;
    std::fs::create_dir_all(folder)?;
    let path = item.cache(folder);
    if path.is_file() {
        return Ok(path);
    }
    if item.source == Source::Freesound {
        ensure!(
            item.license.to_ascii_lowercase().contains("zero")
                || item.license.to_ascii_lowercase().contains("cc0"),
            "请前往原站查看授权"
        );
    }
    let agent = client();
    for _ in 0..3 {
        let res = response(&agent, &url, item.source, "")?;
        let ty = res
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .unwrap_or_default()
            .to_lowercase();
        if ty.contains("json") {
            let json = read_json(res)?;
            let raw = json["data"]["stream_url"]
                .as_str()
                .or_else(|| json["url"].as_str())
                .context("未找到可用音频")?;
            url = url.join(raw)?;
            continue;
        }
        ensure!(
            ty.starts_with("audio/")
                || ty.starts_with("application/octet-stream")
                || ty == "binary/octet-stream",
            "来源没有返回音频"
        );
        let mut bytes = Vec::new();
        res.into_body()
            .into_reader()
            .take(48_000_001)
            .read_to_end(&mut bytes)?;
        ensure!(
            (64..=48_000_000).contains(&(bytes.len() as u64)),
            "预听文件为空或超过 48 MB"
        );
        if item.source == Source::Splice {
            bytes = splice::descramble_preview(&bytes)?;
        }
        let mut tmp = tempfile::Builder::new()
            .suffix(".mp3")
            .tempfile_in(folder)?;
        tmp.write_all(&bytes)?;
        tmp.flush()?;
        let probe = Clip::read(tmp.path(), 0.12)?;
        ensure!(!probe.is_empty(), "无法读取预听音频");
        if let Err(e) = tmp.persist_noclobber(&path)
            && !path.is_file()
        {
            return Err(e.into());
        }
        return Ok(path);
    }
    bail!("没有可用的预听地址")
}
/// Only retry through a provider's public search endpoint. Never substitute
/// a same-named item, a different provider, or a file from a different license.
pub fn prepare_with_refresh(mut item: Item, dir: &Path, key: &str) -> Result<Ready> {
    if item.local.as_ref().is_some_and(|p| !Path::new(p).is_file())
        && item.source.remote()
        && !item.preview.is_empty()
    {
        item.local = None;
    }
    let err = match prepare(item.clone(), dir) {
        Ok(ready) => return Ok(ready),
        Err(e) => e,
    };
    if item.local.is_some()
        || !item.source.remote()
        || item.preview.is_empty()
        || ![401, 403, 404, 410]
            .iter()
            .any(|n| err.to_string().contains(&format!("HTTP {n}")))
    {
        return Err(err);
    }
    let result = search(
        &Browse {
            source: item.source,
            text: item.name.clone(),
            page: 1,
            ..Default::default()
        },
        key,
    )?;
    let fresh = result
        .items
        .into_iter()
        .find(|new| new.source == item.source && new.id == item.id && new.license == item.license);
    let Some(new) = fresh else { return Err(err) };
    prepare(new, dir)
}
pub fn prepare(mut item: Item, dir: &Path) -> Result<Ready> {
    let file = if let Some(ref path) = item.local {
        PathBuf::from(path)
    } else {
        fetch(&item, dir)?
    };
    let clip = Clip::read(&file, 120.)?;
    if item.seconds == 0. || clip.duration() < 119.9 {
        item.seconds = clip.duration();
    }
    let hash = crate::import::fingerprint(&file)?;
    Ok(Ready {
        file,
        item,
        hash,
        wave: clip.waveform(600).into(),
    })
}
pub fn archive(ready: &Ready, dir: &Path, rows: &[Row]) -> Result<(PathBuf, bool)> {
    if let Some(row) = rows
        .iter()
        .find(|s| s.hash == ready.hash && !s.missing && s.file().is_file())
    {
        return Ok((row.file().into(), true));
    }
    if ready.item.local.is_some() {
        return Ok((ready.file.clone(), true));
    }
    std::fs::create_dir_all(dir)?;
    let title = safe_name(&ready.item.name);
    let stem = Path::new(&title)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("sample");
    let path = dir.join(format!(
        "{}-{}-{}.mp3",
        ready.item.source.name(),
        stem,
        &ready.hash[..12]
    ));
    if path.exists() {
        ensure!(
            crate::import::fingerprint(&path)? == ready.hash,
            "目标文件已被修改，未覆盖"
        );
        return Ok((path, true));
    }
    let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
    std::io::copy(&mut std::fs::File::open(&ready.file)?, &mut tmp)?;
    tmp.flush()?;
    if let Err(e) = tmp.persist_noclobber(&path) {
        if path.is_file() && crate::import::fingerprint(&path)? == ready.hash {
            return Ok((path, true));
        }
        return Err(e.into());
    }
    Ok((path, false))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn urls_roles_keys_and_browsing() -> Result<()> {
        let page = Source::Splice.site("C# minor & rain")?;
        assert_eq!(page.query_pairs().next().unwrap().1, "C# minor & rain");
        assert!(!allowed(
            &Url::parse("https://freesound.org.example.com/api")?,
            Source::Freesound
        ));
        assert!(!allowed(&Url::parse("https://127.0.0.1")?, Source::Lots));
        let mut entries = parse(
            Source::Lots,
            &serde_json::json!({"data":[{"id":"xyz","name":"rain_loop_128BPM_Am.mp3","tags":["loop"],"stream_url":"/api/v1/sounds/sample/xyz/stream","duration":2.}],"pagination":{"total":5,"totalPages":2}}),
            1,
        )?;
        assert!(entries.more);
        let item = entries.items.pop().unwrap();
        assert_eq!(
            item.row_id(),
            -1 - i64::from_str_radix(&item.cache_key()[..14], 16)?
        );
        assert!(item.preview.starts_with(LOS));
        let q = Browse {
            min: 100,
            max: 140,
            kind: 1,
            ..Default::default()
        };
        assert_eq!(q.filter(std::slice::from_ref(&item), false), vec![0]);
        let mut saved = Saved::default();
        saved.toggle(&item);
        assert!(saved.starred(&item));
        saved.toggle(&item);
        assert!(!saved.starred(&item));
        Ok(())
    }
    #[test]
    fn archive_deduplicates_content() -> Result<()> {
        let root = tempfile::tempdir()?;
        let probe = root.path().join("click.wav");
        Clip::probe(crate::fixture::Lcg(1)).save(&probe)?;
        let ready = Ready {
            file: probe.clone(),
            item: Item::default(),
            wave: Arc::from([]),
            hash: crate::import::fingerprint(&probe)?,
        };
        let s = Sample {
            path: probe.to_string_lossy().to_string(),
            hash: ready.hash.clone(),
            ..Default::default()
        };
        assert_eq!(
            archive(&ready, &root.path().join("second"), &[Arc::new(s)])?,
            (probe, true)
        );
        assert!(!root.path().join("second").exists());
        Ok(())
    }
    #[test]
    #[ignore = "Requires the public catalogue service"]
    fn live_public_ui_effect() -> Result<()> {
        let result = search(
            &Browse {
                text: "keyboard click".into(),
                ..Default::default()
            },
            "",
        )?;
        let effect = result
            .items
            .into_iter()
            .find(|i| i.id == "fs-223317" && i.name == "Mouse Clicks")
            .context("公开鼠标音效已移出样本集")?;
        let dir = tempfile::tempdir()?;
        let item = prepare(effect, dir.path())?;
        assert!((8.0..11.).contains(&item.item.seconds));
        assert_eq!(item.wave.len(), 600);
        let (p, reused) = archive(&item, &dir.path().join("sounds"), &[])?;
        assert!(!reused);
        assert_eq!(crate::import::fingerprint(&p)?, item.hash);
        assert!(archive(&item, &dir.path().join("sounds"), &[])?.1);
        Ok(())
    }
}

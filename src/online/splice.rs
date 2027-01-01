//! Read-only catalogue integration. The returned IDs address official sample pages.
//! Cover art, low-resolution peak metadata and the scrambled preview MP3 survive
//! the file-type filter; everything else stays on the official page.
use super::{Browse, CONSENT, Item, Results, Source, client, read_json, string};
use crate::catalog::{NOTES, key_info};
use crate::library::{Row, in_folder};
use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use url::Url;

const ENDPOINT: &str = "https://surfaces-graphql.splice.com/graphql";
const SEARCH: &str = r#"query SamplerHubCatalogue(
    $text: String, $tags: [ID], $kind: AssetCategorySlug,
    $root: String, $mode: String, $low: Int, $high: Int,
    $page: Int!, $sort: AssetSortType!, $order: SortOrder!, $seed: String
) {
    assetsSearch(
        filter: {asset_type_slug: sample, legacy: true, published: true, query: $text,
            tag_ids: $tags, asset_category_slug: $kind, key: $root, chord_type: $mode,
            min_bpm: $low, max_bpm: $high}
        sort: {sort: $sort, order: $order, random_seed: $seed}
        pagination: {page: $page, limit: 30}
    ) {
        response_metadata { records }
        pagination_metadata { currentPage totalPages }
        items {
            ... on IAsset { uuid name tags { label } files { asset_file_type_slug url } }
            ... on SampleAsset { bpm key chord_type duration asset_category_slug }
            ... on IAssetChild {
                parents(filter: {asset_type_slug: pack}) {
                    items { ... on PackAsset { name provider { name } files { asset_file_type_slug url } } }
                }
            }
        }
        tag_summary { count tag { uuid label } }
    }
}"#;
const SUGGEST: &str = r#"query SamplerHubSuggestions($term: String!) {
    soundsSearchSuggestions(searchTerm: $term, context: "marketplace", limit: 6) {
        results { autocompleteTerm }
    }
}"#;

fn valid_id(id: &str) -> bool {
    (6..=128).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}
pub fn sample_url(id: &str) -> Result<Url> {
    ensure!(valid_id(id), "Splice 条目标识无效");
    Ok(Url::parse(&format!(
        "https://splice.com/sounds/sample/{id}"
    ))?)
}
pub fn official_page(s: &str) -> bool {
    Url::parse(s).is_ok_and(|url| {
        url.scheme() == "https"
            && url.host_str() == Some("splice.com")
            && url.username().is_empty()
            && url.password().is_none()
            && url.port().is_none()
            && url.path().starts_with("/sounds/")
    })
}
/// Accept only the signed `preview_mp3` asset file Splice publishes next to the
/// waveform JSON: HTTPS, no credentials or port, an S3 bucket host and the
/// `/audio_samples/` prefix. Anything else is treated as "no preview".
fn preview_url(files: &Value) -> Option<Url> {
    let raw = files
        .as_array()?
        .iter()
        .find(|v| v["asset_file_type_slug"] == "preview_mp3")?["url"]
        .as_str()?;
    if raw.len() > 4096 {
        return None;
    }
    let url = Url::parse(raw).ok()?;
    if url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
    {
        return None;
    }
    let host = url.host_str()?;
    if !(host == "spliceblob.splice.com" || host.ends_with(".amazonaws.com"))
        || !url.path().starts_with("/audio_samples/")
        || !url.path().ends_with(".mp3")
    {
        return None;
    }
    Some(url)
}

/// Undo Splice's preview scrambling (port of Splicerr's `descrambler.ts`).
/// The container is `"sp"` + little-endian u64 payload size + an 18-byte ASCII
/// XOR key + payload. Two payload ranges are XOR-cycled with the key; the rest
/// is stored plain. A payload that is already a plain MP3 passes through.
pub fn descramble_preview(raw: &[u8]) -> Result<Vec<u8>> {
    ensure!(raw.len() >= 28, "预听音频容器过小");
    if raw[0] == 0xff && (raw[1] & 0xe0) == 0xe0 || raw.len() >= 3 && &raw[..3] == b"ID3" {
        return Ok(raw.to_vec());
    }
    ensure!(raw[0] == b's' && raw[1] == b'p', "预听音频容器头无效");
    let size = u64::from_le_bytes(raw[2..10].try_into().unwrap());
    let key = &raw[10..28];
    let audio = raw[28..].to_vec();
    ensure!(
        size > 0 && size <= (audio.len() as u64) * 4,
        "预听音频容器长度字段异常"
    );
    let mut audio = audio;
    let scramble = |audio: &mut [u8], start: usize, end: usize| {
        let end = end.min(audio.len());
        for (offset, byte) in audio[start..end].iter_mut().enumerate() {
            *byte ^= key[offset % key.len()];
        }
    };
    let size = size as usize;
    scramble(&mut audio, 0, size);
    scramble(&mut audio, size.saturating_mul(2), size.saturating_mul(3));
    ensure!(
        audio[0] == 0xff && (audio[1] & 0xe0) == 0xe0 || audio.starts_with(b"ID3"),
        "预听音频去扰后不是有效 MP3"
    );
    Ok(audio)
}

fn request(document: &str, variables: Value, consent: &str) -> Result<Value> {
    ensure!(consent == CONSENT, "请先启用 Splice 在线采样并确认使用说明");
    // Both operations are read-only. Reuse connections across pages and give
    // an interrupted request a single fresh connection, never retry HTTP errors.
    static CATALOGUE: std::sync::LazyLock<ureq::Agent> = std::sync::LazyLock::new(client);
    let body = json!({"query":document,"variables":variables});
    let build = |agent: &ureq::Agent, seconds| {
        agent
            .post(ENDPOINT)
            .header("Accept", "application/json")
            .config()
            .timeout_per_call(Some(std::time::Duration::from_secs(seconds)))
            .build()
    };
    let response = match build(&CATALOGUE, if document == SUGGEST { 4 } else { 7 }).send_json(&body)
    {
        Err(err) if crate::net::transport_like(&err) => {
            build(&client(), if document == SUGGEST { 4 } else { 11 }).send_json(&body)
        }
        other => other,
    };
    let response = match response {
        Ok(r) if r.status().as_u16() == 200 => r,
        Ok(r) => bail!(
            "Splice 返回 HTTP {}，请稍后重试或使用官网",
            r.status().as_u16()
        ),
        Err(ureq::Error::StatusCode(code)) => {
            bail!("Splice 返回 HTTP {code}，请稍后重试或使用官网")
        }
        Err(err) => bail!("无法连接 Splice 目录，请检查网络（{err}）"),
    };
    let v = read_json(response)?;
    ensure!(
        v["data"].is_object() && v["errors"].as_array().is_none_or(Vec::is_empty),
        "Splice 检索失败，请重试或打开官网"
    );
    Ok(v)
}
fn variables(b: &Browse) -> Value {
    let (sort, order) = match b.order {
        1 => ("recency", "DESC"),
        2 => ("name", "ASC"),
        3 => ("name", "DESC"),
        4 => ("duration", "ASC"),
        5 => ("duration", "DESC"),
        6 => ("bpm", "ASC"),
        7 => ("bpm", "DESC"),
        8 => ("popularity", "DESC"),
        9 => ("random", "DESC"),
        10 => ("key", "ASC"),
        11 => ("key", "DESC"),
        _ => ("relevance", "DESC"),
    };
    let text = b.text.trim().chars().take(180).collect::<String>();
    let root = key_info(&b.key).map(|(n, _)| NOTES[n as usize]);
    let mode = root.and_then(|_| {
        if b.key.ends_with('m') {
            Some("minor")
        } else if b.key.ends_with('M') {
            Some("major")
        } else {
            None
        }
    });
    let kind = match b.kind {
        1 => Some("loop"),
        2 => Some("oneshot"),
        _ => None,
    };
    let (min, max) = if b.max > 0 && b.min > b.max {
        (b.max, b.min)
    } else {
        (b.min, b.max)
    };
    let tags = b
        .splice_tags
        .iter()
        .map(|(id, _)| id)
        .filter(|id| valid_id(id))
        .take(12)
        .collect::<Vec<_>>();
    json!({"text":(!text.is_empty()).then_some(text),"tags":tags,"root":root,"mode":mode,"kind":kind,
        "low":(min>0).then_some(min),"high":(max>0).then_some(max),
        "page":b.page.clamp(1,500),"sort":sort,"order":order,
        "seed":(b.order==9).then(||b.shuffle.to_string())})
}
pub(super) fn catalogue(b: &Browse, consent: &str) -> Result<Results> {
    let raw = request(SEARCH, variables(b), consent)?;
    parse(&raw)
}
pub fn suggestions(text: &str, consent: &str) -> Result<Vec<String>> {
    let text = text.trim().chars().take(120).collect::<String>();
    if text.chars().count() < 2 {
        return Ok(vec![]);
    }
    let value = request(SUGGEST, json!({"term":text}), consent)?;
    let mut out = vec![];
    for r in value["data"]["soundsSearchSuggestions"]["results"]
        .as_array()
        .into_iter()
        .flatten()
        .take(6)
    {
        let s = string(r, "autocompleteTerm");
        if !s.is_empty() && s != text && !out.contains(&s) {
            out.push(s);
        }
    }
    Ok(out)
}
#[derive(Clone, Debug, Default)]
pub struct Visuals {
    pub cover: Option<Graphic>,
    pub wave: Option<Graphic>,
}
#[derive(Clone)]
pub struct Graphic {
    url: Url,
    cover: bool,
    pub key: String,
}
impl std::fmt::Debug for Graphic {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.key)
    }
}
pub enum Pixels {
    Cover(image::RgbaImage),
    Wave(std::sync::Arc<[f32]>),
}
impl Graphic {
    fn from_files(files: &Value, id: &str, cover: bool) -> Option<Self> {
        let wanted = if cover { "cover_image" } else { "waveform" };
        let value = files
            .as_array()?
            .iter()
            .find(|v| v["asset_file_type_slug"] == wanted)?;
        let raw = value["url"].as_str()?;
        if raw.len() > 4096 {
            return None;
        }
        let url = Url::parse(raw).ok()?;
        if url.scheme() != "https"
            || !url.username().is_empty()
            || url.password().is_some()
            || url.port().is_some()
        {
            return None;
        }
        if cover {
            if url.host_str() != Some("splice-res.cloudinary.com")
                || !url.path().starts_with("/image/upload/")
            {
                return None;
            }
        } else if url.host_str() != Some("spliceblob.splice.com")
            || !valid_id(id)
            || url.path() != format!("/audio_samples/{id}.wv.json")
        {
            return None;
        }
        let key = format!("visual-{}", blake3::hash(url.path().as_bytes()).to_hex());
        Some(Self { url, cover, key })
    }
    /// Cloudinary delivery URL asking for the 144px square thumbnail the UI
    /// actually paints, instead of the 450px asset. Falls back to the original
    /// URL if the CDN rejects the extra transformation.
    fn thumb_url(&self) -> Option<Url> {
        if !self.cover {
            return None;
        }
        let rest = self.url.path().strip_prefix("/image/upload/")?;
        let mut url = self.url.clone();
        url.set_path(&format!(
            "/image/upload/w_144,h_144,c_fill,q_auto,f_auto/{rest}"
        ));
        (url.host_str() == self.url.host_str()).then_some(url)
    }

    /// Cache file name for a graphic (key already hashes the URL path).
    pub fn cache_name(&self) -> String {
        format!("{}.{}", self.key, if self.cover { "cover" } else { "wave" })
    }

    pub fn load(&self, consent: &str) -> Result<Pixels> {
        self.load_cached(consent, None)
    }

    /// Load a graphic, reusing a persistent on-disk cache directory when given.
    /// Cache entries store the validated response bytes so a repeat view skips
    /// the network entirely; misses download, validate, decode and only then
    /// write the file (atomically) so failures are never cached.
    pub fn load_cached(&self, consent: &str, cache: Option<&std::path::Path>) -> Result<Pixels> {
        ensure!(consent == CONSENT, "Splice 未开启");
        let limit = if self.cover { 2_000_000 } else { 512_000 };
        let cache_path = cache.map(|dir| dir.join(self.cache_name()));
        if let Some(path) = &cache_path
            && let Ok(bytes) = std::fs::read(path)
            && !bytes.is_empty()
            && bytes.len() <= limit
            && let Ok(pixels) = self.decode(bytes)
        {
            return Ok(pixels);
        }
        let bytes = self.download(limit)?;
        let pixels = self.decode(bytes.clone())?;
        if let Some(path) = &cache_path {
            let dir = path.parent().unwrap_or(std::path::Path::new("."));
            let _ = std::fs::create_dir_all(dir);
            static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
            let tmp = path.with_extension(format!(
                "tmp{}-{}",
                std::process::id(),
                SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
            ));
            if std::fs::write(&tmp, &bytes).is_ok() && std::fs::rename(&tmp, path).is_err() {
                let _ = std::fs::remove_file(&tmp);
            }
            maybe_prune_cache(dir);
        }
        Ok(pixels)
    }

    fn download(&self, limit: usize) -> Result<Vec<u8>> {
        let urls: Vec<Url> = match self.thumb_url() {
            Some(thumb) => vec![thumb, self.url.clone()],
            None => vec![self.url.clone()],
        };
        let mut last_error: Option<anyhow::Error> = None;
        for url in urls {
            match self.fetch_bytes(&url, limit) {
                Ok(bytes) => return Ok(bytes),
                Err(err) => last_error = Some(err),
            }
        }
        Err(last_error.unwrap_or_else(|| anyhow::anyhow!("图像或波形暂不可用")))
    }

    fn fetch_bytes(&self, url: &Url, limit: usize) -> Result<Vec<u8>> {
        use std::io::Read;
        static HTTP: std::sync::LazyLock<ureq::Agent> = std::sync::LazyLock::new(client);
        let response = HTTP
            .get(url.as_str())
            .header(
                "Accept",
                if self.cover {
                    "image/jpeg, image/png"
                } else {
                    "application/json"
                },
            )
            .config()
            .timeout_per_call(Some(std::time::Duration::from_secs(9)))
            .build()
            .call()
            .map_err(|_| anyhow::anyhow!("图像或波形暂不可用"))?;
        let mime = response.body().mime_type().unwrap_or_default();
        ensure!(
            response.status().as_u16() == 200
                && if self.cover {
                    matches!(mime, "image/jpeg" | "image/png")
                } else {
                    mime == "application/json"
                },
            "来源类型不匹配"
        );
        let limit = limit as u64;
        let mut bytes = vec![];
        response
            .into_body()
            .into_reader()
            .take(limit + 1)
            .read_to_end(&mut bytes)?;
        ensure!(bytes.len() as u64 <= limit, "图像或波形过大");
        Ok(bytes)
    }

    fn decode(&self, bytes: Vec<u8>) -> Result<Pixels> {
        if self.cover {
            let mut img =
                image::ImageReader::new(std::io::Cursor::new(bytes)).with_guessed_format()?;
            let mut limits = image::Limits::default();
            limits.max_image_width = Some(2048);
            limits.max_image_height = Some(2048);
            limits.max_alloc = Some(32 * 1024 * 1024);
            img.limits(limits);
            let decoded = img.decode()?;
            let cover = if decoded.width() == 144 && decoded.height() == 144 {
                decoded.into_rgba8()
            } else {
                decoded
                    .resize_to_fill(144, 144, image::imageops::FilterType::Triangle)
                    .into_rgba8()
            };
            Ok(Pixels::Cover(cover))
        } else {
            let mut peaks = serde_json::from_slice::<Vec<f32>>(&bytes)?;
            ensure!(
                !peaks.is_empty() && peaks.len() <= 32768 && peaks.iter().all(|p| p.is_finite()),
                "波形无效"
            );
            let peak = peaks.iter().map(|n| n.abs()).fold(0.01f32, f32::max);
            peaks.iter_mut().for_each(|p| *p = p.abs() / peak);
            Ok(Pixels::Wave(peaks.into()))
        }
    }
}

/// Keep the visual cache bounded: prune oldest files once it grows past
/// ~64 MB or 8000 entries. Runs every 64 writes so it costs nothing per load.
fn maybe_prune_cache(dir: &std::path::Path) {
    use std::sync::atomic::{AtomicU64, Ordering};
    static WRITES: AtomicU64 = AtomicU64::new(0);
    if !WRITES.fetch_add(1, Ordering::Relaxed).is_multiple_of(64) {
        return;
    }
    let Ok(rd) = std::fs::read_dir(dir) else {
        return;
    };
    let mut entries: Vec<(std::time::SystemTime, u64, std::path::PathBuf)> = rd
        .flatten()
        .filter_map(|e| {
            let meta = e.metadata().ok()?;
            if !meta.is_file() {
                return None;
            }
            Some((meta.modified().ok()?, meta.len(), e.path()))
        })
        .collect();
    let mut total: u64 = entries.iter().map(|e| e.1).sum();
    const MAX_BYTES: u64 = 64 * 1024 * 1024;
    const MAX_FILES: usize = 8000;
    if total <= MAX_BYTES && entries.len() <= MAX_FILES {
        return;
    }
    entries.sort_by_key(|e| e.0);
    let mut count = entries.len();
    for (_, size, path) in entries {
        if total <= MAX_BYTES && count <= MAX_FILES {
            break;
        }
        if std::fs::remove_file(&path).is_ok() {
            total = total.saturating_sub(size);
            count -= 1;
        }
    }
}

fn parse(value: &Value) -> Result<Results> {
    let data = &value["data"]["assetsSearch"];
    let raw = data["items"].as_array().context("Splice 未返回采样列表")?;
    let mut ids = HashSet::new();
    let mut items = vec![];
    for v in raw.iter().take(50) {
        let id = string(v, "uuid");
        let name = string(v, "name")
            .rsplit(['/', '\\'])
            .next()
            .unwrap_or_default()
            .trim()
            .to_owned();
        if !valid_id(&id) || name.is_empty() || !ids.insert(id.clone()) {
            continue;
        }
        let pack = &v["parents"]["items"][0];
        let author = [string(pack, "name"), string(&pack["provider"], "name")]
            .into_iter()
            .filter(|v| !v.is_empty())
            .collect::<Vec<_>>()
            .join("  ·  ");
        let mut tags = vec![if v["asset_category_slug"] == "loop" {
            "loop".to_owned()
        } else {
            "one-shot".to_owned()
        }];
        for t in v["tags"].as_array().into_iter().flatten().take(32) {
            let label = string(t, "label");
            if !label.is_empty() && !tags.contains(&label) {
                tags.push(label);
            }
        }
        let mut key = string(v, "key").to_ascii_uppercase();
        if !key.is_empty() && v["chord_type"] == "minor" {
            key.push('m');
        }
        items.push(Item {
            source: Source::Splice,
            link: sample_url(&id)?.into(),
            preview: preview_url(&v["files"])
                .map(|u| u.to_string())
                .unwrap_or_default(),
            visuals: Visuals {
                cover: Graphic::from_files(&pack["files"], &id, true)
                    .or_else(|| Graphic::from_files(&v["files"], &id, true)),
                wave: Graphic::from_files(&v["files"], &id, false),
            },
            id,
            name,
            author,
            tags,
            key,
            seconds: (v["duration"].as_f64().unwrap_or(0.) / 1000.).clamp(0., 86400.) as f32,
            bpm: v["bpm"].as_f64().unwrap_or(0.).clamp(0., 999.) as f32,
            ..Default::default()
        });
    }
    ensure!(
        raw.is_empty() || !items.is_empty(),
        "Splice 采样格式发生变化，请使用官网"
    );
    let total = data["response_metadata"]["records"]
        .as_u64()
        .map_or(items.len(), |n| n as usize);
    let page = &data["pagination_metadata"];
    let current = page["currentPage"].as_u64().unwrap_or(1);
    let more = current < 500 && current < page["totalPages"].as_u64().unwrap_or(1);
    let mut facets = vec![];
    for entry in data["tag_summary"]
        .as_array()
        .into_iter()
        .flatten()
        .take(24)
    {
        let tag = &entry["tag"];
        let id = string(tag, "uuid");
        let label = string(tag, "label");
        if valid_id(&id) && !label.is_empty() && label.len() <= 64 {
            facets.push((id, label));
        }
    }
    Ok(Results {
        items,
        total,
        more,
        info: format!("Splice  ·  {}", crate::library::pretty_count(total)),
        facets,
    })
}

/// Only match a unique, indexed file from the user's chosen sync folder.
/// A duplicate name or a substantial duration mismatch requires explicit selection.
pub fn connect(items: &mut [Item], rows: &[Row], root: Option<&str>) {
    if !items
        .iter()
        .any(|i| i.source == Source::Splice && !i.id.starts_with("local-"))
    {
        return;
    }
    let mut matches: HashMap<&str, Option<&Row>> = HashMap::new();
    if let Some(root) = root.filter(|s| !s.is_empty()) {
        for row in rows
            .iter()
            .filter(|r| !r.midi && !r.missing && !r.broken && in_folder(&r.path, root))
        {
            matches
                .entry(&row.name)
                .and_modify(|r| *r = None)
                .or_insert(Some(row));
        }
    }
    for i in items
        .iter_mut()
        .filter(|i| i.source == Source::Splice && !i.id.starts_with("local-"))
    {
        i.local = None;
        i.index = 0;
        if let Some(Some(r)) = matches.get(i.name.as_str())
            && (i.seconds <= 0. || r.duration <= 0. || (i.seconds - r.duration).abs() <= 0.25)
        {
            i.local = Some(r.path.clone());
            i.index = r.id;
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::Sample;
    use std::{path::Path, sync::Arc};
    fn catalogue_item() -> Item {
        let raw = json!({"data":{"assetsSearch":{
            "response_metadata":{"records":31},"pagination_metadata":{"currentPage":1,"totalPages":2},
            "items":[{"uuid":"abc12345","name":"Foley/Lock.wav","duration":1100,"bpm":120,
                "key":"C#","chord_type":"minor","asset_category_slug":"oneshot",
                "tags":[{"label":"metal"}],"parents":{"items":[{"name":"Locks","provider":{"name":"Example"}}]}},
                {"uuid":"abc12345","name":"duplicate"},{"uuid":"../../fake","name":"untrusted"}],
            "tag_summary":[{"tag":{"uuid":"abc56789","label":"metal"}}]
        }}});
        let mut r = parse(&raw).unwrap();
        assert!(r.more && r.total == 31 && r.items.len() == 1 && r.facets[0].1 == "metal");
        r.items.remove(0)
    }
    #[test]
    fn consent_and_sample_links() -> Result<()> {
        let b = Browse {
            source: Source::Splice,
            ..Default::default()
        };
        assert!(super::super::search(&b, "").is_err());
        assert!(catalogue(&b, "official-outbound-1").is_err());
        assert!(suggestions("door", "").is_err());
        let mut item = catalogue_item();
        assert!(item.cloud_splice() && !item.looping() && item.preview.is_empty());
        assert_eq!((item.key.as_str(), item.seconds), ("C#m", 1.1));
        item.link = "https://example.com".into();
        item.preview = "https://files.lotsofsounds.com/unrelated.mp3".into();
        assert_eq!(
            item.page()?.as_str(),
            "https://splice.com/sounds/sample/abc12345"
        );
        assert!(super::super::fetch(&item, Path::new("")).is_err());
        assert!(official_page(item.page()?.as_str()));
        for bad in [
            "https://splice.com.evil.invalid/sounds/",
            "file:///etc/passwd",
            "http://splice.com/sounds/sample/abc12345",
            "https://splice.com/account",
            "https://splice.com:8080/sounds/",
            "https://fake@splice.com/sounds/",
            "https://splice.com/sounds/../login",
        ] {
            assert!(!official_page(bad));
        }
        Ok(())
    }
    #[test]
    fn splice_preview_urls_are_validated() {
        let uuid = "d0b305deaaaa6274ee6963865ca1bdfbb2561d3833f4fdde9e513ea0000000000";
        let good = format!(
            "https://spliceproduction.s3.us-west-1.amazonaws.com/audio_samples/{uuid}-scrambled/{uuid}.mp3?X-Amz-Algorithm=AWS4-HMAC-SHA256"
        );
        let files = |u: &str| json!([{"asset_file_type_slug":"preview_mp3","url":u}]);
        assert!(preview_url(&files(&good)).is_some());
        for bad in [
            "http://spliceproduction.s3.amazonaws.com/audio_samples/abc.mp3",
            "https://evil.invalid/audio_samples/abc.mp3",
            "https://user@spliceproduction.s3.amazonaws.com/audio_samples/abc.mp3",
            "https://spliceproduction.s3.us-west-1.amazonaws.com/other/abc.mp3",
            "https://spliceproduction.s3.us-west-1.amazonaws.com/audio_samples/abc.flac",
            "https://spliceproduction.s3.us-west-1.amazonaws.com:8443/audio_samples/abc.mp3",
        ] {
            assert!(preview_url(&files(bad)).is_none(), "accepted {bad}");
        }
        assert!(preview_url(&json!([{"asset_file_type_slug":"waveform"}])).is_none());
        // parse wires a valid preview into the item.
        let raw = json!({"data":{"assetsSearch":{
            "response_metadata":{"records":1},"pagination_metadata":{"currentPage":1,"totalPages":1},
            "items":[{"uuid":"abc12345","name":"Lock.wav","duration":1100,
                "files":[{"asset_file_type_slug":"preview_mp3","url":good}]}]
        }}});
        let r = parse(&raw).unwrap();
        assert_eq!(r.items[0].preview, good);
    }

    #[test]
    fn splice_preview_descramble_roundtrip() {
        // A payload that is already a plain MP3 passes through untouched.
        let mut plain = vec![0xffu8, 0xfb];
        plain.extend((0..64u8).collect::<Vec<_>>());
        assert_eq!(descramble_preview(&plain).unwrap(), plain);
        // Build a scrambled container from plain audio: payload regions
        // [0, size) and [2*size, 3*size) are XOR-cycled with the key.
        let key: Vec<u8> = b"965e7143-0d74-af80".to_vec();
        let size = 8usize;
        let mut payload = plain.clone();
        let scramble = |audio: &mut [u8], start: usize, end: usize| {
            let end = end.min(audio.len());
            for (offset, byte) in audio[start..end].iter_mut().enumerate() {
                *byte ^= key[offset % key.len()];
            }
        };
        scramble(&mut payload, 0, size);
        scramble(&mut payload, size * 2, size * 3);
        let mut raw = vec![b's', b'p'];
        raw.extend_from_slice(&(size as u64).to_le_bytes());
        raw.extend_from_slice(&key);
        raw.extend_from_slice(&payload);
        assert_eq!(descramble_preview(&raw).unwrap(), plain);
        assert!(descramble_preview(&raw[..20]).is_err());
        assert!(descramble_preview(b"xx..............................").is_err());
        let mut oversized = vec![b's', b'p'];
        oversized.extend_from_slice(&u64::MAX.to_le_bytes());
        oversized.extend_from_slice(&key);
        oversized.extend_from_slice(&[0u8; 64]);
        assert!(descramble_preview(&oversized).is_err());
    }

    #[test]
    fn local_favorite_to_stack_without_network_or_copy() -> Result<()> {
        use crate::{
            audio::Clip,
            fixture::Lcg,
            online::{Saved, archive, prepare_with_refresh},
            studio::{Asset, Kind, Project},
        };
        let dir = tempfile::tempdir()?;
        let file = dir.path().join("Lock.wav");
        let clip = Clip::probe(Lcg(17));
        clip.save(&file)?;
        let mut item = catalogue_item();
        item.seconds = clip.duration();
        let sample = Arc::new(Sample {
            id: 7,
            path: file.to_string_lossy().into_owned(),
            name: item.name.clone(),
            duration: item.seconds,
            ..Default::default()
        });
        let rows = [sample.clone()];
        let mut saved = Saved::default();
        saved.toggle(&item);
        let mut restored: Saved = serde_json::from_str(&serde_json::to_string(&saved)?)?;
        connect(&mut restored.favorites, &rows, dir.path().to_str());
        let matched = &restored.favorites[0];
        assert_eq!(matched.index, sample.id);
        assert!(!matched.cloud_splice() && restored.starred(&item));
        let cache = dir.path().join("unused");
        let ready = prepare_with_refresh(matched.clone(), &cache, "")?;
        assert!(!ready.wave.is_empty());
        assert_eq!(archive(&ready, &cache, &rows)?, (file.clone(), true));
        assert!(!cache.exists());
        let mut project = Project::new(Kind::Stack);
        project.assign(0, Asset::from(sample.as_ref()))?;
        project.tracks[0].locked = true;
        assert!(project.assign(0, Asset::default()).is_err());
        assert_eq!(project.tracks[0].asset.as_ref().unwrap().path, sample.path);
        std::fs::remove_file(file)?;
        assert!(prepare_with_refresh(matched.clone(), &cache, "").is_err());
        Ok(())
    }
    #[test]
    fn graphics_reject_foreign_files() {
        for u in [
            "http://spliceblob.splice.com/audio_samples/abc12345.wv.json",
            "https://spliceblob.splice.com/audio_samples/abc12345.wav",
            "https://example.org/audio_samples/abc12345.wv.json",
            "https://spliceblob.splice.com/audio_samples/other.wv.json",
        ] {
            let files = json!([{"asset_file_type_slug":"waveform","url":u}]);
            assert!(Graphic::from_files(&files, "abc12345", false).is_none());
        }
        let files = json!([{"asset_file_type_slug":"waveform","url":"https://spliceblob.splice.com/audio_samples/abc12345.wv.json?temp=hidden"}]);
        let g = Graphic::from_files(&files, "abc12345", false).unwrap();
        assert!(g.load("").is_err());
        assert!(!format!("{g:?}").contains("hidden"));
        let item = Item {
            visuals: Visuals {
                cover: None,
                wave: Some(g),
            },
            ..Default::default()
        };
        assert!(!serde_json::to_string(&item).unwrap().contains("hidden"));
    }
    #[test]
    fn cover_urls_request_small_thumbnails() {
        let files = json!([{"asset_file_type_slug":"cover_image","url":"https://splice-res.cloudinary.com/image/upload/f_auto,q_auto,w_auto/c_limit,w_450/v1504041251/1504041251.jpg"}]);
        let cover = Graphic::from_files(&files, "abc12345", true).unwrap();
        let thumb = cover.thumb_url().expect("thumbnail url");
        assert_eq!(thumb.scheme(), "https");
        assert_eq!(thumb.host_str(), Some("splice-res.cloudinary.com"));
        assert!(
            thumb
                .path()
                .starts_with("/image/upload/w_144,h_144,c_fill,q_auto,f_auto/"),
            "{}",
            thumb.path()
        );
        assert!(thumb.path().ends_with("/v1504041251/1504041251.jpg"));

        let wave_files = json!([{"asset_file_type_slug":"waveform","url":"https://spliceblob.splice.com/audio_samples/abc12345.wv.json"}]);
        let wave = Graphic::from_files(&wave_files, "abc12345", false).unwrap();
        assert!(wave.thumb_url().is_none());
    }

    #[test]
    fn cached_graphics_load_without_network() {
        let dir = tempfile::tempdir().unwrap();
        let wave_files = json!([{"asset_file_type_slug":"waveform","url":"https://spliceblob.splice.com/audio_samples/abc12345.wv.json"}]);
        let wave = Graphic::from_files(&wave_files, "abc12345", false).unwrap();
        std::fs::write(dir.path().join(wave.cache_name()), b"[0.5,-0.25,0.25]").unwrap();
        match wave.load_cached(CONSENT, Some(dir.path())).unwrap() {
            Pixels::Wave(values) => assert_eq!(&*values, &[1.0, 0.5, 0.5]),
            Pixels::Cover(_) => panic!("expected waveform peaks"),
        }

        let cover_files = json!([{"asset_file_type_slug":"cover_image","url":"https://splice-res.cloudinary.com/image/upload/f_auto,q_auto,w_auto/c_limit,w_450/v1504041251/1504041251.jpg"}]);
        let cover = Graphic::from_files(&cover_files, "abc12345", true).unwrap();
        let pixels = image::RgbaImage::from_pixel(144, 144, image::Rgba([220, 40, 30, 255]));
        let mut png = std::io::Cursor::new(Vec::new());
        image::DynamicImage::ImageRgba8(pixels)
            .write_to(&mut png, image::ImageFormat::Png)
            .unwrap();
        std::fs::write(dir.path().join(cover.cache_name()), png.into_inner()).unwrap();
        match cover.load_cached(CONSENT, Some(dir.path())).unwrap() {
            Pixels::Cover(image) => {
                assert_eq!((image.width(), image.height()), (144, 144));
                assert_eq!(image.get_pixel(0, 0), &image::Rgba([220, 40, 30, 255]));
            }
            Pixels::Wave(_) => panic!("expected cover image"),
        }
    }

    #[test]
    fn search_filters_and_unique_local_files() {
        let b = Browse {
            source: Source::Splice,
            page: 2,
            kind: 2,
            order: 6,
            key: "C#m".into(),
            min: 130,
            max: 100,
            splice_tags: vec![("abc56789".into(), "metal".into())],
            ..Default::default()
        };
        let v = variables(&b);
        assert_eq!(
            v,
            json!({"page":2,"kind":"oneshot","low":100,"high":130,"sort":"bpm","order":"ASC",
            "text":null,"mode":"minor","root":"C#","tags":["abc56789"],"seed":null})
        );
        let mut items = vec![catalogue_item()];
        let file = |id, dir: &str, duration| {
            Arc::new(Sample {
                id,
                path: format!("{dir}/Lock.wav"),
                name: "Lock.wav".into(),
                duration,
                ..Default::default()
            })
        };
        let one = file(42, "/demo/Splice", 1.1);
        let other = file(43, "/demo/Splice-old", 1.1);
        let root = Some("/demo/Splice");
        connect(&mut items, &[one.clone(), other], root);
        assert_eq!(items[0].index, 42);
        connect(
            &mut items,
            &[one.clone(), file(44, "/demo/Splice/other", 1.1)],
            root,
        );
        assert!(items[0].cloud_splice());
        connect(&mut items, &[file(48, "/demo/Splice", 5.3)], root);
        assert!(items[0].cloud_splice());
        connect(&mut items, &[one], None);
        assert!(items[0].cloud_splice());
    }
    #[test]
    #[ignore = "Requires Splice's public metadata service, no audio"]
    fn live_splice_metadata() -> Result<()> {
        let q = Browse {
            source: Source::Splice,
            text: "door click".into(),
            page: 1,
            kind: 2,
            ..Default::default()
        };
        let r = catalogue(&q, CONSENT)?;
        assert!(r.total > 0 && !r.items.is_empty());
        assert!(r.items.iter().all(|i| i.cloud_splice()
            && !i.looping()
            && i.preview.is_empty()
            && official_page(&i.link)));
        eprintln!(
            "{} records, {} on page one, {} facets",
            r.total,
            r.items.len(),
            r.facets.len()
        );
        let v = &r.items[0].visuals;
        assert!(matches!(
            v.cover.as_ref().context("expected cover")?.load(CONSENT)?,
            Pixels::Cover(_)
        ));
        assert!(matches!(
            v.wave.as_ref().context("expected peaks")?.load(CONSENT)?,
            Pixels::Wave(_)
        ));
        let terms = suggestions("door", CONSENT)?;
        eprintln!("{} suggestions", terms.len());
        if r.more {
            let mut b = q.clone();
            b.page = 2;
            let second = catalogue(&b, CONSENT)?;
            assert!(!second.items.is_empty());
            assert_ne!(r.items[0].id, second.items[0].id);
        }
        if let Some(t) = r.facets.first() {
            let mut b = q;
            b.splice_tags.push(t.clone());
            let tagged = catalogue(&b, CONSENT)?;
            assert!(tagged.total > 0 && tagged.total <= r.total);
        }
        Ok(())
    }
}

//! Batch delivery, metering, non-destructive naming and engine asset folders.
use crate::{
    audio::{Clip, atomic_file},
    library::{Row, Sample},
    studio::safe_name,
};
use anyhow::{Context, Result, ensure};
use ebur128::{EbuR128, Mode};
use lofty::file::AudioFile;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    fs::{self, File},
    io::{self, Write},
    path::{Path, PathBuf},
    sync::{
        LazyLock,
        atomic::{AtomicBool, Ordering},
    },
};

#[derive(Deserialize)]
pub struct Category {
    pub code: String,
    pub zh: String,
    pub name: String,
    pub hints: String,
    #[serde(default)]
    pub subs: Vec<Category>,
}
pub static TAXONOMY: LazyLock<Vec<Category>> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../assets/ucs.json")).expect("built-in categories")
});
#[derive(Clone, Debug, Default, Serialize)]
pub struct Class {
    pub cat: String,
    pub sub: String,
    pub title: String,
}
impl Class {
    pub fn code(&self) -> String {
        if self.sub.is_empty() {
            self.cat.clone()
        } else {
            format!("{}_{}", self.cat, self.sub)
        }
    }
}
pub fn classify(r: &Sample, forced: &str) -> Class {
    let tags = r
        .labels()
        .find_map(|s| s.strip_prefix("UCS:"))
        .unwrap_or_default();
    let code = if forced.is_empty() { tags } else { forced };
    let plain = format!(" {} {} ", r.title(), r.tags)
        .to_lowercase()
        .replace(['_', '-', '.'], " ");
    let mut found = Class {
        cat: "SFX".into(),
        sub: String::new(),
        title: "Unclassified".into(),
    };
    let mut best = 0;
    let score = |c: &Category| {
        let mut n = 0;
        if plain.contains(&c.zh) || plain.contains(&format!(" {} ", c.name.to_lowercase())) {
            n += 6
        }
        for w in c.hints.split([',', ' ']).filter(|s| {
            s.len() > 2 && !matches!(*s, "and" | "the" | "sound" | "with" | "from" | "on")
        }) {
            if plain.contains(&format!(" {w} ")) {
                n += 1;
            }
        }
        n
    };
    for cat in TAXONOMY.iter() {
        let value = |sub: Option<&Category>| Class {
            cat: cat.code.clone(),
            sub: sub
                .map_or("", |s| {
                    s.code
                        .strip_prefix(&cat.code)
                        .unwrap_or(&s.code)
                        .trim_start_matches('_')
                })
                .into(),
            title: sub.unwrap_or(cat).name.clone(),
        };
        if code == cat.code {
            return value(None);
        }
        let base = score(cat);
        if base > best {
            best = base;
            found = value(None);
        }
        for sub in &cat.subs {
            if code == sub.code {
                return value(Some(sub));
            }
            let rank = base + score(sub);
            if rank > best && rank >= 2 {
                best = rank;
                found = value(Some(sub));
            }
        }
    }
    found
}
#[derive(Debug, Clone, Default, Serialize)]
pub struct Quality {
    pub id: i64,
    pub file: String,
    pub rate: u32,
    pub bits: Option<u8>,
    pub channels: u16,
    pub duration: f32,
    pub peak_db: Option<f64>,
    pub true_peak_db: Option<f64>,
    pub lufs: Option<f64>,
    pub dc: f64,
    pub silence_head: f32,
    pub silence_tail: f32,
    pub fault: Vec<String>,
    pub warnings: Vec<String>,
}
fn db(peak: f64) -> Option<f64> {
    (peak > 0. && peak.is_finite()).then(|| 20. * peak.log10())
}
pub(crate) fn meter(clip: &Clip, mono: bool) -> Result<(Option<f64>, Option<f64>)> {
    let mut meter = EbuR128::new(
        if mono { 1 } else { 2 },
        clip.rate,
        Mode::I | Mode::TRUE_PEAK,
    )?;
    for chunk in clip.data.chunks(8192) {
        if mono {
            let mut mono = [0f32; 8192];
            for (x, s) in mono.iter_mut().zip(chunk) {
                *x = (s[0] + s[1]) * 0.5;
            }
            meter.add_frames_f32(&mono[..chunk.len()])?;
        } else {
            meter.add_frames_f32(chunk.as_flattened())?;
        }
    }
    let lu = meter.loudness_global().ok().filter(|v| v.is_finite());
    let mut peak = meter.true_peak(0)?;
    if !mono {
        peak = peak.max(meter.true_peak(1)?);
    }
    Ok((lu, db(peak)))
}
pub fn quality(r: &Sample) -> Quality {
    let mut q = Quality {
        id: r.id,
        file: r.name.clone(),
        channels: r.channels,
        rate: r.rate,
        duration: r.duration,
        ..Default::default()
    };
    if r.name.to_ascii_uppercase().contains("FINAL") {
        q.warnings.push("命名含 FINAL，建议标注版本".into());
    }
    if r.midi {
        if let Err(e) = crate::midi::Song::load(r.file()) {
            q.fault.push(e.to_string());
        }
        return q;
    }
    if r.duration > 1200. {
        q.warnings.push("超过 20 分钟，跳过离线测量".into());
        return q;
    }
    let clip = match Clip::load(r.file()) {
        Ok(c) if !c.is_empty() => c,
        Ok(_) => {
            q.fault.push("音频为空".into());
            return q;
        }
        Err(e) => {
            q.fault.push(format!("{e:#}"));
            return q;
        }
    };
    q.rate = clip.rate;
    q.duration = clip.duration();
    if let Ok(file) = lofty::read_from_path(r.file()) {
        q.bits = file.properties().bit_depth();
        q.channels = file.properties().channels().map_or(q.channels, u16::from);
    }
    let mut first = None;
    let mut last = 0;
    let mut peak = 0f64;
    let mut dc = [0f64; 2];
    for (i, frame) in clip.data.iter().enumerate() {
        let amp = f64::from(frame[0].abs().max(frame[1].abs()));
        peak = peak.max(amp);
        if amp >= 0.001 {
            first.get_or_insert(i);
            last = i + 1;
        }
        dc[0] += f64::from(frame[0]);
        dc[1] += f64::from(frame[1]);
    }
    q.silence_head = first.unwrap_or(clip.len()) as f32 / q.rate as f32;
    q.silence_tail = (clip.len() - last) as f32 / q.rate as f32;
    q.peak_db = db(peak);
    q.dc = dc[0].abs().max(dc[1].abs()) / clip.len() as f64;
    match meter(&clip, q.channels == 1) {
        Ok((lu, tp)) => {
            q.lufs = lu;
            q.true_peak_db = tp;
        }
        Err(e) => q.warnings.push(format!("无法测量响度 · {e}")),
    }
    if q.rate != 48000 {
        q.warnings.push(format!("{} Hz，建议 48 kHz", q.rate));
    }
    if let Some(bits) = q.bits
        && bits < 24
    {
        q.warnings.push(format!("{bits} bit，低于 24 bit 目标"));
    }
    if q.channels > 1 && q.duration < 1.2 {
        q.warnings.push("短音效可考虑单声道".into());
    }
    if q.dc > 0.01 {
        q.warnings.push(format!("直流偏移 {:.3}", q.dc));
    }
    if first.is_none() {
        q.fault.push("整段低于 −60 dBFS".into());
    }
    if peak >= 1. {
        q.fault.push("采样峰值达到 0 dBFS".into());
    } else if q.true_peak_db.is_some_and(|v| v > 0.) {
        q.warnings.push("真峰值超过 0 dBTP".into());
    }
    if q.silence_head > 0.1 {
        q.warnings
            .push(format!("前导静音 {:.0} ms", q.silence_head * 1000.));
    }
    if q.silence_tail > 0.5 {
        q.warnings
            .push(format!("尾部静音 {:.0} ms", q.silence_tail * 1000.));
    }
    if let Some(lu) = q.lufs
        && (lu + 18.).abs() > 6.
    {
        q.warnings
            .push(format!("综合响度 {lu:.1} LUFS，偏离 −18 超过 6 LU"));
    }
    q
}
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum Target {
    #[default]
    Folder,
    Zip,
    Unity,
    Unreal,
    Godot,
    Json,
    Csv,
    Playlist,
}
impl Target {
    pub fn prefix(self) -> &'static str {
        match self {
            Self::Unity => "Assets/Audio/SFX",
            Self::Unreal => "Content/Audio/SFX",
            Self::Godot => "assets/audio/sfx",
            _ => "",
        }
    }
    pub fn ext(self) -> &'static str {
        match self {
            Self::Zip => "zip",
            Self::Json => "json",
            Self::Csv => "csv",
            Self::Playlist => "m3u8",
            _ => "",
        }
    }
}
#[derive(Clone, Debug, PartialEq)]
pub struct Delivery {
    pub target: Target,
    pub rename: bool,
    pub template: String,
    pub ucs: String,
    pub material: String,
    pub action: String,
    pub wav: bool,
    pub rate: u32,
    pub bits: u16,
    pub mono: bool,
    pub trim: bool,
    pub dc: bool,
    pub normalize: bool,
    pub loudness: f32,
    pub speed: f32,
    pub pitch: f32,
}
impl Default for Delivery {
    fn default() -> Self {
        Self {
            target: Target::Folder,
            rename: false,
            template: "{CAT}_{SUB}_{VAR}_{CHANNEL}".into(),
            ucs: String::new(),
            material: String::new(),
            action: String::new(),
            wav: false,
            rate: 48000,
            bits: 24,
            mono: false,
            trim: false,
            dc: false,
            normalize: false,
            loudness: -18.,
            speed: 1.,
            pitch: 0.,
        }
    }
}
fn portable(s: &str) -> String {
    let mut value = safe_name(s);
    let first = value
        .split('.')
        .next()
        .unwrap_or_default()
        .to_ascii_uppercase();
    if ["CON", "PRN", "AUX", "NUL", "CLOCK$"].contains(&first.as_str())
        || ["COM", "LPT"].iter().any(|p| {
            first
                .strip_prefix(p)
                .is_some_and(|x| x.len() == 1 && x.chars().all(|c| c.is_ascii_digit()))
        })
    {
        value.insert(0, '_');
    }
    value
}
impl Delivery {
    pub fn name(&self, r: &Sample, i: usize, c: &Class) -> String {
        let convert = self.wav && !r.midi;
        let rate = if convert { self.rate } else { r.rate };
        let ext = if convert { "wav" } else { r.format() };
        let mut title = r.title().to_owned();
        if self.rename {
            let channels = if convert && self.mono || r.channels == 1 {
                "MONO"
            } else {
                "STEREO"
            };
            let variant = format!("{:02}", i + 1);
            let hz = if rate == 0 {
                String::new()
            } else {
                format!("{}K", rate / 1000)
            };
            let tempo = if r.bpm > 0. { r.tempo() } else { String::new() };
            let replacements = [
                ("name", r.title()),
                ("category", r.category_name()),
                ("key", &r.key),
                ("bpm", &tempo),
                ("index", &variant),
                ("VAR", &variant),
                ("CAT", &c.cat),
                ("SUB", &c.sub),
                ("CHANNEL", channels),
                ("RATE", &hz),
                ("MATERIAL", &self.material),
                ("ACTION", &self.action),
            ];
            title = self.template.clone();
            for (key, value) in replacements {
                title = title.replace(&format!("{{{key}}}"), value);
            }
            while title.contains("__") {
                title = title.replace("__", "_");
            }
            title = title.trim_matches(['_', ' ']).to_owned();
        }
        let title = portable(&title);
        if ext.is_empty() {
            title
        } else {
            format!("{title}.{}", portable(ext))
        }
    }
    fn process(&self, r: &Sample) -> Result<Clip> {
        ensure!(r.duration <= 1200., "音频超过 20 分钟，建议按原文件交付");
        let mut clip = Clip::load(r.file())?.at_rate(self.rate)?;
        if self.dc || self.mono {
            let data = std::sync::Arc::make_mut(&mut clip.data);
            let mut dc = [0f64; 2];
            if self.dc {
                for x in data.iter() {
                    dc[0] += x[0] as f64;
                    dc[1] += x[1] as f64;
                }
                dc[0] /= data.len().max(1) as f64;
                dc[1] /= data.len().max(1) as f64;
            }
            for frame in data {
                frame[0] -= dc[0] as f32;
                frame[1] -= dc[1] as f32;
                if self.mono {
                    *frame = [(frame[0] + frame[1]) * 0.5; 2];
                }
            }
        }
        if self.trim {
            let lit = |s: &[f32; 2]| s[0].abs().max(s[1].abs()) >= 0.001;
            let first = clip
                .data
                .iter()
                .position(lit)
                .context("没有可用的非静音片段")?;
            let last = clip.data.iter().rposition(lit).unwrap_or(first) + 1;
            let pad = self.rate as usize / 500;
            clip = Clip::new(
                clip.data[first.saturating_sub(pad)..(last + pad).min(clip.len())].to_vec(),
                clip.rate,
            );
        }
        clip = clip.tempo_pitch(self.speed, self.pitch)?;
        if self.normalize {
            let (lu, tp) = meter(&clip, self.mono)?;
            let target = lu.map_or(f64::INFINITY, |v| f64::from(self.loudness) - v);
            let db = target
                .min(-1. - tp.context("静音文件无法归一化")?)
                .clamp(-50., 30.);
            let gain = 10f64.powf(db / 20.) as f32;
            for v in std::sync::Arc::make_mut(&mut clip.data)
                .iter_mut()
                .flatten()
            {
                *v *= gain;
            }
        }
        Ok(clip)
    }
    pub fn write(&self, r: &Sample, mut w: impl Write) -> Result<()> {
        if !self.wav || r.midi {
            io::copy(&mut File::open(r.file())?, &mut w)?;
            return Ok(());
        }
        let clip = self.process(r)?;
        pcm(&clip, self.bits, self.mono, w)
    }
}
pub fn pcm(clip: &Clip, bits: u16, mono: bool, mut w: impl Write) -> Result<()> {
    ensure!(
        matches!(bits, 16 | 24) && clip.rate > 0 && clip.rate <= 768000,
        "不支持的导出参数"
    );
    let ch = if mono { 1u16 } else { 2 };
    let width = bits / 8;
    let align = ch * width;
    ensure!(
        clip.len() <= ((u32::MAX - 37) / align as u32) as usize,
        "导出文件过大"
    );
    let len = clip.len() as u32 * align as u32;
    w.write_all(b"RIFF")?;
    w.write_all(&(36 + len + (len % 2)).to_le_bytes())?;
    w.write_all(b"WAVEfmt ")?;
    w.write_all(&16u32.to_le_bytes())?;
    w.write_all(&1u16.to_le_bytes())?;
    w.write_all(&ch.to_le_bytes())?;
    w.write_all(&clip.rate.to_le_bytes())?;
    w.write_all(&(clip.rate * align as u32).to_le_bytes())?;
    w.write_all(&align.to_le_bytes())?;
    w.write_all(&bits.to_le_bytes())?;
    w.write_all(b"data")?;
    w.write_all(&len.to_le_bytes())?;
    let f = (1u32 << (bits - 1)) as f32;
    let mut block = [0u8; 12288];
    for frames in clip.data.chunks(2048) {
        let mut i = 0;
        for frame in frames {
            for n in 0..ch {
                let signal = if mono {
                    (frame[0] + frame[1]) * 0.5
                } else {
                    frame[n as usize]
                };
                let val = (signal * f).round().clamp(-f, f - 1.) as i32;
                block[i..i + width as usize].copy_from_slice(&val.to_le_bytes()[..width as usize]);
                i += width as usize;
            }
        }
        w.write_all(&block[..i])?;
    }
    if len % 2 == 1 {
        w.write_all(&[0])?;
    }
    Ok(())
}
#[derive(Serialize)]
pub struct Item {
    pub id: i64,
    pub file: String,
    pub source: String,
    pub ucs: String,
    pub name: String,
    pub duration: f32,
    pub rate: u32,
    pub bpm: f32,
    pub key: String,
    pub tags: String,
}
fn unique(name: &str, index: &mut HashSet<String>, root: Option<&Path>) -> String {
    let mut result = name.to_owned();
    let mut count = 2;
    let (title, ext) = name.rsplit_once('.').unwrap_or((name, ""));
    while root.is_some_and(|p| p.join(&result).exists()) || !index.insert(result.to_lowercase()) {
        result = if ext.is_empty() {
            format!("{title}_{count}")
        } else {
            format!("{title}_{count}.{ext}")
        };
        count += 1;
    }
    result
}
fn csv(s: &str) -> String {
    let escape = if s.trim_start().starts_with(['=', '+', '-', '@']) {
        "'"
    } else {
        ""
    };
    format!("\"{escape}{}\"", s.replace('"', "\"\""))
}
fn new_file(
    path: &Path,
    f: impl FnOnce(&mut io::BufWriter<&mut File>) -> Result<()>,
) -> Result<()> {
    let parent = path.parent().context("找不到目标目录")?;
    let mut tmp = tempfile::NamedTempFile::new_in(parent)?;
    {
        let mut w = io::BufWriter::with_capacity(131072, tmp.as_file_mut());
        f(&mut w)?;
        w.flush()?;
    }
    tmp.persist_noclobber(path)?;
    Ok(())
}
fn directory(root: &Path, relative: &Path) -> Result<PathBuf> {
    let mut p = root.to_owned();
    for part in relative.components() {
        let std::path::Component::Normal(value) = part else {
            anyhow::bail!("无效的导出目录")
        };
        p.push(value);
        if !p.exists() {
            fs::create_dir(&p)?;
        }
        ensure!(
            fs::symlink_metadata(&p)?.is_dir() && p.canonicalize()?.starts_with(root),
            "目标目录包含无法安全使用的链接"
        );
    }
    Ok(p)
}
impl Delivery {
    pub fn plan(&self, rows: &[Row], root: Option<&Path>) -> Vec<Item> {
        let mut names = HashSet::new();
        let prefix = self.target.prefix();
        rows.iter()
            .enumerate()
            .map(|(i, r)| {
                let class = classify(r, &self.ucs);
                let target = self.name(r, i, &class);
                let file = if prefix.is_empty() {
                    target
                } else if class.cat == "SFX" {
                    format!("{prefix}/Unclassified/{target}")
                } else {
                    format!(
                        "{prefix}/{}/{}/{target}",
                        portable(&class.cat),
                        portable(&class.title)
                    )
                };
                let file = unique(&file, &mut names, root);
                Item {
                    id: r.id,
                    file,
                    source: r.path.clone(),
                    ucs: class.code(),
                    name: r.name.clone(),
                    duration: r.duration,
                    rate: if self.wav && !r.midi {
                        self.rate
                    } else {
                        r.rate
                    },
                    bpm: r.bpm,
                    key: r.key.clone(),
                    tags: r.tags.clone(),
                }
            })
            .collect()
    }
    pub fn deliver(
        &self,
        rows: &[Row],
        path: &Path,
        cancel: &AtomicBool,
        progress: impl Fn(usize),
    ) -> Result<PathBuf> {
        ensure!(!rows.is_empty(), "没有待导出的采样");
        ensure!(
            !rows.iter().any(|s| s.file() == path),
            "导出位置与原始文件相同"
        );
        let is_folder = self.target.ext().is_empty();
        let root = if is_folder {
            fs::canonicalize(path)?
        } else {
            path.to_owned()
        };
        let list = self.plan(rows, is_folder.then_some(root.as_path()));
        let descriptor = |w: &mut dyn Write| -> Result<()> {
            #[derive(Serialize)]
            struct Manifest<'a> {
                format: String,
                version: u8,
                files: &'a [Item],
            }
            serde_json::to_writer_pretty(
                w,
                &Manifest {
                    format: format!("{:?}", self.target),
                    version: 1,
                    files: &list,
                },
            )?;
            Ok(())
        };
        let check = || -> Result<()> {
            ensure!(!cancel.load(Ordering::Acquire), "导出已取消");
            Ok(())
        };
        check()?;
        if is_folder {
            let dir = directory(&root, Path::new(self.target.prefix()))?;
            let label = unique("manifest.json", &mut HashSet::new(), Some(&dir));
            let manifest = dir.join(label);
            let mut created = Vec::new();
            let result = (|| -> Result<()> {
                for (i, (r, item)) in rows.iter().zip(&list).enumerate() {
                    check()?;
                    let dest = root.join(&item.file);
                    let sub = Path::new(&item.file).parent().context("文件名无效")?;
                    directory(&root, sub)?;
                    new_file(&dest, |w| self.write(r, w))
                        .with_context(|| format!("无法写入 {}", dest.display()))?;
                    created.push(dest);
                    progress(i + 1);
                }
                new_file(&manifest, |w| descriptor(w))
            })();
            if let Err(e) = result {
                for f in created {
                    let _ = fs::remove_file(f);
                }
                return Err(e);
            }
            return Ok(manifest);
        }
        atomic_file(path, |w| {
            match self.target {
                Target::Zip => {
                    let mut zip = zip::ZipWriter::new(w);
                    let options = zip::write::SimpleFileOptions::default()
                        .compression_method(zip::CompressionMethod::Stored)
                        .large_file(true);
                    for (i, (r, item)) in rows.iter().zip(&list).enumerate() {
                        check()?;
                        zip.start_file(&item.file, options)?;
                        self.write(r, &mut zip)?;
                        progress(i + 1);
                    }
                    zip.start_file("manifest.json", options)?;
                    descriptor(&mut zip)?;
                    zip.finish()?;
                }
                Target::Json => descriptor(w)?,
                Target::Csv => {
                    writeln!(w, "\u{feff}id,name,path,duration,bpm,key,rate,tags,ucs")?;
                    for item in &list {
                        check()?;
                        writeln!(
                            w,
                            "{},{},{},{:.4},{:.2},{},{},{},{}",
                            item.id,
                            csv(&item.name),
                            csv(&item.source),
                            item.duration,
                            item.bpm,
                            csv(&item.key),
                            item.rate,
                            csv(&item.tags),
                            csv(&item.ucs)
                        )?;
                    }
                }
                Target::Playlist => {
                    writeln!(w, "#EXTM3U")?;
                    for s in rows {
                        check()?;
                        writeln!(
                            w,
                            "#EXTINF:{},{}\n{}",
                            s.duration.round(),
                            s.name.replace(['\r', '\n'], ""),
                            s.path.replace(['\r', '\n'], "")
                        )?;
                    }
                }
                _ => unreachable!(),
            }
            Ok(())
        })?;
        Ok(path.to_owned())
    }
}
impl crate::store::Store {
    pub fn tag_ucs(&mut self, rows: &[Row], code: &str) -> Result<usize> {
        let mut count = 0;
        let tx = self.db.transaction()?;
        for r in rows {
            let c = classify(r, code);
            if code.is_empty() && c.cat == "SFX" {
                continue;
            }
            let mut labels = r
                .labels()
                .filter(|s| !s.starts_with("UCS:"))
                .map(str::to_owned)
                .collect::<Vec<_>>();
            if code != "clear" {
                labels.push(format!("UCS:{}", c.code()));
            }
            count += tx
                .prepare_cached("UPDATE media SET tags=?,custom=custom|4 WHERE id=?")?
                .execute(rusqlite::params![labels.join(", "), r.id])?;
        }
        tx.commit()?;
        self.refresh()?;
        Ok(count)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    fn sample(dir: &Path, name: &str) -> Result<Row> {
        let p = dir.join(name);
        let mut frames = vec![[0., 0.]; 96000];
        frames[12000..47000].copy_from_slice(&Clip::probe(crate::fixture::Lcg(2)).data[..35000]);
        Clip::new(frames, 48000).save(&p)?;
        let r = Sample {
            path: p.to_string_lossy().into(),
            name: name.into(),
            duration: 2.,
            channels: 2,
            rate: 48000,
            ..Default::default()
        };
        Ok(std::sync::Arc::new(r))
    }
    #[test]
    fn metering_and_batch_delivery() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let r = sample(temp.path(), "metal_hit_FINAL.wav")?;
        let q = quality(&r);
        assert!(q.fault.is_empty());
        assert!(q.lufs.is_some());
        assert!(q.true_peak_db.is_some());
        assert_eq!(q.bits, Some(16));
        assert!(q.silence_head >= 0.25 && q.silence_tail >= 1.);
        assert!(q.warnings.len() >= 4);
        let mut options = Delivery {
            target: Target::Unity,
            wav: true,
            mono: true,
            trim: true,
            normalize: true,
            rename: true,
            ucs: "IMPACT_METAL_HIT".into(),
            ..Default::default()
        };
        let rows = vec![r.clone(), r.clone()];
        let cancel = AtomicBool::new(false);
        let path = options.deliver(&rows, temp.path(), &cancel, |_| {})?;
        let v: serde_json::Value = serde_json::from_reader(File::open(&path)?)?;
        let out = temp.path().join(v["files"][0]["file"].as_str().unwrap());
        assert!(out.ends_with("Assets/Audio/SFX/IMPACT/Metal Hit/IMPACT_METAL_HIT_01_MONO.wav"));
        let audio = lofty::read_from_path(out)?;
        assert_eq!(audio.properties().bit_depth(), Some(24));
        assert_eq!(audio.properties().channels(), Some(1));
        assert!(audio.properties().duration().as_secs_f32() < 1.);
        let path2 = options.deliver(&rows, temp.path(), &cancel, |_| {})?;
        assert_ne!(path, path2);
        options.target = Target::Zip;
        options.template = "../CON".into();
        let z = options.deliver(&rows, &temp.path().join("files.zip"), &cancel, |_| {})?;
        let zip = zip::ZipArchive::new(File::open(z)?)?;
        assert_eq!(zip.len(), 3);
        assert!(
            zip.file_names()
                .all(|name| !name.contains('/') && !name.starts_with('.'))
        );
        assert_eq!(fs::metadata(r.file())?.len(), 96000 * 4 + 44);
        Ok(())
    }
    #[test]
    fn duplicate_files_and_cancel_are_safe() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let r = sample(dir.path(), "ambient.wav")?;
        let cancelled = AtomicBool::new(false);
        let result = Delivery::default().deliver(&[r.clone(), r], dir.path(), &cancelled, |_| {
            cancelled.store(true, Ordering::Release)
        });
        assert!(result.is_err());
        assert!(dir.path().join("ambient.wav").is_file());
        assert!(!dir.path().join("ambient_2.wav").exists());
        assert_eq!(TAXONOMY.len(), 8);
        assert_eq!(TAXONOMY.iter().map(|c| c.subs.len()).sum::<usize>(), 40);
        Ok(())
    }
}

//! Optional, local sentence-transformers/all-MiniLM-L6-v2 inference.
//! Only the pinned vocabulary and tensor data are read. No Python, JS, custom model
//! code, network calls during inference, padding between examples or paths in queries.
use crate::{library::Sample, store};
use anyhow::{Context, Result, ensure};
use safetensors::{Dtype, SafeTensors};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    io::{Read, Write},
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
};
use unicode_normalization::{UnicodeNormalization, char::is_combining_mark};
pub const DIM: usize = 384;
pub const MODEL: &str = "all-MiniLM-L6-v2";
pub const CARD: &str = "https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2";
const REV: &str = "1110a243fdf4706b3f48f1d95db1a4f5529b4d41";
const FILES: [(&str, u64, &str); 2] = [
    (
        "vocab.txt",
        231508,
        "07eced375cec144d27c900241f3e339478dec958f92fddbc551f295c992038a3",
    ),
    (
        "model.safetensors",
        90868376,
        "53aa51172d142c89d9012cce15ae4d6cc0ca6895895114379cacb4fab128d9db",
    ),
];
const HEAD: usize = 32;
const FF: usize = 1536;
const MAX_TOKENS: usize = 256;
const BATCH_TOKENS: usize = 512;
fn data(dir: &Path, info: (&str, u64, &str)) -> Result<Vec<u8>> {
    let (file, size, sum) = info;
    let path = dir.join(file);
    let input = std::fs::File::open(&path).with_context(|| format!("找不到 {}", path.display()))?;
    ensure!(
        input.metadata()?.len() == size,
        "{file} 文件不完整或版本不匹配"
    );
    let mut bytes = Vec::with_capacity(size as usize);
    input.take(size + 1).read_to_end(&mut bytes)?;
    ensure!(
        format!("{:x}", Sha256::digest(&bytes)) == sum,
        "{file} 校验未通过"
    );
    Ok(bytes)
}
pub fn install(dir: &Path, cancel: &AtomicBool, mut progress: impl FnMut(u64, u64)) -> Result<()> {
    std::fs::create_dir_all(dir)?;
    let all = FILES.iter().map(|&(_, n, _)| n).sum();
    let mut count = 0;
    let agent = ureq::AgentBuilder::new()
        .resolver(crate::net::resolve)
        .https_only(true)
        .timeout(std::time::Duration::from_secs(240))
        .timeout_connect(std::time::Duration::from_secs(12))
        .timeout_read(std::time::Duration::from_secs(35))
        .build();
    for info @ (file, size, sum) in FILES {
        let path = dir.join(file);
        if path.exists() {
            data(dir, info)?;
            count += size;
            progress(count, all);
            continue;
        }
        ensure!(!cancel.load(Ordering::Acquire), "已取消下载");
        let mut response = agent
            .get(&format!("{CARD}/resolve/{REV}/{file}"))
            .call()
            .map_err(|_| anyhow::anyhow!("未能下载 {file}，也可以选择已下载的模型目录"))?
            .into_reader()
            .take(size + 1);
        let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
        let mut digest = Sha256::new();
        let mut buf = vec![0; 64 * 1024];
        let mut n = 0u64;
        loop {
            ensure!(!cancel.load(Ordering::Acquire), "已取消下载");
            let len = response.read(&mut buf)?;
            if len == 0 {
                break;
            }
            digest.update(&buf[..len]);
            tmp.write_all(&buf[..len])?;
            n += len as u64;
            progress(count + n, all);
        }
        ensure!(
            n == size && format!("{:x}", digest.finalize()) == sum,
            "{file} 校验未通过，未安装"
        );
        tmp.flush()?;
        tmp.persist_noclobber(path)?;
        count += size;
    }
    Ok(())
}
struct WordPiece(HashMap<String, usize>);
impl WordPiece {
    fn from_str(text: &str) -> Self {
        Self(
            text.lines()
                .enumerate()
                .map(|(i, t)| (t.to_owned(), i))
                .collect(),
        )
    }
    fn pieces(&self, word: &str, ids: &mut Vec<usize>) {
        if word.is_empty() {
            return;
        }
        if word.len() > 400 || word.chars().count() > 100 {
            ids.push(100);
            return;
        }
        let start = ids.len();
        let mut suffix = word;
        while !suffix.is_empty() {
            let mut end = suffix.len();
            loop {
                if end == 0 {
                    ids.truncate(start);
                    ids.push(100);
                    return;
                }
                let part = &suffix[..end];
                let id = if ids.len() == start {
                    self.0.get(part)
                } else {
                    self.0.get(&format!("##{part}"))
                };
                if let Some(&id) = id {
                    ids.push(id);
                    suffix = &suffix[end..];
                    break;
                }
                end = suffix[..end]
                    .char_indices()
                    .next_back()
                    .map_or(0, |(i, _)| i);
            }
        }
    }
    fn encode(&self, text: &str) -> Vec<usize> {
        let mut ids = vec![101];
        let mut word = String::new();
        for c in text.chars().take(4096).flat_map(char::to_lowercase).nfd() {
            if ids.len() >= MAX_TOKENS - 1 {
                break;
            }
            if is_combining_mark(c) || c == '\u{fffd}' {
                continue;
            }
            let cp = c as u32;
            if c.is_whitespace() {
                self.pieces(&word, &mut ids);
                word.clear();
            } else if c.is_control() || matches!(cp, 0x200b..=0x200f | 0xfeff) {
                continue;
            } else if c.is_ascii_punctuation()
                || matches!(cp,0x4e00..=0x9fff|0x3400..=0x4dbf|0xf900..=0xfaff|0x20000..=0x2fa1f|0x2010..=0x2027|0x3001..=0x3030|0xff01..=0xff0f|0xff1a..=0xff20)
            {
                self.pieces(&word, &mut ids);
                word.clear();
                word.push(c);
                self.pieces(&word, &mut ids);
                word.clear();
            } else {
                word.push(c);
            }
        }
        self.pieces(&word, &mut ids);
        ids.truncate(MAX_TOKENS - 1);
        ids.push(102);
        ids
    }
}
fn tensor(s: &SafeTensors<'_>, name: &str, shape: &[usize]) -> Result<Vec<f32>> {
    let t = s.tensor(name)?;
    ensure!(
        t.dtype() == Dtype::F32 && t.shape() == shape,
        "模型张量不匹配 {name}"
    );
    Ok(t.data()
        .as_chunks::<4>()
        .0
        .iter()
        .map(|&b| f32::from_le_bytes(b))
        .collect())
}
#[cfg(target_os = "macos")]
#[link(name = "Accelerate", kind = "framework")]
unsafe extern "C" {
    fn cblas_sgemm(
        order: i32,
        trans_a: i32,
        trans_b: i32,
        m: i32,
        n: i32,
        k: i32,
        alpha: f32,
        a: *const f32,
        lda: i32,
        b: *const f32,
        ldb: i32,
        beta: f32,
        c: *mut f32,
        ldc: i32,
    );
}
/// Row-major A[m,k] × B[n,k]^T. All dimensions come from fixed validated weights.
fn linear(input: &[f32], weights: &[f32], out: &mut [f32], k: usize, n: usize) {
    let m = input.len() / k;
    assert!(m > 0 && m <= BATCH_TOKENS && k <= FF && n <= FF);
    assert_eq!(input.len(), m * k);
    assert_eq!(weights.len(), n * k);
    assert_eq!(out.len(), m * n);
    // SAFETY: verified lengths and strides, output is uniquely borrowed, no aliasing.
    #[cfg(target_os = "macos")]
    unsafe {
        cblas_sgemm(
            101,
            111,
            112,
            m as i32,
            n as i32,
            k as i32,
            1.,
            input.as_ptr(),
            k as i32,
            weights.as_ptr(),
            k as i32,
            0.,
            out.as_mut_ptr(),
            n as i32,
        );
    }
    // SAFETY: B is transposed via the strides, with maximum input index k*n-1.
    #[cfg(not(target_os = "macos"))]
    unsafe {
        matrixmultiply::sgemm(
            m,
            k,
            n,
            1.,
            input.as_ptr(),
            k as isize,
            1,
            weights.as_ptr(),
            1,
            k as isize,
            0.,
            out.as_mut_ptr(),
            n as isize,
            1,
        );
    }
}
struct Dense {
    w: Vec<f32>,
    b: Vec<f32>,
    k: usize,
}
impl Dense {
    fn read(s: &SafeTensors<'_>, name: &str, k: usize, n: usize) -> Result<Self> {
        Ok(Self {
            w: tensor(s, &format!("{name}.weight"), &[n, k])?,
            b: tensor(s, &format!("{name}.bias"), &[n])?,
            k,
        })
    }
    fn forward(&self, x: &[f32], y: &mut Vec<f32>) {
        let n = self.b.len();
        y.resize((x.len() / self.k) * n, 0.);
        linear(x, &self.w, y, self.k, n);
        for row in y.chunks_exact_mut(n) {
            for (v, b) in row.iter_mut().zip(&self.b) {
                *v += b;
            }
        }
    }
}
struct Norm {
    w: Vec<f32>,
    b: Vec<f32>,
}
impl Norm {
    fn read(s: &SafeTensors<'_>, prefix: &str) -> Result<Self> {
        Ok(Self {
            w: tensor(s, &format!("{prefix}.LayerNorm.weight"), &[DIM])?,
            b: tensor(s, &format!("{prefix}.LayerNorm.bias"), &[DIM])?,
        })
    }
    fn forward(&self, values: &mut [f32]) {
        for row in values.as_chunks_mut::<DIM>().0 {
            let mean = row.iter().sum::<f32>() / (DIM as f32);
            let var = row.iter().map(|&v| (v - mean) * (v - mean)).sum::<f32>() / (DIM as f32);
            let inv = (var + 1e-12).sqrt().recip();
            for ((x, w), b) in row.iter_mut().zip(&self.w).zip(&self.b) {
                *x = (*x - mean) * inv * w + b;
            }
        }
    }
}
struct Layer {
    qkv: Dense,
    attn: Dense,
    attn_norm: Norm,
    ff: Dense,
    proj: Dense,
    out_norm: Norm,
}
impl Layer {
    fn read(s: &SafeTensors<'_>, index: usize) -> Result<Self> {
        let name = format!("encoder.layer.{index}");
        let mut qkv = Dense {
            w: Vec::with_capacity(3 * DIM * DIM),
            b: Vec::with_capacity(DIM * 3),
            k: DIM,
        };
        for key in ["query", "key", "value"] {
            let d = Dense::read(s, &format!("{name}.attention.self.{key}"), DIM, DIM)?;
            qkv.w.extend(d.w);
            qkv.b.extend(d.b);
        }
        Ok(Self {
            qkv,
            attn: Dense::read(s, &format!("{name}.attention.output.dense"), DIM, DIM)?,
            attn_norm: Norm::read(s, &format!("{name}.attention.output"))?,
            ff: Dense::read(s, &format!("{name}.intermediate.dense"), DIM, FF)?,
            proj: Dense::read(s, &format!("{name}.output.dense"), FF, DIM)?,
            out_norm: Norm::read(s, &format!("{name}.output"))?,
        })
    }
    fn forward(
        &self,
        spans: &[std::ops::Range<usize>],
        x: &mut [f32],
        large: &mut Vec<f32>,
        temp: &mut Vec<f32>,
        context: &mut [f32],
    ) {
        self.qkv.forward(x, large);
        context.fill(0.);
        for span in spans {
            let input = &large[span.start * 3 * DIM..span.end * 3 * DIM];
            let out = &mut context[span.start * DIM..span.end * DIM];
            attention(input, out);
        }
        self.attn.forward(context, temp);
        for (v, y) in x.iter_mut().zip(temp.iter()) {
            *v += y;
        }
        self.attn_norm.forward(x);
        self.ff.forward(x, large);
        for v in large.iter_mut() {
            *v *= 0.5 * (1. + libm::erff(*v * std::f32::consts::FRAC_1_SQRT_2));
        }
        self.proj.forward(large, temp);
        for (v, y) in x.iter_mut().zip(temp.iter()) {
            *v += y;
        }
        self.out_norm.forward(x);
    }
}
fn attention(qkv: &[f32], result: &mut [f32]) {
    let n = result.len() / DIM;
    let mut weights = [0_f32; MAX_TOKENS];
    let rows = qkv.as_chunks::<{ 3 * DIM }>().0;
    let scores = &mut weights[..n];
    for (input, output) in rows.iter().zip(result.as_chunks_mut::<DIM>().0) {
        for j in (0..DIM).step_by(HEAD) {
            let q = &input[j..j + HEAD];
            let mut max = f32::NEG_INFINITY;
            for (v, row) in scores.iter_mut().zip(rows) {
                let k = &row[DIM + j..DIM + j + HEAD];
                let prod = q.iter().zip(k).map(|(x, y)| x * y).sum::<f32>();
                *v = prod * (HEAD as f32).sqrt().recip();
                max = max.max(*v);
            }
            let mut den = 0.;
            for value in scores.iter_mut() {
                *value = (*value - max).exp();
                den += *value;
            }
            let dst = &mut output[j..j + HEAD];
            for (&w, row) in scores.iter().zip(rows) {
                let factor = w / den;
                let value = &row[2 * DIM + j..2 * DIM + j + HEAD];
                for (v, x) in dst.iter_mut().zip(value) {
                    *v += factor * x;
                }
            }
        }
    }
}
pub struct MiniLm {
    words: WordPiece,
    embed: Vec<f32>,
    position: Vec<f32>,
    kind: Vec<f32>,
    initial: Norm,
    layers: Vec<Layer>,
}
impl MiniLm {
    pub fn load(dir: &Path) -> Result<Self> {
        let vocab = data(dir, FILES[0])?;
        let words = WordPiece::from_str(std::str::from_utf8(&vocab)?);
        ensure!(words.0.len() == 30522, "模型词表不匹配");
        let raw = data(dir, FILES[1])?;
        let s = SafeTensors::deserialize(&raw)?;
        Ok(Self {
            words,
            embed: tensor(&s, "embeddings.word_embeddings.weight", &[30522, DIM])?,
            position: tensor(&s, "embeddings.position_embeddings.weight", &[512, DIM])?,
            kind: tensor(&s, "embeddings.token_type_embeddings.weight", &[2, DIM])?,
            initial: Norm::read(&s, "embeddings")?,
            layers: (0..6)
                .map(|i| Layer::read(&s, i))
                .collect::<Result<Vec<_>>>()?,
        })
    }
    pub fn encode(&self, text: &str) -> Vec<f32> {
        self.batch(&[text]).remove(0)
    }
    pub fn batch(&self, texts: &[&str]) -> Vec<Vec<f32>> {
        let mut out = Vec::with_capacity(texts.len());
        let mut tokens = vec![];
        let mut n = 0;
        for t in texts {
            let ids = self.words.encode(t);
            if n + ids.len() > BATCH_TOKENS {
                out.extend(self.forward(&tokens, n));
                tokens.clear();
                n = 0;
            }
            n += ids.len();
            tokens.push(ids);
        }
        if n > 0 {
            out.extend(self.forward(&tokens, n));
        }
        out
    }
    fn forward(&self, examples: &[Vec<usize>], n: usize) -> Vec<Vec<f32>> {
        let mut spans = Vec::with_capacity(examples.len());
        let mut x = Vec::with_capacity(n * DIM);
        for ids in examples {
            let from = x.len() / DIM;
            for (i, &id) in ids.iter().enumerate() {
                let word = &self.embed[id * DIM..(id + 1) * DIM];
                let pos = &self.position[i * DIM..(i + 1) * DIM];
                x.extend(
                    word.iter()
                        .zip(&self.kind)
                        .zip(pos)
                        .map(|((w, t), p)| w + t + p),
                );
            }
            spans.push(from..x.len() / DIM);
        }
        self.initial.forward(&mut x);
        let mut large = Vec::with_capacity(n * FF);
        let mut temp = vec![0.; n * DIM];
        let mut context = vec![0.; n * DIM];
        for layer in &self.layers {
            layer.forward(&spans, &mut x, &mut large, &mut temp, &mut context);
        }
        spans
            .into_iter()
            .map(|span| {
                let mut mean = vec![0.; DIM];
                for row in x[span.start * DIM..span.end * DIM].as_chunks::<DIM>().0 {
                    for (v, y) in mean.iter_mut().zip(row) {
                        *v += y;
                    }
                }
                let inv = mean
                    .iter()
                    .map(|x| x * x)
                    .sum::<f32>()
                    .sqrt()
                    .max(1e-12)
                    .recip();
                for m in &mut mean {
                    *m *= inv;
                }
                mean
            })
            .collect()
    }
    pub fn query(&self, text: &str) -> Vec<f32> {
        let aliases = crate::catalog::concepts(text)
            .into_iter()
            .filter_map(|g| g.into_iter().find(|s| s.is_ascii()))
            .collect::<Vec<_>>();
        if text.is_ascii() || aliases.is_empty() {
            self.encode(text)
        } else {
            self.encode(&aliases.join(" "))
        }
    }
}
pub fn document(row: &Sample) -> String {
    [&row.name, &row.tags, row.category_name()]
        .into_iter()
        .filter(|v| !v.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}
#[derive(Default, Clone, Copy, Debug)]
pub struct Progress {
    pub done: usize,
    pub total: usize,
    pub reused: usize,
    pub cancelled: bool,
}
/// Each transaction commits a batch only when its source metadata has not changed.
/// Import or tagging can continue on the writer connection during inference.
pub fn index(
    path: &Path,
    model: &MiniLm,
    rows: &[crate::library::Row],
    cancel: &AtomicBool,
    mut progress: impl FnMut(Progress),
) -> Result<Progress> {
    let mut db = store::connect(path)?;
    let ready = db
        .prepare("SELECT id FROM vectors WHERE model='text' AND length(data)=1536")?
        .query_map([], |r| r.get(0))?
        .collect::<rusqlite::Result<std::collections::HashSet<i64>>>()?;
    let mut state = Progress {
        total: rows.len(),
        ..Default::default()
    };
    let pending = rows
        .iter()
        .filter(|r| !ready.contains(&r.id))
        .collect::<Vec<_>>();
    state.reused = rows.len() - pending.len();
    state.done = state.reused;
    progress(state);
    for batch in pending.chunks(24) {
        if cancel.load(Ordering::Acquire) {
            state.cancelled = true;
            break;
        }
        let text = batch.iter().map(|r| document(r)).collect::<Vec<_>>();
        let embeddings = model.batch(&text.iter().map(String::as_str).collect::<Vec<_>>());
        if cancel.load(Ordering::Acquire) {
            state.cancelled = true;
            break;
        }
        let tx = db.transaction()?;
        {
            let mut save=tx.prepare_cached("INSERT OR REPLACE INTO vectors(model,id,data)
                SELECT 'text',id,?2 FROM media WHERE id=?1 AND name=?3 AND tags=?4 AND category=?5 AND removed=0")?;
            for (r, v) in batch.iter().zip(embeddings) {
                if v.iter().all(|x| x.is_finite()) {
                    state.done += save.execute(rusqlite::params![
                        r.id,
                        store::bytes(&v),
                        r.name,
                        r.tags,
                        r.category
                    ])?;
                }
            }
        }
        tx.commit()?;
        progress(state);
    }
    Ok(state)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn multiply_transposed() {
        let mut y = [0.; 6];
        linear(&[1., 2., 3., 4.], &[1., 1., 2., 1., 3., 2.], &mut y, 2, 3);
        assert_eq!(y, [3., 4., 7., 7., 10., 17.]);
    }
    #[test]
    fn word_piece_boundaries() {
        let vocab = WordPiece::from_str("bass\n##es\n@\n!\n雨\ncafe");
        assert_eq!(
            vocab.encode("BASSES! 雨 café @"),
            [101, 0, 1, 3, 4, 5, 2, 102]
        );
        assert_eq!(vocab.encode("bassline"), [101, 100, 102]);
        assert_eq!(vocab.encode(&"rain ".repeat(3000)).len(), MAX_TOKENS);
    }
    #[test]
    fn deny_unverified_model() -> Result<()> {
        let dir = tempfile::tempdir()?;
        std::fs::write(dir.path().join("vocab.txt"), vec![0; 231508])?;
        assert!(MiniLm::load(dir.path()).is_err());
        Ok(())
    }
    #[test]
    #[ignore = "Downloads pinned public model files to a temporary directory"]
    fn verified_installer() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let mut bytes = 0;
        install(temp.path(), &AtomicBool::new(false), |n, _| bytes = n)?;
        assert_eq!(bytes, 91_099_884);
        let model = MiniLm::load(temp.path())?;
        assert_eq!(model.encode("keyboard click").len(), DIM);
        Ok(())
    }
    #[test]
    #[ignore = "Requires SAMPLERHUB_MODEL with the two pinned tensors and vocabulary files"]
    fn local_inference_and_index() -> Result<()> {
        let dir = std::env::var_os("SAMPLERHUB_MODEL").context("SAMPLERHUB_MODEL")?;
        let start = std::time::Instant::now();
        let model = MiniLm::load(Path::new(&dir))?;
        let a = start.elapsed();
        let inputs = [
            "That is a happy person",
            "That is a happy dog",
            "That is a very happy person",
            "Today is a sunny day",
            "a heavy bass drum",
            "deep bass kick",
            "light bird calls",
        ];
        let batch = model.batch(&inputs);
        let b = start.elapsed();
        let cos = |x: &[f32], y: &[f32]| x.iter().zip(y).map(|(a, b)| a * b).sum::<f32>();
        let s = |i: usize, j: usize| cos(&batch[i], &batch[j]);
        eprintln!(
            "Load {:?}, batch {:?}, scores {:.6} {:.6} {:.6}, {:.6} {:.6}",
            a,
            b - a,
            s(0, 1),
            s(0, 2),
            s(0, 3),
            s(4, 5),
            s(4, 6)
        );
        assert!((s(0, 1) - 0.69458).abs() < 0.0002);
        assert!((s(0, 2) - 0.94292).abs() < 0.0002);
        assert!(s(0, 2) > 0.90 && s(0, 2) > s(0, 1) && s(0, 1) > s(0, 3));
        assert!(s(4, 5) > s(4, 6));
        for (text, x) in inputs.iter().zip(&batch) {
            assert_eq!(x.len(), 384);
            assert!((cos(x, x) - 1.).abs() < 0.00001);
            assert!(cos(&model.encode(text), x) > 0.99998);
        }
        let temp = tempfile::tempdir()?;
        let mut db = store::Store::open(&temp.path().join("t.db"))?;
        crate::fixture::seed(&mut db, 120)?;
        let cancel = AtomicBool::new(false);
        let start = std::time::Instant::now();
        let progress = index(&db.path, &model, &db.index.all, &cancel, |_| {})?;
        eprintln!("120 samples {:?}", start.elapsed());
        assert_eq!(progress.done, 120);
        assert_eq!(db.similar(1, "text", 5)?.rows.len(), 5);
        let filter = crate::library::Filter {
            text: "kick".into(),
            semantic: true,
            favorite: true,
            ..Default::default()
        };
        let results = db.semantic(&filter, &model.query("kick"))?;
        assert!(!results.rows.is_empty() && results.rows.iter().all(|row| row.favorite));
        assert_eq!(model.query("温暖的贝斯").len(), DIM);
        assert_eq!(
            index(&db.path, &model, &db.index.all, &cancel, |_| {})?.reused,
            120
        );
        db.db
            .execute("UPDATE media SET tags='rain' WHERE id=1", [])?;
        assert_eq!(
            index(&db.path, &model, &db.index.all, &cancel, |_| {})?.done,
            119
        );
        db.refresh()?;
        assert_eq!(
            index(&db.path, &model, &db.index.all, &cancel, |_| {})?.done,
            120
        );
        Ok(())
    }
}

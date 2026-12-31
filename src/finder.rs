//! Local matching and optional constrained prompt parsing. No file paths are sent to a model.
use crate::{
    catalog::{CATEGORIES, NOTES, category, concepts, key_delta, key_info, musical_hints},
    library::Row,
    online::{self, Browse, Item, Source},
};
use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::HashSet, io::Read, time::Duration};
use url::Url;

#[derive(Clone, Default, Deserialize, Serialize, Debug)]
#[serde(default)]
pub struct Intent {
    pub title: String,
    pub bpm: u16,
    pub key: String,
    pub terms: Vec<String>,
    pub roles: Vec<String>,
    pub note: String,
}
#[derive(Default, Clone)]
pub struct Request {
    pub text: String,
    pub select: u8,
    pub source: Source,
    pub endpoint: String,
    pub model: String,
    pub token: String,
    pub freesound: String,
    pub splice_consent: String,
    pub use_ai: bool,
    pub harmonic: bool,
}
#[derive(Clone)]
pub struct Group {
    pub role: String,
    pub category: i64,
    pub items: Vec<(Item, f32)>,
    pub start: usize,
}
#[derive(Default)]
pub struct Plan {
    pub intent: Intent,
    pub groups: Vec<Group>,
    pub provider: String,
    pub warning: String,
}
pub const PRESETS: [(&str, &str, u16, &str); 6] = [
    ("旋律浩室", "melodic house warm synth", 124, "Am"),
    ("低保真嘻哈", "lofi jazz soft dry", 86, "Dm"),
    ("氛围电子", "ambient soft pad", 98, "Em"),
    ("电影音效", "cinematic ambient impact", 100, "Cm"),
    ("复古放克", "vintage funk bass", 110, "Fm"),
    ("科技舞曲", "techno dry percussion", 130, "Gm"),
];
fn endpoint(raw: &str) -> Result<Url> {
    let mut url = Url::parse(raw.trim()).context("请配置模型接口")?;
    let loopback = crate::net::model_endpoint(&url)?;
    ensure!(
        url.scheme() == "https" || url.scheme() == "http" && loopback,
        "模型地址须使用 HTTPS 或本机回环地址"
    );
    ensure!(
        url.username().is_empty()
            && url.password().is_none()
            && url.query().is_none()
            && url.fragment().is_none(),
        "模型地址中不要包含密钥、查询参数或片段"
    );
    let path = url.path().trim_end_matches('/');
    if !path.ends_with("/chat/completions") {
        let updated = if path.is_empty() {
            "/v1/chat/completions".to_string()
        } else {
            format!("{path}/chat/completions")
        };
        url.set_path(&updated);
    }
    Ok(url)
}
fn model(q: &Request) -> Result<Intent> {
    let u = endpoint(&q.endpoint)?;
    ensure!(
        !q.model.trim().is_empty() && q.model.len() <= 200,
        "请填写模型名称"
    );
    let mut body = json!({"model":q.model.trim(),"temperature":0.25,"max_tokens":550,"response_format":{"type":"json_object"},
        "messages":[{"role":"system","content":"Only parse the user's sample-library search. Return one JSON object {title:string,bpm:integer,key:string,terms:string[],roles:string[],note:string}. Use 0 or empty string if unspecified. roles contains at most 6 short keywords such as kick, snare, hi-hat, clap, bass, chord, pad, piano, synth, loop, vocal, impact, FX. terms contains short English search keywords, no URLs. Write title and a brief description of timbre in the user's language. Do not produce music or a score."},{"role":"user","content":q.text}]});
    let client = ureq::AgentBuilder::new()
        .resolver(crate::net::model_resolver(crate::net::model_endpoint(&u)?))
        .redirects(0)
        .timeout_connect(Duration::from_secs(8))
        .timeout(Duration::from_secs(35))
        .build();
    for attempt in 0..2 {
        let mut req = client.post(u.as_str());
        if !q.token.trim().is_empty() {
            req = req.set("Authorization", &format!("Bearer {}", q.token.trim()));
        }
        let res = match req.send_json(&body) {
            Ok(v) => v,
            Err(ureq::Error::Status(400 | 422, _)) if attempt == 0 => {
                body.as_object_mut().unwrap().remove("response_format");
                continue;
            }
            Err(ureq::Error::Status(code, _)) => bail!("模型响应 HTTP {code}"),
            Err(_) => bail!("无法连接模型接口"),
        };
        ensure!(res.status() == 200, "模型拒绝请求或要求跳转");
        let mut bytes = vec![];
        res.into_reader().take(512_001).read_to_end(&mut bytes)?;
        ensure!(bytes.len() <= 512_000, "模型响应过大");
        let data: Value = serde_json::from_slice(&bytes)?;
        let raw = data["choices"][0]["message"]["content"]
            .as_str()
            .context("模型未返回选样条件")?;
        let section = raw
            .get(raw.find('{').context("未收到 JSON")?..=raw.rfind('}').context("选样条件不完整")?)
            .context("选样条件无效")?;
        let mut plan: Intent = serde_json::from_str(section)?;
        plan.title = plan.title.chars().take(48).collect();
        plan.note = plan.note.chars().take(180).collect();
        plan.terms
            .retain(|s| s.len() <= 56 && !s.contains(['/', ':', '\n', '\\']));
        plan.terms.truncate(8);
        plan.roles
            .retain(|s| s.len() <= 36 && !s.contains(['/', ':', '\n', '\\']));
        plan.roles.truncate(6);
        if !(40..=260).contains(&plan.bpm) {
            plan.bpm = 0;
        }
        if plan.key.len() > 9 || key_info(&plan.key).is_none() {
            plan.key.clear();
        }
        return Ok(plan);
    }
    bail!("无法解析模型结果")
}
fn local(text: &str) -> Intent {
    let norm = text
        .replace(['，', '、', '。', '；', ','], " ")
        .replace("小调", "m")
        .replace("大调", "maj");
    let (bpm, key) = musical_hints(&norm);
    let text_low = norm.to_lowercase();
    let groups = concepts(&norm);
    let mut terms = vec![];
    let mut roles = vec![];
    for group in groups {
        if let Some(first) = group.first() {
            if CATEGORIES
                .iter()
                .any(|c| c.aliases.split('|').next() == Some(first.as_str()))
            {
                roles.push(first.clone());
            }
            if !first.contains("bpm") && first.parse::<u16>().is_err() && first.len() < 50 {
                terms.push(first.clone());
            }
        }
    }
    let preset = PRESETS.iter().find(|(name, pattern, _, _)| {
        text.contains(name)
            || pattern
                .split_whitespace()
                .take(2)
                .any(|word| text_low.contains(word) && word.len() >= 4)
    });
    let (title, bpm, key) = if let Some((name, extra, tempo, tonal)) = preset {
        terms.extend(extra.split_whitespace().map(str::to_owned));
        (
            name.to_string(),
            bpm.map_or(*tempo, |v| v.round() as u16),
            key.unwrap_or_else(|| tonal.to_string()),
        )
    } else {
        (
            text.trim().chars().take(38).collect(),
            bpm.map_or(0, |v| v.round() as u16),
            key.unwrap_or_default(),
        )
    };
    let mut used = HashSet::new();
    terms.retain(|s| used.insert(s.clone()));
    terms.truncate(12);
    roles.truncate(6);
    Intent {
        title,
        terms,
        bpm,
        key,
        roles,
        note: String::new(),
    }
}
fn role_id(raw: &str) -> Option<i64> {
    let s = raw.trim().to_lowercase();
    CATEGORIES
        .iter()
        .find(|c| c.name.eq_ignore_ascii_case(&s) || c.aliases.split('|').any(|a| a == s))
        .map(|c| c.id)
}
fn roles(intent: &Intent) -> Vec<i64> {
    let mut slots = vec![];
    let mut add = |id| {
        if !slots.contains(&id) {
            slots.push(id)
        }
    };
    for word in &intent.roles {
        if let Some(id) = role_id(word) {
            add(id);
        }
    }
    if intent.title.contains("电影")
        || intent
            .terms
            .iter()
            .any(|s| matches!(s.as_str(), "impact" | "footstep" | "rain" | "cinematic"))
    {
        for n in [12, 46, 45, 47] {
            add(n);
        }
    } else {
        for n in [1, 2, 4, 101, 102, 104] {
            add(n);
        }
    }
    slots.truncate(6);
    slots
}
pub fn related(key: &str) -> Vec<String> {
    let Some((idx, minor)) = key_info(key) else {
        return vec![];
    };
    [
        (0, minor),
        (5, minor),
        (7, minor),
        (if minor { 3 } else { -3 }, !minor),
    ]
    .into_iter()
    .map(|(delta, m)| {
        format!(
            "{}{}",
            NOTES[(idx + delta).rem_euclid(12) as usize],
            if m { "m" } else { "" }
        )
    })
    .collect()
}
pub fn find(q: &Request, rows: &[Row]) -> Result<Plan> {
    ensure!(
        !q.text.trim().is_empty() && q.text.len() <= 3600,
        "请输入简短的采样描述"
    );
    let mut warning = String::new();
    let mut provider = String::from("本地匹配");
    let intent = if q.use_ai {
        match model(q) {
            Ok(v) => {
                provider = q.model.clone();
                v
            }
            Err(e) => {
                warning = format!("{e:#}，已切换本地匹配");
                local(&q.text)
            }
        }
    } else {
        local(&q.text)
    };
    let slots = roles(&intent);
    let mut groups = vec![];
    let terms = concepts(&intent.terms.join(" "));
    let mut pools = std::collections::BTreeMap::<i64, Vec<(&Row, f32)>>::new();
    if q.select != 1 {
        for row in rows.iter().filter(|s| !s.missing && !s.broken && !s.midi) {
            let cat = category(row.category);
            let mut score = 0.44;
            let matched = terms
                .iter()
                .filter(|g| {
                    g.iter().any(|t| row.search.contains(t))
                        || cat.aliases.split('|').any(|t| g.iter().any(|w| t == w))
                })
                .count();
            score += 0.26 * (matched as f32 / (terms.len().clamp(1, 3) as f32)).min(1.);
            if intent.bpm > 0 && row.bpm > 0. {
                let bpm = intent.bpm as f32;
                let delta = [row.bpm, 2. * row.bpm, 0.5 * row.bpm]
                    .iter()
                    .map(|v| (v - bpm).abs())
                    .fold(f32::INFINITY, f32::min);
                score += 0.16 * (1. - (delta / 40.).min(1.));
            }
            if q.harmonic && !intent.key.is_empty() && !row.key.is_empty() && cat.parent != 100 {
                score += 0.10 * (1. - key_delta(&row.key, &intent.key).abs() as f32 / 6.);
            }
            if row.favorite {
                score += 0.023;
            }
            score += row.rating as f32 * 0.003;
            for id in [cat.id, cat.parent] {
                if id != 0 && slots.contains(&id) {
                    pools.entry(id).or_default().push((row, score));
                }
            }
            if matched > 0 && cat.id == 106 {
                pools.entry(106).or_default().push((row, score));
            }
        }
        for &id in &slots {
            let Some(pool) = pools.get_mut(&id) else {
                continue;
            };
            let n = pool.len().min(24);
            let cmp = |a: &(&Row, f32), b: &(&Row, f32)| {
                b.1.total_cmp(&a.1).then_with(|| a.0.id.cmp(&b.0.id))
            };
            if n < pool.len() {
                pool.select_nth_unstable_by(n, cmp);
            }
            pool[..n].sort_unstable_by(cmp);
            let items = pool[..n]
                .iter()
                .map(|(r, score)| (Item::indexed(r, Source::Favorites), *score))
                .collect();
            groups.push(Group {
                role: category(id).name.into(),
                category: id,
                items,
                start: 0,
            });
        }
        if groups.is_empty() {
            let mut pool = rows
                .iter()
                .filter(|r| !r.missing && !r.broken)
                .map(|r| {
                    let points = terms
                        .iter()
                        .filter(|g| g.iter().any(|w| r.search.contains(w)))
                        .count();
                    let distance = if intent.bpm > 0 {
                        (r.bpm - intent.bpm as f32).abs()
                    } else {
                        0.
                    };
                    (
                        r,
                        0.25 + (points.min(3) as f32 * 0.18)
                            + 0.13 * (1. - (distance / 40.).min(1.)),
                    )
                })
                .collect::<Vec<_>>();
            pool.sort_unstable_by(|a, b| b.1.total_cmp(&a.1).then_with(|| a.0.id.cmp(&b.0.id)));
            let items = pool
                .iter()
                .take(24)
                .map(|(r, v)| (Item::indexed(r, Source::Favorites), *v))
                .collect::<Vec<_>>();
            if !items.is_empty() {
                groups.push(Group {
                    role: "其他本地采样".into(),
                    category: 106,
                    items,
                    start: 0,
                });
            }
        }
    }
    if q.select != 0 {
        let query = if intent.terms.is_empty() {
            q.text.clone()
        } else {
            intent
                .terms
                .iter()
                .take(3)
                .cloned()
                .collect::<Vec<_>>()
                .join(" ")
        };
        match online::search_with_consent(
            &Browse {
                source: q.source,
                text: query,
                ..Default::default()
            },
            &q.freesound,
            &q.splice_consent,
        ) {
            Ok(results) => {
                let items = results
                    .items
                    .into_iter()
                    .map(|t| (t, 0.))
                    .collect::<Vec<_>>();
                if !items.is_empty() {
                    groups.insert(
                        0,
                        Group {
                            role: q.source.name().into(),
                            category: 0,
                            items,
                            start: 0,
                        },
                    );
                } else {
                    warning = "此来源没有匹配音效，可减少描述词后重试。".into();
                }
            }
            Err(e) => warning = format!("{e:#}"),
        }
    }
    Ok(Plan {
        intent,
        provider,
        groups,
        warning,
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn resolves_bilingual_tempo_and_timbre() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut db = crate::store::Store::open(&dir.path().join("test.db"))?;
        crate::fixture::seed(&mut db, 900)?;
        let plan = find(
            &Request {
                text: "温暖的贝斯，124 BPM，Am".into(),
                harmonic: true,
                ..Default::default()
            },
            &db.index.all,
        )?;
        assert_eq!(plan.intent.bpm, 124);
        assert_eq!(plan.intent.key, "Am");
        assert_eq!(plan.groups[0].category, 101);
        assert!(plan.groups[0].items.len() >= 4);
        assert_eq!(related("Am")[3], "C");
        assert_eq!(
            endpoint("http://127.0.0.1:8800")?.path(),
            "/v1/chat/completions"
        );
        assert!(endpoint("http://example.org").is_err());
        Ok(())
    }
    #[test]
    fn model_addresses_are_checked_before_sending_a_prompt() {
        for bad in [
            "https://192.168.1.1/v1",
            "https://[fc00::1]/",
            "https://printer.local/",
            "https://localhost.example.local/",
            "https://user@example.org/",
            "https://example.org/?token=TEST",
            "http://example.org",
        ] {
            assert!(endpoint(bad).is_err(), "{bad}");
        }
        assert_eq!(
            endpoint("http://localhost:11434").unwrap().path(),
            "/v1/chat/completions"
        );
        assert_eq!(
            endpoint("https://example.org/v1").unwrap().path(),
            "/v1/chat/completions"
        );
    }
    #[test]
    fn opt_in_model_sees_prompt_only() -> Result<()> {
        use std::{io::Write, net::TcpListener};
        let server = TcpListener::bind(("127.0.0.1", 0))?;
        let origin = format!("http://{}", server.local_addr()?);
        let request = std::thread::spawn(move || {
            let (mut stream, _) = server.accept().unwrap();
            let mut received = vec![];
            stream
                .set_read_timeout(Some(Duration::from_secs(3)))
                .unwrap();
            loop {
                let mut buffer = [0; 2048];
                let n = stream.read(&mut buffer).unwrap();
                if n == 0 {
                    break;
                }
                received.extend_from_slice(&buffer[..n]);
                if received.ends_with(b"}") {
                    break;
                }
            }
            let answer=json!({"choices":[{"message":{"content":"{\"title\":\"UI sound\",\"terms\":[\"click\"],\"bpm\":0}"}}]}).to_string();
            write!(stream,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{answer}",answer.len()).unwrap();
            String::from_utf8_lossy(&received).into_owned()
        });
        let q = Request {
            text: "button effect".into(),
            use_ai: true,
            endpoint: origin,
            model: "fixture".into(),
            ..Default::default()
        };
        let r = crate::library::Sample {
            path: "/private/studio/recording.wav".into(),
            name: "personal-take.wav".into(),
            ..Default::default()
        };
        let found = find(&q, &[std::sync::Arc::new(r)])?;
        let body = request.join().unwrap();
        assert!(
            body.contains("button effect")
                && !body.contains("studio/recording")
                && !body.contains("personal-take")
        );
        assert_eq!(found.intent.title, "UI sound");
        Ok(())
    }
}

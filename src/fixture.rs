//! Isolated reproducible metadata fixture, never enabled for a normal profile.
use crate::library::*;
use crate::store::{Store, bytes};
use anyhow::{Result, ensure};
use rusqlite::params;
use serde_json::{Value, json};
use std::time::Instant;

#[derive(Clone)]
pub struct Lcg(pub u32);
impl Lcg {
    pub fn sample(&mut self) -> f32 {
        self.0 = self.0.wrapping_mul(1664525).wrapping_add(1013904223);
        (self.0 as f64 / 2147483648.0 - 1.0) as f32
    }
    pub fn vector(&mut self, n: usize) -> Vec<f32> {
        (0..n).map(|_| self.sample()).collect()
    }
}
pub fn seed(db: &mut Store, n: usize) -> Result<()> {
    ensure!(
        (100..=1_000_000).contains(&n),
        "Fixture size must be 100 to 1000000"
    );
    ensure!(
        db.index.all.is_empty() && db.index.info.removed == 0,
        "Only empty fixtures may be seeded"
    );
    let mut rng = Lcg(42);
    let wave = bytes(&rng.vector(200));
    let first = bytes(&rng.vector(12));
    let tx = db.db.transaction()?;
    {
        let mut media=tx.prepare("INSERT INTO media(id,path,name,size,modified,created,duration,rate,channels,bpm,key,category,tags,plays,favorite) VALUES(?,?,?,96044,1700000000000,1700000000000,1,48000,1,?,'Am',?,?,?,?)")?;
        let mut analysis = tx.prepare("INSERT INTO analysis(id,wave,features) VALUES(?,?,?)")?;
        let mut clap = tx.prepare("INSERT INTO vectors(id,model,data) VALUES(?,'clap',?)")?;
        for id in 1..=n {
            let name = format!(
                "{}_{id:07}.wav",
                ["Atlas", "Bass", "Clap", "Kick", "Snare", "民族鼓"][id % 6]
            );
            let path = format!("demo://fixtures/Kit-{}/{name}", id % 64);
            let feature = if id == 1 || id == n {
                first.clone()
            } else {
                bytes(&rng.vector(12))
            };
            media.execute(params![
                id,
                path,
                name,
                80 + id % 80,
                1 + id % 16,
                ["dry", "bright", "warm"][id % 3],
                id % 5,
                id % 17 == 0
            ])?;
            analysis.execute(params![id, (id <= 500).then_some(&wave), feature])?;
            if id <= 10000 {
                clap.execute(params![id, bytes(&rng.vector(512))])?;
            }
        }
    }
    tx.commit()?;
    db.refresh()
}
pub fn benchmark(n: usize, rounds: usize) -> Result<Value> {
    ensure!((1..=10000).contains(&rounds), "Specify 1–10000 repetitions");
    let temp = tempfile::tempdir()?;
    let path = temp.path().join("fixture.db");
    let mut db = Store::open(&path)?;
    seed(&mut db, n)?;
    drop(db);
    let start = Instant::now();
    let mut db = Store::open(&path)?;
    let mut report =
        json!({"count":n,"rounds":rounds,"indexOpenMs":start.elapsed().as_secs_f64()*1000.0});
    for case in [
        "ordered",
        "page",
        "fts",
        "substring",
        "filters",
        "categories",
        "tree",
        "features",
        "clap",
    ] {
        let mut elapsed = Vec::new();
        let mut top = None;
        let mut total = 0;
        for i in 0..=rounds {
            let start = Instant::now();
            let id = (1 + i % n.min(300)) as i64;
            let mut f = Filter::default();
            let mut offset = 0;
            let (first, len) = match case {
                "features" | "clap" => {
                    let audio = case == "features";
                    let hits = db.similar(
                        id,
                        if audio { "audio" } else { "clap" },
                        if audio { 15 } else { 20 },
                    )?;
                    (hits.rows.first().map(|r| r.id), hits.rows.len())
                }
                "categories" => {
                    let values: Vec<_> = crate::catalog::CATEGORIES
                        .iter()
                        .map(|c| (c.id, db.index.info.count(c.id)))
                        .collect();
                    let len = std::hint::black_box(values).len();
                    (None, len)
                }
                "tree" => {
                    let tree = std::hint::black_box(db.index.info.folders.clone());
                    (None, tree.len())
                }
                _ => {
                    match case {
                        "ordered" => {
                            f.sort = Sort::Plays;
                            f.desc = true;
                        }
                        "page" => offset = n - 100,
                        "fts" => f.text = "kick".into(),
                        "substring" => f.text = "族鼓".into(),
                        "filters" => {
                            f.bpm_min = 100;
                            f.bpm_max = 132;
                            f.key = "A".into();
                        }
                        _ => unreachable!(),
                    }
                    let view = db.index.search(&f);
                    let page: Vec<_> = view.rows.iter().skip(offset).take(100).cloned().collect();
                    (
                        std::hint::black_box(page).first().map(|r| r.id),
                        view.rows.len(),
                    )
                }
            };
            elapsed.push(start.elapsed().as_secs_f64() * 1000.0);
            if i == 0 {
                top = first;
                total = len;
            }
        }
        if case == "features" {
            ensure!(
                top == Some(n as i64),
                "Nearest neighbor at end of library missed"
            );
        }
        let cold = elapsed.remove(0);
        elapsed.sort_by(f64::total_cmp);
        report[case] = json!({"first":cold,"firstId":top,"total":total,"p50":elapsed[rounds.div_ceil(2)-1],"p95":elapsed[(rounds*95).div_ceil(100)-1]});
    }
    Ok(report)
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::{Edit, Operation};
    #[test]
    fn db_lifecycle() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let mut db = Store::open(&temp.path().join("a.db"))?;
        seed(&mut db, 120)?;
        assert_eq!(db.index.all[0].id, 6);
        assert_eq!(db.index.info.folders.len(), 64);
        assert_eq!(
            db.index
                .search(&Filter {
                    text: "族鼓".into(),
                    ..Default::default()
                })
                .rows
                .len(),
            20
        );
        assert_eq!(
            db.index
                .search(&Filter {
                    sort: Sort::Plays,
                    desc: true,
                    ..Default::default()
                })
                .rows[0]
                .id,
            24
        );
        assert_eq!(db.similar(1, "audio", 15)?.rows[0].id, 120);
        assert_eq!(db.waveforms(&[2, 3])?[0].1.len(), 200);
        db.apply(Operation::Edit(vec![6], Edit::Favorite(true)))?;
        db.apply(Operation::Create("test".into(), None))?;
        db.apply(Operation::Edit(vec![6, 3], Edit::AddTo(1)))?;
        db.apply(Operation::Edit(vec![3], Edit::Remove))?;
        assert_eq!(db.index.info.lists[0].total, 1);
        db.apply(Operation::RestoreAll)?;
        assert_eq!(db.index.info.lists[0].total, 2);
        db.apply(Operation::Move(1, 3, -1))?;
        assert_eq!(
            db.index
                .search(&Filter {
                    playlist: 1,
                    sort: Sort::Manual,
                    ..Default::default()
                })
                .rows[0]
                .id,
            3
        );
        let backup = temp.path().join("b.db");
        db.backup(&backup)?;
        assert!(Store::open(&backup)?.index.get(6).unwrap().favorite);
        Ok(())
    }
}

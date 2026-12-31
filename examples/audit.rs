//! Compare case-specific UI boundary timings with ordered result IDs in the
//! archived benchmark data. This only reads JSON and never opens a window.
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use std::path::Path;

const CASES: [&str; 7] = [
    "ordered",
    "page",
    "fts",
    "substring",
    "filters",
    "clap",
    "features",
];

fn percentile(mut v: Vec<f64>, p: usize) -> f64 {
    v.sort_by(f64::total_cmp);
    v[(v.len() * p).div_ceil(100) - 1]
}
fn compare(a: f64, b: f64) -> Value {
    json!({"original":a,"rust":b,"speedup":a/b,"timeSavedPercent":100.*(1.-b/a)})
}
fn read(path: &Path) -> Result<Value> {
    Ok(serde_json::from_slice(
        &std::fs::read(path).with_context(|| path.display().to_string())?,
    )?)
}
fn metric(t: [Vec<f64>; 2], pct: usize) -> Value {
    let [a, b] = t.map(|v| percentile(v, pct));
    compare(a, b)
}
fn workload(pairs: &[[Value; 2]], cases: &[&str]) -> Result<Value> {
    let mut times = [vec![], vec![]];
    let mut first = [vec![], vec![]];
    let mut warm = [vec![], vec![]];
    for pair in pairs {
        for (which, report) in pair.iter().enumerate() {
            let mut initial = 0.;
            let mut repeated = 0.;
            for &key in cases {
                let samples = report[key]["samples"]
                    .as_array()
                    .context("Missing samples")?;
                ensure!(
                    samples.len() == 22,
                    "Each run requires one initial and 21 subsequent calls"
                );
                initial += samples[0].as_f64().context("Bad initial timing")?;
                for n in &samples[1..] {
                    repeated += n.as_f64().context("Bad repeated timing")?;
                }
            }
            first[which].push(initial);
            warm[which].push(repeated);
            times[which].push(initial + repeated);
        }
    }
    Ok(
        json!({"cases":cases,"callsPerRun":22*cases.len(),"trialsMs":times,"medianMs":metric(times.clone(),50),
        "initialSumMs":metric(first,50),"repeatedSumMs":metric(warm,50)}),
    )
}
fn summarize(root: &Path, count: usize, runs: usize) -> Result<Value> {
    let mut pairs = vec![];
    let mut rss = [vec![], vec![]];
    for trial in 1..=runs {
        let prefix = format!("parity{}-{trial}", count / 1000);
        let pair = [
            read(&root.join(format!("{prefix}/results.json")))?,
            read(&root.join(format!("{prefix}-rust.json")))?,
        ];
        for (idx, r) in pair.iter().enumerate() {
            ensure!(
                r["count"] == count && r["rounds"] == 21,
                "Different record count or rounds"
            );
            let memory = r["rssKiB"].as_array().context("Missing RSS")?;
            let mut total = 0.;
            for value in memory {
                total += value.as_f64().context("Missing memory sample")?;
            }
            rss[idx].push(total / 1024.);
        }
        pairs.push(pair);
    }
    let mut report = json!({"recordCount":count,"runs":runs,"rssMedianMiB":rss.clone().map(|v|percentile(v,50))});
    let mut matched = vec![];
    for key in CASES {
        let mut equal = 0;
        let mut max_delta = 0f64;
        let mut initial = [vec![], vec![]];
        let mut repeated = [vec![], vec![]];
        for pair in &pairs {
            for (idx, r) in pair.iter().enumerate() {
                let data = r[key]["samples"].as_array().context("Non-numeric timing")?;
                ensure!(
                    data.len() == 22 && r[key]["checks"].as_array().is_some_and(|a| a.len() == 22),
                    "Invalid block"
                );
                initial[idx].push(data[0].as_f64().context("Bad timing")?);
                for x in &data[1..] {
                    repeated[idx].push(x.as_f64().context("Bad timing")?);
                }
            }
            let [left, right] = pair
                .each_ref()
                .map(|r| r[key]["checks"].as_array().expect("validated above"));
            for (a, b) in left.iter().zip(right) {
                let x = a[1].as_array().context("Missing original result set")?;
                let y = b[1].as_array().context("Missing Rust result set")?;
                let limit = match key {
                    "features" => 15,
                    "clap" => 20,
                    _ => 100,
                };
                ensure!(x.len() == limit && y.len() == limit, "Invalid page size");
                if a[0] == b[0] && x.iter().zip(y).all(|(x, y)| x[0] == y[0]) {
                    equal += 1;
                    for (before, after) in x.iter().zip(y) {
                        if let (Some(v), Some(w)) = (before[1].as_f64(), after[1].as_f64()) {
                            max_delta = max_delta.max((v - w).abs());
                        }
                    }
                }
            }
        }
        let good = equal == runs * 22;
        if good {
            matched.push(key);
            ensure!(max_delta < 1e-5, "Inconsistent similarity scores");
        } else {
            ensure!(
                count > 20000 && key == "features",
                "Unexpected result mismatch in {key}"
            );
        }
        report[key] = json!({"matches":equal,"total":runs*22,"maxScoreDeltaForEqualIds":max_delta,
            "firstMs":metric(initial,50),"p50Ms":metric(repeated.clone(),50),"p95Ms":metric(repeated,95)});
    }
    report["matched"] = workload(&pairs, &matched)?;
    report["searchOnly"] = workload(&pairs, &["fts", "substring", "filters", "clap"])?;
    Ok(report)
}
/// Compare a fresh run to the full-catalog Rust reference. Replaying all
/// seven cases catches regressions even in the v1 capped search case.
fn replay(root: &Path, path: &Path) -> Result<()> {
    let run = read(path)?;
    let n = run["count"].as_u64().context("Missing fixture count")?;
    ensure!(
        matches!(n, 20_000 | 25_000) && run["rounds"] == 21,
        "Unrecognized replay fixture"
    );
    let pinned = read(&root.join(format!("parity{}-1-rust.json", n / 1000)))?;
    let mut calls = 0;
    for case in CASES {
        let queries = run[case]["checks"].as_array().context("Missing results")?;
        ensure!(queries.len() == 22, "Incorrect call count for {case}");
        for (i, result) in queries.iter().enumerate() {
            let expected = &pinned[case]["checks"][i];
            ensure!(result[0] == expected[0], "{case} call {i} result count");
            let actual = result[1].as_array().context("Missing page")?;
            let wanted = expected[1].as_array().context("Missing expected page")?;
            ensure!(actual.len() == wanted.len(), "{case} call {i} page size");
            for (j, (row, reference)) in actual.iter().zip(wanted).enumerate() {
                ensure!(
                    row[0] == reference[0],
                    "{case} call {i}, row {j} ID changed"
                );
                if let Some(score) = reference[1].as_f64() {
                    let number = row[1].as_f64().context("Missing similarity score")?;
                    ensure!(
                        (score - number).abs() < 1e-5,
                        "{case} call {i}, row {j} score changed"
                    );
                }
            }
            calls += 1;
        }
    }
    eprintln!("Verified counts, IDs, order and scores for {calls} calls ({n} rows)");
    Ok(())
}

fn main() -> Result<()> {
    let dir = std::env::args_os()
        .nth(1)
        .context("Pass the directory of archived JSON reports")?;
    let root = Path::new(&dir);
    for current in std::env::args_os().skip(2) {
        replay(root, Path::new(&current))?;
    }
    let audio = read(&root.join("native-idle.json"))?;
    let db25 = summarize(root, 25000, 3)?;
    let db20 = summarize(root, 20000, 1)?;
    let report = json!({"count25000":db25,"count20000":db20,"audioMs":compare(
        audio["before"].as_f64().context("audio baseline")?,audio["after"].as_f64().context("audio comparison")?)});
    println!("{report:#}");
    Ok(())
}

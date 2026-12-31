//! Reproducible timings of the actual UI-to-library call boundary.
//! Enabled only by --bench-library; like --verify, runs in a fresh temporary profile.
//! Excludes text debounce, drawing, frame pacing, fixture generation and verification.
use super::*;
use anyhow::{Result, bail, ensure};
use serde_json::{Value, json};

#[cfg(target_os = "macos")]
fn memory() -> Option<u64> {
    let result = std::process::Command::new("ps")
        .args(["-o", "rss=", "-p", &std::process::id().to_string()])
        .output()
        .ok()?;
    String::from_utf8(result.stdout).ok()?.trim().parse().ok()
}
#[cfg(not(target_os = "macos"))]
fn memory() -> Option<u64> {
    None
}

impl Hub {
    pub(super) fn benchmark_tick(&mut self, ctx: &Context) {
        if self.capture_sent || self.start.elapsed() > Duration::from_secs(40) {
            ctx.send_viewport_cmd(ViewportCommand::Close);
            return;
        }
        ctx.request_repaint_after(Duration::from_millis(32));
        if !self.loaded || !self.waiting.is_empty() || self.waves.len() < 10 {
            return;
        }
        let ready = *self.ready_at.get_or_insert_with(Instant::now);
        if ready.elapsed() < Duration::from_millis(1500) {
            return;
        }
        let path = self.launch.bench.as_ref().unwrap();
        let result = self.query_timings(21).and_then(|output| {
            std::fs::write(path, serde_json::to_vec(&output)?)?;
            Ok(())
        });
        self.output_written = result.is_ok();
        if let Err(e) = result {
            eprintln!("Library benchmark failed: {e:#}");
        }
        self.capture_sent = true;
        ctx.send_viewport_cmd(ViewportCommand::Close);
    }

    fn query_timings(&self, rounds: usize) -> Result<Value> {
        let count = self.data.all.len();
        ensure!(
            self.launch.demo && count >= 100,
            "Only a disposable fixture may be measured"
        );
        let mut report = json!({"count":count,"offscreen":offscreen::active(),"rounds":rounds,"scale":self.icons.density,"rssBeforeKiB":memory()});
        for case in [
            "ordered",
            "page",
            "fts",
            "substring",
            "filters",
            "features",
            "clap",
        ] {
            let mut checks = vec![];
            let mut samples = vec![];
            for i in 0..=rounds {
                let id = 1 + (i % 300) as i64;
                let mut f = Filter::default();
                let mut similar = None;
                let mut offset = 0;
                let mut limit = 100;
                match case {
                    "ordered" => {
                        f.sort = Sort::Plays;
                        f.desc = true;
                    }
                    "page" => offset = count - limit,
                    "fts" => f.text = "kick".into(),
                    "substring" => f.text = "族鼓".into(),
                    "filters" => {
                        f.bpm_min = 100;
                        f.bpm_max = 132;
                        f.key = "A".into();
                    }
                    "features" => {
                        similar = Some(Seed::Library(id, "audio"));
                        limit = 15;
                    }
                    "clap" => {
                        similar = Some(Seed::Library(id, "clap"));
                        limit = 20;
                    }
                    _ => unreachable!(),
                }
                let is_similarity = similar.is_some();
                let start = Instant::now();
                self.backend.query_with_limit(f, similar, None, limit);
                let expected = self.backend.rev.load(Ordering::Acquire);
                let snapshot = loop {
                    match self.backend.rx.recv_timeout(Duration::from_secs(5))? {
                        Reply::Data(rev, view) if rev == expected => break view,
                        Reply::Error(e) => bail!("{e}"),
                        _ => {}
                    }
                    ensure!(
                        start.elapsed() < Duration::from_secs(5),
                        "No matching library response"
                    );
                };
                let page: Vec<_> = snapshot
                    .rows
                    .iter()
                    .skip(offset)
                    .take(limit)
                    .cloned()
                    .collect();
                let elapsed = start.elapsed().as_secs_f64() * 1e3;
                samples.push(elapsed);
                ensure!(page.len() == limit, "Unexpected {case} length");
                let rows = page
                    .iter()
                    .map(|row| (row.id, snapshot.scores.get(&row.id).copied()))
                    .collect::<Vec<_>>();
                let total = (!is_similarity).then_some(snapshot.rows.len());
                checks.push((total, rows));
            }
            let mut warm = samples[1..].to_vec();
            warm.sort_by(f64::total_cmp);
            report[case] = json!({"first":samples[0],"firstId":checks[0].1[0].0,"samples":samples,"checks":checks,
                "p50":warm[rounds.div_ceil(2)-1],"p95":warm[(rounds*95).div_ceil(100)-1]});
        }
        report["rssKiB"] = json!([memory()]);
        Ok(report)
    }
}

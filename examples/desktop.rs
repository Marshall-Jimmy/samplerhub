//! Open a populated disposable library offscreen by default. The explicit
//! --visible-test-window option measures a real desktop launch. Timing starts before
//! spawning the process, ends after the first complete list + visible waveforms.
use anyhow::{Context, Result, ensure};
use samplerhub::{
    fixture,
    store::{FILE, Store},
};
use serde_json::{Value, json};
use std::{
    process::Command,
    time::{Duration, Instant},
};
#[cfg(target_os = "macos")]
fn rss(pid: u32) -> Option<u64> {
    let out = Command::new("ps")
        .args(["-o", "rss=", "-p", &pid.to_string()])
        .output()
        .ok()?;
    String::from_utf8(out.stdout).ok()?.trim().parse().ok()
}
#[cfg(not(target_os = "macos"))]
fn rss(_pid: u32) -> Option<u64> {
    None
}
fn main() -> Result<()> {
    let exe = std::env::args_os()
        .nth(1)
        .context("Specify the release samplerhub binary")?;
    let visible = std::env::args_os()
        .skip(2)
        .any(|s| s == "--visible-test-window");
    let root = tempfile::tempdir()?;
    let mut store = Store::open(&root.path().join(FILE))?;
    fixture::seed(&mut store, 25000)?;
    drop(store);
    let mut rows = Vec::new();
    let mut times = Vec::new();
    let mut rss_samples = Vec::new();
    for n in 0..8 {
        let flag = root.path().join(format!("ready-{n}.json"));
        let start = Instant::now();
        let mut child = Command::new(&exe)
            .arg(if visible {
                "--visible-test-window"
            } else {
                "--offscreen"
            })
            .arg("--profile")
            .arg(root.path())
            .arg("--measure-ready")
            .arg(&flag)
            .spawn()?;
        let mut report: Value = loop {
            if let Ok(bytes) = std::fs::read(&flag)
                && let Ok(r) = serde_json::from_slice(&bytes)
            {
                break r;
            }
            ensure!(
                child.try_wait()?.is_none(),
                "Window closed before library became ready"
            );
            if start.elapsed() > Duration::from_secs(30) {
                let _ = child.kill();
                let _ = child.wait();
                anyhow::bail!("Startup timed out");
            }
            std::thread::sleep(Duration::from_millis(1));
        };
        let time = start.elapsed().as_secs_f64() * 1000.;
        std::thread::sleep(Duration::from_millis(180));
        let mem = rss(child.id());
        loop {
            if let Some(exit) = child.try_wait()? {
                ensure!(exit.success(), "Desktop process failed");
                break;
            }
            if start.elapsed() > Duration::from_secs(30) {
                let _ = child.kill();
                let _ = child.wait();
                anyhow::bail!("Benchmark window did not close");
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        ensure!(
            report["rows"] == 25000 && report["waves"].as_u64().unwrap_or_default() >= 10,
            "Wrong fixture or not all visible rows were rendered: {report}"
        );
        report["timeMs"] = json!(time);
        report["rssKiB"] = json!(mem);
        rows.push(report);
        if n > 0 {
            times.push(time);
            if let Some(value) = mem {
                rss_samples.push(value);
            }
        }
    }
    times.sort_by(f64::total_cmp);
    rss_samples.sort_unstable();
    println!(
        "{:#}",
        json!({"rows":25000,"offscreen":!visible,"firstMs":rows[0]["timeMs"],"p50Ms":times[3],"rssKiB":rss_samples.get(3),
        "trials":rows,"rounds":7,"note":"Mac RSS via ps 180 ms after ready. Excludes seed time and includes process launch."})
    );
    Ok(())
}

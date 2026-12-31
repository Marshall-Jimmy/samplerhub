//! Compare two release analyzers on the same synthetic PCM, metadata and thread count.
//! Run with: cargo run --locked --example compare -- OLD_CORE NEW_CORE
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use std::{
    io::Write,
    path::Path,
    process::{Command, Stdio},
    time::Instant,
};
fn fixtures(dir: &Path) -> Result<Vec<u8>> {
    let mut data = vec![];
    for i in 0..20u32 {
        let hz: u32 = [22050, 44100, 48000, 96000][i as usize % 4];
        let n = (hz as f64 * [0.12, 0.5, 2.5, 4., 10.][i as usize % 5]) as u32;
        let channels = if i % 3 == 0 { 2u16 } else { 1 };
        let mut seed = 42 + i;
        let size = n * 2 * channels as u32;
        let mut b = Vec::with_capacity(size as usize + 44);
        b.extend(b"RIFF");
        b.extend((size + 36).to_le_bytes());
        b.extend(b"WAVEfmt ");
        b.extend(16u32.to_le_bytes());
        b.extend(1u16.to_le_bytes());
        b.extend(channels.to_le_bytes());
        b.extend(hz.to_le_bytes());
        b.extend((hz * channels as u32 * 2).to_le_bytes());
        b.extend((channels * 2).to_le_bytes());
        b.extend(16u16.to_le_bytes());
        b.extend(b"data");
        b.extend(size.to_le_bytes());
        for frame in 0..n {
            let t = frame as f64 / hz as f64;
            let chirp = (std::f64::consts::TAU * (145. + 31. * i as f64 + t * 20.) * t).sin();
            for _ in 0..channels {
                seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
                let noise = seed as f64 / 2147483648. - 1.;
                let value = if i == 1 {
                    0i16
                } else {
                    ((noise * 0.2 + chirp * 0.6) * 24000.).round() as i16
                };
                b.extend(value.to_le_bytes());
            }
        }
        let name = format!("probe-{i}.wav");
        let path = dir.join(&name);
        std::fs::write(&path, b)?;
        writeln!(data, "{}", json!({"name":name,"path":path}))?;
    }
    Ok(data)
}
fn run(path: &Path, input: &[u8]) -> Result<(f64, f64, Vec<Value>)> {
    let t = Instant::now();
    let mut child = Command::new(path)
        .args(["analyze", "--stream", "--threads", "3"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()?;
    child.stdin.take().context("stdin")?.write_all(input)?;
    let r = child.wait_with_output()?;
    let elapsed = t.elapsed().as_secs_f64() * 1000.;
    ensure!(r.status.success(), "{} failed", path.display());
    let mut messages = std::str::from_utf8(&r.stdout)?
        .lines()
        .map(serde_json::from_str::<Value>)
        .collect::<Result<Vec<_>, _>>()?;
    let done = messages.pop().context("summary")?;
    ensure!(
        done["okCount"] == 20 && messages.len() == 20,
        "Missing results: {done}"
    );
    let mut values = vec![];
    for mut data in messages {
        let record = data["result"].as_object_mut().context("result")?;
        record.remove("elapsedMs");
        record.remove("path");
        values.push(data["result"].take());
    }
    values.sort_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));
    Ok((
        elapsed,
        done["elapsedMs"].as_f64().unwrap_or_default(),
        values,
    ))
}
fn main() -> Result<()> {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    ensure!(args.len() == 2, "OLD_CORE NEW_CORE");
    let dir = tempfile::tempdir()?;
    let input = fixtures(dir.path())?;
    let mut reference: Option<Vec<Value>> = None;
    let mut new_reference: Option<Vec<Value>> = None;
    let mut times = [vec![], vec![]];
    let mut trials = vec![];
    for trial in 0..=11 {
        let mut row = json!({});
        for which in if trial % 2 == 0 { [0, 1] } else { [1, 0] } {
            let (wall, inner, result) = run(Path::new(&args[which]), &input)?;
            if which == 0 {
                if let Some(ref old) = reference {
                    ensure!(old == &result, "Baseline output changed");
                } else {
                    reference = Some(result);
                }
            } else if let Some(ref saved) = new_reference {
                ensure!(saved == &result, "New output changed");
            } else {
                let original = reference.as_ref().context("no reference")?;
                for (a, b) in result.iter().zip(original) {
                    let mut comparable = a.clone();
                    // At 22.05 kHz this 120 ms file is shorter than the legacy 4096-frame gate.
                    if a["name"] == "probe-0.wav" {
                        for key in ["features", "peaks", "waveform"] {
                            ensure!(b[key].is_null(), "Legacy now produces {key}");
                            if b.get(key).is_none() {
                                comparable.as_object_mut().unwrap().remove(key);
                            } else {
                                comparable[key] = Value::Null;
                            }
                        }
                        ensure!(
                            a["features"]["featureVector"].is_array() && a["waveform"].is_array(),
                            "Short-file regression"
                        );
                    }
                    if comparable != *b {
                        for (key, value) in comparable.as_object().context("record")? {
                            ensure!(value == &b[key], "{} differs in {key}", a["name"]);
                        }
                        anyhow::bail!("{} differs", a["name"]);
                    }
                }
                new_reference = Some(result);
            }
            if trial > 0 {
                times[which].push(wall);
                row[["before", "after"][which]] = json!({"wall":wall,"inner":inner});
            }
        }
        if trial > 0 {
            trials.push(row);
        }
    }
    for list in &mut times {
        list.sort_by(f64::total_cmp);
    }
    let hash = blake3::hash(&serde_json::to_vec(&reference)?)
        .to_hex()
        .to_string();
    println!(
        "{:#}",
        json!({"trials":trials,"files":20,"threads":3,"before":times[0][5],"after":times[1][5],
        "speedup":times[0][5]/times[1][5],"identicalRows":19,"shortFileNewAnalysis":"probe-0.wav","baselineBlake3":hash,
        "newBlake3":blake3::hash(&serde_json::to_vec(&new_reference)?).to_hex().to_string()})
    );
    Ok(())
}

use samplerhub::{analyze, mp3_wav, scan};

use analyze::AnalyzeConfig;
use std::io::BufWriter;
use std::sync::{Arc, Mutex};

fn run_scan(args: &[String]) -> Result<(), String> {
    let mut roots: Vec<String> = Vec::new();
    let mut exts = String::from(samplerhub::import::EXT);
    let mut ndjson = false;
    let mut batch_size = 2000usize;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--root" => {
                i += 1;
                if let Some(v) = args.get(i) {
                    roots.push(v.clone());
                }
            }
            "--exts" => {
                i += 1;
                if let Some(v) = args.get(i) {
                    exts = v.clone();
                }
            }
            "--ndjson" => ndjson = true,
            "--batch-size" => {
                i += 1;
                if let Some(v) = args.get(i).and_then(|s| s.parse::<usize>().ok()) {
                    batch_size = v;
                }
            }
            other => return Err(format!("unknown argument: {other}")),
        }
        i += 1;
    }
    if roots.is_empty() {
        return Err("--root is required".to_string());
    }
    if ndjson {
        let stdout = std::io::stdout();
        let out = Arc::new(Mutex::new(BufWriter::new(stdout)));
        return scan::run_scan_stream(&roots, &exts, batch_size, out);
    }
    let started = std::time::Instant::now();
    let (files, _, _) = scan::scan_multi(&roots, &exts)?;
    let out = serde_json::json!({
        "version": 1,
        "count": files.len(),
        "elapsedMs": started.elapsed().as_secs_f64() * 1000.0,
        "files": files,
    });
    println!(
        "{}",
        serde_json::to_string(&out).map_err(|e| e.to_string())?
    );
    Ok(())
}

fn run_analyze_cmd(args: &[String]) -> Result<(), String> {
    let mut cfg = AnalyzeConfig::default();
    let mut stream = false;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--stream" => stream = true,
            "--no-peaks" => cfg.with_peaks = false,
            "--max-seconds" => {
                i += 1;
                if let Some(v) = args.get(i).and_then(|s| s.parse::<f64>().ok())
                    && v.is_finite()
                    && v >= 0.2
                {
                    cfg.max_seconds = v;
                }
            }
            "--feature-seconds" => {
                i += 1;
                if let Some(v) = args.get(i).and_then(|s| s.parse::<f64>().ok())
                    && v.is_finite()
                    && v >= 0.2
                {
                    cfg.feature_seconds = v;
                }
            }
            "--key-frames" => {
                i += 1;
                if let Some(v) = args.get(i).and_then(|s| s.parse::<usize>().ok()) {
                    cfg.max_key_frames = v.max(1);
                }
            }
            "--threads" => {
                i += 1;
                if let Some(v) = args.get(i).and_then(|s| s.parse::<usize>().ok()) {
                    cfg.threads = v;
                }
            }
            other => return Err(format!("unknown argument: {other}")),
        }
        i += 1;
    }
    if stream {
        analyze::run_analyze_stream(&cfg)
    } else {
        analyze::run_analyze(&cfg)
    }
}

fn device_test() -> anyhow::Result<()> {
    use samplerhub::{
        audio::Clip,
        engine::{Engine, PREVIEW},
    };
    use std::time::{Duration, Instant};
    let start = Instant::now();
    let engine = Engine::open("", 0.)?;
    let clip = Clip::new(vec![[0.; 2]; 4800], 48000);
    engine.play(PREVIEW, clip, 7, 0., Some((0., 1.)), false)?;
    let deadline = Instant::now() + Duration::from_secs(4);
    let wait = |test: fn(samplerhub::engine::Status) -> bool| -> anyhow::Result<()> {
        while !test(engine.status(PREVIEW)) {
            anyhow::ensure!(Instant::now() < deadline, "No device callback");
            std::thread::sleep(Duration::from_millis(3));
        }
        Ok(())
    };
    wait(|s| s.playing && s.progress > 0.)?;
    let latency = start.elapsed();
    engine.pause(PREVIEW, true);
    wait(|s| !s.playing)?;
    engine.seek(PREVIEW, 0.5);
    wait(|s| (s.progress - 0.5).abs() < 0.001)?;
    engine.repeat(PREVIEW, None);
    engine.pause(PREVIEW, false);
    wait(|s| s.finished == 7)?;
    println!(
        "Device {} · {} Hz · first callback within {:?} · muted loop/pause/seek/end OK",
        engine.device, engine.rate, latency
    );
    Ok(())
}

fn main() {
    // Keep panics isolated per file via catch_unwind without dumping backtraces to stderr.
    std::panic::set_hook(Box::new(|_| {}));
    let args: Vec<String> = std::env::args().collect();
    let sub = args.get(1).map(|s| s.as_str()).unwrap_or("");
    const HELP: &str = "samplerhub-core COMMAND
  scan --root DIR [--exts wav,mp3] [--ndjson] [--batch-size N]
  analyze [--stream] [--max-seconds N] [--feature-seconds N] [--threads N] [--no-peaks]
  mp3-wav --in INPUT --out OUTPUT [--duration-ms N] [--bpm N] [--cut-delay 0|1]
  benchmark [COUNT] [ROUNDS]
  device-test
  version";
    let result = match sub {
        "device-test" => device_test().map_err(|e| e.to_string()),
        "scan" => run_scan(&args[2..]),
        "analyze" => run_analyze_cmd(&args[2..]),
        "mp3-wav" => mp3_wav::run_mp3_wav(&args[2..]),
        "benchmark" => {
            let count = args.get(2).map_or(Ok(25000), |s| s.parse::<usize>());
            let rounds = args.get(3).map_or(Ok(21), |s| s.parse::<usize>());
            match (count, rounds) {
                (Ok(n), Ok(r)) => samplerhub::fixture::benchmark(n, r)
                    .map(|report| println!("{report:#}"))
                    .map_err(|e| e.to_string()),
                _ => Err("Expected positive benchmark count and repetitions".into()),
            }
        }
        "version" | "--version" => {
            println!("{}", env!("CARGO_PKG_VERSION"));
            Ok(())
        }
        "--help" | "-h" | "help" => {
            println!("{HELP}");
            Ok(())
        }
        _ => Err(format!("usage: {HELP}")),
    };
    if let Err(err) = result {
        eprintln!("error: {err}");
        std::process::exit(1);
    }
}

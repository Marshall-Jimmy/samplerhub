#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]
mod ui;
use anyhow::{Context, Result, bail};
use samplerhub::{
    prefs::{Preferences, View},
    store::{self, Store},
};
use std::path::PathBuf;
#[derive(Default)]
struct Launch {
    visible_test: bool,
    density: Option<f32>,
    measure: Option<PathBuf>,
    bench: Option<PathBuf>,
    fixture_count: Option<usize>,
    model: Option<PathBuf>,
    verify: Option<PathBuf>,
    profile: PathBuf,
    capture: Option<PathBuf>,
    demo: bool,
    view: String,
    query: String,
    imports: Vec<PathBuf>,
    dark: Option<bool>,
    language: Option<String>,
    size: Option<[f32; 2]>,
    scale: Option<f32>,
    selected: Option<i64>,
}
fn run() -> Result<()> {
    let mut args = std::env::args_os().skip(1);
    let mut launch = Launch::default();
    let mut require_headless = false;
    let tmp;
    while let Some(arg) = args.next() {
        let mut val = || args.next().context("缺少启动参数");
        match arg.to_str().unwrap_or("") {
            "--verify" => {
                launch.verify = Some(val()?.into());
                launch.demo = true;
            }
            "--demo" => launch.demo = true,
            "--visible-test-window" => launch.visible_test = true,
            "--offscreen" => require_headless = true,
            "--density" => launch.density = Some(val()?.to_string_lossy().parse()?),
            "--fixture-count" => launch.fixture_count = Some(val()?.to_string_lossy().parse()?),
            "--measure-ready" => launch.measure = Some(val()?.into()),
            "--bench-library" => {
                launch.bench = Some(val()?.into());
                launch.demo = true;
            }
            "--model-dir" => launch.model = Some(val()?.into()),
            "--profile" => launch.profile = val()?.into(),
            "--capture" => launch.capture = Some(val()?.into()),
            "--view" => launch.view = val()?.to_string_lossy().into_owned(),
            "--query" => launch.query = val()?.to_string_lossy().into_owned(),
            "--language" => launch.language = Some(val()?.to_string_lossy().into_owned()),
            "--dark" => launch.dark = Some(true),
            "--light" => launch.dark = Some(false),
            "--select" => launch.selected = Some(val()?.to_string_lossy().parse()?),
            "--scale" => launch.scale = Some(val()?.to_string_lossy().parse()?),
            "--size" => {
                let size = val()?;
                let size = size.to_string_lossy();
                let (w, h) = size.split_once('x').context("1280x800")?;
                launch.size = Some([w.parse()?, h.parse()?]);
            }
            "--version" => {
                println!("SamplerHub {}", env!("CARGO_PKG_VERSION"));
                return Ok(());
            }
            "--help" => {
                println!(
                    "samplerhub [--profile DIR] [--model-dir DIR] [--demo] [--offscreen] [--view list|grid|wave|pad|sequencer|stacks|scene|board|cue|settings|online|splice|ai] [--capture FILE.png] [--verify FILE.json] [--density 1|2] [--dark] [--query TEXT] [files...]\nCapture, verification, --measure-ready and --bench-library run offscreen by default. Use --profile DIR to capture a specific library. --demo, --verify and --bench-library always use disposable data."
                );
                return Ok(());
            }
            s if s.starts_with("-psn_") => {}
            s if s.starts_with('-') => bail!("未知参数 {s}"),
            _ => launch.imports.push(arg.into()),
        }
    }
    let outputs = [
        &launch.verify,
        &launch.capture,
        &launch.measure,
        &launch.bench,
    ]
    .into_iter()
    .flatten()
    .count();
    anyhow::ensure!(outputs <= 1, "每次只能指定一种测试或截图输出");
    if launch.verify.is_some() {
        anyhow::ensure!(
            launch.fixture_count.is_none_or(|n| n == 25000),
            "交互验证需要 25000 条测试样本"
        );
    }
    if require_headless {
        launch.visible_test = false;
        anyhow::ensure!(outputs == 1, "离屏模式需要指定验证、截图或测量结果路径");
    }
    let silent = outputs == 1 && !launch.visible_test;
    if launch.demo {
        tmp = tempfile::tempdir()?;
        launch.profile = tmp.path().to_owned();
        let mut store = Store::open(&launch.profile.join(store::FILE))?;
        samplerhub::fixture::seed(&mut store, launch.fixture_count.unwrap_or(25000))?;
    } else if silent && launch.profile.as_os_str().is_empty() {
        // Keep automated checks away from a real library, even when --demo is omitted.
        tmp = tempfile::tempdir()?;
        launch.profile = tmp.path().to_owned();
    } else if launch.profile.as_os_str().is_empty() {
        launch.profile = dirs::data_local_dir()
            .context("找不到应用数据目录")?
            .join("SamplerHub Rust");
    }
    std::fs::create_dir_all(&launch.profile)?;
    let mut prefs: Preferences = {
        let db = store::connect(&launch.profile.join(store::FILE))?;
        store::schema(&db)?;
        store::load(&db, "preferences")?
    };
    if let Some(d) = launch.dark {
        prefs.dark = d;
    }
    if let Some(l) = launch.language.take() {
        prefs.lang = l;
    }
    if let Some(f) = launch.scale {
        prefs.layout.scale = f;
    }
    if let Some(dir) = &launch.model {
        prefs.model_path = dir.to_string_lossy().into_owned();
    }
    prefs.sanitize();
    match launch.view.as_str() {
        "grid" => prefs.view = View::Grid,
        "wave" | "waveform" => prefs.view = View::Wave,
        "list" => prefs.view = View::List,
        _ => {}
    }
    let check = launch.verify.clone();
    if silent {
        ui::offscreen::run(launch, prefs)?;
    } else {
        let icon = eframe::icon_data::from_png_bytes(include_bytes!("../assets/icon_256.png"))?;
        let viewport = egui::ViewportBuilder::default()
            .with_title("Jima's SamplerHub")
            .with_app_id("site.samplerhub.native")
            .with_decorations(false)
            .with_inner_size(launch.size.unwrap_or([1280., 800.]))
            .with_min_inner_size([860., 570.])
            .with_resizable(true)
            .with_icon(icon);
        let options = eframe::NativeOptions {
            viewport,
            centered: true,
            renderer: eframe::Renderer::Glow,
            vsync: true,
            ..Default::default()
        };
        eframe::run_native(
            "Jima's SamplerHub",
            options,
            Box::new(move |cc| Ok(Box::new(ui::Hub::new(cc, launch, prefs)))),
        )
        .map_err(|e| anyhow::anyhow!("{e}"))?;
    }
    if let Some(path) = check {
        let report: serde_json::Value = serde_json::from_slice(&std::fs::read(path)?)?;
        anyhow::ensure!(report["passed"] == true, "UI 验证未通过");
    }
    Ok(())
}
fn main() {
    if let Err(e) = run() {
        if std::env::args_os().any(|a| {
            a == "--offscreen"
                || a == "--verify"
                || a == "--capture"
                || a == "--bench-library"
                || a == "--measure-ready"
        }) {
            eprintln!("{e:#}");
            std::process::exit(1);
        }
        eprintln!("{e:#}");
        #[cfg(all(windows, not(debug_assertions)))]
        rfd::MessageDialog::new()
            .set_level(rfd::MessageLevel::Error)
            .set_title("SamplerHub")
            .set_description(format!("{e:#}"))
            .show();
        std::process::exit(1);
    }
}

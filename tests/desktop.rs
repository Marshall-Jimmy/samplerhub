//! The checks below must always run without a desktop, network or audio hardware.
use anyhow::Result;
use std::{fs, process::Command};

fn desktop() -> Command {
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_samplerhub"));
    cmd.arg("--offscreen");
    cmd
}

#[test]
fn demo_is_disposable_and_headless() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let profile = temp.path().join("用户曲库 with spaces");
    fs::create_dir(&profile)?;
    let sentinel = profile.join(samplerhub::store::FILE);
    fs::write(&sentinel, b"untouched")?;
    let result = temp.path().join("ready.json");
    let output = desktop()
        .arg("--profile")
        .arg(&profile)
        .args([
            "--demo",
            "--density",
            "1",
            "--fixture-count",
            "600",
            "--measure-ready",
        ])
        .arg(&result)
        .output()?;
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let report: serde_json::Value = serde_json::from_slice(&fs::read(result)?)?;
    assert_eq!(report["rows"], 600);
    assert_eq!(report["offscreen"], true);
    assert_eq!(report["scale"], 1.);
    assert_eq!(fs::read(sentinel)?, b"untouched");
    assert_eq!(fs::read_dir(profile)?.count(), 1);
    Ok(())
}

#[test]
fn bad_arguments_do_not_open_a_window_or_use_a_stale_report() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let stale = temp.path().join("result.json");
    fs::write(&stale, r#"{"passed":true}"#)?;
    assert!(!desktop().output()?.status.success());
    assert!(
        !desktop()
            .arg("--verify")
            .arg(&stale)
            .arg("--capture")
            .arg(&stale)
            .output()?
            .status
            .success()
    );
    assert!(
        !desktop()
            .args(["--density", "NaN", "--measure-ready"])
            .arg(&stale)
            .output()?
            .status
            .success()
    );
    assert_eq!(fs::read_to_string(stale)?, r#"{"passed":true}"#);
    assert!(
        !desktop()
            .arg("--measure-ready")
            .arg(temp.path().join("absent/ready.json"))
            .output()?
            .status
            .success()
    );
    Ok(())
}
#[test]
fn documented_module_is_an_importable_workflow() -> Result<()> {
    let docs = include_str!("../docs/modding-guide.md");
    let json = docs
        .split_once("```json")
        .unwrap()
        .1
        .split_once("```")
        .unwrap()
        .0;
    let temp = tempfile::tempdir()?;
    let file = temp.path().join("module.json");
    fs::write(&file, json)?;
    let module = samplerhub::prefs::Module::read(&file)?;
    let classifier = samplerhub::catalog::Classifier::compile(&module.rules)?;
    assert_eq!(
        classifier.classify("Isolated_BD_120.wav", ""),
        module.filter.category
    );
    assert_eq!(module.layout.as_ref().unwrap().row, 48.);
    fs::write(&file, json.replace("(^|[_ -])", "["))?;
    assert!(samplerhub::prefs::Module::read(&file).is_err());
    Ok(())
}

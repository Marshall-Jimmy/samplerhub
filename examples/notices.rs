//! Generate third-party attribution for the two release targets from their locked
//! dependency trees. This example only reads local Cargo package data.
use anyhow::{Context, Result, ensure};
use std::{
    collections::{BTreeMap, BTreeSet},
    fmt::Write as _,
    fs,
    path::{Path, PathBuf},
    process::Command,
};

fn license_files(dir: &Path) -> Result<Vec<PathBuf>> {
    let mut paths = vec![];
    for f in fs::read_dir(dir)? {
        let f = f?;
        let name = f.file_name().to_string_lossy().to_ascii_lowercase();
        if f.file_type()?.is_dir()
            && matches!(name.as_str(), "license" | "licenses" | "licences" | "fonts")
        {
            let sub = f.path();
            for file in fs::read_dir(sub)? {
                let file = file?;
                if file.file_type()?.is_file()
                    && (name != "fonts" || file.path().extension().is_some_and(|e| e == "txt"))
                {
                    paths.push(file.path());
                }
            }
        } else if f.file_type()?.is_file()
            && [
                "license",
                "licence",
                "copying",
                "notice",
                "copyright",
                "unlicense",
                "patents",
                "authors",
            ]
            .iter()
            .any(|s| name.starts_with(s))
        {
            paths.push(f.path());
        }
    }
    paths.sort();
    Ok(paths)
}
fn main() -> Result<()> {
    let mut packages = BTreeSet::new();
    for target in [
        "aarch64-apple-darwin",
        "x86_64-apple-darwin",
        "x86_64-pc-windows-gnu",
        "x86_64-pc-windows-msvc",
        "x86_64-unknown-linux-gnu",
    ] {
        let out = Command::new("cargo")
            .args([
                "tree",
                "--locked",
                "--offline",
                "--target",
                target,
                "-e",
                "normal,build",
                "--format",
                "{p}|{l}|{r}",
                "--prefix",
                "none",
            ])
            .output()?;
        ensure!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        for line in String::from_utf8(out.stdout)?.lines() {
            if !line.starts_with("samplerhub ") {
                packages.insert(line.trim_end_matches(" (*)").to_owned());
            }
        }
    }
    let cargo = std::env::var_os("CARGO_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| dirs::home_dir().unwrap().join(".cargo"));
    let registries = fs::read_dir(cargo.join("registry/src"))?
        .filter_map(Result::ok)
        .map(|f| f.path())
        .collect::<Vec<_>>();
    let mut sources = BTreeMap::<String, Vec<String>>::new();
    let mut text = String::from(
        "SamplerHub native desktop • third-party notices\n\nProject and bundled UI assets: see LICENSE (jimmma).\nTargets: Apple Silicon and Intel macOS, x86_64 Windows and Linux. Build dependencies included.\nSee Cargo.lock for exact package checksums. The SQLite amalgamation is included by libsqlite3-sys.\nSystem font files are loaded from the user's OS and are not redistributed.\nThe optional text model is not included in the application.\n\n",
    );
    writeln!(&mut text, "PACKAGES ({})\n", packages.len())?;
    for package in packages {
        let mut parts = package.split('|');
        let name_version = parts
            .next()
            .context("name")?
            .trim_end_matches(" (proc-macro)");
        let license = parts.next().context("license")?;
        let repo = parts.next().unwrap_or_default();
        let (name, version) = name_version.split_once(" v").context("version")?;
        let dir = registries
            .iter()
            .map(|r| r.join(format!("{name}-{version}")))
            .find(|p| p.is_dir())
            .with_context(|| name_version.to_owned())?;
        let paths = license_files(&dir)?;
        writeln!(
            &mut text,
            "{name_version} | {license}\n  {repo}\n  https://crates.io/api/v1/crates/{name}/{version}/download"
        )?;
        if paths.is_empty() {
            eprintln!("No packaged license file: {name_version} ({license})");
        }
        for path in paths {
            let body = String::from_utf8_lossy(&fs::read(&path)?)
                .replace("\r\n", "\n")
                .trim()
                .to_owned();
            if body.is_empty() {
                continue;
            }
            let label = format!("{name_version}/{}", path.strip_prefix(&dir)?.display());
            sources.entry(body).or_default().push(label);
        }
    }
    writeln!(&mut text, "\nLICENSE TEXTS AND NOTICES\n")?;
    for (license, crates) in sources {
        writeln!(
            &mut text,
            "{}\n{}\n\n{}\n",
            "=".repeat(74),
            crates.join("\n"),
            license
        )?;
    }
    let text = text
        .trim_end()
        .lines()
        .map(str::trim_end)
        .collect::<Vec<_>>()
        .join("\n");
    fs::write("licenses/THIRD_PARTY.txt", text + "\n")?;
    Ok(())
}

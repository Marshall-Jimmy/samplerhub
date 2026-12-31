//! Build portable desktop archives. Run from the project root:
//! cargo run --locked --example package -- TARGET BINARY_DIR DESTINATION
//! The target can also be universal-apple-darwin for an existing lipo build.
use anyhow::{Context, Result, bail, ensure};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    env,
    fs::{self, File},
    io::{self, Write},
    path::{Path, PathBuf},
    process::Command,
};
use zip::{ZipWriter, write::SimpleFileOptions as Options};

const VERSION: &str = env!("CARGO_PKG_VERSION");
const CODE: &[&str] = &[
    "Cargo.toml",
    "Cargo.lock",
    "build.rs",
    ".gitignore",
    "src",
    "examples",
    "tests",
    "assets",
    "licenses",
    "LICENSE",
    "README.md",
    "README.zh-CN.md",
    "THIRD_PARTY_NOTICES.md",
    "PRIVACY.md",
    "SECURITY.md",
    "docs/native",
    "docs/modding-guide.md",
    "CHANGELOG.md",
    "screenshots",
];
const DOCUMENTS: &[&str] = &[
    "LICENSE",
    "assets/icon_256.png",
    "licenses",
    "README.md",
    "README.zh-CN.md",
    "PRIVACY.md",
    "SECURITY.md",
    "THIRD_PARTY_NOTICES.md",
    "docs/native",
    "docs/modding-guide.md",
    "CHANGELOG.md",
    "screenshots",
];

fn options(executable: bool) -> Options {
    Options::default().unix_permissions(if executable { 0o755 } else { 0o644 })
}
fn add(zip: &mut ZipWriter<File>, src: &Path, dest: &str, executable: bool) -> Result<()> {
    let meta = src
        .symlink_metadata()
        .with_context(|| src.display().to_string())?;
    ensure!(
        !meta.is_symlink(),
        "not packaging symlink {}",
        src.display()
    );
    if meta.is_dir() {
        let mut files = fs::read_dir(src)?.collect::<io::Result<Vec<_>>>()?;
        files.sort_by_key(|f| f.file_name());
        for f in files {
            let name = f.file_name();
            let key = name.to_str().context("invalid UTF-8 filename")?;
            if key.starts_with('.') {
                continue;
            }
            let path = format!("{dest}/{key}");
            add(
                zip,
                &f.path(),
                &path,
                path.ends_with("/Contents/MacOS/samplerhub"),
            )?;
        }
    } else {
        ensure!(meta.is_file(), "not an ordinary file");
        zip.start_file(dest, options(executable))?;
        io::copy(&mut File::open(src)?, zip)?;
    }
    Ok(())
}
fn finish(zip: ZipWriter<File>, path: &Path) -> Result<()> {
    let mut file = zip.finish()?;
    file.sync_all()?;
    use io::{Seek, SeekFrom};
    file.seek(SeekFrom::Start(0))?;
    let mut hash = Sha256::new();
    io::copy(&mut file, &mut hash)?;
    println!("{:x}  {}", hash.finalize(), path.display());
    Ok(())
}
fn start(path: &Path) -> Result<ZipWriter<File>> {
    Ok(ZipWriter::new(
        File::options()
            .read(true)
            .write(true)
            .create(true)
            .truncate(true)
            .open(path)?,
    ))
}
fn source_archive(dest: &Path) -> Result<()> {
    let mut zip = start(dest)?;
    for path in CODE {
        add(
            &mut zip,
            Path::new(path),
            &format!("SamplerHub/{path}"),
            false,
        )?;
    }
    finish(zip, dest)
}

#[derive(Deserialize)]
struct Lock {
    package: Vec<Crate>,
}
#[derive(Deserialize)]
struct Crate {
    name: String,
    version: String,
    checksum: Option<String>,
}

fn dependency_sources(dest: &Path) -> Result<()> {
    let cargo = env::var_os("CARGO_HOME")
        .map(PathBuf::from)
        .or_else(|| dirs::home_dir().map(|p| p.join(".cargo")))
        .context("Cargo home")?;
    let caches = fs::read_dir(cargo.join("registry/cache"))?.collect::<io::Result<Vec<_>>>()?;
    let lock: Lock = toml::from_str(&fs::read_to_string("Cargo.lock")?)?;
    let mut zip = start(dest)?;
    let notices = fs::read_to_string("licenses/THIRD_PARTY.txt")?;
    let mut manifest = String::new();
    let mut count = 0;
    for p in lock.package {
        let prefix = format!("{} v{} | ", p.name, p.version);
        let Some(license) = notices.lines().find_map(|s| s.strip_prefix(&prefix)) else {
            continue;
        };
        if !(license.contains("MPL-") || license.contains("LGPL-")) {
            continue;
        }
        let name = format!("{}-{}.crate", p.name, p.version);
        let path = caches
            .iter()
            .map(|dir| dir.path().join(&name))
            .find(|path| path.is_file())
            .with_context(|| format!("Missing {name}. Run cargo fetch --locked first."))?;
        let content = fs::read(&path)?;
        let checksum = format!("{:x}", Sha256::digest(&content));
        ensure!(
            Some(&checksum) == p.checksum.as_ref(),
            "Cargo.lock checksum mismatch for {name}"
        );
        zip.start_file(
            &name,
            options(false).compression_method(zip::CompressionMethod::Stored),
        )?;
        zip.write_all(&content)?;
        manifest.push_str(&format!("{checksum}  {name}\n"));
        count += 1;
    }
    ensure!(
        count > 0
            && manifest.contains("karbon-audio-lgpl-")
            && manifest.contains("symphonia-core-"),
        "Expected source distributions are missing. Regenerate notices."
    );
    zip.start_file("SHA256SUMS", options(false))?;
    zip.write_all(manifest.as_bytes())?;
    finish(zip, dest)
}
fn mac_app(bin: &Path, dir: &Path) -> Result<PathBuf> {
    let app = dir.join("SamplerHub.app");
    let c = app.join("Contents");
    fs::create_dir_all(c.join("MacOS"))?;
    fs::create_dir_all(c.join("Resources"))?;
    fs::copy(bin.join("samplerhub"), c.join("MacOS/samplerhub"))?;
    fs::copy("assets/icon.icns", c.join("Resources/SamplerHub.icns"))?;
    fs::write(
        c.join("Info.plist"),
        format!(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>samplerhub</string>
<key>CFBundleName</key><string>SamplerHub</string>
<key>CFBundleDisplayName</key><string>Jima's SamplerHub</string>
<key>CFBundleIconFile</key><string>SamplerHub.icns</string>
<key>CFBundleIdentifier</key><string>site.samplerhub.native</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
<key>CFBundleShortVersionString</key><string>{VERSION}</string>
<key>CFBundleVersion</key><string>{VERSION}</string>
<key>LSMinimumSystemVersion</key><string>11.0</string>
<key>LSApplicationCategoryType</key><string>public.app-category.music</string>
<key>NSHighResolutionCapable</key><true/>
<key>NSMicrophoneUsageDescription</key><string>Record audio you request for sound matching or a project track.</string>
<key>NSHumanReadableCopyright</key><string>Copyright © 2024–2026 jimmma</string>
</dict></plist>
"#
        ),
    )?;
    ensure!(
        Command::new("codesign")
            .args(["--force", "--timestamp=none", "--sign", "-"])
            .arg(&app)
            .status()?
            .success(),
        "ad hoc signing failed"
    );
    ensure!(
        Command::new("codesign")
            .args(["--verify", "--strict", "--deep"])
            .arg(&app)
            .status()?
            .success(),
        "signing verification failed"
    );
    Ok(app)
}
fn main() -> Result<()> {
    let mut args = env::args_os().skip(1);
    let target = args
        .next()
        .context("expected target")?
        .into_string()
        .map_err(|_| anyhow::anyhow!("invalid target"))?;
    let bin = PathBuf::from(args.next().context("expected binary directory")?);
    let dir = PathBuf::from(args.next().context("expected output directory")?);
    ensure!(args.next().is_none(), "too many arguments");
    let platform = match target.as_str() {
        "universal-apple-darwin" => "macOS-universal",
        "aarch64-apple-darwin" => "macOS-arm64",
        "x86_64-apple-darwin" => "macOS-x64",
        "x86_64-pc-windows-gnu" | "x86_64-pc-windows-msvc" => "Windows-x64",
        "x86_64-unknown-linux-gnu" => "Linux-x64",
        _ => bail!("Unsupported target {target}"),
    };
    let mac = target.ends_with("-apple-darwin");
    let suffix = if target.contains("-windows-") {
        ".exe"
    } else {
        ""
    };
    let tmp = tempfile::tempdir()?;
    fs::create_dir_all(&dir)?;
    let src = dir.join("SamplerHub-Rust-source.zip");
    let libs = dir.join("SamplerHub-library-sources.zip");
    source_archive(&src)?;
    dependency_sources(&libs)?;
    let dest = dir.join(format!("SamplerHub-{VERSION}-Rust-{platform}.zip"));
    let mut zip = start(&dest)?;
    if mac {
        add(
            &mut zip,
            &mac_app(&bin, tmp.path())?,
            "SamplerHub/SamplerHub.app",
            false,
        )?;
    } else {
        add(
            &mut zip,
            &bin.join(format!("samplerhub{suffix}")),
            &format!("SamplerHub/SamplerHub{suffix}"),
            true,
        )?;
        if suffix.is_empty() {
            add(
                &mut zip,
                Path::new("assets/icon_256.png"),
                "SamplerHub/icon.png",
                false,
            )?;
        }
    }
    add(
        &mut zip,
        &bin.join(format!("samplerhub-core{suffix}")),
        &format!("SamplerHub/Tools/samplerhub-core{suffix}"),
        true,
    )?;
    for path in DOCUMENTS {
        add(
            &mut zip,
            Path::new(path),
            &format!("SamplerHub/{path}"),
            false,
        )?;
    }
    add(
        &mut zip,
        &src,
        "SamplerHub/Source/SamplerHub-Rust-source.zip",
        false,
    )?;
    add(
        &mut zip,
        &libs,
        "SamplerHub/Source/SamplerHub-library-sources.zip",
        false,
    )?;
    finish(zip, &dest)
}

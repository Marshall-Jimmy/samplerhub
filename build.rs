fn main() {
    println!("cargo::rerun-if-changed=build.rs");
    println!("cargo::rerun-if-changed=Cargo.toml");
    println!("cargo::rerun-if-changed=assets/icon.ico");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        let mut res = winresource::WindowsResource::new();
        res.set_icon("assets/icon.ico");
        res.set("ProductName", "Jima's SamplerHub");
        res.set("FileDescription", "SamplerHub");
        res.set("LegalCopyright", "2024-2026 jimmma");
        res.compile().expect("Windows application resources");
    }
}

mod analyze;
mod decode;
mod dsp;
mod mp3_wav;
mod scan;
mod wav;

fn run_scan(args: &[String]) -> Result<(), String> {
    let mut root: Option<String> = None;
    let mut exts = String::from("wav,mp3,flac,ogg,aiff,aif,m4a,aac,wma,mid,midi");
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--root" => {
                i += 1;
                root = args.get(i).cloned();
            }
            "--exts" => {
                i += 1;
                if let Some(v) = args.get(i) {
                    exts = v.clone();
                }
            }
            other => return Err(format!("unknown argument: {other}")),
        }
        i += 1;
    }
    let root = root.ok_or_else(|| "--root is required".to_string())?;
    let started = std::time::Instant::now();
    let files = scan::scan(&root, &exts)?;
    let out = serde_json::json!({
        "version": 1,
        "count": files.len(),
        "elapsedMs": started.elapsed().as_secs_f64() * 1000.0,
        "files": files,
    });
    println!("{}", serde_json::to_string(&out).map_err(|e| e.to_string())?);
    Ok(())
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let sub = args.get(1).map(|s| s.as_str()).unwrap_or("");
    let result = match sub {
        "scan" => run_scan(&args[2..]),
        "analyze" => analyze::run_analyze(),
        "mp3-wav" => mp3_wav::run_mp3_wav(&args[2..]),
        "version" | "--version" => {
            println!("{}", env!("CARGO_PKG_VERSION"));
            Ok(())
        }
        _ => Err("usage: samplerhub-core <scan --root DIR [--exts wav,mp3] | analyze>".to_string()),
    };
    if let Err(err) = result {
        eprintln!("error: {err}");
        std::process::exit(1);
    }
}

//! Blind evaluation and one-shot application of the local listening
//! auto-tagger. Usage:
//!   cargo run --release --locked --example autotag_eval -- <library.db>
//!   cargo run --release --locked --example autotag_eval -- <library.db> --apply
use anyhow::Result;
use samplerhub::{prefs::Preferences, store, understanding};
use std::path::PathBuf;

fn main() -> Result<()> {
    let mut args = std::env::args().skip(1);
    let path = PathBuf::from(args.next().expect("library database path"));
    let apply = args.any(|a| a == "--apply");
    let db = store::connect(&path)?;
    let prefs = Preferences::default();
    if apply {
        let stats = understanding::run(&db, &prefs)?;
        println!("{}", serde_json::to_string_pretty(&stats)?);
    } else {
        let report = understanding::evaluate(&db, &prefs)?;
        println!("{}", serde_json::to_string_pretty(&report)?);
    }
    Ok(())
}

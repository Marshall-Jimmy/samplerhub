# Contributing to SamplerHub

Use a topic branch based on `master`. The native desktop, DSP, CLI, tests and build utilities are Rust. Keep fixtures synthetic and the website independent of the desktop build. The repository uses the MIT license.

## Development

Install stable Rust with `rustfmt` and `clippy`. See the [README](../README.md) for OS prerequisites. Keep `Cargo.lock` checked in.

```sh
cargo build --locked --bins
cargo run --locked --bin samplerhub -- --demo
```

The demo opens a disposable desktop profile. For testing on a shared workstation or in CI use the windowless commands below. An explicit `--profile DIR` selects a persistent test library for an ordinary launch. Never develop against the only copy of a library.

```sh
cargo fmt --all -- --check
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked --all-targets
cargo run --locked --bin samplerhub -- --offscreen --verify target/verification.json --density 1
cargo run --locked --bin samplerhub -- --offscreen --bench-library target/library.json
cargo run --locked --example audit -- docs/native/benchmarks target/library.json
```

Optional tests include a local MiniLM check using `SAMPLERHUB_MODEL`, a verified model download, a catalogue service check and a release-only waveform benchmark. Run them separately with the corresponding prerequisites. Keep ordinary CI independent of model repositories, tokens and audio devices. Inspect captures at native size, especially at 1× and 2×.

## Code map

- `src/ui/` owns drawing, input, UI state and the offscreen runner. `src/ui/bus.rs` is the channel between the UI and the library worker.
- `src/store.rs`, `src/library.rs`, `src/import.rs` and `src/migration.rs` own persistence, search and migration.
- `src/engine.rs`, `src/audio.rs`, `src/analyze.rs`, `src/decode.rs` and `src/dsp.rs` handle real-time playback and offline audio processing.
- `src/studio.rs`, `src/recipe.rs`, `src/midi.rs`, `src/scene.rs` and `src/production.rs` cover projects and exports.
- `src/embedding.rs`, `src/finder.rs`, `src/online.rs` and `src/net.rs` handle local embeddings and optional remote requests.
- `src/bin/samplerhub-core.rs` provides the CLI. Scan with `samplerhub-core scan --root DIR --ndjson`. Analysis reads one JSON object with `path` and `name` per input line in `analyze --stream` mode. Use `--help` for options.

## Packaging

Run `cargo fetch --locked` before assembling portable archives. Use the host triple from `rustc -vV`. The macOS packaging step requires `codesign`. For example, on Linux x64, run

```sh
cargo build --release --locked --bins --target x86_64-unknown-linux-gnu
cargo run --locked --example package -- x86_64-unknown-linux-gnu target/x86_64-unknown-linux-gnu/release release
```

Review [third-party notices](../THIRD_PARTY_NOTICES.md) when dependency versions change. Run `cargo run --locked --example notices` to regenerate the dependency inventory and check missing license texts. The archive includes corresponding source and relinking material. Verify an extracted build before publishing.

Open a pull request with the change, platform, tests, known limitations and reproduction steps. For performance work compare the same results and timing boundary. See [measurements](../docs/native/performance.md). Use the [issue templates](https://github.com/Marshall-Jimmy/samplerhub/issues/new/choose) for bugs and [private reporting](../SECURITY.md) for security concerns.

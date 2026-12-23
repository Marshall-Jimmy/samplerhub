# samplerhub-core (Rust accelerator)

Native, dependency-light CLI that accelerates SamplerHub's import pipeline.
It is optional: if the binary is missing (or `SAMPLERHUB_DISABLE_RUST=1`),
every call falls back to the original TypeScript implementation.

## Subcommands

| Command | Input | Output |
|---------|-------|--------|
| `samplerhub-core scan --root <dir> --exts wav,mp3,...` | directory | JSON `{ count, elapsedMs, files: [{ path, name, size, modifiedAtMs, hash }] }` |
| `samplerhub-core analyze` | JSON `{ files: [{ path, name }] }` on **stdin** | JSON `{ count, elapsedMs, results: [...] }` on stdout |
| `samplerhub-core mp3-wav --in <mp3> --out <wav> --duration-ms <ms> [--bpm <bpm>] [--cut-delay 1]` | descrambled MP3 file | 16-bit PCM WAV on disk + JSON `{ sampleRate, channels, frames, durationSec }` |

`mp3-wav` ports Splicerr's `export.rs` pipeline: decodes via `symphonia` (gapless disabled),
strips the 1105-sample LAME/decoder delay, snaps loop duration to an integer number of beats
when within `[0, 1)` ms, and writes a canonical 16-bit RIFF/WAVE with zero extra crate dependencies.

`analyze` performs, for every file in parallel (rayon):

1. metadata probe (`lofty`) — duration, sample rate, bitrate, channels, BPM/Key tags
2. PCM decode — direct WAV reader (8/16/24/32-bit PCM, 32/64-bit float, extensible)
   or `symphonia` for MP3 / FLAC / OGG / AAC / MP4 / AIFF
3. 200-point waveform + 2000-point min/max peak envelope (first 30 s)
4. 12-dim spectral feature vector (centroid, rolloff, flatness, spread, ZCR, RMS,
   energy, 5 band ratios) — same layout as `AudioFeatures.featureVector`
5. BPM (spectral-flux onset envelope + autocorrelation) and musical key
   (chromagram + Krumhansl profiles)

Peaks are emitted as a flat `[min0, max0, min1, max1, ...]` array so the main
process can write it straight into a `Float32Array` file.

## Build

```bash
cargo build --release --manifest-path rust-core/Cargo.toml
# -> rust-core/target/release/samplerhub-core(.exe)
```

`pnpm rust:build` wraps the same command.

## Integration

- `electron/main/services/rustCore.ts` — spawns the binary, enforces timeouts,
  supports `AbortSignal`, returns `null` when unavailable.
- `electron/main/services/scanFileSystem.ts` — `collectSupportedFiles()` uses
  `scan` first; `onConcurrencyChange` callers and failures use the JS pools.
- `electron/main/services/fileScanner.ts` — `processMetadataBatch()` sends a
  whole batch (≤100 files) to `analyze`; MIDI batches and failures use the
  legacy JS pipeline.
- `electron-builder.json` copies `rust-core/target/release/samplerhub-core*`
  into `resources/`, where `rustCore.ts` looks for it in packaged builds.

## Tests

```bash
pnpm exec vitest run test/main/rustCore.test.ts
```

The tests compare Rust `scan` output against the JS scanner (paths, sizes,
MD5 fingerprints) and check WAV analysis, corrupt-file handling and feature
shape. They also decode committed real-encoded fixtures in `test/fixtures/audio`
(MP3, tagged MP3, FLAC, OGG, M4A) and assert duration/sample-rate/key/waveform/
features plus ID3 & Vorbis BPM/KEY tags. Tests are skipped automatically when
the binary has not been built.

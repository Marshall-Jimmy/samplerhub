<div align="center">
  <img src="assets/icon_256.png" width="80" height="80" alt="">
  <h1>Jima's SamplerHub</h1>
  <p>Find a sound, audition it in time and take it into your DAW.</p>
  <p><strong>English</strong> · <a href="README.zh-CN.md">简体中文</a> · <a href="docs/native/migration.md">Moving from v1</a> · <a href="docs/native/performance.md">Measurements</a></p>
  <a href="https://github.com/Marshall-Jimmy/samplerhub/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/Marshall-Jimmy/samplerhub/actions/workflows/ci.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-109985"></a>
</div>

![The native library with sample categories, key, BPM and seekable waveforms](screenshots/main-library.png)

SamplerHub is a local audio and MIDI library with a nine-pad kit, a step sequencer, an eight-layer loop editor and a scene editor. The desktop UI, audio processing, command line tools, tests and packaging tools are written in Rust. The desktop has no Node.js, Electron or Python runtime requirement.

## Get started

1. Look for a **Rust** desktop archive for your platform under [Releases](https://github.com/Marshall-Jimmy/samplerhub/releases). Earlier packages, including the original v1.2.0, use Electron. For an unreleased change, use a successful [Build and Release workflow](https://github.com/Marshall-Jimmy/samplerhub/actions/workflows/build.yml) artifact or build from source.
2. Extract the entire archive. Run `SamplerHub.app` on macOS, `SamplerHub.exe` on Windows or `SamplerHub` on Linux. CI packages use ad hoc signing on Mac and are unsigned on Windows. They are portable archives.
3. Choose **Add Folder**, drop a file into the library or use **Settings → Library and backups → Import v1 library**. The native application creates its own profile. See [migration and backups](docs/native/migration.md) for existing libraries and Stacks projects.
4. Click a waveform to seek. Press **I** for details, **Space** to play or pause, and **F** to favorite the selection. Drag local files into a DAW on macOS and Windows. Linux offers a folder handoff.

The default language is Simplified Chinese. To switch to English, use **设置 → 通用** and choose **English** in the language selector. The app carries forward 11 language dictionaries. New controls fall back to English where available. Some dynamic text and errors still use Chinese.

## Workflows

| Task | Where to start |
| --- | --- |
| Index a collection | Watch folders, find duplicate and missing files, edit tags and ratings, build playlists and save smart folders. List, grid and waveform views render the visible rows. |
| Find a similar sound | Select a library item, drop an audio file into the similarity window or record up to five seconds. The acoustic search ranks the full indexed feature set. Optional local MiniLM search uses names, tags and categories. |
| Tag by listening | The local listening layer fills unclassified samples from acoustic features (106-dim MFCC/log-mel/onset/harmony descriptors), same-folder pack context and an embedded cold-start classifier, and adds confidence-scored auto tags (one-shot/loop, percussive/sustained, bright/dark, noisy, bass-heavy, sub-bass, tonal, swell, multi-hit). Below-threshold candidates become reviewable “Suggested category” items; manual tags propagate to similar sounds and rejections are remembered. Manual categories and tags are never overwritten; auto tags join search and the text index. |
| Audition in context | Adjust tempo and pitch, loop a region, set a per-track offset and audition against a running stack. |
| Make a kit or pattern | Play **QWE / ASD / ZXC**, send the kit to the sequencer, paint steps, set velocities, swing and track cycles, then export MIDI or send the audible tracks to Stacks. |
| Build a stack | Lock layers, change BPM or key, mix and solo, record a take and export a stereo WAV, stems, original assets or a JSON recipe. |
| Edit for picture or games | Place cues against a frame clock, group scenes and characters, measure loudness, classify assets and export folders for Unity, Unreal or Godot. |
| Discover sounds | Search Splice, Lots of Sounds and Freesound. Use a session key for Freesound. Link local folders for authorized downloads from Splice, Pixabay or SND.dev. |
| Reuse settings | [Workflow modules](docs/modding-guide.md) store filters, layout and classification rules as JSON. |

<table>
  <tr><td><img src="screenshots/stacks-editor.png" alt="Eight-layer Stacks editor"></td><td><img src="screenshots/step-sequencer.png" alt="Sequencer"></td></tr>
  <tr><td><img src="screenshots/drum-pad.png" alt="Drum pad"></td><td><img src="screenshots/scene-editor.png" alt="Scene editor"></td></tr>
</table>

## Using Splice

1. Choose **Online samples → Splice → Accept and enable**. Search, suggestions, tag filters, tempo, key, sorting and favorites are available in the app. The same catalog is available in AI Sample Finder and the Stacks sample browser.
2. Click a cloud result to audition its low-resolution preview directly in the app (128 kbps MP3, for evaluation only — not lossless). Use **Get it on Splice** to sign in or acquire a license in your browser, then connect the synced folder or link the licensed file for full-quality playback.
3. Connect the folder where Splice syncs your samples. A unique matching filename and compatible duration link a result to its local file. For ambiguous matches, choose the file yourself. Local files support direct playback, Stacks and DAW handoff. Turn catalog access off in **Settings → General** at any time.

## What changed

The native release keeps a separate SQLite database and reads the Electron library in a read-only transaction. Existing CLAP vectors and event annotations can be imported. The Python inference services and JavaScript mod host have been removed. Splice cloud results audition in the app as low-resolution previews; licensing stays on the official page. The pad and step sequencer open as independent native OS windows with native title bars, movable anywhere on the desktop and pinnable on top; Stacks and scenes share the main workspace. API keys last for the session. Review [compatibility notes](docs/native/migration.md) before switching.

On an Apple M5 with 25,000 synthetic records, the median time for **132 library calls** fell from **3,467.3 ms to 98.0 ms** across three paired runs. The six included operations returned matching counts and ordered IDs on all 396 calls. The measurement excludes painting, typing and audio playback. [Data, exclusions and commands](docs/native/performance.md) explain the scope of the 35.37× result and the separate 1.95× audio analysis result.

## Build and verify

Use stable Rust with the platform linker and SDK. On Ubuntu, install `pkg-config libasound2-dev libx11-dev libwayland-dev libxkbcommon-dev fonts-noto-cjk`. On Windows use the MSVC Rust toolchain, Windows SDK and Visual Studio C++ Build Tools. On macOS install the Xcode command line tools.

```sh
cargo build --release --locked --bins
cargo run --release --locked --bin samplerhub -- --demo --language en
```

The second command opens a disposable demo window. All the following checks run without a window or an audio device.

```sh
cargo fmt --all -- --check
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked --all-targets
cargo run --locked --example audit -- docs/native/benchmarks
cargo run --locked --bin samplerhub -- --offscreen --density 1 --verify target/verification.json
```

For scanning and analysis, see `samplerhub-core --help` and [development notes](https://github.com/Marshall-Jimmy/samplerhub/blob/master/.github/CONTRIBUTING.md). Local playback and the main library work offline. [Privacy](PRIVACY.md) explains network actions and storage.

[Changelog](CHANGELOG.md) · [Security](SECURITY.md) · [Third-party notices](THIRD_PARTY_NOTICES.md) · [MIT license](LICENSE)

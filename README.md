<!-- markdownlint-disable MD033 MD041 -->
<div align="center">

<img src="public/appIcon_256.png" width="112" alt="SamplerHub Logo" />

# Jima's SamplerHub

> AI-powered sample management & loop-layering workstation for music producers

[![Release](https://img.shields.io/badge/Release-v1.1.0-007AFF?style=flat-square)](CHANGELOG.md)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg?style=flat-square)](LICENSE)
[![CI](https://github.com/Marshall-Jimmy/samplerhub/actions/workflows/ci.yml/badge.svg)](https://github.com/Marshall-Jimmy/samplerhub/actions/workflows/ci.yml)
[![Electron](https://img.shields.io/badge/Electron-44-47848F?style=flat-square&logo=electron&logoColor=white)](https://electronjs.org)
[![Rust](https://img.shields.io/badge/Rust-Core_Engine-000000?style=flat-square&logo=rust&logoColor=white)](rust-core/)
[![React](https://img.shields.io/badge/React-18-61DAFB?style=flat-square&logo=react&logoColor=black)](https://react.dev)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.4-3178C6?style=flat-square&logo=typescript&logoColor=white)](https://typescriptlang.org)

**English** · [简体中文](README.zh-CN.md) · [Changelog](CHANGELOG.md) · [Modding Guide](docs/modding-guide.md)

<br />

<img src="screenshots/main-library.png" width="880" alt="Jima's SamplerHub Main Library" />

</div>

---

## Why SamplerHub?

Most sample managers stop at folder trees. **Jima's SamplerHub** connects your local sample libraries, online sample discovery, beat-locked loop layering (**Stacks**), and direct **drag-to-DAW** workflow inside one native desktop workstation powered by a **Rust** audio analysis core.

- **Find fast**: Native Rust parallel scanner + SQLite FTS5 + 40+ category taxonomy + optional local semantic search (CLAP/PANNs or ONNX embeddings).
- **Layer ideas on the spot**: Build beat-grid phase-locked **Stacks** up to 8 layers, audition synced loops while browsing, record mic layers by bars, and export Stems ZIP or 48 kHz WAV for free.
- **Drop straight into your DAW**: Native OS drag-and-drop works from every view (List, Grid, Waveform, Detail, multi-select batch, Online cards, and Global PlayerBar) into Ableton Live, FL Studio, Logic Pro, Cubase, Studio One, Reaper, or Bitwig.
- **Built like a real audio tool**: Precision frosted-glass Light & Dark themes, real precomputed waveforms everywhere, GarageBand-style drag-paint Step Sequencer, 9-pad tactile Drum Pad, sandboxed ES-module Mod API, and OS-encrypted credential storage.

---

## Key Features

### Stacks Loop Layering & Online AI Sample Finder

- **Minimal, 1-screen 8-layer editor**: Start from genre tabs, a one-line prompt, or a dropped local loop; manage each layer with role tags, real waveforms, unified `VolumeControl`, exclusive Solo (`S`), swap, delete, and default seed-lock.
- **Gapless beat-locked warping**: Off-main-thread Web Worker WSOLA time-stretching and pitch-shifting with fold-back loop crossfades, single-step BPM drag undo, and non-seed `0.5x` linear mix balance.
- **Browse while playing & record**: A dismissible floating mini bar follows you across views; synced preview auditions compatible online loops in the active BPM/key on top of the Stack while regular playback pauses the Stack cleanly; record microphone layers quantized by bars.
- **Self-healing online sources**: Persistent asset index + filename re-lookup automatically refreshes expired signed URLs and retries 403/401 across app restarts.
- **Free local export**: Stems ZIP (BPM/key-aligned with manifest and license notes), Original Samples ZIP, or 16-bit 48 kHz Stereo Mix WAV (guarded below 60 BPM), plus multi-Stack local saves and `.json` recipe import/export.
- **Multi-source AI Sample Finder**: Switch between **Local Library / Online / Local + Online** across Splice (behind the mandatory agreement gate), LotsOfSounds, Freesound, and Pixabay.

### Native Rust Accelerator (`rust-core/`)

- Parallel directory scanning (`rayon`), MD5 hashing, multi-format decoding (`symphonia`: WAV 8/16/24/32-bit, MP3 CBR/VBR, FLAC 16/24-bit, OGG, M4A, AIFF), ID3/Vorbis tag parsing (`lofty`), waveform/peak generation, spectral features, BPM & key estimation (`Am` -> `Amin`), and delay-trimmed 16-bit WAV encoding (`mp3-wav`).
- Per-file `catch_unwind` isolation flags corrupted/truncated files (`is_corrupted`) instead of aborting library scans.
- Transparent TypeScript fallback when the native binary is absent or `SAMPLERHUB_DISABLE_RUST=1` is set.

### Smart Library, Global PlayerBar & Drag-to-DAW

- **Smart Library**: Real-time folder watching, duplicate detection, 40+ categories, smart folders, playlists, tags, pixel-aligned sortable columns, clickable real waveforms on every row/card, and an inspector with BPM/Key/Duration tiles and a similar-sample radar.
- **Unified Global PlayerBar**: Local and online samples share one Howler/Web Audio state machine with real decoded waveforms, click-to-seek, volume, rate, loop toggle, and strict mutual exclusion (no overlapping audio).
- **Drag Everything to Your DAW**: Native `webContents.startDrag` from every local view (preserving original lossless format with zero re-encoding), multi-select batch drag, online cards, and the PlayerBar drag handle (pre-staged via opaque main-process tokens).

### Online Sample Discovery (With Mandatory Agreement Gate)

- **Splice direct channel**: Connects to Splice's public search GraphQL endpoint with 8 sort modes, key + major/minor (37 options), BPM range, tag chips, search autocomplete, 8-way parallel SVG envelope waveforms, and delay-trimmed (1105-sample) BPM-aligned 16-bit WAV preview export.
- **Free sources**: Freesound, Pixabay, SND.dev, and LotsOfSounds (Freesound/Pixabay accept user-supplied API keys stored via OS encryption).
- **Main-process agreement gate**: All Splice search, preview, waveform, drag, and download IPC routes return `AGREEMENT_REQUIRED` until versioned user consent is explicitly accepted; revocable at any time.

### Studio Tools, Layout Customizer & Localization

- **GarageBand-style Step Sequencer**: 30px stacked cells with 2px gaps, beat ticks, continuous click-and-drag painting/erasing, loop tracks, and docked mixer drawer.
- **9-Pad Tactile Drum Pad** (`QWE / ASD / ZXC`): Velocity-colored pads fitting on one screen with compact VOL/PAN faders and an expandable Pitch/Delay/Reverb drawer.
- **Live Layout Customizer**: Drag colored handles directly on a live preview canvas to tune UI scale (80%–125%), sidebar width, detail panel width, row height, player bar height, and corner radius with 4 presets and rollback.
- **11 Complete Languages**: English, Chinese, Japanese, Korean, German, French, Spanish, Italian, Portuguese, Russian, and Uyghur — all 11 locales carry the full 675-key set, enforced by automated tests.

---

## Screenshots

<div align="center">

| Stacks Loop Layering | Online Samples (Splice Direct) |
| :---: | :---: |
| <img src="screenshots/stacks-editor.png" width="440" alt="Stacks Loop Layering Editor" /> | <img src="screenshots/online-samples.png" width="440" alt="Online Sample Discovery" /> |

| AI Sample Finder | Settings & Theme Gallery |
| :---: | :---: |
| <img src="screenshots/ai-online-finder.png" width="440" alt="AI Sample Finder" /> | <img src="screenshots/settings-themes.png" width="440" alt="Settings and Theme Gallery" /> |

| Tactile Drum Pad | Compact Drag-Paint Step Sequencer |
| :---: | :---: |
| <img src="screenshots/drum-pad.png" width="440" alt="Drum Pad" /> | <img src="screenshots/step-sequencer.png" width="440" alt="Step Sequencer" /> |

</div>

---

## Installation

### Download Pre-built Binaries

1. Open [GitHub Releases](https://github.com/Marshall-Jimmy/samplerhub/releases).
2. Download the installer for your platform:
   - **Windows (x64)**: `Jima's SamplerHub_<version>_Setup.exe` or `Jima's SamplerHub_<version>_Portable.exe`
   - **macOS (Apple Silicon / Intel, macOS 12+)**: `Jima's SamplerHub_<version>.dmg`
3. Launch and add your sample folders.

> **System Requirements**: Windows 10/11 (x64) or macOS 12+, 4 GB RAM minimum (8 GB recommended), ~500 MB disk space. Optional Python 3.9–3.12 is only needed if you opt into the local CLAP/PANNs semantic sidecar.

### Build from Source

```bash
git clone https://github.com/Marshall-Jimmy/samplerhub.git
cd samplerhub
pnpm install
pnpm rust:build   # optional but recommended: compile native Rust accelerator
pnpm dev          # start in development mode
pnpm build        # production bundle + electron-builder installer
```

---

## Testing & Quality

```bash
pnpm typecheck      # TypeScript strict check
pnpm test           # Vitest unit test suite (352 tests across 61 files)
pnpm test:coverage  # Vitest with v8 coverage report (./coverage)
pnpm rust:test      # Rust unit tests (BPM / key / silence analysis)
pnpm test:e2e       # Playwright Electron E2E tests (run after `pnpm exec vite build`)
```

Real Electron CDP benchmarks and end-to-end verification scripts live in `scripts/bench/`. Historical benchmark snapshots are archived in `docs/PERFORMANCE_EVALUATION_2026-12-23.md`.

---

## Architecture & Security

- **Stack**: Electron 44 (`contextIsolation`, `sandbox`, allowlisted preload IPC) · React 18 · TypeScript 5.4 · TailwindCSS v4 · Ant Design · SQLite (`better-sqlite3` + Drizzle ORM + standalone FTS5) · Howler + Web Audio API · Rust CLI (`rust-core/`).
- **Encrypted Credentials**: AI, Freesound, and Pixabay API keys are stored exclusively with OS-level encryption (`safeStorage` -> Windows DPAPI / macOS Keychain / Linux libsecret), never persisted in `localStorage`, and automatically scrubbed during config export/import.
- **Anti-SSRF AI Endpoints**: Private, link-local, and CGNAT addresses are blocked (public hosts and `localhost` loopback for local models remain allowed); outgoing connections are pinned to validated DNS-resolved IPs.
- **Sandboxed Mod System**: Renderer mods load as native ES modules (`blob:` import, no `eval`/`new Function`) inside a shadowed lexical scope with read-only DOM snapshots, sanitized events, tracked timers/listeners, per-activation main-process capability tokens, and main-process KV storage. Production CSP strips `'unsafe-eval'` and `'unsafe-inline'`. See [docs/modding-guide.md](docs/modding-guide.md).
- **Scoped Audio Protocols**: `local-audio://` enforces `realpath` checks against watched folders; `online-preview://` serves cached audio with HTTP `Range`/`206` streaming.

---

## Keyboard Shortcuts

| Shortcut | Action |
| :--- | :--- |
| `Space` | Play / Pause |
| `Up` / `Down` | Move list selection |
| `Enter` | Play selected sample |
| `F` | Toggle favorite |
| `Ctrl + K` / `Ctrl + F` | Focus search |
| `Ctrl + Shift + F` | Toggle filter panel |
| `Ctrl + A` | Select all |
| `Ctrl + Left` / `Ctrl + Right` | Previous / Next sample |
| `Ctrl + Up` / `Ctrl + Down` | Volume up / down |
| `Ctrl + Z` / `Ctrl + Shift + Z` | Undo / Redo |
| `Escape` | Close overlay / Clear selection |

Custom bindings can be remapped in **Settings -> Shortcuts**.

---

## Online Audio Quality & Licensing Notice

- The Splice direct channel accesses Splice's public **128 kbps preview streams** (`preview_mp3`). Exported files are delay-trimmed, BPM-aligned **16-bit PCM WAV containers** of those previews — **not master lossless WAV files**, and no subscription credits or pack downloads are provided.
- All samples remain the copyright of their original creators and rights holders. Use online preview channels strictly for personal auditioning, learning, and purchase evaluation, and obtain proper licenses before commercial use or public release.

---

## License

Distributed under the [MIT License](LICENSE).

Made with passion by [Marshall-Jimmy](https://github.com/Marshall-Jimmy).

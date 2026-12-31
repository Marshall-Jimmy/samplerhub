<!-- markdownlint-disable MD033 MD041 -->
<a id="top"></a>

<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/hero-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/readme/hero-light.svg" />
  <img src="docs/assets/readme/hero-dark.svg" width="100%" alt="Jima's SamplerHub — AI-Powered Sample Workstation and Beat-Locked Loop Engine" />
</picture>

<br /><br />

<p>
  <a href="CHANGELOG.md"><img src="https://img.shields.io/badge/Release-v1.2.0-0A84FF?style=flat-square&logo=github&logoColor=white" alt="Release v1.2.0" /></a>
  <a href="https://github.com/Marshall-Jimmy/samplerhub/stargazers"><img src="https://img.shields.io/github/stars/Marshall-Jimmy/samplerhub?style=flat-square&color=0D9488&label=Stars" alt="GitHub Stars" /></a>
  <a href="https://github.com/Marshall-Jimmy/samplerhub/actions/workflows/ci.yml"><img src="https://github.com/Marshall-Jimmy/samplerhub/actions/workflows/ci.yml/badge.svg" alt="CI Status" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-34D399?style=flat-square" alt="License MIT" /></a>
  <a href="https://github.com/Marshall-Jimmy/samplerhub/releases"><img src="https://img.shields.io/badge/Platform-Windows%20%7C%20macOS-1E293B?style=flat-square" alt="Platforms" /></a>
</p>

<p>
  <a href="https://electronjs.org"><img src="https://img.shields.io/badge/Electron-44-47848F?style=flat-square&logo=electron&logoColor=white" alt="Electron 44" /></a>
  <a href="rust-core/"><img src="https://img.shields.io/badge/Rust-Core%20Engine-0F172A?style=flat-square&logo=rust&logoColor=white" alt="Rust Core" /></a>
  <a href="https://react.dev"><img src="https://img.shields.io/badge/React-18-61DAFB?style=flat-square&logo=react&logoColor=black" alt="React 18" /></a>
  <a href="https://typescriptlang.org"><img src="https://img.shields.io/badge/TypeScript-5.4-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript 5.4" /></a>
  <a href="#testing--quality-gates"><img src="https://img.shields.io/badge/Tests-412%20Passed-059669?style=flat-square&logo=vitest&logoColor=white" alt="412 Tests Passed" /></a>
  <a href="src/i18n/locales/"><img src="https://img.shields.io/badge/i18n-11%20Locales-0284C7?style=flat-square" alt="11 Languages" /></a>
</p>

<p>
  <strong>English</strong> · <a href="README.zh-CN.md">简体中文</a>
  &nbsp;&nbsp;|&nbsp;&nbsp;
  <a href="#highlights">Features</a> · <a href="#visual-gallery">Gallery</a> · <a href="#architecture">Architecture</a> · <a href="#quick-start">Quick Start</a> · <a href="#shortcuts">Shortcuts</a> · <a href="CHANGELOG.md">Changelog</a> · <a href="docs/modding-guide.md">Modding Guide</a>
</p>

<br />

<img src="screenshots/main-library.png" width="920" alt="Jima's SamplerHub Main Library Workspace" />

<sub><em>Unified local library, real precomputed waveforms, instant filtering, and native drag-to-DAW in an Apple HIG frosted-glass desktop workstation.</em></sub>

</div>

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/divider-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/readme/divider-light.svg" />
  <img src="docs/assets/readme/divider-dark.svg" width="100%" alt="" />
</picture>

<a id="highlights"></a>

## Why SamplerHub?

Most sample managers stop at folder trees. **Jima's SamplerHub** unifies fast local indexing, Splice-first online discovery, beat-locked **8-layer Stacks**, and native **drag-to-DAW** inside one precision audio desktop workstation powered by a **Rust** analysis core.

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>Stacks 8-Layer Loop Engine</h3>
      <p>Turn a prompt, genre seed, or dropped local loop into a beat-locked arrangement on one clean screen.</p>
      <ul>
        <li><strong>Per-layer Lock &amp; Spin Unlocked</strong> — keep what works, reroll the rest</li>
        <li><strong>Dockable Browse Drawer</strong> — pull Splice &amp; local loops without leaving Stacks</li>
        <li><strong>Micro-mixer &amp; level meters</strong> — Mute, exclusive Solo, faders, live meters</li>
        <li><strong>Clickable bar timeline</strong> — BPM <code>±1</code>, 12-root Maj/Min key picker, master gain</li>
        <li><strong>Mic bar-recording &amp; free export</strong> — Stems ZIP or 16-bit 48 kHz WAV</li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <h3>Online Discovery &amp; Auto-Dedup</h3>
      <p>Browse online samples like a native crate, save favorites across sources, and import straight into your local library.</p>
      <ul>
        <li><strong>Opt-in experimental Splice direct channel</strong> — off by default, enabled manually in Settings → General behind a versioned main-process consent gate</li>
        <li><strong>Free sources</strong>: Freesound, Pixabay, SND.dev &amp; LotsOfSounds</li>
        <li><strong>Cross-source favorites</strong> + one-click <strong>auto-dedup</strong> local import</li>
        <li><strong>Search history &amp; filter presets</strong> — recall BPM/Key/Genre combos instantly</li>
        <li><strong>Live Stacks sync banner</strong> — audition online loops directly inside the active Stack</li>
      </ul>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Native Rust Audio Core</h3>
      <p>Built in <code>rust-core/</code> for fast parallel library ingestion and resilient audio decoding with zero UI freezes.</p>
      <ul>
        <li><strong>Parallel scanning</strong> (<code>rayon</code>) &amp; MD5 deduplication fingerprints</li>
        <li><strong>Multi-format decoding</strong> (<code>symphonia</code>): WAV, MP3, FLAC, OGG, M4A, AIFF</li>
        <li><strong>Tag &amp; feature extraction</strong>: <code>lofty</code> metadata, waveforms, peaks, BPM &amp; Key</li>
        <li><strong>Delay-trimmed 16-bit WAV</strong> encoding (<code>mp3-wav</code>) for aligned loops</li>
        <li><strong><code>catch_unwind</code> isolation</strong> + seamless TypeScript fallback</li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <h3>Studio Suite &amp; Drag-to-DAW</h3>
      <p>Every view behaves like a real instrument crafted with Apple HIG Light &amp; Dark frosted-glass materials.</p>
      <ul>
        <li><strong>Universal native OS drag</strong> into Ableton, FL Studio, Logic, Cubase, Reaper &amp; Bitwig</li>
        <li><strong>AI Sample Finder</strong> spanning Local, Online, or combined search</li>
        <li><strong>Drag-paint Step Sequencer</strong> &amp; one-screen <strong>9-Pad Drum Pad</strong></li>
        <li><strong>Pitch Transposer</strong> &amp; live drag-handle <strong>Layout Customizer</strong></li>
        <li><strong>Sandboxed ESM Mod API</strong> with strict CSP &amp; capability tokens</li>
      </ul>
    </td>
  </tr>
</table>

---

## Core Capabilities Deep Dive

### Stacks Pro Workflow (Refactored)
- **Gapless beat-grid warping**: Off-main-thread Web Worker WSOLA time-stretching and pitch-shifting with fold-back loop crossfades, single-step BPM undo, and `0.5x` linear mix balancing for non-seed layers.
- **Stay in flow across pages**: A dismissible floating mini bar keeps transport controls accessible everywhere; synced online previews audition in-key and on-grid over the playing Stack, while regular playback pauses the Stack cleanly.
- **Self-healing online links**: Persistent asset index + filename re-lookup automatically refreshes expired signed URLs and retries `403`/`401` errors across restarts.
- **Complete local portability**: Export aligned Stems ZIP (with manifest & license notes), Original Samples ZIP, or 16-bit 48 kHz Stereo Mix WAV (guarded below 60 BPM), plus multi-Stack local saves and `.json` recipe sharing.

### Smart Library, Global PlayerBar & Online Browser
- **Smart Library**: Real-time folder watching, duplicate detection, 40+ category taxonomy, smart folders, playlists, tags, sortable columns, clickable real waveforms on every row/card, and a detail inspector with BPM/Key/Duration tiles and similar-sample radar.
- **Online Browser with opt-in experimental Splice channel**: 8 sort modes, 37 key + major/minor options, BPM range, tag chips, search autocomplete, 8-way parallel SVG envelope waveforms, and delay-trimmed (1105-sample) BPM-aligned 16-bit WAV export; the Splice direct channel is off by default and must be enabled in Settings → General and consented to in-app — backed by persistent cross-source favorites, saved filter presets, and automatic content-hash deduplication (`onlineImportDedup`).
- **One unified audio engine**: Local and online playback share a single Howler/Web Audio state machine with real waveforms, click-to-seek, pitch/rate, loop toggle, and strict mutual exclusion.

### Precision Audio UI, Tools & Localization
- **Apple HIG Glass Light & Dark**: Cohesive semantic tokens (`--status-*`, `--ui-*`), crisp unified `<LineIcon>` iconography, and a centralized `feedback` UX layer (enforced by static regression tests).
- **Creative studio tools**: GarageBand-style drag-paint **Step Sequencer** (30px cells, 2px gaps, docked mixer), tactile **9-Pad Drum Pad** (`QWE / ASD / ZXC` with Pitch/Delay/Reverb drawer), and live **Layout Customizer** (80%–125% scale, sidebar/detail width, row height, corner radius, 4 presets + rollback).
- **11 Complete Languages (1,512 keys each)**: English, Simplified Chinese, Japanese, Korean, German, French, Spanish, Italian, Portuguese (BR), Russian, and Uyghur — verified by automated test suites.

---

<a id="visual-gallery"></a>

## Visual Gallery

<div align="center">

<table>
  <tr>
    <td width="50%" align="center">
      <img src="screenshots/stacks-editor.png" width="440" alt="Stacks Loop Layering Editor" />
      <br /><strong>Stacks Loop Layering</strong><br />
      <sub>8-layer beat-locked editor with lock, mixer, and timeline</sub>
    </td>
    <td width="50%" align="center">
      <img src="screenshots/online-samples.png" width="440" alt="Online Sample Browser" />
      <br /><strong>Online Samples (Splice Direct)</strong><br />
      <sub>Filters, saved presets, cross-source favorites &amp; live Stacks sync</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="screenshots/ai-online-finder.png" width="440" alt="AI Sample Finder" />
      <br /><strong>AI Sample Finder</strong><br />
      <sub>Search Local, Online, or combined sources by vibe</sub>
    </td>
    <td width="50%" align="center">
      <img src="screenshots/settings-themes.png" width="440" alt="Settings and Theme Gallery" />
      <br /><strong>Settings &amp; Theme Gallery</strong><br />
      <sub>Glass Light &amp; Dark themes, live Layout Customizer &amp; shortcuts</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="screenshots/drum-pad.png" width="440" alt="Tactile Drum Pad" />
      <br /><strong>9-Pad Tactile Drum Pad</strong><br />
      <sub>One-screen velocity pads with VOL/PAN &amp; FX drawer</sub>
    </td>
    <td width="50%" align="center">
      <img src="screenshots/step-sequencer.png" width="440" alt="Compact Drag-Paint Step Sequencer" />
      <br /><strong>Drag-Paint Step Sequencer</strong><br />
      <sub>30px stacked steps, continuous paint/erase &amp; loop tracks</sub>
    </td>
  </tr>
</table>

<details>
<summary><strong>View More Screenshots (Category Tree &amp; Sample Analytics)</strong></summary>
<br />
<table>
  <tr>
    <td width="50%" align="center">
      <img src="screenshots/category-tree.png" width="440" alt="Category Tree" />
      <br /><strong>40+ Category Taxonomy</strong><br />
      <sub>Auto-classification tree, smart folders &amp; tags</sub>
    </td>
    <td width="50%" align="center">
      <img src="screenshots/sample-stats.png" width="440" alt="Sample Statistics" />
      <br /><strong>Library Insights &amp; Stats</strong><br />
      <sub>Distribution breakdown across formats, BPM &amp; keys</sub>
    </td>
  </tr>
</table>
</details>

</div>

---

<a id="architecture"></a>

## Architecture & Signal Pipeline

```mermaid
flowchart LR
  subgraph Sources["Sources"]
    L["Local Folders (Watched)"]
    O["Online Channels (Splice / Free)"]
  end

  subgraph Core["Main Process & Native Core"]
    R["Rust Core (rayon / symphonia / lofty)"]
    DB["SQLite + FTS5 + Dedup"]
    G["Agreement Gate & safeStorage"]
  end

  subgraph Studio["Renderer Workstation"]
    LIB["Smart Library & AI Finder"]
    STK["Stacks Engine (WSOLA Worker)"]
    PL["Global PlayerBar (Howler / Web Audio)"]
  end

  subgraph Out["Output"]
    DAW["Native OS Drag to DAW"]
    EXP["Stems ZIP / 48 kHz WAV"]
  end

  L --> R --> DB --> LIB
  O --> G --> DB
  G --> LIB
  LIB --> STK
  LIB --> PL
  STK --> PL
  LIB --> DAW
  STK --> DAW
  STK --> EXP
```

### Tech Stack

| Layer | Technologies |
| :--- | :--- |
| **Desktop Shell** | Electron 44 (`contextIsolation`, `sandbox`, allowlisted IPC) |
| **UI & Styling** | React 18 · TypeScript 5.4 · TailwindCSS v4 · Ant Design 5 · Apple HIG Glass CSS Modules |
| **State & Data** | Zustand · TanStack React Query · SQLite (`better-sqlite3` + Drizzle ORM + FTS5) |
| **Audio Engine** | Howler · Web Audio API · Tone.js · Meyda · Essentia.js · Web Worker WSOLA |
| **Native Core** | Rust (`rust-core/`): `rayon` · `symphonia` · `lofty` |
| **Testing & CI** | Vitest (412 tests) · Playwright E2E · ESLint (`--max-warnings 0`) · `cargo clippy` · Ruff |

<details>
<summary><strong>Security, Privacy & Sandbox Engineering</strong></summary>

- **OS-Encrypted Credentials**: AI, Freesound, and Pixabay API keys are stored exclusively via Electron `safeStorage` (Windows DPAPI / macOS Keychain / Linux libsecret), never in `localStorage`, and automatically scrubbed on config export/import.
- **Anti-SSRF & DNS Pinning**: AI endpoints reject private, link-local, and CGNAT IP ranges (public hosts and `localhost` loopback for local models remain allowed) and pin outbound sockets to validated resolved IPs.
- **Sandboxed ESM Mod System**: Mods load as native ES modules (`blob:` import, zero `eval`/`new Function`) inside a shadowed scope with read-only DOM snapshots, sanitized events, tracked timers/listeners, per-activation main-process capability tokens, and main-process KV storage. Production CSP removes `'unsafe-eval'` and `'unsafe-inline'`. See [docs/modding-guide.md](docs/modding-guide.md).
- **Scoped Audio Protocols**: `local-audio://` enforces `realpath` checks against watched folders; `online-preview://` streams cached previews with HTTP `Range`/`206` support.
- **Static Quality Guards**: Automated tests in `test/utils/feedback.test.ts` enforce unified `feedback` UX routing (no unauthorized raw `sonner` or `Modal.confirm`), and `test/styles/styleArchitecture.test.ts` guards CSS layering integrity.

</details>

---

<a id="quick-start"></a>

## Quick Start

### Option 1 — Pre-built Installers

1. Open [GitHub Releases](https://github.com/Marshall-Jimmy/samplerhub/releases).
2. Download the build for your platform:
   - **Windows (x64)**: `Jima's SamplerHub_<version>_Setup.exe` or `Jima's SamplerHub_<version>_Portable.exe`
   - **macOS (Apple Silicon / Intel, macOS 12+)**: `Jima's SamplerHub_<version>.dmg`
3. Launch and point SamplerHub to your sample folders.

> [!NOTE]
> **System Requirements**: Windows 10/11 (x64) or macOS 12+, 4 GB RAM minimum (8 GB recommended), ~500 MB disk space. Optional Python 3.9–3.12 is only needed if you opt into the local CLAP/PANNs semantic sidecar.

### Option 2 — Build from Source

```bash
git clone https://github.com/Marshall-Jimmy/samplerhub.git
cd samplerhub
pnpm install
pnpm rust:build   # Optional but recommended: compile native Rust accelerator
pnpm dev          # Launch in development mode
pnpm build        # Production bundle + electron-builder installer
```

---

<a id="testing--quality-gates"></a>

## Real-World Benchmarks

Side-by-side run on **2026-12-31** on the same Windows 11 laptop (Intel Core i7-14700HX, 20C/28T, 15.8 GB RAM), against the same two real sample folders on local disk: `D:/BaiduNetdiskDownload` and `D:/Samples`. Baseline: **ADSR Sample Manager 1.5.1** (official free build, Authenticode-signed by ADSR LTD), as newer ADSR builds are distributed as a paid product.

| Operation | Jima's SamplerHub | ADSR Sample Manager 1.5.1 |
| :--- | :--- | :--- |
| Files indexed | 12,946 | 13,886 |
| Cold scan + import | **3.94 s** total (3,971 files in 1.66 s + 8,975 files in 2.28 s) | **4 min 03 s** first library (5,109 files, empty DB); **~35 s** second library (8,776 files, warm DB, incl. app start) |
| Immediately usable after scan | **23 ms** to first rows and first `kick` search (1,009 matches) | Only after the full library import dialog finishes |
| Search `kick` | **11.3 ms median** IPC round-trip, 200 rows returned (FTS5) | **136 ms** first query (`Count Took 72 ms` + `Search Took 64 ms`, 556 rows) / **54 ms** warm (`7 + 47 ms`) |
| Metadata analysis (BPM / key / waveform) | **106.7 s** for 12,946 files (parallel Rust core, ~121 files/s) | **18 min 27 s** for the remaining 11,952 files after scan (single analyser, ~10.8 files/s) |
| Rescan of an unchanged library | **325 ms** (8,975 files) | Startup refresh job (not isolated) |
| Memory | 266 MB peak main process (Electron) | ~119 MB working set (native) |

**How the numbers were measured**
- SamplerHub: Electron build driven by `scripts/bench/real-world-bench.mjs --fresh` against an isolated `userData` directory. Import = `scan:start` IPC until DB rows are written; search = median of 5 `samples:search` IPC round-trips; metadata = BPM/key/waveform workers finishing all rows.
- ADSR: its own log (`%APPDATA%\ADSR\SampleManager_*.txt` — `AddLibrary` events and `LocalSearchService:: Count/Search Took`) plus `adsr.db3` polled every 2 s. Its `kick` figures are internal SQL timings (UI paint excluded); SamplerHub's 11.3 ms is a full renderer→main IPC round-trip including SQL.
- File counts differ slightly because the two apps index different containers and edge files: SamplerHub indexes WAV/MP3/FLAC/OGG/AIFF/M4A/MIDI (skipping the Waves installer's `.previews/*.nksf.ogg` and 311 `.aif` files), while ADSR indexes WAV/OGG/MP3/AIFF only. ADSR matches `kick` against file names only (556 hits); SamplerHub FTS matches file names and tags (1,009 hits).

**Bottom line:** on the same real-world folders, SamplerHub's cold scan is **an order of magnitude faster** (3.94 s for both folders vs 4 min 03 s for ADSR's first 5,109 files), the library is searchable **23 ms** after scanning, search is **4.8–12× faster**, and full BPM/key analysis is **~10× faster** — at the cost of a larger Electron memory footprint.

## Testing & Quality Gates

| Command | Purpose |
| :--- | :--- |
| `pnpm typecheck` | Strict TypeScript check (`tsc --noEmit`) |
| `pnpm lint` | ESLint across `src`, `electron`, `shared`, plus `test`, `drizzle`, `mods`, `scripts` and config files (**`--max-warnings 0`**) |
| `pnpm test` | Vitest suite (**69 files / 412 tests passed**) |
| `pnpm test:coverage` | Vitest with v8 coverage report (`./coverage`) |
| `pnpm rust:test` | Rust unit tests (BPM / key / silence analysis) |
| `pnpm rust:lint` | `cargo clippy --all-targets -- -D warnings` |
| `pnpm test:e2e` | Playwright Electron E2E tests (run after `pnpm exec vite build`) |

Real Electron CDP benchmarks live in `scripts/bench/`. Historical snapshots are archived in [docs/archive/PERFORMANCE_EVALUATION_2026-12-23.md](docs/archive/PERFORMANCE_EVALUATION_2026-12-23.md).

---

<a id="shortcuts"></a>

<details>
<summary><strong>Keyboard Shortcuts (Customizable in Settings → Shortcuts)</strong></summary>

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

</details>

<details>
<summary><strong>Repository Structure</strong></summary>

```text
samplerhub/
├── src/                  # React renderer: pages, components, stores, services, Glass CSS, 11 i18n locales
├── electron/             # Main process, preload bridge, IPC handlers, auto-dedup importer, protocols
├── rust-core/            # Native Rust parallel audio scanner, decoder, BPM/Key & waveform analyzer
├── shared/               # Shared TypeScript contracts & IPC schemas
├── mods/                 # Example & built-in sandboxed ES-module mods
├── test/                 # Vitest unit/static-guard suites (69 files / 412 tests)
├── docs/                 # Modding guide, README SVG assets & architecture notes
└── scripts/bench/        # Electron CDP performance benchmarks
```

</details>

---

> [!IMPORTANT]
> **Experimental Splice channel, online audio quality & licensing notice**
>
> - The **Splice direct channel is an experimental, off-by-default feature** for personal auditioning, learning and purchase evaluation only. Enable it manually in *Settings → General → Experimental: Splice direct*, then read and accept the versioned terms inside the app. It talks directly to Splice's public search endpoint without any partnership, authorization or endorsement from Splice; using it may violate Splice's Terms of Service and carries risks of account restriction or suspension, API changes or shutdown at any time, and copyright disputes — evaluate and use it at your own discretion, and do not rely on it in any production workflow.
> - It accesses Splice's public **128 kbps preview streams** (`preview_mp3`). Exported files are delay-trimmed, BPM-aligned **16-bit PCM WAV containers** of those previews — **not master lossless WAV files**, and no subscription credits or pack downloads are provided.
> - All samples remain the copyright of their original creators and rights holders. Use online preview channels for personal auditioning, learning and purchase evaluation only, and obtain proper licenses before commercial use or public release. Free channels (Freesound, Pixabay, SND.dev, LotsOfSounds) are always-available, lawful alternatives.

---

<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/divider-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/readme/divider-light.svg" />
  <img src="docs/assets/readme/divider-dark.svg" width="100%" alt="" />
</picture>

<br />

<p>
  <a href="LICENSE">MIT License</a> ·
  <a href="CHANGELOG.md">Changelog</a> ·
  <a href="PRIVACY.md">Privacy</a> ·
  <a href="THIRD_PARTY_NOTICES.md">Third-Party Notices</a> ·
  <a href="SECURITY.md">Security</a> ·
  <a href="docs/modding-guide.md">Modding Guide</a> ·
  <a href=".github/CONTRIBUTING.md">Contributing</a>
</p>

<p><sub>Made with precision and passion by <a href="https://github.com/Marshall-Jimmy">Marshall-Jimmy</a></sub></p>

<p><a href="#top">↑ Back to Top</a></p>

</div>

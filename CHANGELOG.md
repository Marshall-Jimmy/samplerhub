# Changelog

All notable changes to **Jima's SamplerHub** are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

<!-- markdownlint-disable MD024 -->

## [2.1.1] - 2027-01-02

### Added

- The Pad and Step Sequencer now run as genuine independent native OS windows (via
  immediate viewports) with their own native title bars and app icon, minimize /
  maximize / close, native edge resizing, cross-monitor placement and separate
  Alt+Tab / taskbar entries. Geometry is stored in screen coordinates and is never
  clamped to the main window. Closing a tool window from its native title bar (or
  Escape inside it) leaves the library and the other tool window running.
- **Always-on-top** pin toggle on both tool headers and toolbar context menus
  (`置顶窗口`). Clicking a toolbar tool button opens the window if closed and
  otherwise brings it to the front and focuses it instead of hiding it.
- The Pad window's **步进音序器** bar expands an inline 16-step sequencer again
  (classic Pad feature): left-click lights / erases with instant audition,
  right-click cycles velocity, a write-velocity slider, and a real-time play/stop
  loop with active step highlighting; pads remain scrollable below. The bar also
  has a dedicated **到音序器** button that transfers both sounds and step pattern
  to the Step Sequencer window, and `到鼓垫` transfers non-loop tracks and their
  first 16 steps back.
- Sequencer track headers gain quick **M / S** mute and solo pills plus a full
  right-click context menu (audition, pick sample, track inspector, mute/solo,
  lock, loop-track switch, clear steps, remove track). Right-clicking a step still
  cycles velocity.
- Project manager drawer gains **Rename** (inline edit, Enter to confirm) and
  **Duplicate** (`副本`), plus clear Import recipe / Import MIDI / Export recipe to
  file actions. **到 Stacks** header menu and export drawers offer *新建 Stack
  并同步 BPM* (new project) vs *叠加到当前 Stacks* (merge) without closing the
  sequencer window.

### Fixed

- Dragging a sample from the main library and releasing it inside the app no
  longer re-imports it or pops up `新增 0 · 跳过 N` toasts. Library drags start as
  internal drags (floating drag chip, drop-target highlight, assignment only on
  explicit studio slots); releasing anywhere else is a silent no-op. Only when
  the pointer leaves the main window does the drag hand off to OS drag-and-drop
  (so dropping onto another independent tool window, Explorer or a DAW works),
  guarded by an own-drag token so files from our own library are never imported
  on drop. External files dropped onto tool windows are assigned directly and
  never trigger library import, and dropped duplicate-only imports are quiet.
- Removed the blue accent window border and aligned Pad / Sequencer window
  surfaces, cards, tracks, switches and cells to the theme corner radius
  (`prefs.layout.radius`) design language instead of hardcoded radii.
- Fixed sequencer transport overlap: meter combos, swing and master volume now
  advance by their measured widget widths instead of overlapping fixed offsets.
- Fixed width drift on dropdown popups during continuous playback repaint across
  the app (fixed content width on all `ComboBox` popups). Sequencer kit headers
  reserve space for the title and switch to clean icon buttons with tooltips when
  a docked drawer narrows the main column.
- Pad cards always show `VOL` and `PAN` faders and action buttons at default
  sizes without overlapping label text.
- Drawers now belong to the window that opened them (`drawer_for`), so a drawer
  opened in the Pad window cannot appear inside the Sequencer window or Stacks.
- Pattern trigger clips now apply `fade_in` / `fade_out` identically to offline
  rendering and include them in the cache key, so fade edits affect live pattern
  playback; loop-track clip invalidation uses a content hash instead of buffer
  addresses. Live pattern scheduling no longer rebuilds when only steps, BPM,
  swing or meter change.
- Shortcut handling inside tool windows respects text input focus (typing BPM or
  names no longer triggers pads/steps), and Escape on the main window no longer
  closes independent tool windows.

## [2.1.0] - 2027-01-01

### Added

- The Pad and Step Sequencer are floating tool windows above the library again:
  both open over the current page with the library still interactive behind them,
  drag by the title bar, resize from the right/bottom edges or corner, minimize or
  close from the title bar, and remember their position and size in preferences.
  Both windows can stay open at once; the focused window is raised above the other.
  Dropping files onto a window assigns to its hovered/selected pad or track, and
  drawers (library picker, mixer, export, projects, track details) dock inside the
  floating window.
- The Step Sequencer now plays through a real-time look-ahead scheduler driven by
  the audio output clock (35 ms start lead, 180 ms look-ahead), like the original
  Web Audio engine. Each active step triggers a cached one-shot clip at a precise
  output frame through a 16-voice pool, with per-step velocity and live track
  gain/pan/mute/solo through the shared level bus. Steps, tempo, swing and meter
  edits take effect on upcoming steps without re-rendering or restarting the
  loop; source, effect or pitch edits swap the prepared clip seamlessly.
  Auditioning a step uses the cached trigger clip immediately.
- Pattern loop tracks are restored: add a loop track from the sequencer footer
  (`添加循环轨`), toggle **Loop track** in track details, and its whole sample
  plays continuously in a dedicated loop slot alongside the step grid (also
  rendered continuously when exporting the mix). The old Pad ↔ Sequencer bridges
  are back: the pad window's sequencer bar sends the kit and matching steps to the
  floating sequencer, and the sequencer export drawer can send the first nine
  tracks back to the pads. **Send to Stacks** is available from the sequencer
  title bar and export drawer, and from the pad export drawer.
- Pad mode chips (`1-SHOT` / `LOOP`) are clickable directly on each pad.
- Layout customization is drag-based again: drag the sidebar's right edge, the
  detail panel's left edge, the player bar's top edge, or the row-height grip
  under the list header directly in the main window. The layout dialog now shows
  a live miniature desktop with draggable coloured handles for sidebar, detail,
  row height and player height, plus dimension badges and summary chips; only
  presets and scale/radius steppers remain as controls. Cancel, close and Escape
  restore the previous layout; Save keeps it. `Layout` gains a persisted
  `player` height (56–110 px, default 72) with old profiles migrating safely.

- Local listening layer for auto classification and tags (no model download):
  unclassified samples inherit a category from acoustic k-nearest seeds and
  same-folder pack consensus, and every audio sample gains confidence-scored
  attribute tags (`one-shot`, `loop`, `percussive`, `sustained`, `bright`,
  `dark`, `noisy`, `bass-heavy`). Predictions are gated by calibrated
  confidence and neighbour distance; manual categories (`custom&1`) and manual
  tags are never overwritten. Provenance, per-tag confidence and engine version
  live in the new additive `auto_media` table whose triggers invalidate text
  vectors so MiniLM search re-indexes automatically. Auto tags join search,
  tag filters and the embedding document.
- Settings → **Auto classification & tags** runs the pass on demand; it also
  runs at the end of every import/watch update. Detail shows auto tags as
  confidence chips (click to adopt one as a manual tag) and the auto category
  confidence.
- `examples/autotag_eval.rs` blind evaluation (deterministic 20% holdout):
  top-1 85.3% overall, 93.1% with pack context; auto-applied predictions reach
  95.8% precision at 75.8% coverage on a 12,216-file real library.

- Rich acoustic descriptors v2: MFCC (13 mean + std), 24-band log-mel (mean + std), 6-band spectral contrast, spectral flux, onset rate, harmonic ratio, pitch, temporal centroid, attack/decay stored in `analysis.details`. The listening engine switches to a 106-dim geometry when every row carries them and falls back to the original 19 dims for untouched libraries; a fresh 13,260-file import takes the same 134.6 s as before.
- Embedded cold-start classifier (one hidden layer, 24 classes): classifies samples from audio alone when a library has no seeds yet (71.6% top-1 on supported holdout classes) and acts as an extra vote otherwise. Shipped as the 32 KB quantised `assets/audio_classifier.bin`.
- Confidence fusion v2: pack consensus + pack/MLP agreement boosts and a solo cold-agreement acceptance path; blind holdout on the 12,216-file library reaches 86.3% top-1, 78.7% accepted coverage at 95.9% precision (from 75.8% at 95.8% before these rounds).
- Manual-tag propagation: user tags spread to acoustically nearest samples (and same-folder tagged siblings) as confidence-scored auto tags; up to five tags per row. Rejecting a suggested tag stores a verdict in `auto_feedback` and suppresses it permanently; detail chips show localized names in 11 languages with accept/reject actions.
- Four new rich-descriptor tags: `sub-bass`, `tonal`, `swell`, `multi-hit` (12 attribute tags in total, avg 3.1/row on the benchmark library).
- Folder stem classification: plural folder words (`RIMS`, `Percussions`, `Kicks`) feed the directory fallback; the engine also backfills stale uncategorised rows from rules on the next run.
- Parallel candidate prediction and lazy cold-model inference cut a full pass over the rich 12,216-file library to ~0.49 s (was ~0.99 s); repeat runs change 0 rows. Old analyses without the v2 descriptors are refreshed automatically on the next scan and through **Settings → Re-analyse all audio**.
- Active-learning suggestions: below-threshold candidates get a persisted suggestion (`auto_suggest`, 402 on the benchmark library) shown in the detail panel as “Suggested category” with Accept/Dismiss; accepting sets the manual, locked category (a new seed), dismissing is remembered. New **Auto-classified** filter in the Filters dialog.
- `examples/autotag_eval.rs` now reports cold-start buckets and acceptance-rule sweeps for repeatable tuning.
- Engine descriptor projection (`descriptors`, 420 B per row: 12 features + 6 envelope + 87 rich): the listener scans only this narrow table instead of `analysis` rows that carry 16 KB of peaks. Legacy libraries are upgraded once in place (`ensure_descriptors`) and the JSON `details` text is cleared. Loading the 12,216-file library dropped from ~500 ms to ~55-60 ms.
- Faster classification with bit-identical results: per-scan folder memo (folder rules, directory classification, plural stems), ASCII fast paths that skip NFKC, and a precompiled alias table bucketed by first byte with a 256-bit text mask. The classify pass drops from ~180 ms to ~35 ms.
- kNN speed and accuracy: contiguous seed matrix with an 8-lane unrolled squared-distance kernel and reusable per-thread candidate buffers; distance-weighted votes (softmax, tau 0.6) normalised to the old total mass. Blind holdout: top-1 87.1% (was 86.3%), solo top-1 49.2% (was 45.0%), coverage 79.3% at 95.9% precision.
- Quantised cold model: `assets/audio_classifier.bin` (32 KB, int8 weights with per-row scales, 8.7x smaller than the 280 KB JSON) with row-major dequantised weights and a single input normalisation per inference. Cold top-1 stays 71.6% on supported classes; the full engine pass on the 12,216-file library is ~100 ms steady-state.
- Import throughput round (output byte-identical): WAV files up to 48 MB are read once and feed both the blake3 fingerprint and the in-memory decoder (`wav::decode_wav_bytes`, `analyze_one_prefetched`), removing a second full pass over tens of GB; filename BPM/key hints skip the corresponding tempo/key FFTs (~30% / 27.5% of the benchmark library, since hints override the result anyway); `compute_features` uses precomputed bin-frequency/contrast/band tables, a packed mel filterbank and a fused band-energy pass with identical accumulation order; FFT plans now runtime-dispatch an AVX2 kernel (bit-identical scalar fallback, verified on CPU feature detection); default import workers raised from 8 to 20 with ~4-file-per-worker chunks. Full 13,260-file import of the two test folders: 128.6 s → 76.9 s (-40%, 1.67x); analysis CPU 1500 s → 837 s; DB output identical (0 hash/BPM/key differences vs the previous build, 29.1 MB).
- Online visuals load much faster: cover art requests a Cloudinary `w_144,h_144,c_fill,q_auto,f_auto` thumbnail (about 7x fewer bytes than the 450px asset, with automatic fallback to the original URL), cover and waveform responses are cached on disk under `Visual Cache` (atomically written, bounded to ~64 MB) so repeat views skip the network, concurrent visual fetches rose from 8 to 24, memory caches grew (200 covers / 800 waveforms), and the shared HTTP pool keeps up to 16 idle connections per host for 60 s instead of the 3/15 s default. Measured end-to-end on a 30-item Splice page: cold 60 visuals in 2.68 s (31 unique requests), warm 0.02 s.
- Dropped the unused `analysis.peaks` storage: 2000 min/max pairs per file (16 KB, 81% of a benchmark library) had no Rust reader — only `samplerhub-core analyze` still emits peaks for tooling parity. Import skips computing it, legacy files are compacted once on open (clear peaks + VACUUM). The 240.6 MB library shrinks to 28.5 MB and a fresh 13,260-file import finishes in ~129 s with a 29 MB catalog. Listener SQL now uses `NOT INDEXED` rowid order (no temp B-tree for ORDER BY).

### Changed

- Step sequencer audio no longer stutters while editing or playing: pattern
  edits update the live scheduler instead of rebuilding the full loop, pattern
  trigger clips are cached per source/effect chain, and playback no longer
  reloads the backing voice on every change.
- Player bar height is now honoured across the UI and scales its waveform and
  labels cleanly.

### Changed

- Cold/full import is 1.48x faster: a fresh import of the 13,260-file, 34.4 GB
  test library drops from 76.7 s to 51.8 s. Extraction now runs on a
  work-stealing worker queue that streams results into overlapping SQLite write
  transactions instead of chunk barriers, the default worker count tracks the
  machine's logical CPUs (up to 28), WAVs are read into a reused per-worker
  buffer with blake3 hashing and metadata checks on the same open handle,
  WAV tags are parsed from the already-read bytes, and analysis uses packed
  real-input FFTs for features, tempo and key detection (key and BPM stay
  identical on the sample; one rounded BPM out of 13,260 differs by 0.1) with
  the classifier output unchanged.
- Fixed the online page sort/key dropdowns growing wider while audio plays:
  the egui popup content now has a fixed width (160 px for sort, 190 px for
  key), so continuous playback repaints no longer accumulate width drift.
  Added an offscreen regression test covering the open popup across 80 frames.

- Faster open, import start and auto-tag warm-up: an already-initialised library
  skips the idempotent schema DDL and its write transaction, the auto-classification
  schema check reuses the same fast table/trigger probe, and the legacy `peaks`
  cleanup is recorded in `kv` after the first scan instead of rescanning
  `analysis` on every connection (`schema` check 7-9 ms → 0.3 ms). Search-text
  folding for each loaded row now uses one right-sized allocation with an ASCII
  fast path.
- WAV preview, export and Stack decoding uses a streaming single-pass decoder for
  RIFF/WAVE PCM and IEEE float (8/16/24/32-bit PCM, 32/64-bit float, mono to
  multichannel) that reproduces symphonia's conversion and channel mix bit for
  bit (new parity unit test). Long WAV preview loads are 2.2-2.8x faster
  (66-120 ms → 26-43 ms); unusual or compressed WAVs still fall back to symphonia.
- Analyzer micro-optimisation: per-worker cached mel filterbank and DCT tables,
  one shared roll-off/spectral-spread pass, and sparse chroma-bin iteration for key
  detection. Outputs remain bit-identical on 100 real files and a full 13,260-file
  import matches the previous hash, BPM, key and duration on every row.

## [2.0.0] - 2026-12-31

### Added

- Rust desktop UI, a local SQLite catalog, parallel ingestion, cached waveform rendering and a shared native audio engine.
- An independent native profile, read-only v1 library import, Stacks recipe conversion and validated backups. See [migration](docs/native/migration.md).
- Offline text embeddings, full-index similarity, a five-second microphone query, a sequencer-to-Stacks workflow, scene editing, loudness checks and asset delivery tools.
- Opt-in Splice search, autocomplete, pack art, waveform previews, favorites, Stacks and AI Sample Finder integration. Cloud previews use the official page. Local file linking supports synced or individually selected licensed files.
- Restored the v2 MIDI, instrument and effects categories and preserved alternatives in imported keyword and folder rules.
- Headless interaction tests, deterministic [query measurements](docs/native/performance.md) and portable desktop packaging with source archives.

### Changed

- Splice cloud results audition directly in the app again: the catalogue's scrambled 128 kbps preview MP3 is descrambled in memory (Splicerr-compatible), cached under `Preview Cache` and played through the native engine. Licensing still happens on the official page; `Import` for a cloud result opens it there.
- Dragging a cloud Splice result into the DAW or a studio page drags the cached preview file once it has been auditioned, matching the other online sources, instead of blocking the drag.
- The application, tools and tests now build with Cargo. The separately deployed website is unchanged.
- Studio tools share the main window. API keys are session-only. Workflow modules use [declarative JSON](docs/modding-guide.md). Online sources with web-only access use the provider site and user-selected download folders.

### Removed

- The Electron/React desktop, Node build chain, Python inference services, JavaScript mods and the old Splice preview processing path. Previously stored CLAP vectors and event metadata remain importable.
- The embedded official-page WebView visitor and the `wry` dependency; the official page opens in the system browser instead.

## [1.2.0] - 2026-12-30

### Added

- **Similar-sound search (first-class)**: drag an audio file, record up to 5 seconds, or seed from any library sample to find acoustically similar samples via 12-d spectral feature cosine ranking; new `SimilarSoundModal` with similarity bars, playback and locate-in-library, entry in the library search bar and an always-visible “Find similar” action in the detail panel.
- **Experimental Splice channel is now opt-in**: new persisted `spliceDirectEnabled` setting (default off) with a Settings → General toggle and risk copy; the online browser shows an experimental/disabled panel until enabled; Stacks and AI Sample Finder require the toggle plus an accepted agreement; versioned agreement bumped to `2026-12-30-v3` with explicit risk disclosure (re-consent required); onboarding notice and 11-language strings added.

### Changed

- Dependency maintenance: framer-motion 13, i18next 26.4+, react-i18next 17.0.12+, @typescript-eslint 8.x and `@types/node` aligned with the Node 22 runtime.
- Removed the unused electron-vite updater UI template (`src/components/update/*`, `src/types/updater.d.ts`); historical analysis/plan docs moved to `docs/archive/`.

### Fixed

- **macOS builds now ship in releases**: CI pins `macos-15` (arm64) and `macos-15-intel` (x64) instead of the capacity-starved `macos-latest`, and `publish-release` no longer gets blocked when a single platform leg fails. Release assets now include macOS dmg/zip for both architectures.

## [1.1.0] - 2026-12-28

### Added

- **Stacks Loop Layering & Online AI Sample Finder**:
  - Compact 8-layer editor aligned with modern beatmaking workflows: role tags, synced waveforms, unified `VolumeControl`, exclusive Solo (`S`), seed lock, swap/delete, single-step BPM drag undo, and non-seed `0.5x` linear mix balance.
  - Beat-grid phase-locked time-stretching and pitch-shifting (off-main-thread Web Worker) with fold-back loop crossfades for gapless seams.
  - Floating global Stacks control bar (dismissible) when browsing other views, synchronized preview auditioning on top of the active Stack, and bar-quantized microphone recording as a new layer.
  - Local free export with no credits required: beat/key-aligned Stems ZIP, Original Samples ZIP, 48 kHz 16-bit Stereo Mix WAV, plus multi-Stack local saves and `.json` recipe import/export.
  - Online channels in AI Sample Finder (`Local / Online / Local + Online`) supporting Splice (behind the mandatory agreement gate), LotsOfSounds, Freesound, and Pixabay.
- **Native Rust Accelerator (`rust-core`)**:
  - Parallel directory scanning (`rayon`), MD5 fingerprinting, multi-format decoding (`symphonia` — WAV, MP3, FLAC, OGG, M4A, AIFF), ID3/Vorbis metadata parsing (`lofty`), waveform/peak generation, spectral features, BPM/key extraction, and delay-trimmed 16-bit WAV export (`mp3-wav`).
  - Per-file `catch_unwind` isolation for corrupted/truncated audio files and transparent TypeScript fallback when the native binary is absent.
  - Added Rust unit tests (`cargo test`) covering key detection (major/minor triads, silence) and BPM click-track estimation with zero compiler warnings.
- **Global PlayerBar & Drag-Everything-to-DAW**:
  - Unified Howler/Web Audio playback state machine shared by local and online tracks with real decoded waveforms, click-to-seek, rate, loop toggle, and mutual exclusion (no overlapping audio).
  - Native OS drag-and-drop (`webContents.startDrag`) across every local view, multi-select batch drag, online sample cards, and the PlayerBar drag handle, using opaque main-process tokens and pre-staged local files.
- **Precision Audio Design System & Studio Tools**:
  - Frosted-glass Light & Dark themes driven by CSS tokens with zero emoji icons (inline SVG everywhere), interactive drag-preview Layout Customizer (80%–125% scale, sidebar/detail/row/player dimensions, 4 presets), GarageBand-style drag-paint Step Sequencer, and 1-screen 9-pad tactile Drum Pad.
  - Full 11-language localization including complete Uyghur (`ug`) support across all 675 translation keys, guarded by automated locale integrity tests.

### Security

- **OS-Encrypted Credential Storage**: All user API keys (AI provider key, Freesound key, and Pixabay key) are persisted exclusively via Electron `safeStorage` (Windows DPAPI / macOS Keychain / Linux libsecret), stripped from `localStorage` snapshots, and automatically scrubbed during config export/import with seamless legacy migration.
- **AI Endpoint SSRF / DNS-Rebinding Hardening**: Blocks private, link-local, and CGNAT IP ranges (allowing public hosts and `localhost` loopback for local models) and pins outgoing requests to validated DNS-resolved IPs.
- **Native ESM Mod Sandbox & Strict Production CSP**: Renderer mods run as native ES modules (`blob:` import, no `eval`/`new Function`) inside a shadowed lexical scope with read-only DOM snapshots, sanitized events, tracked timers/listeners, per-activation main-process capability tokens, and main-process KV storage; production CSP removes `'unsafe-eval'` and `'unsafe-inline'`.
- **Main-Process Agreement Gate**: Splice channel search, preview, waveform, drag, and download are enforced in the main process (`AGREEMENT_REQUIRED`) until versioned user consent is granted, and can be revoked at any time.

### Changed

- **Main-Process Bundle Slimming**: Externalized `@huggingface/transformers` in Vite's Electron main build so `textEmbeddingSearch` drops from a ~61 MB bundled chunk to ~6 KB (resolved directly from `node_modules` at runtime), and enabled `emptyOutDir` for `dist-electron/` to eliminate stale chunks across builds.
- **Single-Source Version Display**: Injected `__APP_VERSION__` from `package.json` at build time so Sidebar and Settings About always stay in sync with the release version.
- **Accessibility & UI Polish**: Completed modal focus traps, menu/tree keyboard semantics, unified overlay positioning, feedback tiers, and motion boundaries.
- **Repository Hygiene**: Archived historical planning documents under `docs/archive/`, split and streamlined bilingual `README.md` / `README.zh-CN.md`, and expanded automated coverage to 352 Vitest unit tests + 4 Rust unit tests + Playwright Electron E2E.

## [1.0.0] - 2026-06-17

### Added

- Initial public release of Jima's SamplerHub.
- Local sample library scanning, SQLite + Drizzle ORM indexing, FTS5 search, 40+ category taxonomy, waveform preview, BPM/key detection, Drum Pad, Step Sequencer, online sample browsing, and 11-language UI.

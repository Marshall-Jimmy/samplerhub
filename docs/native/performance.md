# Native desktop measurements

**Six matching library operations took 98.03 ms per run in Rust and 3,467.30 ms in the Electron build.** The ratio of those medians is 35.37×. A run contains 132 calls on a 25,000-row synthetic library. This experiment covers the library request and response path. It excludes keystroke debounce, painting, audio playback and application startup.

在 25,000 条合成记录上，六类曲库查询共 396 次的数量与结果 ID 顺序一致。每轮 132 次调用的合计耗时中位数从 3,467.30 毫秒降到 98.03 毫秒。只比较各类首次调用，提速为 2.61 倍。音频分析另测，提速为 1.95 倍。不同机器、文件格式、缓存和工作负载下，提速幅度会不同。

## What was measured

- The baseline was [SamplerHub v1.2.0 at f8a41a4](https://github.com/Marshall-Jimmy/samplerhub/tree/f8a41a4c2a690fc3295aaaec597265eebb27dd85) on Electron 44.0.0. Native results came from an optimized Rust build on the same Apple M5, 16 GB, macOS arm64 machine. Neither dataset contains a user's library.
- A baseline call crosses the renderer-to-main IPC boundary. A native call submits the corresponding query from the UI to its database worker and collects the result page. Native metadata is indexed at load time. Repeated sorts and pages can reuse immutable row orderings. Wide speedups for those cases depend on already having the index in memory.
- Each of three paired runs used one initial and 21 subsequent calls per operation. Sum within a run, then take the median of the three totals separately for each implementation. The ratio is baseline divided by native. An initial call is the first in its block, not a full cold launch. The same fixed order was used for each block.
- Counts, ordered IDs and matching similarity scores were checked. The six operations in the aggregate have 66 matching calls each. CLAP uses 10,000 synthetic 512-dimensional vectors and returns 20 rows. It measures nearest-neighbor retrieval only. The other five return pages of 100 rows.

| Workload | Electron | Rust | Ratio |
| --- | ---: | ---: | ---: |
| Six operations, 132 calls | 3,467.30 ms | 98.03 ms | 35.37× |
| First call in each block, 6 calls | 166.70 ms | 63.95 ms | 2.61× |
| Searches only, excluding sort and paging, 88 calls | 2,498.70 ms | 94.31 ms | 26.49× |
| Separate audio analysis, 20 WAV files | 520.16 ms | 266.64 ms | 1.95× |

The three paired run totals in milliseconds were 4,702.70 / 98.03, 3,467.30 / 102.85 and 2,388.90 / 86.37. These are a small sample. The median sum of process RSS after the queries fell from 738.1 MiB across five processes to 225.0 MiB in one process. Shared pages can be counted multiple times in the RSS sum. The 69.5% reduction in this measure does not estimate physical RAM freed.

### Median subsequent call, milliseconds

| Operation | Electron | Rust |
| --- | ---: | ---: |
| Sort by plays | 6.00 | 0.013 |
| Fetch the last page | 37.70 | 0.012 |
| Search for `kick` | 4.80 | 0.365 |
| Substring search for `族鼓` | 31.70 | 0.359 |
| Filter to 100–132 BPM and A | 10.40 | 0.233 |
| CLAP retrieval | 61.30 | 0.602 |

### Why acoustic similarity is separate

The original acoustic search limited candidates to 20,000. The Rust search considers the full feature index. At 25,000 records the ordered top 15 differed on 39 of 66 calls. We excluded this case entirely from the headline numbers. At 20,000 records, the shared candidate set yielded matching results for all 154 calls across seven operations in one separate run. Its initial acoustic request took 21.30 ms and 3.96 ms respectively.

旧版音色检索有两万条候选上限，新版检索全部已有特征。两万五千条时，66 次音色检索中有 39 次排序结果不同，全部排除在 35.37 倍的统计之外。缩至两万条后，七类查询共 154 次全部对齐，这一组只跑了一轮。

### Audio analysis

[The Rust comparison tool](https://github.com/Marshall-Jimmy/samplerhub/blob/master/examples/compare.rs) prepares 20 deterministic WAV probes across four sample rates and runs both analyzer CLIs with three workers. It alternates order, discards a warm-up pair, then takes the median of 11 trials per binary. Nineteen rows agreed. The legacy 4,096-frame gate skipped features for the 120 ms, 22.05 kHz probe. The new analyzer also returns features for that short file. See [raw trials](benchmarks/native-idle.json) for elapsed times and the binary fingerprints.

## Verify the data and run the current build

[Archived inputs and results](benchmarks/) include the baseline, the Rust runs and [a derived summary](benchmarks/audit.json). These commands run offscreen. The first reconstructs the archived summary. The last compares every fresh count, ordered ID and score against native references with an absolute score tolerance of 0.00001.

```sh
cargo run --locked --example audit -- docs/native/benchmarks
cargo build --release --locked --bins
cargo run --locked --release --bin samplerhub -- --offscreen --fixture-count 25000 --bench-library target/library25.json
cargo run --locked --release --bin samplerhub -- --offscreen --fixture-count 20000 --bench-library target/library20.json
cargo run --locked --example audit -- docs/native/benchmarks target/library25.json target/library20.json
```

The original Electron measurements are archived. The audit replays native queries and compares recorded outputs. It does not launch or reinstall Electron. The offscreen runner uses a silent mixer, so its process RSS is not directly comparable to a visible desktop. To run the separate audio comparison, build the original `rust-core` CLI in another checkout and pass both executable paths to `cargo run --locked --example compare -- OLD_CORE NEW_CORE`.

For UI correctness, run `cargo run --locked --bin samplerhub -- --offscreen --density 1 --verify target/verification.json`. This exercises the actual egui input handlers against a disposable library, with a silent 48 kHz playback clock. Hardware audio latency, microphone permissions, native drag destinations and driver rendering need separate checks.

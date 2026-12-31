# Third-party notices / 第三方版权与许可声明

SamplerHub's original application code, the original Rust analyzer, the bundled icons and the translations from [the v1.2.0 source tree](https://github.com/Marshall-Jimmy/samplerhub/tree/f8a41a4c2a690fc3295aaaec597265eebb27dd85) are distributed under the [MIT license](LICENSE), copyright © 2024–2026 jimmma.

## Attribution

- [Splicerr](https://github.com/Robert-K/splicerr/tree/995b6e7) by Robert Kossessa, tag `app-v1.2.0`, MIT. `src/mp3_wav.rs` retains its MP3 delay trimming and timing alignment rules. The copyright notice and license text are in [UPSTREAM.txt](licenses/UPSTREAM.txt).
- [THIRD_PARTY.txt](licenses/THIRD_PARTY.txt) lists locked Rust libraries and build dependencies for supported target trees, with project links, package sources and license texts. [UPSTREAM.txt](licenses/UPSTREAM.txt) supplements packages missing some license files. Each component keeps its own license. SQLite is provided by `libsqlite3-sys`. Fonts are read from the installed operating system.
- Optional local text search reads the vocabulary and tensors for [sentence-transformers/all-MiniLM-L6-v2](https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2/tree/1110a243fdf4706b3f48f1d95db1a4f5529b4d41). The model is obtained separately. Model files, third-party sample libraries and user recordings are excluded from the desktop package.
- Splice catalog support uses public metadata and provider pages. The optional guest view uses Wry with system WebKit on macOS or the Microsoft Edge WebView2 runtime on Windows. The WebView2 runtime and Splice content are separate from this distribution.
- Provider names and marks belong to their respective owners. A file's source and applicable rights must be checked independently. SamplerHub's software license does not grant rights in imported or downloaded audio.

## Source and relinking

Portable archives created by `examples/package.rs` include `Source/SamplerHub-Rust-source.zip` with the source for the application, build tools and lock file. `Source/SamplerHub-library-sources.zip` includes the unchanged registry archives and checksums for the MPL and LGPL packages used by these builds, including Symphonia and `karbon-audio-lgpl`. The latter is used by the WMA decoder under [LGPL 2.1 or later](licenses/karbon-audio-lgpl.txt).

To rebuild with a modified library, unpack the application source and the desired `.crate` archive (a gzip-compressed tar file). Modify the library and add a path override at the end of the application's `Cargo.toml`, adjusting the directory to your local checkout.

```toml
[patch.crates-io]
karbon-audio-lgpl = { path = "../karbon-audio-lgpl-0.3.13" }
```

Keep the library's declared version compatible with the parent dependency. Run `cargo build --release --bins` to update the local lock file for the path override, then confirm the resolved path with `cargo tree -i karbon-audio-lgpl`. Use the resulting binaries or rebuild the bundle with the platform tools. The packaged binaries may be replaced by your rebuilt versions. No added restriction is imposed on modification or reverse engineering for debugging those changes.

原生版压缩包内的 `Source/` 提供应用源代码和相关依赖源码。需要替换 WMA 解码库时，解开 `.crate` 源码包，修改后按上面的路径覆盖示例重新编译。项目的 MIT 许可不改变第三方库的许可，也不授予用户素材或在线音频的使用权。

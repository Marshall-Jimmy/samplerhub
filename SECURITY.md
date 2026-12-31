# Security policy

## Reporting vulnerabilities

Please email [security@samplerhub.dev](mailto:security@samplerhub.dev) privately with a description, reproduction steps, affected build, operating system and impact. Remove keys, personal recordings, private filenames and database contents. Use a minimal synthetic fixture when possible.

We will respond within 48 hours and work on a fix.

## Native desktop boundaries

- The program runs with the signed-in user's permissions. Audio decoders, the database and UI run in the same native application. A worker thread does not provide OS isolation.
- Keep local profiles and backups private. Restore only trusted native backups. The app validates application and schema versions, integrity and references, then creates a safety backup. A v1 import reads the old database through a read-only transaction. Neither operation copies the referenced audio.
- Shared JSON workflows contain settings, filters and classification rules. There is no JavaScript mod execution. Recipes can relink to existing indexed audio, including a unique matching title. They cannot automatically request a remote URL or open an unindexed path.
- Built-in catalogue requests check HTTPS hosts, resolved addresses and redirects. The optional model endpoint accepts HTTPS on a public host or a local loopback service. Redirects are disabled for model requests. Credentials entered in key fields are session-only. Choose the endpoint carefully.
- Splice search and suggestions require a separate, versioned opt-in. The catalog adapter accepts cover images and peak metadata from specific HTTPS hosts. It never downloads a Splice audio file. Preview controls open an official Splice Sounds page. The embedded guest view has no application IPC bridge. New windows, permission requests and file downloads are denied. Sign-in and licensing use the external browser.
- Local model installation checks both file sizes and pinned SHA-256 digests. The loader accepts the expected vocabulary and tensor data. It does not run model repository code.
- CI archives are built from `Cargo.lock`. Mac builds use ad hoc signatures and Windows packages are unsigned. Only download artifacts from trusted project builds. Check the artifact origin before running it.

See [Privacy](PRIVACY.md) for storage and networking details. The [archived v1 policy](https://github.com/Marshall-Jimmy/samplerhub/blob/f8a41a4c2a690fc3295aaaec597265eebb27dd85/SECURITY.md) describes the Electron edition.

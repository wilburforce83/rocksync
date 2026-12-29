# Release preparation

RockSync publishes explicitly labelled pre-releases. Each platform builds on a native runner.

## Local verification

Use Node.js 24.15 or newer in the 24.x series, Python 3 and the native build tools for the target system. On a Linux desktop, install the Debian packaging tools. Linux CI uses Xvfb for the GUI checks.

```sh
npm ci
npm audit
npm run check
npm run test:e2e:gui
npm run make
npm run test:e2e:package
python3 scripts/verify-release.py
```

The last command checks the distributable in `out/make`, extracts it in a temporary directory, and launches its executable with a fresh profile. It checks the database, preload, workbench, Help screenshots, silent WAV playback, seeking and handling of a corrupt MP3. Set `ROCKSYNC_CODEC_MATRIX=1` with FFmpeg installed locally to run the [extended format checks](testing.md#playlist-and-playback-checks) in the extracted executable. The script copies the tested file to `out/verified` using its final download name.

- macOS uses Forge's ad hoc signing after updating the plist, fuses and ASAR integrity data. Both Mac builds must pass strict signature verification after ZIP extraction, including the native modules. This tests bundle integrity. Apple distribution requires a Developer ID Application certificate, notarisation and a separate Gatekeeper assessment. Keep signing credentials outside the repository.
- Windows checks the Squirrel installer against its RELEASES record and full package, then tests the extracted x64 app. Physical Windows testing remains limited.
- Linux checks the Debian package metadata, desktop launcher and application payload. Windows and Linux packages are unsigned.

## Publishing

1. Review the changes, licences, audit findings, version and changelog. Exclude private files, personal paths, physical-device markers and secrets.
2. Check CI on the exact commit. With approval, push an annotated tag matching the package version, for example `v0.1.0-alpha.10`.
3. The release workflow reruns the native checks on all four targets, and uploads only the verified packages. The publishing job creates a draft with the four packages and a flat SHA-256 manifest. It downloads every asset from the draft and verifies the bytes before publishing. If verification fails, inspect the draft before retrying.
4. Download the public assets into one directory and run `shasum -a 256 -c SHA256SUMS.txt`. The manifest covers the four distributables. GitHub generates the source archives separately.

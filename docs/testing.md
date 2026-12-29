# Testing and supported matrix

## Verified in this workspace

On 29 December 2026 the Apple Silicon alpha.10 checks passed 161 tests across 33 files with `ROCKSYNC_MAC_IMAGES=1 ROCKSYNC_RUN_50K=1 ROCKSYNC_BENCH=1 npm run check`. The optional 100,000-track search benchmark passed separately. The GUI, packaged application and ZIP extraction checks passed, including strict ad hoc signature verification and the extended playback matrix.

An isolated manual review of 1,765 unchanged synthetic pairs took 99 ms on local storage with zero files hashed. Quick review skipped both verified 32 MiB files on each temporary FAT32 and exFAT image. Full verification read both copies on each side. These figures describe a local test host with filesystem caching. They do not predict physical USB rates.

On 25 December 2026 the Apple Silicon host passed `ROCKSYNC_MAC_IMAGES=1 ROCKSYNC_RUN_50K=1 ROCKSYNC_BENCH=1 npm run check` with 145 tests in 27 files, including the optional scan of 50,000 generated files, mounted disk images and the isolated transfer comparison. TypeScript, Oxlint, formatting, Electron GUI and isolated unsigned packaging passed. The test library and player contain synthetic data only.

The [dark](screenshots/workbench-dark.png) and [light](screenshots/workbench-light.png) previews come from Electron using `ROCKSYNC_CAPTURE_SCREENSHOTS=1 npm run test:e2e:gui`. The test expands a 2,500-file folder in a 4,100-song inventory and checks keyboard access to the last file with fewer than 75 rows rendered. It exercises all three device-presence filters and selection inside a filtered tree. The [removal view](screenshots/manage-device.png) uses synthetic tracks. The tests mark a nested artist, exclude a subfolder, cancel, then confirm a search-limited removal. They also check that committed files appear while the transfer is still running.

The suite checks resizing with pointer input and keyboard commands, search, appearance, device renaming, availability of the primary action and horizontal overflow at 900 × 600 and 1440 × 900 with 100%, 125%, 150% and 200% zoom.

## Library tag checks

Generated fixtures cover missing fields, guest artists, inconsistent album credits and titles, repeated track positions, separate discs, unreadable files, loose tracks and cancellation. The main-process tests reject stale and forged file locations, check the original bytes and verify that connecting a player during a tag check still triggers the usual automatic check afterwards. Electron tests cover library warnings, search and filters. The packaged app reads a synthetic track after an album move. The checks do not emulate Rockbox firmware.

## Album organisation

The organiser tests use generated FLAC comments and ID3 frames without audio. They cover consistent and mixed credits, compilations, multi-disc grouping, loose tracks, invalid paths, collisions, stale approvals, interruption and resumption, changed copies and saved choices on two player profiles. The main-process test exercises both approvals, substitutes a marker and checks that a matching player needs zero further transfers. The GUI test covers bulk selection and both reviews. The packaged test reads a tagged fixture through the preload and checks the bytes after a move.

## Recovery and sync regression tests

- The startup test holds the live library scan open while the cached listing is visible and confirms planning is blocked. A separate test takes the library offline and checks stale rows are discarded. With `ROCKSYNC_BENCH=1`, an automatic check uses 1,764 generated files. It instruments content hashing during an unchanged connection and a reconnect with one new file, ignores unrelated mounts and verifies that full verification detects a same-size edit. The next quick review checks just that pair. The Electron test checks the device picker remains available and the automatic listing respects the selected player.
- `npm run test:e2e:gui` builds the production renderer in isolated Electron user data with a synthetic preload. It checks the folder tree, theme, device selector, setup, all three recovery entry points, retry after a journal error, cleanup, sync confirmation and a blocked 1,763-item review at 900 × 600. Tests check the controls with browser hit testing, including after scrolling to the last row.
- `npm run package` followed by `npm run test:e2e:package` loads the packaged ASAR in the development Electron runtime. It exercises the packaged main process, native discovery, preload, SQLite and renderer with a fresh profile and an offline interruption. It requests a drive lookup during quit. This does not validate signing, distribution, physical transfers or launching through Finder.
- `npm run make` followed by `python3 scripts/verify-release.py` checks the final archive or installer and runs its own executable in a temporary profile. See [release preparation](release-preparation.md) for platform checks and the limits of ad hoc signing.
- `tests/integration/main-sync.test.ts` runs the main-process handlers with simulated Electron events and volume discovery. SQLite, the marker, scans and copies use temporary directories. The test starts with an empty job and an 88-entry interruption, checks a marker mismatch, cleans up, verifies that only the missing file transfers, then checks a repeat sync, restoration, conflicts and a delayed drive query during shutdown.

The original grey window came from an implicit CSS grid track that grew to the height of the operation list. The dialog was outside the viewport. The overlay now has a fixed available area, and the list scrolls between the header and footer. The GUI test also avoids waiting for Electron readiness at module scope, which previously prevented the test application from starting.

## Fault and safety coverage

The busy-player regression injects a volume poll after the temporary file is flushed and forces the command-line UUID lookup to time out. The previous code reported a mount change. With an independent, matching macOS volume identity the restore completes. Separate cases reject a changed or missing volume, duplicate identity, read-only mount and unresolved lookup before publication.

On macOS, `ROCKSYNC_MAC_IMAGES=1 npm test -- tests/integration/mac-images.test.ts` creates and attaches private 512 MiB FAT32 and exFAT images in turn. The test limits discovery to its own image, compares the native volume ID with the existing command-line format, polls during direct and staged copies, checks the bytes and rescans for exactly two tracks. On each image the test removes one verified copy, checks the original and sibling hashes, and waits for measured free space to rise. It also moves a synthetic album under an artist and checks both paths. It detaches each image before cleanup. This covers the host filesystem drivers. USB behaviour, physical ejection and player firmware still need separate testing.

The suite covers no-clobber races, marker changes during a transfer, independent changes during replacement and removal, interrupted commits, cancellation, ambiguous backups, link substitution, capacity reserves, filename collisions, protected files, approval rules and persistent profiles.

## Hosted platform matrix

GitHub Actions workflow `.github/workflows/ci.yml` runs `npm ci`, the runtime audit, typecheck, unit/integration tests, Electron GUI smoke, Electron Forge packaging and the packaged recovery test on `ubuntu-latest`, `macos-latest` and `windows-latest`. Linux uses `xvfb-run` for the GUI smoke window.

| Platform                    | Software checks                                                                                                                  | Mounted-volume/filesystem evidence                                               | Physical device |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | --------------- |
| macOS Apple Silicon         | Local checks, GUI, package and packaged recovery passed | Not verified on removable media                                                  | Not tested      |
| macOS Intel                 | Untested                                                                                                                         | Untested                                                                         | Not tested      |
| Windows x64                 | Check the Actions run for the specific commit | No real FAT32/exFAT volume run                                                   | Not tested      |
| Linux x64                   | Check the Actions run for the specific commit | No real FAT32/exFAT volume run                                                   | Not tested      |
| FAT32                       | Local macOS disk image passed | Direct and staged copies with concurrent volume checks | Not tested |
| exFAT                       | Local macOS disk image passed | Direct and staged copies with concurrent volume checks | Not tested |
| Sansa Clip Zip              | Procedure prepared only                                                                                                          | No support claim                                                                 | Not tested      |
| Innioasis Y1 community port | Procedure prepared only                                                                                                          | No support claim                                                                 | Not tested      |

Do not infer physical support from CI or POSIX temporary directories. Run [physical-device-acceptance.md](physical-device-acceptance.md) only after explicit owner approval, a verified backup and a synthetic test library.

## Search benchmark

Run `ROCKSYNC_SEARCH_BENCH=1 npx --no-install vitest run tests/integration/music.test.ts --silent=false --reporter=verbose`. On the Apple Silicon development host with Node 24.15 on 28 December 2026 the measured times in milliseconds were as follows.

| Tagged files | Empty cache | One changed file | Search median | Search p95 |
| ---: | ---: | ---: | ---: | ---: |
| 10,000 | 1,778 | 57 | 0.36 | 1.41 |
| 50,000 | 8,759 | 258 | 1.76 | 7.22 |
| 100,000 | 21,549 | 734 | 5.30 | 15.46 |

Each size used a fresh local SQLite file and synthetic FLAC headers with comments, without audio frames. Both indexing timings start after the live scan and include rebuilding the in-memory index. The second run changed one file. Search measures 40 calls across eight queries including broad year and genre matches. These are single-run engine measurements. They exclude IPC, debounce, display and physical media latency.

## Playlist and playback checks

On 29 December 2026, `npm run check` passed 152 tests, with 5 platform-conditional skips, in 32 files, together with type checking, linting and formatting on macOS Apple Silicon. The separate Electron GUI and packaged smoke tests also passed.

The playlist-scoped review regression scans the complete synthetic device inventory, hashes the assigned copies and one required library transfer, and skips unrelated device and library tracks. Both Synchronise and Review changes use a targeted comparison. Only Verify all files requests a complete read of both roots.

The add-only regression found a new synthetic library track, proposed one add operation and performed zero content reads of an existing device track. Approving that operation triggered no further inventory or comparison pass. Editing a library file after the scan caused just one pair to be hashed on the next review.

The Unicode regression passed as part of the suite. It matches the synthetic `Sigur RÃ³s` and decomposed `Sigur RÃ³s` path spellings across two roots, while still blocking duplicate equivalent names within one root.

The [dark](screenshots/playlists-dark.png) and [light](screenshots/playlists-light.png) views use the synthetic Electron preload. Regenerate them with `ROCKSYNC_CAPTURE_PLAYLISTS=1 npm run test:e2e:gui`. The isolated GUI exercises multi-selection, addition, duplicates, undo, redo, playback and volume.

Run `npm run package` then `npm run test:e2e:package`. The default test generates a silent WAV and a corrupt MP3. Set `ROCKSYNC_CODEC_MATRIX=1` with a local FFmpeg test tool to generate the additional silent fixtures in the temporary test directory. FFmpeg is never called or distributed by RockSync.

| Platform | Package and playback observations for the playlist milestone |
| --- | --- |
| macOS Apple Silicon | Both the packaged ASAR in development Electron and the executable extracted from the Forge ZIP played and sought in WAV, FLAC, MP3, Ogg Vorbis, Opus, AAC and M4A. A corrupt MP3 reported a media error in both runs. |
| macOS Intel, Windows and Linux | Pending platform-specific runs. Record each codec, particularly AAC and M4A. |

After packaging, `npm run make -- --skip-package` and `ROCKSYNC_CODEC_MATRIX=1 python3 scripts/verify-release.py darwin-arm64` passed on 28 December 2026. The ZIP, extracted app and native modules passed the integrity checks for the local ad hoc build. Developer ID distribution, notarisation and Gatekeeper remain unverified.

The checks use muted synthetic media and verify seeking, the volume property and unchanged WAV bytes. They do not assess audible output or hardware support. The macOS FAT32 and exFAT image checks exercise staged playlist interruption, guarded cleanup and successful retry. The player acceptance procedure still requires owner approval.

### Dependency checks on 28 December 2026

Both `npm audit` and `npm run audit:runtime` reported zero vulnerabilities. The installed lockfile licence inventory covered 288 packages including 55 production packages. All had declared licences. Production declarations comprised MIT, Apache-2.0, ISC, BSD-3-Clause and alternatives offering MIT. No dependencies or licence terms were added. This inventory covers package metadata and the existing packaged notice check.

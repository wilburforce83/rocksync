# Testing and supported matrix

## Verified in this workspace

The following checks passed on 24 December 2026 on the macOS development host:

- `npm run typecheck`
- `npm test`: 11 test files, 41 tests passed
- `npm run lint`: Oxlint and formatting passed
- `ROCKSYNC_RUN_50K=1 npm test -- tests/integration/performance-50k.test.ts --reporter=verbose`: 50,000 generated MP3 files scanned in 889.1 ms after fixture creation; the complete test took 5.746 s. This is a scan benchmark, not a renderer/DOM benchmark.
- `npm run package`: local unsigned Electron package previously passed with the generated RockSync icons; rerun after the final source commit before release preparation is considered complete.
- Runtime dependency audit: `npm audit --omit=dev --audit-level=high` is clean.

The normal `npm test` command includes unit and integration fixtures under `tests/unit` and `tests/integration`. The 50k benchmark is gated by `ROCKSYNC_RUN_50K=1` so normal development runs stay fast; without that variable it is reported as skipped.

## Electron GUI smoke suite

`npm run test:e2e:gui` starts a local Vite renderer, launches Electron with a mocked context bridge, and checks first launch, synthetic library scan, branded workbench text, dark-theme switching, grouped plan review and window resizing. It never calls the real main-process IPC and never touches a physical volume or user library. Set `ROCKSYNC_CAPTURE_SCREENSHOTS=1` to capture the synthetic review workbench at `docs/screenshots/workbench-review.png` when a graphical Electron host is available.

The local automation host injects `ELECTRON_RUN_AS_NODE` and its macOS Electron startup stalls before `app.whenReady()` even when launched with a minimal environment. The harness strips that flag, isolates Electron user data, forces CI graphics flags and fails after 15 seconds rather than hanging. The final hosted attempt `51603153147` reached the GUI step after all 41 tests passed on Ubuntu, but Electron still did not emit `ready`; Windows/macOS legs were cancelled while this runner limitation was investigated. Therefore Electron GUI e2e and screenshots are currently unverified, not claimed as passed.

## Fault and safety coverage

Generated fixtures cover:

- unexpected disconnect/remount identity failure before a copy;
- a different volume at the same mount path;
- no-clobber races and stale evidence fingerprints;
- interruption after filesystem commit but before journal commit;
- verified update/removal backups and ambiguous recovery cleanup;
- insufficient capacity, allocation-unit rounding and master-library import capacity;
- case-insensitive and Unicode collision checks;
- protected `.rockbox`, hidden and marker paths;
- mandatory approval of inbound, destructive and automatic-sync boundaries;
- persistent scan caches, profile rename and global automatic-sync pause;
- symlink/special-file rejection and cancellation boundaries.

## Hosted platform matrix

GitHub Actions workflow `.github/workflows/ci.yml` runs `npm ci`, the runtime audit, typecheck, unit/integration tests, Electron GUI smoke and Electron Forge packaging on `ubuntu-latest`, `macos-latest` and `windows-latest`. Linux uses `xvfb-run` for the GUI smoke window.

| Platform                    | Software checks                                                                                                                  | Mounted-volume/filesystem evidence                                               | Physical device |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | --------------- |
| macOS Apple Silicon         | Local typecheck/tests/lint/package verified; Electron GUI startup stalled before `ready`                                         | Not verified on removable media                                                  | Not tested      |
| macOS Intel                 | Untested                                                                                                                         | Untested                                                                         | Not tested      |
| Windows x64                 | Install/runtime audit/typecheck/tests passed in prior hosted runs; GUI e2e stalled before `ready` in the final investigation run | No real FAT32/exFAT volume run                                                   | Not tested      |
| Linux x64                   | Install/runtime audit/typecheck/tests passed in final run; GUI e2e stalled before `ready`                                        | No real FAT32/exFAT volume run                                                   | Not tested      |
| FAT32                       | Untested                                                                                                                         | Allocation, timestamps, path limits and case behaviour require sacrificial media | Not tested      |
| exFAT                       | Untested                                                                                                                         | Allocation, timestamps, path limits and case behaviour require sacrificial media | Not tested      |
| Sansa Clip Zip              | Procedure prepared only                                                                                                          | No support claim                                                                 | Not tested      |
| Innioasis Y1 community port | Procedure prepared only                                                                                                          | No support claim                                                                 | Not tested      |

Do not infer physical support from CI or POSIX temporary directories. Run [physical-device-acceptance.md](physical-device-acceptance.md) only after explicit owner approval, a verified backup and a synthetic test library.

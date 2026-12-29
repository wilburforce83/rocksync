# Changelog

All notable changes to RockSync are recorded here.

## Unreleased

- Added background metadata indexing, local search and an ordered playlist editor with offline playback.
- Added desktop M3U interchange, separate device catalogue approval and reviewed Rockbox M3U8 publication. Automatic copying remains limited to the original manual selections.
- Added playlist-scoped review from the Playlists workspace. It scans the authorised music directory for safety, then hashes only assigned playlist tracks and their required transfers.
- Extended the synthetic test suite, disk-image checks and physical acceptance procedure. See [testing](docs/testing.md) for measured search performance and outstanding platform checks.

## 0.1.0-rc.1

- Added an explicit resolution for managed device files whose library source is missing: remove the verified device copy to match the library, or retain it as an unmanaged copy.
- Persisted unmanaged retention decisions so future automatic checks do not block on the retained files.
- Added per-file mutually exclusive review choices and device-hash verification before orphan removal.

## 0.1.0-alpha.12

- Moved managed device removal intent into the library selection: deselecting a matching artist, album or track now proposes a reviewed device removal while keeping the master library untouched.
- Added a **Pending removal** library status and removed device-pane removal controls. The device pane remains an inventory view with explicit controls only for importing device-only files.
- Kept parent selection authoritative by clearing descendant rules when a folder is selected or deselected, with synthetic coverage for large-tree selection and reviewed removal execution.

## 0.1.0-alpha.11

- Made routine synchronisation checks use the current relative path and size inventory for verified managed pairs, without hashing unchanged songs.
- Stopped routine checks from hashing missing counterparts; a managed path removed from both the library and device is now a no-op instead of a blocking “No evidence” result.
- Kept SHA-256 verification for full checks, changed or unresolved pairs, transfers, adoptions and removals, with updated guidance and regression coverage.

## 0.1.0-alpha.10

- Synchronise and Review changes check both inventories once and target content reads to the files that need comparison. Unchanged managed pairs no longer trigger a second pass when there is nothing to copy or one file needs attention.
- Added Verify all files in the device pane. The two readers can run together and report elapsed time, bytes hashed and read rates for each side. Full verification detects edits that preserve size and timestamps and keeps mismatches flagged for future reviews.
- Added informational tag matches for possible moves. Every copy is still verified. Removal, adoption and replacement still require current hashes and approval.

## 0.1.0-alpha.9

- Removed the duplicate whole-library/device evidence pass that ran after a reviewed plan was approved. Each approved operation still rechecks its own source, destination, mount and capacity immediately before commit.
- Added a regression covering reviewed execution so approval proceeds directly to the verified transfer without rereading unrelated files.

## 0.1.0-alpha.8

- Fixed canonical Unicode path matching between library and device files. NFC and NFD spellings are matched as one logical path while their real on-disk spelling is retained for safe reads, transfers and removals. Distinct case or Unicode spellings within one root remain blocked for review.

## 0.1.0-alpha.7

- Changed the normal Synchronise action to a reviewed safe-add-only plan. Existing device files are checked by inventory metadata, while removals, updates, imports and conflicts use Review changes with targeted or full evidence as required. Audio required by assigned playlists can be added without publishing playlist catalogue files.

## 0.1.0-alpha.6

- Verified that all three Help screenshots are reachable by scrolling on smaller displays. The alpha.5 build stopped during this check and was never published.

- Repaired macOS bundle signing after packaging. Both Mac ZIPs now receive ad hoc signatures and strict verification after extraction. Developer ID signing and Apple notarisation remain outstanding.
- Added native launch tests for the final Mac, Windows and Linux packages, packaged missing licence notices and excluded intermediate native build files.
- Updated the archive dependency used by the build tools. Release checksums now use the public filenames. Every download is checked against the draft before publication.

## 0.1.0-alpha.4

- Fixed the release publisher so artifact uploads work from the checkout-free publish job.

- Limited the Linux release target to the DEB package after hosted RPM packaging exposed a maker failure.

- Fixed Linux and Windows package executable naming so Forge makers can locate the packaged application binary.

- Added a Help window with real RockSync screenshots, setup guidance, transfer and recovery explanations, tag checking guidance and keyboard shortcuts.

- Added **Check tags…** to find missing or inconsistent metadata that can affect Rockbox browsing and track order. The local, read-only report includes clickable library warnings, search, filters and **Show in folder**.

- Added **Organise…** to preview and move album folders using local Artist and Album Artist tags. Saved selections follow the new layout. A separate review moves verified folders on each previously synced player when it reconnects.

- RockSync opens the saved library while refreshing file details. Automatic checks on connection look for new paths without rereading existing songs. The toolbar distinguishes checking from copying, and a single recognised player can display its contents from the same check.

- Added **Not on device**, **Pending sync** and **On device** library views, one-click folder browsing, expand and collapse controls, live player contents and compact grouped desktop buttons.
- Added a separate **Remove…** review for artists, albums and tracks. Verified device copies can be removed even on a full player. Library originals stay intact and each successful removal updates the player’s saved selection.

- Fixed false disconnects during macOS transfers when a busy player delayed `diskutil`. RockSync now checks the mounted volume through Disk Arbitration. Failed identity checks, a read-only device and a changed library each have a distinct message.

- Added **Restore all** for missing device copies. Review changes by action, folder or file, adjust the selection before copying and mark device-only files for import in bulk.
- Added **Restore all backups** for each interrupted sync with progress, stop and retry controls. Conflicts and unverifiable backups remain available for inspection.

- Reworked the main window around native application menus, compact controls, resizable file browsers and persistent capacity and status lines. Added keyboard navigation, sortable columns, virtualised rows and device settings. The logo remains in About and the application icon.

- Added persistent per-player stopping and resumption, a dark default and nested library and device selections with live folder completeness.
- Added worker-based verified single-write transfers, exclusive publication, atomic ownership records and conservative recovery for interrupted files.

- M4a pre-alpha hardening: native volume identity adapters, persistent scan caches and device profiles, Recovery centre restore/cleanup/log export, allocation-aware capacity breakdowns, safer inbound capacity checks, per-device automatic copying and stale-plan protections.
- Added original RockSync transfer branding, editable SVG source, packaged icon formats, a real About dialog, review grouping, pane resizing and expanded GUI smoke/performance fixtures.
- Added release packaging for macOS, Windows and Linux DEB. Packages are unsigned. Windows is covered by hosted CI and smoke tests, with extensive physical Windows testing still outstanding.
- Established the GPL-3.0-or-later project, safety documentation and Electron/React/TypeScript build.
- Added read-only library scanning, mounted-volume discovery, persistent selection rules, domain comparison/capacity foundations and the RockSync workbench UI.
- Added evidence-bound stale-plan preflight, verified removal backups, persistent interrupted-job journals, per-operation remount checks, cancellation/progress IPC, safe-add-only auto-sync and actual device-content browsing.
- Added M3 regression fixtures for no-clobber races, capacity exhaustion, interruption, remount changes, case/Unicode collisions and recovery records.

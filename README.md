# RockSync

RockSync is an independent, offline-first desktop utility for synchronising a folder-based music library with mounted Rockbox-compatible storage.

> RockSync is an independent project for users of Rockbox-compatible devices. It is not affiliated with or endorsed by the [Rockbox project](https://www.rockbox.org/).

The application is deliberately file-first: the master library remains authoritative, device selections are per profile, every write is previewed as a plan, and incoming or destructive operations require explicit approval. It does not install firmware, edit Rockbox databases, stream music, use cloud accounts or send telemetry.

RockSync was developed with assistance from OpenAI Codex for implementation, testing, documentation and review. The project direction, technical decisions and acceptance testing are owned by the author, who has more than ten years of development experience including Electron, Node.js and JavaScript work that predates current AI tools. Generated changes are reviewed against the specification and tested within the project workflow.

## Downloads

Choose a [GitHub pre-release](https://github.com/wilburforce83/rocksync/releases). Back up your music before the first sync.

- **macOS** — use the `darwin-arm64` ZIP for Apple silicon or `darwin-x64` for Intel. Skip the broken alpha.4 ZIPs. From alpha.6, the Mac apps have ad hoc signatures for bundle integrity. They lack Developer ID signing and Apple notarisation. Gatekeeper may block downloaded copies. See [Apple's guidance](https://support.apple.com/en-gb/102445) or build from source below.
- **Windows x64** — use the unsigned `Setup.exe`. Hosted tests cover the extracted application. Physical Windows testing remains limited.
- **Linux x64** — use the unsigned `.deb` on Debian-based distributions.

Compare the SHA-256 of your file with the matching entry in `SHA256SUMS.txt`. On macOS, run `shasum -a 256 <filename>`. A matching checksum confirms the bytes match the release.

## Development status

This repository has completed the core M0–M3 work and the M4a pre-alpha hardening pass. The current build has a functional Electron shell, read-only library/device scanning, persistent device profiles and selection rules, a two-pane desktop file browser with native application menus, immutable evidence-bound plans, guarded execution with verified copies and recovery backups, interruption journals, cancellation, recovery review, and safe-add-only automatic synchronisation. Cross-platform CI and physical-device validation remain evidence gates rather than support claims.

Hardware support is not claimed until the documented physical-device matrix has been run on backed-up sacrificial media.

## Desktop workbench

[Dark preview](docs/screenshots/workbench-dark.png) · [Light preview](docs/screenshots/workbench-light.png) · [Managing device music](docs/screenshots/manage-device.png) · All previews use synthetic files.

Use the toolbar to open or scan a library, choose a mounted device, refresh the player or review changes. **Settings** contains the theme, read-only volume filter, device name and automatic copying options. Dark is the default. The application remembers a manual theme choice and the pane widths.

On opening, RockSync shows the saved library listing while it checks file details in the background. A cached listing cannot authorise a transfer. With **Copy new selections automatically** enabled, connecting the player checks for new selections. RockSync verifies each new copy.

**Synchronise** and **Review changes** check both inventories and skip reading unchanged managed pairs using their relative path and size. Changed or uncertain pairs get a content comparison. A same-size edit can escape a quick check, especially on FAT32 and exFAT; use **Verify all files** when you need byte-level certainty.

**Verify all files** in the device pane reads every supported library and player file, including unselected tracks. To benchmark, run **Review changes**, then **Verify all files**, then **Review changes** again. Close each report without approving transfers. Compare the total time, number of files hashed and device MiB/s. The two readers can overlap, and the operating system may cache repeated reads.

Click a folder name or its arrow to open or close it. Use the double arrows beside either search field to expand or collapse the entire tree. The player pane refreshes in batches as files finish copying.

The library’s **All files** menu includes three views for the selected player.

| View | Files shown |
| --- | --- |
| Not on device | Missing files and copies that need checking, including unselected music |
| Pending sync | Selected files that are missing or need checking |
| On device | Files that match the current device inventory |

In these three views, folder sizes, folder ticks, **Select all** and **Clear** apply only to matching files, including those inside collapsed folders. Choose **All files** to select a whole artist or album including future additions.

Click **Name** or **Size** to sort either pane. Drag the divider or focus it and use the left and right arrows. Double-click the divider or press Enter on it to restore equal widths. At narrow zoomed widths the browsers stack vertically.

| Shortcut | Action |
| --- | --- |
| Cmd/Ctrl + F | Search the active pane |
| F6 | Switch panes |
| ↑ / ↓ · Home / End · Page Up / Page Down | Move through visible items |
| ← / → | Collapse or expand a folder, move to its parent or enter its children |
| Space | Toggle the current selection |
| Delete / Backspace | No destructive action; use the library selection and Review changes |
| Cmd/Ctrl + Shift + M | Check library tags |
| Cmd/Ctrl + Shift + O | Organise albums |
| Cmd/Ctrl + Shift + Enter | Review changes |
| Cmd/Ctrl + , | Open Settings |
| Esc | Dismiss a dialogue or cancel preparation |

The capacity strip shows used space and projected changes when a complete comparison is available. During a transfer it shows the plan projection when available, otherwise it shows the measured free space. The status bar counts selected library files including companion files.

## Playlists and local playback

The development build adds **View → Playlists** (Cmd/Ctrl + 2). Return to **Synchronisation** with Cmd/Ctrl + 1. [Dark preview](docs/screenshots/playlists-dark.png) · [Light preview](docs/screenshots/playlists-light.png)

After a live scan, the library indexes tags locally in the background. Use **Stop** to pause indexing and **Scan** to restart it. Search with ordinary words or add filters such as `artist:"DJ Shadow"`, `album:"Black Sands"`, `genre:Downtempo`, `year:1996` or `format:flac`. Use **Details…** for missing tags. Right-click a result to locate it in the library tree.

Select rows with Shift or Cmd/Ctrl. Drag selections into a playlist, including repeated tracks, or choose **Add all** within an artist, album or folder. Drag selected entries to reorder them. Use the column menu to choose fields and drag header edges to resize. The editor’s **Shuffle** saves the new order. Use **Undo** to reverse it.

Double-click a track to listen. Space plays or pauses, Alt + Left/Right changes track and Esc stops playback. **Play playlist** queues the available tracks. Playback shuffle and repeat leave the saved order alone. Switching workspaces stops playback.

**Playlist…** offers import, export, rename, duplication and deletion. Relink an unresolved entry by selecting it and the intended library track. **Devices…** assigns lists to registered players and authorises a separate catalogue. Use **Review playlist changes** to select required transfers and playlist operations. Player conflicts require another filename or resolution outside RockSync. See the [sync contract](docs/sync-contract.md).

## Checking tags for Rockbox

Choose **Check tags…** in the Library pane or **File → Check Library Tags…**. RockSync reads the audio files in the current library listing. The check runs locally on demand, works without a player and leaves your files and sync selections untouched. You can stop it at any time.

- **Display and order** flags missing titles, artists, albums and track numbers, repeated track numbers on a disc, and missing disc numbers on multi-disc releases. It also flags inconsistent album names or credits within a folder, missing Album Artist on compilations and guest tracks, and files it could not read.
- **Optional tags** shows missing year, genre and Album Artist where a single artist is credited consistently. These gaps do not put warnings in the library tree.

Click a warning beside a track or folder to see its results. Open **Tag report…** for the whole library. Expand a track to see what might look wrong in the [Rockbox database browser](https://github.com/Rockbox/rockbox/blob/master/apps/tagnavi.config) and choose **Show in folder** to locate it. The checks are suggestions. A folder containing several releases can legitimately have different album titles.

After editing tags in your preferred editor, use **Check again**. If you added, moved or removed files, choose **Scan** first. A new library scan clears the previous report.

## Organising albums by artist

**Organise…** (File → Organise Albums) reads local tags on demand. Background search indexing can also read local tags after a scan. Back up your library before moving folders.

1. Check the preview. Each proposed path keeps the existing album folder name under an artist folder at the library root. Consistent track credits use **Artist**. Different credits, featured guests and compilations use **Album Artist** when there is a clear shared value. Common disc folders such as `CD 1` and `Disc 2` stay inside the album.
2. Use **Show skipped** for loose tracks, unclear tags, unsafe paths, existing destinations and albums already in place. Unsupported filename punctuation in an artist name becomes a hyphen. RockSync never merges two albums.
3. Select the albums to change and choose **Move in library**. This renames whole folders, including artwork, cue sheets and any other files inside them. Audio and tags stay intact. External playlists or other applications using the old paths may need updating. **Stop** keeps completed moves. Reopen the preview to continue.
4. Select each previously synced player, now or after reconnecting. Choose **Review folder moves** and **Apply to device**. RockSync reads and checks managed copies before moving their folders on the player. Verification can take time on a slow connection. A partial album stays partial. A missing copy is eligible for the usual restore review. A changed file, unknown file or conflicting destination needs attention first.

Saved choices follow the new paths for every profile. Automatic copying waits for pending moves on that player. **Review other files** lets you sync unrelated music in the meantime. After a move, refresh the Rockbox database if you browse by tags.

## Choosing music and stopping a large sync

Expand an artist, album or disc in either pane to reach its songs. A folder checkbox selects the whole branch, including future files. Uncheck a subfolder or song to make an exception. Clicking the parent again replaces all earlier child exceptions, so the parent choice is authoritative. A mixed checkbox means some descendants are selected. The player pane reports actual contents; its checkboxes are reserved for device-only imports.

The library shows **On device** in green for complete folders and **Partially on device** in red for incomplete ones. When a matching managed copy is deselected, it shows **Pending removal** until the reviewed sync completes. This compares the last complete scans by relative path, size and any available hashes, including supported companion files. RockSync checks current contents before replacing, removing or adopting a copy. Device-only items can be marked for import and require a separate review.

Use **Stop after this file** to finish the current item. Wait for the stopped message, then eject the player through your operating system. Reconnect, select the player and choose **Resume sync**. RockSync rebuilds the plan, checks what is already present and asks again about imports and destructive changes. **Cancel** interrupts the current copy and may require recovery. **Copy new selections automatically** is an opt-in setting for each player. A stopped player stays paused across restarts.

## Making room on the player

1. In the library pane, deselect an artist, album, folder or track. A parent choice replaces earlier child exceptions, while a later child choice can still make a deliberate exception.
2. Matching managed copies show **Pending removal**. Choose **Review changes** to inspect the paths, current evidence and total space before anything is changed.
3. Approve the removal operations and choose **Synchronise selected**. RockSync permanently removes only the reviewed device copies after rechecking ownership and current bytes. The library originals and unmanaged/device-only files stay protected.

To copy a removed track back, select it in the library again and approve the resulting addition. Removal and copying use the same library-side selection model, so a large library can be arranged for a smaller player without switching panes.

## Restoring missing music

If you removed music from a registered player, choose **Review changes** and click **Restore all** under **Restore to device**. This selects the missing copies of your chosen library files, including files in collapsed folders. Expand an artist or album to make exceptions. Each type of change has separate selection controls. Check the other groups too, as new additions and any imports you marked may already be selected.

If a managed device file no longer has a library source, Review changes offers two explicit choices: **Remove from device** to make the player match the library, or **Keep on device as unmanaged** to retain the file without blocking later synchronisation. The latter decision is remembered for that player.

Choose **Continue with selected** to check space and approve your choices, then **Synchronise selected** to start copying. You can use **Edit selection** before starting. Unavailable files stay excluded. In the device pane, **Device only** lets you mark or clear all device-only files for import review.

If an interrupted sync has multiple backups, choose **Resolve sync issue** and **Restore all backups** for that particular sync. Confirm the player and file count. RockSync checks each backup and skips conflicting or unverifiable files. **Stop after this file** lets you finish later. Check any skipped files before using **Clean up all**, which can permanently discard backups.

## Run locally

Use Node.js 24.15 or newer in the 24.x series, Python and a native C++ build toolchain for node-gyp. The test, start, package and make commands build the local Node-API adapter for the host platform.

```sh
npm ci
npm run check
npm start
```

Useful commands:

```sh
npm test              # unit and integration tests
npm run typecheck     # strict TypeScript check
npm run lint          # Oxlint and formatting check
npm run package      # package a local development build
npm run make         # build platform makers available on this host
npm run test:e2e:gui # Electron GUI smoke suite with synthetic fixtures
npm run test:e2e:package # test the local ASAR after packaging
python3 scripts/verify-release.py # verify and launch the extracted package after make
npm run checksums -- <package-directory> # SHA-256 checksums for a local package only
```

All automated tests use generated temporary directories. Physical-device support is not claimed, and any device trial requires owner approval, a verified backup and sacrificial media. The UI requires a reviewed plan and explicit approval for writes; unknown, conflicting and destructive operations remain blocked by default.

## Licence and assets

RockSync source is released under GNU GPL version 3 or later. See [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). The visual identity, icon and CSS are original project work; Rockbox names are used only to describe compatibility.

## Documentation

- [Product specification](docs/product-specification.md)
- [Implementation plan](docs/implementation-plan.md)
- [Architecture](docs/architecture.md)
- [Synchronisation contract](docs/sync-contract.md)
- [Transfer engine, benchmarks and validation limits](docs/transfer-engine-rewrite.md)
- [Testing and supported matrix](docs/testing.md)
- [Implementation audit](docs/implementation-audit.md)
- [Physical-device acceptance procedure](docs/physical-device-acceptance.md)
- [Branding and licences](docs/branding-and-licenses.md)
- [Pre-alpha release preparation](docs/release-preparation.md)

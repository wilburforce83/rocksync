# Architecture

RockSync is a modular monolith with a trusted Electron main process and a deliberately narrow preload bridge.

```text
React renderer (UI state only)
        │ typed contextBridge methods/events
Preload (narrow API surface)
        │ validated IPC
Main process ── SQLite repository
        ├── library/device scanners
        ├── optional local tag reader and album folder organiser
        ├── pure domain: selection, compare, capacity, plan
        └── sync executor (M3): path guards, streaming copy, journal/recovery, cancellation
```

The renderer never receives general-purpose filesystem or shell access. It requests a folder through the native dialog, passes validated profile IDs, and renders structured scan/plan results. Main-process handlers validate sender, IDs and schema before invoking domain or filesystem services.

The domain uses relative paths and content evidence, never absolute paths as identity. SQLite stores local profiles, rules, scan generations and verified ownership/baseline records. Device markers are small identity hints inside an explicitly authorised music root, not authoritative manifests.

Persistence uses Electron's bundled Node `node:sqlite` `DatabaseSync` API. The main process owns the transfer session and writing connection. A single worker handles device reads, writes and native exclusive moves. An independent reader can hash library files alongside device comparisons. Each stream uses a 1 MiB buffer. Both readers finish or cancel before the planning lock is released. The main process opens and closes the authorised handles, validates mounted roots and commits verified ownership together with each journal entry. Locks cover both profile and volume. See the [transfer audit](transfer-engine-rewrite.md) for publication and recovery behaviour.

Album organisation has two separate approvals. The main process reads fresh tags for the requested preview and issues single-use preview IDs. A library move records intent before the exclusive directory rename, then updates selections and queues work for each profile with managed copies in one SQLite transaction. An interrupted operation checks the original and destination and compares the inventory before completing a checkpoint. An ambiguous layout needs inspection.

The device review checks the mount, marker and managed hashes before each folder rename. A matching destination can be relinked after interruption. Both paths stay out of normal sync operations until the player checkpoint commits. On macOS exFAT, where exclusive renaming is unavailable, the organiser reserves an empty directory with exclusive creation and verifies its identity before renaming over it. This fallback is restricted to whole directories.

Electron is configured with context isolation, renderer sandboxing, disabled Node integration, local packaged resources and restrictive CSP. No network service or remote UI is required for core operation.

## Library metadata and search

A live scan starts MusicCatalogue. Its asynchronous no-follow reader uses the organiser's bounded tokenizer, skips covers and records available duration without requesting an exhaustive audio decode. Work yields between batches of 128. A new scan or shutdown cancels the old consumer. Schema 4 stores display metadata and version hints by library key (a digest of the selected absolute root) and validated relative path. Missing tags use filename and folder hints. Unreadable files remain searchable by path and are retried. On filesystems with weak timestamps a display hint can be stale. No cached metadata authorises an operation.

TrackIndex builds trigram postings for one live generation. This avoids relying on FTS5 compile options, tokenisers or loadable extensions in packaged Electron. It uses Unicode decomposition, case folding to lower case, mark removal, punctuation folding, intersection by full term checks and stable ranking. Short terms scan the active index. Results are offsets into the paged inventory and expire with the generation. Search accepts ordinary words, quoted phrases and optional title, artist, albumartist, album, genre, year, format and path qualifiers. Memory scales with the number and length of distinct terms.

## Playlist editing

Schema 5 uses a stable playlist ID, library key, name and creation and modification times. Entry position within the list identifies each occurrence. Unmatched labels have no path authority. The main process accepts additions only from its current inventory, preserves existing missing references, rejects stale revisions and saves each edit in one transaction. Approved album relocation revises matching paths in the same transaction as the selection changes. Selecting a different library opens a separate playlist collection. The current product has no whole-library relocation command.

The Playlists workspace requests a playlist-scoped review. The main process enumerates the authorised music directory and validates the mounted volume, marker and path safety. Content comparisons cover assigned tracks and audio required before publication. The Synchronisation workspace includes required audio but leaves catalogue publication in Playlists. NFC and NFD spellings are one logical path across roots, while distinct case or Unicode spellings within one root remain collisions.

Synchronise and Review changes share one targeted comparison. The planner sees every path for collision detection. It may leave a selected, unchanged managed pair alone without supplying a digest. Verify all files bypasses this shortcut and cached hashes. Read counts, timings and optional tag hints are attached only to the preview, outside the immutable plan and approval hash.

View → Playlists opens the two panes. Search and browser sort affect only the library. Explicit order operations change playlist entries. Undo and redo cover the last 20 entry changes in the current editor session. The device column reports inventory presence only. Review still verifies the content.

## Playlist interchange

Use the Playlist menu to import a desktop M3U or M3U8 from the home volume, or choose a connected player's authorised catalogue. The native picker supplies the only input filename. Input is limited to 8 MiB, 100,000 entries and strict UTF-8 including an optional BOM. Comments are ignored. Relative and supported absolute paths are compared as strings with exact inventory keys, with no URL handling, suffix guesses or filesystem probing from a playlist line. Device entries also require matching audio hashes. Unmatched rows keep display labels, never absolute host references. Select a replacement track and one missing entry to relink.

Desktop exports contain absolute paths for this computer. A Rockbox export uses the chosen profile's configured layout and is saved as a local copy. Both create new M3U8 files via Save As on the home volume and refuse overwrites. Use reviewed synchronisation to publish to a device.

## Local auditioning

The player uses the bundled Chromium audio element. LocalMedia issues one random URL at a time for an audio path in the active scan. The custom protocol supports GET, HEAD and single byte ranges on a checked regular file handle. It checks the generation, links, size and version on each request. A new ticket, stop, rescan, library change, window close or shutdown revokes access. The URL contains no path. CSP restricts media to the custom scheme. There is no renderer file API, decoder dependency, browser fetch privilege or CSP bypass. Playback uses an independent queue and never writes tags, changes selection or advances a sync checkpoint.

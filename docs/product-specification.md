# RockSync
## Product and technical specification

**Version:** 0.2 (development brief; RockSync name confirmed)
**Date:** 24 December 2026
**Product name:** RockSync
**Intended GitHub repository:** `rocksync`
**Description:** An independent, offline-first library synchronisation utility for Rockbox devices.
**Target release:** v0.1.0-alpha (development release), followed by v1.0.0 after physical-device validation.

> This is an independent community project, not part of or endorsed by the Rockbox project. The product name has been selected by the owner; repository availability and branding clearance remain to be checked before publication.

---

## 1. Product definition

RockSync provides classic portable music-player synchronisation without a media player, proprietary database, streaming server or third-party account.

The user maintains an existing folder-based music library on a computer or accessible external drive. When a Rockbox-compatible device is connected as a mounted USB mass-storage volume, the application detects it, identifies its saved profile, compares the library with its music directory and proposes the minimum necessary transfers. The user can choose artists, albums or arbitrary folders on either side while seeing the projected free space on the device in real time.

The computer library is authoritative by default. A device may contain music that was obtained or edited elsewhere; transfers from the device into the master library must always be explicitly approved. Selecting and deselecting music on a device must never cause the deletion of the corresponding master files.

The application is file-first, offline by design, lightweight in interaction and visually reminiscent of classic desktop utilities and portable audio hardware. It is not a Rockbox firmware installer or a fork of Rockbox.

### 1.1 Product principles

1. **Protect the library first.** No automatic deletion of master music, no silent incoming files and no silent conflict resolution.
2. **Folder structure is the source of truth.** Do not force reorganising music or rewriting metadata.
3. **Selective replication, not indiscriminate mirroring.** Each portable device has an independent desired subset.
4. **A plan before a write.** Every operation has a reason, direction, affected path and byte impact.
5. **Capacity is a first-class constraint.** Selecting content recalculates projected usage, not simply the number of bytes to transfer.
6. **Portable and offline.** Support ordinary OS-mounted storage across macOS, Linux and Windows without network services.
7. **Respect Rockbox.** Never edit firmware, bootloader, configuration, themes, database binaries or playback state. Only manage music in explicitly authorised directories.
8. **Calm, practical GUI.** Fast keyboard navigation, dense lists, clear hierarchy, plain-language warnings. No media-player chrome or ornamental dashboards.

### 1.2 Intended users and initial use cases

- A Rockbox user with a larger master library than their portable player's capacity.
- A user with multiple players and different content selections.
- A user who has added albums directly to a player and wishes to import them into the master collection.
- A user with an established artist/album folder structure, relying on Rockbox's file browser or tag-based database.
- A user who wants to rotate a curated set of albums but keep playlists and firmware intact.

Initial development targets the owner's SanDisk Sansa Clip Zip and Innioasis Y1 community Rockbox port, without depending on serial numbers, undocumented proprietary interfaces or the assumption that every build exposes the same storage layout. These are validation targets, not a claim of tested compatibility.

### 1.3 Explicitly out of scope for v1

Playback, streaming, downloads, online metadata lookup, tagging or retagging, audio transcoding, ripping, DRM management, account sign-in, cloud storage integration, firmware flashing, bootloader installation, MTP-only devices, raw disk/partition operations, disk formatting, filesystem repair, automatic theme installation, editing or rebuilding Rockbox database binaries, automatic scrobbling, automatic duplicate deletion and background filesystem mirroring without a device profile.

A later release may add playlist export and optional read-only playback-log import, but these must not compromise the core sync guarantees.

---

## 2. Release scope and supported environments

| Area | Initial requirement |
|---|---|
| Desktop platforms | macOS (Apple Silicon and Intel where supported by chosen dependencies), Windows x64, Linux x64; native execution and integration tests on each. Treat additional architectures as later work unless verified. |
| Device connection | A writable, mounted local filesystem exposed by the operating system. No need to access a raw USB endpoint. |
| Storage | Internal player storage and microSD/external storage; each mounted volume has its own profile or is explicitly associated with a device group. Never merge them automatically. |
| Filesystems | FAT32 and exFAT are primary device validation targets; support other mounted filesystems (NTFS, APFS, ext4, etc.) subject to OS write support and tests. No filesystem modification. |
| Library root | One selected library directory in v1; can be a mounted external drive. It must be independently validated and may not overlap the device music root. |
| Audio files | Preserve original bytes; default configurable extension allow-list with FLAC, MP3, OGG, Opus, WAV, M4A, AAC, AIFF, WavPack, APE and MPC candidates. The list is a selection policy, not an assertion that every Rockbox target supports every codec. |
| Sidecar files | Optional copy of album artwork (e.g. cover.jpg, folder.jpg, cover.png) and .cue files within selected folders. Other file types are excluded unless deliberately enabled. Validate any playlist path handling separately. |
| Connectivity | All normal app functionality works offline. No telemetry or remote content. |

The application must not request administrator/root privileges for normal use. If the operating system denies access, report the error and require the user to select a readable/writable location; never escalate automatically.

---

## 3. User experience and flows

### UX-01 First launch and library setup

1. Present a simple empty state: **Choose music library**.
2. Open the OS folder picker. Display the chosen location and whether it is accessible.
3. Scan it read-only in the background; show actual folder, track and byte counts as results arrive.
4. Show an expandable folder tree. Preserve the filesystem hierarchy; optionally collapse common artist/album subtrees but do not infer mandatory metadata semantics.
5. Remember the root in the local app database. If the root becomes unavailable, mark it offline and block all sync writes; never treat an inaccessible or empty scan as deliberate deletion.
6. A change of root requires explicit confirmation and a rescan; do not transplant the old baseline automatically.

### UX-02 Device connection and registration

The app enumerates connected mounted volumes on start and detects changes while open; if a tray mode is implemented, enable it only with the user's opt-in.

Show a device chooser with actual volume name, mount point, available capacity, read/write status and a Rockbox indicator derived from a read-only check for recognizable signs such as a `.rockbox` directory. The indicator is advisory, not proof of identity or a requirement for an external microSD volume.

For an unknown volume, show **Set up device** rather than automatically writing to it:

- Ask the user to select the specific volume and the existing or proposed music directory (default suggestion `Music/`).
- Show the full absolute path and warn if it is the system disk, an unexpected fixed disk or an unsafe path. Exclude system volumes from normal device discovery; manually selected fixed volumes must not be eligible for automatic sync.
- Create a friendly name, e.g. Sansa Clip Zip SD or Innioasis Y1 internal.
- Create a random UUID profile marker in the authorised music directory only after registration approval, e.g. `.rocksync-device.json`. The marker contains schema version and random ID only; it contains no host paths, user identity or library inventory.
- Store a platform-reported volume identifier/UUID where available, mount point as transient state, profile UUID and detected filesystem information locally. Match using the marker and compatible volume identifiers; never match by drive letter or label alone.
- If identifiers conflict, the marker is missing, two copies of one marker are attached, or a previously registered device appears reformatted, disable writes and ask the user to relink/re-register. Do not recreate the marker automatically.
- Existing files can be inspected immediately, but are unmanaged until they match an approved desired selection and are verified and explicitly adopted.

The app must not run any file or executable discovered on the device. It must not create a profile or write to an unrecognised volume automatically.

### UX-03 Main workflow

The main window is a desktop workbench, not a dashboard.

~~~text
┌─────────────────────────────────────────────────────────────────────────┐
│ RockSync             [Library: ~/Music]  [Device: Y1 ▾] [Scan] [Settings] │
├──────────────────────────────────┬──────────────────────────────────────┤
│ MASTER LIBRARY                   │ DEVICE: Y1 INTERNAL                  │
│ Search folders…      Size        │ Search folders…              Status   │
│ ▸ [✓] DJ Shadow      2.4 GiB     │ ▸ DJ Shadow                 Synced    │
│ ▾ [−] Boards of Canada           │ ▸ Boards of Canada          Partial   │
│     [✓] Music Has the Right…     │ ▸ Nujabes                  Device only│
│     [ ] Geogaddi                  │                                      │
│ ▸ [ ] Pink Floyd                  │                                      │
├──────────────────────────────────┴──────────────────────────────────────┤
│ Device storage  [Other | Existing | New | Free]  96.5 of 119.2 GiB       │
│ + 8.2 GiB  − 1.1 GiB  Incoming: 1.4 GiB  Reserved: 0.6 GiB               │
│ [Review changes (24)]                                      [Synchronise] │
└─────────────────────────────────────────────────────────────────────────┘
~~~

Example only: all displayed data must be derived from actual scans and a current plan, never baked into production UI.

Left pane: the master library tree, tri-state checkboxes, logical size, selected size and state. Right pane: the physical device tree with clear status and controls only for incoming device-only imports. Both views support search, sorting, expanding/collapsing and keyboard navigation. Use virtualised rows or incremental rendering for large libraries.

The master tree selection means **desired on this device**. The right tree is the **actual device contents**, not a second copy of the selection. The user may select device-only files to import. Deselecting a managed item in the master tree creates removal intent for the next reviewed sync; the device pane never authors removal intent. Keep outbound selection, incoming approval and removal intent visually and logically distinct.

A per-profile persistent selection is a folder include/exclude rule set. Selecting or deselecting a parent replaces all descendant rules, so the parent selection overrides earlier child choices and applies to future child music. A child may then be selected or deselected as an explicit exception. For v1, file-level overrides are allowed within selected folders; the UI must distinguish inherited state from explicit overrides. No repeated copies of the same physical target path.

When disconnected, show the last scan and saved selections labelled with their timestamp. The user may edit the desired selection and see an estimate from the last known capacity, but cannot execute a write until a fresh device scan succeeds.

### UX-04 Review, import and conflict resolution

A review window lists all planned operations grouped by type: Add to device, Update device, Remove from device, Import to library, Conflicts, Skipped and Unchanged (collapsed by default).

Each entry shows relative path, direction, reason, size/space impact and whether it is selected for execution. Folder-level roll-ups expand to individual files. The user may exclude individual proposed actions. The plan shows both directions separately; incoming imports cannot be selected by default, cannot inherit approval from past sessions and cannot be bundled into silently accepted auto-sync.

Incoming files are copied, never moved. If the same relative path is clear, preserve it under the master library after the user approves. For collisions, default to **Skip** or **Keep both**, with a reviewed destination under a clearly labelled `Incoming/<device-name>/` subtree. Any optional replacement of an existing master file would need a separate explicit confirmation, backup and verification; master replacement is excluded from the v1 execution engine. Manual relinking or merging can be performed outside the app.

A confirmed plan must be immutable and bound to the exact profile, root, volume identity, scan generation and operation preconditions. Changes after review invalidate the affected plan and require rescan/review.

### UX-05 Sync execution

A progress panel shows current operation, exact file count, transferred bytes, verified bytes, remaining work, errors and cancellation. Estimated time is optional and only shown when based on measured transfer rates. A cancellation button stops starting new work, closes file handles safely and leaves a recoverable operation journal. Never say a sync is complete until the operation's verification and required state commit have succeeded.

After successful sync, offer **Show device folder**, **Review result** and **Safely eject** only if a tested OS adapter supports a real safe eject action. Otherwise instruct the user to use the operating system's eject function. Never claim a volume has been safely removed without confirmation.

**Synchronise** and **Review changes** use current inventories and verified ownership to leave unchanged managed selections alone. A quick check can miss an edit that preserves the recorded file details. Compare changed or uncertain pairs by content and require explicit review of removals, updates, imports, adoptions and conflicts. Verify every copy and check current contents before removal, replacement or adoption. An empty plan or a single conflict must not trigger a second whole-library comparison. Assigned playlists can require audio additions. Playlist catalogue publication remains in the Playlists workspace.

**Verify all files** reads every supported file in both authorised music roots with SHA-256, bypassing cached hashes. Show elapsed time, files and bytes hashed, and the effective read rate for each side. Verification alone never changes music. A detected mismatch remains flagged for subsequent quick checks until verified or resolved. Tag matches are advisory only.

After transfer, remind the user that the Rockbox library database may need refreshing using the target's documented Database update procedure if they browse by tags. Do not mutate Rockbox's database, force a rebuild or assume identical menu labels on every firmware build.

### UX-06 Automatic sync

Default: detect device, rescan, show differences, await review. An explicit per-device opt-in enables automatic execution of **safe outbound additions only**, i.e. copies to verified vacant paths within the authorised music root. All of the following must still be true: registered and unambiguous device, valid library root, fresh complete scans, capacity and peak space safe, no relevant conflict, no stale preconditions, no unknown path collision.

No automatic imports, removals, overwrites, adoption, conflict resolution or master modifications. Show a review for these even when auto-sync is enabled. An optional future advanced mode for narrowly defined managed-file updates is not part of v1. Auto-sync must be easily paused globally and by device; no hidden auto-sync at startup before a user enables it.

---

## 4. Functional requirements and acceptance criteria

Priority: **P0** mandatory before an alpha can operate on a real device; **P1** mandatory for v1; **P2** later enhancement.

| ID | Priority | Requirement | Acceptance criterion |
|---|---|---|---|
| LIB-01 | P0 | Select and index a master library root | Tree lists valid files/folders, logical byte totals, scan progress; no source changes. |
| LIB-02 | P0 | Inaccessible library handling | Disconnect library drive, corrupt scan or deny access; operations remain blocked, not inferred as deletions. |
| DEV-01 | P0 | Enumerate mounted volumes and identify eligible storage | Detection works on each supported OS; system volumes excluded; no raw disk access. |
| DEV-02 | P0 | Register explicitly approved volume/music root | Unique marker created only inside that root; profile stored locally; no writes elsewhere. |
| DEV-03 | P0 | Rescan on connect, disconnect or remount | Drive letter/mount change does not misidentify device; ambiguous identity blocks all writes. |
| DEV-04 | P1 | Multiple named profiles | Independently retain selections and current/last-scan space figures across restarts. |
| DEV-05 | P1 | Internal/microSD independent volumes | Can select different subsets without corruption, ambiguous cross-volume movement or implicit spanning. |
| SEL-01 | P0 | Hierarchical folder selection | Parent/child tri-state include/exclude rules, persistent per device; selected new child discovered on scan. |
| SEL-02 | P1 | File-level overrides and bulk selection | Works predictably for mixed selection and preserves explicit exclusions. |
| SEL-03 | P1 | Search, sort and status filter | Never changes selection just because a row is hidden; selected totals remain accurate. |
| CMP-01 | P0 | Compare by relative path and content evidence | Correctly distinguishes equal, master-only, device-only, modified, conflict and unmanaged. |
| CMP-02 | P0 | Three-way comparison | Uses last verified baseline, never assumes device-only change/deletion is a master change. |
| CMP-03 | P1 | Detect potential renamed/moved files | Offer verified match as informational/explicit adoption; v1 may safely copy instead of optimising. Never infer deletes purely from fuzzy matching. |
| CAP-01 | P0 | Live capacity calculation | Recalculate on every selection/operation toggle, using actual volume free/total bytes. |
| CAP-02 | P0 | Block over-capacity plan | Includes allocation estimates, reserve, temporary/backup peak space and unrelated storage; unknown capacity blocks writes. |
| CAP-03 | P0 | Recheck before each write | External space change or disk-full error halts safely and retains verified state. |
| PLAN-01 | P0 | Preview exact operation list | Explain direction, reasons and byte impacts; no writes during scan or preview (except separately approved profile registration). |
| PLAN-02 | P0 | Protect source and device paths | Block traversal, links, conflicts, overlapping roots, hidden/protected paths and unsafe names. |
| PLAN-03 | P0 | Invalidate stale plans | Changed file, identity, capacity or scan generation triggers replan. |
| SYNC-01 | P0 | Incremental outbound copy | Identical second sync transfers zero music bytes; only changes are copied. |
| SYNC-02 | P0 | Verified, recoverable copy | Temp file, streaming SHA-256, verification, commit and journal; failed byte comparison never marks success. |
| SYNC-03 | P0 | Managed device removals | Always explicitly approved with paths/bytes; never delete master; unmanaged/protected files excluded. |
| SYNC-04 | P0 | Safe update | Explicit review; never overwrite unknown/externally modified target. Retain verified rollback copy before replacing existing managed content. |
| SYNC-05 | P0 | Device-only import | Always explicit approval; copy into approved master destination; no source removal or overwrite. |
| SYNC-06 | P0 | Cancel/recover after I/O error/unplug | Never continue on another mounted volume; journal recovers only known app-owned partial files; no false success. |
| SYNC-07 | P1 | Auto-sync safe additions | Per-device opt-in triggers only allowed outbound additions after fresh comparison; never inbound or destructive operations. |
| LOG-01 | P0 | Local audit trail | Every operation records result, reason and count; sensitive paths stay local; export is opt-in and redacted by default. |
| RB-01 | P0 | Rockbox protection | `.rockbox` and OS/system data retained byte-for-byte in fixture tests; no firmware writes. |
| RB-02 | P1 | User guidance for database refresh | Clearly state sync moves files, not a Rockbox database; show target-appropriate manual instructions when known. |
| UI-01 | P1 | Desktop utility layout, light/dark themes | Original design, accessible states, keyboard support, no placeholder interactions. |
| CI-01 | P0 | Test on all three OS families | Cross-platform CI unit/integration tests; report actual packaging/physical-device results separately. |
| REL-01 | P1 | Reproducible source and distributables | Public repository, license, documentation, build scripts, release hashes and signing status. |
| EXT-01 | P2 | Rockbox-compatible playlist generation | Separate scoped playlist output under authorised music root; actual target/path testing and explicit preview. |
| EXT-02 | P2 | Read-only Rockbox playback log import | Optional and explicitly approved; no change to firmware or scrobble state. |

---

## 5. Synchronisation contract (normative)

### 5.1 Terminology

- **L**: current master-library evidence for a relative path.
- **D**: current device evidence at the matching relative path.
- **B**: last successfully verified shared baseline for that profile and path, if any.
- **Selected**: desired on device according to the persistent rules.
- **Managed**: app copied or explicitly adopted the target in a completed verified operation. Mere presence is insufficient.
- **Unmanaged**: any target file not in the verified management manifest.
- **Unknown**: incomplete scan, uncertain identity, invalid path, unreadable file or insufficient evidence.

The sync engine is a pure planner plus a separate, privileged executor. It must never destroy data based on a guessed classification.

### 5.2 Behaviour matrix

| Current evidence / selection | Default proposed action | Execution authorisation |
|---|---|---|
| L exists, D absent, selected, vacant safe path | Add to device | Manual plan approval or safe-add auto-sync opt-in |
| L and D verified identical, selected, already managed | No transfer | None |
| L and D verified identical, selected, unmanaged | Offer adopt (no write to music bytes) | Explicit adoption; may be batched |
| L changed from B, D still equals B, selected | Update device | Explicit approval; verified backup of old target |
| D changed from B, L still equals B | Conflict / offer import as new file | Explicit review; never overwrite the master in v1 |
| L and D changed independently from B | Conflict | No automatic action; choose skip, import as new file or explicitly restore device from L with backup |
| L and D exist but differ and no B | Unmanaged collision | No automatic action; review and keep both or skip; explicit restore only if user confirms target ownership and backup |
| D exists, L absent, no B | Device-only | Offer import or leave untouched; never automatically remove or import |
| D exists, L absent, B exists | Library file missing | Show a resolution choice: explicitly remove the verified managed copy to match the library, or retain it as an unmanaged device file; never infer deletion |
| L exists, D absent, B exists, selected | Missing device copy | Show proposed restore; confirmed manual action unless safe vacancy rules and explicit profile policy allow restoration |
| D exists, not selected by the library tree, previously managed, still matches B | Propose device-only removal | Separate explicit approval in the normal sync review |
| D exists, not selected, unmanaged or changed | Retain / review | No automatic deletion; explicit removal only allowed for a managed, verified unchanged file in v1 |
| L only, not selected | No action | None |
| Any uncertain evidence, incomplete root, invalid path, ambiguous device or insufficient capacity | Block affected plan (or entire plan for identity/root/capacity failure) | No automatic action |

An incoming import does not silently become part of the outbound selection. Update the library index and allow the user to include it explicitly or by its existing inherited selection rule on the next scan.

Master deletion is not a supported operation. A directory removed from the master library is not a signal to delete its device counterpart; this prevents loss when a library disk goes offline or is temporarily reorganised.

### 5.3 Comparison, hashing and manifests

1. Use normalised relative paths within explicitly bound roots. Retain real display spelling; do not lowercase actual filenames or alter bytes.
2. Use the normalised relative path and byte size as the default fast inventory reference. Modified time, change time and file identity remain useful hints but do not make the routine review authoritative. A same-size edit may therefore be missed until Verify all files or an operation-specific check. Never use this shortcut as authority for destructive actions. FAT-family timestamp granularity, time shifts, same-size changes, case and Unicode normalisation differences must be considered.
3. Compute SHA-256 for candidate content comparisons, every copied file and any file that will be overwritten, removed or adopted. Cache hashes keyed to stable evidence and invalidate on size/time/identity change. A cached result must not authorise a destructive action without revalidating current content.
4. Compare content independently of absolute host paths. Treat canonically equivalent NFC/NFD spellings across the library and device as one logical path while retaining each root's real display spelling for I/O. Conservative case and Unicode comparison still detects distinct spellings within one root; do not silently merge or rename those files. Flag genuine collisions for review.
5. Keep the verified baseline and ownership records in local SQLite. Store only relative paths, fingerprints, profile ID and operation history needed to reconcile. Do not make the device marker an authoritative full manifest.
6. A scan has a generation ID and completeness status. Failed/incomplete subtree enumeration is not evidence that files are absent. Use fresh evidence to recheck every approved operation before commit; execution need not re-hash unrelated files after review. A scan that detects a missing or replaced root blocks execution.
7. Treat unrecognised or legacy content conservatively; never delete files based on extension or path alone.

### 5.4 Copy/commit/recovery sequence

For each planned copy:

1. Revalidate mounted volume/profile marker, canonical roots, source fingerprint, destination vacancy or verified expected content, authorised path and current free space.
2. Resolve path components without following symlinks, reparse points, junctions or special files. Reject traversal, absolute paths in relative records, mount changes, unsafe filesystem names and collisions. Recheck containment immediately before creating, renaming or deleting a file. A lexical prefix check alone is insufficient.
3. Record a journal entry and create a uniquely named app-owned temporary file on the destination filesystem with exclusive creation; never overwrite an arbitrary temporary file. Stream source bytes in bounded chunks while hashing. Use bounded I/O concurrency (default one copy per device).
4. Flush and close the temporary file, verify its full size and SHA-256 by reading it back. Recheck that the source did not change during transfer and that the destination precondition still holds.
5. For an update, preserve the old managed target with a verified same-volume or host rollback copy before replacing it. Include rollback and temporary peak storage in the capacity plan. For a pure addition, use a platform-appropriate no-clobber commit strategy; a plain rename that can overwrite is not acceptable. Do not claim atomicity or power-loss durability across all filesystems.
6. Commit the verified file with safe rename/create semantics supported by the platform. Record commit state before and after; only update ownership/baseline when the committed result is verified. Preserve original content bytes and modification timestamps where supported; timestamps failing to preserve do not justify an unverified overwrite.
7. For approved removal, revalidate managed ownership, content, path and device identity. Delete only the exact file; prune only known empty directories created/managed by the app, not foreign folders. Keep an audit record. Offer a backup/restore option for removals where implementation is feasible; default to no removal unless explicitly confirmed. Never run recursive delete on the root.
8. On interruption, mark pending/incomplete. On reconnect, inspect journal, profile identity and app-owned temporary paths. Recover, roll back or offer a reviewed cleanup only for verified app-owned files. Never sweep unknown temp or backup files. If the result is ambiguous, stop and show recovery options.

No operation may continue if the device detaches or if another volume is mounted at the previous path. File handles, mounted-volume identity and marker must be checked repeatedly. No write operations on raw block devices.

#### 5.4.1 Single-write amendment

Where exclusive rename is supported, publish the verified stage without a second write. On local FAT-family storage lacking that capability, steps 3–6 also permit a manual outbound addition to a vacant authorised path to use the final file as its uncommitted copy. Journal intent first, open exclusively, record identity, stream and hash, flush, read back fully, verify the source, destination and device, then commit ownership and the journal together. A crash may leave an incomplete visible song. Preserve ambiguous files for review. This exception excludes automatic additions, imports, replacements, restores and backups.

An intentional stop finishes the current operation and leaves the profile paused. Resumption uses a new plan. An interruption during an operation still requires recovery.

### 5.5 Protected paths and file policy

The destination is a user-chosen music directory, not the volume root. For v1, refuse to use the volume root as a writable music root; support existing root-level libraries only by read-only discovery and explicit relocation outside the application. Prefer `Music/` for new setups. Protect any path component named `.rockbox` (case-insensitive for safety), even inside an incorrectly chosen hierarchy.

Always exclude system/hidden paths, including `.rockbox`, `.Trashes`, `.Spotlight-V100`, `.fseventsd`, `.DS_Store`, `._*`, `$RECYCLE.BIN`, `System Volume Information`, `.git`, the app marker and app-owned temporary/recovery data from music selection. This list is illustrative, not a substitute for an explicit allowed root and file allow-list. Do not open, write, rename, remove or reconfigure boot files, themes, fonts, plugins, configuration or Rockbox database files; read-only existence checks for identification are allowed. The application does not need permissions beyond its selected library and device music directories and local application data.

Reject symlink/link traversal and special files. On Windows explicitly detect reparse points and NTFS alternate stream syntax; on POSIX verify canonical containment. On case-insensitive targets detect case collisions, Unicode equivalence, reserved file names, trailing dots/spaces and path length constraints. Report unsupported paths before sync; never silently transliterate or change user file names.

---

## 6. Capacity and selection model

The user's key experience is a live projected device occupancy, including existing non-music storage.

### 6.1 Accounting

Read actual filesystem capacity and user-available free space for the mounted volume, not the advertised product capacity. Use integer bytes (prefer bigint) for arithmetic; serialise across IPC/database without precision loss. Present GiB consistently (1 GiB = 1,073,741,824 bytes) and allow GB (1 GB = 1,000,000,000 bytes) as a display preference. Label any estimates.

For a mounted volume:

- **C** = reported volume capacity (bytes).
- **F₀** = current user-available free bytes.
- **A** = estimated allocated bytes for new files and replacement files in the selected plan.
- **R** = estimated bytes genuinely released by approved removal/replacement of existing files.
- **H** = safety reserve, default max(256 MiB, 0.5% of C), user-configurable within sensible bounds.
- **T** = temporary and rollback overhead determined by the actual operation sequence.

Projected free = F₀ − A + R.

Projected occupied/unavailable = C − projected free. Use caution where the filesystem reports reserved blocks or quota; the occupied/unavailable label is more accurate than claiming that all such space is music. When measured allocation is unavailable, use conservative per-file rounding to the known allocation unit, otherwise label allocation as estimated and apply safety reserve. Do not subtract a file's full logical size as reclaimed space if the allocation or actual reclamation is uncertain. Incoming copies to the master count separately and require its available free space.

Example (illustrative): F₀ = 20 GiB, A = 14 GiB, R = 4 GiB. Projected free = 10 GiB. With H = 0.6 GiB the end-state budget passes, but the plan is invalid if temporary/rollback peak usage would breach the reserve. A 12 GiB transient write with only 8 GiB safely available still fails even if the end-state fits.

### 6.2 Planner and constraints

- Use the actual current occupied/unavailable bytes as baseline, including Rockbox and unmanaged content.
- Show breakdown for existing retained music, unmanaged/system/other storage, planned additions, confirmed removals and projected free. Only show measured classifications as exact; use estimated classifications when scans cannot account for all bytes.
- Simulate each scheduled operation's peak storage, including temporary copy and rollback media. Do not count space reclaimed by unapproved actions. An approved removal can release budget only when the removal succeeds and fresh free-space measurement confirms the gain. An update cannot assume old bytes are available until replacement/backup sequence actually permits it.
- Check master-side capacity separately for approved imports and host-side backups. Refuse to plan if capacity is unknown, stale or would drop below reserve. Check actual free space before every write and stop on disk full.
- Show projected free/used and transfer bytes separately. Display over-capacity visibly, disable sync and identify how much space must be freed.
- Incrementally aggregate per-folder totals across large trees. Selection changes must update the capacity result without rescanning the entire library. There must be no double-counting when both a parent and its child are selected.

---

## 7. Application data and architecture

### 7.1 Selected stack

| Layer | Technology | Rationale |
|---|---|---|
| Desktop shell | Electron (current supported release) | Consistent cross-platform rendering and familiar Node/TypeScript tooling. |
| Renderer | React + TypeScript + Vite | Accessible, testable view components. |
| Styles | Authored CSS, CSS custom properties, CSS Modules where useful | Distinct visual identity, concise semantic styles; no template aesthetic. |
| Sync engine | TypeScript pure domain functions + Node worker/utility process executor | Testable planner, nonblocking I/O and safety boundary. |
| Device abstraction | `drivelist` where compatible plus small platform adapters; poll while active as MVP with debouncing; later event integrations | Cross-platform mounted volume discovery. Native add-ons must package and test on each target. |
| Filesystem | Node asynchronous filesystem APIs, streaming hash, filesystem space stats/OS adapter | Avoid raw device APIs; explicit error handling. |
| Database | Local SQLite with schema migrations, transaction support, one writer; use a maintained compatible driver selected at scaffold time | Persistent rules, verified manifests and journal. Validate native dependency licences and packaging. |
| Validation | TypeScript strict mode, runtime schema validation for IPC and persisted data | Prevent untrusted renderer/device data from becoming arbitrary filesystem operations. |
| Tests | Vitest; Playwright Electron tests or a verified comparable harness; fixture-based integration tests | Regression coverage and GUI smoke tests. |
| Packaging | Electron Forge, official build lifecycle | Native builds and installers through a single consistent pipeline. |

Electron is recommended for the first version rather than Tauri because development speed and consistent rendering matter more than installer size. Tauri remains a possible later migration; keep domain logic independent from UI and device adapters. Avoid using Electron to host a remote website. Use current stable, supported versions and pin them in lockfiles; do not hardcode guessed version numbers.

### 7.2 Repository structure

~~~text
/
├── AGENTS.md
├── README.md
├── LICENSE
├── THIRD_PARTY_NOTICES.md
├── CONTRIBUTING.md
├── CODE_OF_CONDUCT.md
├── SECURITY.md
├── CHANGELOG.md
├── package.json
├── package-lock.json
├── forge.config.ts
├── docs/
│   ├── product-specification.md
│   ├── architecture.md
│   ├── sync-contract.md
│   ├── supported-devices.md
│   ├── testing.md
│   └── branding-and-licenses.md
├── src/
│   ├── main/                 # lifecycle, trusted APIs and IPC
│   ├── preload/              # narrow contextBridge methods
│   ├── domain/               # pure select, compare, plan, capacity functions
│   ├── devices/              # interface + per-OS volume adapters
│   ├── filesystem/           # path guard, scan, fingerprints, copy/verify
│   ├── sync/                 # execution, journal, recovery, cancellation
│   ├── db/                   # schema, migrations, repositories
│   ├── shared/               # typed contracts, validation
│   └── renderer/
│       ├── components/
│       ├── views/
│       ├── hooks/
│       └── styles/           # tokens, base, layout, component styles
├── assets/                   # original icon and documented licensed assets
├── tests/
│   ├── fixtures/             # generated synthetic byte files only
│   ├── unit/
│   ├── integration/
│   └── e2e/
└── .github/
    ├── workflows/
    └── ISSUE_TEMPLATE/
~~~

Use a straightforward modular monolith, not microservices. One renderer communicates with a trusted main process which owns authorisation and dispatches long operations to a worker/utility process. Expose methods narrowly; never expose arbitrary paths, shell commands or general-purpose filesystem read/write functions to the renderer.

### 7.3 Suggested persistent records

- `library`: id, selected root, identity/evidence, last scan generation and completeness.
- `device_profile`: UUID, label, marker ID, optional volume identifiers, authorised relative device music path, capacity policy, autosync enabled flag, last scan summary.
- `selection_rule`: profile ID, normalised relative path, include/exclude state, scope (file/folder).
- `scan_entry`: root/profile, relative path, type, logical bytes, mtime, normalised collision key, optional hash, scan generation, evidence status.
- `managed_entry`: device profile, relative path, last verified source/target fingerprints, ownership, last verified operation.
- `plan`: id, immutable scope and scan generation, capacity snapshot, proposed operation contracts and approvals; persisted only as required for recovery.
- `job` and `job_operation`: state, approved plan id, operation id, expected preconditions, progress/result, journal/recovery details and timestamps.
- `settings`: UI/theme, permitted file types, reserve, local logging and privacy settings.
- `schema_version`: migration state.

Represent path keys using a documented portability model. Keep device labels as untrusted display text; use UUIDs for internal IDs and safe directory names. Never store credentials or user music in the repository. Database must reside in the OS application data directory, not the library or Rockbox directory. Backup or migrate the local database before destructive schema changes.

### 7.4 IPC and security

Require context isolation, renderer sandboxing, disabled Node integration and web security enabled; use a restrictive Content Security Policy and packaged local UI resources. No network runtime requirement or remote code. Validate sender and structured arguments at every IPC endpoint.

Suggested methods: `chooseLibrary()`, `listDevices()`, `registerDevice(selectionToken)`, `scan(profileId)`, `getTree(profileId, page)`, `setSelection(profileId, rules)`, `buildPlan(profileId)`, `reviewPlan(planId, decisions)`, `executePlan(approvedPlanId)`, `cancelJob(jobId)`, `getRecovery(profileId)`, `exportLog(jobId, redaction)`. Push typed progress updates. Tokens/IDs refer only to validated local records; renderer input may not directly authorise arbitrary writes.

Protect against malicious music filename markup, invalid device marker JSON, path injection, symlink/junction attacks and time-of-check/time-of-use races. Escape display via normal React text nodes; never interpret file names or metadata as HTML. No shell concatenation. If launching an OS helper, use fixed executable and validated arguments, not arbitrary strings. Lock each profile/volume against concurrent execution; do not allow auto-sync to overlap a manual job. Keep logs local; redact paths and filenames from default exported diagnostics, and require opt-in for full details.

---

## 8. Visual identity and CSS design requirements

### 8.1 Direction

Design a serious Rockbox-inspired utility: think a late-2000s desktop file manager adapted for modern displays, portable player hardware and a compact, low-distraction interface. The early Rockbox logo is associated with yellow, black and cool light tones, but the application must use its own independent identity. Do not trace or copy the Rockbox logo, Rockbox Utility screens, an existing Rockbox theme, or proprietary iPod/Winamp interfaces.

**Brand:** RockSync. Use an original small line/filled app icon representing two storage blocks and a transfer arrow, with the project title in ordinary type. No imitation logo, wordmark, branded glyph, mascot, device artwork or screenshots embedded without permission.

### 8.2 Design tokens (original palette, proposed)

These are original starting values, not claimed official Rockbox colours. Adjust for contrast and legibility during review.

| Token | Light theme | Dark theme |
|---|---|---|
| App background | #E9E9E3 | #1C1E21 |
| Surface | #F5F5EF | #272A2E |
| Raised toolbar | #DDDFD8 | #30343A |
| Text | #1B2025 | #F1F1EA |
| Muted text | #555D63 | #B8C0C5 |
| Border / divider | #A7AFB2 | #505860 |
| Primary accent | #B88712 | #E7BD47 |
| Accent text | #1B2025 | #1B2025 |
| Selection fill | #E2D6AE | #534722 |
| Cool secondary | #56788A | #94B2C4 |
| Success | #29684A | #83C69A |
| Warning | #865500 | #F0C26F |
| Error | #A32D29 | #F09792 |

Use colour as a secondary signal; pair with a status word/icon and an accessible name. Aim for WCAG 2.2 AA contrast on ordinary UI text and interactive states (test measured combinations; do not assume this palette passes automatically). Primary actions should use an appropriately contrasting fill and text; light theme may require a darker accent surface than the decorative accent. Follow OS light/dark preference by default with explicit override. A high-contrast option is welcome.

### 8.3 Typography, rhythm and controls

- Use native system UI fonts: `system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`. Choose stable fallbacks on Linux; avoid web font downloads and trendy display fonts.
- Use a native system monospace stack for byte values, paths where needed and logs; never convert the whole interface into a terminal.
- Base text 13–14 CSS px, section labels 12–13 px, window title 15–17 px, with system zoom and readable settings. Compact rows around 28–34 px dependent on accessibility preference. Test 100%/125%/150%/200% scaling and high DPI.
- Use restrained 4/8/12/16 px spacing, thin rectangular borders and dividers, mostly squared corners (0–4 px). Use flat surfaces, a single clear focus outline, unobtrusive hover and selection indicators. Avoid decorative drop shadows and animations.
- Toolbar across top; two resizable panes; tree indentation; narrow column headers; functional status line; capacity strip and review at bottom. Minimum practical viewport 900×600 CSS px (test), support resizing and a single-column fallback only when necessary. Allow window zoom and remember splitter position.
- Keyboard: conventional Tab/Shift-Tab focus; arrow keys navigate tree; Space selects; Enter expands/activates as appropriate; Cmd/Ctrl+F searches; Esc cancels dismissible dialogs. Proper treegrid or equivalent accessible semantics, partial selection announcement, visible focus, labels for every checkbox.
- Native OS folder picker, menus and dialogues where useful; icons from a properly licensed small icon library or original artwork. Always show text labels for core actions. No ornamental art.

### 8.4 Explicit anti-template / anti-AI CSS rules

- No Tailwind utility-class soup, shadcn default kit, generic SaaS dashboard template, CSS-in-JS style scattering or ubiquitous component library defaults. A focused accessibility primitive library is acceptable if its styling is genuinely bespoke and its licence is reviewed.
- No rounded-card grids for ordinary content, gradient backgrounds, glassmorphism, floating pill navigation, giant hero text, decorative badges, excessive whitespace, fake progress, filler captions or generic purple-blue accents.
- No imported Inter/Poppins/Manrope/Space Grotesk merely as a stock AI aesthetic. Do not depend on Google Fonts/CDNs.
- Use CSS custom properties defined in `tokens.css`; common base/reset in `base.css`; named layout rules in `layout.css`; component CSS or CSS Modules with meaningful selectors such as `.workspace`, `.folderTree`, `.deviceToolbar`, `.capacityMeter`, `.syncPlan` and `.statusLine`. Avoid generated-class noise, `!important` escalation, deeply nested selector chains and duplicate magic values.
- Design for actual data density and desktop mouse/keyboard workflows. No decorative numbering, explanatory copy that repeats adjacent labels or inactive controls. Every button must perform its stated job, be disabled with reason, or be omitted.
- Include reviewed light and dark screenshots taken from synthetic fixtures. Evaluate at minimum, standard and high-DPI window sizes. Fix clipping, misaligned columns, tiny type, inaccessible controls and accidental horizontal overflow before presenting the GUI as complete.

---

## 9. Licensing, branding and public repository

### 9.1 Code licence recommendation

**Proposed: GNU General Public License v3.0 or later (`GPL-3.0-or-later`).**

This is a policy choice for the independent application, not a licence automatically inherited from Rockbox. It is a copyleft licence that requires corresponding source availability for covered distributed binaries/modifications under its terms. GPLv3 is suitable for a community utility and can accommodate Apache-2.0 components under the compatibility position documented by the Apache Software Foundation [S5]. Use the full unmodified GPLv3 text from a verified upstream source, include an explicit “or any later version” notice, and set package metadata and source headers consistently to the SPDX identifier [S6]. Do not paste a shortened licence summary in place of the actual licence.

Rockbox itself has largely GPL-2.0-or-later code, with some historical GPL-2.0-only components [S1–S3]. This project will not import Rockbox source or link against Rockbox firmware code. In particular, do not bring GPLv2-only code into a GPLv3 project. The implementation should use the ordinary mounted-filesystem interface and original code, so there is no need to inherit the firmware's licence. If a future contributor proposes borrowing code, verify its specific licence, provenance, compatibility and notices before acceptance.

Alternatives: choose GPL-2.0-or-later if aligning closely with Rockbox licensing is a project goal and dependency compatibility is verified; choose MIT/Apache-2.0 only if you deliberately prefer a permissive model that allows proprietary downstream versions. Confirm the owner's choice before first external release. Do not change the licence casually after contributors have submitted work.

### 9.2 Rockbox name, palette and asset policy

Rockbox's software licence is not blanket permission to reuse all logos, trademarks, screenshots, fonts or third-party theme assets. Public Rockbox theme collections explicitly direct users to theme-specific credit and licence information [S4]. No definitive project-wide logo/trademark permission was established during this brief's research.

- Use **RockSync** as the selected independent product name with the subtitle **Library sync for Rockbox devices**. The intended repository slug is `rocksync`; verify availability under the chosen account and check for project/name conflicts. This is not trademark clearance.
- On README and About, state: “RockSync is an independent project for users of Rockbox-compatible devices. It is not affiliated with or endorsed by the Rockbox project.” Link to the real Rockbox website/repository.
- Use Rockbox's name only to accurately describe compatibility and intended purpose. UK Trade Marks Act 1994 s.11 includes a qualified reference/intended-purpose provision subject to honest practices [S7]; it does not guarantee clearance in the UK or everywhere else. Do not use branding that implies origin, affiliation or approval.
- Use the original palette in section 8 as a design inspiration, not a copied official visual identity. Do not use identical Rockbox logo/wordmark, copied skin files, bitmap fonts, theme graphics, app icons, screenshots or third-party music art in the distributed product. A colour combination itself can form part of a protected brand; avoid confusing resemblance.
- If official artwork is desired later, obtain identifiable rights-holder permission or verify the exact asset's applicable licence and any trademark conditions. Record asset URL, author, licence, version/hash, permission and attribution in an asset manifest and `THIRD_PARTY_NOTICES.md`. If the licence is absent, ambiguous or incompatible, do not bundle it.
- Use legal original icons or a small licensed icon set. Maintain accurate attribution for build/runtime dependencies, fonts, icons and any distributed third-party content. Do not use album covers or music files as test assets. Make the visual identity replaceable.
- Carry out a name search before a public release (including GitHub and relevant trademark databases), and seek permission or choose a different name if an existing right or confusing affiliation is indicated. This document is project guidance, not a legal clearance opinion.

### 9.3 GitHub creation and governance

Create a **new public repository** in the user's authorised personal GitHub account, intended slug `rocksync`. Do not use or publish into their employer's organisation or existing repositories. Confirm the authenticated owner and exact slug before the repository is created; if unavailable or the account is ambiguous, stop to ask. The owner has requested a public repo, but that does not authorise publication of personal/work files, library listings or credentials.

Use a fresh local project directory. Inspect existing Git status/remotes before initialisation; do not overwrite or repurpose existing work. Initialise `main`, generate the full licence and documentation, pin dependencies, test the first safe read-only/scaffold milestone, inspect all staged content and secret-scan before push. Commit only project source, documentation and synthetic fixtures.

Suggested GitHub CLI workflow, after verifying the account, safe directory, correct scope and licence:

~~~sh
gh auth status
gh api user --jq .login
git init -b main
# Create project files, licence, tests and .gitignore; inspect and test first.
git status --short
git diff --cached --check
# Stage only reviewed project files, then commit.
git add <reviewed-project-paths>
git commit -m "Initial project specification and safe sync scaffold"
gh repo create "<confirmed-owner>/rocksync" \
  --public --source=. --remote=origin --push \
  --description "Independent library synchronisation utility for Rockbox devices"
~~~

Check the slug under the confirmed owner first; if it exists, never force-push or replace it. Use GitHub's CLI documentation for the actual flags [S8–S9]. If authentication/permissions are absent or the Codex environment cannot reach the service, make a local repo and report the exact remaining steps; do not claim a remote was created. Verify the remote URL, owner, public visibility and initial commit after publication. Avoid a second independently initialised remote README/license because this repo starts with local files.

Repository essentials: README with build/run instructions, independence disclaimer, feature/limitation status, no telemetry; LICENSE; THIRD_PARTY_NOTICES; CONTRIBUTING; CODE_OF_CONDUCT; SECURITY reporting instructions (no invented email); CHANGELOG; design/architecture/sync contract; supported-device test matrix; issue templates for sync bugs with anonymised logs; .gitignore for builds, secrets, logs, DBs, personal data, local device markers and generated fixtures. Use a conservative permission model on workflows, lockfiles, dependency checks and protected main branch where available.

### 9.4 Release policy

Use SemVer. Initial source repository is public; do not automatically publish an executable or mark a release stable merely because code compiles. Create a development tag/pre-release only after the designated gate. Use GitHub Actions matrix native runners (macOS, Windows, Linux) for lint, typecheck, tests and platform packaging; upload CI artifacts. On a reviewed release workflow, publish platform-specific installers/archives, source and corresponding build instructions, SHA-256 checksums, changelog, known limitations and signing status.

Initial target formats: macOS DMG or ZIP (arm64 and x64 where actually built), Windows installer or ZIP x64, Linux DEB and/or ZIP x64. Code signing/notarisation requires valid platform credentials [S12–S13]. Do not disable platform security, claim signing when unavailable or store keys in the repo. Unsigned development artifacts must be labelled precisely; broad distribution and auto-update are later until signatures, supported targets and physical tests are established.

---

## 10. Quality, testing and release gates

### 10.1 Automated tests

Use generated synthetic byte files, not protected music or real user files. Fixture volumes are temp directories via an injected device/filesystem adapter. Never automatically test against discovered physical drives. Separate development/test state from real user application data.

- Planner matrix: all rows in section 5.2, initial sync, zero-diff rerun, explicit adoption, source/device changes, both changed, source missing, device missing, excluded subtree, partial scan, incoming rejection/approval, unmanaged collision and no master deletion.
- Tree selection: include/exclude inheritance, parent/child toggling, duplicate avoidance, hidden search rows retaining selection, future files, rule persistence across reboot, independent profiles.
- Capacity: real reported totals, unknown space, zero capacity, reserve, GiB/GB conversion, large integers, allocation rounding, unrelated occupancy, transfer vs end state, approved vs unapproved removal, master import free space, rollback peak, full-disk failure, drive capacity changes and case where final occupancy fits but temporary usage does not.
- Filesystem: Unicode and case collisions, long/reserved names, malicious relative paths, symlink/junction/reparse paths, alternate streams, protected paths, inaccessible/corrupt files, same-size/mtime-different-content, timestamp precision, no-clobber race, stale plan, partial copy, hash mismatch, source modification mid-transfer, destination modification mid-transfer and unplug/remount at same location.
- Journal/recovery: power/process interruption at each journal stage, cancellation, failed commit, rollback, restart with missing marker, duplicated marker, stale manifest and safe UI recovery.
- Security: malicious marker data and filenames, IPC sender/argument checks, path containment, renderer cannot invoke arbitrary fs/shell, no network use for core functions, no unauthorised writes.
- GUI e2e: first launch, folder picker test adapter, simulated device connection, scan, tri-state tree, capacity update, review and sync, insufficient capacity, mandatory import approval, offline profile, cancellation, progress/error states, keyboard traversal, light/dark theme and resized windows.

### 10.2 Non-functional targets (development acceptance, not performance claims)

- UI remains responsive during scans and transfers; scanning and hashing execute outside the renderer thread.
- Exercise at least a generated 50,000-file collection; avoid rendering all rows or hashing all unchanged tracks on each selection. Report scan times and resource use on the actual test host; do not promise a universal speed.
- Selection capacity recomputation is perceptibly immediate (target under 150 ms for cached trees on a representative host); report measured results and remediate if materially slow.
- Memory and transfer buffers remain bounded; no full-file reads into memory. One active copy stream per device by default, concurrency tuned only after reliability tests.
- Accessibility: keyboard operability and visible focus, clear text status, screen-reader labels and contrast checks against WCAG 2.2 AA target.
- No unsolicited network requests, telemetry or account dependencies.
- Deterministic planner output for the same persisted evidence and rules. Execution reports actual outcomes, not intended outcomes.

### 10.3 Manual physical-device test matrix

Before claiming supported hardware, use an explicitly approved test device or spare card with a backup. Record OS/version, filesystem, device model/firmware port/build, storage capacity, tests run, outcome and limitations. The user's real library must not be a test fixture.

| Test | Required outcome |
|---|---|
| Sansa Clip Zip, internal and/or microSD as exposed | Detect correct mounted volume, copy selected files, verify Rockbox firmware unaffected, safely eject, play test files after normal database refresh. |
| Innioasis Y1 community Rockbox port | Validate exact port/firmware and USB mount behaviour; repeat small and moderate sync and confirm files are visible/usable; no claim until tested. |
| FAT32 and exFAT removable fixture | Confirm names, timestamps, free-space projections, updates, removals and reconnect behaviour. |
| macOS / Windows / Linux | Native package starts; folder picker, device detection and test-file plan/execute work. Record untested combinations explicitly. |
| Deliberate unplug during transfer | App halts, no falsely successful files, recovery identifies only app-owned partial files; master intact. |
| Incoming music on device | It remains untouched until approval; approved copy verified, no master overwrite. |
| Full/near-full device | Over-capacity blocked; runtime free-space reduction stops safely. |
| Protected firmware directory | Pre/post content comparison confirms zero changes. |

Scope v1 to combinations actually validated; untested targets can be marked experimental. No need to claim all Rockbox models work. A mounted filesystem and read-only detection are compatibility mechanisms, not evidence of functional hardware testing.

### 10.4 Milestones

**M0: Safe public scaffold (no device writes).** Confirm name/account/licence, set up repo, docs, app shell, fixture tree, domain types, CI and licence checks. Create/push public source only after reviewing staged content.

**M1: Read-only usable desktop utility.** Library scan, mock/local device discovery, profile draft, two panes, persistent rules and live capacity estimator. Real removable-volume detection is read-only at this stage. Show actual UI screenshots against fixtures.

**M2: Planner and safety engine.** Implement complete comparison/three-way rules, immutable plans, protected paths, capacity safety, device registration, journal, safe outbound copy to temporary directories, then updates/removals/imports under explicit approval. Unit/integration tests before real device writes.

**M3: Recovery and device integration.** Unplug/remount, stale plan, conflict handling and auto-add opt-in. Test packaged native builds and physical sacrificial test media. Only then allow an explicitly authorised actual player trial.

**M4: v0.1.0-alpha / beta.** Package tested desktop targets, publish clearly labelled pre-release only with owner's release approval and evidence. Record any unsigned artifacts or missing platform validations. Collect issue feedback without exposing library contents.

**M5: v1.0.0.** All P0/P1 acceptance criteria pass; physical-device and filesystem compatibility matrix, reviewed licence/assets, install instructions and recovery documentation complete. Release through controlled workflow; no fake tests, fabricated screenshots or unsupported compatibility claims.

---

## 11. Decisions and checks before publication

| Decision | Recommended default | Consequence |
|---|---|---|
| Independent product name | RockSync (selected by owner) | Independent compatibility branding; name conflicts and trademark clearance still need checking. |
| GitHub slug | `rocksync` | Verify availability under user's personal account and avoid confusing affiliation. |
| Code licence | GPL-3.0-or-later | Community copyleft; cannot incorporate GPLv2-only code; confirm before publishing. |
| GUI stack | Electron + React + TypeScript + authored CSS | Fast build cycle and consistent UI, larger distribution than Tauri. |
| Default write policy | Preview-first; optional auto-add only | Safer, with explicit review for removal, update and import. |
| Music root | User-selected folder under a mounted volume, usually Music/ | Protects firmware; existing root-level files require manual relocation or future read-only discovery. |
| Playlist generation | Defer to later version | Avoids untested target-specific path and multi-volume behaviours in v1. |
| Device support | Clip Zip and Y1 as validation priorities; generic volume adapter | Do not advertise specific models until actually verified. |

---

## 12. Reference evidence and implementation resources

References checked during preparation (24 December 2026). These support specific technical/licensing decisions; this document remains a specification, not evidence of completed implementation or legal clearance.

- **S1** Rockbox official repository mirror and firmware documentation: https://github.com/Rockbox/rockbox and https://github.com/Rockbox/rockbox/blob/master/manual/getting_started/main.tex
- **S2** Example Rockbox GPL-2.0-or-later source header: https://github.com/Rockbox/rockbox/blob/master/apps/menu.c
- **S3** Daniel Stenberg, Rockbox contributor, 2008 licensing clarification distinguishing mostly GPLv2-or-later and remaining GPLv2-only code: https://daniel.haxx.se/blog/2008/08/14/rockbox-is-mainly-gpl-v2-or-later/
- **S4** Y1 community themes repository, credit and asset-specific licence notes: https://github.com/rockbox-y1/themes/
- **S5** Apache Software Foundation, Apache-2.0 and GPL compatibility: https://www.apache.org/licenses/GPL-compatibility
- **S6** SPDX licence identifiers and GNU suffix distinction: https://spdx.dev/learn/handling-license-info/ ; GPLv3 text source: https://github.com/licenses/license-templates/blob/master/templates/gpl3.txt (use verified full upstream text and specify “or later” separately).
- **S7** UK Trade Marks Act 1994 s.11: https://www.legislation.gov.uk/ukpga/1994/26/section/11 ; UK Intellectual Property Office on what a trade mark can include: https://www.gov.uk/how-to-register-a-trade-mark/what-you-can-register
- **S8** GitHub CLI, `gh repo create`: https://cli.github.com/manual/gh_repo_create
- **S9** GitHub Docs, creating a repository and adding local code: https://docs.github.com/en/repositories/creating-and-managing-repositories/creating-a-new-repository and https://docs.github.com/en/migrations/importing-source-code/using-the-command-line-to-import-source-code/adding-locally-hosted-code-to-github
- **S10** Electron security and IPC: https://www.electronjs.org/docs/latest/tutorial/security and https://www.electronjs.org/docs/latest/tutorial/ipc
- **S11** Mounted drive enumeration: https://github.com/balena-io-modules/drivelist ; Node filesystem APIs: https://nodejs.org/api/fs.html
- **S12** Electron Forge packaging and native build lifecycle: https://forge.electronjs.org/getting-started/ and https://forge.electronjs.org/core-concepts/build-lifecycle/
- **S13** Electron packaging, publishing and code signing guidance: https://www.electronjs.org/docs/latest/tutorial/tutorial-packaging and https://www.electronjs.org/docs/latest/tutorial/tutorial-publishing-updating
- **S14** Tauri process model for alternative architecture: https://v2.tauri.app/concept/process-model/
- **S15** FreeFileSync comparison and synchronisation precedent: https://freefilesync.org/manual.php?topic=comparison-settings and https://freefilesync.org/manual.php?topic=synchronization-settings

**Unconfirmed:** Official Rockbox logo/trademark permissions and current target-specific manuals were not conclusively accessible during this research. Do not use official logo/theme assets, assume endorsement or hardcode device-specific database/playlist behaviour. Verify those against the appropriate firmware documentation/rights holder during development.

## 13. Playlist and local playback extension

This subsequent milestone extends the original v1 scope in §§1.3, 4 (EXT-01) and 5.5. It permits local read-only playback, explicitly chosen desktop playlist files and a separate, optional catalogue grant. All other synchronisation and safety rules remain in force.

- A live library scan starts incremental, cancellable background metadata indexing. Search local tags, format and relative paths. Use filename and folder hints when tags are missing. Cached metadata grants no authority for transfers.
- Keep playlist IDs, revisions, library-relative ordered references, duplicates, unresolved entries and device assignments in SQLite. Follow approved album moves. Require explicit relinking for unmatched entries. No playlist edit deletes audio.
- Present a compact Playlists workspace alongside Synchronisation. Support multi-selection, explicit order edits, playlist interchange and offline auditioning with the bundled media engine. Playback never changes tags or sync state.
- Native file pickers mediate UTF-8 M3U and M3U8 import and new desktop M3U8 exports. Match entries against authorised inventories. Never fetch a URI or open a path supplied by a playlist line.
- Authorise a catalogue such as /Playlists independently on the same validated player volume. Confirm creation. Keep music and catalogue grants separate. Block unsupported paths, aliases, links, ambiguous identities and cross-volume dependencies.
- Manual review includes the union of assigned audio and manual selections, unique allocation, ordered dependencies and verified playlist creation, replacement or removal. Resolve exclusions and conflicts explicitly. Recheck each dependency before publication. Preserve journal, backup and recovery safeguards. Automatic additions retain their original scope.
- Validate with synthetic fixtures and isolated packages. Hardware acceptance on the Sansa Clip Zip and Innioasis Y1 requires explicit owner approval and verified backups.

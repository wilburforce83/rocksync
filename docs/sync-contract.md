# Synchronisation contract

The normative contract is section 5 of the product specification. The implementation uses:

- `L`: current master evidence for a relative path;
- `D`: current device evidence at that path;
- `B`: last successfully verified shared baseline, when present;
- `Selected`: persistent per-device folder/file rules;
- `Managed`: a completed verified app operation or explicit adoption;
- `Unknown`: incomplete scan, invalid identity, unreadable content or insufficient evidence.

The planner is pure and deterministic for the same evidence and rules. It never turns a missing master scan into an automatic device deletion. When a previously managed device file has no current library source, the manual review offers an explicit choice: remove the verified device copy to match the library, or retain it as an unmanaged copy. It keeps outbound additions, incoming imports and managed removals as separate operation types. Incoming copies are opt-in for the current plan and never overwrite the master in v1.

The executor checks the approved roots, live mount, marker, file evidence and space. It streams and hashes in a worker, flushes and verifies the destination bytes. On capable filesystems RockSync publishes the verified stage with an exclusive move. Manual additions on FAT-family volumes without that capability can create an exclusively owned final file directly, under §5.4.1. Other copies retain the verified fallback. Managed replacements and recoverable removals require an exclusive move of the original into recovery storage; a deselection removal unlinks only the verified managed copy. A rollback file continues to occupy space.

On macOS a separate worker checks the exact kernel mount, its read-only flag and the volume UUID reported by Disk Arbitration. A bounded `diskutil` lookup covers mounted filesystems without a usable UUID in that description. Transfer checkpoints wait for any active discovery. A failed enumeration gets one fresh attempt. An observed removal, replacement, read-only change, duplicate ID or unresolved check invalidates the reviewed plan even if the original volume returns.

SQLite records ownership and completion in one transaction. A graceful stop between files pauses automatic copying for that player. A retry always uses a fresh plan. Recovery preserves ambiguous files and asks for individual review. If a partial song remains at the intended path, inspect it and move it aside before retrying. RockSync never appends to it.

## Quick checks and full verification

Synchronise and Review changes each enumerate both authorised roots once. All filenames participate in collision checks. Canonically equivalent NFC and NFD spellings across roots retain their original spelling for access. Distinct case or Unicode aliases within a root remain blocked.

Schema 8 stores each side's actual modification time, any reliable file version, a library identifier, a flag for unresolved comparisons and explicit unmanaged-retention decisions alongside the verified profile and path. A routine review can leave a selected managed pair alone when its stored hashes agree and both current paths are present with the same size. This deliberately cheap shortcut can miss content edits, including edits that preserve size, time or filesystem identity. It never supplies a current digest or authorises a write; Verify all files and every transfer, replacement, adoption or removal still hash current bytes.

Hash changed, unrecognised or deselected pairs, and proposed imports when their content must be compared. Missing managed tracks are planned from inventory and hashed as they copy. New additions are hashed as they copy and the destination is read back. Deselecting a library item proposes its managed device copy for the normal reviewed removal flow; a missing library source offers the explicit remove-or-unmanage resolution; the device pane does not create removal intent. Every replacement, removal or adoption still requires current content checks. Approving a plan proceeds directly to the selected operations, which revalidate their own files, mount and capacity.

Verify all files bypasses hash reuse and reads all supported files, including unselected tracks. The library and player are read concurrently with one stream each. Current matches against both verified hashes can refresh the stored details. A mismatch marks the pair for future checks without replacing either baseline. Closing the report changes no music.

For possible moves, quick review may compare up to 16 device-only files with same-size pending additions or restores using indexed library tags. Artist, album, title and track must be present and match, including disc where available. Hints are omitted for ambiguous library matches and never authorise an operation. Catalogue publication stays in Playlists.

`.rockbox`, system/hidden paths, symlinks/reparse points, special files, unsafe names and anything outside explicit roots are protected. Master-library deletion is not an operation.

## Manual playlist synchronisation

Schema 6 adds an optional catalogue grant per profile, a many-to-many assignment table and verified exports keyed by profile, catalogue and exact filename. A native confirmation authorises an existing catalogue or creation of the default Playlists directory on the uniquely identified writable player. The registered music directory must be a separate subdirectory. Catalogue and music paths must be disjoint, on that volume, outside the library and free of links and protected components. Profiles without a catalogue retain normal music sync.

The manual planner unions assigned track paths with the selection for comparison only. An explicit exclusion, unresolved reference, conflicting removal or ambiguous filename blocks the plan. A changed export blocks playlist publication. Unassigning or deleting a list leaves copies in place. A removal proposal for a previously verified export is separate and needs approval in Review playlist changes. Renaming the local list offers a different output filename and preserves the old copy. Automatic planning considers only the original selection rules.

Each publication binds the grant, directory identity, relative filename, generated digest, previous digest, ordered track fingerprints and prerequisite operation IDs. Review refuses missing prerequisites. The executor completes audio first and rechecks the actual destination hashes before publishing. A private temporary source feeds the existing verified copy engine. Generated bytes count towards allocation and staging. Playlist operations never use direct creation. Existing content can only be replaced or moved to recovery by exclusive move after matching managed evidence. Otherwise use another name. Publication checkpoints use the catalogue root, separate from audio ownership. Pending recovery blocks changes to the grant. Ambiguous copies stay for review.

The [Rockbox reader](https://github.com/Rockbox/rockbox/blob/master/apps/playlist.c) resolves relative entries against the playlist directory before removing dot segments. RockSync checks the intermediate and resolved UTF-8 paths against a conservative 240-byte budget. The [catalogue code](https://github.com/Rockbox/rockbox/blob/master/apps/playlist_catalog.c) and [playlist manual](https://github.com/Rockbox/rockbox/blob/master/manual/working_with_playlists/main.tex) inform directory choice and M3U8 output. Files contain forward-slash relative entries with LF terminators. No firmware configuration or multi-volume mapping is inferred.

The pre-review capacity strip estimates missing audio from the union of manual selections and assigned tracks. It leaves the workbench checkboxes and manual selection count unchanged. The review adds exact generated byte counts and filesystem allocation estimates. A final preflight rechecks each selected playlist destination before the first audio transfer. The publication step repeats that check and verifies dependent tracks again.

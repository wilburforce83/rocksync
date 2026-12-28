# Physical-device acceptance procedure

This procedure is a gate for the owner's explicit approval. It must not be run against a real RockSync library or either named player until the owner authorises that exact trial. Use a spare card or backed-up device storage wherever possible.

## Preconditions

1. Record OS version, RockSync commit, Electron package version, device model, Rockbox/community-port build, filesystem, capacity and whether storage is internal or microSD.
2. Create and verify a byte-level backup of the complete device volume, including `.rockbox` and hidden/system files. Record the backup location outside the device.
3. Create a synthetic test library in a temporary directory containing small generated FLAC/MP3/OGG/WAV files, artwork and a `.cue` file. Do not use album art, personal filenames or real music.
4. Confirm the device volume is writable, mounted as ordinary storage and not the computer's system volume. Do not grant administrator/root privileges.
5. Record pre-test hashes and directory listings for `.rockbox`, boot/config/theme/database files and unrelated fixture content. RockSync must never select those paths.
6. Confirm the owner has explicitly authorised this exact physical run. M4a development has not opened or written either named device; stop here if approval, backup or synthetic fixtures are missing.

## Test sequence

1. Launch RockSync offline. Select the synthetic library and confirm scan counts, hierarchy and byte totals without source changes.
2. Enumerate volumes. Confirm the intended volume label, mount path, read/write state, capacity and advisory Rockbox indicator. Confirm other system volumes are not offered.
3. Register only the chosen `Music/` directory. Confirm the marker is created there and nowhere else; verify the profile label and volume identity are persisted.
4. Select two folders and review the plan. Confirm all additions show direction, relative path, reason, bytes and explicit approval. Confirm protected content is absent.
5. Execute the approved additions. Verify destination hashes and timestamps where supported; confirm the master library is byte-identical. Run a second review and confirm zero transfer operations.
6. Add a generated child file under an included folder. Confirm it is proposed as a new addition. With automatic additions disabled, confirm it is not copied before approval.
7. Enable automatic additions for this removable profile, reconnect/remount, and confirm only the vacant addition is executed. Confirm imports, updates, adoption and removals still require review.
8. Place a generated unmanaged file on the device. Confirm it is retained and no import occurs without current-plan approval. Approve an import and verify the source remains on the device and the copy is under `Incoming/device-<name>/`.
9. Modify one managed file only on the device and another only in the library. Confirm conflict status and no overwrite. Modify the library while the device remains at the baseline and confirm an explicitly approved update plus recovery backup.
10. Deselect a managed file, approve removal and verify the master remains unchanged. Confirm a verified recovery copy is present and `.rockbox` remains byte-identical.
11. Fill the device fixture close to its reserve. Confirm capacity and rollback peak block the plan. Reduce free space during an approved fixture run and confirm execution stops without false success.
12. Deliberately unplug during a generated transfer. Confirm the job stops, no operation after the detach is claimed complete, temporary files are limited to RockSync-owned names and the journal reports interruption/failure.
13. Mount a different volume at the same path. Confirm marker/volume identity mismatch blocks execution. Restore the original volume and verify a fresh plan is required.
14. Repeat the small sync on FAT32 and exFAT sacrificial media. Record filename, Unicode/case collision, reserved-name, timestamp and free-space outcomes. Do not infer support from a synthetic POSIX directory.
15. After each test, compare protected and unrelated pre/post hashes. Use the operating system's eject action; RockSync must not claim safe eject unless a tested adapter is added.
16. Open Recovery centre after any interrupted or failed operation. Export the redacted log, verify the destination/backup status, and approve restore or exact-file cleanup only after comparing hashes. Never use a recovery action to overwrite a destination reported as different.

## Stop conditions

Stop immediately and restore from backup if any protected file changes, the master library changes unexpectedly, a write occurs outside the authorised music directory, a different marker is accepted, or the app reports completion without a verified journal commit. Record the exact operation and do not retry on physical media until the fixture regression is added.

## Current evidence status

The procedure has not been run against a Sansa Clip Zip, Innioasis Y1, FAT32 media or exFAT media. Those combinations remain unverified and must not be advertised as supported.

## Nested selection and multi-session acceptance

Use generated fixtures on backed-up sacrificial storage for each model and filesystem. Record the OS, filesystem and transfer method. Keep a separate hash inventory of the originals.

1. Build an artist with two albums, one containing two discs. Include a supported cover, duplicate track names in different folders and one extra player-only file. Select the artist, exclude one album and add back one song. Check both trees, partial checkboxes and the preview.
2. Enable automatic copying, then stop a large transfer during a song. Wait for the stopped state and eject normally. Confirm completed files are playable, the next file is absent and there is no recovery prompt.
3. Restart and reconnect. Confirm the stopped profile stays paused. Resume and compare the new plan with the independent inventory. Check the copied files are skipped and the remaining selection completes. Select the previously excluded items and confirm the album and artist badges turn green.
4. Confirm the player-only file remains untouched until a separate import is selected and explicitly approved. Verify master and firmware sentinels. Record throughput, verification duration and remaining space. Review unexpected partial files before retrying an abrupt interruption.

## Playlist extension

The existing approval and backup gates apply to each row. The only additional permitted destination is the separately approved test catalogue. Stop on any change outside the two grants. Make no physical compatibility claim from a disk image.

| Player | Storage and builds to record | Catalogue checks | Result |
| --- | --- | --- | --- |
| Sansa Clip Zip | Firmware build, internal storage, microSD, filesystem per mount | Default and custom catalogue on the same volume | Awaiting owner trial |
| Innioasis Y1 | Community port revision, exposed storage layout and filesystem | Default and custom catalogue on the same volume | Awaiting owner trial |

1. With synthetic tracks only, leave the catalogue unset and confirm normal music review. Decline directory creation and check nothing changed. Approve the default directory, then repeat on a fresh fixture with a separate existing custom directory.
2. Assign two playlists with a shared track, repeated entries, spaces, accented characters and a nested album. Check unique audio allocation, an explicit exclusion, missing library reference and rejected deletion of a dependency. Omit a required transfer and confirm publication cannot proceed.
3. Approve the transfers and lists. Eject through the OS. From the player's catalogue verify exact track order, case, Unicode, duplicate playback and seeking. Remount and compare generated bytes. Verify no host paths and no unrelated changes.
4. Modify a list on the player. Confirm review blocks replacement. Rename the local list and verify the old one remains. Unassign, separately request removal, and confirm no audio deletion. Record whether exclusive rollback is available.
5. Repeat the interruption and identity checks above during playlist staging and publication. Confirm recovery only acts on the approved catalogue. Reject cross-volume references even where both storage areas appear in firmware. Record the firmware paths for later investigation.

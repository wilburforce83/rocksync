# RockSync independent implementation audit

Audit date: 24 December 2026. This is a source and fixture audit against the product/technical specification and implementation prompt. “Implemented” means the requirement is exercised by automated tests or a directly inspected application path; it does not mean that native filesystem or physical-device support is proven.

No physical player and no real music library were accessed or written. All write tests use generated temporary roots.

## Requirement-by-requirement assessment

| ID | Status | Current evidence | Remaining limitation or risk |
|---|---|---|---|
| LIB-01 | Fully implemented | Native directory selection, read-only recursive scan, supported music/sidecar policy, Unicode paths, hierarchy and byte totals. | Scan progress is not streamed to the renderer. |
| LIB-02 | Implemented with limitation | Incomplete scans and inaccessible paths are retained as unknown and cannot become deletion evidence; complete scans are cached in SQLite. | Offline cache is not a full conflict-resolution history. |
| DEV-01 | Partially implemented | `drivelist`, system-volume filtering, read-only `.rockbox` inspection, capacity and allocation-unit capture. | Native enumeration has not been exercised on Windows or Linux hardware. |
| DEV-02 | Fully implemented in fixtures | Explicit registration writes one marker only below the approved music directory and persists a profile. | Physical marker placement remains unverified. |
| DEV-03 | Partially implemented | macOS `diskutil`, Linux `findmnt`/`lsblk` and Windows PowerShell volume identity adapters; high-confidence identity is required for registration and writes; remount checks run per operation. | Native adapters have unit coverage but no mounted-volume runner evidence; medium-confidence fallback is intentionally read-only. |
| DEV-04 | Partially implemented | Profiles, selection rules, scan caches, rename and global automatic-sync pause persist in SQLite. | There is no dedicated profile/settings screen; profile management remains embedded in the device pane. |
| DEV-05 | Partially implemented | Profiles are bound to identities; fixed volumes are excluded from automatic outbound sync; multiple profiles are isolated in storage. | Multiple physical devices have not been exercised on each OS family. |
| SEL-01 | Fully implemented | Hierarchical include/exclude rules, tri-state folders, future-child inheritance and persistence are tested. | No bulk “clear descendant overrides” prompt yet. |
| SEL-02 | Fully implemented | File-level rules and parent/child overrides are represented and applied in the GUI and domain model. | The override explanation is compact rather than a separate wizard. |
| SEL-03 | Partially implemented | Search, name/size sort, selected/unselected filtering, keyboard focus and live selected totals are present. | No virtualised 50k-row renderer; the 50k benchmark covers scanning, not DOM rendering. |
| CMP-01 | Fully implemented | Add, update, restore, unchanged, adopt, device-only, conflict, collision, remove, retain and unknown states are represented and tested. | Rename/move detection is not implemented. |
| CMP-02 | Fully implemented | Verified managed baselines and conservative three-way comparison prevent silent overwrite of both-side changes. | Baselines are not exposed as a separate user-facing manifest. |
| CMP-03 | Missing | No rename/move suggestion engine. | Deliberately deferred; safe copy semantics remain available. |
| CAP-01 | Fully implemented in plan arithmetic | BigInt arithmetic, current capacity reads, allocation-unit rounding and projected free space are used by plan generation and execution. | Filesystem allocation semantics still need FAT32/exFAT native evidence. |
| CAP-02 | Partially implemented | Device reserve, managed/unmanaged/other breakdown, additions/releases, temporary rollback peak, incoming bytes and separate master-library capacity are calculated and displayed. | Allocation overhead for every filesystem operation is estimated from `statfs`; rollback retention policy is conservative and not configurable. |
| CAP-03 | Fully implemented in fixtures | Capacity is re-read before each operation and disk-full/reserve failures stop the job without claiming success. | Native disk-full fault injection has not run on FAT32 or exFAT. |
| PLAN-01 | Fully implemented | Plans contain direction, path, reason, bytes, approval state, evidence hashes, capacity and an immutable hash; the GUI groups operations by transfer type. | Folder roll-ups are basic. |
| PLAN-02 | Fully implemented in fixtures | Traversal, symlinks, hidden/protected roots, reserved names, case/Unicode collisions, overlap and no-clobber races are guarded. | Windows junction/reparse-point and native path-length behaviour need hosted/native evidence. |
| PLAN-03 | Fully implemented in fixtures | Fresh library/device evidence fingerprints, marker checks, volume identity and immutable plan verification invalidate stale plans. | The GUI asks the user to rebuild but does not preserve a detailed stale-plan diff. |
| SYNC-01 | Fully implemented in fixtures | Managed baselines produce zero-diff plans and incremental additions. | No hardware throughput claim. |
| SYNC-02 | Fully implemented in fixtures | Temporary bounded copy, flush/read-back hash, source precondition, exclusive destination creation and journal transitions are used. | Power-loss durability cannot be claimed for every filesystem. |
| SYNC-03 | Fully implemented in fixtures/UI | Destructive removal requires approval, managed hash precondition and a verified recovery backup; Recovery centre exposes explicit restore/cleanup. | No automatic directory pruning and no physical-media evidence. |
| SYNC-04 | Fully implemented in fixtures | Managed updates require the expected destination hash, retain rollback content and refuse unexpected targets. | A power-loss event still requires explicit recovery review. |
| SYNC-05 | Fully implemented in fixtures/UI | Imports require current-plan approval, copy to `Incoming/device-...`, never delete the source and never target a master path directly. Master capacity is checked with the master filesystem reserve. | No optional user-selected import destination yet. |
| SYNC-06 | Partially implemented | Disconnect/remount checks, cancellation, persistent journals, startup interruption marking, verified recovery, redacted log export and cleanup ambiguity checks are present. | Process kill/power-loss recovery is fixture-injected, not physically validated; retry remains a fresh-plan operation. |
| SYNC-07 | Partially implemented | Persistent per-profile opt-in automatic outbound additions run only for a fresh, unblocked, removable, high-confidence profile and never import, remove, update, adopt or resolve conflicts. Global pause is persistent. | Native mount-event and reconnect behaviour remain unverified. |
| LOG-01 | Partially implemented | SQLite stores job/operation states, preconditions, temporary/backup paths and expected hashes; Recovery centre exports redacted path-hash logs. | There is no general human-readable job history screen. |
| RB-01 | Fully implemented in fixtures | `.rockbox`, hidden/system data, marker files and RockSync-owned recovery paths are protected from selection and writes are confined to the registered music root. | Firmware preservation has not been checked on a physical player. |
| RB-02 | Fully implemented | Successful sync status includes target-neutral guidance to use the device’s documented Rockbox database update command. | No device-specific database command is assumed or automated. |
| UI-01 | Partially implemented | Bespoke authored desktop CSS, light/dark themes, branded mark/wordmark, dense two-pane workbench, keyboard focus, tree actions, resizable splitter, review groups, Recovery centre and About dialog are present. | Local macOS Electron is unavailable in this automation host because the host stalls Electron startup; the hosted GUI smoke workflow is the execution gate. Contrast measurement and high-contrast mode are not yet formalised. |
| CI-01 | Partially verified | GitHub Actions matrix covers macOS, Windows and Linux with runtime audit, typecheck, tests, GUI smoke and packaging. | The latest hosted run must be checked after the final push; previous macOS leg was queued while Windows/Linux passed. |
| REL-01 | Partially implemented | GPL metadata, source-only publication policy, original branding assets, packaging icons, local checksum tooling/documentation and unsigned-build limitations are prepared. | No signed or public executable release, release tag or supported-device claim. |
| EXT-01 | Missing | No playlist generation. | Deferred P2. |
| EXT-02 | Missing | No playback-log import. | Deferred P2. |

## Critical and high-priority findings addressed in this audit

- A no-clobber race cannot remove a foreign file that appears between planning and exclusive destination creation.
- Library/device evidence hashes, marker identity and current-volume identity are checked before the first write and before each operation.
- Removal and update operations retain verified rollback content; ambiguous or unrelated recovery content is never overwritten or deleted by Recovery centre actions.
- Startup only marks operations belonging to running jobs as interrupted; unrelated pending records are not globally corrupted.
- Recovery restore verifies the backup hash, destination state, device identity, marker and current capacity. Cleanup is exact-file, explicit and refuses ambiguous backups.
- Capacity now includes filesystem allocation rounding, existing managed/unmanaged/other occupancy, temporary/rollback peaks and master-library capacity for incoming copies. Inbound execution re-reads the master filesystem reserve instead of reusing the device reserve.
- Automatic synchronisation is restricted to safe vacant outbound additions and can be paused globally or per profile.

## Remaining data-safety and architectural risks

1. A process crash after a filesystem commit and before its journal commit leaves an intentionally ambiguous job. The recovery centre can restore or clean only verified, unambiguous files; it does not silently resume.
2. Recovery copies consume device space and remain until explicit cleanup. This is safe but conservative.
3. FAT32/exFAT timestamp, allocation, case-folding, reserved-name and path-limit behaviour remains a native validation gate.
4. Native volume identity adapters and mounted-volume discovery are source-reviewed and unit-tested, but not hardware-verified on all three OS families.
5. Renderer performance at 50k rows has not been claimed. The measured 50k scan benchmark is recorded in `docs/testing.md`.
6. Full development dependency audit still reports an Electron Forge development-chain `tar` advisory; runtime audit is clean. It is documented as a release dependency-review item rather than overridden blindly.

These are pre-alpha evidence gates. They do not justify writing to a real player or real library without the owner-gated procedure and explicit authorisation.

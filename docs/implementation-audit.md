# RockSync implementation audit

Audit date: 24 December 2026

This assessment compares the implementation with the private product specification and Codex prompt. It is based on source inspection, the automated fixture suite and local macOS Apple Silicon packaging. No physical player, real music library, FAT32 volume or exFAT volume has been written by this project.

## Requirement assessment

“Implemented” below means implemented and covered by automated tests or a directly exercised local application path. It does not mean cross-platform or physical-device support has been proven.

| ID | Status | Assessment and evidence | Remaining limitation |
|---|---|---|---|
| LIB-01 | Implemented | Native folder selection, read-only recursive scan, supported audio/sidecar policy and byte totals. | No streaming progress events for scans yet. |
| LIB-02 | Partial | Incomplete scans are blocked and startup failures do not become deletion evidence. | The last complete tree is not persisted for a rich offline view; inaccessible-root recovery needs UI work. |
| DEV-01 | Partial | `drivelist` enumerates mounted volumes, filters system volumes and reads capacity/`.rockbox` read-only. | Native enumeration has only been run on this macOS host; Windows/Linux and filesystem identification remain CI/manual validation work. |
| DEV-02 | Implemented | Explicit registration writes one UUID marker only below the approved music directory and persists a local profile. | Marker creation is fixture-tested, not physical-media tested. |
| DEV-03 | Partial | Marker, reported volume identity, duplicate-marker detection, polling and per-operation identity callbacks block remount ambiguity. | `drivelist` identifiers are best-effort; no OS-specific volume UUID adapter or reconnect recovery UI exists. |
| DEV-04 | Partial | Profiles and independent rules persist in SQLite. | There is no complete profile-management/settings screen; the active profile is currently inferred from the selected volume/first profile. |
| DEV-05 | Partial | Volume/profile records do not span implicitly and fixed volumes are excluded from auto-sync. | Multiple physical volume behaviour is not verified on all OS families. |
| SEL-01 | Implemented | Hierarchical include/exclude rules, tri-state calculation, future-child inheritance and persistence are unit/integration tested. |
| SEL-02 | Implemented | File-level rules and parent/child overrides work in the domain model and GUI. | Re-selecting a parent does not yet offer a dedicated retain/clear exclusions prompt. |
| SEL-03 | Partial | Search preserves rules and selected totals; tree rows have labels, focus and keyboard Space/Enter/arrow handling. | Sort/status filtering is still a visible placeholder and there is no large-tree virtualisation. |
| CMP-01 | Implemented | Relative-path/content comparison covers add, update, restore, device-only, retain, adoption, removal, collision, conflict and unknown states. | Rename/move detection is not implemented. |
| CMP-02 | Implemented | Verified managed baselines drive conservative three-way comparison; both-side changes are conflicts. | Baselines are updated after execution but not yet exposed in a user-facing manifest view. |
| CMP-03 | Missing | No verified rename/move suggestion exists. | Deliberately deferred; copying to a new path remains safe. |
| CAP-01 | Partial | BigInt capacity arithmetic and selected-byte updates work; current free space is read before plans and writes. | The GUI capacity strip is a library-selection estimate, not a complete live plan breakdown. |
| CAP-02 | Partial | Reserve, additions, update rollback peak and removal-backup peak are modelled; unknown capacity blocks. | Allocation-unit rounding, host-side import capacity and detailed retained/unmanaged breakdown are not implemented. |
| CAP-03 | Implemented in executor | Free space is re-read before each outbound, inbound and removal write; disk-full failures stop and journal the operation. | No platform-specific disk-full fault injection or physical filesystem evidence yet. |
| PLAN-01 | Implemented | Plans carry path, direction, reason, bytes, preconditions, approval state, evidence fingerprints and capacity. | Review grouping and folder roll-ups are basic. |
| PLAN-02 | Implemented in fixture scope | Root overlap, traversal, hidden/protected paths, symlink components, reserved names, alternate streams, case/Unicode collisions and no-clobber races are guarded. | Windows junction/reparse-point and native path-length behaviour still require a Windows run. |
| PLAN-03 | Implemented in fixture scope | Immutable hashes, fresh library/device evidence fingerprints, marker checks and current-volume callbacks invalidate stale or remounted plans. | A user-facing stale-plan explanation/rebuild workflow is still minimal. |
| SYNC-01 | Implemented in fixture scope | Managed baselines cause zero-diff plans to contain no transfer; additions are incremental. | No hardware throughput or filesystem allocation evidence. |
| SYNC-02 | Implemented and tested | Bounded streaming copy, temporary file, flush/read-back hash, source precondition, exclusive destination creation and journal state are present. | Power-loss durability cannot be claimed on all filesystems. |
| SYNC-03 | Partial | Removal requires explicit approval, managed hash precondition, exact-file deletion and a verified recovery backup. | No restore/cleanup recovery UI and no directory-pruning policy is exposed. |
| SYNC-04 | Implemented in fixture scope | Updates require managed destination hash, retain a verified rollback copy and restore on copy failure. | Process-crash recovery of a replacement is journaled but requires an explicit recovery tool/UI. |
| SYNC-05 | Implemented in fixture scope | Imports require current-plan approval, copy into `Incoming/device-...`, never remove the source and never overwrite a master path. | All imports use the labelled Incoming subtree; the “clear exact relative path” destination option is not implemented. |
| SYNC-06 | Partial | Cancellation, unplug/remount callbacks, persistent operation journal and startup interruption marking are implemented. | Recovery inspection is exposed in local snapshot state but restore/cleanup/retry controls are not yet a complete GUI workflow. |
| SYNC-07 | Implemented in code, unverified cross-platform | Per-profile opt-in auto-sync runs only fresh, unblocked, removable-volume outbound additions to vacant paths; imports/removals/updates/adoption/conflicts suppress auto-sync. | No physical or native-OS auto-sync test has been run. |
| LOG-01 | Partial | SQLite journal records operation state, paths, hashes indirectly through plan and recovery paths. | No redacted export or complete job summary/audit view. |
| RB-01 | Implemented in fixture scope | `.rockbox`, hidden/system data, marker and app-owned recovery paths are excluded from music selection and protected by path policy. | Firmware preservation has not been checked on a real player. |
| RB-02 | Missing | The application does not yet show database-refresh guidance after a successful sync. | Add target-neutral guidance before alpha hardware trials. |
| UI-01 | Partial | Bespoke authored CSS, system fonts, light/dark tokens, dense two-pane layout, focus states, tree keyboard actions, device tree and progress/cancel status are present. | No automated GUI/e2e test, screenshots, measured WCAG contrast, high-contrast mode, resizable splitter or full keyboard tree navigation evidence. |
| CI-01 | Partial | GitHub Actions run audit, typecheck, tests, lint and Electron packaging on macOS, Windows and Linux. Run `51591442023` passed on Ubuntu and Windows; the macOS job remained queued for a hosted runner at audit time. | Hosted macOS execution remains unverified; local macOS Apple Silicon checks pass. |
| REL-01 | Partial | GPL-3.0-or-later source metadata, docs, lockfile and build scripts are present; public source publication is now authorised. | No executable release, signing, checksums or release tag is being published. |
| EXT-01 | Missing | No playlist generation. | Deferred P2. |
| EXT-02 | Missing | No playback-log import. | Deferred P2. |

## High-priority defects corrected in M3

- Fixed a no-clobber race where an `EEXIST` at the exclusive destination open could have removed the unrelated file that won the race.
- Added full library/device content fingerprints and preflight revalidation before the first write, rather than relying only on operation-local checks.
- Added per-operation mounted-volume identity callbacks and duplicate marker detection to stop same-path remount continuation.
- Added verified recovery copies before managed removals and journaled temporary/backup paths.
- Added startup marking of running jobs as interrupted, persistent job records and recovery evidence in the application snapshot.
- Added safe-add-only automatic synchronisation with a removable-volume requirement and a recovery-job backoff.
- Added library/device root-overlap checks, case-fold/Unicode collision blocking and hidden-path rejection.
- Added trusted-renderer origin checks and stronger IPC profile, path, operation and input validation.
- Added progress/cancellation IPC and a basic GUI cancellation status.
- Added regression coverage for no-clobber races, removals, insufficient capacity, remount failure, interrupted journals, case/Unicode collisions and safe auto-sync policy.

## Remaining data-loss and architectural risks

1. A process crash after a device replacement/removal and before the final job state or managed-entry transaction is committed can leave a recoverable backup and an incomplete job, but there is not yet an in-app restore/resolve workflow. The journal is deliberately marked ambiguous rather than claiming success.
2. A removal backup is retained on the device, so capacity is conservative; there is no user-facing cleanup policy for verified recovery media.
3. Volume identity is based on the identifier exposed by `drivelist` (`devicePath` where available, otherwise `device`) plus the marker. A platform-specific UUID/serial adapter is still needed for stronger remount identity.
4. Windows junction/reparse-point, FAT32, exFAT, allocation rounding, timestamp granularity and case/Unicode normalisation need native runner and sacrificial-fixture evidence.
5. The application has no GUI end-to-end harness yet, so keyboard focus, theme contrast and resizing claims remain code-reviewed rather than measured.

These risks are release blockers for physical support and M4, not reasons to write to a real device during this milestone.

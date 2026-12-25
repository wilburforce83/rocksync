# Transfer engine implementation and audit

## Current implementation

The source includes the worker, exclusive publication and the manual FAT-family addition exception in [§5.4.1](product-specification.md#541-single-write-amendment). The original audit and qualification plan follow below. Treat the remaining hardware gates as open.

- The worker holds a reusable 1 MiB buffer. The coordinator limits writes to one operation at a time, checks the device and roots, and records the method in the approved plan. On an unsupported exclusive move the copier checks free space again before falling back. Collisions and uncertain failures stop the operation.
- Intent, creation, flush, publication and verification checkpoints preserve recovery evidence. The verified baseline and completion share one SQLite transaction. Recovery reads local records first and checks files serially when required. Ambiguous copies remain unmanaged and require individual review. Legacy temporary files without ownership evidence are preserved.
- Automatic additions on FAT-family volumes lacking exclusive rename use the two-write fallback. Direct creation exposes the name while writing. Use **Stop after this file** to finish the current file. Cancelling or losing power can leave incomplete visible bytes.
- Approved updates and removals move the verified original into rollback storage where possible. Other backends disable these actions. Retained backups still consume space. Do not count a removal as free space.
- Completed managed copies retain file versions for reuse when identity and change time are reliable. The process cache is limited to 50,000 paths. Coarse timestamps, FAT-family filesystems and Windows take the conservative path. Repeat checks on these volumes can still involve substantial reads. Adoption and destructive operations recheck contents.
- Stopping persists per player and suppresses automatic copying until explicitly resumed or re-enabled. A new plan compares the saved selection with the actual inventory. No prior approval carries over.

## Local measurements

On macOS arm64, three rotating runs on the host filesystem used a generated 32 MiB + 71 byte file. The reference flushed a single write. The copier variants included hashing and verification. All four outputs passed an independent byte comparison outside the timed interval.

| Method | Median | Range |
| --- | ---: | ---: |
| Plain flushed copy | 10 ms | 9–15 ms |
| Two-write fallback | 63 ms | 63–72 ms |
| Verified stage with exclusive move | 38 ms | 35–39 ms |
| Direct exclusive creation | 32 ms | 30–33 ms |

The maximum observed event loop interval was 11 ms with a 10 ms sampling resolution. The benchmark excludes the SQLite journal, marker checks, USB and a cold-cache guarantee. It exercises the direct algorithm on a local filesystem. It does not qualify FAT hardware or predict a 50 GB sync. Reproduce with `ROCKSYNC_BENCH=1 npm test` after installing dependencies. The optional filesystem scan uses `ROCKSYNC_RUN_50K=1 npm test`. A separate 50,000-entry in-memory folder comparison took about 42 ms to build and 4 ms for 1,000 changes. Folder status issues no device reads.

Physical FAT32 and exFAT, abrupt power loss, removable-media latency, driver-specific replacement behaviour and a full 50 GB comparison remain unverified. Use the [physical device procedure](physical-device-acceptance.md) before claiming support.

## Original design and baseline

The following decision and rollout checklist document the starting point and the intended validation gates. The current behaviour is summarised above.

## Decision

Optimise the most common operation first, adding a new song to a vacant path. Choose the method before approving the plan. Keep one writer per physical device.

- Where supported, write one temporary file beside the destination, flush, close, read back once and verify. Publish that same file using an exclusive, same-directory rename. This changes the name of the verified file without streaming its contents again.
- Treat FAT-family volumes without exclusive rename as a first-class case. For new outbound additions, evaluate one exclusive write directly to the new path followed by full verification. This is the recommended design for that case, subject to the recovery and approval gates in §4B. Until those gates pass, retain the existing verified fallback.

| Logical work for 50 GB of additions | Current | Target for either single-write method |
| --- | ---: | ---: |
| Library data read while copying | 50 GB | 50 GB |
| Player data written | 100 GB | 50 GB |
| Player data read | 150 GB | 50 GB |
| Full SHA-256 passes in the copier | 4 | 2 |
| Simultaneous space for a song of allocated size S | 2S | S |

The target removes 60% of the player-side data requested by the copier. These counts exclude directory work, preflight, backups, retries and filesystem metadata. They measure application I/O. Caching, write buffering, flush latency and flash behaviour affect actual device traffic and wall time. There is no measured speedup yet. Compare against a plain single write on the same fixture and report the cost of read-back verification separately.

**Baseline check.** In an isolated checkout, a generated 8,388,679-byte addition produced 8,388,679 source bytes read, 16,777,358 destination bytes written, 25,166,037 destination bytes read and two destination flushes. The result matched byte for byte. The counter wrapped file-handle reads, writes and sync calls during the copier only. Input generation and an independent comparison were outside the counters. No physical device was involved.

## Audit of the baseline

| Path | Finding and impact |
| --- | --- |
| [Copy](../src/sync/copy.ts) | `copyVerifiedFileInternal` streams and hashes to a unique temporary file, flushes and verifies it. `copyToExclusiveDestination` reopens this file, reads and hashes it again, writes the final path with exclusive creation, flushes and hashes the result. This prevents overwriting a late arrival. A crash during that second write can still expose a partial song. This is the first cost to remove. |
| [Review and preflight](../src/main/main.ts) | `buildPlanForDevice` hashes all supported device files on a cold cache and corresponding or managed library paths. New vacant paths generally avoid a separate source hash. `assertFreshPlanEvidence` walks both trees again. Its cache can avoid reading unchanged bytes within the process. It is keyed by absolute path and size/time evidence, has no bound and lacks a mount generation. A reconnect or coarse timestamps can invalidate those assumptions. |
| [Execution](../src/sync/executor.ts) | Serial execution is appropriate for flash. Each file repeats path walks, marker checks and capacity checks. Measure their latency before changing them. Updates and removals use the same expensive copier for backups and re-read old targets. The final precondition check and path-based unlink are separate operations, leaving a race with external writers. |
| [Journal](../src/sync/journal.ts) and [SQLite](../src/db/database.ts) | A job and its operations are recorded in multiple synchronous calls. A committed operation and the managed baseline are recorded separately. A crash between them leaves inconsistent ownership. A single expected hash cannot represent both old and new contents, and a fresh addition may have no precomputed hash. A temporary path alone cannot prove ownership after a crash. |
| [Capacity](../src/domain/capacity.ts) | A second copy explains the current extra largest-file allowance. The general calculation also applies the device allocation unit to imports. Recompute for the actual approved order, destination filesystem, backup retention and publication method. |
| [Recovery](../src/sync/recovery.ts) | The normal issue list already uses local records. Keep it that way. Full inspection can schedule the entire job with `Promise.all`. Bound verification work and make a clear distinction between committed files, recoverable data and unresolved operations. |

## Design and implementation order

### 1. Establish a repeatable baseline

Instrument inside the executor behind a local test option. Count bytes read and written by volume and stage, hash passes, sync calls, directory operations, journal latency, peak memory, event-loop delay and time to first committed song. Separate planning, freshness checks, copying, flushing, verification, publication and post-sync refresh. Use a monotonic clock. Report aggregate measurements only. No music paths, identifiers, telemetry or automatic device benchmarks.

Run the existing engine and a simple copy reference against identical generated bytes and fresh temporary roots. Measure a small-file workload, a single large file, a multi-album set, a warm repeat, a cold restart, a one-song addition and an interrupted run. Run the 50 GB test on a dedicated test volume with capacity checked first. Alternate test order, distinguish cold and warm reads and report median and range over at least three runs. Compare totals after flush, with independent destination validation outside the timed reference.

### 2. Separate transfer coordination from filesystem work

Extract a main-process coordinator for preview, review, execution and recovery. Serialise manual and automatic work using a lock tied to the mounted volume and profile. Keep authorisation and path resolution out of the renderer. Use a single bounded worker for bulk reads, hashing and writes per device, with a small fixed buffer pool and backpressure. Keep one SQLite writer. Send bounded progress events independently of durable state changes.

Bind each job to the approved operations, selection revision, authorised roots, library generation, volume identity, mount generation, marker and destination capabilities. Keep the scope immutable. On disconnect, remount, stale evidence, cancellation or ambiguous identity, stop scheduling, close handles and leave recoverable evidence. A path, label or previously confident cached identity alone cannot authorise continued writing.

### 3. Make publication recoverable before changing the copier

Version the journal additively. Preserve old jobs and the old recovery reader. Record the source, intended destination, temporary and backup paths relative to their distinct authorised roots, byte counts, old and new hashes, file identity where reliable and the selected publication method. Keep the current marker format. Use the following checkpoints.

| Durable state | Action on restart |
| --- | --- |
| Intent recorded before creation | If no file was created, show a safe retry. Preserve any ambiguous file. |
| Temporary file created exclusively | A partial file stays hidden. Delete only after confirming original device, location, identity and ownership. |
| Staged and verified | Recheck source, device, staged content and destination. Require a fresh plan for a retry. |
| Publication pending | Inspect both names. If the final file is provably the published object and matches the recorded content, reconcile it. Preserve both when provenance is ambiguous. Never infer management solely from a matching hash. |
| Committed | Record journal state and managed baseline in one local SQLite transaction. Only then count the song and verified bytes. Cleanup is idempotent. |

Flush the staged file before verification and persist intent before each irreversible boundary. Request directory durability where supported. A filesystem rename and a local SQLite transaction cannot form a single power-loss guarantee. Exercise kills on either side of every checkpoint.

### 4A. Publish a verified stage where exclusive rename works

1. Revalidate the complete scan evidence, user selection, target vacancy, allowed names, protected paths, capacity and unique marker. Resolve relative to authorised directory handles where available. Reject links, reparse points, case or Unicode collisions and files too large for the target.
2. Open the regular source safely. Capture identity, size and timestamps before reading. Journal the intended stage, create it exclusively beside the destination and stream once with SHA-256, bounded memory, partial-write handling and cancellation. Compare against a reviewed source hash when present. Check the open source and its current path again for changes.
3. Flush, close, reopen safely, check temporary identity, size and full SHA-256. Preserve timestamps where supported. Persist the verified hash and intent to publish. Revalidate device, roots, source and target preconditions at commit. Hold or pin the verified object where possible.
4. Use a narrow, asynchronous native adapter for the platform operation below. Verify that the resulting name refers to the staged object at the expected size. When identity is weak or changes on rename, read and verify the final content again before recording success. If provenance remains unclear, keep the file and require review. Never remove a late arrival.
5. Persist success and ownership together, then publish progress. After publication, finish reconciliation even if cancellation arrives. Stop before the next file.

| Platform | Exclusive publication candidate | Qualification |
| --- | --- | --- |
| macOS | [Exclusive rename capability](https://developer.apple.com/documentation/foundation/urlresourcekey/volumesupportsexclusiverenamingkey) and [renameatx_np with RENAME_EXCL](https://github.com/apple-oss-distributions/xnu/blob/main/bsd/man/man2/rename.2) | Check both validity and support bits for VOL_CAP_INT_RENAME_EXCL. Test the actual filesystem driver and volume. Treat unsupported flags as unavailable. |
| Linux | [renameat2 with RENAME_NOREPLACE](https://www.man7.org/linux/man-pages/man2/rename.2.html) | Exercise VFAT and [exFAT](https://github.com/torvalds/linux/blob/master/fs/exfat/namei.c) on mounted test images. Kernel and driver support vary. |
| Windows | [MoveFileExW](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-movefileexw) on the same volume with replacement and cross-volume copy disabled | Validate handle sharing, reparse checks, case collisions and a competing creator on NTFS, FAT32 and exFAT. |

Keep native code behind a small typed interface with explicit success, collision, unsupported and uncertain failure results. Package and load-test in Electron on each architecture. No shell per song. [Ordinary Node rename](https://nodejs.org/api/fs.html#fsrenameoldpath-newpath-callback) can replace an existing path, even following a vacancy check. Hard links are unsuitable as a universal removable-media requirement.

On a definitive unsupported result with the verified stage intact, recheck space and device identity before using the existing exclusive-copy fallback. If the slower method does not fit, stop and replan. On a collision, permission error, disconnect or uncertain result, stop and reconcile. Never retry with an overwriting operation. Record the chosen path for diagnostics. Keep progress and throughput histories separate by method once multiple methods ship.

### 4B. Single write to a vacant path on volumes without exclusive rename

**Proposed change to §5.4 steps 3–6.** Allow a journalled, exclusively created final file to serve as the uncommitted copy for a new outbound addition only. The current fallback can already expose a partial song during its second write. Direct creation exposes the name from the first write and lengthens this window. The advantage is one player write, one flush and one full player read. A partial file may be visible to a player after a crash. Do not assume hidden attributes are honoured.

1. Require a known local mass-storage backend with tested exclusive creation, a vacant authorised path, all existing identity and freshness checks and a journal that can represent an incomplete final file. Exclude imports, updates, restorations, removals and backups. Keep automatic additions on the established path until this method is separately qualified.
2. Durably record intent before opening. Create exclusively with no link following, never truncate or reopen an existing name for writing. If another process wins, keep its file and stop. Record the opened object's identity before the first byte. A crash in this gap leaves an ambiguous file for review.
3. Hash the source while writing in bounded chunks, handle short writes, flush and recheck source identity and size. Record the actual digest and byte count before final verification. Read back the same destination through the owned handle and compare size and SHA-256. Recheck that the authorised name still refers to the same file and device. Commit ownership and journal together. No second staging copy or second write.
4. After an interruption, classify journalled incomplete paths before ordinary comparison. Prevent adoption, imports and automatic retries for those paths. Offer cleanup and retry only when ownership is demonstrable. With unreliable IDs after a remount, preserve the file and offer an explicit reviewed resolution that keeps the existing bytes. A path, matching prefix, timestamp or size alone is insufficient. Never append blindly to a partial file.
5. Test a power cut after exclusive creation, mid-chunk, after flush, after verification and around the database commit. Replace the partial file with an unrelated same-sized file before recovery. It must survive cleanup. Reject this method on any backend where a competing file can be overwritten or an incomplete file can be reported as synchronised.

### 5. Reduce repeated scans and protect the other operations

- Persist bounded hash evidence per root, profile, volume identity, path and reliable file metadata. Populate it from verified transfers. Invalidate on replacement, ambiguity, coarse or missing change evidence, incomplete scans and mount changes. Never use a cached hash alone for an overwrite, adoption or removal. Compare hashes when the evidence demands it. Reuse directory enumeration within a validated generation, retain a freshness check after review and revalidate each affected file at use. Avoid a second content pass for a new song with a vacant destination.
- Preserve a complete inventory of device-only content. Compare equivalent paths safely. Treat identical hashes elsewhere as possible duplicates for explicit review, never infer deletion or ownership. Keep automatic sync limited to eligible vacant outbound additions.
- Reuse the verified addition writer for explicitly approved incoming files in the authorised Incoming subtree, with independent library capacity and recovery roots. Never overwrite or delete master music.
- Handle managed updates and removals separately. Rehash the approved original, preserve a verified rollback copy, and avoid unlinking a path after a separate check. Move the original exclusively to an owned recovery location where supported, then verify the moved identity and content before proceeding. Preserve an unexpected version and stop on mismatch. Restore only into a vacant path. Keep destructive actions disabled on any backend that cannot meet these checks.
- Simulate actual peak allocations in order. Account for stage, fallback second file, retained original, backups, per-volume allocation rounding, reserve and unrelated content. Count no space release until measured. Recheck free space at each write boundary and after fallback selection.
- List recovery immediately from local metadata. Page long lists, bound content checks and allow one reviewed cleanup of all provably safe items. Keep unverifiable items visible with an actionable explanation.

### 6. Ship only after these gates pass

| Gate | Evidence required |
| --- | --- |
| I/O budget | On the exclusive path with reliable identity, exactly one source pass, one player write and one player verification read for a new file. Count any additional verification on weaker filesystems separately. An unchanged second sync writes zero song bytes. |
| Responsiveness | Show the current stage immediately, report real progress at most a few times per second, keep cancellation available and flag prolonged periods with no new bytes. Show no invented ETA. Target under 200 ms for local UI feedback. |
| Correctness | Byte-for-byte comparison independent of the engine, untouched firmware and master sentinels, no duplicate operations, no false completion or silently lost backups. Test unapproved operations, cold and warm caches and a 50,000-file inventory. |
| Faults | Inject short writes, ENOSPC, read errors, failed flushes, source mutations, target races, symlink swaps, different devices at the same path, cancellation and process death at each boundary. Test unsupported rename, unreliable file IDs, FAT32 size limits, Unicode, timestamps and recovery with legacy journals. |
| Platforms | Run native integration and packaged Electron tests on macOS, Windows and Linux. Record filesystem and actual method for every run. A host filesystem pass does not qualify removable FAT media. Use disposable images first, then separately authorised sacrificial media. |
| Rollout | Compare against the baseline and simple copy. Publish measured timings and remaining limitations. Enable by verified capability, first for manual additions, then automatic additions and incoming copies, then reviewed updates and removals. Retain the previous safe path as a rollback option for new jobs. Recover existing jobs with their recorded method. |

The proposal retains full verification and leaves live jobs on their original engine. It includes no public binary release.

# Synchronisation contract

The normative contract is section 5 of the product specification. The implementation uses:

- `L`: current master evidence for a relative path;
- `D`: current device evidence at that path;
- `B`: last successfully verified shared baseline, when present;
- `Selected`: persistent per-device folder/file rules;
- `Managed`: a completed verified app operation or explicit adoption;
- `Unknown`: incomplete scan, invalid identity, unreadable content or insufficient evidence.

The planner is pure and deterministic for the same evidence and rules. It never turns a missing master scan into device deletion evidence. It keeps outbound additions, incoming imports and managed removals as separate operation types. Incoming copies are opt-in for the current plan and never overwrite the master in v1.

The executor checks the approved roots, live mount, marker, file evidence and space. It streams and hashes in a worker, flushes and verifies the destination bytes. On capable filesystems RockSync publishes the verified stage with an exclusive move. Manual additions on FAT-family volumes without that capability can create an exclusively owned final file directly, under §5.4.1. Other copies retain the verified fallback. Managed replacements and removals require an exclusive move of the original into recovery storage. A rollback file continues to occupy space.

On macOS a separate worker checks the exact kernel mount, its read-only flag and the volume UUID reported by Disk Arbitration. A bounded `diskutil` lookup covers mounted filesystems without a usable UUID in that description. Transfer checkpoints wait for any active discovery. A failed enumeration gets one fresh attempt. An observed removal, replacement, read-only change, duplicate ID or unresolved check invalidates the reviewed plan even if the original volume returns.

SQLite records ownership and completion in one transaction. A graceful stop between files pauses automatic copying for that player. A retry always uses a fresh plan. Recovery preserves ambiguous files and asks for individual review. If a partial song remains at the intended path, inspect it and move it aside before retrying. RockSync never appends to it.

`.rockbox`, system/hidden paths, symlinks/reparse points, special files, unsafe names and anything outside explicit roots are protected. Master-library deletion is not an operation.

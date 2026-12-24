# Synchronisation contract

The normative contract is section 5 of the product specification. The implementation uses:

- `L`: current master evidence for a relative path;
- `D`: current device evidence at that path;
- `B`: last successfully verified shared baseline, when present;
- `Selected`: persistent per-device folder/file rules;
- `Managed`: a completed verified app operation or explicit adoption;
- `Unknown`: incomplete scan, invalid identity, unreadable content or insufficient evidence.

The planner is pure and deterministic for the same evidence and rules. It never turns a missing master scan into device deletion evidence. It keeps outbound additions, incoming imports and managed removals as separate operation types. Incoming copies are opt-in for the current plan and never overwrite the master in v1.

Every future executor operation must revalidate profile identity, root containment, source fingerprint, destination precondition, scan generation and current capacity immediately before commit. A transfer is successful only after the temporary file is flushed, read back and SHA-256 verified, then committed with no-clobber semantics and recorded in the journal.

`.rockbox`, system/hidden paths, symlinks/reparse points, special files, unsafe names and anything outside explicit roots are protected. Master-library deletion is not an operation.

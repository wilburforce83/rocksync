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

Persistence uses Electron's bundled Node `node:sqlite` `DatabaseSync` API, avoiding a separate native SQLite addon while retaining transactional local storage. The main process owns the transfer session and writing connection. One worker performs bulk reads, SHA-256 hashing, writes and native exclusive moves with a 1 MiB buffer. The main process opens and closes the authorised handles, validates mounted roots and commits verified ownership together with each journal entry. Locks cover both profile and volume. See the [transfer audit](transfer-engine-rewrite.md) for publication and recovery behaviour.

Album organisation has two separate approvals. The main process reads tags only on request and issues single-use preview IDs. A library move records intent before the exclusive directory rename, then updates selections and queues work for each profile with managed copies in one SQLite transaction. An interrupted operation checks the original and destination and compares the inventory before completing a checkpoint. An ambiguous layout needs inspection.

The device review checks the mount, marker and managed hashes before each folder rename. A matching destination can be relinked after interruption. Both paths stay out of normal sync operations until the player checkpoint commits. On macOS exFAT, where exclusive renaming is unavailable, the organiser reserves an empty directory with exclusive creation and verifies its identity before renaming over it. This fallback is restricted to whole directories.

Electron is configured with context isolation, renderer sandboxing, disabled Node integration, local packaged resources and restrictive CSP. No network service or remote UI is required for core operation.

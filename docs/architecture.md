# Architecture

RockSync is a modular monolith with a trusted Electron main process and a deliberately narrow preload bridge.

```text
React renderer (UI state only)
        │ typed contextBridge methods/events
Preload (narrow API surface)
        │ validated IPC
Main process ── SQLite repository
        ├── library/device scanners
        ├── pure domain: selection, compare, capacity, plan
        └── sync executor (M3): path guards, streaming copy, journal/recovery, cancellation
```

The renderer never receives general-purpose filesystem or shell access. It requests a folder through the native dialog, passes validated profile IDs, and renders structured scan/plan results. Main-process handlers validate sender, IDs and schema before invoking domain or filesystem services.

The domain uses relative paths and content evidence, never absolute paths as identity. SQLite stores local profiles, rules, scan generations and verified ownership/baseline records. Device markers are small identity hints inside an explicitly authorised music root, not authoritative manifests.

Persistence uses Electron's bundled Node `node:sqlite` `DatabaseSync` API, avoiding a separate native SQLite addon while retaining transactional local storage. The main process owns the transfer session and writing connection. One worker performs bulk reads, SHA-256 hashing, writes and native exclusive moves with a 1 MiB buffer. The main process opens and closes the authorised handles, validates mounted roots and commits verified ownership together with each journal entry. Locks cover both profile and volume. See the [transfer audit](transfer-engine-rewrite.md) for publication and recovery behaviour.

Electron is configured with context isolation, renderer sandboxing, disabled Node integration, local packaged resources and restrictive CSP. No network service or remote UI is required for core operation.

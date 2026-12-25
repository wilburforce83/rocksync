# RockSync

RockSync is an independent, offline-first desktop utility for synchronising a folder-based music library with mounted Rockbox-compatible storage.

> RockSync is an independent project for users of Rockbox-compatible devices. It is not affiliated with or endorsed by the [Rockbox project](https://www.rockbox.org/).

The application is deliberately file-first: the master library remains authoritative, device selections are per profile, every write is previewed as a plan, and incoming or destructive operations require explicit approval. It does not install firmware, edit Rockbox databases, stream music, use cloud accounts or send telemetry.

## Development status

This repository has completed the core M0–M3 work and the M4a pre-alpha hardening pass. The current build has a functional Electron shell, read-only library/device scanning, persistent device profiles and selection rules, a bespoke RockSync-branded two-pane workbench, immutable evidence-bound plans, guarded execution with verified copies and recovery backups, interruption journals, cancellation, recovery review, and safe-add-only automatic synchronisation. Cross-platform CI and physical-device validation remain evidence gates rather than support claims.

Hardware support is not claimed until the documented physical-device matrix has been run on backed-up sacrificial media.

## Choosing music and stopping a large sync

Expand an artist, album or disc in either pane to reach its songs. A folder checkbox selects the whole branch, including future files. Uncheck a subfolder or song to make an exception. Clicking the parent again replaces those exceptions. A mixed checkbox means some descendants are selected. The player remembers its own selection.

The library shows **On device** in green for complete folders and **Partially on device** in red for incomplete ones. This compares the last complete scans by relative path, size and any available hashes, including supported companion files. It updates after committed copies. A badge describes the inventory. RockSync still checks contents before synchronising. On the right, shared items control the same selection. Device-only items can be marked for import and require a separate review.

Use **Stop after this file** to finish the current item. Wait for the stopped message, then eject the player through your operating system. Reconnect, select the player and choose **Resume sync**. RockSync rebuilds the plan, checks what is already present and asks again about imports and destructive changes. **Cancel** interrupts the current copy and may require recovery. **Copy new selections automatically** is an opt-in setting for each player. A stopped player stays paused across restarts.

## Run locally

Use Node.js 24, Python and a native C++ build toolchain for node-gyp. The test, start, package and make commands build the local Node-API adapter for the host platform.

```sh
npm install
npm run check
npm start
```

Useful commands:

```sh
npm test              # unit and integration tests
npm run typecheck     # strict TypeScript check
npm run lint          # Oxlint and formatting check
npm run package      # package a local unsigned development build
npm run make         # build platform makers available on this host
npm run test:e2e:gui # Electron GUI smoke suite with synthetic fixtures
npm run test:e2e:package # test the local ASAR after packaging
npm run checksums -- <package-directory> # SHA-256 checksums for a local package only
```

All automated tests use generated temporary directories. Physical-device support is not claimed, and any device trial requires owner approval, a verified backup and sacrificial media. The UI requires a reviewed plan and explicit approval for writes; unknown, conflicting and destructive operations remain blocked by default.

## Licence and assets

RockSync source is released under GNU GPL version 3 or later. See [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). The visual identity, icon and CSS are original project work; Rockbox names are used only to describe compatibility.

## Documentation

- [Product specification](docs/product-specification.md)
- [Implementation plan](docs/implementation-plan.md)
- [Architecture](docs/architecture.md)
- [Synchronisation contract](docs/sync-contract.md)
- [Transfer engine, benchmarks and validation limits](docs/transfer-engine-rewrite.md)
- [Testing and supported matrix](docs/testing.md)
- [Implementation audit](docs/implementation-audit.md)
- [Physical-device acceptance procedure](docs/physical-device-acceptance.md)
- [Branding and licences](docs/branding-and-licenses.md)
- [Pre-alpha release preparation](docs/release-preparation.md)

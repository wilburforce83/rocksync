# RockSync

RockSync is an independent, offline-first desktop utility for synchronising a folder-based music library with mounted Rockbox-compatible storage.

> RockSync is an independent project for users of Rockbox-compatible devices. It is not affiliated with or endorsed by the [Rockbox project](https://www.rockbox.org/).

The application is deliberately file-first: the master library remains authoritative, device selections are per profile, every write is previewed as a plan, and incoming or destructive operations require explicit approval. It does not install firmware, edit Rockbox databases, stream music, use cloud accounts or send telemetry.

## Development status

This repository has completed the M0–M2 development milestones. The current build has a functional Electron shell, read-only library scanning, mounted-volume discovery, persistent device profiles and selection rules, a bespoke two-pane workbench, immutable plans and a guarded execution engine with verified copies, journal state and recovery backups. M3 remains focused on remount/recovery integration, packaging and broader platform validation.

Hardware support is not claimed until the documented physical-device matrix has been run on backed-up sacrificial media.

## Run locally

Requires Node.js 24 or a compatible current LTS toolchain.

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
```

All automated tests use generated temporary directories. Physical-device support is not claimed, and any device trial requires owner approval, a verified backup and sacrificial media. The UI requires a reviewed plan and explicit approval for writes; unknown, conflicting and destructive operations remain blocked by default.

## Licence and assets

RockSync source is released under GNU GPL version 3 or later. See [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). The visual identity, icon and CSS are original project work; Rockbox names are used only to describe compatibility.

## Documentation

- [Product specification](docs/product-specification.md)
- [Implementation plan](docs/implementation-plan.md)
- [Architecture](docs/architecture.md)
- [Synchronisation contract](docs/sync-contract.md)
- [Testing and supported matrix](docs/testing.md)
- [Branding and licences](docs/branding-and-licenses.md)

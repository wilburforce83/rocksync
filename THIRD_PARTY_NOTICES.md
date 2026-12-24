# Third-party notices

RockSync is independent software and does not include Rockbox source, firmware, themes, logos or music files.

Runtime and development dependencies are installed from npm and are pinned in `package-lock.json`. Their package metadata and licence files are available in the installed package tree and should be regenerated when dependencies change.

| Dependency | Licence | Use |
|---|---|---|
| Electron | MIT | Desktop runtime |
| Electron Forge and makers | MIT | Packaging lifecycle and platform archives/installers |
| React / React DOM | MIT | Renderer UI |
| Vite / `@vitejs/plugin-react` | MIT | Build tooling |
| TypeScript | Apache-2.0 | Type checking and compilation |
| Vitest | MIT | Tests |
| Node.js `node:sqlite` (bundled by Electron) | Node.js project licence | Local SQLite persistence without a separate native addon |
| drivelist | Apache-2.0 | Mounted-volume enumeration |
| Zod | MIT | Runtime validation |
| Electron Fuses | MIT | Packaged runtime hardening |

This table is a project-level summary, not a substitute for the exact notices distributed by dependencies. Before a release, run the dependency licence audit and update this file with any transitive notices required by the chosen packaging process.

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
| Node.js `node:sqlite` (bundled by Electron) | Node.js/Electron runtime notices | Local SQLite persistence without a separate native addon |
| Electron Squirrel Startup | Apache-2.0 | Windows installer lifecycle hook |
| drivelist | Apache-2.0 | Mounted-volume enumeration |
| node-addon-api | MIT | Node-API headers for drivelist and the RockSync exclusive move adapter |
| node-gyp | MIT | Native build tooling |
| bindings and file-uri-to-path | MIT | Loading the packaged native drive module |
| music-metadata, strtok3, @tokenizer/token, token-types, media-typer, @borewit/text-codec, win-guid | MIT | Local audio tag reading |
| ieee754 | BSD-3-Clause | Binary format decoding |
| Zod | MIT | Runtime validation |
| Electron Fuses | MIT | Packaged runtime hardening |

The [tag reader licences](docs/tag-reader-licences.txt) accompany the packaged application. The packaged archive includes `runtime-licences.txt` with the notices for React, React DOM, Scheduler, Zod, Electron Squirrel Startup, debug and ms. Electron and Chromium notices accompany the runtime.

This table is a project-level summary, not a substitute for the exact notices distributed by dependencies. Before a release, run the dependency licence audit and update this file with any transitive notices required by the chosen packaging process.

The RockSync branding under `assets/branding/` is original project work and is not a third-party asset. No public executable or generated package is included in this source repository.

The production dependency audit run on 24 December 2026 found only GPL-3.0-or-later for this project and permissive MIT, Apache-2.0, BSD, ISC and MIT/WTFPL alternatives in the runtime dependency tree. These are compatible with this GPL-3.0-or-later application; no Rockbox code, GPL-2.0-only code or unlicensed asset is bundled. Regenerate the exact transitive result whenever the lockfile changes.

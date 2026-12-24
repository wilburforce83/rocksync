# Pre-alpha release preparation

This repository is source-only. No GitHub Release, release tag or public executable is created by the M4a work. Executable packaging is a local/CI verification step until the owner explicitly approves a release.

## Local package and checksum procedure

On the target operating system:

```sh
npm ci
npm run check
npm run package
npm run checksums -- out/RockSync-darwin-arm64  # replace with the actual Forge output directory
```

`npm run checksums -- <directory>` writes `SHA256SUMS.txt` inside the specified package directory. Do not commit the package directory or its checksums to this source-only repository. The generated checksum file is intended for a separately approved release workflow.

Forge uses the original RockSync icon assets in `assets/branding/generated/`. macOS `.icns`, Windows `.ico` and Linux SVG identity assets are present in source. Builds are unsigned and should be labelled as unsigned development builds; no signing identity or notarisation credentials belong in this repository.

## Before any public executable release

1. Re-run the full dependency licence and vulnerability audit, including transitive development dependencies. Runtime audit is currently clean; the development Electron Forge chain still reports a `tar` advisory and must be reviewed before distributing packaged artifacts.
2. Verify the exact source commit, package version, platform/architecture and SHA-256 file against the build output.
3. Run the three-host GitHub Actions matrix and record all GUI and packaging jobs as passed.
4. Complete the owner-gated Sansa Clip Zip and Innioasis Y1 procedure on backed-up sacrificial storage, including FAT32/exFAT evidence where applicable.
5. Review the audit for unresolved data-safety issues and obtain explicit approval for a release tag and executable publication.

No secrets, personal paths, real music, physical-device markers or private requirement attachments may be included in a public artifact.

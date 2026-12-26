# Pre-alpha release preparation

The repository publishes source and explicitly labelled unsigned pre-release packages. The release workflow runs on a version tag and builds each package on its native GitHub Actions runner.

## Local package and checksum procedure

On the target operating system:

```sh
npm ci
npm run check
npm run package
npm run checksums -- out/RockSync-darwin-arm64  # replace with the actual Forge output directory
```

`npm run checksums -- <directory>` writes `SHA256SUMS.txt` inside the specified package directory. Package directories and checksums stay out of the source repository. The release workflow attaches platform packages to the GitHub release.

Forge uses the original RockSync icon assets in `assets/branding/generated/`. macOS `.icns`, Windows `.ico` and Linux SVG identity assets are present in source. Builds are unsigned and should be labelled as unsigned development builds; no signing identity or notarisation credentials belong in this repository.

## Release workflow

1. Run the full dependency licence and vulnerability audit, including transitive development dependencies.
2. Verify the source commit and package version.
3. Push a version tag such as `v0.1.0-alpha.4`.
4. The native three-host workflow runs type checking, the runtime audit and package creation on macOS, Windows and Linux.
5. The publish job creates a GitHub pre-release with the macOS ZIP, Windows installer and Linux DEB package. It records the unsigned status and known Windows testing limitation.

Windows package creation and hosted smoke tests do not replace physical Windows testing. No release claims physical-device support. No secrets, personal paths, real music, physical-device markers or private requirement attachments may be included in a public artifact.

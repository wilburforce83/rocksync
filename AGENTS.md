# AGENTS.md

## Project guardrails

- Treat `RockSync_Product_and_Technical_Specification.md` and the public copy in `docs/product-specification.md` as authoritative.
- Never use a real music library, connected player, raw disk or firmware directory as a test fixture.
- The renderer is untrusted UI code. Filesystem access, device identity and sync authorisation belong in the main process and domain/executor layers.
- Never make master-library deletion a supported operation. Incoming copies require a current explicit approval.
- Use British English in user-facing copy and commit messages.
- Do not add network calls, telemetry, remote UI resources, album art, music files or device markers to the repository.

## Verification

Run `npm run check` before a milestone commit. For packaging, use `npm run package`; do not describe an artifact as signed or hardware-tested unless that was actually verified.

## Repository hygiene

Keep local SQLite databases, generated fixtures, Electron output and personal paths out of Git. Use synthetic byte fixtures only.

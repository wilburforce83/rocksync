# Contributing to RockSync

Contributions are welcome, subject to the safety contract in the product specification. Use synthetic fixtures and temporary directories for tests; never include music, user paths, device markers, database files or firmware content.

Before opening a change:

1. Read `AGENTS.md`, `docs/sync-contract.md` and the relevant acceptance criteria.
2. Add or update tests for planner, path, capacity, recovery or UI behaviour.
3. Run `npm run check` and report platform-specific checks separately.
4. Use British English in documentation and commit messages.

Changes that make a write less conservative, expose arbitrary filesystem access to the renderer, or add a third-party asset need explicit design and licence review.

# Implementation plan mapped to the specification

The implementation follows the specification milestones and keeps the sync engine independent from Electron UI code.

## M0 — safe public scaffold

Status: complete.

- Repository, GPL-3.0-or-later metadata, public documentation and CI: `REL-01`, `CI-01`.
- Strict TypeScript, typed IPC boundary and Electron security defaults: `UI-01`, `PLAN-02`.
- Pure domain contracts, selection inheritance, comparison and capacity foundations: `SEL-01`, `CMP-01`, `CAP-01`, `PLAN-01`.
- Synthetic fixture policy and unit-test harness: section 10.1.

Gate: no device or library write code is reachable from the initial renderer.

## M1 — read-only desktop utility

Status: complete.

- Library folder selection and incremental read-only scan: `LIB-01`, `LIB-02`.
- Mounted-volume discovery and read-only Rockbox indicator: `DEV-01`.
- Per-profile selection rules and persisted local state: `SEL-01`, `SEL-02`, `DEV-04`.
- Two-pane tree, search, keyboard selection and live capacity estimate: `UI-01`, `CAP-01`.

Gate: scan failures remain unknown and cannot be treated as deletion evidence.

## M2 — planner and safety engine

Status: complete.

- SQLite migrations, scan generations and verified baselines: `CMP-02`, `PLAN-03`.
- Complete comparison matrix and immutable plans: `CMP-01`, `CMP-02`, `PLAN-01`.
- Protected roots, collision checks, allocation-aware capacity and peak-space checks: `PLAN-02`, `CAP-02`.
- Verified temporary copy, no-clobber commit, journal and explicit import/update/removal: `SYNC-01`–`SYNC-06`, `RB-01`.

Gate: fixture integration tests pass for the implemented normative rows before any physical-media trial is considered. Remaining matrix expansion is tracked as follow-up work.

## M3 — recovery and device integration

Status: implementation complete locally; Linux and Windows hosted CI passed, while the hosted macOS job remains queued; physical evidence is pending.

- Remount/detach identity checks, cancellation and app-owned recovery journal: `DEV-02`, `DEV-03`, `SYNC-06`.
- Safe-add-only auto-sync opt-in and polling: `SYNC-07`.
- Device-content tree, keyboard tree actions and progress/cancel status: `UI-01`.
- Native packaging matrix workflow: `CI-01`, `REL-01`.

Gate: GitHub Actions must pass on all three OS families; the current run has passed Linux and Windows but has not yet executed macOS. Physical tests require owner approval, backed-up sacrificial media and an explicit recorded matrix result.

## M4a — pre-alpha hardening and identity

Status: implementation complete in source and fixtures; local packaging and core hosted checks pass, while hosted Electron GUI startup remains unverified because `app.whenReady()` stalls on the current runners. Physical-device testing remains explicitly stopped.

- Recovery centre, verified restore/cleanup and redacted log export: `SYNC-03`, `SYNC-04`, `SYNC-06`, `LOG-01`.
- Native macOS/Linux/Windows volume identity adapters and persistent scan/profile settings: `DEV-03`, `DEV-04`, `DEV-05`.
- Allocation-unit-aware device/master capacity, temporary/rollback peak accounting and approval boundaries: `CAP-01`–`CAP-03`, `SYNC-05`.
- RockSync visual identity, bespoke desktop CSS, About dialog, themes, keyboard/focus affordances, review grouping and resizable panes: `UI-01`.
- Electron GUI smoke workflow, 50k synthetic scan benchmark, packaging icon/checksum preparation and audit documentation: `CI-01`, `REL-01`.

Gate: all final source checks pass; all three hosted CI jobs must be inspected after the final push. No physical player or real library may be written without explicit owner approval.

## M4/M5 — release gates

Status: planned.

- Alpha packaging, checksums, limitations and signing status: `REL-01`.
- P0/P1 acceptance evidence, accessibility review, physical-device matrix and release documentation.
- No stable v1 claim without the full matrix and recovery evidence.

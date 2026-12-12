# Optimize Remaining Effects Implementation Plan

> Execute this plan in the current `codex/optimize-other-effects` worktree. Water and Shadows are out of scope.

**Goal:** Reduce CPU and GPU work in Fireflies, Garden, Ink, and Sand while preserving their visible behavior and detail, then publish the verified commit to GitHub Pages.

**Architecture:** Optimize each effect at its measured hot path. Fireflies should keep exact neighbor interactions while limiting pair candidates spatially; Garden should reduce repeated scene work without losing animated/falling petals; Ink should reduce solver work only if visual behavior remains stable; Sand should update sparse active dissolve cells instead of scanning the full grid each frame. Keep shared stage behavior untouched.

**Tech Stack:** TypeScript, Three.js/WebGL, Node test runner, Playwright.

## Tasks

- [x] Fireflies: test exact pair membership, add uniform-grid neighbor iteration, reuse per-frame palm positions, compare synthetic behavior/perf.
- [x] Garden: cache repeated plant path and ribbon work; preserve flower opening, wilting, falling petals, and leaf shadows; visually inspect representative output.
- [x] Ink: reduce the warm-started pressure solver to 12 even iterations; visually check swirls, smoke trails, and pinch drops across modes.
- [x] Sand: test a sparse active-cell list for idempotent insertion and compaction; use it for dissolve updates while clearing removed cells.
- [ ] Integration: add focused checks to `test:perf`, run build and tests, browser smoke and per-effect profiling, review that Water/Shadows are untouched, commit, push `main`, and verify Pages + CI.

## Acceptance

- `npm run build`, `npm run test:perf`, and `npm run smoke` pass on the final commit.
- No edits to `water.ts`, `shadows.ts`, or shared stage rendering.
- Browser checks cover the four updated effects with representative gestures and no runtime errors.
- The deployed Pages entry point and the four lazy-loaded bundles resolve successfully.

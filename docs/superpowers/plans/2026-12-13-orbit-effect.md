# Orbit Effect Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox syntax for tracking.

**Goal:** Add the interactive Orbit effect as the seventh public demo and publish it to GitHub Pages.

**Architecture:** Keep force, burst, and clap-detection math in a small pure TypeScript module using typed arrays. Render the 512 particles in one Three.js point cloud, and connect gestures through the existing `Demo`/`Stage` interfaces without changing those interfaces.

**Tech Stack:** TypeScript, Three.js, Node test runner, Playwright smoke.

**Spec:** `docs/superpowers/specs/2026-12-13-orbit-design.md`

## Global Constraints

- Add no dependencies and do not change `Demo` or `DemoCtx`.
- Do not modify the existing Water or Shadows implementations.
- Keep camera/video visible and layer Orbit around the existing person cutout.
- Use exactly 512 particles; clamp simulation `dt` to 0.05 seconds.
- Use the approved gesture mapping and 1.2-second supernova cooldown.

## Review Focus

- Coincident particle and gravity-well positions: forces remain finite and bounded (Task 1).
- Zero, negative, non-finite, and long frame deltas: particle state remains finite (Task 1).
- Slow hand convergence and repeated fast convergence during cooldown: only an eligible clap bursts (Task 1).
- Hand loss while a well is active: the well fades out without teleporting particles (Task 2).
- Mouse/touch synthetic controls and missing camera: route still renders and remains interactive (Task 3).

---

### Task 1: Orbit physics

**Files:** Create `src/demos/orbit-physics.ts`; create `scripts/orbit-physics.test.mjs`; modify `package.json`.

**Interfaces:** Export `OrbitParticles` with `x`, `y`, `vx`, `vy`, `phase: Float32Array`; `GravityWell` with `x`, `y`, `strength: number`; `gravityStrengthForGesture(gesture: string): number` (open `1.8`, fist `-1.8`, all other gestures `0`); `stepOrbit(particles: OrbitParticles, wells: readonly GravityWell[], dt: number): void`; `burstOrbit(particles: OrbitParticles, x: number, y: number, impulse: number): void`; and `ClapDetector.update(distance: number, time: number): boolean` plus `ClapDetector.trigger(time: number): boolean` for pointer pinch.

- [x] Write failing tests for attraction vs. repulsion direction, burst direction, bounded finite updates for `dt` at 0/negative/large values and coincident coordinates, and clap threshold/cooldown.
- [x] Run `node --experimental-strip-types --test scripts/orbit-physics.test.mjs`; confirmed the stub failed 4 behavior assertions.
- [x] Implement the typed-array physics and detector with the spec thresholds, bounded velocity, and deterministic burst directions.
- [x] Re-run the focused test; physics cases pass, including gesture mapping and exact well fade timing.
- [x] Add the test file to `test:perf` and run `npm run test:perf` (22/22 pass in final run).
- [x] Commit as `Add tested Orbit particle physics` (`6224395`).

### Task 2: Orbit rendering and gesture loop

**Files:** Create `src/demos/orbit.ts`; modify `src/demos/orbit-physics.ts` and `scripts/orbit-physics.test.mjs` for tested gesture mapping.

**Interfaces:** Consume `stepOrbit`, `burstOrbit`, and `ClapDetector` from Task 1; export `orbit(): Demo` for the registry.

- [x] Render 512 seeded particles and a central star using a single dynamic `THREE.Points` geometry with glow shader and existing bloom.
- [x] Implement idle elliptical motion, at most two hand wells, smooth 0.35-second well fade, open-palm attraction, fist repulsion, and the tested clap burst.
- [x] Set `needsBody: true`; layer the point cloud behind the person cutout and in front of it with the existing render-order pattern.
- [x] Implement disposal for geometry, buffers, materials, and any render targets; use no render target unless the final visual requires it.
- [x] Run `npm run build` and focused physics tests; clean typecheck and all 8 focused physics cases pass.
- [x] Commit as `Build the Orbit interactive effect` (`f7a784b`).
- [x] Address final review: handle pointer-captured click retargeting on the stage container, dispose the central star material, and assert click-triggered supernova in smoke.

### Task 3: Registration, preview, docs, and release

**Files:** Modify `src/effects.ts`, `src/demos/home.ts`, `scripts/orbit-entry.test.mjs`, `scripts/smoke.mjs`, `README.md`, `README_zh.md`, and `package.json`.

- [x] Write and run the entry test red; then register `{ id: 'orbit', title: 'Orbit', ... }` after the six public effects, with the approved gesture copy. The test passes with Orbit in seventh place.
- [x] Add an animated deep-space card preview matching the in-demo palette.
- [x] Document Orbit controls in both READMEs.
- [x] Run `npm run test:perf` (22/22), `npm run build`, and `npm run smoke`; all eight effect routes including Orbit rendered, the smoke assertion confirmed canvas click triggers a supernova, and no console/page errors were reported.
- [x] Review the final diff to ensure Water, Shadows, and shared stage behavior were not modified; `git diff --check` passes.
- [ ] Commit as `Add Orbit cosmic gravity effect` and push the verified commit to `main` to publish Pages.
- [ ] Confirm the Pages workflow succeeds and the live `#/orbit` route loads the current effect bundle.

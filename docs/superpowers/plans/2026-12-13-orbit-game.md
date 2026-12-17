# Orbit Mini-Game Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox syntax for tracking.

**Goal:** Add a 45-second score-and-survival game to Orbit, with the user's silhouette acting as the protected core and a real foreground/background relationship for game objects.

**Architecture:** Keep timer, scoring, combo, and shield transitions in a pure `orbit-game.ts` module. Integrate moving shards and collision with `BodyField` in `orbit.ts`; project each object through `Stage.toWorld` and render at the appropriate side of the existing person cutout. Draw game state on the existing HUD canvas.

**Tech Stack:** TypeScript, Three.js, existing Stage/body segmentation, Node test runner, Playwright smoke.

**Spec:** `docs/superpowers/specs/2026-12-13-orbit-game-design.md`

## Global Constraints

- Do not add dependencies or change `Demo`/`DemoCtx`.
- Keep the existing six effects and Orbit's hand gesture mappings intact.
- Run a 45-second round with three shield pips, a 2.2-second combo window, and a 1.2-second supernova cooldown.
- Keep the simulation frame-time-based and cap large deltas.
- Place far objects behind the person cutout and near objects in front, using `Stage.toWorld` for perspective.

## Review Focus

- Empty or stale body masks: fall back to the screen-center core without false collision damage.
- A hazard overlapping several body-mask samples in consecutive frames: apply one hit per invulnerability window.
- Game over/restart while click, clap, or hands are still active: reset score, combo, timer, entities, cooldowns, and pending input.
- Resize or aspect change while entities are in flight: preserve normalized screen position and correct perspective projection.
- Crossing the person's depth plane: swap render order once without duplicating or losing a shard.

---

### Task 1: Pure game state

**Files:** Create `src/demos/orbit-game.ts`, `scripts/orbit-game.test.mjs`; modify `package.json`.

**Interfaces:** Export `OrbitGameState`, `createOrbitGameState(bestScore?: number): OrbitGameState`, `advanceOrbitGame(state, dt): void`, `collectOrbitShard(state): number`, `damageOrbitCore(state): boolean`, and `finishOrbitGame(state): void`.

- [ ] Test countdown/45-second timer, 10-point catches, combo cap/reset, shield loss/invulnerability, and end conditions.
- [ ] Implement deterministic frame-time transitions and local best-score handoff.
- [ ] Run focused tests and `npm run test:perf`.
- [ ] Commit as `Add Orbit game state`.

### Task 2: Gameplay and silhouette collisions

**Files:** Modify `src/demos/orbit.ts`; create/extend focused integration coverage if the current browser harness supports it.

- [ ] Spawn capped cyan collectibles and magenta hazards from screen edges with normalized position and camera depth.
- [ ] Apply open-palm attraction, fist repulsion, palm catches, avatar-mask collision, hazard invulnerability, and clap supernova scoring/clear effects.
- [ ] Reset entities and queued input on restart; preserve the no-camera gesture mapping.
- [ ] Verify `BodyField.sample()` orientation agrees with mirrored stage coordinates; use center fallback only when no mask is present.
- [ ] Commit as `Add Orbit shard and hazard gameplay`.

### Task 3: Perspective, HUD, and release

**Files:** Modify `src/demos/orbit.ts`, `README.md`, `README_zh.md`, and smoke coverage.

- [ ] Project each game object with `Stage.toWorld(x, y, depth)` and perspective-scale its mesh; render objects behind/in front of `makeCutout(2)` based on depth.
- [ ] Draw countdown, timer, score, combo, shield pips, game-over summary, best score, and restart prompt on the HUD canvas.
- [ ] Update both README descriptions with the game objective and controls.
- [ ] Run tests, `npm run build`, and `npm run smoke`; inspect the Orbit screenshot for clear character occlusion and readable HUD.
- [ ] Review the final diff and commit as `Make Orbit a perspective-aware mini-game`.
- [ ] Publish to Pages and confirm the live route serves the new Orbit bundle.

# Orbit: Stardust Guard Game Design

## Intent

Turn Orbit from a free-play particle toy into a short, replayable hand-controlled game, while making the user's real silhouette a first-class part of both play and depth composition.

## Game loop

- A round begins after a 3-second countdown and lasts 45 seconds.
- Collect cyan star shards by pulling them into an open palm. Each catch awards 10 points times the current combo, up to x5. A catch within 2.2 seconds continues the combo.
- Magenta void shards drift toward the center of the visible person mask. Open palms attract nearby objects; fists repel them. A fast two-hand clap triggers the existing supernova, pushing nearby hazards away and clearing those in its radius for bonus points.
- A hazard that touches the current segmentation mask removes one of three shield pips. A short invulnerability window prevents repeated damage from overlapping hazards.
- The round ends at zero time or zero shield. Show score, best score (stored locally), and a tap/click-to-restart prompt.

## Controls

- Open palm: attract shards toward the palm; catch cyan shards by bringing them close.
- Fist: repel shards, especially void hazards near the silhouette.
- Two hands quickly together: supernova burst.
- No-camera mode retains the existing controls: right-drag attracts, hold `F` repels, click/tap bursts; click/tap restarts after the round.

## Perspective and occlusion

- Store game positions in normalized screen coordinates plus camera-space depth.
- Convert positions with `Stage.toWorld` at each object's depth; scale meshes by the matching perspective factor.
- Objects behind the user render before `Stage.makeCutout(2)`; objects in front render after it. Use one stable depth value per object, not random particle-level front/back assignment.
- Test hazard contact against `BodyField.sample()` when the mask is present. If no person mask is available, use the screen center as the fallback core.
- HUD remains on the existing HUD canvas and never inherits world perspective.

## Constraints

- Keep `Demo`, `DemoCtx`, existing effects, dependencies, and the 512-particle background system unchanged in contract.
- Reuse current hand tracking, body mask, Stage projection, and supernova detector.
- Use frame-time-based game timers and deterministic testable score/life transitions.
- Preserve readable controls without camera access.

## Out of scope

- Online leaderboards, audio, levels, account state, or new libraries.

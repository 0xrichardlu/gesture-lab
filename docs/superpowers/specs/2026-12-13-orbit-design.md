# Orbit Effect Design

## Intent

Add a playful, high-interaction seventh effect to Gesture Lab. A visitor should be able to steer a small cosmic scene with hand gestures and immediately see particles and orbiting bodies respond.

## Goals

- Blend an immersive deep-space look into the live camera image and person silhouette.
- Let open palms attract stardust, fists repel it, two open palms create a moving binary-star field, and a fast two-hand convergence trigger a supernova.
- Preserve the existing no-camera mouse/touch path: right-drag attracts, holding `F` repels, and click/tap triggers the supernova.
- Add an `Orbit` card and route after the existing six public effects.

## Non-goals

- No score, levels, goals, audio, or new dependencies.
- No changes to existing effects or the shared `Demo` contract.

## Approach

Use a pure CPU particle update over 512 typed-array particles and render with Three.js point sprites, shader glow, and the existing bloom pipeline. This keeps forces easy to test and works with the current WebGL rendering path. GPU-only simulation was considered but adds portability and debugging cost without improving this interaction.

## Behavior

- Particles idle in soft elliptical orbits around a central star.
- Each open palm becomes an attracting gravity well; each fist becomes a repelling well. Two open palms form a binary-star field; moving the hands moves both wells.
- When two palms approach within 0.14 frame heights while closing faster than 0.9 frame-heights per second, trigger one radial supernova burst and enforce a 1.2-second cooldown.
- The no-camera pointer maps right-drag to an open palm, `F` to a fist, and click/tap to the burst.
- The burst pushes particles outward; damping and the central field bring them back into the idle orbit. If hands disappear, their wells fade out over 0.35 seconds.
- Keep the camera image visible under the effect; render particles behind and in front of the person cutout. The deep-space palette uses dark navy, cyan, violet, and warm stellar highlights.

## Constraints and acceptance

- Keep `Demo` and `DemoCtx` unchanged and use existing tracking, pointer, stage, cutout, shader, and bloom facilities.
- The particle step clamps `dt` to 0.05 seconds and keeps velocity bounded so tab stalls cannot destabilize the scene.
- Unit tests cover force direction, finite state under edge `dt`, burst direction, and clap threshold/cooldown.
- `npm run test:perf`, `npm run build`, and `npm run smoke` pass; smoke opens `#/orbit` and exercises mouse gestures without browser errors.
- Update the English and Chinese README effect descriptions. After verification, publish to the existing GitHub Pages site.

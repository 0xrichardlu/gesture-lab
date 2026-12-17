import assert from 'node:assert/strict';
import test from 'node:test';
import { burstGlassOrbs, createGlassOrbs, MAX_CAPTURE, ringHome, stepGlassOrbs } from '../src/demos/orbit-glass.ts';

const run = (o, wells, seconds, dt = 1 / 60) => { for (let t = 0; t < seconds; t += dt) stepGlassOrbs(o, wells, dt); };
const allFinite = (o) => [o.x, o.y, o.vx, o.vy, o.theta, o.orbitPhase].every((a) => a.every(Number.isFinite));

test('ring orbs settle on their home ellipse', () => {
  const o = createGlassOrbs(72);
  for (let i = 0; i < o.n; i++) { o.x[i] += 0.3; o.y[i] -= 0.2; }
  run(o, [], 2);
  for (let i = 0; i < o.n; i++) {
    const h = ringHome(o, i);
    assert.ok(Math.hypot(o.x[i] - h.x, o.y[i] - h.y) < 0.02, `orb ${i} is off the ring`);
  }
});

test('an open palm gathers nearby orbs close to the hand within half a second', () => {
  const o = createGlassOrbs(72);
  const palm = { x: 0.35, y: 0.05, strength: 1.8 };
  run(o, [palm], 0.5);
  const held = [...o.owner].filter((k) => k === 0).length;
  assert.ok(held >= 8, `only ${held} orbs captured`);
  for (let i = 0; i < o.n; i++) {
    if (o.owner[i] !== 0) continue;
    assert.ok(Math.hypot(o.x[i] - palm.x, o.y[i] - palm.y) < 0.16, `held orb ${i} still far from the palm`);
  }
});

test('a hand holds at most MAX_CAPTURE orbs', () => {
  const o = createGlassOrbs(72);
  run(o, [{ x: 0, y: 0, strength: 1.8 }], 1);
  assert.ok([...o.owner].filter((k) => k === 0).length <= MAX_CAPTURE);
});

test('closing the hand releases the orbs back to the ring', () => {
  const o = createGlassOrbs(72);
  run(o, [{ x: 0.35, y: 0.05, strength: 1.8 }], 1);
  run(o, [{ x: 0.35, y: 0.05, strength: 0 }], 2.5);
  assert.ok([...o.owner].every((k) => k === -1));
  for (let i = 0; i < o.n; i++) {
    const h = ringHome(o, i);
    assert.ok(Math.hypot(o.x[i] - h.x, o.y[i] - h.y) < 0.03);
  }
});

test('a fist pushes nearby orbs away', () => {
  const o = createGlassOrbs(72);
  const fist = { x: o.x[0], y: o.y[0] + 0.02, strength: -1.8 };
  const before = Math.hypot(o.x[0] - fist.x, o.y[0] - fist.y);
  run(o, [fist], 0.15);
  assert.ok(Math.hypot(o.x[0] - fist.x, o.y[0] - fist.y) > before + 0.03);
});

test('a burst moves orbs outward', () => {
  const o = createGlassOrbs(72);
  const d0 = Array.from({ length: o.n }, (_, i) => Math.hypot(o.x[i], o.y[i]));
  burstGlassOrbs(o, 0, 0, 2.2);
  run(o, [], 0.08);
  const out = d0.filter((d, i) => Math.hypot(o.x[i], o.y[i]) > d).length;
  assert.ok(out > o.n * 0.8, `${out}/${o.n} moved outward`);
});

test('state stays finite for odd time steps', () => {
  const o = createGlassOrbs(72);
  for (const dt of [0, Number.NaN, -1, 10, 1e-6]) stepGlassOrbs(o, [{ x: 0.1, y: 0, strength: 1.8 }, { x: Number.NaN, y: 0, strength: -1.8 }], dt);
  burstGlassOrbs(o, Number.NaN, 0, 2);
  burstGlassOrbs(o, 0, 0, Infinity);
  assert.ok(allFinite(o));
});

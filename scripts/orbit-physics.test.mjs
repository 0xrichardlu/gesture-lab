import assert from 'node:assert/strict';
import test from 'node:test';
import { ClapDetector, burstOrbit, fadeWellStrength, gravityStrengthForGesture, stepOrbit } from '../src/demos/orbit-physics.ts';

const particles = (x, y, phase = 0) => ({
  x: new Float32Array(x),
  y: new Float32Array(y),
  vx: new Float32Array(x.length),
  vy: new Float32Array(y.length),
  phase: new Float32Array(x.map((_, i) => phase + i * 0.5)),
});

test('positive and negative gravity wells pull and push particles in opposite directions', () => {
  const pulled = particles([2], [0]);
  const pushed = particles([2], [0]);

  stepOrbit(pulled, [{ x: 0, y: 0, strength: 2 }], 0.05);
  stepOrbit(pushed, [{ x: 0, y: 0, strength: -2 }], 0.05);

  assert.ok(pulled.vx[0] < 0 && pulled.x[0] < 2);
  assert.ok(pushed.vx[0] > 0 && pushed.x[0] > 2);
});

test('open hands attract, fists repel, and transitional gestures leave the field neutral', () => {
  assert.ok(gravityStrengthForGesture('open') > 0);
  assert.ok(gravityStrengthForGesture('fist') < 0);
  assert.equal(gravityStrengthForGesture('pinch'), 0);
});

test('a lost gravity well fades smoothly to zero over 0.35 seconds', () => {
  assert.equal(fadeWellStrength(2, 0), 2);
  assert.equal(fadeWellStrength(2, 0.175), 1);
  assert.equal(fadeWellStrength(2, 0.35), 0);
  assert.equal(fadeWellStrength(-2, 1), 0);
});

test('a supernova impulse sends particles outward from its center', () => {
  const field = particles([1, -1], [0, 0]);

  burstOrbit(field, 0, 0, 2);

  assert.ok(field.vx[0] > 0);
  assert.ok(field.vx[1] < 0);
});

test('particle updates stay finite for invalid deltas and coincident positions', () => {
  const field = particles([0, 0.5, -0.5], [0, 0.5, -0.5]);
  const wells = [{ x: 0, y: 0, strength: 2 }, { x: 0.5, y: 0.5, strength: -2 }];

  for (const dt of [0, -0.1, Number.NaN, Number.POSITIVE_INFINITY, 2]) {
    stepOrbit(field, wells, dt);
  }

  for (const values of [field.x, field.y, field.vx, field.vy]) {
    assert.ok([...values].every(Number.isFinite));
    assert.ok([...values].every((v) => Math.abs(v) < 100));
  }
});

test('a clap needs a fast threshold crossing and cannot retrigger during cooldown', () => {
  const detector = new ClapDetector();
  assert.equal(detector.update(0.3, 0), false);
  assert.equal(detector.update(0.1, 0.1), true);
  assert.equal(detector.update(0.3, 0.2), false);
  assert.equal(detector.update(0.1, 0.3), false);
  assert.equal(detector.update(0.3, 1.31), false);
  assert.equal(detector.update(0.1, 1.41), true);
});

test('slow convergence and a fast approach that stops outside the clap radius do not trigger', () => {
  const slow = new ClapDetector();
  assert.equal(slow.update(0.3, 0), false);
  assert.equal(slow.update(0.1, 1), false);

  const far = new ClapDetector();
  assert.equal(far.update(0.4, 0), false);
  assert.equal(far.update(0.2, 0.05), false);
});

test('a pointer-triggered supernova shares the same cooldown', () => {
  const detector = new ClapDetector();
  assert.equal(detector.trigger(0), true);
  assert.equal(detector.trigger(1.1), false);
  assert.equal(detector.trigger(1.2), true);
});

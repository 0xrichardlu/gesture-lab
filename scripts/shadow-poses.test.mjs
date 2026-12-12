import test from 'node:test';
import assert from 'node:assert/strict';
import { recognizeShadowPoses } from '../src/demos/shadow-poses.ts';

const aspect = 16 / 9;

function move(hand, x, y) {
  const dx = (x - hand.palm.x) * aspect, dy = y - hand.palm.y;
  for (const p of hand.lm) { p.x += dx / aspect; p.y += dy; }
  hand.palm.x += dx / aspect; hand.palm.y += dy;
  hand.pinchPt.x += dx / aspect; hand.pinchPt.y += dy;
  return hand;
}

function rotate(hand, angle) {
  const cx = hand.palm.x * aspect, cy = hand.palm.y;
  for (const p of hand.lm) {
    const x = p.x * aspect - cx, y = p.y - cy;
    p.x = (cx + x * Math.cos(angle) - y * Math.sin(angle)) / aspect;
    p.y = cy + x * Math.sin(angle) + y * Math.cos(angle);
  }
  const x = hand.pinchPt.x * aspect - cx, y = hand.pinchPt.y - cy;
  hand.pinchPt.x = (cx + x * Math.cos(angle) - y * Math.sin(angle)) / aspect;
  hand.pinchPt.y = cy + x * Math.sin(angle) + y * Math.cos(angle);
  return hand;
}

const hand = (id, x, y, gesture, s = 0.15, angle = 0) => {
  const fingers = gesture === 'open' ? [true, true, true, true]
    : gesture === 'victory' ? [true, true, false, false]
      : gesture === 'point' ? [true, false, false, false] : [false, false, false, false];
  const lm = Array.from({ length: 21 }, () => ({ x, y, z: 0 }));
  lm[0] = { x, y: y + s, z: 0 };
  lm[5] = { x: x - 0.25 * s / aspect, y, z: 0 };
  lm[9] = { x, y, z: 0 };
  lm[13] = { x: x + 0.16 * s / aspect, y, z: 0 };
  lm[17] = { x: x + 0.32 * s / aspect, y, z: 0 };
  for (const [base, extended] of [[5, fingers[0]], [9, fingers[1]], [13, fingers[2]], [17, fingers[3]]]) {
    for (let j = 1; j <= 3; j++) lm[base + j] = { x: lm[base].x, y: y + (extended ? -0.8 : 0.25) * s, z: 0 };
  }
  const h = { id, lm, gesture, scale: s, fingers, openness: gesture === 'open' ? 1 : gesture === 'fist' ? 0 : 0.35,
    palm: { x, y, z: 0 }, pinchPt: { x, y, z: 0 }, pinching: false };
  return rotate(h, angle);
};

test('an upright V sign maps to a rabbit on either hand', () => {
  for (const id of ['Left', 'Right']) {
    const [pose] = recognizeShadowPoses([hand(id, 0.5, 0.65, 'victory')], aspect);
    assert.equal(pose?.kind, 'rabbit');
    assert.deepEqual(pose?.hands.map((h) => h.id), [id]);
  }
});

test('two nearby open hands map to one bird, not two rabbits', () => {
  const hands = [hand('Left', 0.47, 0.5, 'open'), hand('Right', 0.53, 0.5, 'open')];
  const poses = recognizeShadowPoses(hands, aspect);
  assert.deepEqual(poses.map((p) => p.kind), ['bird']);
  assert.equal(poses[0].hands.length, 2);
});

test('a sideways V above a fist maps to a dog and lower-hand travel opens its jaw', () => {
  const top = hand('Left', 0.5, 0.44, 'victory', 0.15, Math.PI / 2);
  const lower = hand('Right', 0.5, 0.54, 'fist', 0.15, Math.PI / 2);
  const [pose] = recognizeShadowPoses([top, lower], aspect);
  assert.equal(pose?.kind, 'dog');
  assert.deepEqual(pose?.hands.map((h) => h.id), ['Left', 'Right']);
  assert.ok(pose.value > 0 && pose.value < 1);
  move(lower, 0.5, 0.58);
  assert.ok(recognizeShadowPoses([top, lower], aspect)[0].value > pose.value);
});

test('a sideways V without a lower fist does not trigger a dog or rabbit', () => {
  const pose = recognizeShadowPoses([hand('Left', 0.5, 0.5, 'victory', 0.15, Math.PI / 2)], aspect);
  assert.deepEqual(pose, []);
});

test('two fists and distant open hands do not trigger an animal', () => {
  const fists = [hand('Left', 0.48, 0.44, 'fist', 0.15, Math.PI / 2), hand('Right', 0.52, 0.56, 'fist', 0.15, Math.PI / 2)];
  const distant = [hand('Left', 0.2, 0.5, 'open'), hand('Right', 0.8, 0.5, 'open')];
  assert.deepEqual(recognizeShadowPoses(fists, aspect), []);
  assert.deepEqual(recognizeShadowPoses(distant, aspect), []);
});

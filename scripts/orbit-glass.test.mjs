import assert from 'node:assert/strict';
import test from 'node:test';
import { burstGlassOrbs, createGlassOrbs, heldCount, ringHome, stepGlassOrbs } from '../src/demos/orbit-glass.ts';

const DT = 1 / 60;
const run = (o, handsAt, seconds) => {
  for (let t = 0; t < seconds - 1e-9; t += DT) stepGlassOrbs(o, typeof handsAt === 'function' ? handsAt(t) : handsAt, DT);
};
const allFinite = (o) => [o.x, o.y, o.vx, o.vy, o.theta, o.hit, o.flight].every((a) => a.every(Number.isFinite));

// A flat, upright 21-landmark hand in orbit space (y up), palm centre at (cx, cy), hand scale s
function hand(cx, cy, open = 1, s = 0.13) {
  const rel = Array.from({ length: 21 }, () => [0, 0]);
  const mcp = [[-0.35, 0.95], [-0.05, 1.0], [0.22, 0.92], [0.45, 0.78]];
  for (let f = 0; f < 4; f++) {
    const b = 5 + f * 4;
    rel[b] = mcp[f];
    for (let k = 1; k <= 3; k++) rel[b + k] = [mcp[f][0], mcp[f][1] + k * 0.28 * (open > 0.5 ? 1 : 0.3)];
  }
  rel[1] = [-0.3, 0.25]; rel[2] = [-0.55, 0.45]; rel[3] = [-0.72, 0.62]; rel[4] = [-0.88, 0.8];
  const px = [0, 5, 9, 13, 17].reduce((a, k) => a + rel[k][0], 0) / 5;
  const py = [0, 5, 9, 13, 17].reduce((a, k) => a + rel[k][1], 0) / 5;
  return { lm: rel.map(([x, y]) => ({ x: cx + (x - px) * s, y: cy + (y - py) * s })), open };
}

const minPairGap = (o, slot) => {
  let worst = Infinity;
  for (let i = 0; i < o.n; i++) for (let j = i + 1; j < o.n; j++) {
    if (o.owner[i] !== slot || o.owner[j] !== slot) continue;
    worst = Math.min(worst, Math.hypot(o.x[i] - o.x[j], o.y[i] - o.y[j]) / (o.radius[i] + o.radius[j]));
  }
  return worst;
};

test('ring orbs settle on their home ellipse', () => {
  const o = createGlassOrbs(54);
  for (let i = 0; i < o.n; i++) { o.x[i] += 0.3; o.y[i] -= 0.2; }
  run(o, [], 2);
  for (let i = 0; i < o.n; i++) {
    const h = ringHome(o, i);
    assert.ok(Math.hypot(o.x[i] - h.x, o.y[i] - h.y) < 0.02, `orb ${i} is off the ring`);
  }
});

test('a moving hand bats an orb away with its own velocity', () => {
  const o = createGlassOrbs(1);
  o.x[0] = 0.3; o.y[0] = 0.02; o.vx[0] = 0; o.vy[0] = 0;
  let maxVx = 0;
  // a half-open hand (no grip) sweeping right at 2 frame heights per second
  for (let t = 0; t < 0.3; t += DT) {
    stepGlassOrbs(o, [hand(0.05 + 2 * t, 0, 0.45)], DT);
    maxVx = Math.max(maxVx, o.vx[0]);
  }
  assert.ok(maxVx > 1.2, `orb only reached vx ${maxVx.toFixed(2)}`);
  assert.equal(o.owner[0], -1);
});

test('an open hand gathers a loose, non-overlapping handful within half a second', () => {
  const o = createGlassOrbs(54);
  const palm = hand(0.4, 0.05);
  run(o, [palm], 0.5);
  assert.ok(heldCount(o, 0) >= 6, `only ${heldCount(o, 0)} orbs held`);
  run(o, [palm], 1);
  assert.ok(minPairGap(o, 0) >= 0.9, `held orbs overlap (gap ratio ${minPairGap(o, 0).toFixed(2)})`);
});

test('a finger misread for 0.1 s keeps the handful; closing for 0.4 s lets go', () => {
  const o = createGlassOrbs(54);
  run(o, [hand(0.4, 0.05)], 1);
  const held = heldCount(o, 0);
  run(o, [hand(0.4, 0.05, 0.1)], 0.1);
  run(o, [hand(0.4, 0.05)], 0.1);
  assert.ok(heldCount(o, 0) >= held, 'a brief misread dropped orbs');
  run(o, [hand(0.4, 0.05, 0.1)], 0.4);
  assert.equal(heldCount(o, 0), 0);
});

test('a hand lost for under 0.3 s keeps its orbs, longer lets go', () => {
  const o = createGlassOrbs(54);
  run(o, [hand(0.4, 0.05)], 1);
  const held = heldCount(o, 0);
  run(o, [null], 0.2);
  run(o, [hand(0.4, 0.05)], 0.05);
  assert.ok(heldCount(o, 0) >= held);
  run(o, [null], 0.5);
  assert.equal(heldCount(o, 0), 0);
});

test('closing a moving hand throws the handful, which then returns to the ring', () => {
  const o = createGlassOrbs(54);
  run(o, [hand(0.0, 0.05)], 1);
  const heldIdx = [...o.owner.keys()].filter((i) => o.owner[i] === 0);
  assert.ok(heldIdx.length > 3);
  const v = 1.5;
  let x = 0;
  run(o, () => { x += v * DT; return [hand(x, 0.05)]; }, 0.3);
  run(o, () => { x += v * DT; return [hand(x, 0.05, 0.1)]; }, 0.25);
  assert.equal(heldCount(o, 0), 0);
  const meanVx = heldIdx.reduce((a, i) => a + o.vx[i], 0) / heldIdx.length;
  assert.ok(meanVx > 0.8 && meanVx < 2.2, `thrown orbs move at ${meanVx.toFixed(2)}`);
  run(o, [], 3.5);
  for (const i of heldIdx) {
    const h = ringHome(o, i);
    assert.ok(Math.hypot(o.x[i] - h.x, o.y[i] - h.y) < 0.05, `orb ${i} did not come back`);
  }
});

test('a burst moves orbs outward and frees held ones', () => {
  const o = createGlassOrbs(54);
  run(o, [hand(0.4, 0.05)], 0.5);
  const d0 = Array.from({ length: o.n }, (_, i) => Math.hypot(o.x[i], o.y[i]));
  burstGlassOrbs(o, 0, 0, 2.2);
  assert.equal(heldCount(o, 0), 0);
  run(o, [], 0.08);
  const out = d0.filter((d, i) => Math.hypot(o.x[i], o.y[i]) > d).length;
  assert.ok(out > o.n * 0.8, `${out}/${o.n} moved outward`);
});

test('state stays finite for odd time steps and broken landmarks', () => {
  const o = createGlassOrbs(54);
  const broken = hand(0.1, 0);
  broken.lm[3] = { x: Number.NaN, y: 0 };
  for (const dt of [0, Number.NaN, -1, 10, 1e-6]) stepGlassOrbs(o, [hand(0.1, 0), broken], dt);
  stepGlassOrbs(o, [{ lm: [], open: 1 }, { lm: hand(0, 0).lm, open: Number.NaN }], DT);
  burstGlassOrbs(o, Number.NaN, 0, 2);
  burstGlassOrbs(o, 0, 0, Infinity);
  run(o, [hand(0.1, 0)], 0.3);
  assert.ok(allFinite(o));
});

test('a game body bounces off a moving finger and reports whether the hand is open', async () => {
  const { touchHands } = await import('../src/demos/orbit-glass.ts');
  const o = createGlassOrbs(1);
  // a closed hand moving right at 2 fh/s
  stepGlassOrbs(o, [hand(0, 0, 0.1)], DT);
  stepGlassOrbs(o, [hand(2 * DT, 0, 0.1)], DT);
  for (let i = 0; i < 20; i++) stepGlassOrbs(o, [hand(2 * DT * (i + 2), 0, 0.1)], DT);
  const st = o.hands[0];
  const b = { x: st.palmX + 0.02, y: st.palmY, vx: -0.1, vy: 0, r: 0.03 };
  const t = touchHands(o, b);
  assert.equal(t.slot, 0);
  assert.equal(t.open, false);
  assert.ok(b.vx > 1.0, `body only moves at ${b.vx.toFixed(2)}`);
  const far = touchHands(o, { x: 5, y: 5, vx: 0, vy: 0, r: 0.03 });
  assert.equal(far.slot, -1);
  const o2 = createGlassOrbs(1);
  run(o2, [hand(0, 0)], 0.2);
  assert.equal(touchHands(o2, { x: o2.hands[0].palmX, y: o2.hands[0].palmY, vx: 0, vy: 0, r: 0.03 }).open, true);
});

/**
 * Glass orbs for Orbit: a tilted ring of glass spheres around the person, which open palms gather into
 * small, fast orbits around the hand and fists knock away. Everything is a critically damped spring
 * toward a moving target, so the orbs follow a hand within a couple of tenths of a second and never
 * blow up after a tab stall. Coordinates are frame heights, x aspect-corrected, y up, relative to the
 * ring centre.
 */

export const ORB_TILT = 0.3;          // ring height / width: how far the ring is tipped toward you
export const MAX_CAPTURE = 28;         // orbs one hand can hold
export const CAPTURE_RADIUS = 0.45;
export const FIST_RADIUS = 0.35;

const MAX_DT = 0.05;
const MAX_SPEED = 4;
const RING_W0 = 7;      // spring stiffness (rad/s) back to the ring
const HAND_W0 = 11;     // stiffer around a hand: the orbs feel attached to it
const HAND_SPIN = 2.4;  // rad/s around the palm
const FIST_PUSH = 16;

export interface GlassOrbs {
  n: number;
  x: Float32Array; y: Float32Array; vx: Float32Array; vy: Float32Array;
  /** Ring angle, ring radius and angular speed */
  theta: Float32Array; ringR: Float32Array; omega: Float32Array;
  /** Sphere radius in frame heights */
  radius: Float32Array;
  /** -1 = on the ring, 0/1 = held by that hand slot */
  owner: Int8Array;
  orbitR: Float32Array; orbitPhase: Float32Array;
}

export interface GlassWell { x: number; y: number; strength: number }

const finite = (v: number) => (Number.isFinite(v) ? v : 0);

export function createGlassOrbs(n: number, seed = 0x2f6b9d13): GlassOrbs {
  let s = seed >>> 0 || 1;
  const rnd = () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return (s >>> 0) / 0x100000000; };
  const o: GlassOrbs = {
    n,
    x: new Float32Array(n), y: new Float32Array(n), vx: new Float32Array(n), vy: new Float32Array(n),
    theta: new Float32Array(n), ringR: new Float32Array(n), omega: new Float32Array(n),
    radius: new Float32Array(n), owner: new Int8Array(n).fill(-1),
    orbitR: new Float32Array(n), orbitPhase: new Float32Array(n),
  };
  for (let i = 0; i < n; i++) {
    o.theta[i] = (i / n) * Math.PI * 2 + (rnd() - 0.5) * 0.6;
    o.ringR[i] = 0.34 + rnd() * 0.24;
    // Kepler-ish: inner orbs go round faster
    o.omega[i] = 0.42 * Math.pow(0.4 / o.ringR[i], 1.5);
    o.radius[i] = 0.016 + 0.046 * Math.pow(rnd(), 1.8);
    o.orbitR[i] = 0.05 + rnd() * 0.09;
    o.orbitPhase[i] = rnd() * Math.PI * 2;
    const h = ringHome(o, i);
    o.x[i] = h.x; o.y[i] = h.y;
  }
  return o;
}

export function ringHome(o: GlassOrbs, i: number) {
  return { x: Math.cos(o.theta[i]) * o.ringR[i], y: Math.sin(o.theta[i]) * o.ringR[i] * ORB_TILT };
}

/** -1 (far, behind you) .. 1 (near, in front of you) */
export function orbDepth(o: GlassOrbs, i: number) {
  return o.owner[i] >= 0 ? -Math.sin(o.orbitPhase[i]) : -Math.sin(o.theta[i]);
}

const valid = (w: GlassWell | null | undefined): w is GlassWell =>
  !!w && Number.isFinite(w.x) && Number.isFinite(w.y) && Number.isFinite(w.strength);

export function stepGlassOrbs(o: GlassOrbs, wells: readonly (GlassWell | null)[], dt: number): void {
  if (!Number.isFinite(dt) || dt <= 0) return;
  const step = Math.min(dt, MAX_DT);

  // Release orbs whose hand closed, left or faded out
  for (let i = 0; i < o.n; i++) {
    const k = o.owner[i];
    if (k >= 0 && !(valid(wells[k]) && wells[k]!.strength > 0.3)) o.owner[i] = -1;
  }

  // Capture: an open palm takes the nearest free orbs within reach, up to MAX_CAPTURE
  for (let k = 0; k < wells.length; k++) {
    const w = wells[k];
    if (!valid(w) || w.strength <= 0.5) continue;
    let held = 0;
    for (let i = 0; i < o.n; i++) if (o.owner[i] === k) held++;
    if (held >= MAX_CAPTURE) continue;
    const near: [number, number][] = [];
    for (let i = 0; i < o.n; i++) {
      if (o.owner[i] !== -1) continue;
      const d = Math.hypot(finite(o.x[i]) - w.x, finite(o.y[i]) - w.y);
      if (d < CAPTURE_RADIUS) near.push([d, i]);
    }
    near.sort((a, b) => a[0] - b[0]);
    for (let j = 0; j < near.length && held < MAX_CAPTURE; j++, held++) {
      const i = near[j][1];
      o.owner[i] = k;
      // Enter the hand orbit at the angle the orb comes in from, so it does not cut across the palm
      o.orbitPhase[i] = Math.atan2((finite(o.y[i]) - w.y) / 0.55, finite(o.x[i]) - w.x);
    }
  }

  for (let i = 0; i < o.n; i++) {
    let x = finite(o.x[i]), y = finite(o.y[i]), vx = finite(o.vx[i]), vy = finite(o.vy[i]);
    let tx: number, ty: number, tvx: number, tvy: number, w0: number;
    const k = o.owner[i];
    if (k >= 0) {
      const w = wells[k]!;
      o.orbitPhase[i] = (finite(o.orbitPhase[i]) + HAND_SPIN * step * (0.8 + o.orbitR[i] * 2.5)) % (Math.PI * 2);
      const spin = HAND_SPIN * (0.8 + o.orbitR[i] * 2.5);
      tx = w.x + Math.cos(o.orbitPhase[i]) * o.orbitR[i];
      ty = w.y + Math.sin(o.orbitPhase[i]) * o.orbitR[i] * 0.55;
      tvx = -Math.sin(o.orbitPhase[i]) * o.orbitR[i] * spin;
      tvy = Math.cos(o.orbitPhase[i]) * o.orbitR[i] * 0.55 * spin;
      w0 = HAND_W0;
    } else {
      o.theta[i] = (finite(o.theta[i]) + o.omega[i] * step) % (Math.PI * 2);
      const h = ringHome(o, i);
      tx = h.x; ty = h.y; w0 = RING_W0;
      tvx = -Math.sin(o.theta[i]) * o.ringR[i] * o.omega[i];
      tvy = Math.cos(o.theta[i]) * o.ringR[i] * ORB_TILT * o.omega[i];
    }
    // Critically damped spring that also matches the target's velocity, so a moving target is followed without lag
    let ax = w0 * w0 * (tx - x) + 2 * w0 * (tvx - vx);
    let ay = w0 * w0 * (ty - y) + 2 * w0 * (tvy - vy);

    // Fists push everything near them away
    for (const w of wells) {
      if (!valid(w) || w.strength >= -0.5) continue;
      const dx = x - w.x, dy = y - w.y, d = Math.hypot(dx, dy);
      if (d >= FIST_RADIUS) continue;
      const f = FIST_PUSH * (1 - d / FIST_RADIUS) ** 2 * Math.min(-w.strength / 1.8, 1.4);
      const nx = d > 1e-5 ? dx / d : Math.cos(i * 2.399963), ny = d > 1e-5 ? dy / d : Math.sin(i * 2.399963);
      ax += nx * f * w0;
      ay += ny * f * w0;
    }

    vx += ax * step; vy += ay * step;
    const sp = Math.hypot(vx, vy);
    if (sp > MAX_SPEED) { vx *= MAX_SPEED / sp; vy *= MAX_SPEED / sp; }
    x += vx * step; y += vy * step;
    o.x[i] = x; o.y[i] = y; o.vx[i] = vx; o.vy[i] = vy;
  }
}

/** Supernova: an outward kick, strongest near (x, y); the springs bring everything back */
export function burstGlassOrbs(o: GlassOrbs, x: number, y: number, impulse: number): void {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(impulse) || impulse <= 0) return;
  for (let i = 0; i < o.n; i++) {
    const dx = finite(o.x[i]) - x, dy = finite(o.y[i]) - y, d = Math.hypot(dx, dy);
    const nx = d > 1e-5 ? dx / d : Math.cos(i * 2.399963), ny = d > 1e-5 ? dy / d : Math.sin(i * 2.399963);
    const kick = Math.min(impulse, MAX_SPEED) * (0.3 + 0.7 * Math.exp(-(d * d) / 0.3));
    o.vx[i] = finite(o.vx[i]) + nx * kick;
    o.vy[i] = finite(o.vy[i]) + ny * kick;
    o.owner[i] = -1;
  }
}

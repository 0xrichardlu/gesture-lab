
/**
 * Glass orbs for Orbit: a tilted ring of glass spheres around the person, and a hand that is a solid
 * thing among them. Every bone of the tracked hand is a capsule and the palm a disc: orbs bounce off
 * them with the hand's own velocity, so you can bat, push and scoop them. An open hand gathers a
 * handful into a loose pile in front of the palm (the held orbs collide with each other); closing or
 * flicking the hand throws them, and they drift back to the ring.
 *
 * Grip uses the continuous openness with hysteresis and a grace period, so a finger misread for a few
 * frames, or a hand lost for a moment, does not drop the pile. Coordinates are frame heights,
 * x aspect-corrected, y up, relative to the ring centre.
 */

export const ORB_TILT = 0.3;          // ring height / width: how far the ring is tipped toward you
export const MAX_HOLD = 22;           // orbs one hand can hold
export const GATHER_RADIUS = 0.4;     // an open hand pulls free orbs within this distance
export const ATTACH_RADIUS = 0.16;    // ...and holds those that come this close
export const FLIGHT_TIME = 0.8;       // after a throw the ring spring fades back in over this long

const MAX_DT = 0.05;
const MAX_SPEED = 5;
const RING_W0 = 7;        // spring stiffness (rad/s) back to the ring
const HOLD_W0 = 10;       // spring toward the pile in the hand
const GRIP_ON = 0.6, GRIP_OFF = 0.3, GRIP_OFF_TIME = 0.2, MISSING_GRACE = 0.3;
const RESTITUTION = 0.45;
const BONE_R = 0.16, PALM_R = 0.42;  // collider radii, in hand scales (wrist to middle knuckle)
// The 21-landmark hand skeleton (same as HAND_CONNECTIONS in core/gestures; kept here so this module has no imports)
const BONES: readonly [number, number][] = [
  [0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [0, 17], [17, 18], [18, 19], [19, 20],
];

export interface OrbHand {
  /** 21 landmarks in orbit space */
  lm: readonly { x: number; y: number }[];
  /** 0 = fist .. 1 = open (Hand.openness) */
  open: number;
}

interface HandState {
  active: boolean;
  holding: boolean;
  lowFor: number;
  missingFor: number;
  lm: Float32Array;    // last good landmarks (x, y pairs)
  vel: Float32Array;   // per-landmark velocity
  hasPrev: boolean;
  palmX: number; palmY: number; palmVx: number; palmVy: number;
  pileX: number; pileY: number;
  scale: number;
}

export interface GlassOrbs {
  n: number;
  x: Float32Array; y: Float32Array; vx: Float32Array; vy: Float32Array;
  /** Ring angle, ring radius and angular speed */
  theta: Float32Array; ringR: Float32Array; omega: Float32Array;
  /** Sphere radius in frame heights */
  radius: Float32Array;
  /** -1 = free (on or returning to the ring), 0/1 = held by that hand slot */
  owner: Int8Array;
  /** Seconds left of free flight after a throw, hit or burst */
  flight: Float32Array;
  /** Contact flash, 0..1, set on impact and decaying */
  hit: Float32Array;
  /** A per-orb phase, used for the swirl in the hand */
  orbitPhase: Float32Array;
  hands: HandState[];
}

const finite = (v: number) => (Number.isFinite(v) ? v : 0);

const newHand = (): HandState => ({
  active: false, holding: false, lowFor: 0, missingFor: Infinity,
  lm: new Float32Array(42), vel: new Float32Array(42), hasPrev: false,
  palmX: 0, palmY: 0, palmVx: 0, palmVy: 0, pileX: 0, pileY: 0, scale: 0.12,
});

export function createGlassOrbs(n: number, seed = 0x2f6b9d13): GlassOrbs {
  let s = seed >>> 0 || 1;
  const rnd = () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return (s >>> 0) / 0x100000000; };
  const o: GlassOrbs = {
    n,
    x: new Float32Array(n), y: new Float32Array(n), vx: new Float32Array(n), vy: new Float32Array(n),
    theta: new Float32Array(n), ringR: new Float32Array(n), omega: new Float32Array(n),
    radius: new Float32Array(n), owner: new Int8Array(n).fill(-1),
    flight: new Float32Array(n), hit: new Float32Array(n), orbitPhase: new Float32Array(n),
    hands: [newHand(), newHand()],
  };
  for (let i = 0; i < n; i++) {
    o.theta[i] = (i / n) * Math.PI * 2 + (rnd() - 0.5) * 0.6;
    o.ringR[i] = 0.34 + rnd() * 0.24;
    // Kepler-ish: inner orbs go round faster
    o.omega[i] = 0.42 * Math.pow(0.4 / o.ringR[i], 1.5);
    o.radius[i] = 0.016 + 0.046 * Math.pow(rnd(), 1.8);
    o.orbitPhase[i] = rnd() * Math.PI * 2;
    const h = ringHome(o, i);
    o.x[i] = h.x; o.y[i] = h.y;
  }
  return o;
}

export function ringHome(o: GlassOrbs, i: number) {
  return { x: Math.cos(o.theta[i]) * o.ringR[i], y: Math.sin(o.theta[i]) * o.ringR[i] * ORB_TILT };
}

/** -1 (far, behind you) .. 1 (near, in front of you), for orbs on the ring */
export function orbDepth(o: GlassOrbs, i: number) {
  return -Math.sin(o.theta[i]);
}

/** Whether an orb is busy with a hand (held, just hit, or flying), so it should draw in front of you */
export function orbEngaged(o: GlassOrbs, i: number) {
  return o.owner[i] >= 0 || o.hit[i] > 0.05 || o.flight[i] > 0;
}

export function heldCount(o: GlassOrbs, slot: number) {
  let c = 0;
  for (let i = 0; i < o.n; i++) if (o.owner[i] === slot) c++;
  return c;
}

/** Track one hand slot: landmarks, velocity, grip with hysteresis, grace while missing */
function updateHand(st: HandState, h: OrbHand | null | undefined, step: number) {
  const ok = !!h && h.lm.length >= 21 && Number.isFinite(h.open)
    && h.lm.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
  if (ok) {
    for (let k = 0; k < 21; k++) {
      const x = h!.lm[k].x, y = h!.lm[k].y;
      if (st.hasPrev && st.missingFor === 0) {
        let vx = (x - st.lm[k * 2]) / step, vy = (y - st.lm[k * 2 + 1]) / step;
        const s = Math.hypot(vx, vy);
        if (s > 8) { vx *= 8 / s; vy *= 8 / s; }
        st.vel[k * 2] = vx; st.vel[k * 2 + 1] = vy;
      } else { st.vel[k * 2] = 0; st.vel[k * 2 + 1] = 0; }
      st.lm[k * 2] = x; st.lm[k * 2 + 1] = y;
    }
    st.hasPrev = true;
    st.missingFor = 0;
    st.active = true;
    if (h!.open > GRIP_ON) { st.holding = true; st.lowFor = 0; }
    else if (h!.open < GRIP_OFF) {
      st.lowFor += step;
      if (st.lowFor >= GRIP_OFF_TIME) st.holding = false;
    } else st.lowFor = 0;
  } else {
    // Lost for a moment: keep the last pose (standing still) and the grip, then let go
    st.missingFor += step;
    st.vel.fill(0);
    if (!(st.missingFor < MISSING_GRACE)) { st.active = false; st.holding = false; st.hasPrev = false; st.lowFor = 0; }
  }
  if (!st.active) return;
  let px = 0, py = 0, pvx = 0, pvy = 0;
  for (const k of [0, 5, 9, 13, 17]) { px += st.lm[k * 2]; py += st.lm[k * 2 + 1]; pvx += st.vel[k * 2]; pvy += st.vel[k * 2 + 1]; }
  st.palmX = px / 5; st.palmY = py / 5; st.palmVx = pvx / 5; st.palmVy = pvy / 5;
  st.scale = Math.max(0.04, Math.hypot(st.lm[18] - st.lm[0], st.lm[19] - st.lm[1]));
  // The pile sits a little toward the fingers from the palm centre, where a cupped hand holds things
  st.pileX = st.palmX + (st.lm[18] - st.lm[0]) * 0.15;
  st.pileY = st.palmY + (st.lm[19] - st.lm[1]) * 0.15;
}

/** A round thing that can touch the hand (orbs use it internally; the game's gold and obsidian too) */
export interface ContactBody { x: number; y: number; vx: number; vy: number; r: number }

/**
 * Push a body out of a circle (cx, cy, R) moving at (cvx, cvy) and bounce it off.
 * Returns -1 without contact, else the impact speed (0 for a resting touch).
 */
function resolveContact(b: ContactBody, cx: number, cy: number, R: number, cvx: number, cvy: number, fx: number, fy: number): number {
  let dx = b.x - cx, dy = b.y - cy;
  const d2 = dx * dx + dy * dy;
  if (d2 >= R * R) return -1;
  let d = Math.sqrt(d2);
  if (d < 1e-6) { dx = fx; dy = fy; d = Math.hypot(dx, dy) || 1; }
  const nx = dx / d, ny = dy / d;
  b.x = cx + nx * R;
  b.y = cy + ny * R;
  const rx = b.vx - cvx, ry = b.vy - cvy;
  const vn = rx * nx + ry * ny;
  if (vn >= 0) return 0;
  b.vx -= (1 + RESTITUTION) * vn * nx;
  b.vy -= (1 + RESTITUTION) * vn * ny;
  // a little friction along the surface, so a sweeping hand carries things along
  const tx = rx - vn * nx, ty = ry - vn * ny;
  b.vx -= tx * 0.15; b.vy -= ty * 0.15;
  return -vn;
}

/** Collide a body with one hand's bones and palm; the largest impact, or -1 */
function collideBody(b: ContactBody, st: HandState): number {
  const rb = BONE_R * st.scale;
  let impact = -1;
  for (const [a, c] of BONES) {
    const ax = st.lm[a * 2], ay = st.lm[a * 2 + 1], ex = st.lm[c * 2] - ax, ey = st.lm[c * 2 + 1] - ay;
    const len2 = ex * ex + ey * ey;
    const t = len2 > 1e-9 ? Math.min(1, Math.max(0, ((b.x - ax) * ex + (b.y - ay) * ey) / len2)) : 0;
    const cvx = st.vel[a * 2] + (st.vel[c * 2] - st.vel[a * 2]) * t;
    const cvy = st.vel[a * 2 + 1] + (st.vel[c * 2 + 1] - st.vel[a * 2 + 1]) * t;
    // Fallback normal (body exactly on the bone): perpendicular to the bone
    impact = Math.max(impact, resolveContact(b, ax + ex * t, ay + ey * t, b.r + rb, cvx, cvy, -ey || 0, ex || 1));
  }
  return Math.max(impact, resolveContact(b, st.palmX, st.palmY, b.r + PALM_R * st.scale, st.palmVx, st.palmVy, 0, 1));
}

const scratch: ContactBody = { x: 0, y: 0, vx: 0, vy: 0, r: 0 };
function collideHand(o: GlassOrbs, i: number, st: HandState) {
  scratch.x = o.x[i]; scratch.y = o.y[i]; scratch.vx = o.vx[i]; scratch.vy = o.vy[i]; scratch.r = o.radius[i];
  const impact = collideBody(scratch, st);
  if (impact < 0) return;
  o.x[i] = scratch.x; o.y[i] = scratch.y; o.vx[i] = scratch.vx; o.vy[i] = scratch.vy;
  o.hit[i] = Math.max(o.hit[i], impact > 0 ? Math.min(1, 0.25 + impact / 1.2) : 0.15);
  // A touched orb flies free for a moment instead of snapping straight back to the ring
  o.flight[i] = Math.max(o.flight[i], FLIGHT_TIME * 0.6);
}

export interface HandTouch { slot: number; impact: number; open: boolean }

/**
 * Let a body (orbit space) touch the hands as they were in the last stepGlassOrbs: it is pushed out
 * and bounced with the hand's velocity. slot is -1 if it touched nothing; open says whether that hand
 * is gripping (held open).
 */
export function touchHands(o: GlassOrbs, b: ContactBody, out: HandTouch = { slot: -1, impact: 0, open: false }): HandTouch {
  out.slot = -1; out.impact = 0; out.open = false;
  if (![b.x, b.y, b.vx, b.vy, b.r].every(Number.isFinite)) return out;
  for (let k = 0; k < o.hands.length; k++) {
    const st = o.hands[k];
    if (!st.active) continue;
    const reach = st.scale * 2.8 + b.r;
    if (Math.abs(b.x - st.palmX) > reach || Math.abs(b.y - st.palmY) > reach) continue;
    const impact = collideBody(b, st);
    if (impact >= 0 && (out.slot < 0 || impact > out.impact)) { out.slot = k; out.impact = impact; out.open = st.holding; }
  }
  return out;
}

export function stepGlassOrbs(o: GlassOrbs, hands: readonly (OrbHand | null | undefined)[], dt: number): void {
  if (!Number.isFinite(dt) || dt <= 0) return;
  const step = Math.min(dt, MAX_DT);
  for (let k = 0; k < o.hands.length; k++) updateHand(o.hands[k], hands[k], step);

  // Let go: orbs of a hand that closed or left keep their velocity (a flick throws them)
  for (let i = 0; i < o.n; i++) {
    const k = o.owner[i];
    if (k >= 0 && !o.hands[k]?.holding) { o.owner[i] = -1; o.flight[i] = FLIGHT_TIME; }
  }

  // Take hold of free orbs that came close to an open hand
  for (let k = 0; k < o.hands.length; k++) {
    const st = o.hands[k];
    if (!st.holding) continue;
    let held = heldCount(o, k);
    for (let i = 0; i < o.n && held < MAX_HOLD; i++) {
      if (o.owner[i] !== -1) continue;
      if (Math.hypot(o.x[i] - st.pileX, o.y[i] - st.pileY) < ATTACH_RADIUS) { o.owner[i] = k; held++; }
    }
  }

  for (let i = 0; i < o.n; i++) {
    const x = finite(o.x[i]), y = finite(o.y[i]);
    let vx = finite(o.vx[i]), vy = finite(o.vy[i]);
    let ax: number, ay: number;
    const k = o.owner[i];
    if (k >= 0) {
      // Held: a spring toward the pile that moves with the palm, plus a slow swirl so the handful lives
      const st = o.hands[k];
      const dx = st.pileX - x, dy = st.pileY - y;
      ax = HOLD_W0 * HOLD_W0 * dx + 2 * HOLD_W0 * (st.palmVx - vx);
      ay = HOLD_W0 * HOLD_W0 * dy + 2 * HOLD_W0 * (st.palmVy - vy);
      const sw = (o.orbitPhase[i] > Math.PI ? 1 : -1) * 3.5;
      ax += -dy * sw; ay += dx * sw;
    } else {
      o.theta[i] = (finite(o.theta[i]) + o.omega[i] * step) % (Math.PI * 2);
      const h = ringHome(o, i);
      const tvx = -Math.sin(o.theta[i]) * o.ringR[i] * o.omega[i];
      const tvy = Math.cos(o.theta[i]) * o.ringR[i] * ORB_TILT * o.omega[i];
      // After a throw or a hit the ring spring fades back in, so the orb really flies first
      let ring = 1 - Math.min(1, finite(o.flight[i]) / FLIGHT_TIME);
      ring *= ring;
      // An open hand nearby pulls the orb toward its palm instead
      let gather = 0, gx = 0, gy = 0;
      for (const st of o.hands) {
        if (!st.holding) continue;
        const dx = st.pileX - x, dy = st.pileY - y, d = Math.hypot(dx, dy);
        if (d >= GATHER_RADIUS || d < 1e-6) continue;
        const g = 1 - d / GATHER_RADIUS;
        if (g > gather) { gather = g; gx = dx / d; gy = dy / d; }
      }
      ring *= 1 - gather;
      const w = RING_W0 * Math.max(ring, 0.04);
      ax = w * w * (h.x - x) + 2 * w * (tvx - vx);
      ay = w * w * (h.y - y) + 2 * w * (tvy - vy);
      if (gather > 0) {
        ax += gx * 16 * gather - vx * 3 * gather;
        ay += gy * 16 * gather - vy * 3 * gather;
      }
      if (o.flight[i] > 0) { ax -= vx * 0.8; ay -= vy * 0.8; } // a little air drag in flight
    }
    vx += ax * step; vy += ay * step;
    const sp = Math.hypot(vx, vy);
    if (sp > MAX_SPEED) { vx *= MAX_SPEED / sp; vy *= MAX_SPEED / sp; }
    o.x[i] = x + vx * step; o.y[i] = y + vy * step;
    o.vx[i] = vx; o.vy[i] = vy;
  }

  // The hand is solid for free orbs: bones are capsules, the palm a disc
  for (const st of o.hands) {
    if (!st.active) continue;
    const reach = st.scale * 2.8;
    for (let i = 0; i < o.n; i++) {
      if (o.owner[i] !== -1) continue;
      if (Math.abs(o.x[i] - st.palmX) > reach || Math.abs(o.y[i] - st.palmY) > reach) continue;
      collideHand(o, i, st);
    }
  }

  // Held orbs touch each other: a loose pile, not a stack of overlapping spheres
  for (let pass = 0; pass < 3; pass++) {
    for (let i = 0; i < o.n; i++) {
      const k = o.owner[i];
      if (k < 0) continue;
      for (let j = i + 1; j < o.n; j++) {
        if (o.owner[j] !== k) continue;
        let dx = o.x[j] - o.x[i], dy = o.y[j] - o.y[i];
        const R = (o.radius[i] + o.radius[j]) * 1.02;
        const d2 = dx * dx + dy * dy;
        if (d2 >= R * R) continue;
        let d = Math.sqrt(d2);
        if (d < 1e-6) { dx = Math.cos(i * 2.399963); dy = Math.sin(i * 2.399963); d = 1; }
        const push = (R - Math.sqrt(d2)) / 2, nx = dx / d, ny = dy / d;
        o.x[i] -= nx * push; o.y[i] -= ny * push;
        o.x[j] += nx * push; o.y[j] += ny * push;
        const vn = (o.vx[j] - o.vx[i]) * nx + (o.vy[j] - o.vy[i]) * ny;
        if (vn < 0) {
          o.vx[i] += nx * vn * 0.5; o.vy[i] += ny * vn * 0.5;
          o.vx[j] -= nx * vn * 0.5; o.vy[j] -= ny * vn * 0.5;
        }
      }
    }
  }

  const decay = Math.exp(-step * 6);
  for (let i = 0; i < o.n; i++) {
    o.hit[i] *= decay;
    if (o.hit[i] < 1e-3) o.hit[i] = 0;
    o.flight[i] = Math.max(0, finite(o.flight[i]) - step);
    if (!Number.isFinite(o.x[i]) || !Number.isFinite(o.y[i]) || !Number.isFinite(o.vx[i]) || !Number.isFinite(o.vy[i])) {
      const h = ringHome(o, i); o.x[i] = h.x; o.y[i] = h.y; o.vx[i] = 0; o.vy[i] = 0;
    }
  }
}

/** Supernova: an outward kick, strongest near (x, y); everything flies free for a moment, then returns */
export function burstGlassOrbs(o: GlassOrbs, x: number, y: number, impulse: number): void {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(impulse) || impulse <= 0) return;
  for (let i = 0; i < o.n; i++) {
    const dx = finite(o.x[i]) - x, dy = finite(o.y[i]) - y, d = Math.hypot(dx, dy);
    const nx = d > 1e-5 ? dx / d : Math.cos(i * 2.399963), ny = d > 1e-5 ? dy / d : Math.sin(i * 2.399963);
    const kick = Math.min(impulse, MAX_SPEED) * (0.3 + 0.7 * Math.exp(-(d * d) / 0.3));
    o.vx[i] = finite(o.vx[i]) + nx * kick;
    o.vy[i] = finite(o.vy[i]) + ny * kick;
    o.owner[i] = -1;
    o.flight[i] = FLIGHT_TIME;
    o.hit[i] = Math.max(o.hit[i], 0.6);
  }
}

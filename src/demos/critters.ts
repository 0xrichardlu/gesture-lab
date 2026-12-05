/**
 * Shadow creatures, drawn as silhouettes on a 2D canvas (used by the Shadows effect and its home card).
 * The caller sets fillStyle; eyes are drawn by `eye()` so they can be a different colour or channel.
 * Units: s = body length in px; the creature faces +x (flip with dir = -1); origin = body centre.
 */
export type Kind = 'rabbit' | 'dog' | 'bird';

export interface Critter {
  kind: Kind;
  x: number; y: number;      // canvas px
  s: number;                 // size px
  dir: 1 | -1;
  phase: number;             // gait / wingbeat cycle
  t: number;                 // age, seconds
  pause: number;             // seconds left standing still (rabbit / dog)
  bark: number;              // dog: seconds left of barking
  vy: number;                // bird: vertical speed (px/s)
  fade: number;              // 1 = solid, fades out at the end of its life
  seed: number;
}

const TAU = Math.PI * 2;

function ell(g: CanvasRenderingContext2D, x: number, y: number, rx: number, ry: number, rot = 0) {
  g.beginPath(); g.ellipse(x, y, rx, ry, rot, 0, TAU); g.fill();
}

/** Draw the body. Returns the eye position in canvas px (for the glint). */
export function drawCritter(g: CanvasRenderingContext2D, c: Critter): { x: number; y: number; r: number } {
  const { s } = c;
  g.save();
  g.translate(c.x, c.y);
  g.scale(c.dir, 1);
  let ex = 0, ey = 0, er = 0;
  if (c.kind === 'rabbit') {
    const p = c.pause > 0 ? 0 : c.phase % 1;
    const air = Math.sin(Math.PI * p);                 // 0 on the ground, 1 at the top of a hop
    g.translate(0, -air * 0.45 * s);
    g.rotate(-0.25 * Math.cos(Math.PI * p) * air);     // nose up on take-off, down on landing
    const twitch = c.pause > 0 ? Math.sin(c.t * 9) * 0.12 * (Math.sin(c.t * 1.7 + c.seed) > 0.3 ? 1 : 0) : 0;
    ell(g, 0, 0, 0.42 * s * (1 + air * 0.12), 0.3 * s * (1 - air * 0.1), -0.1);   // body
    ell(g, 0.38 * s, -0.27 * s, 0.19 * s, 0.18 * s);                               // head
    ell(g, 0.54 * s, -0.21 * s, 0.1 * s, 0.075 * s);                               // muzzle
    ell(g, 0.32 * s, -0.62 * s, 0.065 * s, 0.25 * s, -0.25 + twitch);              // near ear
    ell(g, 0.22 * s, -0.6 * s, 0.06 * s, 0.24 * s, -0.55 - twitch * 0.7);          // far ear
    ell(g, -0.45 * s, -0.08 * s, 0.09 * s, 0.09 * s);                              // tail
    ell(g, -0.18 * s - air * 0.18 * s, 0.24 * s + air * 0.05 * s, 0.24 * s, 0.085 * s, air * 0.5); // hind leg
    ell(g, 0.27 * s + air * 0.1 * s, 0.26 * s, 0.11 * s, 0.05 * s, -air * 0.6);    // front paw
    ex = 0.43 * s; ey = -0.31 * s; er = 0.035 * s;
  } else if (c.kind === 'dog') {
    const walking = c.pause <= 0;
    const ph = c.phase * TAU;
    // Legs (behind the body), a trot: diagonal pairs swing together
    g.lineCap = 'round';
    g.lineWidth = 0.085 * s;
    g.strokeStyle = g.fillStyle;
    const legs: [number, number][] = [[0.3, 0], [0.22, Math.PI], [-0.3, Math.PI], [-0.38, 0]];
    for (const [lx, off] of legs) {
      const a = walking ? Math.sin(ph + off) * 0.45 : 0;
      const kx = lx * s, ky = 0.1 * s, L = 0.42 * s;
      g.beginPath(); g.moveTo(kx, ky); g.lineTo(kx + Math.sin(a) * L, ky + Math.cos(a) * L); g.stroke();
    }
    const bob = walking ? Math.abs(Math.sin(ph)) * 0.03 * s : 0;
    g.translate(0, -bob);
    ell(g, 0, 0, 0.46 * s, 0.19 * s);                       // body
    ell(g, 0.3 * s, 0.0, 0.2 * s, 0.22 * s);                // chest
    // Neck and head
    g.beginPath();
    g.moveTo(0.28 * s, -0.12 * s); g.lineTo(0.48 * s, -0.42 * s); g.lineTo(0.62 * s, -0.3 * s); g.lineTo(0.45 * s, 0.02 * s);
    g.fill();
    ell(g, 0.55 * s, -0.33 * s, 0.15 * s, 0.13 * s);        // head
    const jaw = c.bark > 0 ? Math.max(0, Math.sin(c.bark * 22)) * 0.45 : 0;
    ell(g, 0.72 * s, -0.33 * s, 0.15 * s, 0.055 * s, -0.05);              // upper snout
    ell(g, 0.68 * s, -0.27 * s, 0.12 * s, 0.04 * s, 0.1 + jaw);           // jaw
    g.beginPath();                                                        // ear
    g.moveTo(0.46 * s, -0.4 * s); g.lineTo(0.5 * s, -0.66 * s); g.lineTo(0.6 * s, -0.42 * s); g.fill();
    // Tail: wags when standing
    const wag = walking ? Math.sin(ph) * 0.08 : Math.sin(c.t * 14) * 0.2;
    g.lineWidth = 0.07 * s;
    g.beginPath(); g.moveTo(-0.42 * s, -0.06 * s);
    g.quadraticCurveTo(-0.6 * s, -0.15 * s, -0.66 * s + wag * s, -0.42 * s); g.stroke();
    ex = 0.6 * s; ey = -0.37 * s; er = 0.028 * s;
  } else {
    const f = Math.sin(c.phase * TAU);                      // wing position, +1 = up
    const wing = (lag: number, k: number) => {
      const w = Math.sin(c.phase * TAU - lag);
      const tipY = (-0.12 - 0.5 * w) * s * k, tipX = -0.3 * s * k;
      g.beginPath();
      g.moveTo(0.1 * s, -0.05 * s);
      g.quadraticCurveTo(0.02 * s, tipY * 0.7, tipX, tipY);
      g.quadraticCurveTo(-0.16 * s, tipY * 0.35, -0.14 * s, -0.02 * s);
      g.closePath(); g.fill();
    };
    wing(0.5, 0.8);                                          // far wing
    g.translate(0, f * 0.03 * s);
    ell(g, 0, 0, 0.27 * s, 0.1 * s, -0.12);                  // body
    ell(g, 0.27 * s, -0.09 * s, 0.09 * s, 0.085 * s);        // head
    g.beginPath(); g.moveTo(0.34 * s, -0.12 * s); g.lineTo(0.5 * s, -0.07 * s); g.lineTo(0.34 * s, -0.04 * s); g.fill();
    g.beginPath(); g.moveTo(-0.2 * s, 0); g.lineTo(-0.5 * s, -0.1 * s); g.lineTo(-0.47 * s, 0.09 * s); g.fill(); // tail
    wing(0, 1);                                              // near wing
    ex = 0.3 * s; ey = -0.11 * s; er = 0.022 * s;
  }
  // Eye position back in canvas coords
  const m = g.getTransform();
  const p = new DOMPoint(ex, ey).matrixTransform(m);
  const k = Math.hypot(m.a, m.b);
  g.restore();
  const inv = g.getTransform().inverse();
  const q = new DOMPoint(p.x, p.y).matrixTransform(inv);
  return { x: q.x, y: q.y, r: er * (k / Math.hypot(g.getTransform().a, g.getTransform().b)) };
}

/** Move a free creature for dt seconds. W, H = canvas size; flee = point to run from (or null). */
export function stepCritter(c: Critter, dt: number, W: number, H: number, flee: { x: number; y: number } | null) {
  c.t += dt;
  let scared = false;
  if (flee && Math.hypot(flee.x - c.x, flee.y - c.y) < c.s * 1.6) {
    scared = true;
    c.dir = flee.x > c.x ? -1 : 1;
    c.pause = 0;
  }
  const hurry = scared ? 2 : 1;
  if (c.kind === 'rabbit') {
    if (c.pause > 0) { c.pause -= dt; return; }
    const before = c.phase % 1;
    c.phase += dt * 1.9 * hurry;
    c.x += c.dir * c.s * 1.25 * dt * hurry;
    // After a few hops, stop and look around
    if (c.phase % 1 < before && Math.sin(c.phase * 1.3 + c.seed) > 0.55) c.pause = 0.6 + (c.seed % 1) * 0.9;
  } else if (c.kind === 'dog') {
    if (c.bark > 0) c.bark -= dt;
    if (c.pause > 0) { c.pause -= dt; return; }
    c.phase += dt * 2.4 * hurry;
    c.x += c.dir * c.s * 0.95 * dt * hurry;
    if (Math.random() < dt * 0.25) { c.pause = 1.4; c.bark = 0.9; }
  } else {
    c.phase += dt * (5 + hurry);
    c.vy += (-c.s * 0.9 * hurry - c.vy) * Math.min(1, dt * 1.5);
    c.x += c.dir * c.s * 1.5 * dt * hurry;
    c.y += c.vy * dt + Math.sin(c.phase * TAU) * c.s * 0.15 * dt;
  }
  if (c.t > 22) c.fade -= dt / 1.5;
  const m = c.s * 1.5;
  return c.x < -m || c.x > W + m || c.y < -m || c.y > H + m;
}

export function newCritter(kind: Kind, x: number, y: number, s: number, dir: 1 | -1): Critter {
  return { kind, x, y, s, dir, phase: 0, t: 0, pause: kind === 'bird' ? 0 : 0.35, bark: 0, vy: kind === 'bird' ? -s * 0.3 : 0, fade: 1, seed: Math.random() * 10 };
}

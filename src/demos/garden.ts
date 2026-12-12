import * as THREE from 'three';
import { Hold, type Frame, type Hand } from '../core/gestures';
import type { Demo, DemoCtx } from './types';
import { FLOWER_KINDS, FlowerAssets, FlowerModel, PALETTES } from './flower';
import { LEAF_SHAPES, leafGeometry, leafMaterial, leafShadowMaterial, stemMaterial, tendrilGeometry, vineMaterial, vineShadowMaterial } from './foliage';

/**
 * Garden: point a finger and a vine grows along its path, sprouting leaves, tendrils and flowers.
 * The flowers open and close with your other hand.
 */

const MAXP = 900;          // max path points per vine
const MAX_VINES = 14;
const GROW_SPEED = 2.2;    // world units per second
const VINE_W = 0.062;
const NODE_GAP = 0.7;      // spacing of the spring skeleton along a vine (world units)
const BRUSH_R = 1.6;       // how far a moving hand pushes plants

const easeOutCubic = (x: number) => 1 - Math.pow(1 - Math.min(1, Math.max(0, x)), 3);
const smooth = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/** Wind: a few travelling waves with incommensurate frequencies and slow gust swells. Returns a force. */
function wind(x: number, y: number, t: number, out: { x: number; y: number }) {
  const gust = 0.55 + 0.3 * Math.sin(t * 0.23) + 0.25 * Math.sin(t * 0.61 + 1.3);
  out.x = gust * (0.25 + Math.sin(x * 0.45 - t * 1.3) * 0.5 + Math.sin(x * 0.9 + y * 0.4 - t * 2.1) * 0.25 + Math.sin(y * 0.7 - t * 0.9 + 2) * 0.15) * 0.7;
  out.y = gust * (Math.sin(x * 0.6 + y * 0.3 + t * 1.1) * 0.5 + Math.sin(y * 0.8 - t * 1.7) * 0.3) * 0.3;
  return out;
}

const softVert = /* glsl */ `attribute float aA; varying float vA; uniform float uSize;
void main(){ vA = aA; vec4 mv = modelViewMatrix * vec4(position,1.0); gl_PointSize = uSize * (10.0 / -mv.z); gl_Position = projectionMatrix * mv; }`;
const softFrag = /* glsl */ `varying float vA; uniform vec3 uColor;
void main(){ float d = length(gl_PointCoord - 0.5) * 2.0; gl_FragColor = vec4(uColor * exp(-d*d*6.0) * vA, 1.0); }`;

interface Tendril { mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>; s: number; pathIndex: number; side: number; size: number; born: number; phase: number }
interface Leaf {
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>; shadow: THREE.Mesh; s: number; pathIndex: number; side: number; size: number; born: number; phase: number; tilt: number; roll: number;
  ang: number; angV: number; fallAt: number; fall?: { vx: number; vy: number; spin: number };
}
interface Flower {
  model: FlowerModel; stem: THREE.Mesh; s: number; pathIndex: number; side: number; size: number; born: number; phase: number;
  open: number; vel: number; k: number; falling?: { v: THREE.Vector2; spin: number }[];
  ang: number; angV: number; nod: number; nodV: number;
}
interface Vine {
  path: number[]; cum: number[]; total: number; grown: number; drawing: boolean;
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>; shadow: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  pos: Float32Array; perp: Float32Array; sArr: Float32Array; dist: Float32Array; leafShadowMat: THREE.ShaderMaterial;
  ribbonCenters: Float32Array; ribbonDistances: Float32Array;
  leaves: Leaf[]; flowers: Flower[]; tendrils: Tendril[]; nextLeaf: number; nextFlower: number; nextTendril: number; side: number; leafSet: number;
  seed: number; wilt: number; wiltSpeed: number; dark: THREE.Color; light: THREE.Color;
  /** Spring skeleton: one node every NODE_GAP of arc length (node 0 = the root, fixed) */
  ndx: number[]; ndy: number[]; nvx: number[]; nvy: number[];
  born: number; speedK: number; tipLive: number; tnx: number; tny: number;
  /** Drawn by hand (the tip chases the finger) rather than grown on its own (halo) */
  handDrawn: boolean;
}

export function garden(): Demo {
  let ctx!: DemoCtx;
  let scene!: THREE.Scene;
  const vines: Vine[] = [];
  let cur: Vine | null = null;
  let lastPoint = -1;
  /** The hand currently drawing: once a stroke starts it continues while the index finger stays up */
  let drawId: string | null = null;
  const pen = new THREE.Vector2();
  let target = 0.5;
  const clearHold = new Hold(300);
  const haloHold = new Hold(700);
  let haloAt = -10;
  /** Halo vines waiting for their start time, so the halo climbs in a ripple rather than all at once */
  let pendingHalo: { at: number; pts: THREE.Vector3[]; speedK: number }[] = [];
  let leafGeos: THREE.BufferGeometry[][] = [], tendrilGeos: THREE.BufferGeometry[] = [], stemGeo!: THREE.PlaneGeometry;
  let acrossAttr!: THREE.BufferAttribute;
  let assets!: FlowerAssets;
  // Ambient light: sample the camera image's average color every so often
  const ambCanvas = document.createElement('canvas');
  ambCanvas.width = ambCanvas.height = 4;
  const ambCtx = ambCanvas.getContext('2d', { willReadFrequently: true })!;
  let ambT = 0;
  let quadIndex!: THREE.BufferAttribute;
  // Pollen
  const PN = 160;
  let pollenGeo!: THREE.BufferGeometry;
  const pPos = new Float32Array(PN * 3), pA = new Float32Array(PN), pVel = new Float32Array(PN * 2), pLife = new Float32Array(PN), pAge = new Float32Array(PN);
  let seed!: THREE.Points;
  let time = 0;

  // ---------- Path sampling ----------
  /** Point at arc length s on the drawn path (no motion), written to out; returns the tangent angle */
  function rest(v: Vine, s: number, out: THREE.Vector2, cursor?: { pathIndex: number }) {
    const { cum, path } = v;
    const n = cum.length;
    if (n < 2) { out.set(path[0], path[1]); return 0; }
    s = Math.min(Math.max(s, 0), cum[n - 1]);
    let lo: number, hi: number;
    if (cursor) {
      lo = Math.min(n - 2, Math.max(0, cursor.pathIndex));
      while (lo > 0 && cum[lo] > s) lo--;
      while (lo < n - 2 && cum[lo + 1] <= s) lo++;
      hi = lo + 1;
      cursor.pathIndex = lo;
    } else {
      lo = 0; hi = n - 1;
      while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (cum[mid] <= s) lo = mid; else hi = mid; }
    }
    const seg = cum[hi] - cum[lo] || 1;
    const f = (s - cum[lo]) / seg;
    const x0 = path[lo * 2], y0 = path[lo * 2 + 1], x1 = path[hi * 2], y1 = path[hi * 2 + 1];
    out.set(x0 + (x1 - x0) * f, y0 + (y1 - y0) * f);
    return Math.atan2(y1 - y0, x1 - x0);
  }
  /** Point at arc length s including the plant's motion (skeleton springs + growing-tip sway); returns the tangent angle */
  function sample(v: Vine, s: number, out: THREE.Vector2, cursor?: { pathIndex: number }) {
    const a = rest(v, s, out, cursor);
    dispAt(v, s, out);
    return a;
  }
  /** Adds the skeleton's displacement at arc length s (linear between nodes) */
  function dispAt(v: Vine, s: number, out: THREE.Vector2) {
    const n = v.ndx.length;
    if (n >= 2) {
      const fi = Math.min(n - 1.001, Math.max(0, s / NODE_GAP)), i = Math.floor(fi), f = fi - i;
      out.x += v.ndx[i] * (1 - f) + v.ndx[i + 1] * f;
      out.y += v.ndy[i] * (1 - f) + v.ndy[i + 1] * f;
    }
    // Circumnutation: a growing tip sways from side to side, as if searching
    const d = v.grown - s;
    if (v.tipLive > 0.001 && d < 0.4) {
      const k = Math.pow((0.4 - Math.max(0, d)) / 0.4, 2) * v.tipLive * Math.sin(time * 2.6 + v.seed) * 0.05;
      out.x += v.tnx * k; out.y += v.tny * k;
    }
  }
  /** Skeleton velocity at arc length s */
  function velAt(v: Vine, s: number, out: { x: number; y: number }) {
    const n = v.nvx.length;
    out.x = out.y = 0;
    if (n < 2) return out;
    const fi = Math.min(n - 1.001, Math.max(0, s / NODE_GAP)), i = Math.floor(fi), f = fi - i;
    out.x = v.nvx[i] * (1 - f) + v.nvx[i + 1] * f;
    out.y = v.nvy[i] * (1 - f) + v.nvy[i + 1] * f;
    return out;
  }

  // ---------- Physics: wind + hands push the skeleton; springs pull it back ----------
  const W = { x: 0, y: 0 }, NV = { x: 0, y: 0 };
  const R = new THREE.Vector2();
  /** Moving hand points this frame: position + velocity (world), and whether it is the drawing fingertip */
  let brushers: { x: number; y: number; vx: number; vy: number; drawing: boolean }[] = [];
  const prevHandPts = new Map<string, { x: number; y: number; vx: number; vy: number }>();

  function updateBrushers(hands: Hand[], dt: number) {
    const { stage } = ctx;
    const seen = new Set<string>();
    brushers = [];
    for (const h of hands) {
      for (const [key, p] of [[h.id + ':p', h.palm], [h.id + ':t', h.lm[8]]] as const) {
        seen.add(key);
        const w = stage.toWorld(p.x, p.y);
        const prev = prevHandPts.get(key);
        let vx = 0, vy = 0;
        if (prev && dt > 0) {
          vx = prev.vx + ((w.x - prev.x) / dt - prev.vx) * 0.5;
          vy = prev.vy + ((w.y - prev.y) / dt - prev.vy) * 0.5;
        }
        prevHandPts.set(key, { x: w.x, y: w.y, vx, vy });
        brushers.push({ x: w.x, y: w.y, vx, vy, drawing: h.gesture === 'point' });
      }
    }
    for (const k of [...prevHandPts.keys()]) if (!seen.has(k)) prevHandPts.delete(k);
  }

  function stepSkeleton(v: Vine, dt: number) {
    // Grow the node chain along with the path
    while (v.ndx.length * NODE_GAP <= v.total + NODE_GAP) { v.ndx.push(0); v.ndy.push(0); v.nvx.push(0); v.nvy.push(0); }
    const n = Math.min(v.ndx.length, Math.ceil(v.grown / NODE_GAP) + 2);
    const live = 1 - Math.min(1, v.wilt) * 0.5;
    const sub = 2, h = dt / sub;
    for (let it = 0; it < sub; it++) {
      for (let i = 1; i < n; i++) {
        const s = i * NODE_GAP;
        rest(v, s, R);
        const k = 18 / (1 + s * 0.35), c = 2.2 * Math.sqrt(k) * 0.45;
        const dx = v.ndx[i], dy = v.ndy[i];
        let fx = -k * dx - c * v.nvx[i], fy = -k * dy - c * v.nvy[i];
        const md = Math.hypot(dx, dy), soft = (0.2 + s * 0.06) * 0.55;
        if (md > soft) { const e = (md - soft) / md * k * 4; fx -= dx * e; fy -= dy * e; }
        // Neighbour coupling keeps the chain smooth (the last node only feels its parent)
        const nx = i + 1 < n ? v.ndx[i + 1] : dx, ny = i + 1 < n ? v.ndy[i + 1] : dy;
        fx += 6 * (v.ndx[i - 1] + nx - 2 * dx); fy += 6 * (v.ndy[i - 1] + ny - 2 * dy);
        wind(R.x, R.y, time, W);
        const reach = Math.min(1, s / 2.5); // close to the root the stem barely moves
        fx += W.x * reach * live; fy += W.y * reach * live;
        for (const b of brushers) {
          if (b.drawing && v === cur) continue;
          const ddx = R.x + dx - b.x, ddy = R.y + dy - b.y, d = Math.hypot(ddx, ddy);
          if (d > BRUSH_R) continue;
          const fall = 1 - d / BRUSH_R, g = fall * fall * 3 * live;
          fx += b.vx * g; fy += b.vy * g;
        }
        v.nvx[i] += fx * h; v.nvy[i] += fy * h;
        v.ndx[i] += v.nvx[i] * h; v.ndy[i] += v.nvy[i] * h;
        // Keep it a plant, not a rope: well past its usual sway it stiffens sharply (a hard stop only as a safety net)
        const m = Math.hypot(v.ndx[i], v.ndy[i]), lim = 0.2 + s * 0.06;
        if (m > lim) { v.ndx[i] *= lim / m; v.ndy[i] *= lim / m; }
      }
    }
  }

  // ---------- Creation ----------
  function newVine(x: number, y: number): Vine {
    const pos = new Float32Array(MAXP * 2 * 3), perp = new Float32Array(MAXP * 2 * 2);
    const sArr = new Float32Array(MAXP * 2), dist = new Float32Array(MAXP * 2);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aPerp', new THREE.BufferAttribute(perp, 2).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aS', new THREE.BufferAttribute(sArr, 1).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aDist', new THREE.BufferAttribute(dist, 1).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aAcross', acrossAttr);
    geo.setIndex(quadIndex);
    geo.setDrawRange(0, 0);
    const hue = 0.27 + (Math.random() - 0.5) * 0.06;
    const dark = new THREE.Color().setHSL(hue + 0.04, 0.5, 0.12), light = new THREE.Color().setHSL(hue, 0.5, 0.4);
    const mesh = new THREE.Mesh(geo, vineMaterial(dark, light, assets.ambient));
    mesh.frustumCulled = false;
    mesh.renderOrder = 1;
    const shadow = new THREE.Mesh(geo, vineShadowMaterial());
    shadow.frustumCulled = false;
    shadow.renderOrder = 0.9;
    scene.add(shadow, mesh);
    const v: Vine = {
      path: [x, y], cum: [0], total: 0, grown: 0, drawing: true, mesh, shadow, pos, perp, sArr, dist, leafShadowMat: leafShadowMaterial(),
      ribbonCenters: new Float32Array(MAXP * 2), ribbonDistances: new Float32Array(MAXP),
      leaves: [], flowers: [], tendrils: [], nextLeaf: 0.3, nextFlower: 0.9 + Math.random() * 0.5, nextTendril: 0.8 + Math.random(),
      side: Math.random() < 0.5 ? 1 : -1, leafSet: (Math.random() * LEAF_SHAPES.length) | 0,
      seed: Math.random() * 100, wilt: 0, wiltSpeed: 0, dark, light,
      ndx: [0], ndy: [0], nvx: [0], nvy: [0], born: time, speedK: 1, tipLive: 0, tnx: 0, tny: 0, handDrawn: false,
    };
    vines.push(v);
    const alive = vines.filter((x) => !x.wiltSpeed);
    if (alive.length > MAX_VINES) wiltVine(alive[0], 0.35);
    return v;
  }

  function addLeaf(v: Vine, s: number) {
    // Each vine keeps one leaf family (ovate / heart / lance) with three variations
    const set = leafGeos[v.leafSet];
    const geo = set[(Math.random() * set.length) | 0];
    // Natural leaf green: slightly olive, low saturation, a little different per leaf.
    // About a third of the leaves sit behind the vine and are a bit darker, which gives the plant depth.
    const back = Math.random() < 0.35;
    const h = 0.25 + (Math.random() - 0.5) * 0.05;
    const lk = back ? 0.8 : 1;
    const mat = leafMaterial(new THREE.Color().setHSL(h + 0.02, 0.42, 0.09 * lk), new THREE.Color().setHSL(h, 0.4, (0.3 + Math.random() * 0.06) * lk), assets.ambient);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.renderOrder = back ? 0.97 : 2;
    mesh.rotation.order = 'ZYX'; // roll around the leaf's long axis (x) first, then turn to the growth direction (z)
    mesh.scale.setScalar(0);
    const shadow = new THREE.Mesh(geo, v.leafShadowMat);
    shadow.renderOrder = 0.95;
    shadow.scale.setScalar(0);
    scene.add(shadow, mesh);
    v.side = -v.side;
    v.leaves.push({ mesh, shadow, s, pathIndex: 0, side: v.side, size: (0.52 + Math.random() * 0.26) * (back ? 0.9 : 1) * (v.leafSet === 2 ? 0.85 : 1), born: -1, phase: Math.random() * 6,
      tilt: 0.7 + Math.random() * 0.45, roll: (0.25 + Math.random() * 0.45) * (Math.random() < 0.5 ? 1 : -1),
      ang: 0, angV: 0, fallAt: 99 });
  }

  function addTendril(v: Vine, s: number) {
    const geo = tendrilGeos[(Math.random() * tendrilGeos.length) | 0];
    const mesh = new THREE.Mesh(geo, vineMaterial(v.dark.clone().lerp(v.light, 0.3), v.light.clone().offsetHSL(0.02, 0, 0.08), assets.ambient));
    mesh.material.uniforms.uCut.value = 0;
    mesh.renderOrder = 1.2;
    mesh.frustumCulled = false;
    mesh.visible = false;
    scene.add(mesh);
    v.tendrils.push({ mesh, s, pathIndex: 0, side: -v.side, size: 0.9 + Math.random() * 0.5, born: -1, phase: Math.random() * 6 });
  }

  function addFlower(v: Vine, s: number) {
    const kind = FLOWER_KINDS[(Math.random() * FLOWER_KINDS.length) | 0];
    const pals = PALETTES[kind];
    const model = new FlowerModel(assets, pals[(Math.random() * pals.length) | 0], kind);
    model.group.scale.setScalar(0);
    const stem = new THREE.Mesh(stemGeo, stemMaterial(v.dark.clone().lerp(v.light, 0.4), v.light, assets.ambient));
    stem.renderOrder = 1.5;
    stem.visible = false; // hidden until the vine has grown this far
    model.shadow.visible = false;
    scene.add(stem, model.shadow, model.group);
    const k = 7 + Math.random() * 6;
    v.flowers.push({ model, stem, s, pathIndex: 0, side: v.side, size: 0.6 + Math.random() * 0.2, born: -1, phase: Math.random() * 6, open: 0, vel: 0, k, ang: 0, angV: 0, nod: 0, nodV: 0 });
  }

  function pushPoint(v: Vine, x: number, y: number) {
    const n = v.path.length / 2;
    if (n >= MAXP - 1) return;
    v.total += Math.hypot(x - v.path[n * 2 - 2], y - v.path[n * 2 - 1]);
    v.path.push(x, y);
    v.cum.push(v.total);
  }

  function addPoint(v: Vine, x: number, y: number, schedule = true) {
    const n = v.path.length / 2;
    const lx = v.path[n * 2 - 2], ly = v.path[n * 2 - 1];
    const d = Math.hypot(x - lx, y - ly);
    if (d < 0.045) return;
    if (d > 0.1 && n >= 2) {
      // At low frame rates points arrive far apart: subdivide with a Hermite curve whose entry
      // tangent continues the previous segment, so the vine stays smooth
      const px0 = v.path[n * 2 - 4], py0 = v.path[n * 2 - 3];
      const pl = Math.hypot(lx - px0, ly - py0) || 1;
      const m0x = ((lx - px0) / pl) * d, m0y = ((ly - py0) / pl) * d;
      const m1x = x - lx, m1y = y - ly;
      const steps = Math.ceil(d / 0.06);
      for (let k = 1; k < steps; k++) {
        const t = k / steps, t2 = t * t, t3 = t2 * t;
        const h00 = 2 * t3 - 3 * t2 + 1, h10 = t3 - 2 * t2 + t, h01 = -2 * t3 + 3 * t2, h11 = t3 - t2;
        pushPoint(v, h00 * lx + h10 * m0x + h01 * x + h11 * m1x, h00 * ly + h10 * m0y + h01 * y + h11 * m1y);
      }
    }
    pushPoint(v, x, y);
    if (!schedule) return;
    while (v.total > v.nextLeaf) { addLeaf(v, v.nextLeaf); v.nextLeaf += 0.34 + Math.random() * 0.3; }
    while (v.total > v.nextFlower) { addFlower(v, v.nextFlower); v.nextFlower += 1.4 + Math.random() * 0.9; }
    while (v.total > v.nextTendril) { addTendril(v, v.nextTendril); v.nextTendril += 1.3 + Math.random() * 1.2; }
  }

  /** End of a stroke: the tip curls into a small tightening spiral */
  function endStroke(v: Vine) {
    v.drawing = false;
    if (v.total < 0.5) { removeVine(v); return; }
    const n = v.path.length / 2;
    let a = Math.atan2(v.path[n * 2 - 1] - v.path[n * 2 - 3], v.path[n * 2 - 2] - v.path[n * 2 - 4]);
    let x = v.path[n * 2 - 2], y = v.path[n * 2 - 1];
    const dir = Math.random() < 0.5 ? 1 : -1;
    for (let k = 0; k < 46; k++) {
      a += dir * (0.12 + k * 0.006);
      const step = 0.05 * (1 - k / 56);
      // Each curl step is short, so push it directly instead of going through the min-spacing filter
      x += Math.cos(a) * step; y += Math.sin(a) * step;
      pushPoint(v, x, y);
    }
  }

  function wiltVine(v: Vine, speed: number) {
    if (v.wiltSpeed) return;
    v.wiltSpeed = speed;
    for (const l of v.leaves) if (Math.random() < 0.4) l.fallAt = 0.5 + Math.random() * 0.6;
    if (v === cur) cur = null;
    for (const fl of v.flowers) {
      if (fl.born < 0) continue;
      fl.falling = fl.model.petals.map(() => ({ v: new THREE.Vector2((Math.random() - 0.5) * 0.6, -0.2 - Math.random() * 0.4), spin: (Math.random() - 0.5) * 3 }));
      fl.model.petals.forEach((p) => scene.attach(p)); // detach from the flower, keeping the current world pose
    }
  }

  function removeVine(v: Vine) {
    scene.remove(v.mesh, v.shadow);
    v.mesh.geometry.dispose();
    v.mesh.material.dispose();
    v.shadow.material.dispose();
    v.leafShadowMat.dispose();
    for (const l of v.leaves) { scene.remove(l.mesh, l.shadow); l.mesh.material.dispose(); }
    for (const t of v.tendrils) { scene.remove(t.mesh); t.mesh.material.dispose(); }
    for (const fl of v.flowers) {
      scene.remove(fl.model.group, fl.model.shadow, fl.stem, ...fl.model.petals);
      fl.model.dispose(); (fl.stem.material as THREE.Material).dispose();
    }
    vines.splice(vines.indexOf(v), 1);
    if (cur === v) cur = null;
  }

  // ---------- Per frame ----------
  const P = new THREE.Vector2(), Q = new THREE.Vector2();

  function buildRibbon(v: Vine) {
    const { cum, path, pos, perp, sArr, dist } = v;
    const g = v.grown;
    // Samples: every path point with cum <= grown, plus an interpolated point at grown
    const { ribbonCenters: pts, ribbonDistances: ss } = v;
    let m = 0;
    for (let i = 0; i < cum.length && cum[i] < g; i++) {
      P.set(path[i * 2], path[i * 2 + 1]);
      dispAt(v, cum[i], P);
      pts[m * 2] = P.x; pts[m * 2 + 1] = P.y; ss[m] = cum[i]; m++;
    }
    sample(v, g, P);
    pts[m * 2] = P.x; pts[m * 2 + 1] = P.y; ss[m] = g; m++;
    if (m < 2) { v.mesh.geometry.setDrawRange(0, 0); return; }
    for (let i = 0; i < m; i++) {
      const a = Math.max(0, i - 1), b = Math.min(m - 1, i + 1);
      let tx = pts[b * 2] - pts[a * 2], ty = pts[b * 2 + 1] - pts[a * 2 + 1];
      const tl = Math.hypot(tx, ty) || 1; tx /= tl; ty /= tl;
      const u = ss[i] / Math.max(g, 0.01);
      const w = VINE_W * (0.3 + 0.7 * Math.pow(1 - u, 0.8)) * Math.min(1, (g - ss[i]) / 0.25 + 0.15) * (1 - v.wilt * 0.3);
      const x = pts[i * 2], y = pts[i * 2 + 1];
      const p = i * 6;
      pos[p] = x - ty * w; pos[p + 1] = y + tx * w; pos[p + 2] = 0;
      pos[p + 3] = x + ty * w; pos[p + 4] = y - tx * w; pos[p + 5] = 0;
      const q = i * 4;
      perp[q] = -ty; perp[q + 1] = tx; perp[q + 2] = -ty; perp[q + 3] = tx; // side vertices = center ± perp·w (aAcross = +1 / -1)
      sArr[i * 2] = sArr[i * 2 + 1] = u;
      dist[i * 2] = dist[i * 2 + 1] = ss[i];
    }
    const geo = v.mesh.geometry;
    for (const k of ['position', 'aPerp', 'aS', 'aDist']) geo.attributes[k].needsUpdate = true;
    geo.setDrawRange(0, (m - 1) * 6);
  }

  function updateVine(v: Vine, dt: number) {
    // Growth: while drawing the tip chases the finger (fast when far behind, settling as it catches up);
    // afterwards it grows in gentle surges. Either way it eases in at the start.
    const ease = v.handDrawn ? 1 : smooth(0, 0.4, time - v.born);
    const lag = v.total - v.grown;
    const speed = v.handDrawn
      ? Math.min(10, Math.max(v.drawing ? 0.5 : 1, 0.5 + lag * 6))
      : v.speedK * (0.75 + 0.5 * (0.5 + 0.35 * Math.sin(time * 0.8 + v.seed) + 0.15 * Math.sin(time * 2.3 + v.seed * 2)));
    v.grown = Math.min(v.total, v.grown + GROW_SPEED * speed * ease * dt);
    v.tipLive += ((v.grown < v.total - 1e-3 ? 1 : 0) - v.tipLive) * Math.min(1, dt / 0.3);
    {
      const a = rest(v, Math.max(0, v.grown - 0.05), P);
      v.tnx = -Math.sin(a); v.tny = Math.cos(a);
    }
    if (v.wiltSpeed) v.wilt = Math.min(1.6, v.wilt + v.wiltSpeed * dt);
    stepSkeleton(v, dt);
    const fade = 1 - Math.max(0, v.wilt - 1) / 0.6;
    v.mesh.material.uniforms.uAlpha.value = fade;
    v.mesh.material.uniforms.uWilt.value = Math.min(1, v.wilt);
    v.shadow.material.uniforms.uAlpha.value = fade * (1 - Math.min(1, v.wilt) * 0.4);
    v.leafShadowMat.uniforms.uAlpha.value = fade * (1 - Math.min(1, v.wilt) * 0.4);
    buildRibbon(v);

    for (const l of v.leaves) {
      if (l.born < 0) { if (v.grown >= l.s) l.born = time + 0.05 + Math.random() * 0.25; else continue; }
      if (time < l.born) continue;
      if (l.fall) {
        // Detached: drifts down, swinging and spinning, and fades
        l.fall.vy = Math.max(-0.7, l.fall.vy - 0.6 * dt);
        l.mesh.position.x += (l.fall.vx + Math.sin(time * 2.4 + l.phase) * 0.35) * dt;
        l.mesh.position.y += l.fall.vy * dt;
        l.mesh.rotation.z += l.fall.spin * dt;
        l.mesh.rotation.x += l.fall.spin * 0.7 * dt;
        l.mesh.material.uniforms.uAlpha.value = fade * Math.max(0, 1 - (v.wilt - l.fallAt) / 1.1);
        continue;
      }
      if (v.wilt >= l.fallAt) {
        l.fall = { vx: (Math.random() - 0.5) * 0.4, vy: -0.05, spin: (Math.random() - 0.5) * 4 };
        l.shadow.visible = false;
        continue;
      }
      const a = sample(v, l.s, P, l);
      // Unfurl: starts small, curled edge-on and lying along the stem, then opens out (no overshoot)
      const p = easeOutCubic((time - l.born) / 1.2);
      const tilt = 0.1 + (l.tilt - 0.1) * p;
      const roll = Math.sign(l.roll) * 1.35 + (l.roll - Math.sign(l.roll) * 1.35) * p;
      // Secondary motion: an angular spring driven by how the stem moves across the leaf and by the wind
      const na = a + l.side * tilt + Math.PI / 2;
      velAt(v, l.s, NV); wind(P.x, P.y, time, W);
      const drive = (NV.x * Math.cos(na) + NV.y * Math.sin(na)) * 3 + (W.x * Math.cos(na) + W.y * Math.sin(na)) * 0.6;
      l.angV += (-40 * l.ang - 4.4 * l.angV + drive) * dt;
      l.ang = Math.max(-0.8, Math.min(0.8, l.ang + l.angV * dt));
      const droop = Math.pow(Math.min(1, v.wilt), 1.6) * 0.9 * l.side;
      l.mesh.position.set(P.x, P.y, 0.05);
      l.mesh.rotation.z = a + l.side * tilt + l.ang + Math.sin(time * 3.1 + l.phase) * 0.025 - droop;
      l.mesh.rotation.x = roll + l.ang * 0.6 * l.side;
      const ls = l.size * (0.05 + 0.95 * p);
      l.mesh.scale.set(ls, ls * l.side, ls);
      l.shadow.position.set(P.x + 0.05, P.y - 0.07, 0.02);
      l.shadow.rotation.z = l.mesh.rotation.z;
      l.shadow.scale.set(ls, ls * l.side * Math.cos(l.mesh.rotation.x), ls);
      l.mesh.material.uniforms.uWilt.value = Math.min(1, v.wilt);
      l.mesh.material.uniforms.uAlpha.value = fade;
    }

    for (const t of v.tendrils) {
      if (t.born < 0) { if (v.grown >= t.s) { t.born = time; t.mesh.visible = true; } else continue; }
      const a = sample(v, t.s, P, t);
      t.mesh.position.set(P.x, P.y, 0.02);
      t.mesh.rotation.z = a + t.side * 0.6 + Math.sin(time * 1.2 + t.phase) * 0.08 - v.wilt * 0.6 * t.side;
      t.mesh.scale.set(t.size, t.size * t.side, 1);
      const u = t.mesh.material.uniforms;
      u.uCut.value = easeOutCubic((time - t.born) / 1.6);
      u.uAlpha.value = fade;
      u.uWilt.value = Math.min(1, v.wilt);
    }

    for (const fl of v.flowers) {
      if (fl.falling) {
        fl.model.petals.forEach((p, i) => {
          const s = fl.falling![i];
          s.v.y -= 0.35 * dt;
          p.position.x += (s.v.x + Math.sin(time * 2 + i) * 0.3) * dt;
          p.position.y += s.v.y * dt;
          p.rotation.z += s.spin * dt;
        });
        fl.model.setFade(Math.max(0, 1 - v.wilt / 1.4), Math.min(1, v.wilt) * 0.6);
        (fl.stem.material as THREE.ShaderMaterial).uniforms.uAlpha.value = fade;
        continue;
      }
      if (fl.born < 0) { if (v.grown >= fl.s) { fl.born = time; fl.stem.visible = fl.model.shadow.visible = true; } else continue; }
      const a = sample(v, fl.s, P, fl);
      // Short stalk: leaves the vine along its normal, bending slightly upwards
      // Head on a short stalk: the stalk swings behind the vine's motion (angular spring), the head nods
      velAt(v, fl.s, NV); wind(P.x, P.y, time, W);
      const na0 = a + fl.side * (Math.PI / 2 - 0.35);
      const across = (NV.x + W.x * 0.2) * -Math.sin(na0) + (NV.y + W.y * 0.2) * Math.cos(na0);
      fl.angV += (-30 * fl.ang - 3.8 * fl.angV - across * 2.5) * dt;
      fl.ang = Math.max(-0.7, Math.min(0.7, fl.ang + fl.angV * dt));
      fl.nodV += (-22 * fl.nod - 3 * fl.nodV + (NV.y + W.y * 0.3) * 1.5) * dt;
      fl.nod = Math.max(-0.5, Math.min(0.5, fl.nod + fl.nodV * dt));
      const na = na0 + fl.ang;
      // The stalk extends first, then the head swells as a bud
      const age = time - fl.born;
      const grow = easeOutCubic((age - 0.4) / 1.1);
      const stemLen = 0.32 * easeOutCubic(age / 0.8);
      Q.set(P.x + Math.cos(na) * stemLen, P.y + Math.sin(na) * stemLen);
      fl.stem.position.set((P.x + Q.x) / 2, (P.y + Q.y) / 2, 0);
      fl.stem.rotation.z = na;
      (fl.stem.material as THREE.ShaderMaterial).uniforms.uPerp.value.set(-Math.sin(na), Math.cos(na));
      (fl.stem.material as THREE.ShaderMaterial).uniforms.uAlpha.value = fade;
      fl.stem.scale.set(Math.max(stemLen, 1e-3), 1, 1);
      // Open/close: an underdamped spring follows the hand's openness, each flower with its own rhythm
      // A new flower is a closed bud for a moment before it starts to follow the bloom target
      const tgt = Math.min(target + Math.sin(time * 0.7 + fl.phase) * 0.04, smooth(0.9, 2.6, age));
      fl.vel += ((tgt - fl.open) * fl.k - fl.vel * Math.sqrt(fl.k) * 1.1) * dt;
      fl.open = Math.min(1.05, Math.max(0, fl.open + fl.vel * dt));
      const o = fl.open;
      fl.model.update(o, time, Math.max(fl.size * grow, 1e-3), Q.x, Q.y);
      fl.model.nudge(fl.ang * 0.5, fl.nod);
      fl.model.setFade(fade, Math.min(1, v.wilt));

      // Pollen
      if (o > 0.85 && Math.random() < dt * 0.7) emitPollen(Q.x, Q.y);
    }
    if (v.wilt >= 1.6) removeVine(v);
  }

  function emitPollen(x: number, y: number) {
    let i = pLife.findIndex((l, k) => pAge[k] >= l);
    if (i < 0) return;
    pPos.set([x + (Math.random() - 0.5) * 0.1, y + (Math.random() - 0.5) * 0.1, 0.05], i * 3);
    pVel[i * 2] = (Math.random() - 0.5) * 0.15;
    pVel[i * 2 + 1] = 0.18 + Math.random() * 0.15;
    pLife[i] = 3 + Math.random() * 2;
    pAge[i] = 0;
  }

  function updatePollen(dt: number) {
    for (let i = 0; i < PN; i++) {
      if (pAge[i] >= pLife[i]) { pA[i] = 0; continue; }
      pAge[i] += dt;
      const t = pAge[i] / pLife[i];
      pPos[i * 3] += (pVel[i * 2] + Math.sin(time * 1.3 + i) * 0.08) * dt;
      pPos[i * 3 + 1] += pVel[i * 2 + 1] * dt;
      pA[i] = Math.sin(t * Math.PI) * 0.9;
    }
    pollenGeo.attributes.position.needsUpdate = true;
    pollenGeo.attributes.aA.needsUpdate = true;
  }

  /**
   * "Living halo": vines crawl up along the person's outline, from the shoulders over the head.
   * Each path is traced on the segmentation mask, pushed a little outwards (so they don't all overlap),
   * then fed through the normal vine machinery, so leaves, tendrils and flowers come for free.
   */
  function growHalo() {
    const { stage } = ctx;
    const body = stage.body;
    if (!body.present || time - haloAt < 3) return;
    haloAt = time;
    const { y0, y1 } = body.bbox;
    const heights = [0.92, 0.78, 0.62, 0.48];
    for (const side of [0, 1]) {
      heights.forEach((h, j) => {
        const y = Math.min(0.97, y0 + (y1 - y0) * h);
        const e = body.edgesAt(y);
        if (e.length < 2) return;
        const start = side === 0 ? e[0] : e[e.length - 1];
        const pts = body.trace(start, { x: 0, y: -1 }, 34 + j * 10 + Math.floor(Math.random() * 8));
        if (pts.length < 6) return;
        // Push outwards, away from the body's centre line, by a different distance per vine
        const off = 0.012 + j * 0.016;
        const world = pts.map((p, k) => {
          const q = pts[Math.min(pts.length - 1, k + 1)], o = pts[Math.max(0, k - 1)];
          let nx = -(q.y - o.y), ny = q.x - o.x;
          const l = Math.hypot(nx, ny) || 1; nx /= l; ny /= l;
          if (nx * (p.x - body.centroid.x) + ny * (p.y - body.centroid.y) < 0) { nx = -nx; ny = -ny; }
          return stage.toWorld(p.x + (nx * off) / body.aspect, p.y + ny * off);
        });
        pendingHalo.push({ at: time + 0.15 * j + side * 0.08 + Math.random() * 0.15, pts: world, speedK: 0.8 + Math.random() * 0.4 });
      });
    }
  }

  function handleInput(hands: Hand[], dt: number) {
    const { stage } = ctx;
    // Start a stroke with a clear "point"; keep drawing as long as the index finger stays up
    // (a half-raised middle finger or a one-frame misclassification must not break the stroke)
    const keeps = (h: Hand) => h.fingers[0] && h.gesture !== 'open' && h.gesture !== 'fist' && h.gesture !== 'victory';
    const pointer = hands.find((h) => h.id === drawId && keeps(h)) ?? hands.find((h) => h.gesture === 'point');
    if (pointer) {
      const w = stage.toWorld(pointer.lm[8].x, pointer.lm[8].y);
      if (!cur || pointer.id !== drawId) {
        if (cur) endStroke(cur);
        cur = newVine(w.x, w.y); cur.handDrawn = true; pen.set(w.x, w.y);
      }
      drawId = pointer.id;
      // Light smoothing only (the hand filter already removes jitter): ~12 ms time constant, frame-rate independent
      pen.lerp(new THREE.Vector2(w.x, w.y), 1 - Math.exp(-dt / 0.012));
      addPoint(cur, pen.x, pen.y);
      lastPoint = time;
      seed.position.set(w.x, w.y, 0.1);
    } else if (cur && time - lastPoint > 0.3) {
      endStroke(cur);
      cur = null;
      drawId = null;
    }
    seed.visible = !!pointer;

    // Flowers follow the hand that isn't drawing; with no such hand they slowly breathe on their own
    const others = hands.filter((h) => h !== pointer);
    target = others.length
      ? THREE.MathUtils.smoothstep(Math.max(...others.map((h) => h.openness)), 0.2, 0.85)
      : 0.55 + Math.sin(time * 0.6) * 0.15;
  }

  return {
    get debug() { return { vines: vines.map((v) => ({ total: v.total, grown: v.grown, pts: v.cum.length, drawing: v.drawing, wilt: v.wilt, disp: Math.max(0, ...v.ndx.map((x, i) => Math.hypot(x, v.ndy[i]))), falling: v.leaves.filter((l) => l.fall).length })), cur: !!cur, pending: pendingHalo.length }; },
    title: 'Garden',
    needsBody: true,
    guide: [
      ['Point a finger', 'a vine grows along your path'],
      ['Open your other hand', 'the flowers bloom'],
      ['Close it into a fist', 'they fold up'],
      ['Brush a hand through', 'the plants bend and spring back'],
      ['Hold both palms open', 'vines climb around you'],
      ['Hold a V sign', 'the garden wilts away'],
    ],
    init(c) {
      ctx = c;
      scene = c.stage.newScene(0.8);
      c.stage.bloom.strength = 0.35;
      c.stage.bloom.radius = 0.5;
      c.stage.bloom.threshold = 1.0; // only pollen glows, not the flowers
      assets = new FlowerAssets();
      // Stamens use standard materials and need lights; same direction as the petal shader (top-left-front)
      scene.add(new THREE.HemisphereLight(0xfff6e8, 0x3a3a2a, 1.1));
      const sun = new THREE.DirectionalLight(0xffffff, 1.6);
      sun.position.set(-4, 6, 7);
      scene.add(sun);
      c.setHint('Point to grow a vine · open hand to bloom, fist to close · both palms open: vines climb around you · hold V (or C) to clear');
      // Everything drawn before this renders behind you; pollen and the seed glow stay in front
      c.stage.makeCutout(4);

      leafGeos = LEAF_SHAPES.map((shape) => [0, 1, 2].map((k) => leafGeometry(k * 2.3 + 0.7, shape)));
      tendrilGeos = [0.3, 1.4, 2.6, 3.2].map((k) => tendrilGeometry(k));
      stemGeo = new THREE.PlaneGeometry(1, 0.035);
      const idx = new Uint16Array((MAXP - 1) * 6);
      for (let i = 0; i < MAXP - 1; i++) idx.set([i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2], i * 6);
      quadIndex = new THREE.BufferAttribute(idx, 1);
      const across = new Float32Array(MAXP * 2);
      for (let i = 0; i < MAXP; i++) { across[i * 2] = 1; across[i * 2 + 1] = -1; }
      acrossAttr = new THREE.BufferAttribute(across, 1);

      pollenGeo = new THREE.BufferGeometry();
      pollenGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3).setUsage(THREE.DynamicDrawUsage));
      pollenGeo.setAttribute('aA', new THREE.BufferAttribute(pA, 1).setUsage(THREE.DynamicDrawUsage));
      const softMat = (color: string, size: number) => new THREE.ShaderMaterial({
        vertexShader: softVert, fragmentShader: softFrag, transparent: true, depthTest: false, depthWrite: false,
        blending: THREE.AdditiveBlending, uniforms: { uColor: { value: new THREE.Color(color).multiplyScalar(1.6) }, uSize: { value: size } },
      });
      const pollenMat = softMat('#ffd98a', 10);
      const pollen = new THREE.Points(pollenGeo, pollenMat);
      pollen.frustumCulled = false;
      pollen.renderOrder = 5;
      scene.add(pollen);

      const seedGeo = new THREE.BufferGeometry();
      seedGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(3), 3));
      seedGeo.setAttribute('aA', new THREE.BufferAttribute(new Float32Array([0.8]), 1));
      const seedMat = softMat('#c9f59a', 34);
      seed = new THREE.Points(seedGeo, seedMat);
      seed.frustumCulled = false;
      seed.renderOrder = 6;
      seed.visible = false;
      scene.add(seed);
      c.stage.onResize(() => {
        const k = (c.stage.height * c.stage.renderer.getPixelRatio()) / 700;
        pollenMat.uniforms.uSize.value = 10 * k;
        seedMat.uniforms.uSize.value = 34 * k;
      });
    },

    onKey(e) {
      if (e.key.toLowerCase() === 'c') vines.forEach((v) => wiltVine(v, 1.2));
    },

    update(f: Frame) {
      time = f.t;
      const dt = Math.min(f.dt, 0.05); // advance in real time, so growth doesn't slow down at low frame rates
      const hands = f.hands.slice(0, 2);
      if (clearHold.update(hands.some((h) => h.gesture === 'victory'), f.t)) vines.forEach((v) => wiltVine(v, 1.2));
      handleInput(hands, dt);
      updateBrushers(hands, dt);
      for (const p of pendingHalo.filter((x) => time >= x.at)) {
        const v = newVine(p.pts[0].x, p.pts[0].y);
        v.speedK = p.speedK;
        for (const w of p.pts.slice(1)) addPoint(v, w.x, w.y);
        endStroke(v);
      }
      pendingHalo = pendingHalo.filter((x) => time < x.at);
      if (haloHold.update(hands.length === 2 && hands.every((h) => h.gesture === 'open'), f.t)) growHalo();
      if (f.t - ambT > 0.4 && ctx.video.readyState >= 2) {
        ambT = f.t;
        ambCtx.drawImage(ctx.video, 0, 0, 4, 4);
        const d = ambCtx.getImageData(0, 0, 4, 4).data;
        let r = 0, g = 0, b = 0;
        for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; }
        const k = 1 / (255 * 16);
        // Normalize to roughly unit brightness (keep only the hue), in linear space
        const lin = (x: number) => Math.pow(x, 2.2);
        const amb = new THREE.Color(lin(r * k), lin(g * k), lin(b * k));
        const l = Math.max(0.05, (amb.r + amb.g + amb.b) / 3);
        assets.ambient.value.lerp(amb.multiplyScalar(0.9 / l), 0.5);
      }
      for (const v of [...vines]) updateVine(v, dt);
      updatePollen(dt);
    },

    dispose() {
      [...vines].forEach(removeVine);
      leafGeos.flat().forEach((g) => g.dispose()); tendrilGeos.forEach((g) => g.dispose()); stemGeo.dispose(); assets.dispose();
    },
  } as Demo;
}

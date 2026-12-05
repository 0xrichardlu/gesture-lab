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

const easeOutBack = (x: number) => {
  const c1 = 1.70158, c3 = c1 + 1;
  return x <= 0 ? 0 : x >= 1 ? 1 : 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
};

const softVert = /* glsl */ `attribute float aA; varying float vA; uniform float uSize;
void main(){ vA = aA; vec4 mv = modelViewMatrix * vec4(position,1.0); gl_PointSize = uSize * (10.0 / -mv.z); gl_Position = projectionMatrix * mv; }`;
const softFrag = /* glsl */ `varying float vA; uniform vec3 uColor;
void main(){ float d = length(gl_PointCoord - 0.5) * 2.0; gl_FragColor = vec4(uColor * exp(-d*d*6.0) * vA, 1.0); }`;

interface Tendril { mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>; s: number; side: number; size: number; born: number; phase: number }
interface Leaf { mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>; shadow: THREE.Mesh; s: number; side: number; size: number; born: number; phase: number; tilt: number; roll: number }
interface Flower {
  model: FlowerModel; stem: THREE.Mesh; s: number; side: number; size: number; born: number; phase: number;
  open: number; vel: number; k: number; falling?: { v: THREE.Vector2; spin: number }[];
}
interface Vine {
  path: number[]; cum: number[]; total: number; grown: number; drawing: boolean;
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>; shadow: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  pos: Float32Array; perp: Float32Array; sArr: Float32Array; dist: Float32Array; leafShadowMat: THREE.ShaderMaterial;
  leaves: Leaf[]; flowers: Flower[]; tendrils: Tendril[]; nextLeaf: number; nextFlower: number; nextTendril: number; side: number; leafSet: number;
  seed: number; wilt: number; wiltSpeed: number; dark: THREE.Color; light: THREE.Color;
}

export function garden(): Demo {
  let ctx!: DemoCtx;
  let scene!: THREE.Scene;
  const vines: Vine[] = [];
  let cur: Vine | null = null;
  let lastPoint = -1;
  const pen = new THREE.Vector2();
  let target = 0.5;
  const clearHold = new Hold(500);
  const haloHold = new Hold(1000);
  let haloAt = -10;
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
  /** Point at arc length s (including wind sway), written to out; returns the tangent angle */
  function sample(v: Vine, s: number, out: THREE.Vector2) {
    const { cum, path } = v;
    const n = cum.length;
    if (n < 2) { out.set(path[0], path[1]); return 0; }
    s = Math.min(Math.max(s, 0), cum[n - 1]);
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (cum[mid] <= s) lo = mid; else hi = mid; }
    const seg = cum[hi] - cum[lo] || 1;
    const f = (s - cum[lo]) / seg;
    const x0 = path[lo * 2], y0 = path[lo * 2 + 1], x1 = path[hi * 2], y1 = path[hi * 2 + 1];
    out.set(x0 + (x1 - x0) * f, y0 + (y1 - y0) * f);
    swayAt(v, s, out);
    return Math.atan2(y1 - y0, x1 - x0);
  }
  function swayAt(v: Vine, s: number, out: THREE.Vector2) {
    const k = Math.min(1, s / 3) * (1 - v.wilt * 0.5);
    out.x += Math.sin(time * 1.1 + s * 0.8 + v.seed) * 0.05 * k;
    out.y += Math.cos(time * 0.9 + s * 0.6 + v.seed * 1.7) * 0.035 * k;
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
      leaves: [], flowers: [], tendrils: [], nextLeaf: 0.3, nextFlower: 0.9 + Math.random() * 0.5, nextTendril: 0.8 + Math.random(),
      side: Math.random() < 0.5 ? 1 : -1, leafSet: (Math.random() * LEAF_SHAPES.length) | 0,
      seed: Math.random() * 100, wilt: 0, wiltSpeed: 0, dark, light,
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
    v.leaves.push({ mesh, shadow, s, side: v.side, size: (0.52 + Math.random() * 0.26) * (back ? 0.9 : 1) * (v.leafSet === 2 ? 0.85 : 1), born: -1, phase: Math.random() * 6,
      tilt: 0.7 + Math.random() * 0.45, roll: (0.25 + Math.random() * 0.45) * (Math.random() < 0.5 ? 1 : -1) });
  }

  function addTendril(v: Vine, s: number) {
    const geo = tendrilGeos[(Math.random() * tendrilGeos.length) | 0];
    const mesh = new THREE.Mesh(geo, vineMaterial(v.dark.clone().lerp(v.light, 0.3), v.light.clone().offsetHSL(0.02, 0, 0.08), assets.ambient));
    mesh.material.uniforms.uCut.value = 0;
    mesh.renderOrder = 1.2;
    mesh.frustumCulled = false;
    mesh.visible = false;
    scene.add(mesh);
    v.tendrils.push({ mesh, s, side: -v.side, size: 0.9 + Math.random() * 0.5, born: -1, phase: Math.random() * 6 });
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
    v.flowers.push({ model, stem, s, side: v.side, size: 0.6 + Math.random() * 0.2, born: -1, phase: Math.random() * 6, open: 0, vel: 0, k });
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
    const pts: number[] = [];
    const ss: number[] = [];
    for (let i = 0; i < cum.length && cum[i] < g; i++) {
      P.set(path[i * 2], path[i * 2 + 1]);
      swayAt(v, cum[i], P);
      pts.push(P.x, P.y); ss.push(cum[i]);
    }
    sample(v, g, P);
    pts.push(P.x, P.y); ss.push(g);
    const m = ss.length;
    if (m < 2) { v.mesh.geometry.setDrawRange(0, 0); return; }
    for (let i = 0; i < m; i++) {
      const a = Math.max(0, i - 1), b = Math.min(m - 1, i + 1);
      let tx = pts[b * 2] - pts[a * 2], ty = pts[b * 2 + 1] - pts[a * 2 + 1];
      const tl = Math.hypot(tx, ty) || 1; tx /= tl; ty /= tl;
      const u = ss[i] / Math.max(g, 0.01);
      const w = VINE_W * (0.3 + 0.7 * Math.pow(1 - u, 0.8)) * Math.min(1, (g - ss[i]) / 0.25 + 0.15) * (1 - v.wilt * 0.3);
      const x = pts[i * 2], y = pts[i * 2 + 1];
      pos.set([x - ty * w, y + tx * w, 0, x + ty * w, y - tx * w, 0], i * 6);
      perp.set([-ty, tx, -ty, tx], i * 4); // side vertices = center ± perp·w (aAcross = +1 / -1)
      sArr[i * 2] = sArr[i * 2 + 1] = u;
      dist[i * 2] = dist[i * 2 + 1] = ss[i];
    }
    const geo = v.mesh.geometry;
    for (const k of ['position', 'aPerp', 'aS', 'aDist']) geo.attributes[k].needsUpdate = true;
    geo.setDrawRange(0, (m - 1) * 6);
  }

  function updateVine(v: Vine, dt: number) {
    v.grown = Math.min(v.total, v.grown + GROW_SPEED * dt * (v.drawing ? 1 : 1.3));
    if (v.wiltSpeed) v.wilt = Math.min(1.6, v.wilt + v.wiltSpeed * dt);
    const fade = 1 - Math.max(0, v.wilt - 1) / 0.6;
    v.mesh.material.uniforms.uAlpha.value = fade;
    v.mesh.material.uniforms.uWilt.value = Math.min(1, v.wilt);
    v.shadow.material.uniforms.uAlpha.value = fade * (1 - Math.min(1, v.wilt) * 0.4);
    v.leafShadowMat.uniforms.uAlpha.value = fade * (1 - Math.min(1, v.wilt) * 0.4);
    buildRibbon(v);

    for (const l of v.leaves) {
      if (l.born < 0) { if (v.grown >= l.s) l.born = time; else continue; }
      const a = sample(v, l.s, P);
      const grow = easeOutBack(Math.min(1, (time - l.born) / 0.7));
      const droop = v.wilt * 0.9 * l.side;
      l.mesh.position.set(P.x, P.y, 0.05);
      l.mesh.rotation.z = a + l.side * l.tilt + Math.sin(time * 1.6 + l.phase) * 0.1 - droop;
      l.mesh.rotation.x = l.roll + Math.sin(time * 1.3 + l.phase * 2) * 0.12; // flutters gently in the wind
      const ls = l.size * grow;
      l.mesh.scale.set(ls, ls * l.side, ls);
      l.shadow.position.set(P.x + 0.05, P.y - 0.07, 0.02);
      l.shadow.rotation.z = l.mesh.rotation.z;
      l.shadow.scale.set(ls, ls * l.side * Math.cos(l.mesh.rotation.x), ls);
      l.mesh.material.uniforms.uWilt.value = Math.min(1, v.wilt);
      l.mesh.material.uniforms.uAlpha.value = fade;
    }

    for (const t of v.tendrils) {
      if (t.born < 0) { if (v.grown >= t.s) { t.born = time; t.mesh.visible = true; } else continue; }
      const a = sample(v, t.s, P);
      t.mesh.position.set(P.x, P.y, 0.02);
      t.mesh.rotation.z = a + t.side * 0.6 + Math.sin(time * 1.2 + t.phase) * 0.08 - v.wilt * 0.6 * t.side;
      t.mesh.scale.set(t.size, t.size * t.side, 1);
      const u = t.mesh.material.uniforms;
      u.uCut.value = Math.min(1, (time - t.born) / 1.6);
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
      const a = sample(v, fl.s, P);
      // Short stalk: leaves the vine along its normal, bending slightly upwards
      const na = a + fl.side * (Math.PI / 2 - 0.35);
      const grow = easeOutBack(Math.min(1, (time - fl.born) / 1.0));
      const stemLen = 0.32 * grow;
      Q.set(P.x + Math.cos(na) * stemLen, P.y + Math.sin(na) * stemLen);
      fl.stem.position.set((P.x + Q.x) / 2, (P.y + Q.y) / 2, 0);
      fl.stem.rotation.z = na;
      (fl.stem.material as THREE.ShaderMaterial).uniforms.uPerp.value.set(-Math.sin(na), Math.cos(na));
      (fl.stem.material as THREE.ShaderMaterial).uniforms.uAlpha.value = fade;
      fl.stem.scale.set(Math.max(stemLen, 1e-3), 1, 1);
      // Open/close: an underdamped spring follows the hand's openness, each flower with its own rhythm
      const tgt = target + Math.sin(time * 0.7 + fl.phase) * 0.04;
      fl.vel += ((tgt - fl.open) * fl.k - fl.vel * Math.sqrt(fl.k) * 1.1) * dt;
      fl.open = Math.min(1.05, Math.max(0, fl.open + fl.vel * dt));
      const o = fl.open;
      fl.model.update(o, time, fl.size * grow, Q.x, Q.y);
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
        const v = newVine(world[0].x, world[0].y);
        for (const w of world.slice(1)) addPoint(v, w.x, w.y);
        endStroke(v);
      });
    }
  }

  function handleInput(hands: Hand[]) {
    const { stage } = ctx;
    const pointer = hands.find((h) => h.gesture === 'point');
    if (pointer) {
      const w = stage.toWorld(pointer.lm[8].x, pointer.lm[8].y);
      if (!cur) { cur = newVine(w.x, w.y); pen.set(w.x, w.y); }
      pen.lerp(new THREE.Vector2(w.x, w.y), 0.35);
      addPoint(cur, pen.x, pen.y);
      lastPoint = time;
      seed.position.set(w.x, w.y, 0.1);
    } else if (cur && time - lastPoint > 0.2) {
      endStroke(cur);
      cur = null;
    }
    seed.visible = !!pointer;

    // Flowers follow the hand that isn't drawing; with no such hand they slowly breathe on their own
    const others = hands.filter((h) => h.gesture !== 'point');
    target = others.length
      ? THREE.MathUtils.smoothstep(Math.max(...others.map((h) => h.openness)), 0.2, 0.85)
      : 0.55 + Math.sin(time * 0.6) * 0.15;
  }

  return {
    get debug() { return { vines: vines.map((v) => ({ total: v.total, grown: v.grown, pts: v.cum.length, drawing: v.drawing, wilt: v.wilt })), cur: !!cur }; },
    title: 'Garden',
    needsBody: true,
    guide: [
      ['Point a finger', 'a vine grows along your path'],
      ['Open your other hand', 'the flowers bloom'],
      ['Close it into a fist', 'they fold up'],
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
      handleInput(hands);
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

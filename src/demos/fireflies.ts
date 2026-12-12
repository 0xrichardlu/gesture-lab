import * as THREE from 'three';
import type { Frame, Hand } from '../core/gestures';
import type { Demo, DemoCtx } from './types';
import { NeighborGrid } from './firefly-neighbors';

const N = 350;
const FREE = 0, PERCHED = 1, LEADER = 2, ORBIT = 3, PERCH_BODY = 4;
const MAX_BODY_PERCH = 16;
/** Landmarks a firefly may land on: fingertips, knuckles, wrist */
const SLOTS = [4, 8, 12, 16, 20, 3, 7, 11, 15, 19, 6, 10, 14, 18, 0];
const LEADERS = 11;
const LIGHT_DIV = 4; // the light buffer is rendered at 1/4 resolution

/**
 * Fireflies: a flock (boids) whose flashes slowly synchronize (Kuramoto coupling).
 * Their glow is also rendered into a low-res light buffer that lights up the real video,
 * so your hand and the room around them actually brighten.
 */

const vert = /* glsl */ `
attribute float aBright; attribute float aSize; attribute vec3 aColor; attribute float aLayer;
uniform float uSize, uLayer;
varying float vB; varying vec3 vColor; varying float vBlur;
void main(){
  vB = aBright; vColor = aColor;
  // Drawn in two passes around the person cutout: behind (uLayer 0) and in front (uLayer 1). uLayer < 0 draws all.
  if (uLayer >= 0.0 && abs(aLayer - uLayer) > 0.5) { gl_PointSize = 0.0; gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  // Depth of field: fireflies close to the camera become big soft discs
  vBlur = smoothstep(0.8, 3.6, position.z);
  gl_PointSize = uSize * aSize * (0.55 + 0.45 * min(aBright, 1.5)) * (10.0 / -mv.z) * (1.0 + vBlur * 1.6);
  gl_Position = projectionMatrix * mv;
}`;
const frag = /* glsl */ `
varying float vB; varying vec3 vColor; varying float vBlur;
void main(){
  float d = length(gl_PointCoord - 0.5) * 2.0;
  // In focus: a hot core and a small halo. Out of focus: a flat disc with a slightly brighter rim (bokeh).
  float core = exp(-d * d * mix(38.0, 2.5, vBlur));
  float halo = exp(-d * d * 5.0) * 0.28 * (1.0 - vBlur);
  float disc = smoothstep(1.0, 0.85, d) * (0.55 + 0.45 * smoothstep(0.5, 0.95, d)) * vBlur;
  float k = mix(1.0, 0.3, vBlur);
  vec3 c = vColor * (core * 1.8 * (1.0 - vBlur) + halo + disc) * vB * k + vec3(core * vB * vB * 0.35 * (1.0 - vBlur));
  gl_FragColor = vec4(c * smoothstep(1.0, 0.75, d), 1.0);
}`;
// Light buffer: each firefly is a wide, soft gaussian of light
const lightFrag = /* glsl */ `
varying float vB; varying vec3 vColor; varying float vBlur;
void main(){
  float d = length(gl_PointCoord - 0.5) * 2.0;
  // vB squared: only fireflies that are actually flashing light up the room, so the scene doesn't turn into an even grey wash
  gl_FragColor = vec4(vColor * exp(-d * d * 5.0) * vB * vB * (1.0 - vBlur * 0.6), 1.0);
}`;
const glowFrag = /* glsl */ `
uniform float uI; varying vec2 vUv;
void main(){
  float d = length(vUv - 0.5) * 2.0;
  gl_FragColor = vec4(vec3(1.0, 0.78, 0.38) * exp(-d * d * 4.0) * uI, 1.0);
}`;

/** One flash per cycle: a quick rise, then a long warm exponential tail; dark the rest of the time. */
function flash(p: number) {
  if (p < 0.035) { const r = p / 0.035; return r * r; }
  return Math.exp(-(p - 0.035) / 0.075);
}

export function fireflies(): Demo {
  let ctx!: DemoCtx;
  const px = new Float32Array(N), py = new Float32Array(N), pz = new Float32Array(N);
  const vx = new Float32Array(N), vy = new Float32Array(N);
  const phase = new Float32Array(N), freq = new Float32Array(N), wander = new Float32Array(N);
  const boost = new Float32Array(N), offX = new Float32Array(N), offY = new Float32Array(N);
  const mode = new Uint8Array(N), slotOf = new Int16Array(N);
  // Orbit around the person: angle, angular speed, ring radius and ring height (screen y within the body)
  const oA = new Float32Array(N), oW = new Float32Array(N), oR = new Float32Array(N), oH = new Float32Array(N);
  const layer = new Float32Array(N).fill(1);
  // Perching on the person: x position along the top of the silhouette
  const perchU = new Float32Array(N);
  // Clap: when each firefly's flash is triggered by the expanding wave (-1 = none)
  const syncAt = new Float32Array(N).fill(-1);
  // Body stillness (smoothed centroid, screen units)
  let csx = -1, csy = -1, bodySpeed = 0, stillFor = 0;
  // Palms: smoothed world-space velocity for gusts; palm distance history for claps
  const prevPalm = new Map<string, THREE.Vector3>();
  const palmVel = new Map<string, THREE.Vector2>();
  let palmHist: { t: number; d: number }[] = [];
  let lastClap = -10, clapI = 0;
  const clapPt = new THREE.Vector3();
  const handOf: (string | null)[] = new Array(N).fill(null);
  // Neighbour sums (recomputed every frame)
  const sx = new Float32Array(N), sy = new Float32Array(N), ax = new Float32Array(N), ay = new Float32Array(N);
  const cx = new Float32Array(N), cy = new Float32Array(N), cnt = new Float32Array(N), kur = new Float32Array(N);
  const neighborGrid = new NeighborGrid(N);
  const openPalmX = [0, 0], openPalmY = [0, 0];

  let geo!: THREE.BufferGeometry;
  let pos!: Float32Array, bright!: Float32Array;
  let glow!: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  let glowI = 0;
  const lightScene = new THREE.Scene();
  let lightRT!: THREE.WebGLRenderTarget;
  let lightGlow!: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  const perches = new Map<string, Int16Array>();
  const openSince = new Map<string, number>();
  const lastGesture = new Map<string, string>();
  let trail: THREE.Vector3[] = [];
  let leading = false;
  const v = new THREE.Vector3();

  const release = (i: number, kick = 0.6, up = false) => {
    if (mode[i] === PERCHED && handOf[i]) {
      const slots = perches.get(handOf[i]!);
      if (slots && slotOf[i] >= 0) slots[slotOf[i]] = -1;
    }
    mode[i] = FREE;
    handOf[i] = null;
    slotOf[i] = -1;
    const a = Math.random() * Math.PI * 2;
    vx[i] += Math.cos(a) * kick;
    vy[i] += Math.abs(Math.sin(a)) * kick + (up ? kick * 1.5 : 0);
  };

  function releaseHand(id: string) {
    const slots = perches.get(id);
    if (!slots) return;
    for (const i of slots) if (i >= 0) release(i);
    perches.delete(id);
  }

  function startle(p: THREE.Vector3) {
    for (let i = 0; i < N; i++) {
      const dx = px[i] - p.x, dy = py[i] - p.y, d = Math.hypot(dx, dy) + 0.01;
      if (d > 5.5) continue;
      if (mode[i] !== FREE) release(i, 0);
      const k = (3.2 + Math.random() * 2) * (1 - d / 6);
      vx[i] += (dx / d) * k;
      vy[i] += (dy / d) * k;
      phase[i] = Math.random() * 0.04; // startled fireflies all light up together
      boost[i] = 0.6;
    }
  }

  function updateHands(hands: Hand[], t: number, dt: number) {
    const { stage } = ctx;
    const present = new Set(hands.map((h) => h.id));
    for (const id of [...perches.keys()]) if (!present.has(id)) releaseHand(id);

    for (const h of hands) {
      const prev = lastGesture.get(h.id);
      lastGesture.set(h.id, h.gesture);
      if (h.gesture === 'fist' && prev && prev !== 'fist') {
        releaseHand(h.id);
        startle(stage.toWorld(h.palm.x, h.palm.y));
        continue;
      }
      const isOpen = h.openness > 0.65 && h.gesture !== 'point';
      if (!isOpen) { openSince.delete(h.id); if (h.openness < 0.45) releaseHand(h.id); continue; }
      if (!openSince.has(h.id)) openSince.set(h.id, t);
      if (t - openSince.get(h.id)! < 0.35) continue;
      // Once the palm has been open for a moment, fireflies come and land on it one by one
      let slots = perches.get(h.id);
      if (!slots) { slots = new Int16Array(21).fill(-1); perches.set(h.id, slots); }
      if (Math.random() < dt * 5) {
        const empty = SLOTS.filter((s) => slots![s] < 0);
        if (empty.length) {
          const s = empty[(Math.random() * empty.length) | 0];
          stage.toWorld(h.lm[s].x, h.lm[s].y, v);
          let best = -1, bd = 4.5;
          for (let i = 0; i < N; i++) {
            if (mode[i] !== FREE) continue;
            const d = Math.hypot(px[i] - v.x, py[i] - v.y);
            if (d < bd) { bd = d; best = i; }
          }
          if (best >= 0) {
            mode[best] = PERCHED; handOf[best] = h.id; slotOf[best] = s; slots[s] = best;
            offX[best] = (Math.random() - 0.5) * 0.08; offY[best] = (Math.random() - 0.5) * 0.08;
          }
        }
      }
    }

    // Pointing: a small group follows the fingertip
    const pointer = hands.find((h) => h.gesture === 'point');
    if (pointer) {
      trail.unshift(stage.toWorld(pointer.lm[8].x, pointer.lm[8].y));
      if (trail.length > LEADERS * 5 + 1) trail.pop();
      if (!leading) {
        leading = true;
        const tip = trail[0];
        const order = [...Array(N).keys()].filter((i) => mode[i] === FREE)
          .sort((a, b) => Math.hypot(px[a] - tip.x, py[a] - tip.y) - Math.hypot(px[b] - tip.x, py[b] - tip.y));
        order.slice(0, LEADERS).forEach((i, k) => { mode[i] = LEADER; slotOf[i] = k; });
      }
    } else if (leading) {
      leading = false;
      trail = [];
      for (let i = 0; i < N; i++) if (mode[i] === LEADER) release(i, 0.3);
    }

    // Swipe: a fast palm is a gust of wind along its direction, with a little swirl
    for (const id of [...prevPalm.keys()]) if (!present.has(id)) { prevPalm.delete(id); palmVel.delete(id); }
    for (const h of hands) {
      const p = stage.toWorld(h.palm.x, h.palm.y);
      const prev = prevPalm.get(h.id);
      prevPalm.set(h.id, p);
      if (!prev || dt <= 0) continue;
      const vel = palmVel.get(h.id) ?? new THREE.Vector2();
      vel.lerp(new THREE.Vector2((p.x - prev.x) / dt, (p.y - prev.y) / dt), 0.45);
      palmVel.set(h.id, vel);
      const sp = vel.length();
      if (sp < 6 || h.gesture === 'fist') continue;
      const ux = vel.x / sp, uy = vel.y / sp;
      for (let i = 0; i < N; i++) {
        if (mode[i] === PERCHED && handOf[i] === h.id) continue;
        if (mode[i] === PERCHED || mode[i] === LEADER) continue;
        const dx = px[i] - p.x, dy = py[i] - p.y;
        // distance to the palm's recent path (a short segment behind it)
        const along = Math.max(-1.5, Math.min(0, dx * ux + dy * uy));
        const d = Math.hypot(dx - ux * along, dy - uy * along);
        if (d > 3.5) continue;
        if (mode[i] !== FREE) release(i, 0);
        const fall = 1 - d / 3.5, k = sp * 0.35 * fall * fall * dt * 6;
        const side = dx * -uy + dy * ux > 0 ? 1 : -1;
        vx[i] += (ux - uy * side * 0.5) * k;
        vy[i] += (uy + ux * side * 0.5) * k;
        boost[i] = Math.max(boost[i], 0.25 * fall);
      }
    }

    // Clap: both palms come together fast -> a ring of synchronized flashes spreads out
    if (hands.length === 2) {
      const a = stage.toWorld(hands[0].palm.x, hands[0].palm.y), b = stage.toWorld(hands[1].palm.x, hands[1].palm.y);
      const d = a.distanceTo(b);
      palmHist.push({ t, d });
      palmHist = palmHist.filter((e) => t - e.t < 0.3);
      if (d < 1.1 && t - lastClap > 0.8 && palmHist.some((e) => e.d > 2.2)) {
        lastClap = t;
        clapPt.copy(a).add(b).multiplyScalar(0.5);
        clapI = 1;
        for (let i = 0; i < N; i++) syncAt[i] = t + Math.hypot(px[i] - clapPt.x, py[i] - clapPt.y) / 6;
        palmHist = [];
      }
    } else palmHist = [];
  }

  /** Perching on the person: settle on the head and shoulders while you keep still, take off when you move. */
  function updateBodyPerch(dt: number) {
    const { stage } = ctx;
    const body = stage.body;
    let count = 0;
    for (let i = 0; i < N; i++) if (mode[i] === PERCH_BODY) count++;
    if (!body.present) {
      csx = -1; stillFor = 0;
      if (count) for (let i = 0; i < N; i++) if (mode[i] === PERCH_BODY) release(i, 0.8, true);
      return;
    }
    const { x, y } = body.centroid;
    if (csx < 0) { csx = x; csy = y; }
    const k = 1 - Math.exp(-dt * 4);
    const nx = csx + (x - csx) * k, ny = csy + (y - csy) * k;
    const sp = Math.hypot(nx - csx, ny - csy) / Math.max(dt, 1e-3);
    csx = nx; csy = ny;
    bodySpeed += (sp - bodySpeed) * Math.min(1, dt * 3);
    if (bodySpeed > 0.6) {
      // You moved: everyone on you takes off, flashing
      if (count) for (let i = 0; i < N; i++) if (mode[i] === PERCH_BODY) { release(i, 1.2, true); boost[i] = 0.5; }
      stillFor = 0;
      return;
    }
    stillFor = bodySpeed < 0.25 ? stillFor + dt : Math.max(0, stillFor - dt);
    if (stillFor < 2 || count >= MAX_BODY_PERCH || Math.random() > dt * 4) return;
    // A spot along the top of the silhouette: mostly the head, some on the shoulders
    const { x0, x1 } = body.bbox, mid = (x0 + x1) / 2, half = (x1 - x0) / 2;
    const r = Math.random();
    const u = r < 0.45 ? mid + (Math.random() - 0.5) * half * 0.45 : mid + (r < 0.72 ? -1 : 1) * half * (0.45 + Math.random() * 0.45);
    const top = body.topAt(u);
    if (top === null) return;
    const tgt = stage.toWorld(u, top);
    let best = -1, bd = 6;
    for (let i = 0; i < N; i++) {
      if (mode[i] !== FREE && mode[i] !== ORBIT) continue;
      const d = Math.hypot(px[i] - tgt.x, py[i] - tgt.y);
      if (d < bd) { bd = d; best = i; }
    }
    if (best < 0) return;
    mode[best] = PERCH_BODY;
    perchU[best] = u;
    offX[best] = (Math.random() - 0.5) * 0.1;
    offY[best] = Math.random() * 0.06;
  }

  return {
    get debug() { let body = 0, orbit = 0, sp = 0; for (let i = 0; i < N; i++) { if (mode[i] === PERCH_BODY) body++; if (mode[i] === ORBIT) orbit++; sp += Math.hypot(vx[i], vy[i]); } return { body, orbit, stillFor, bodySpeed, speed: sp / N, sync: syncAt.filter((x) => x >= 0).length }; },
    title: 'Fireflies',
    needsBody: true,
    guide: [
      ['Open palm, keep still', 'they come and land on it'],
      ['Make a fist', 'they scatter'],
      ['Point', 'a few follow your fingertip'],
      ['Cup both hands', 'they gather into a lantern'],
      ['Stay still', 'they circle you, then land on your head and shoulders'],
      ['Swipe a hand', 'a gust blows them away'],
      ['Clap', 'a wave of synchronized flashes'],
    ],
    init(c) {
      ctx = c;
      const scene = c.stage.newScene(0.5);
      c.stage.bloom.strength = 0.6;
      c.stage.bloom.radius = 0.3; // a wide radius smears hundreds of dots into a grey fog
      c.stage.bloom.threshold = 0.85; // only firefly cores glow; the lit room stays crisp
      c.setHint('Open palm to let them land · fist to scatter · point to lead · swipe for wind · clap to flash · cup both hands for a lantern');

      const hw = c.stage.worldW / 2, hh = c.stage.worldH / 2;
      pos = new Float32Array(N * 3);
      bright = new Float32Array(N);
      const sizes = new Float32Array(N), colors = new Float32Array(N * 3);
      const green = new THREE.Color('#d8ff7a'), amber = new THREE.Color('#ffb347'), col = new THREE.Color();
      for (let i = 0; i < N; i++) {
        px[i] = (Math.random() * 2 - 1) * hw;
        py[i] = (Math.random() * 2 - 1) * hh;
        // Most fly near the hand plane; a few drift close to the lens and turn into bokeh
        pz[i] = Math.random() < 0.12 ? 1.4 + Math.random() * 2.4 : -1.8 + Math.random() * 2.4;
        const a = Math.random() * Math.PI * 2;
        vx[i] = Math.cos(a) * 0.5; vy[i] = Math.sin(a) * 0.5;
        phase[i] = Math.random();
        freq[i] = 0.42 + (Math.random() - 0.5) * 0.14;
        wander[i] = Math.random() * Math.PI * 2;
        slotOf[i] = -1;
        sizes[i] = 0.8 + Math.random() * 0.6;
        col.copy(green).lerp(amber, Math.pow(Math.random(), 2) * 0.7).toArray(colors, i * 3);
      }
      geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
      geo.setAttribute('aBright', new THREE.BufferAttribute(bright, 1).setUsage(THREE.DynamicDrawUsage));
      geo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
      geo.setAttribute('aColor', new THREE.BufferAttribute(colors, 3));
      geo.setAttribute('aLayer', new THREE.BufferAttribute(layer, 1).setUsage(THREE.DynamicDrawUsage));
      // Behind-you fireflies -> the person (cutout of the video) -> in-front fireflies
      const uSize = { value: 20 };
      const mkPts = (lay: number, order: number) => {
        const m = new THREE.ShaderMaterial({
          vertexShader: vert, fragmentShader: frag, uniforms: { uSize, uLayer: { value: lay } },
          transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending,
        });
        const p = new THREE.Points(geo, m);
        p.frustumCulled = false;
        p.renderOrder = order;
        scene.add(p);
      };
      mkPts(0, 1);
      const cutout = c.stage.makeCutout(2);
      cutout.material.uniforms.uRim.value = 1.6; // fireflies light up the edge of your silhouette
      mkPts(1, 3);
      const mat = { uniforms: { uSize } };

      // Light pass: same points, much larger and softer, rendered into a low-res buffer
      lightRT = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, depthBuffer: false });
      const lightMat = new THREE.ShaderMaterial({
        vertexShader: vert, fragmentShader: lightFrag, uniforms: { uSize: { value: 20 }, uLayer: { value: -1 } },
        transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending,
      });
      const lightPts = new THREE.Points(geo, lightMat);
      lightPts.frustumCulled = false;
      lightScene.add(lightPts);
      lightGlow = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShaderMaterial({
        vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
        fragmentShader: glowFrag, uniforms: { uI: { value: 0 } },
        transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending,
      }));
      lightScene.add(lightGlow);
      // The shared video background reads our light buffer, so the fireflies light up the real scene
      c.stage.bgMat.uniforms.uLight.value = lightRT.texture;
      c.stage.bgMat.uniforms.uGain.value = 1.2;

      glow = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShaderMaterial({
        vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
        fragmentShader: glowFrag, uniforms: { uI: { value: 0 } },
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      }));
      glow.visible = false;
      scene.add(glow);
      c.stage.onResize(() => {
        const dpr = c.stage.renderer.getPixelRatio();
        mat.uniforms.uSize.value = (c.stage.height * dpr) / 34;
        // The light buffer is 1/LIGHT_DIV of the drawing buffer; its points reach ~4x as far as the visible glow
        lightMat.uniforms.uSize.value = ((c.stage.height * dpr) / 34 / LIGHT_DIV) * 2.6;
        lightRT.setSize(Math.ceil((c.stage.width * dpr) / LIGHT_DIV), Math.ceil((c.stage.height * dpr) / LIGHT_DIV));
      });
    },

    update(f: Frame) {
      const { stage } = ctx;
      const dt = Math.min(f.dt, 0.05);
      const hands = f.hands.slice(0, 2);
      updateHands(hands, f.t, dt);
      updateBodyPerch(dt);
      const hw = stage.worldW / 2, hh = stage.worldH / 2;

      // Cupped hands: both palms open and close together -> lantern
      let lantern: { x: number; y: number; r: number } | null = null;
      // (not while the palms are moving fast: that's a clap or a swipe, not cupping)
      const handsFast = hands.some((h) => (palmVel.get(h.id)?.length() ?? 0) > 4) || f.t - lastClap < 0.8;
      if (hands.length === 2 && !handsFast && hands.every((h) => h.openness > 0.5)) {
        const a = stage.toWorld(hands[0].palm.x, hands[0].palm.y), b = stage.toWorld(hands[1].palm.x, hands[1].palm.y);
        const d = a.distanceTo(b);
        if (d < 5) lantern = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, r: Math.max(0.5, d * 0.32) };
      }

      // Neighbours: separation / alignment / cohesion / flash coupling
      sx.fill(0); sy.fill(0); ax.fill(0); ay.fill(0); cx.fill(0); cy.fill(0); cnt.fill(0); kur.fill(0);
      const R = 1.3, SEP = 0.4;
      neighborGrid.forEachPair(px, py, R, (i, j, d2) => {
        const dx = px[j] - px[i], dy = py[j] - py[i];
        const d = Math.sqrt(d2) + 1e-4;
        cnt[i]++; cnt[j]++;
        ax[i] += vx[j]; ay[i] += vy[j]; ax[j] += vx[i]; ay[j] += vy[i];
        cx[i] += px[j]; cy[i] += py[j]; cx[j] += px[i]; cy[j] += py[i];
        if (d < SEP) {
          const s = (SEP - d) / d;
          sx[i] -= dx * s; sy[i] -= dy * s; sx[j] += dx * s; sy[j] += dy * s;
        }
        const k = Math.sin((phase[j] - phase[i]) * Math.PI * 2) * (1 - d / R);
        kur[i] += k; kur[j] -= k;
      });

      // Orbiters: a third of the free fireflies circle the person on tilted horizontal rings
      const body = stage.body;
      // Body half-width (world units) at 8 heights through the silhouette, so rings hug the shoulders and head
      const widths = new Float32Array(8);
      if (body.present) for (let k = 0; k < 8; k++) {
        const e = body.edgesAt(body.bbox.y0 + (body.bbox.y1 - body.bbox.y0) * (k + 0.5) / 8);
        widths[k] = e.length >= 2 ? (e[e.length - 1].x - e[0].x) * stage.worldW * 0.5 : 0.5;
      }
      for (let i = 0; i < N; i++) {
        if (body.present && mode[i] === FREE && i % 3 === 0 && !lantern) {
          mode[i] = ORBIT;
          stage.toWorld(body.centroid.x, body.centroid.y, v);
          oA[i] = Math.atan2(py[i] - v.y, px[i] - v.x);
          oW[i] = (0.35 + Math.random() * 0.45) * (Math.random() < 0.85 ? 1 : -1);
          oR[i] = 1.0 + Math.random() * 0.45;
          oH[i] = 0.06 + Math.random() * 0.5;
        } else if (mode[i] === ORBIT && (!body.present || lantern)) release(i, 0.4);
      }

      let inLantern = 0;
      let openPalmCount = 0;
      for (const h of hands) {
        if (h.openness < 0.6) continue;
        stage.toWorld(h.palm.x, h.palm.y, v);
        openPalmX[openPalmCount] = v.x;
        openPalmY[openPalmCount] = v.y;
        openPalmCount++;
      }
      for (let i = 0; i < N; i++) {
        let fx = 0, fy = 0, maxV = 1.3;
        const m = mode[i];
        if (m === FREE) {
          if (cnt[i]) {
            fx += (ax[i] / cnt[i] - vx[i]) * 0.5 + (cx[i] / cnt[i] - px[i]) * 0.35;
            fy += (ay[i] / cnt[i] - vy[i]) * 0.5 + (cy[i] / cnt[i] - py[i]) * 0.35;
          }
          fx += sx[i] * 2.2; fy += sy[i] * 2.2;
          wander[i] += (Math.random() - 0.5) * 4 * dt;
          fx += Math.cos(wander[i]) * 0.9;
          fy += Math.sin(wander[i]) * 0.9 + Math.sin(f.t * 0.8 + i) * 0.25;
          // Curiosity: drawn towards a nearby open palm
          for (let p = 0; p < openPalmCount; p++) {
            const dx = openPalmX[p] - px[i], dy = openPalmY[p] - py[i], d = Math.hypot(dx, dy) + 0.01;
            if (d < 4.5 && d > 1.2) { fx += (dx / d) * 0.5; fy += (dy / d) * 0.5; }
          }
          if (lantern) {
            const dx = px[i] - lantern.x, dy = py[i] - lantern.y, d = Math.hypot(dx, dy) + 0.01;
            if (d < 8) {
              const pull = (lantern.r - d) * 2.2;
              fx += (dx / d) * pull - (dy / d) * 1.4;
              fy += (dy / d) * pull + (dx / d) * 1.4;
              maxV = 2.2;
              if (d < lantern.r * 1.4) inLantern++;
            }
          }
          // A faint pull towards the middle keeps the swarm from piling up in the corners
          fx -= (px[i] / hw) * 1.1; fy -= (py[i] / hh) * 0.9;
          // Turn softly at the edges
          const mx = hw - 0.8, my = hh - 0.6;
          if (px[i] > mx) fx -= (px[i] - mx) * 3; else if (px[i] < -mx) fx -= (px[i] + mx) * 3;
          if (py[i] > my) fy -= (py[i] - my) * 3; else if (py[i] < -my) fy -= (py[i] + my) * 3;
          maxV += boost[i] * 6;
        } else {
          // Perched / leading: a spring pulls towards the target point
          let tx: number, ty: number;
          if (m === PERCHED) {
            const h = hands.find((x) => x.id === handOf[i]);
            if (!h) { release(i); continue; }
            stage.toWorld(h.lm[slotOf[i]].x, h.lm[slotOf[i]].y, v);
            tx = v.x + offX[i]; ty = v.y + offY[i];
            maxV = 6;
          } else if (m === PERCH_BODY) {
            const top = body.topAt(perchU[i]);
            if (top === null) { release(i, 0.6, true); continue; }
            stage.toWorld(perchU[i], top - 0.012, v);
            tx = v.x + offX[i] + Math.sin(f.t * 2.1 + i) * 0.02;
            ty = v.y + offY[i] + Math.abs(Math.sin(f.t * 1.3 + i * 1.7)) * 0.03;
            maxV = 5;
          } else if (m === ORBIT) {
            oA[i] += oW[i] * dt;
            const ry = body.bbox.y0 + (body.bbox.y1 - body.bbox.y0) * oH[i];
            stage.toWorld(body.centroid.x, ry, v);
            const rx = widths[Math.min(7, Math.floor(oH[i] * 8))] * oR[i] + 0.4;
            tx = v.x + Math.cos(oA[i]) * rx;
            ty = v.y + Math.sin(oA[i]) * rx * 0.22 + Math.sin(f.t * 1.7 + i) * 0.06;
            maxV = 4;
          } else {
            const p = trail[Math.min(trail.length - 1, slotOf[i] * 5 + 2)] ?? v.set(px[i], py[i], 0);
            tx = p.x + Math.sin(f.t * 3 + i) * 0.12; ty = p.y + Math.cos(f.t * 2.6 + i) * 0.12;
            maxV = 7;
          }
          const ks = m === ORBIT ? 6 : 26, kd = m === ORBIT ? 4 : 8;
          fx = (tx - px[i]) * ks - vx[i] * kd;
          fy = (ty - py[i]) * ks - vy[i] * kd;
        }
        vx[i] += fx * dt; vy[i] += fy * dt;
        const sp = Math.hypot(vx[i], vy[i]);
        if (sp > maxV) { vx[i] *= maxV / sp; vy[i] *= maxV / sp; }
        else if (m === FREE && sp < 0.25) { vx[i] *= 1.05; vy[i] *= 1.05; }
        px[i] += vx[i] * dt; py[i] += vy[i] * dt;

        // Flashing: Kuramoto coupling, so neighbours gradually sync up; perched ones flash slower
        if (syncAt[i] >= 0 && f.t >= syncAt[i]) { phase[i] = 0; boost[i] = Math.max(boost[i], 0.5); syncAt[i] = -1; }
        const w = freq[i] * (m === PERCHED || m === PERCH_BODY ? 0.55 : 1);
        phase[i] += (w + (cnt[i] ? (kur[i] / cnt[i]) * 0.3 : 0)) * dt;
        phase[i] -= Math.floor(phase[i]);
        boost[i] = Math.max(0, boost[i] - dt * 1.2);
        const b = 0.14 + 0.86 * flash(phase[i]) + boost[i] + (m === PERCHED ? 0.15 : m === PERCH_BODY ? 0.4 : 0);
        bright[i] = b;
        let z = m === FREE ? pz[i] : pz[i] * 0.1;
        if (m === ORBIT) {
          // Far half of the ring (upper on screen) is behind the person and a little smaller
          const back = Math.sin(oA[i]) > 0;
          layer[i] = back ? 0 : 1;
          z = -Math.sin(oA[i]) * 1.2;
        } else layer[i] = m === FREE && pz[i] < -1.2 ? 0 : 1;
        pos[i * 3] = px[i]; pos[i * 3 + 1] = py[i]; pos[i * 3 + 2] = z;
      }

      glowI += ((lantern ? Math.min(1.2, inLantern / 60) : 0) - glowI) * Math.min(1, dt * 3);
      clapI *= Math.exp(-dt * 5);
      glow.visible = glowI > 0.01 || clapI > 0.01;
      let gI = glowI * (0.85 + 0.15 * Math.sin(f.t * 2.2));
      if (lantern) { glow.position.set(lantern.x, lantern.y, -0.1); glow.scale.setScalar(lantern.r * 5); }
      else if (clapI > 0.01) {
        // The clap: a short burst of light that swells as it fades
        glow.position.set(clapPt.x, clapPt.y, -0.1);
        glow.scale.setScalar(2 + (1 - clapI) * 4);
        gI = clapI;
      }
      glow.material.uniforms.uI.value = gI;
      lightGlow.visible = glow.visible;
      lightGlow.position.copy(glow.position);
      lightGlow.scale.copy(glow.scale).multiplyScalar(1.6);
      lightGlow.material.uniforms.uI.value = gI * 2.2;

      geo.attributes.position.needsUpdate = true;
      geo.attributes.aBright.needsUpdate = true;
      geo.attributes.aLayer.needsUpdate = true;

      // Render the light buffer for this frame; the background shader reads it
      const r = stage.renderer;
      r.setRenderTarget(lightRT);
      r.setClearColor(0x000000, 1);
      r.clear();
      r.render(lightScene, stage.camera);
      r.setRenderTarget(null);
    },

    dispose() {
      lightRT.dispose();
      lightScene.traverse((o) => { const m = o as THREE.Mesh; (m.material as THREE.Material | undefined)?.dispose(); });
    },
  };
}

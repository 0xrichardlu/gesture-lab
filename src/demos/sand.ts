import * as THREE from 'three';
import type { Frame, Hand } from '../core/gestures';
import { CLARITY_GLSL } from '../core/stage';
import type { Demo, DemoCtx } from './types';

/**
 * Sand: sweep an open palm across yourself and that part of you crumbles into sand that blows away,
 * revealing the room behind you. Make a fist and the sand flies back and you re-form.
 *
 * - Clean plate: the room behind you is learned from the frames where you are not covering it
 *   (premultiplied colour + "known" alpha, mipmapped, filled push-pull style where never seen).
 * - Erosion: a CPU grid in screen space (160 x 90). Eroded cells inside your silhouette show the plate.
 * - Grains: CPU particles coloured from the live video exactly where they broke off. Three kinds: fine dust
 *   that floats far, grains that streak with motion blur, and flakes that tumble and flash as they catch
 *   the light (a few of them out of focus). Drawn as instanced quads.
 * - Re-forming: grains spiral home, and each piece of you heals when its grains arrive, with a brief flash.
 */

const GW = 160, GH = 90;           // erosion grid
const PW = 640, PH = 360;          // clean plate
const MAX_GRAINS = 30000;
const GRAINS_PER_CELL = 5;
const CW = 320, CH = 180;          // colour sampling canvas (per-grain colour)
const DUST = 0, GRAIN = 1, FLAKE = 2;
const BRUSH_R = 0.12;              // palm reach, as a fraction of the screen height
const AUTO_HEAL = 10;              // seconds before swept-away parts come back by themselves

const quadVert = /* glsl */ `varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

// Plate update (video orientation): learn the video wherever the person is not
const plateFrag = /* glsl */ `
uniform sampler2D uPrev, uVideo, uBody;
uniform float uRate;
varying vec2 vUv;
void main(){
  vec4 p = texture2D(uPrev, vUv);
  float m = texture2D(uBody, vUv).r;
  float w = (1.0 - smoothstep(0.05, 0.35, m)) * uRate;
  gl_FragColor = mix(p, vec4(texture2D(uVideo, vUv).rgb, 1.0), w); // premultiplied: (rgb * known, known)
}`;

const layerVert = /* glsl */ `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
// Drawn over the background where you have crumbled away: the room behind you, graded like the background.
// vUv is video orientation (the mesh is mirrored like the background); screen = (1 - u, 1 - v) with y down.
const layerFrag = /* glsl */ `
uniform sampler2D uPlate, uVideo, uBody, uErosion;
uniform vec2 uGrid, uAspect;
uniform float uDim, uTime;
varying vec2 vUv;
${CLARITY_GLSL}
float hash12(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float vnoise(vec2 p){
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1, 0)), f.x), mix(hash12(i + vec2(0, 1)), hash12(i + vec2(1, 1)), f.x), f.y);
}
vec3 plate(vec2 uv){
  // Push-pull fill: the finest mip level that is mostly known (premultiplied, so rgb / a is the mean colour)
  vec4 s = vec4(0.0);
  for (int l = 0; l < 9; l++) {
    s = textureLod(uPlate, uv, float(l));
    if (s.a > 0.35) break;
  }
  return s.a > 1e-4 ? s.rgb / s.a : vec3(0.3);
}
// Smooth (cubic B-spline) upsampling of the coarse erosion grid from 4 bilinear taps, so no grid steps show
vec4 bicubic(sampler2D t, vec2 uv){
  vec2 st = uv * uGrid - 0.5, i = floor(st), f = st - i;
  vec2 w0 = (1.0 - f) * (1.0 - f) * (1.0 - f) / 6.0, w1 = (4.0 - 6.0 * f * f + 3.0 * f * f * f) / 6.0;
  vec2 w3 = f * f * f / 6.0, w2 = 1.0 - w0 - w1 - w3;
  vec2 s0 = w0 + w1, s1 = w2 + w3;
  vec2 c0 = (i - 0.5 + w1 / s0) / uGrid, c1 = (i + 1.5 + w3 / s1) / uGrid;
  return mix(mix(texture2D(t, vec2(c0.x, c0.y)), texture2D(t, vec2(c1.x, c0.y)), s1.x),
             mix(texture2D(t, vec2(c0.x, c1.y)), texture2D(t, vec2(c1.x, c1.y)), s1.x), s1.y);
}
void main(){
  // A low threshold so the hole reaches the soft edge of the mask (hair, motion blur) and no ghost outline remains
  float m = smoothstep(0.12, 0.42, texture2D(uBody, vUv).r);
  vec2 sc = vec2(1.0 - vUv.x, 1.0 - vUv.y);
  vec4 E = bicubic(uErosion, sc); // r = erosion, g = heat of a fresh break, b = flash of a piece locking back in
  if (m * max(E.r, E.b) < 0.004) discard;
  // The breaking front: erosion against a 3-octave noise, so it fractures into irregular islands and chips
  vec2 q = sc * uAspect;
  float n = vnoise(q * 8.0) * 0.42 + vnoise(q * 29.0 + 4.1) * 0.28 + vnoise(q * 90.0 - 7.3) * 0.18 + vnoise(q * 260.0 + 1.7) * 0.12;
  float v = E.r + (n - 0.5) * 0.8;
  // Disintegration band: just ahead of the solid break, the material is already falling apart grain by
  // grain (each ~2 px grain goes at its own threshold), so the edge is sandy, not a clean cut
  float g = hash12(floor(gl_FragCoord.xy / 2.0));
  float gone = max(smoothstep(0.5, 0.54, v), step(g, smoothstep(0.36, 0.52, v)));
  // Still-attached material right at the break is a little in shadow, like the face of a fracture
  float lip = smoothstep(0.3, 0.46, v) * (1.0 - gone) * 0.6;
  // A hairline on the break: glows warm while the break is fresh, flashes cool when a piece re-forms
  float line = exp(-pow((v - 0.46) / 0.016, 2.0)) * (1.0 - gone);
  vec3 room = clarity(plate(vUv)) * uDim;
  vec3 you = clarity(texture2D(uVideo, vUv).rgb) * uDim * (1.0 - 0.55 * lip);
  vec3 col = mix(you, room, gone);
  col += line * (vec3(1.7, 0.78, 0.32) * E.g + vec3(0.85, 0.95, 1.15) * E.b);
  float a = max(max(gone, lip), line * max(E.g, E.b));
  gl_FragColor = vec4(col, m * a);
}`;

// Instanced quads. iP = (x, y, angle, kind), iV = (vx, vy, size px, alpha), iC = colour.
const grainVert = /* glsl */ `
attribute vec2 corner;
attribute vec4 iP, iV;
attribute vec3 iC;
uniform float uPx, uShutter;
varying vec3 vC; varying float vA, vKind, vSoft; varying vec2 vQ;
void main(){
  float kind = iP.w, size = iV.z * uPx;
  vec2 c = corner, off;
  vC = iC; vA = iV.w; vKind = kind; vSoft = 0.0; vQ = c;
  if (kind < 0.5) {
    off = c * size * 0.5;                                  // dust: a tiny soft speck
  } else if (kind < 1.5) {
    // grain: stretched along its motion over the "shutter" time, so fast grains streak
    vec2 vel = iV.xy; float sp = length(vel);
    vec2 dir = sp > 1e-4 ? vel / sp : vec2(1.0, 0.0), perp = vec2(-dir.y, dir.x);
    float len = size + min(sp * uShutter, size * 4.0);
    off = dir * c.x * len * 0.5 + perp * c.y * size * 0.5;
    vA *= size / len * 0.6 + 0.4;                          // the same light spread over a longer streak
  } else {
    // flake: a tumbling chip. Its face turns towards the light now and then and flashes.
    float ang = iP.z;
    vec2 ax = vec2(cos(ang), sin(ang)), ay = vec2(-ax.y, ax.x);
    float face = abs(cos(ang * 1.7));                       // how much of the face we see (it's turning in 3D)
    off = (ax * c.x + ay * c.y * (0.25 + 0.75 * face)) * size * 0.5;
    vC *= 0.55 + 2.2 * pow(face, 12.0);                    // a glint when the face lines up with the light
    vSoft = size > 7.0 * uPx ? 1.0 : 0.0;                  // big ones are out of focus: soft discs
    if (vSoft > 0.5) vA *= 0.35;
  }
  gl_Position = projectionMatrix * modelViewMatrix * vec4(iP.xy + off, 0.0, 1.0);
}`;
const grainFrag = /* glsl */ `
varying vec3 vC; varying float vA, vKind, vSoft; varying vec2 vQ;
void main(){
  float d = vKind > 1.5 && vSoft < 0.5 ? abs(vQ.x) + abs(vQ.y) : length(vQ); // flakes are angular chips
  float a = vA * smoothstep(1.0, vSoft > 0.5 ? 0.2 : 0.55, d);
  if (a < 0.003) discard;
  gl_FragColor = vec4(vC, a);
}`;

export function sand(): Demo {
  let ctx!: DemoCtx;
  // Erosion grid (screen space, row 0 = top): current value, per-cell noise, when it was hit, heal start
  const ero = new Float32Array(GW * GH), noise = new Float32Array(GW * GH).map(() => Math.random());
  const healFrom = new Float32Array(GW * GH).fill(Infinity);
  const hitAt = new Float32Array(GW * GH).fill(-99), healedAt = new Float32Array(GW * GH).fill(-99);
  const eroBytes = new Uint8Array(GW * GH * 4);
  let eroTex!: THREE.DataTexture;
  // Clean plate
  let plates!: THREE.WebGLRenderTarget[];
  let plateMat!: THREE.ShaderMaterial, layerMat!: THREE.ShaderMaterial;
  const plateScene = new THREE.Scene(), plateCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  // Grains (world space)
  const gx = new Float32Array(MAX_GRAINS), gy = new Float32Array(MAX_GRAINS), gvx = new Float32Array(MAX_GRAINS), gvy = new Float32Array(MAX_GRAINS);
  const gsx = new Float32Array(MAX_GRAINS), gsy = new Float32Array(MAX_GRAINS), gage = new Float32Array(MAX_GRAINS), glife = new Float32Array(MAX_GRAINS);
  const greturn = new Uint8Array(MAX_GRAINS), gkind = new Uint8Array(MAX_GRAINS);
  const gsize = new Float32Array(MAX_GRAINS), gang = new Float32Array(MAX_GRAINS), gspin = new Float32Array(MAX_GRAINS);
  const gcell = new Int32Array(MAX_GRAINS).fill(-1);
  let gnext = 0, alive = 0;
  let grainGeo!: THREE.InstancedBufferGeometry, grainMat!: THREE.ShaderMaterial;
  let iP!: Float32Array, iV!: Float32Array, col!: Float32Array;
  // Video colours for grains
  const colCanvas = document.createElement('canvas');
  colCanvas.width = CW; colCanvas.height = CH;
  const colCtx = colCanvas.getContext('2d', { willReadFrequently: true })!;
  let colData: Uint8ClampedArray | null = null;
  // Hands
  const prevPalm = new Map<string, { x: number; y: number; vx: number; vy: number }>();
  const lastGesture = new Map<string, string>();
  let time = 0, lastSpawnRead = -1, stillFor = 0, idleAcc = 0, maskFor = 0, sinceInit = 0;
  const v3 = new THREE.Vector3();

  const lin = (b: number) => Math.pow(b / 255, 2.2);

  function readColours() {
    if (lastSpawnRead === time) return;
    lastSpawnRead = time;
    const src = ctx.stage.videoTex.image as CanvasImageSource & { videoWidth?: number; width?: number };
    try {
      // Mirror horizontally so the grid matches the screen
      colCtx.setTransform(-1, 0, 0, 1, CW, 0);
      colCtx.drawImage(src, 0, 0, CW, CH);
      colData = colCtx.getImageData(0, 0, CW, CH).data;
    } catch { colData = null; }
  }

  /** Colour of the live video at screen point (x, y), linear, graded like the background */
  function colourAt(x: number, y: number, out: number[]) {
    const dim = ctx.stage.bgMat.uniforms.uDim.value as number;
    if (!colData) { out[0] = 0.5 * dim; out[1] = 0.42 * dim; out[2] = 0.36 * dim; return out; }
    const k = (Math.min(CH - 1, Math.max(0, Math.floor(y * CH))) * CW + Math.min(CW - 1, Math.max(0, Math.floor(x * CW)))) * 4;
    const jit = 0.92 + Math.random() * 0.16; // ±8%: the cloud has texture
    for (let ch = 0; ch < 3; ch++) out[ch] = lin(colData[k + ch]) * dim * 1.25 * jit;
    return out;
  }
  const rgb = [0, 0, 0];

  function newGrain(kind: number) {
    const p = gnext; gnext = (gnext + 1) % MAX_GRAINS;
    gkind[p] = kind;
    gsize[p] = kind === DUST ? 1.1 + Math.random() * 0.7 : kind === GRAIN ? 1.8 + Math.random() * 1.2
      : Math.random() < 0.15 ? 8 + Math.random() * 6 : 3 + Math.random() * 2.5; // some flakes out of focus
    gang[p] = Math.random() * Math.PI * 2;
    gspin[p] = (Math.random() - 0.5) * (kind === FLAKE ? 9 : 0);
    gage[p] = 0; greturn[p] = 0; gcell[p] = -1;
    return p;
  }
  const pickKind = () => { const r = Math.random(); return r < 0.68 ? DUST : r < 0.94 ? GRAIN : FLAKE; };

  /** A cell breaks off: grains from random points inside it, coloured exactly where they were */
  function spawn(i: number, j: number, vx: number, vy: number, count = GRAINS_PER_CELL) {
    readColours();
    for (let n = 0; n < count; n++) {
      const kind = pickKind(), p = newGrain(kind);
      const x = (i + Math.random()) / GW, y = (j + Math.random()) / GH;
      ctx.stage.toWorld(x, y, v3);
      gx[p] = gsx[p] = v3.x; gy[p] = gsy[p] = v3.y;
      gcell[p] = j * GW + i;
      // Lighter pieces are thrown further by the sweep; everything scatters a little outwards
      const s = (kind === DUST ? 0.6 : kind === GRAIN ? 0.45 : 0.3) + Math.random() * 0.6;
      const a = Math.random() * Math.PI * 2, sc = 0.25 + Math.random() * 0.35;
      gvx[p] = vx * s + Math.cos(a) * sc;
      gvy[p] = vy * s + Math.sin(a) * sc + 0.1;
      glife[p] = kind === DUST ? 4 + Math.random() * 3 : 2.5 + Math.random() * 2.5;
      colourAt(x, y, rgb);
      if (kind === FLAKE) { rgb[0] *= 1.1; rgb[1] *= 1.05; }
      col[p * 3] = rgb[0]; col[p * 3 + 1] = rgb[1]; col[p * 3 + 2] = rgb[2];
    }
  }

  /** Erode cells under the palm's path (screen coords, y down); returns how many crumbled */
  function brush(ax: number, ay: number, bx: number, by: number, wvx: number, wvy: number) {
    const body = ctx.stage.body, A = ctx.stage.aspect;
    const r = BRUSH_R;
    const i0 = Math.max(0, Math.floor((Math.min(ax, bx) - r / A) * GW)), i1 = Math.min(GW - 1, Math.ceil((Math.max(ax, bx) + r / A) * GW));
    const j0 = Math.max(0, Math.floor((Math.min(ay, by) - r) * GH)), j1 = Math.min(GH - 1, Math.ceil((Math.max(ay, by) + r) * GH));
    const dx = (bx - ax) * A, dy = by - ay, ll = dx * dx + dy * dy || 1e-9;
    let n = 0;
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const c = j * GW + i;
      if (ero[c] > 0.5 && healFrom[c] === Infinity) continue;
      const x = (i + 0.5) / GW, y = (j + 0.5) / GH;
      const px = (x - ax) * A, py = y - ay, t = Math.max(0, Math.min(1, (px * dx + py * dy) / ll));
      const d = Math.hypot(px - dx * t, py - dy * t);
      if (d > r) continue;
      if ((1 - d / r) * 1.6 < noise[c]) continue; // ragged front
      if (body.sample(x, y) < 0.4) continue;
      const wasWhole = ero[c] < 0.5;
      ero[c] = 1;
      if (wasWhole) hitAt[c] = time;
      healFrom[c] = time + AUTO_HEAL + noise[c] * 2;
      if (wasWhole) { spawn(i, j, wvx, wvy); n++; }
    }
    return n;
  }

  /**
   * Re-form: every live grain spirals home; each cell heals when its grains arrive (so you visibly lock back
   * together piece by piece). Grains that already blew away come back in from off-screen on wide spirals.
   * Cells nobody returns to heal on a fallback timer.
   */
  function reassemble() {
    for (let c = 0; c < GW * GH; c++) if (ero[c] > 0) healFrom[c] = Math.min(healFrom[c], time + 1.1 + noise[c] * 0.3);
    for (let p = 0; p < MAX_GRAINS; p++) if (gage[p] < glife[p]) { greturn[p] = 1; gage[p] = 0; glife[p] = 2.5; }
    const { stage } = ctx;
    readColours();
    for (let c = 0; c < GW * GH; c += 3) {
      if (ero[c] < 0.5) continue;
      const i = c % GW, j = (c / GW) | 0;
      const p = newGrain(Math.random() < 0.8 ? DUST : pickKind());
      const x = (i + Math.random()) / GW, y = (j + Math.random()) / GH;
      stage.toWorld(x, y, v3);
      gsx[p] = v3.x; gsy[p] = v3.y; gcell[p] = c;
      const a = Math.random() * Math.PI * 2, r = 0.55 + Math.random() * 0.35;
      gx[p] = v3.x + Math.cos(a) * stage.worldW * r; gy[p] = v3.y + Math.sin(a) * stage.worldH * r;
      const sp = 1.2 + Math.random() * 1.2; // sideways, so it comes in on a spiral
      gvx[p] = -Math.sin(a) * sp; gvy[p] = Math.cos(a) * sp;
      glife[p] = 2.5; greturn[p] = 1;
      colourAt(x, y, rgb);
      col[p * 3] = rgb[0]; col[p * 3 + 1] = rgb[1]; col[p * 3 + 2] = rgb[2];
    }
  }

  /** A returning grain has arrived: its piece of you starts to heal now */
  function arrive(c: number) {
    if (c < 0 || ero[c] <= 0) return;
    healFrom[c] = Math.min(healFrom[c], time);
  }

  function updateGrid(dt: number, hands: Hand[]) {
    const body = ctx.stage.body;
    // Healing: from the heal time, the cell comes back over ~0.5 s
    for (let c = 0; c < GW * GH; c++) {
      if (ero[c] <= 0) continue;
      if (time >= healFrom[c]) {
        if (ero[c] >= 1) healedAt[c] = time; // the moment it starts locking back in
        ero[c] = Math.max(0, ero[c] - dt * 4);
        if (ero[c] === 0) healFrom[c] = Infinity;
      }
    }
    // Idle: while you stand still with no hands up, a few grains slip from your head and shoulders
    stillFor = hands.length ? 0 : stillFor + dt;
    if (body.present && stillFor > 3) {
      idleAcc += dt * 10;
      while (idleAcc >= 1) {
        idleAcc--;
        const x = body.bbox.x0 + Math.random() * (body.bbox.x1 - body.bbox.x0);
        const top = body.topAt(x);
        if (top === null) continue;
        const i = Math.min(GW - 1, Math.floor(x * GW)), j = Math.min(GH - 1, Math.floor((top + 0.015) * GH)), c = j * GW + i;
        if (ero[c] > 0.5) continue;
        ero[c] = 1; hitAt[c] = time; healFrom[c] = time + 2.5 + Math.random() * 2;
        // A thin stream of dust off the top of you, drifting with the air (now and then a flake)
        spawn(i, j, 0.5 + Math.random() * 0.4, 0.25, 3);
      }
    }
    for (let c = 0; c < GW * GH; c++) {
      const k = c * 4;
      eroBytes[k] = ero[c] * 255;
      const h = time - hitAt[c], f = time - healedAt[c];
      eroBytes[k + 1] = h < 0.6 ? Math.exp(-h / 0.12) * 255 : 0;   // a fresh break glows briefly
      eroBytes[k + 2] = f < 0.8 ? Math.exp(-f / 0.18) * 255 : 0;   // re-forming flashes once
    }
    eroTex.needsUpdate = true;
  }

  function updateHands(hands: Hand[], dt: number) {
    const { stage } = ctx;
    const seen = new Set<string>();
    for (const h of hands) {
      seen.add(h.id);
      const g = h.gesture, was = lastGesture.get(h.id);
      lastGesture.set(h.id, g);
      if (g === 'fist' && was && was !== 'fist') reassemble();
      const p = { x: h.palm.x, y: h.palm.y };
      const q = prevPalm.get(h.id);
      let vx = 0, vy = 0;
      if (q && dt > 0) { vx = q.vx + ((p.x - q.x) / dt - q.vx) * 0.5; vy = q.vy + ((p.y - q.y) / dt - q.vy) * 0.5; }
      prevPalm.set(h.id, { x: p.x, y: p.y, vx, vy });
      const sp = Math.hypot(vx * stage.aspect, vy); // screen heights per second
      if (q && h.openness > 0.6 && sp > 0.35) {
        // World-space wind for the grains: along the sweep
        const k = Math.min(1.5, sp) * 3.2;
        brush(q.x, q.y, p.x, p.y, (vx * stage.aspect / sp) * k, (-vy / sp) * k);
      }
    }
    for (const k of [...prevPalm.keys()]) if (!seen.has(k)) { prevPalm.delete(k); lastGesture.delete(k); }
  }

  /**
   * Air: divergence-free curl noise (the curl of a 2-octave stream function), plus a light breeze.
   * Writes the wind velocity at (x, y) into w.
   */
  const w = [0, 0];
  function wind(x: number, y: number, t: number) {
    // psi = A sin(ax + .) cos(by + .) + B sin(cx + .) cos(dy + .);  wind = (dpsi/dy, -dpsi/dx)
    const a1 = 0.9 * x + 0.35 * t, b1 = 1.1 * y - 0.27 * t, a2 = 2.3 * x - 0.6 * t + 1.3, b2 = 2.0 * y + 0.45 * t;
    const A = 1.1, B = 0.45;
    const dpdy = -A * 1.1 * Math.sin(a1) * Math.sin(b1) - B * 2.0 * Math.sin(a2) * Math.sin(b2);
    const dpdx = A * 0.9 * Math.cos(a1) * Math.cos(b1) + B * 2.3 * Math.cos(a2) * Math.cos(b2);
    w[0] = dpdy + 0.45; w[1] = -dpdx + 0.08;
  }

  function updateGrains(dt: number) {
    alive = 0;
    const t = time;
    for (let p = 0; p < MAX_GRAINS; p++) {
      const o = p * 4;
      if (gage[p] >= glife[p]) { iV[o + 3] = 0; continue; }
      gage[p] += dt;
      alive++;
      const kind = gkind[p];
      let ax: number, ay: number;
      if (greturn[p]) {
        // Spiral home: a spring towards where the grain broke off, plus a sideways swirl that dies away
        const dx = gsx[p] - gx[p], dy = gsy[p] - gy[p], d = Math.hypot(dx, dy);
        const k = 16 + gage[p] * 30, c = 2 * Math.sqrt(k) * 0.75, swirl = 6 * Math.exp(-gage[p] * 2.5);
        ax = dx * k - gvx[p] * c - dy * swirl;
        ay = dy * k - gvy[p] * c + dx * swirl;
        if (d < 0.035 && gage[p] > 0.25) { arrive(gcell[p]); glife[p] = 0; iV[o + 3] = 0; continue; }
      } else {
        // Carried by the air: dust follows it closely and barely falls, flakes lag and drop
        wind(gx[p], gy[p], t);
        const drag = kind === DUST ? 1.8 : kind === GRAIN ? 1.0 : 0.65;
        const grav = kind === DUST ? 0.04 : kind === GRAIN ? 0.35 : 0.6;
        ax = (w[0] - gvx[p]) * drag;
        ay = (w[1] - gvy[p]) * drag - grav;
      }
      gvx[p] += ax * dt; gvy[p] += ay * dt;
      gx[p] += gvx[p] * dt; gy[p] += gvy[p] * dt;
      gang[p] += gspin[p] * dt;
      const left = glife[p] - gage[p], u = gage[p] / glife[p];
      iP[o] = gx[p]; iP[o + 1] = gy[p]; iP[o + 2] = gang[p]; iP[o + 3] = kind;
      iV[o] = gvx[p]; iV[o + 1] = gvy[p];
      // Pieces wear down and fade as they travel
      iV[o + 2] = gsize[p] * (greturn[p] ? 0.7 + 0.3 * Math.min(1, gage[p] * 3) : 1 - 0.45 * u);
      iV[o + 3] = (greturn[p] ? Math.min(1, gage[p] * 3) : Math.min(1, left / 1.2, gage[p] * 10)) * (kind === DUST ? 0.6 : 1);
    }
    grainGeo.attributes.iP.needsUpdate = true;
    grainGeo.attributes.iV.needsUpdate = true;
    grainGeo.attributes.iC.needsUpdate = true;
  }

  return {
    title: 'Sand',
    needsBody: true,
    guide: [
      ['Step aside for a second', 'it learns the room behind you'],
      ['Sweep an open palm across yourself', 'you crumble into sand'],
      ['Make a fist', 'the sand flies back and you re-form'],
      ['Stand still', 'a few grains slip away'],
    ],
    get debug() {
      let eroded = 0;
      for (let c = 0; c < GW * GH; c++) if (ero[c] > 0.5) eroded++;
      let nextHeal = Infinity;
      for (let c = 0; c < GW * GH; c++) if (ero[c] > 0) nextHeal = Math.min(nextHeal, healFrom[c] - time);
      return { grains: alive, eroded, nextHeal: +nextHeal.toFixed(2), time: +time.toFixed(2) };
    },
    /** Forget the learned room (testing: after swapping the video source) */
    resetPlate() {
      const r = ctx.stage.renderer;
      r.setClearColor(0x000000, 0);
      for (const rt of plates) { r.setRenderTarget(rt); r.clear(); }
      r.setRenderTarget(null);
      r.setClearColor(0x000000, 1);
      maskFor = 0; sinceInit = 0;
    },
    /** Testing helper: the plate at video uv (u, v up) and mip level, as rgba (rgb premultiplied) */
    plateAt(u: number, v: number, lod: number) {
      const rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.FloatType, depthBuffer: false });
      const m = new THREE.ShaderMaterial({ vertexShader: quadVert, fragmentShader: `uniform sampler2D t; uniform vec2 p; uniform float l; void main(){ gl_FragColor = textureLod(t, p, l); }`,
        uniforms: { t: { value: plates[0].texture }, p: { value: new THREE.Vector2(u, v) }, l: { value: lod } } });
      const sc = new THREE.Scene(), q = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), m); q.frustumCulled = false; sc.add(q);
      const r = ctx.stage.renderer, buf = new Float32Array(4);
      r.setRenderTarget(rt); r.render(sc, plateCam); r.readRenderTargetPixels(rt, 0, 0, 1, 1, buf); r.setRenderTarget(null);
      rt.dispose(); m.dispose();
      return [...buf].map((x) => +x.toFixed(3));
    },
    init(c) {
      ctx = c;
      const scene = c.stage.newScene(0.8);
      c.stage.bloom.strength = 0.25;
      c.stage.bloom.threshold = 1.1;
      c.setHint('Sweep an open palm across yourself to crumble into sand · make a fist to come back');

      eroTex = new THREE.DataTexture(eroBytes, GW, GH, THREE.RGBAFormat, THREE.UnsignedByteType);
      eroTex.minFilter = eroTex.magFilter = THREE.LinearFilter;
      eroTex.needsUpdate = true;

      plates = [0, 1].map(() => {
        const rt = new THREE.WebGLRenderTarget(PW, PH, {
          type: THREE.HalfFloatType, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter,
          generateMipmaps: true, depthBuffer: false,
        });
        return rt;
      });
      plateMat = new THREE.ShaderMaterial({
        vertexShader: quadVert, fragmentShader: plateFrag, depthTest: false, depthWrite: false,
        uniforms: { uPrev: { value: null }, uVideo: { value: c.stage.videoTex }, uBody: c.stage.body.uniform, uRate: { value: 0.1 } },
      });
      const pq = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), plateMat);
      pq.frustumCulled = false;
      plateScene.add(pq);
      const r = c.stage.renderer;
      for (const rt of plates) { r.setRenderTarget(rt); r.setClearColor(0x000000, 0); r.clear(); }
      r.setRenderTarget(null);
      r.setClearColor(0x000000, 1);

      // The "room behind you" layer, mirrored and placed exactly like the background
      layerMat = new THREE.ShaderMaterial({
        vertexShader: layerVert, fragmentShader: layerFrag, transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide,
        uniforms: {
          uPlate: { value: plates[0].texture }, uVideo: { value: c.stage.videoTex }, uBody: c.stage.body.uniform,
          uErosion: { value: eroTex }, uDim: c.stage.bgMat.uniforms.uDim, uTime: { value: 0 },
          uGrid: { value: new THREE.Vector2(GW, GH) }, uAspect: { value: new THREE.Vector2(c.stage.aspect, 1) },
        },
      });
      const layer = new THREE.Mesh(c.stage.bg.geometry, layerMat);
      layer.scale.copy(c.stage.bg.scale);
      layer.position.copy(c.stage.bg.position);
      layer.renderOrder = 1;
      layer.frustumCulled = false;
      scene.add(layer);

      iP = new Float32Array(MAX_GRAINS * 4); iV = new Float32Array(MAX_GRAINS * 4); col = new Float32Array(MAX_GRAINS * 3);
      grainGeo = new THREE.InstancedBufferGeometry();
      grainGeo.setAttribute('corner', new THREE.BufferAttribute(new Float32Array([-1, -1, 1, -1, 1, 1, -1, 1]), 2));
      grainGeo.setIndex([0, 1, 2, 0, 2, 3]);
      grainGeo.setAttribute('iP', new THREE.InstancedBufferAttribute(iP, 4).setUsage(THREE.DynamicDrawUsage));
      grainGeo.setAttribute('iV', new THREE.InstancedBufferAttribute(iV, 4).setUsage(THREE.DynamicDrawUsage));
      grainGeo.setAttribute('iC', new THREE.InstancedBufferAttribute(col, 3).setUsage(THREE.DynamicDrawUsage));
      grainGeo.instanceCount = MAX_GRAINS;
      grainMat = new THREE.ShaderMaterial({
        vertexShader: grainVert, fragmentShader: grainFrag, transparent: true, depthTest: false, depthWrite: false,
        uniforms: { uPx: { value: 0.01 }, uShutter: { value: 1 / 30 } },
      });
      const grains = new THREE.Mesh(grainGeo, grainMat);
      grains.frustumCulled = false;
      grains.renderOrder = 2;
      scene.add(grains);
      // Grain sizes are given in CSS pixels
      const px = () => (grainMat.uniforms.uPx.value = c.stage.worldH / Math.max(1, c.stage.height));
      px();
      c.stage.onResize(px);
    },

    onKey(e) {
      if (e.key === ' ') reassemble();
    },

    update(f: Frame) {
      time = f.t;
      const dt = Math.min(f.dt, 0.05);
      const hands = f.hands.slice(0, 2);
      updateHands(hands, dt);
      updateGrid(dt, hands);
      updateGrains(dt);

      // Learn the room: blend this frame into the plate wherever you are not
      const r = ctx.stage.renderer;
      const [src, dst] = plates;
      plateMat.uniforms.uPrev.value = src.texture;
      // Only learn once the body mask has settled: before that, the person would be baked into the plate
      // (and pixels hidden behind them afterwards would never be corrected)
      // (an empty room is fine to learn too, once segmentation has had time to start)
      maskFor = ctx.stage.body.present ? maskFor + dt : 0;
      sinceInit += dt;
      plateMat.uniforms.uRate.value = maskFor > 0.5 || sinceInit > 4 ? 1 - Math.exp(-dt * 5) : 0;
      r.setRenderTarget(dst);
      r.render(plateScene, plateCam);
      r.setRenderTarget(null);
      plates = [dst, src];
      layerMat.uniforms.uPlate.value = dst.texture;
    },

    dispose() {
      plates.forEach((p) => p.dispose());
      plateMat.dispose(); layerMat.dispose(); grainGeo.dispose(); grainMat.dispose(); eroTex.dispose();
    },
  } as Demo & { plateAt(u: number, v: number, lod: number): number[]; resetPlate(): void };
}

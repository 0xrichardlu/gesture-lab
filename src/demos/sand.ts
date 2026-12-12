import * as THREE from 'three';
import { Hold, type Frame, type Hand } from '../core/gestures';
import { CLARITY_GLSL } from '../core/stage';
import type { Demo, DemoCtx } from './types';
import { ActiveCells } from './sand-active-cells';

/**
 * Sand: touch or sweep an open palm across yourself and you start to come apart, like dust blown off a
 * statue: the dissolve keeps eating its way across you for a moment, pieces of you lift off, crumble and
 * drift away on the air, and the room behind you shows through. Make a fist and the dust flies back.
 *
 * - Clean plate: the room behind you, learned wherever you are not (premultiplied colour + "known" alpha).
 *   When you first arrive it asks you to step aside for a moment. Where the room was never seen, the hole
 *   is filled along the row from the nearest known room on either side (walls continue, they don't smear).
 * - Dissolve: a CPU grid (240 x 135) in screen space. A palm ignites cells; burning cells crumble over a
 *   quarter second and spread into their neighbours (mostly downwind, in the direction of the sweep) with
 *   a dwindling energy, so a sweep becomes a ragged band that runs on across you and then stops.
 * - Particles are pieces of you: they sample a frozen copy of the camera picture at the spot they broke
 *   from, so chips carry real detail (skin, hair, cloth) and the dust is your colours. Chips lift off first,
 *   tumble and wear down; dust follows the air (curl noise plus a breeze along your last sweep).
 * - Re-forming: everything spirals home and each piece heals when its grains arrive.
 */

const GW = 240, GH = 135;          // dissolve grid
const PW = 640, PH = 360;          // clean plate
const MAX_GRAINS = 80000;
const DUST = 0, GRAIN = 1, CHIP = 2;
const BRUSH_R = 0.15;              // palm reach, as a fraction of the screen height
const AUTO_HEAL = 10;              // seconds before swept-away parts come back by themselves
const CRUMBLE = 0.22;              // seconds for a burning cell to fall apart
const SPREAD_T = 0.3;              // seconds a freshly burning cell keeps spreading
const CGW = 48, CGH = 27;          // room-coverage grid (has the room behind this spot been seen?)

const quadVert = /* glsl */ `varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

// Plate update (video orientation): learn the video wherever the person is not
const plateFrag = /* glsl */ `
uniform sampler2D uPrev, uVideo, uBody;
uniform float uRate, uAspectX;
uniform vec4 uHands[2];  // screen x, y (y down), radius (screen heights), on
varying vec2 vUv;
float handNear(vec2 sc){
  float h = 0.0;
  for (int i = 0; i < 2; i++) h = max(h, uHands[i].w * (1.0 - smoothstep(uHands[i].z * 0.8, uHands[i].z * 1.1, length((sc - uHands[i].xy) * vec2(uAspectX, 1.0)))));
  return h;
}
void main(){
  vec4 p = texture2D(uPrev, vUv);
  float m = max(texture2D(uBody, vUv).r, handNear(vec2(1.0 - vUv.x, 1.0 - vUv.y))); // segmentation misses fast hands
  float w = (1.0 - smoothstep(0.05, 0.35, m)) * uRate;
  gl_FragColor = mix(p, vec4(texture2D(uVideo, vUv).rgb, 1.0), w); // premultiplied: (rgb * known, known)
}`;

const copyFrag = /* glsl */ `uniform sampler2D uSrc; varying vec2 vUv; void main(){ gl_FragColor = vec4(texture2D(uSrc, vUv).rgb, 1.0); }`;

const layerVert = /* glsl */ `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
// Drawn over the background where you have crumbled away: the room behind you, graded like the background.
// vUv is video orientation (the mesh is mirrored like the background); screen = (1 - u, 1 - v) with y down.
const layerFrag = /* glsl */ `
uniform sampler2D uPlate, uVideo, uBody, uErosion;
uniform vec2 uGrid, uAspect;
uniform float uDim, uTime;
uniform vec4 uHands[2];
varying vec2 vUv;
${CLARITY_GLSL}
float hash12(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float vnoise(vec2 p){
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1, 0)), f.x), mix(hash12(i + vec2(0, 1)), hash12(i + vec2(1, 1)), f.x), f.y);
}
vec4 known(vec2 uv, float lod){ vec4 s = textureLod(uPlate, uv, lod); return vec4(s.a > 1e-4 ? s.rgb / s.a : vec3(0.0), s.a); }
vec3 plate(vec2 uv){
  vec4 s = known(uv, 0.0);
  if (s.a > 0.6) return s.rgb;
  // Never (well) seen: continue the room along this row from the nearest known edge on either side.
  // Find each edge (coarse steps, then bisection) and take the colour just past it, so the room's colours
  // are stretched across the gap instead of whole objects being copied into it.
  vec4 L = vec4(0.0), R = vec4(0.0);
  float dl = 0.0, dr = 0.0;
  for (int k = 1; k <= 12; k++) {
    float off = 0.004 * float(k * k);
    if (L.a < 0.6) { L = known(uv - vec2(off, 0.0), 1.0); dl = off; }
    if (R.a < 0.6) { R = known(uv + vec2(off, 0.0), 1.0); dr = off; }
  }
  if (L.a >= 0.6) {
    float lo = 0.0, hi = dl;
    for (int i = 0; i < 5; i++) { float m = 0.5 * (lo + hi); if (known(uv - vec2(m, 0.0), 1.0).a >= 0.6) hi = m; else lo = m; }
    dl = hi + 0.012;
    L = (known(uv + vec2(-dl, 0.0), 2.0) + known(uv + vec2(-dl, 0.012), 2.0) + known(uv + vec2(-dl, -0.012), 2.0)) / 3.0;
    L.a = 1.0;
  }
  if (R.a >= 0.6) {
    float lo = 0.0, hi = dr;
    for (int i = 0; i < 5; i++) { float m = 0.5 * (lo + hi); if (known(uv + vec2(m, 0.0), 1.0).a >= 0.6) hi = m; else lo = m; }
    dr = hi + 0.012;
    R = (known(uv + vec2(dr, 0.0), 2.0) + known(uv + vec2(dr, 0.012), 2.0) + known(uv + vec2(dr, -0.012), 2.0)) / 3.0;
    R.a = 1.0;
  }
  bool hl = L.a >= 0.6 && uv.x - dl > 0.0, hr = R.a >= 0.6 && uv.x + dr < 1.0;
  vec3 fill;
  if (hl && hr) fill = mix(L.rgb, R.rgb, dl / (dl + dr));
  else if (hl) fill = L.rgb;
  else if (hr) fill = R.rgb;
  else {
    vec4 m = vec4(0.0);                 // nothing on this row: the average of whatever is known nearby
    for (int l = 2; l < 9; l++) { m = textureLod(uPlate, uv, float(l)); if (m.a > 0.35) break; }
    fill = m.a > 1e-4 ? m.rgb / m.a : vec3(0.3);
  }
  fill *= 0.97 + 0.06 * hash12(floor(gl_FragCoord.xy / 1.5)); // a little texture, so it is not a flat smear
  return mix(fill, s.rgb, smoothstep(0.2, 0.6, s.a));
}
// Smooth (cubic B-spline) upsampling of the dissolve grid from 4 bilinear taps, so no grid steps show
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
  float m = smoothstep(0.12, 0.42, texture2D(uBody, vUv).r);
  vec2 sc = vec2(1.0 - vUv.x, 1.0 - vUv.y);
  vec4 E = bicubic(uErosion, sc); // r = how far this spot has crumbled, g = fresh break, b = re-forming flash
  // Your hands are the brush: they never crumble
  float hn = 0.0;
  for (int i = 0; i < 2; i++) hn = max(hn, uHands[i].w * (1.0 - smoothstep(uHands[i].z * 0.75, uHands[i].z * 1.05, length((sc - uHands[i].xy) * uAspect))));
  m *= 1.0 - hn;
  if (m * max(E.r, E.b) < 0.004) discard;
  // The crumbling front, broken up by noise at several scales into flakes and chips
  vec2 q = sc * uAspect;
  float n = vnoise(q * 11.0) * 0.38 + vnoise(q * 37.0 + 4.1) * 0.3 + vnoise(q * 110.0 - 7.3) * 0.2 + vnoise(q * 320.0 + 1.7) * 0.12;
  float v = E.r + (n - 0.5) * 0.75;
  // Ahead of the solid break the surface is already flaking off, flake by flake (~3 px each)
  float g = hash12(floor(gl_FragCoord.xy / 3.0));
  float gone = max(smoothstep(0.5, 0.53, v), step(g, smoothstep(0.3, 0.52, v)));
  // What is still attached right at the break is in shadow, like the face of a fracture
  float lip = smoothstep(0.28, 0.48, v) * (1.0 - gone) * 0.55;
  float line = exp(-pow((v - 0.47) / 0.014, 2.0)) * (1.0 - gone);
  vec3 room = clarity(plate(vUv)) * uDim;
  vec3 you = clarity(texture2D(uVideo, vUv).rgb) * uDim * (1.0 - 0.6 * lip);
  vec3 col = mix(you, room, gone);
  col += line * (vec3(1.2, 0.62, 0.3) * E.g * 0.45 + vec3(0.85, 0.95, 1.15) * E.b);
  float a = max(max(gone, lip), line * max(E.g, E.b));
  gl_FragColor = vec4(col, m * a);
}`;

// Instanced quads. iP = (x, y, angle, kind), iV = (vx, vy, size px, alpha), iO = (u, v of origin, seed, -)
const grainVert = /* glsl */ `
attribute vec2 corner;
attribute vec4 iP, iV, iO;
uniform float uPx, uShutter, uPxUV, uAspect;
varying float vA, vKind, vSoft, vSeed, vFace; varying vec2 vQ, vO, vHalf;
void main(){
  float kind = iP.w, size = iV.z * uPx;
  vec2 c = corner, off;
  vA = iV.w; vKind = kind; vSoft = 0.0; vQ = c; vO = iO.xy; vSeed = iO.z; vFace = 1.0;
  vHalf = vec2(iV.z * uPxUV / uAspect, iV.z * uPxUV) * 0.5; // the chip's half-size in picture uv
  if (kind < 0.5) {
    off = c * size * 0.5;                                  // dust: a soft speck
  } else if (kind < 1.5) {
    // grain: stretched along its motion over the "shutter" time, so fast grains streak
    vec2 vel = iV.xy; float sp = length(vel);
    vec2 dir = sp > 1e-4 ? vel / sp : vec2(1.0, 0.0), perp = vec2(-dir.y, dir.x);
    float len = size + min(sp * uShutter, size * 4.0);
    off = dir * c.x * len * 0.5 + perp * c.y * size * 0.5;
    vA *= size / len * 0.6 + 0.4;
  } else {
    // chip: a piece of you, tumbling. Its face turns away (foreshortens) and now and then catches the light.
    float ang = iP.z;
    vec2 ax = vec2(cos(ang), sin(ang)), ay = vec2(-ax.y, ax.x);
    float face = abs(cos(ang * 1.3));
    vFace = face;
    off = (ax * c.x + ay * c.y * (0.2 + 0.8 * face)) * size * 0.5;
  }
  gl_Position = projectionMatrix * modelViewMatrix * vec4(iP.xy + off, 0.0, 1.0);
}`;
const grainFrag = /* glsl */ `
uniform sampler2D uBreak;
uniform float uGrade;
varying float vA, vKind, vSoft, vSeed, vFace; varying vec2 vQ, vO, vHalf;
void main(){
  vec3 c;
  float d;
  if (vKind > 1.5) {
    // The chip shows the picture it broke off from (the quad's local axes follow it as it tumbles)
    c = texture2D(uBreak, vO - vQ * vHalf).rgb * (0.75 + 0.25 * vFace + 1.4 * pow(vFace, 14.0));
    d = max(abs(vQ.x), abs(vQ.y)) * (0.85 + 0.3 * fract(vSeed * 7.13)); // a slightly irregular square
    if (d > 1.0) discard;
    gl_FragColor = vec4(c * uGrade, vA);
    return;
  }
  c = texture2D(uBreak, vO).rgb * (0.9 + 0.2 * fract(vSeed * 3.7));
  d = length(vQ);
  float a = vA * smoothstep(1.0, 0.45, d);
  if (a < 0.003) discard;
  gl_FragColor = vec4(c * uGrade, a);
}`;

export function sand(): Demo {
  let ctx!: DemoCtx;
  const N = GW * GH;
  // Dissolve grid (screen space, row 0 = top)
  const ero = new Float32Array(N), noise = new Float32Array(N).map(() => Math.random());
  const ign = new Float32Array(N).fill(-1);          // when the cell caught (time), -1 = not burning
  const energy = new Float32Array(N), sdx = new Float32Array(N), sdy = new Float32Array(N);
  const emitted = new Uint8Array(N);                 // 0 none, 1 chips out, 2 everything out
  const wind0 = new Float32Array(N);                 // sweep strength that ignited it
  const healFrom = new Float32Array(N).fill(Infinity);
  const hitAt = new Float32Array(N).fill(-99), healedAt = new Float32Array(N).fill(-99);
  const spreaders = new Int32Array(N);
  const activeCells = new ActiveCells(N);
  const eroBytes = new Uint8Array(N * 4);
  let eroTex!: THREE.DataTexture;
  // Clean plate, frozen picture for the particles
  let plates!: THREE.WebGLRenderTarget[];
  let breakRT!: THREE.WebGLRenderTarget;
  let plateMat!: THREE.ShaderMaterial, layerMat!: THREE.ShaderMaterial, copyMat!: THREE.ShaderMaterial;
  const plateScene = new THREE.Scene(), plateCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const copyScene = new THREE.Scene();
  let freezeNow = false;
  // Grains (world space)
  const gx = new Float32Array(MAX_GRAINS), gy = new Float32Array(MAX_GRAINS), gvx = new Float32Array(MAX_GRAINS), gvy = new Float32Array(MAX_GRAINS);
  const gsx = new Float32Array(MAX_GRAINS), gsy = new Float32Array(MAX_GRAINS), gage = new Float32Array(MAX_GRAINS), glife = new Float32Array(MAX_GRAINS);
  const greturn = new Uint8Array(MAX_GRAINS), gkind = new Uint8Array(MAX_GRAINS);
  const gsize = new Float32Array(MAX_GRAINS), gang = new Float32Array(MAX_GRAINS), gspin = new Float32Array(MAX_GRAINS);
  const gcell = new Int32Array(MAX_GRAINS).fill(-1);
  let gnext = 0, alive = 0, hi = 0, dirtyO = false; // hi = slots in use (only those are simulated and uploaded)
  let grainGeo!: THREE.InstancedBufferGeometry, grainMat!: THREE.ShaderMaterial;
  let iP!: Float32Array, iV!: Float32Array, iO!: Float32Array;
  // Air: a breeze that turns towards the direction of your last sweep
  let breezeX = 0.45, breezeY = 0.08, wantBX = 0.45, wantBY = 0.08;
  // Hands
  const hist = new Map<string, { x: number; y: number; t: number }[]>();
  const lastGesture = new Map<string, string>();
  const holds = new Map<string, Hold>();
  // Room coverage, for the "step aside" prompt
  const seen = new Uint8Array(CGW * CGH);
  let coverage = 0, promptOff = false, ignitedOnce = false;
  let lastActive = -99;
  let time = 0, stillFor = 0, idleAcc = 0, maskFor = 0, sinceInit = 0, slowFor = 0, quality = 1;
  const v3 = new THREE.Vector3();
  // Where your hands are (screen x, y, radius in screen heights, on): they never crumble, and the room isn't learned there
  const handsU = { value: [new THREE.Vector4(), new THREE.Vector4()] };
  const handZones: { x: number; y: number; r: number }[] = [];
  const nearHand = (x: number, y: number) => {
    for (const z of handZones) if (Math.hypot((x - z.x) * ctx.stage.aspect, y - z.y) < z.r) return true;
    return false;
  };

  function newGrain(kind: number) {
    const p = gnext; gnext = (gnext + 1) % MAX_GRAINS;
    hi = Math.max(hi, p + 1); dirtyO = true;
    gkind[p] = kind;
    gsize[p] = kind === DUST ? 1.5 + Math.random() * 1.5 : kind === GRAIN ? 2 + Math.random() * 1.5 : 4 + Math.random() * 3.5;
    gang[p] = kind === CHIP ? (Math.random() - 0.5) * 0.3 : Math.random() * Math.PI * 2; // chips start aligned
    gspin[p] = kind === CHIP ? (Math.random() - 0.5) * 10 : 0;
    gage[p] = 0; greturn[p] = 0; gcell[p] = -1;
    const o = p * 4;
    iO[o + 2] = Math.random();
    return p;
  }

  const round = (x: number) => Math.floor(x * quality + Math.random());

  /** Grains from cell c: chips first (they lift off), the rest as it falls apart */
  function spawn(c: number, kinds: number[], vx: number, vy: number) {
    freezeNow = true;
    const i = c % GW, j = (c / GW) | 0, body = ctx.stage.body;
    // Outward direction (screen): down the mask gradient
    const x0 = (i + 0.5) / GW, y0 = (j + 0.5) / GH, e = 0.02;
    let nx = body.sample(x0 - e, y0) - body.sample(x0 + e, y0), ny = body.sample(x0, y0 - e) - body.sample(x0, y0 + e);
    const nl = Math.hypot(nx, ny);
    if (nl > 1e-3) { nx /= nl; ny /= nl; } else { nx = 0; ny = -1; }
    for (const kind of kinds) {
      const p = newGrain(kind);
      const x = (i + Math.random()) / GW, y = (j + Math.random()) / GH;
      ctx.stage.toWorld(x, y, v3);
      gx[p] = gsx[p] = v3.x; gy[p] = gsy[p] = v3.y;
      gcell[p] = c;
      const o = p * 4;
      iO[o] = 1 - x; iO[o + 1] = 1 - y; // picture uv (video orientation)
      // Lift off the surface, then the sweep carries it; lighter pieces go further
      const lift = kind === CHIP ? 0.25 + Math.random() * 0.2 : 0.1 + Math.random() * 0.2;
      const s = (kind === DUST ? 0.7 : kind === GRAIN ? 0.5 : 0.3) * (0.6 + Math.random() * 0.6);
      const a = Math.random() * Math.PI * 2, sc = 0.08 + Math.random() * 0.18;
      gvx[p] = vx * s + nx * lift + Math.cos(a) * sc;
      gvy[p] = vy * s - ny * lift + Math.sin(a) * sc + 0.05;
      glife[p] = kind === DUST ? 3.5 + Math.random() * 3 : kind === GRAIN ? 2.5 + Math.random() * 2 : 1.6 + Math.random() * 1.4;
    }
  }

  const intact = (c: number) => ign[c] < 0 && ero[c] <= 0.02;

  /** Set cell c burning, with the energy it can pass on and the direction it spreads in */
  function ignite(c: number, e: number, dx: number, dy: number, strength: number) {
    if (ign[c] >= 0) { if (e > energy[c]) energy[c] = e; return; }
    activeCells.add(c);
    ign[c] = time; energy[c] = e; sdx[c] = dx; sdy[c] = dy; wind0[c] = strength;
    hitAt[c] = time;
    healFrom[c] = time + AUTO_HEAL + noise[c] * 2;
    if (ero[c] < 0.5) emitted[c] = 0;
    ignitedOnce = true;
  }

  /** Ignite cells inside you under the palm's path (screen coords, y down) */
  function brush(ax: number, ay: number, bx: number, by: number, r: number, dx: number, dy: number, strength: number) {
    const body = ctx.stage.body, A = ctx.stage.aspect;
    const i0 = Math.max(0, Math.floor((Math.min(ax, bx) - r / A) * GW)), i1 = Math.min(GW - 1, Math.ceil((Math.max(ax, bx) + r / A) * GW));
    const j0 = Math.max(0, Math.floor((Math.min(ay, by) - r) * GH)), j1 = Math.min(GH - 1, Math.ceil((Math.max(ay, by) + r) * GH));
    const ex = (bx - ax) * A, ey = by - ay, ll = ex * ex + ey * ey || 1e-9;
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const c = j * GW + i;
      if (ign[c] >= 0 || ero[c] > 0.5) continue;
      const x = (i + 0.5) / GW, y = (j + 0.5) / GH;
      const px = (x - ax) * A, py = y - ay, t = Math.max(0, Math.min(1, (px * ex + py * ey) / ll));
      const d = Math.hypot(px - ex * t, py - ey * t);
      if (d > r || (1 - d / r) * 1.8 < noise[c]) continue; // ragged
      if (body.sample(x, y) < 0.3) continue;
      ignite(c, 1, dx, dy, strength);
    }
  }

  /** Re-form: every live grain spirals home; each cell heals when its grains arrive */
  function reassemble() {
    for (let c = 0; c < N; c++) {
      if (ero[c] > 0) healFrom[c] = Math.min(healFrom[c], time + 1.1 + noise[c] * 0.3);
      ign[c] = -1; energy[c] = 0;
    }
    for (let p = 0; p < hi; p++) if (gage[p] < glife[p]) { greturn[p] = 1; gage[p] = 0; glife[p] = 2.5; }
    const { stage } = ctx;
    freezeNow = true;
    for (let c = 0; c < N; c += 4) {
      if (ero[c] < 0.5) continue;
      const i = c % GW, j = (c / GW) | 0;
      const p = newGrain(Math.random() < 0.8 ? DUST : CHIP);
      const x = (i + Math.random()) / GW, y = (j + Math.random()) / GH;
      stage.toWorld(x, y, v3);
      gsx[p] = v3.x; gsy[p] = v3.y; gcell[p] = c;
      iO[p * 4] = 1 - x; iO[p * 4 + 1] = 1 - y;
      const a = Math.random() * Math.PI * 2, r = 0.55 + Math.random() * 0.35;
      gx[p] = v3.x + Math.cos(a) * stage.worldW * r; gy[p] = v3.y + Math.sin(a) * stage.worldH * r;
      const sp = 1.2 + Math.random() * 1.2; // sideways, so it comes in on a spiral
      gvx[p] = -Math.sin(a) * sp; gvy[p] = Math.cos(a) * sp;
      glife[p] = 2.5; greturn[p] = 1;
    }
  }

  function arrive(c: number) {
    if (c < 0 || ero[c] <= 0) return;
    healFrom[c] = Math.min(healFrom[c], time);
  }

  function writeErosionCell(c: number) {
    const k = c * 4;
    eroBytes[k] = ero[c] * 255;
    const h = time - hitAt[c], f = time - healedAt[c];
    eroBytes[k + 1] = h < 0.5 ? Math.exp(-h / 0.1) * 255 : 0;
    eroBytes[k + 2] = f < 0.8 ? Math.exp(-f / 0.18) * 255 : 0;
    eroBytes[k + 3] = 0;
  }

  function updateGrid(dt: number, hands: Hand[]) {
    const body = ctx.stage.body;
    let ns = 0, any = false;
    const scanCount = activeCells.length;
    for (let ci = 0; ci < scanCount; ci++) {
      const c = activeCells.indices[ci];
      if (ero[c] > 0 || ign[c] >= 0) any = true;
      if (ign[c] >= 0) {
        // Under a hand: wait until the hand has passed (the crumbling follows behind your palm)
        if (handZones.length && ero[c] < 0.05 && nearHand((c % GW + 0.5) / GW, ((c / GW | 0) + 0.5) / GH)) { ign[c] = time; continue; }
        // Burning: falls apart over CRUMBLE seconds, shedding chips first and then dust
        ero[c] = Math.min(1, ero[c] + dt / CRUMBLE);
        const k = wind0[c];
        if (emitted[c] === 0 && ero[c] > 0.08) {
          emitted[c] = 1;
          const kinds: number[] = [];
          for (let n = round(1.3); n > 0; n--) kinds.push(CHIP);
          spawn(c, kinds, sdx[c] * k, -sdy[c] * k);
        } else if (emitted[c] === 1 && ero[c] > 0.55) {
          emitted[c] = 2;
          const kinds: number[] = [];
          for (let n = round(3.2); n > 0; n--) kinds.push(DUST);
          for (let n = round(0.8); n > 0; n--) kinds.push(GRAIN);
          spawn(c, kinds, sdx[c] * k, -sdy[c] * k);
        }
        if (time - ign[c] < SPREAD_T && energy[c] > 0) spreaders[ns++] = c;
        if (ero[c] >= 1 && time - ign[c] >= SPREAD_T) ign[c] = -1; // done burning (stays crumbled)
      }
      if (ero[c] > 0 && time >= healFrom[c]) {
        if (ero[c] >= 1) healedAt[c] = time;
        ign[c] = -1;
        ero[c] = Math.max(0, ero[c] - dt * 4);
        if (ero[c] === 0) { healFrom[c] = Infinity; emitted[c] = 0; }
      }
    }
    let removed = false;
    activeCells.compact((c) => {
      const live = ero[c] > 0 || ign[c] >= 0 || time - hitAt[c] < 0.5 || time - healedAt[c] < 0.8;
      if (!live) { writeErosionCell(c); removed = true; }
      return live;
    });
    // Spread: mostly downwind, with a dwindling energy, so the band runs on across you and stops
    for (let s = 0; s < ns; s++) {
      const c = spreaders[s], i = c % GW, j = (c / GW) | 0, dx = sdx[c], dy = sdy[c];
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
        if (!di && !dj) continue;
        const ii = i + di, jj = j + dj;
        if (ii < 0 || jj < 0 || ii >= GW || jj >= GH) continue;
        const n = jj * GW + ii;
        if (!intact(n) || healFrom[n] !== Infinity) continue;
        const along = (di * dx + dj * dy) / Math.hypot(di, dj);
        const p = 42 * dt * (0.1 + 0.9 * Math.max(0, along) ** 1.5) * (0.5 + noise[n]);
        if (Math.random() > p) continue;
        if (body.sample((ii + 0.5) / GW, (jj + 0.5) / GH) < 0.3 || nearHand((ii + 0.5) / GW, (jj + 0.5) / GH)) continue;
        const e = energy[c] - (0.03 + 0.06 * noise[n]);
        if (e > 0) ignite(n, e, dx + (Math.random() - 0.5) * 0.3, dy + (Math.random() - 0.5) * 0.3, wind0[c] * 0.97);
      }
    }
    // Idle: while you stand still with no hands up, a few specks slip off your head and shoulders
    stillFor = hands.length ? 0 : stillFor + dt;
    if (body.present && stillFor > 3) {
      idleAcc += dt * 8;
      while (idleAcc >= 1) {
        idleAcc--;
        const x = body.bbox.x0 + Math.random() * (body.bbox.x1 - body.bbox.x0);
        const top = body.topAt(x);
        if (top === null) continue;
        const i = Math.min(GW - 1, Math.floor(x * GW)), j = Math.min(GH - 1, Math.floor((top + 0.012) * GH)), c = j * GW + i;
        if (!intact(c)) continue;
        ignite(c, 0, 1, 0, 0.6);
        healFrom[c] = time + 2.5 + Math.random() * 2;
      }
    }
    // Nothing crumbled and no flash still fading: the texture is already all zeros
    if (any) lastActive = time;
    if (time - lastActive > 1) return;
    for (let ci = 0; ci < activeCells.length; ci++) writeErosionCell(activeCells.indices[ci]);
    if (activeCells.length || removed) eroTex.needsUpdate = true;
  }

  function updateHands(hands: Hand[], dt: number) {
    const { stage } = ctx, body = stage.body;
    const live = new Set<string>();
    for (const h of hands) {
      live.add(h.id);
      const g = h.gesture, was = lastGesture.get(h.id);
      lastGesture.set(h.id, g);
      if (g === 'fist' && was && was !== 'fist') { reassemble(); continue; }
      // Palm speed over the last few results (single steps are noisy at 10-30 detections a second)
      const H = hist.get(h.id) ?? [];
      const prev = H.length ? H[H.length - 1] : null;
      if (!prev || prev.x !== h.palm.x || prev.y !== h.palm.y) H.push({ x: h.palm.x, y: h.palm.y, t: time });
      while (H.length > 4 || (H.length > 1 && time - H[0].t > 0.25)) H.shift();
      hist.set(h.id, H);
      let vx = 0, vy = 0;
      if (H.length > 1) { const a = H[0], b = H[H.length - 1], T = Math.max(1e-3, b.t - a.t); vx = (b.x - a.x) / T; vy = (b.y - a.y) / T; }
      const sp = Math.hypot(vx * stage.aspect, vy); // screen heights per second
      const open = h.openness > 0.45;
      if (open && sp > 0.22 && prev) {
        const ux = (vx * stage.aspect) / sp, uy = vy / sp; // sweep direction (screen, aspect-corrected)
        brush(prev.x, prev.y, h.palm.x, h.palm.y, BRUSH_R, ux, uy, 1.4 + Math.min(1.5, sp) * 2);
        wantBX = ux * 0.6; wantBY = -uy * 0.6 + 0.05;
      }
      // Touch: an open palm held over yourself starts it too
      let hold = holds.get(h.id);
      if (!hold) { hold = new Hold(350); holds.set(h.id, hold); }
      const over = h.openness > 0.6 && sp < 0.3 && body.sample(h.palm.x, h.palm.y) > 0.5;
      if (hold.update(over, time)) {
        const away = h.palm.x >= body.centroid.x ? 1 : -1;
        brush(h.palm.x, h.palm.y, h.palm.x, h.palm.y, 0.06, away, -0.2, 1.4);
        wantBX = away * 0.5;
      }
    }
    for (const k of [...hist.keys()]) if (!live.has(k)) { hist.delete(k); lastGesture.delete(k); holds.delete(k); }
    breezeX += (wantBX - breezeX) * Math.min(1, dt * 0.8);
    breezeY += (wantBY - breezeY) * Math.min(1, dt * 0.8);
  }

  /** Air: divergence-free curl noise (the curl of a 2-octave stream function), plus the breeze */
  const w = [0, 0];
  function wind(x: number, y: number, t: number) {
    const a1 = 0.9 * x + 0.35 * t, b1 = 1.1 * y - 0.27 * t, a2 = 2.3 * x - 0.6 * t + 1.3, b2 = 2.0 * y + 0.45 * t;
    const A = 0.9, B = 0.4;
    const dpdy = -A * 1.1 * Math.sin(a1) * Math.sin(b1) - B * 2.0 * Math.sin(a2) * Math.sin(b2);
    const dpdx = A * 0.9 * Math.cos(a1) * Math.cos(b1) + B * 2.3 * Math.cos(a2) * Math.cos(b2);
    w[0] = dpdy + breezeX; w[1] = -dpdx + breezeY;
  }

  function updateGrains(dt: number) {
    alive = 0;
    const t = time;
    for (let p = 0; p < hi; p++) {
      const o = p * 4;
      if (gage[p] >= glife[p]) { iV[o + 3] = 0; continue; }
      gage[p] += dt;
      alive++;
      const kind = gkind[p];
      let ax: number, ay: number;
      if (greturn[p]) {
        const dx = gsx[p] - gx[p], dy = gsy[p] - gy[p], d = Math.hypot(dx, dy);
        const k = 16 + gage[p] * 30, c = 2 * Math.sqrt(k) * 0.75, swirl = 6 * Math.exp(-gage[p] * 2.5);
        ax = dx * k - gvx[p] * c - dy * swirl;
        ay = dy * k - gvy[p] * c + dx * swirl;
        if (d < 0.035 && gage[p] > 0.25) { arrive(gcell[p]); glife[p] = 0; iV[o + 3] = 0; continue; }
      } else {
        // Carried by the air: dust follows it closely and barely falls, chips lag and drop a little
        wind(gx[p], gy[p], t);
        const drag = kind === DUST ? 1.6 : kind === GRAIN ? 1.0 : 0.7;
        const grav = kind === DUST ? 0.02 : kind === GRAIN ? 0.25 : 0.35;
        ax = (w[0] - gvx[p]) * drag;
        ay = (w[1] - gvy[p]) * drag - grav;
      }
      gvx[p] += ax * dt; gvy[p] += ay * dt;
      gx[p] += gvx[p] * dt; gy[p] += gvy[p] * dt;
      gang[p] += gspin[p] * dt;
      const left = glife[p] - gage[p], u = gage[p] / glife[p];
      iP[o] = gx[p]; iP[o + 1] = gy[p]; iP[o + 2] = gang[p]; iP[o + 3] = kind;
      iV[o] = gvx[p]; iV[o + 1] = gvy[p];
      // Chips wear down into dust as they travel; everything thins out at the end
      const wear = kind === CHIP ? Math.max(0.3, 1 - gage[p] / 1.3) : 1 - 0.4 * u;
      iV[o + 2] = gsize[p] * (greturn[p] ? 0.7 + 0.3 * Math.min(1, gage[p] * 3) : wear);
      iV[o + 3] = (greturn[p] ? Math.min(1, gage[p] * 3) : Math.min(1, left / 1.2, gage[p] * 12)) * (kind === DUST ? 0.85 : 1);
    }
    // Upload only the slots in use; when everything has settled, start filling from slot 0 again
    grainGeo.instanceCount = hi;
    const up = (a: THREE.BufferAttribute) => { a.clearUpdateRanges(); a.addUpdateRange(0, hi * 4); a.needsUpdate = true; };
    up(grainGeo.attributes.iP as THREE.BufferAttribute);
    up(grainGeo.attributes.iV as THREE.BufferAttribute);
    if (dirtyO) { up(grainGeo.attributes.iO as THREE.BufferAttribute); dirtyO = false; }
    if (alive === 0) { hi = 0; gnext = 0; }
  }

  /** How much of the room has been seen without you in front of it */
  function updateCoverage(learning: boolean) {
    if (!learning) return;
    const body = ctx.stage.body;
    let n = 0;
    for (let j = 0; j < CGH; j++) for (let i = 0; i < CGW; i++) {
      const k = j * CGW + i;
      if (!seen[k] && body.sample((i + 0.5) / CGW, (j + 0.5) / CGH) < 0.15) seen[k] = 1;
      n += seen[k];
    }
    coverage = n / (CGW * CGH);
  }

  function drawPrompt() {
    if (promptOff || coverage > 0.9 || sinceInit < 1.5 || sinceInit > 25) return;
    if (ignitedOnce && coverage > 0.6) return;
    const g = ctx.hud, W = ctx.stage.width, H = ctx.stage.height;
    const cx = W / 2, cy = H * 0.16, r = 15;
    g.save();
    g.font = '500 15px Inter, "Segoe UI", system-ui, sans-serif';
    const text = 'Step out of the frame for 2 seconds so I can see the room behind you';
    const sub = 'S to skip';
    const tw = Math.max(g.measureText(text).width, 120);
    const bw = tw + 76, bh = 58;
    g.fillStyle = 'rgba(12,14,18,0.62)';
    g.beginPath(); g.roundRect(cx - bw / 2, cy - bh / 2, bw, bh, 14); g.fill();
    // Progress ring: how much of the room is known
    const rx = cx - bw / 2 + 30;
    g.lineWidth = 3;
    g.strokeStyle = 'rgba(243,236,214,0.2)';
    g.beginPath(); g.arc(rx, cy, r, 0, Math.PI * 2); g.stroke();
    g.strokeStyle = 'rgba(243,236,214,0.9)';
    g.beginPath(); g.arc(rx, cy, r, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.min(1, coverage / 0.9)); g.stroke();
    g.fillStyle = 'rgba(243,236,214,0.92)';
    g.textBaseline = 'middle';
    g.fillText(text, rx + 26, cy - 8);
    g.font = '400 12px Inter, "Segoe UI", system-ui, sans-serif';
    g.fillStyle = 'rgba(243,236,214,0.55)';
    g.fillText(sub, rx + 26, cy + 12);
    g.restore();
  }

  return {
    title: 'Sand',
    needsBody: true,
    guide: [
      ['Step out of the frame for 2 s', 'it learns the room behind you'],
      ['Sweep (or hold) an open palm over yourself', 'you turn to dust and blow away'],
      ['Make a fist', 'the dust flies back and you re-form'],
      ['Stand still', 'a few specks slip away'],
    ],
    get debug() {
      let eroded = 0, burning = 0;
      for (let c = 0; c < N; c++) { if (ero[c] > 0.5) eroded++; if (ign[c] >= 0) burning++; }
      let nextHeal = Infinity;
      for (let c = 0; c < N; c++) if (ero[c] > 0) nextHeal = Math.min(nextHeal, healFrom[c] - time);
      return { grains: alive, eroded, burning, coverage: +coverage.toFixed(2), quality, nextHeal: +nextHeal.toFixed(2), time: +time.toFixed(2) };
    },
    /** Forget the learned room (testing: after swapping the video source) */
    resetPlate() {
      const r = ctx.stage.renderer;
      r.setClearColor(0x000000, 0);
      for (const rt of plates) { r.setRenderTarget(rt); r.clear(); }
      r.setRenderTarget(null);
      r.setClearColor(0x000000, 1);
      maskFor = 0; sinceInit = 0; seen.fill(0); coverage = 0;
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
      c.stage.bloom.strength = 0.2;
      c.stage.bloom.threshold = 1.15;
      c.setHint('Sweep or hold an open palm over yourself to turn to dust · make a fist to come back');

      eroTex = new THREE.DataTexture(eroBytes, GW, GH, THREE.RGBAFormat, THREE.UnsignedByteType);
      eroTex.minFilter = eroTex.magFilter = THREE.LinearFilter;
      eroTex.needsUpdate = true;

      plates = [0, 1].map(() => new THREE.WebGLRenderTarget(PW, PH, {
        type: THREE.HalfFloatType, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter,
        generateMipmaps: true, depthBuffer: false,
      }));
      breakRT = new THREE.WebGLRenderTarget(PW, PH, { depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, type: THREE.HalfFloatType });
      plateMat = new THREE.ShaderMaterial({
        vertexShader: quadVert, fragmentShader: plateFrag, depthTest: false, depthWrite: false,
        uniforms: { uPrev: { value: null }, uVideo: { value: c.stage.videoTex }, uBody: c.stage.body.uniform, uRate: { value: 0.1 }, uHands: handsU, uAspectX: { value: c.stage.aspect } },
      });
      const pq = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), plateMat);
      pq.frustumCulled = false;
      plateScene.add(pq);
      copyMat = new THREE.ShaderMaterial({ vertexShader: quadVert, fragmentShader: copyFrag, depthTest: false, depthWrite: false, uniforms: { uSrc: { value: c.stage.videoTex } } });
      const cq = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), copyMat);
      cq.frustumCulled = false;
      copyScene.add(cq);
      const r = c.stage.renderer;
      for (const rt of plates) { r.setRenderTarget(rt); r.setClearColor(0x000000, 0); r.clear(); }
      r.setRenderTarget(breakRT); r.render(copyScene, plateCam);
      r.setRenderTarget(null);
      r.setClearColor(0x000000, 1);

      // The "room behind you" layer, mirrored and placed exactly like the background
      layerMat = new THREE.ShaderMaterial({
        vertexShader: layerVert, fragmentShader: layerFrag, transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide,
        uniforms: {
          uPlate: { value: plates[0].texture }, uVideo: { value: c.stage.videoTex }, uBody: c.stage.body.uniform,
          uErosion: { value: eroTex }, uDim: c.stage.bgMat.uniforms.uDim, uTime: { value: 0 }, uHands: handsU,
          uGrid: { value: new THREE.Vector2(GW, GH) }, uAspect: { value: new THREE.Vector2(c.stage.aspect, 1) },
        },
      });
      const layer = new THREE.Mesh(c.stage.bg.geometry, layerMat);
      layer.scale.copy(c.stage.bg.scale);
      layer.position.copy(c.stage.bg.position);
      layer.renderOrder = 1;
      layer.frustumCulled = false;
      scene.add(layer);

      iP = new Float32Array(MAX_GRAINS * 4); iV = new Float32Array(MAX_GRAINS * 4); iO = new Float32Array(MAX_GRAINS * 4);
      grainGeo = new THREE.InstancedBufferGeometry();
      grainGeo.setAttribute('corner', new THREE.BufferAttribute(new Float32Array([-1, -1, 1, -1, 1, 1, -1, 1]), 2));
      grainGeo.setIndex([0, 1, 2, 0, 2, 3]);
      grainGeo.setAttribute('iP', new THREE.InstancedBufferAttribute(iP, 4).setUsage(THREE.DynamicDrawUsage));
      grainGeo.setAttribute('iV', new THREE.InstancedBufferAttribute(iV, 4).setUsage(THREE.DynamicDrawUsage));
      grainGeo.setAttribute('iO', new THREE.InstancedBufferAttribute(iO, 4).setUsage(THREE.DynamicDrawUsage));
      grainGeo.instanceCount = 0;
      grainMat = new THREE.ShaderMaterial({
        vertexShader: grainVert, fragmentShader: grainFrag, transparent: true, depthTest: false, depthWrite: false,
        uniforms: {
          uPx: { value: 0.01 }, uShutter: { value: 1 / 30 }, uPxUV: { value: 1 / 720 }, uAspect: { value: c.stage.aspect },
          uBreak: { value: breakRT.texture }, uGrade: { value: 1 },
        },
      });
      const grains = new THREE.Mesh(grainGeo, grainMat);
      grains.frustumCulled = false;
      grains.renderOrder = 2;
      scene.add(grains);
      // Grain sizes are given in CSS pixels
      const px = () => {
        grainMat.uniforms.uPx.value = c.stage.worldH / Math.max(1, c.stage.height);
        grainMat.uniforms.uPxUV.value = 1 / Math.max(1, c.stage.height);
      };
      px();
      c.stage.onResize(px);
    },

    onKey(e) {
      if (e.key === ' ') reassemble();
      else if (e.key === 's' || e.key === 'S') promptOff = true;
    },

    update(f: Frame) {
      time = f.t;
      const dt = Math.min(f.dt, 0.05);
      const hands = f.hands.slice(0, 2);
      handZones.length = 0;
      handsU.value.forEach((v, k) => {
        const h = hands[k];
        if (!h) { v.set(0, 0, 0, 0); return; }
        // Palm centre, reaching past the fingertips
        let r = 0;
        for (const q of h.lm) r = Math.max(r, Math.hypot((q.x - h.palm.x) * ctx.stage.aspect, q.y - h.palm.y));
        r = r * 1.15 + 0.02;
        v.set(h.palm.x, h.palm.y, r, 1);
        handZones.push({ x: h.palm.x, y: h.palm.y, r });
      });
      // Adaptive: fewer particles if the frame rate sags
      slowFor = f.fps < 45 ? slowFor + dt : 0;
      if (slowFor > 2 && quality > 0.4) { quality = Math.max(0.4, quality * 0.75); slowFor = 0; }
      updateHands(hands, dt);
      updateGrid(dt, hands);
      updateGrains(dt);

      const r = ctx.stage.renderer;
      // Freeze the picture the particles show (only when something just broke off, so pieces keep their look)
      if (freezeNow) { r.setRenderTarget(breakRT); r.render(copyScene, plateCam); freezeNow = false; }
      grainMat.uniforms.uGrade.value = (ctx.stage.bgMat.uniforms.uDim.value as number) * 1.15;

      // Learn the room: blend this frame into the plate wherever you are not, once the mask has settled
      const [src, dst] = plates;
      plateMat.uniforms.uPrev.value = src.texture;
      maskFor = ctx.stage.body.present ? maskFor + dt : 0;
      sinceInit += dt;
      const learning = maskFor > 0.5 || sinceInit > 4;
      plateMat.uniforms.uRate.value = learning ? 1 - Math.exp(-dt * 5) : 0;
      r.setRenderTarget(dst);
      r.render(plateScene, plateCam);
      r.setRenderTarget(null);
      plates = [dst, src];
      layerMat.uniforms.uPlate.value = dst.texture;
      updateCoverage(learning);
      drawPrompt();
    },

    dispose() {
      plates.forEach((p) => p.dispose());
      breakRT.dispose();
      plateMat.dispose(); layerMat.dispose(); copyMat.dispose(); grainGeo.dispose(); grainMat.dispose(); eroTex.dispose();
    },
  } as Demo & { plateAt(u: number, v: number, lod: number): number[]; resetPlate(): void };
}

import * as THREE from 'three';
import type { Frame, Hand } from '../core/gestures';
import { CLARITY_GLSL } from '../core/stage';
import type { Demo, DemoCtx } from './types';

/**
 * Ink: a real-time fluid (stable fluids: advection, vorticity confinement, pressure projection) on the GPU.
 * Fingertips drag coloured ink through it, a pushing palm stirs it, a pinch drops a blob of ink and your
 * body stirs the fluid as you move. Three looks: ink in water (subtractive), smoke, and light.
 *
 * Velocities are in grid cells per second; the velocity grid has square cells (height = width / aspect).
 * All sim textures use uv with v = 1 at the top of the screen, x as displayed (mirrored like the video).
 */

const SIM_W = 256;
const DYE_W = 640;
const MAX_SPLAT = 12;
const JACOBI = 20;

/**
 * What the dye texture stores depends on the look: rgb = a per-unit-density "pigment" vector times the
 * density, a = the density itself (it drives buoyancy and shading).
 * - Ink: rgb is ABSORBANCE per channel (how strongly the ink absorbs red, green, blue). Light through the
 *   water is attenuated by exp(-absorbance) (Beer–Lambert), so inks mix like real pigments: indigo over
 *   gamboge gives a deep green, everything dense goes towards black, thin wisps keep a vivid hue.
 * - Smoke: rgb is the smoke's tint (albedo) times density.
 * - Light: rgb is the emission hue times density.
 * buoy: vertical force per unit density (cells / s² ; negative = ink is heavier than water and sinks).
 */
const MODES = [
  {
    name: 'Ink', dissipation: 0.04, buoy: -30,
    // indigo, carmine, viridian, gamboge (absorbance R, G, B)
    palette: [[1.0, 0.55, 0.1], [0.07, 0.9, 0.62], [0.95, 0.22, 0.42], [0.04, 0.2, 1.0]],
  },
  {
    name: 'Smoke', dissipation: 0.22, buoy: 22,
    palette: [[0.92, 0.9, 0.88], [0.8, 0.84, 0.92], [0.95, 0.88, 0.8], [0.86, 0.88, 0.86]],
  },
  {
    name: 'Light', dissipation: 0.4, buoy: 10,
    palette: [[0.1, 0.55, 1.0], [1.0, 0.18, 0.55], [0.25, 1.0, 0.6], [1.0, 0.55, 0.1]],
  },
];

const baseVert = /* glsl */ `
uniform vec2 uTexel;
varying vec2 vUv, vL, vR, vT, vB;
void main(){
  vUv = uv;
  vL = uv - vec2(uTexel.x, 0.0); vR = uv + vec2(uTexel.x, 0.0);
  vT = uv + vec2(0.0, uTexel.y); vB = uv - vec2(0.0, uTexel.y);
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;
const head = /* glsl */ `varying vec2 vUv, vL, vR, vT, vB;\n`;
const NOISE_GLSL = /* glsl */ `
float hash12(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float vnoise(vec2 p){
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1, 0)), f.x), mix(hash12(i + vec2(0, 1)), hash12(i + vec2(1, 1)), f.x), f.y);
}`;

const clearFrag = head + `void main(){ gl_FragColor = vec4(0.0); }`;

const curlFrag = head + /* glsl */ `
uniform sampler2D uVel;
void main(){
  float L = texture2D(uVel, vL).y, R = texture2D(uVel, vR).y, T = texture2D(uVel, vT).x, B = texture2D(uVel, vB).x;
  gl_FragColor = vec4(0.5 * (R - L - T + B), 0.0, 0.0, 1.0);
}`;

// Vorticity confinement puts back the small swirls that numerical diffusion smooths away.
// Also: a slow ambient current when the scene is idle, and the push from the body's motion.
const vortFrag = head + /* glsl */ `
uniform sampler2D uVel, uCurl, uBody, uDye;
uniform float uDt, uCurlK, uIdle, uTime, uBodyK, uBuoy;
uniform vec2 uBodyTexel;
void main(){
  float L = texture2D(uCurl, vL).x, R = texture2D(uCurl, vR).x, T = texture2D(uCurl, vT).x, B = texture2D(uCurl, vB).x, C = texture2D(uCurl, vUv).x;
  vec2 f = 0.5 * vec2(abs(T) - abs(B), abs(R) - abs(L));
  f /= length(f) + 1e-4;
  f *= uCurlK * C;
  f.y = -f.y;
  vec2 v = texture2D(uVel, vUv).xy + f * uDt;
  // Buoyancy: ink is a little heavier than water and sinks (smoke and light rise). Because the force is
  // uneven, falling ink develops hanging plumes with mushroom tips by itself (Rayleigh–Taylor fingering).
  v.y += uBuoy * min(texture2D(uDye, vUv).a, 3.0) * uDt;
  // Idle current: a slow, large-scale meander
  vec2 q = vUv * vec2(3.0, 2.0);
  v += uIdle * uDt * vec2(sin(q.y * 2.1 + uTime * 0.3) + 0.5 * sin(q.y * 4.3 - uTime * 0.21), cos(q.x * 1.7 - uTime * 0.25)) * 14.0;
  // Body: where the silhouette is moving, push outwards along the mask gradient
  vec2 bu = vec2(1.0 - vUv.x, vUv.y);
  vec2 b = texture2D(uBody, bu).rg;
  if (b.g > 0.01) {
    float mx = texture2D(uBody, bu + vec2(uBodyTexel.x, 0.0)).r - texture2D(uBody, bu - vec2(uBodyTexel.x, 0.0)).r;
    float my = texture2D(uBody, bu + vec2(0.0, uBodyTexel.y)).r - texture2D(uBody, bu - vec2(0.0, uBodyTexel.y)).r;
    // The body texture is mirrored in x, so the screen-space gradient is (-mx, my); push along its negative (outwards)
    v += vec2(mx, -my) * b.g * uBodyK * uDt;
  }
  gl_FragColor = vec4(v, 0.0, 1.0);
}`;

const divFrag = head + /* glsl */ `
uniform sampler2D uVel;
void main(){
  vec2 C = texture2D(uVel, vUv).xy;
  float L = texture2D(uVel, vL).x, R = texture2D(uVel, vR).x, T = texture2D(uVel, vT).y, B = texture2D(uVel, vB).y;
  // Closed box: reflect the normal component at the walls
  if (vL.x < 0.0) L = -C.x; if (vR.x > 1.0) R = -C.x; if (vT.y > 1.0) T = -C.y; if (vB.y < 0.0) B = -C.y;
  gl_FragColor = vec4(0.5 * (R - L + T - B), 0.0, 0.0, 1.0);
}`;

const pressFrag = head + /* glsl */ `
uniform sampler2D uP, uDiv;
void main(){
  float L = texture2D(uP, vL).x, R = texture2D(uP, vR).x, T = texture2D(uP, vT).x, B = texture2D(uP, vB).x;
  gl_FragColor = vec4((L + R + B + T - texture2D(uDiv, vUv).x) * 0.25, 0.0, 0.0, 1.0);
}`;

const gradFrag = head + /* glsl */ `
uniform sampler2D uP, uVel;
void main(){
  float L = texture2D(uP, vL).x, R = texture2D(uP, vR).x, T = texture2D(uP, vT).x, B = texture2D(uP, vB).x;
  gl_FragColor = vec4(texture2D(uVel, vUv).xy - vec2(R - L, T - B), 0.0, 1.0);
}`;

// Semi-Lagrangian advection: look back along the velocity and take what was there
const advFrag = head + /* glsl */ `
uniform sampler2D uVel, uSrc;
uniform vec2 uVelTexel;
uniform float uDt, uDiss;
void main(){
  vec2 coord = vUv - uDt * texture2D(uVel, vUv).xy * uVelTexel;
  gl_FragColor = texture2D(uSrc, coord) / (1.0 + uDiss * uDt);
}`;

// MacCormack correction for the dye: phi = fwd + (phi0 - back) / 2, where back is fwd advected backwards.
// This cancels most of the blur of plain semi-Lagrangian advection, so thin filaments stay crisp.
// Clamped to the values around the departure point, so it can't overshoot (no ringing, no negative ink).
const maccFrag = head + /* glsl */ `
uniform sampler2D uVel, uSrc, uFwd, uBack;
uniform vec2 uVelTexel, uSrcTexel;
uniform float uDt, uDiss;
void main(){
  vec2 coord = vUv - uDt * texture2D(uVel, vUv).xy * uVelTexel;
  vec2 st = coord / uSrcTexel - 0.5, i = floor(st);
  vec4 a = texture2D(uSrc, (i + vec2(0.5, 0.5)) * uSrcTexel), b = texture2D(uSrc, (i + vec2(1.5, 0.5)) * uSrcTexel);
  vec4 c = texture2D(uSrc, (i + vec2(0.5, 1.5)) * uSrcTexel), d = texture2D(uSrc, (i + vec2(1.5, 1.5)) * uSrcTexel);
  vec4 mn = min(min(a, b), min(c, d)), mx = max(max(a, b), max(c, d));
  vec4 phi = texture2D(uFwd, vUv) + 0.5 * (texture2D(uSrc, vUv) - texture2D(uBack, vUv));
  gl_FragColor = clamp(phi, mn, mx) / (1.0 + uDiss * uDt);
}`;

// Splats along line segments: velocity (mode 0) or dye (mode 1).
// uA = segment (ax, ay, bx, by) in uv; uK = (vx, vy, radius, unused); uC = (r, g, b, amount)
const splatFrag = head + /* glsl */ `
uniform sampler2D uSrc;
uniform vec4 uA[${MAX_SPLAT}], uK[${MAX_SPLAT}], uC[${MAX_SPLAT}];
uniform int uN, uMode;
uniform float uAspect, uTime;
${NOISE_GLSL}
void main(){
  vec4 s = texture2D(uSrc, vUv);
  vec2 p = vUv * vec2(uAspect, 1.0);
  for (int i = 0; i < ${MAX_SPLAT}; i++) {
    if (i >= uN) break;
    vec2 a = uA[i].xy * vec2(uAspect, 1.0), b = uA[i].zw * vec2(uAspect, 1.0);
    vec2 ab = b - a;
    float t = clamp(dot(p - a, ab) / max(dot(ab, ab), 1e-8), 0.0, 1.0);
    vec2 d = p - (a + ab * t);
    float r = uK[i].z;
    float g = exp(-dot(d, d) / (r * r));
    if (uMode == 0) {
      s.xy += uK[i].xy * g;
    } else {
      // Ink is born with texture: uneven along and across the stroke, so the eddies have something to pull apart
      float n = vnoise(p * 55.0 + vec2(uTime * 3.0, float(i) * 7.0)) * 0.65 + vnoise(p * 140.0 - uTime) * 0.35;
      s += vec4(uC[i].rgb, 1.0) * uC[i].a * g * (0.55 + 0.9 * n);
    }
  }
  gl_FragColor = s;
}`;

const viewVert = /* glsl */ `varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;
const viewFrag = /* glsl */ `
uniform sampler2D uDye, uVel, uVideo;
uniform vec2 uVelTexel, uDyeTexel;
uniform int uMode;
varying vec2 vUv;
${CLARITY_GLSL}
vec3 vid(vec2 uv){ return texture2D(uVideo, vec2(1.0 - uv.x, clamp(uv.y, 0.0, 1.0))).rgb; }
const vec2 KEY = vec2(-0.55, 0.83); // key light from the upper left (screen space, y up)
void main(){
  vec4 d = texture2D(uDye, vUv);
  // Density gradient: a pseudo-normal for the ink "surface" (in dye texels)
  float dl = texture2D(uDye, vUv - vec2(uDyeTexel.x, 0.0)).a, dr = texture2D(uDye, vUv + vec2(uDyeTexel.x, 0.0)).a;
  float db = texture2D(uDye, vUv - vec2(0.0, uDyeTexel.y)).a, dt = texture2D(uDye, vUv + vec2(0.0, uDyeTexel.y)).a;
  vec2 g = vec2(dr - dl, dt - db) * 0.5;
  vec2 v = texture2D(uVel, vUv).xy * uVelTexel;
  float amt = d.a;
  vec3 col;
  if (uMode == 0) {
    // Ink in a glass of water. Dense ink bends the light a little (refraction by the density gradient),
    // the moving water a little more.
    vec2 off = -v * 0.02 - g * 0.006;
    vec3 bg = clarity(vid(vUv + off));
    bg = mix(bg, bg * vec3(0.95, 0.99, 1.02), 0.6); // the faint cool cast of water
    // Beer–Lambert: per-channel transmittance through the ink. Absorbances add where inks overlap.
    vec3 T = exp(-d.rgb * 1.55);
    // Filament edges look outlined: where density changes fast the light path through the ink is longer
    float edge = length(g);
    T *= exp(-edge * vec3(0.9, 0.8, 0.7) * 0.8);
    col = bg * T;
    // A faint wet sheen on the dense parts, lit by the key light
    vec3 n = normalize(vec3(-g * 6.0, 1.0));
    float spec = pow(max(dot(reflect(-normalize(vec3(KEY, 1.2)), n), vec3(0.0, 0.0, 1.0)), 0.0), 24.0);
    col += spec * smoothstep(0.3, 1.5, amt) * 0.06;
  } else if (uMode == 1) {
    // Smoke: occludes the scene, and is lit from one side. March a few steps towards the key light to see
    // how much smoke shadows this point: the lit side goes warm and bright, the far side cool and dim.
    vec3 bg = clarity(vid(vUv - v * 0.01)) * 0.78;
    float shadow = 0.0;
    for (int k = 1; k <= 4; k++) shadow += texture2D(uDye, vUv + KEY * uDyeTexel * float(k) * 4.0).a;
    float lit = exp(-shadow * 0.22);
    vec3 tint = amt > 1e-4 ? d.rgb / amt : vec3(0.9);
    // Smoke is mostly lit by the room (ambient), with a gentle warm key; its self-shadow is soft and cool
    vec3 smoke = tint * (vec3(0.5, 0.53, 0.58) + lit * vec3(0.5, 0.46, 0.4));
    float k = 1.0 - exp(-amt * 1.1);
    col = mix(bg, smoke, k * 0.85);
  } else {
    // Light: thin trails glow a deep saturated hue, denser ones brighten, only the cores go white-hot
    vec3 bg = clarity(vid(vUv)) * 0.3;
    vec3 hue = amt > 1e-4 ? d.rgb / amt : vec3(0.0);
    hue = pow(hue, vec3(1.6)); // deepen: thin light is a saturated colour, not a pastel
    // HDR emission: bright enough to bloom, so it reads as light rather than paint
    vec3 e = hue * (1.0 - exp(-amt * 1.4)) * 2.1;
    e = mix(e, vec3(1.0, 0.97, 0.92) * 2.6, smoothstep(1.4, 4.0, amt) * 0.5);
    col = bg * (1.0 + hue * (1.0 - exp(-amt)) * 0.4) + e; // the glow also lights up the scene behind it
  }
  gl_FragColor = vec4(col, 1.0);
}`;

/** A pair of render targets swapped after every write. */
class Double {
  read: THREE.WebGLRenderTarget;
  write: THREE.WebGLRenderTarget;
  constructor(w: number, h: number) {
    const o = { type: THREE.HalfFloatType, format: THREE.RGBAFormat, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false, wrapS: THREE.ClampToEdgeWrapping, wrapT: THREE.ClampToEdgeWrapping };
    this.read = new THREE.WebGLRenderTarget(w, h, o);
    this.write = new THREE.WebGLRenderTarget(w, h, o);
  }
  swap() { [this.read, this.write] = [this.write, this.read]; }
  dispose() { this.read.dispose(); this.write.dispose(); }
}

interface Splat { a: [number, number, number, number]; k: [number, number, number, number]; c: [number, number, number, number] }

export function ink(): Demo {
  let ctx!: DemoCtx;
  let mode = 0;
  const simScene = new THREE.Scene(), viewScene = new THREE.Scene();
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
  quad.frustumCulled = false;
  simScene.add(quad);
  let vel!: Double, dye!: Double, press!: Double, div!: THREE.WebGLRenderTarget, curl!: THREE.WebGLRenderTarget;
  let fwd!: THREE.WebGLRenderTarget, back!: THREE.WebGLRenderTarget;
  const mats: Record<string, THREE.ShaderMaterial> = {};
  let viewMat!: THREE.ShaderMaterial;
  let simH = 144, dyeH = 360, aspect = 16 / 9;
  const dyeTexel = new THREE.Vector2();
  // Fingertips / palms from the previous frame (uv, v up)
  const prev = new Map<string, { x: number; y: number }>();
  const pinching = new Map<string, boolean>();
  const strokes = new Map<string, number>();
  let wasDrawing = new Set<string>();
  let lastHands = 0;
  let time = 0;

  const mk = (frag: string, uniforms: Record<string, THREE.IUniform>, texel: THREE.Vector2) =>
    new THREE.ShaderMaterial({ vertexShader: baseVert, fragmentShader: frag, depthTest: false, depthWrite: false, uniforms: { uTexel: { value: texel }, ...uniforms } });

  function pass(mat: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget) {
    const r = ctx.stage.renderer;
    quad.material = mat;
    r.setRenderTarget(target);
    r.render(simScene, cam);
  }

  function clearAll() {
    for (const t of [vel.read, vel.write, dye.read, dye.write, press.read, press.write, div, curl, fwd, back]) pass(mats.clear, t);
    ctx.stage.renderer.setRenderTarget(null);
  }

  /** Turn hands into velocity / dye splats for this frame */
  function collect(hands: Hand[], dt: number): Splat[] {
    const out: Splat[] = [], drops: Splat[] = [];
    const drawing = new Set<string>();
    const seen = new Set<string>();
    const pal = MODES[mode].palette;
    hands.forEach((h, hi) => {
      // Pure pigments, never blends of two (blended spectra go muddy): each hand has its own pair of inks
      // (indigo / viridian, carmine / gamboge) and switches to the other one with every new stroke
      const col = pal[(hi + 2 * (strokes.get(h.id) ?? 0)) % pal.length];
      // Fingertips: index always, middle only when it is extended too
      const tips: [string, number][] = [[h.id + ':8', 8]];
      if (h.fingers[1] && h.gesture !== 'open') tips.push([h.id + ':12', 12]);
      for (const [key, k] of tips) {
        seen.add(key);
        const p = { x: h.lm[k].x, y: 1 - h.lm[k].y };
        const q = prev.get(key);
        prev.set(key, p);
        if (!q || h.gesture === 'open' || h.gesture === 'fist') continue;
        if (k === 8) drawing.add(h.id);
        const dx = p.x - q.x, dy = p.y - q.y, sp = Math.hypot(dx * aspect, dy) / Math.max(dt, 1e-3);
        if (sp < 0.03) continue;
        const amount = (0.1 + Math.min(0.28, sp * 0.22)) * Math.min(2, dt * 60);
        out.push({ a: [q.x, q.y, p.x, p.y], k: [(dx / dt) * SIM_W * 0.5, (dy / dt) * simH * 0.5, 0.014, 0], c: [col[0], col[1], col[2], amount] });
      }
      // Pushing palm: a broad stir, almost no ink
      const pk = h.id + ':p';
      seen.add(pk);
      const pp = { x: h.palm.x, y: 1 - h.palm.y };
      const pq = prev.get(pk);
      prev.set(pk, pp);
      if (pq && h.openness > 0.7) {
        const dx = pp.x - pq.x, dy = pp.y - pq.y, sp = Math.hypot(dx * aspect, dy) / Math.max(dt, 1e-3);
        if (sp > 0.5) out.push({ a: [pq.x, pq.y, pp.x, pp.y], k: [(dx / dt) * SIM_W, (dy / dt) * simH, 0.075, 0], c: [col[0], col[1], col[2], 0.03] });
      }
      // Pinch: a drop of ink
      const was = pinching.get(h.id) ?? false;
      pinching.set(h.id, h.pinching);
      if (h.pinching && !was) {
        const x = h.pinchPt.x, y = 1 - h.pinchPt.y;
        const c2 = pal[(hi + 1 + 2 * (strokes.get(h.id) ?? 0)) % pal.length];
        // A drop sinks and rolls up into a mushroom (a vortex pair). An outward push would do nothing:
        // the pressure projection removes any divergence. Two slightly unequal jets break the symmetry.
        const j = 0.3 + Math.random() * 0.4;
        drops.push({ a: [x - 0.012, y, x - 0.012, y - 0.03], k: [0, -300 * (0.7 + j), 0.026, 0], c: [c2[0], c2[1], c2[2], 0] });
        drops.push({ a: [x + 0.012, y, x + 0.012, y - 0.03], k: [0, -300 * (1.7 - j), 0.026, 0], c: [c2[0], c2[1], c2[2], 0] });
        drops.push({ a: [x, y, x, y], k: [0, 0, 0.03, 0], c: [c2[0], c2[1], c2[2], 2.4] });
      }
    });
    // A hand that stopped drawing will start its next stroke with its other ink
    for (const id of wasDrawing) if (!drawing.has(id)) strokes.set(id, (strokes.get(id) ?? 0) + 1);
    wasDrawing = drawing;
    for (const k of [...prev.keys()]) if (!seen.has(k)) prev.delete(k);
    for (const k of [...pinching.keys()]) if (!hands.some((h) => h.id === k)) pinching.delete(k);
    // Drops first, so a busy frame never loses them
    return [...drops, ...out].slice(0, MAX_SPLAT);
  }

  function applySplats(splats: Splat[]) {
    const m = mats.splat, u = m.uniforms;
    u.uTime.value = time;
    u.uN.value = splats.length;
    splats.forEach((s, i) => { u.uA.value[i].set(...s.a); u.uK.value[i].set(...s.k); u.uC.value[i].set(...s.c); });
    u.uMode.value = 0; u.uSrc.value = vel.read.texture; u.uTexel.value = mats.vort.uniforms.uTexel.value;
    pass(m, vel.write); vel.swap();
    u.uMode.value = 1; u.uSrc.value = dye.read.texture; u.uTexel.value = dyeTexel;
    pass(m, dye.write); dye.swap();
  }

  function step(dt: number, splats: Splat[], idle: number) {
    const { curl: cm, vort, div: dm, press: pm, grad, adv } = mats;
    if (splats.length) applySplats(splats);
    cm.uniforms.uVel.value = vel.read.texture; pass(cm, curl);
    vort.uniforms.uDt.value = dt;
    vort.uniforms.uVel.value = vel.read.texture; vort.uniforms.uIdle.value = idle; vort.uniforms.uTime.value = time;
    vort.uniforms.uDye.value = dye.read.texture; vort.uniforms.uBuoy.value = MODES[mode].buoy;
    pass(vort, vel.write); vel.swap();
    dm.uniforms.uVel.value = vel.read.texture; pass(dm, div);
    // Pressure solve, starting from last frame's pressure (it changes slowly, so few iterations suffice)
    for (let i = 0; i < JACOBI; i++) { pm.uniforms.uP.value = press.read.texture; pass(pm, press.write); press.swap(); }
    grad.uniforms.uP.value = press.read.texture; grad.uniforms.uVel.value = vel.read.texture; pass(grad, vel.write); vel.swap();
    // Advect velocity, then dye
    adv.uniforms.uDt.value = dt; adv.uniforms.uVel.value = vel.read.texture;
    adv.uniforms.uSrc.value = vel.read.texture; adv.uniforms.uDiss.value = 0.2; adv.uniforms.uTexel.value = mats.vort.uniforms.uTexel.value;
    pass(adv, vel.write); vel.swap();
    // Dye: MacCormack (forward step, backward step, corrected and clamped)
    adv.uniforms.uVel.value = vel.read.texture; adv.uniforms.uTexel.value = dyeTexel; adv.uniforms.uDiss.value = 0;
    adv.uniforms.uSrc.value = dye.read.texture; pass(adv, fwd);
    adv.uniforms.uDt.value = -dt; adv.uniforms.uSrc.value = fwd.texture; pass(adv, back);
    const mc = mats.macc.uniforms;
    mc.uVel.value = vel.read.texture; mc.uSrc.value = dye.read.texture; mc.uDt.value = dt; mc.uDiss.value = MODES[mode].dissipation;
    pass(mats.macc, dye.write); dye.swap();
    ctx.stage.renderer.setRenderTarget(null);
  }

  function setMode(m: number) {
    mode = m;
    viewMat.uniforms.uMode.value = m;
    // Light mode glows: let the bloom see the bright ink
    ctx.stage.bloom.threshold = m === 2 ? 0.9 : 1.2;
    ctx.stage.bloom.strength = m === 2 ? 0.85 : 0.25;
    ctx.setHint(`${MODES[m].name} · sweep a finger · push a palm · pinch for a drop · 1 / 2 / 3 change the look · Space to clear`);
  }

  return {
    title: 'Ink',
    modes: 3,
    needsBody: true,
    guide: [
      ['Sweep a finger', 'drag ink through the water'],
      ['Push an open palm', 'stir everything into swirls'],
      ['Pinch', 'drop a blob of ink'],
      ['Move your body', 'the water moves around you'],
      ['Keys 1 / 2 / 3', 'ink · smoke · light'],
    ],
    get debug() {
      // Dye amount at a few points (CPU readback; for testing only)
      const r = ctx.stage.renderer, buf = new Uint16Array(4), out: number[] = [];
      for (const [x, y] of [[0.25, 0.5], [0.5, 0.5], [0.75, 0.5]]) {
        r.readRenderTargetPixels(dye.read, Math.floor(x * DYE_W), Math.floor(y * dyeH), 1, 1, buf);
        out.push(+THREE.DataUtils.fromHalfFloat(buf[3]).toFixed(3));
      }
      return { mode: MODES[mode].name, dye: out };
    },
    /** Testing helper: dye amount at a screen point (x, y with y down) */
    dyeAt(x: number, y: number) {
      const buf = new Uint16Array(4);
      ctx.stage.renderer.readRenderTargetPixels(dye.read, Math.floor(x * DYE_W), Math.floor((1 - y) * dyeH), 1, 1, buf);
      return THREE.DataUtils.fromHalfFloat(buf[3]);
    },
    init(c) {
      ctx = c;
      c.stage.newScene();
      c.stage.bloom.radius = 0.4;
      aspect = c.stage.aspect;
      simH = Math.round(SIM_W / aspect);
      dyeH = Math.round(DYE_W / aspect);
      dyeTexel.set(1 / DYE_W, 1 / dyeH);
      vel = new Double(SIM_W, simH);
      const ro = { type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false };
      fwd = new THREE.WebGLRenderTarget(DYE_W, dyeH, ro);
      back = new THREE.WebGLRenderTarget(DYE_W, dyeH, ro);
      dye = new Double(DYE_W, dyeH);
      press = new Double(SIM_W, simH);
      const o = { type: THREE.HalfFloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: false };
      div = new THREE.WebGLRenderTarget(SIM_W, simH, o);
      curl = new THREE.WebGLRenderTarget(SIM_W, simH, o);
      const tx = new THREE.Vector2(1 / SIM_W, 1 / simH);
      const vec4s = () => Array.from({ length: MAX_SPLAT }, () => new THREE.Vector4());
      mats.clear = mk(clearFrag, {}, tx);
      mats.curl = mk(curlFrag, { uVel: { value: null } }, tx);
      mats.vort = mk(vortFrag, {
        uVel: { value: null }, uCurl: { value: curl.texture }, uDt: { value: 0.016 }, uCurlK: { value: 7 },
        uIdle: { value: 0 }, uTime: { value: 0 }, uBody: c.stage.body.uniform, uBodyK: { value: 700 },
        uBodyTexel: { value: new THREE.Vector2(1 / 160, 1 / 90) }, uDye: { value: null }, uBuoy: { value: 0 },
      }, tx);
      mats.macc = mk(maccFrag, {
        uVel: { value: null }, uSrc: { value: null }, uFwd: { value: fwd.texture }, uBack: { value: back.texture },
        uVelTexel: { value: tx }, uSrcTexel: { value: dyeTexel }, uDt: { value: 0.016 }, uDiss: { value: 0 },
      }, dyeTexel);
      mats.div = mk(divFrag, { uVel: { value: null } }, tx);
      mats.press = mk(pressFrag, { uP: { value: null }, uDiv: { value: div.texture } }, tx);
      mats.grad = mk(gradFrag, { uP: { value: null }, uVel: { value: null } }, tx);
      mats.adv = mk(advFrag, { uVel: { value: null }, uSrc: { value: null }, uVelTexel: { value: tx }, uDt: { value: 0.016 }, uDiss: { value: 0 } }, tx);
      mats.splat = mk(splatFrag, {
        uSrc: { value: null }, uA: { value: vec4s() }, uK: { value: vec4s() }, uC: { value: vec4s() },
        uN: { value: 0 }, uMode: { value: 0 }, uAspect: { value: aspect }, uTime: { value: 0 },
      }, tx);
      viewMat = new THREE.ShaderMaterial({
        vertexShader: viewVert, fragmentShader: viewFrag, depthTest: false, depthWrite: false,
        uniforms: {
          uDye: { value: null }, uVel: { value: null }, uVideo: { value: c.stage.videoTex }, uVelTexel: { value: tx },
          uDyeTexel: { value: dyeTexel }, uMode: { value: 0 },
        },
      });
      const view = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), viewMat);
      view.frustumCulled = false;
      viewScene.add(view);
      c.stage.use(viewScene, cam);
      clearAll();
      setMode(0);
    },

    onKey(e) {
      if (/^[1-3]$/.test(e.key)) setMode(+e.key - 1);
      else if (e.key === ' ') clearAll();
    },

    update(f: Frame) {
      time = f.t;
      const dt = Math.min(Math.max(f.dt, 1 / 240), 1 / 30);
      const hands = f.hands.slice(0, 2);
      if (hands.length) lastHands = f.t;
      const idle = Math.min(1, Math.max(0, (f.t - lastHands - 4) / 3));
      step(dt, collect(hands, dt), idle);
      viewMat.uniforms.uDye.value = dye.read.texture;
      viewMat.uniforms.uVel.value = vel.read.texture;
    },

    dispose() {
      vel.dispose(); dye.dispose(); press.dispose(); div.dispose(); curl.dispose(); fwd.dispose(); back.dispose();
      Object.values(mats).forEach((m) => m.dispose());
      viewMat.dispose();
      quad.geometry.dispose();
    },
  } as Demo & { dyeAt(x: number, y: number): number };
}

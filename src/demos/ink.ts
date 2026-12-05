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

const MODES = [
  { name: 'Ink', dissipation: 0.06, palette: [[0.22, 0.32, 0.88], [0.92, 0.18, 0.34], [0.12, 0.66, 0.68], [0.95, 0.66, 0.16]] },
  { name: 'Smoke', dissipation: 0.3, palette: [[0.92, 0.92, 0.95], [0.85, 0.9, 1.0], [1.0, 0.95, 0.88], [0.9, 0.92, 0.9]] },
  { name: 'Light', dissipation: 0.45, palette: [[0.2, 0.75, 1.0], [1.0, 0.3, 0.65], [0.4, 1.0, 0.55], [1.0, 0.7, 0.2]] },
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
uniform sampler2D uVel, uCurl, uBody;
uniform float uDt, uCurlK, uIdle, uTime, uBodyK;
uniform vec2 uBodyTexel;
void main(){
  float L = texture2D(uCurl, vL).x, R = texture2D(uCurl, vR).x, T = texture2D(uCurl, vT).x, B = texture2D(uCurl, vB).x, C = texture2D(uCurl, vUv).x;
  vec2 f = 0.5 * vec2(abs(T) - abs(B), abs(R) - abs(L));
  f /= length(f) + 1e-4;
  f *= uCurlK * C;
  f.y = -f.y;
  vec2 v = texture2D(uVel, vUv).xy + f * uDt;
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

// Splats along line segments: velocity (mode 0) or dye (mode 1).
// uA = segment (ax, ay, bx, by) in uv; uK = (vx, vy, radius, unused); uC = (r, g, b, amount)
const splatFrag = head + /* glsl */ `
uniform sampler2D uSrc;
uniform vec4 uA[${MAX_SPLAT}], uK[${MAX_SPLAT}], uC[${MAX_SPLAT}];
uniform int uN, uMode;
uniform float uAspect;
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
      s += vec4(uC[i].rgb, 1.0) * uC[i].a * g;
    }
  }
  gl_FragColor = s;
}`;

const viewVert = /* glsl */ `varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;
const viewFrag = /* glsl */ `
uniform sampler2D uDye, uVel, uVideo;
uniform vec2 uVelTexel;
uniform int uMode;
varying vec2 vUv;
${CLARITY_GLSL}
vec3 vid(vec2 uv){ return texture2D(uVideo, vec2(1.0 - uv.x, uv.y)).rgb; }
void main(){
  vec4 d = texture2D(uDye, vUv);
  vec2 v = texture2D(uVel, vUv).xy * uVelTexel;
  float amt = d.a;
  vec3 c = amt > 1e-4 ? d.rgb / amt : vec3(0.0); // mean colour of the ink here
  vec3 col;
  if (uMode == 0) {
    // Ink in water: the dye absorbs light (more where it is dense), and moving water bends the picture a little
    vec3 bg = clarity(vid(vUv - v * 0.02));
    vec3 absorb = (1.0 - c) * amt;
    col = bg * exp(-absorb * 1.8) * (1.0 - 0.08 * (1.0 - exp(-amt * 1.5)));
  } else if (uMode == 1) {
    vec3 bg = clarity(vid(vUv - v * 0.01)) * 0.82;
    float k = 1.0 - exp(-amt * 1.6);
    col = mix(bg, c * 0.95, k * 0.85);
  } else {
    vec3 bg = clarity(vid(vUv)) * 0.7;
    col = bg + d.rgb * 1.3; // bright enough in the dense parts for the bloom to pick up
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
  const mats: Record<string, THREE.ShaderMaterial> = {};
  let viewMat!: THREE.ShaderMaterial;
  let simH = 144, dyeH = 360, aspect = 16 / 9;
  const dyeTexel = new THREE.Vector2();
  // Fingertips / palms from the previous frame (uv, v up)
  const prev = new Map<string, { x: number; y: number }>();
  const pinching = new Map<string, boolean>();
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
    for (const t of [vel.read, vel.write, dye.read, dye.write, press.read, press.write, div, curl]) pass(mats.clear, t);
    ctx.stage.renderer.setRenderTarget(null);
  }

  function hueColor(h: number, palette: number[][]) {
    // Blend smoothly around the palette (no hard steps)
    const n = palette.length, x = ((h % 1) + 1) % 1 * n, i = Math.floor(x), f = x - i;
    const a = palette[i % n], b = palette[(i + 1) % n], s = f * f * (3 - 2 * f);
    return [a[0] + (b[0] - a[0]) * s, a[1] + (b[1] - a[1]) * s, a[2] + (b[2] - a[2]) * s];
  }

  /** Turn hands into velocity / dye splats for this frame */
  function collect(hands: Hand[], dt: number): Splat[] {
    const out: Splat[] = [], drops: Splat[] = [];
    const seen = new Set<string>();
    const pal = MODES[mode].palette;
    hands.forEach((h, hi) => {
      const col = hueColor(time * 0.05 + hi * 0.5, pal);
      // Fingertips: index always, middle only when it is extended too
      const tips: [string, number][] = [[h.id + ':8', 8]];
      if (h.fingers[1] && h.gesture !== 'open') tips.push([h.id + ':12', 12]);
      for (const [key, k] of tips) {
        seen.add(key);
        const p = { x: h.lm[k].x, y: 1 - h.lm[k].y };
        const q = prev.get(key);
        prev.set(key, p);
        if (!q || h.gesture === 'open' || h.gesture === 'fist') continue;
        const dx = p.x - q.x, dy = p.y - q.y, sp = Math.hypot(dx * aspect, dy) / Math.max(dt, 1e-3);
        if (sp < 0.03) continue;
        const amount = (0.25 + Math.min(0.6, sp * 0.5)) * Math.min(2, dt * 60);
        out.push({ a: [q.x, q.y, p.x, p.y], k: [(dx / dt) * SIM_W * 1.2, (dy / dt) * simH * 1.2, 0.016, 0], c: [col[0], col[1], col[2], amount] });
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
      // Pinch: a drop of ink that blooms outwards
      const was = pinching.get(h.id) ?? false;
      pinching.set(h.id, h.pinching);
      if (h.pinching && !was) {
        const x = h.pinchPt.x, y = 1 - h.pinchPt.y;
        const c2 = hueColor(time * 0.05 + hi * 0.5 + 0.25, pal);
        // A drop sinks and rolls up into a mushroom (a vortex pair). An outward push would do nothing:
        // the pressure projection removes any divergence. Two slightly unequal jets break the symmetry.
        const j = 0.3 + Math.random() * 0.4;
        drops.push({ a: [x - 0.012, y, x - 0.012, y - 0.03], k: [0, -420 * (0.7 + j), 0.035, 0], c: [c2[0], c2[1], c2[2], 0] });
        drops.push({ a: [x + 0.012, y, x + 0.012, y - 0.03], k: [0, -420 * (1.7 - j), 0.035, 0], c: [c2[0], c2[1], c2[2], 0] });
        drops.push({ a: [x, y, x, y], k: [0, 0, 0.045, 0], c: [c2[0], c2[1], c2[2], 3.2] });
      }
    });
    for (const k of [...prev.keys()]) if (!seen.has(k)) prev.delete(k);
    for (const k of [...pinching.keys()]) if (!hands.some((h) => h.id === k)) pinching.delete(k);
    // Drops first, so a busy frame never loses them
    return [...drops, ...out].slice(0, MAX_SPLAT);
  }

  function applySplats(splats: Splat[]) {
    const m = mats.splat, u = m.uniforms;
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
    pass(vort, vel.write); vel.swap();
    dm.uniforms.uVel.value = vel.read.texture; pass(dm, div);
    // Pressure solve, starting from last frame's pressure (it changes slowly, so few iterations suffice)
    for (let i = 0; i < JACOBI; i++) { pm.uniforms.uP.value = press.read.texture; pass(pm, press.write); press.swap(); }
    grad.uniforms.uP.value = press.read.texture; grad.uniforms.uVel.value = vel.read.texture; pass(grad, vel.write); vel.swap();
    // Advect velocity, then dye
    adv.uniforms.uDt.value = dt; adv.uniforms.uVel.value = vel.read.texture;
    adv.uniforms.uSrc.value = vel.read.texture; adv.uniforms.uDiss.value = 0.2; adv.uniforms.uTexel.value = mats.vort.uniforms.uTexel.value;
    pass(adv, vel.write); vel.swap();
    adv.uniforms.uVel.value = vel.read.texture; adv.uniforms.uSrc.value = dye.read.texture; adv.uniforms.uDiss.value = MODES[mode].dissipation;
    adv.uniforms.uTexel.value = dyeTexel;
    pass(adv, dye.write); dye.swap();
    ctx.stage.renderer.setRenderTarget(null);
  }

  function setMode(m: number) {
    mode = m;
    viewMat.uniforms.uMode.value = m;
    // Light mode glows: let the bloom see the bright ink
    ctx.stage.bloom.threshold = m === 2 ? 0.9 : 1.2;
    ctx.stage.bloom.strength = m === 2 ? 0.5 : 0.3;
    ctx.setHint(`${MODES[m].name} · sweep a finger · push a palm · pinch for a drop · 1 / 2 / 3 change the look · Space to clear`);
  }

  return {
    title: 'Ink',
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
        uVel: { value: null }, uCurl: { value: curl.texture }, uDt: { value: 0.016 }, uCurlK: { value: 18 },
        uIdle: { value: 0 }, uTime: { value: 0 }, uBody: c.stage.body.uniform, uBodyK: { value: 700 },
        uBodyTexel: { value: new THREE.Vector2(1 / 160, 1 / 90) },
      }, tx);
      mats.div = mk(divFrag, { uVel: { value: null } }, tx);
      mats.press = mk(pressFrag, { uP: { value: null }, uDiv: { value: div.texture } }, tx);
      mats.grad = mk(gradFrag, { uP: { value: null }, uVel: { value: null } }, tx);
      mats.adv = mk(advFrag, { uVel: { value: null }, uSrc: { value: null }, uVelTexel: { value: tx }, uDt: { value: 0.016 }, uDiss: { value: 0 } }, tx);
      mats.splat = mk(splatFrag, {
        uSrc: { value: null }, uA: { value: vec4s() }, uK: { value: vec4s() }, uC: { value: vec4s() },
        uN: { value: 0 }, uMode: { value: 0 }, uAspect: { value: aspect },
      }, tx);
      viewMat = new THREE.ShaderMaterial({
        vertexShader: viewVert, fragmentShader: viewFrag, depthTest: false, depthWrite: false,
        uniforms: { uDye: { value: null }, uVel: { value: null }, uVideo: { value: c.stage.videoTex }, uVelTexel: { value: tx }, uMode: { value: 0 } },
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
      vel.dispose(); dye.dispose(); press.dispose(); div.dispose(); curl.dispose();
      Object.values(mats).forEach((m) => m.dispose());
      viewMat.dispose();
      quad.geometry.dispose();
    },
  } as Demo & { dyeAt(x: number, y: number): number };
}

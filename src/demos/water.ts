import * as THREE from 'three';
import { TIPS, type Frame, type Hand } from '../core/gestures';
import type { Demo, DemoCtx } from './types';
import { CLARITY_GLSL } from '../core/stage';

/**
 * Water: a 2D wave equation solved on the GPU; the normals of the height field refract the
 * real camera image. The effect *is* the distortion of the picture, not graphics drawn on top.
 * With the person's silhouette: moving your body makes waves, caustic light plays over you, and
 * fingertips release bubbles that refract the scene.
 */

const SIM_W = 512;
const MAX_SEG = 12;  // fingertip segments injected per frame
const MAX_DROP = 8;  // drops / palm pushes / bubble pops per frame
const BN = 120;      // max bubbles

const MODES = [
  { name: 'Clear', damp: 0.988, rate: 120, tint: [1.0, 1.0, 1.0], sat: 1.0 },
  { name: 'Syrup', damp: 0.955, rate: 120, tint: [1.07, 0.98, 0.84], sat: 1.08 },
  { name: 'Jelly', damp: 0.996, rate: 60, tint: [0.9, 1.0, 1.08], sat: 1.15 },
];

const quadVert = /* glsl */ `varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const NOISE = /* glsl */ `
float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p){
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}`;

// State texture: R = current height, G = previous height
const simFrag = /* glsl */ `
precision highp float;
uniform sampler2D uState;
uniform vec2 uTexel;
uniform float uDamp, uAspect, uRadius, uTime, uSwell, uBodyK;
uniform sampler2D uBody;
uniform vec4 uSeg[${MAX_SEG}];
uniform float uSegS[${MAX_SEG}];
uniform int uSegN;
uniform vec3 uDrop[${MAX_DROP}];
uniform int uDropN;
varying vec2 vUv;
${NOISE}

float segDist(vec2 p, vec2 a, vec2 b){
  vec2 pa = p - a, ba = b - a;
  float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-8), 0.0, 1.0);
  return length(pa - ba * h);
}

void main(){
  vec4 s = texture2D(uState, vUv);
  float n = texture2D(uState, vUv + vec2(uTexel.x, 0.0)).r + texture2D(uState, vUv - vec2(uTexel.x, 0.0)).r
          + texture2D(uState, vUv + vec2(0.0, uTexel.y)).r + texture2D(uState, vUv - vec2(0.0, uTexel.y)).r;
  float next = (n * 0.5 - s.g) * uDamp;

  vec2 p = vec2(vUv.x * uAspect, vUv.y);
  // Idle swell: a faint, slowly drifting low-frequency push so the surface is never perfectly still
  vec2 q = p * 3.0 + vec2(uTime * 0.07, -uTime * 0.05);
  next += (noise(q) + noise(q * 1.9 + 5.3) * 0.5 - 0.75) * uSwell;
  // Body waves: wherever the silhouette just moved, push the surface
  next -= texture2D(uBody, vec2(1.0 - vUv.x, vUv.y)).g * uBodyK;

  float r2 = uRadius * uRadius;
  for (int i = 0; i < ${MAX_SEG}; i++) {
    if (i >= uSegN) break;
    vec4 g = uSeg[i];
    float d = segDist(p, vec2(g.x * uAspect, g.y), vec2(g.z * uAspect, g.w));
    next -= uSegS[i] * exp(-d * d / r2);
  }
  for (int i = 0; i < ${MAX_DROP}; i++) {
    if (i >= uDropN) break;
    vec3 dr = uDrop[i];
    float d = length(p - vec2(dr.x * uAspect, dr.y));
    next -= dr.z * exp(-d * d / (r2 * 6.0));
  }
  gl_FragColor = vec4(next, s.r, 0.0, 1.0);
}`;

const renderFrag = /* glsl */ `
precision highp float;
uniform sampler2D uState, uVideo;
uniform vec2 uTexel;
uniform float uTime, uSlope, uRefr, uSpec, uAspect, uSat, uCaustic;
uniform vec3 uTint;
uniform sampler2D uBody;
varying vec2 vUv;
${NOISE}
${CLARITY_GLSL}

vec2 hash2(vec2 p){ p = vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3))); return fract(sin(p) * 43758.5453); }
// Distance between the nearest and second-nearest moving cell points: small along cell borders
float cellEdge(vec2 p, float t){
  vec2 i = floor(p), f = fract(p);
  float d1 = 8.0, d2 = 8.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 g = vec2(float(x), float(y));
    vec2 o = 0.5 + 0.4 * sin(t + 6.2831 * hash2(i + g));
    float d = length(g + o - f);
    if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) { d2 = d; }
  }
  return d2 - d1;
}
// Pool-floor caustics: two drifting layers of bright, thin cell borders
float caustic(vec2 p, float t){
  float a = 1.0 - smoothstep(0.0, 0.22, cellEdge(p, t));
  float b = 1.0 - smoothstep(0.0, 0.18, cellEdge(p * 1.7 + 3.7, t * 1.3));
  return a * a * 0.65 + b * b * 0.45;
}

float H(vec2 uv){ return texture2D(uState, uv).r; }
vec3 vid(vec2 uv){ return texture2D(uVideo, vec2(1.0 - uv.x, uv.y)).rgb; }   // mirrored
// Soft, blurred copy of the video for reflections (a cheap 5-tap blur)
vec3 vidBlur(vec2 uv){
  const float r = 0.018;
  return (vid(uv) * 2.0 + vid(uv + vec2(r, 0.0)) + vid(uv - vec2(r, 0.0)) + vid(uv + vec2(0.0, r * 1.6)) + vid(uv - vec2(0.0, r * 1.6))) / 6.0;
}

void main(){
  vec2 uv = vUv;
  float h  = H(uv);
  float hl = H(uv - vec2(uTexel.x, 0.0)), hr = H(uv + vec2(uTexel.x, 0.0));
  float hd = H(uv - vec2(0.0, uTexel.y)), hu = H(uv + vec2(0.0, uTexel.y));
  vec3 n = normalize(vec3(-(hr - hl) * uSlope, -(hu - hd) * uSlope, 1.0));

  // The whole frame sits behind a thin layer of water: a very weak low-frequency wobble
  vec2 q = vec2(uv.x * uAspect, uv.y) * 2.5;
  float t = uTime * 0.3;
  vec2 amb = vec2(noise(q + vec2(t, 0.0)) - noise(q + vec2(0.0, -t) + 3.1),
                  noise(q * 1.3 + vec2(0.0, t) + 7.7) - noise(q * 1.3 + vec2(-t, 0.0) + 1.9));

  // Refraction with slight chromatic dispersion
  vec2 off = n.xy * uRefr + amb * 0.0035;
  float ab = clamp(length(n.xy) * 0.6, 0.0, 0.35);
  vec3 col = clarity(vec3(vid(uv + off * (1.0 + ab)).r, vid(uv + off).g, vid(uv + off * (1.0 - ab)).b));

  // Caustic light playing over the person, as if sunlight came through the surface above
  float body = smoothstep(0.3, 0.8, texture2D(uBody, vec2(1.0 - (uv.x + off.x), uv.y + off.y)).r);
  if (body > 0.0) {
    vec2 cq = vec2(uv.x * uAspect, uv.y) * 4.5 + amb * 1.2 + n.xy * 2.0;
    float ca = caustic(cq, uTime * 0.9);
    col *= 1.0 + vec3(0.16, 0.22, 0.26) * ca * body * uCaustic;
  }

  // Relief shading: slopes facing the light brighten, slopes facing away darken, like embossed glass
  vec3 L = normalize(vec3(-0.45, 0.55, 0.7));
  col *= clamp(1.0 + dot(n.xy, L.xy) * 1.1, 0.55, 1.2);

  // Fresnel reflection: at grazing angles the surface mirrors a soft, brighter "sky" made from the video
  float fres = clamp((1.0 - n.z) * 2.5, 0.0, 0.35);
  vec2 ruv = uv + n.xy * 0.12 + vec2(0.0, 0.04);
  vec3 sky = vidBlur(ruv) * 1.1 + vec3(0.04, 0.05, 0.06) * (0.6 + ruv.y);
  col = mix(col, sky, fres);

  // Caustics: light gathers in the troughs. Two slightly offset samples give a warm/cool split.
  float lap = hl + hr + hd + hu - 4.0 * h;
  vec2 co = vec2(uTexel.x, -uTexel.y) * 1.5;
  float lap2 = H(uv + co - vec2(uTexel.x, 0.0)) + H(uv + co + vec2(uTexel.x, 0.0)) + H(uv + co - vec2(0.0, uTexel.y)) + H(uv + co + vec2(0.0, uTexel.y)) - 4.0 * H(uv + co);
  float c1 = pow(clamp(-lap * uSlope * 0.55, 0.0, 1.0), 1.4);
  float c2 = pow(clamp(-lap2 * uSlope * 0.55, 0.0, 1.0), 1.4);
  col += (vec3(1.0, 0.93, 0.8) * c1 + vec3(0.75, 0.92, 1.0) * c2) * 0.13;

  // Specular: two lights with very high exponents -> thin, sharp glass/mercury edges
  vec3 V = vec3(0.0, 0.0, 1.0);
  float sp = pow(max(dot(n, normalize(L + V)), 0.0), 220.0);
  vec3 L2 = normalize(vec3(0.5, -0.35, 0.8));
  sp += pow(max(dot(n, normalize(L2 + V)), 0.0), 160.0) * 0.45;

  // Per-mode color grade
  float luma = dot(col, vec3(0.299, 0.587, 0.114));
  col = mix(vec3(luma), col, uSat) * uTint;
  col += vec3(1.0, 0.99, 0.97) * sp * uSpec;

  gl_FragColor = vec4(col, 1.0);
}`;

const bubbleVert = /* glsl */ `
attribute float aR; attribute float aA;
uniform float uH;
varying vec2 vC; varying float vR; varying float vA;
void main(){
  vC = position.xy; vR = aR; vA = aA;
  gl_Position = vec4(position.xy * 2.0 - 1.0, 0.0, 1.0);
  gl_PointSize = aR * 2.0 * uH;
}`;
// A bubble is a tiny inverted lens: it shows a flipped, magnified view of what is around it,
// with a bright thin rim and a specular dot.
const bubbleFrag = /* glsl */ `
uniform sampler2D uVideo; uniform float uAspect;
varying vec2 vC; varying float vR; varying float vA;
${CLARITY_GLSL}
vec3 vid(vec2 uv){ return texture2D(uVideo, vec2(1.0 - uv.x, uv.y)).rgb; }
void main(){
  vec2 p = gl_PointCoord * 2.0 - 1.0; p.y = -p.y;
  float d = length(p);
  if (d > 1.0) discard;
  vec2 off = -p * vR * vec2(1.0 / uAspect, 1.0) * 1.6 * (1.0 - d * d * 0.4);
  vec3 c = clarity(vid(vC + off)) * 1.06;
  float rim = smoothstep(0.72, 0.97, d) * (1.0 - smoothstep(0.97, 1.0, d) * 0.6);
  c = mix(c, vec3(0.92, 0.97, 1.0), rim * 0.6);
  c += vec3(1.0) * smoothstep(0.32, 0.0, length(p - vec2(-0.38, 0.42))) * 0.9;
  c += vec3(0.7, 0.85, 1.0) * smoothstep(0.25, 0.0, length(p - vec2(0.45, -0.5))) * 0.25;
  float a = mix(0.82, 1.0, rim) * smoothstep(1.0, 0.94, d) * vA;
  gl_FragColor = vec4(c, a);
}`;

interface Track { tips: { x: number; y: number }[]; palm: { x: number; y: number }; pinching: boolean; speed: number }

export function water(): Demo {
  let ctx!: DemoCtx;
  let mode = 0;
  let rts: THREE.WebGLRenderTarget[] = [];
  let simMat!: THREE.ShaderMaterial, viewMat!: THREE.ShaderMaterial;
  const simScene = new THREE.Scene(), viewScene = new THREE.Scene();
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const tracks = new Map<string, Track>();
  let stepAcc = 0;
  let simH = 288;
  let nextIdleDrop = 1;
  // Bubbles (texture coords, v up; r = radius as a fraction of the frame height)
  const bx = new Float32Array(BN), by = new Float32Array(BN), bvx = new Float32Array(BN), bvy = new Float32Array(BN);
  const br = new Float32Array(BN), bage = new Float32Array(BN), blife = new Float32Array(BN).fill(-1), bseed = new Float32Array(BN);
  let bubbleGeo!: THREE.BufferGeometry, bubbleMat!: THREE.ShaderMaterial;
  const bPos = new Float32Array(BN * 3), bR = new Float32Array(BN), bA = new Float32Array(BN);
  const pops: number[] = [];

  function spawnBubble(x: number, y: number, r: number, vx = 0, vy = 0) {
    let i = blife.findIndex((l, k) => l < 0 || bage[k] >= l);
    if (i < 0) return;
    bx[i] = x + (Math.random() - 0.5) * 0.01; by[i] = y + (Math.random() - 0.5) * 0.01;
    bvx[i] = vx; bvy[i] = vy; br[i] = r; bage[i] = 0; blife[i] = 2.5 + Math.random() * 3; bseed[i] = Math.random() * 10;
  }

  function updateBubbles(dt: number) {
    for (let i = 0; i < BN; i++) {
      if (blife[i] < 0 || bage[i] >= blife[i]) { bA[i] = 0; bR[i] = 0; continue; }
      bage[i] += dt;
      // Bigger bubbles rise faster; all of them wobble side to side
      const rise = 0.08 + br[i] * 7;
      bvy[i] += (rise - bvy[i]) * Math.min(1, dt * 2.5);
      bvx[i] *= Math.exp(-dt * 2);
      bx[i] += (bvx[i] + Math.sin(bage[i] * 5 + bseed[i]) * 0.025) * dt;
      by[i] += bvy[i] * dt;
      if (bage[i] >= blife[i] || by[i] > 1.02) {
        // Pop: a tiny ring on the surface
        if (by[i] < 1) pops.push(bx[i], by[i], 0.06 + br[i] * 4);
        blife[i] = -1; bA[i] = 0; bR[i] = 0; continue;
      }
      bPos[i * 3] = bx[i]; bPos[i * 3 + 1] = by[i];
      bR[i] = br[i] * Math.min(1, bage[i] / 0.15);
      bA[i] = Math.min(1, bage[i] / 0.1);
    }
    bubbleGeo.attributes.position.needsUpdate = true;
    bubbleGeo.attributes.aR.needsUpdate = true;
    bubbleGeo.attributes.aA.needsUpdate = true;
  }

  function setMode(m: number) {
    mode = (m + MODES.length) % MODES.length;
    const M = MODES[mode];
    ctx.setHint(`${M.name} water · 1 / 2 / 3 change water · Space to calm`);
    viewMat.uniforms.uTint.value.fromArray(M.tint);
    viewMat.uniforms.uSat.value = M.sat;
  }

  function clear() {
    const r = ctx.stage.renderer;
    for (const rt of rts) { r.setRenderTarget(rt); r.clear(); }
    r.setRenderTarget(null);
  }

  /** Turns this frame's hand motion into injections: fingertip sweeps, pinch drops, palm pushes, touch rings. */
  function collect(hands: Hand[], dt: number, t: number) {
    const segs: number[] = [], segS: number[] = [], drops: number[] = [];
    const drop = (x: number, y: number, s: number) => { if (drops.length / 3 < MAX_DROP) drops.push(x, y, s); };
    const seen = new Set<string>();
    for (const h of hands) {
      seen.add(h.id);
      const tips = TIPS.map((k) => ({ x: h.lm[k].x, y: 1 - h.lm[k].y })); // screen coords -> texture coords (v up)
      const palm = { x: h.palm.x, y: 1 - h.palm.y };
      const tr = tracks.get(h.id);
      if (!tr) {
        // A hand entering the frame touches the water: a small crisp ring under the index finger
        drop(tips[1].x, tips[1].y, 0.35);
        tracks.set(h.id, { tips, palm, pinching: h.pinching, speed: 0 });
        continue;
      }
      tips.forEach((p, i) => {
        const a = tr.tips[i];
        const speed = Math.hypot(p.x - a.x, p.y - a.y) / Math.max(dt, 1e-3);
        if (segS.length >= MAX_SEG) return;
        segs.push(a.x, a.y, p.x, p.y);
        // A still finger only rests on the surface; the faster it moves the deeper the wake
        segS.push(Math.min(0.18, 0.006 + speed * 0.08) * (i === 1 ? 1.25 : 1));
        // Fast strokes shed a trail of small bubbles
        if (speed > 1.2 && Math.random() < dt * speed * (i === 1 ? 5 : 1.5)) spawnBubble(p.x, p.y, 0.004 + Math.random() * 0.008, (p.x - a.x) / Math.max(dt, 1e-3) * 0.15, 0);
        if (i === 1) {
          // Index finger suddenly darting off: a light tap ring where it started
          if (speed > 2.2 && tr.speed < 0.6) drop(a.x, a.y, 0.3);
          tr.speed = tr.speed * 0.6 + speed * 0.4;
        }
      });
      tr.tips = tips;

      if (h.pinching && !tr.pinching) {
        drop(h.pinchPt.x, 1 - h.pinchPt.y, 0.9);
        for (let k = 0; k < 7; k++) spawnBubble(h.pinchPt.x, 1 - h.pinchPt.y, 0.004 + Math.random() * 0.014, (Math.random() - 0.5) * 0.3, Math.random() * 0.2);
      }
      tr.pinching = h.pinching;

      if (h.openness > 0.6) {
        const v = Math.hypot(palm.x - tr.palm.x, palm.y - tr.palm.y) / Math.max(dt, 1e-3);
        if (v > 1.0) drop(palm.x, palm.y, Math.min(0.5, (v - 1.0) * 0.25));
      }
      tr.palm = palm;
    }
    for (const id of [...tracks.keys()]) if (!seen.has(id)) tracks.delete(id);
    while (pops.length && drops.length / 3 < MAX_DROP) drops.push(...pops.splice(0, 3));
    pops.length = 0;

    // With no hands around, an occasional tiny drop keeps the surface alive
    if (!hands.length && t > nextIdleDrop) {
      nextIdleDrop = t + 2.5 + Math.random() * 3;
      drop(0.1 + Math.random() * 0.8, 0.1 + Math.random() * 0.8, 0.12 + Math.random() * 0.1);
    }
    return { segs, segS, drops };
  }

  return {
    title: 'Water',
    modes: 3,
    needsBody: true,
    guide: [
      ['Sweep a finger', 'leave a wake on the surface'],
      ['Move your body', 'the water moves with you'],
      ['Pinch', 'let a drop fall, release bubbles'],
      ['Push an open palm', 'make a wave'],
      ['Keys 1 / 2 / 3', 'clear · syrup · jelly'],
    ],
    init(c) {
      ctx = c;
      c.stage.newScene();
      c.stage.bloom.strength = 0.45;
      c.stage.bloom.radius = 0.35;
      c.stage.bloom.threshold = 1.05; // only highlights (above 1 after adding) bloom, never the real picture

      const aspect = c.stage.aspect;
      simH = Math.round(SIM_W / aspect);
      const texel = new THREE.Vector2(1 / SIM_W, 1 / simH);
      rts = [0, 1].map(() => new THREE.WebGLRenderTarget(SIM_W, simH, {
        type: THREE.HalfFloatType, format: THREE.RGBAFormat,
        minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false,
      }));

      simMat = new THREE.ShaderMaterial({
        vertexShader: quadVert, fragmentShader: simFrag, depthTest: false,
        uniforms: {
          uState: { value: null }, uTexel: { value: texel }, uDamp: { value: MODES[0].damp }, uAspect: { value: aspect },
          uRadius: { value: 0.008 }, uTime: { value: 0 }, uSwell: { value: 0 }, uBody: c.stage.body.uniform, uBodyK: { value: 0.0045 },
          uSeg: { value: Array.from({ length: MAX_SEG }, () => new THREE.Vector4()) },
          uSegS: { value: new Array(MAX_SEG).fill(0) }, uSegN: { value: 0 },
          uDrop: { value: Array.from({ length: MAX_DROP }, () => new THREE.Vector3()) }, uDropN: { value: 0 },
        },
      });
      viewMat = new THREE.ShaderMaterial({
        vertexShader: quadVert, fragmentShader: renderFrag, depthTest: false,
        uniforms: {
          uState: { value: null }, uVideo: { value: c.stage.videoTex }, uTexel: { value: texel },
          uTime: { value: 0 }, uSlope: { value: 9 }, uRefr: { value: 0.028 }, uSpec: { value: 1.6 }, uAspect: { value: aspect },
          uTint: { value: new THREE.Vector3(1, 1, 1) }, uSat: { value: 1 }, uBody: c.stage.body.uniform, uCaustic: { value: 1 },
        },
      });
      const quad = new THREE.PlaneGeometry(2, 2);
      for (const [scene, mat] of [[simScene, simMat], [viewScene, viewMat]] as const) {
        const m = new THREE.Mesh(quad, mat);
        m.frustumCulled = false; // the vertex shader outputs clip space directly
        scene.add(m);
      }
      bubbleGeo = new THREE.BufferGeometry();
      bubbleGeo.setAttribute('position', new THREE.BufferAttribute(bPos, 3).setUsage(THREE.DynamicDrawUsage));
      bubbleGeo.setAttribute('aR', new THREE.BufferAttribute(bR, 1).setUsage(THREE.DynamicDrawUsage));
      bubbleGeo.setAttribute('aA', new THREE.BufferAttribute(bA, 1).setUsage(THREE.DynamicDrawUsage));
      bubbleMat = new THREE.ShaderMaterial({
        vertexShader: bubbleVert, fragmentShader: bubbleFrag, transparent: true, depthTest: false, depthWrite: false,
        uniforms: { uVideo: { value: c.stage.videoTex }, uAspect: { value: aspect }, uH: { value: 720 } },
      });
      const bubbles = new THREE.Points(bubbleGeo, bubbleMat);
      bubbles.frustumCulled = false;
      bubbles.renderOrder = 1;
      viewScene.add(bubbles);
      c.stage.onResize(() => (bubbleMat.uniforms.uH.value = c.stage.height * c.stage.renderer.getPixelRatio()));
      c.stage.use(viewScene, cam);
      clear();
      setMode(0);
    },

    onKey(e) {
      if (/^[1-3]$/.test(e.key)) setMode(+e.key - 1);
      else if (e.key === ' ') clear();
    },

    update(f: Frame) {
      const r = ctx.stage.renderer;
      const dt = Math.min(f.dt, 0.05);
      updateBubbles(dt);
      const { segs, segS, drops } = collect(f.hands.slice(0, 2), f.dt, f.t);
      const u = simMat.uniforms;
      u.uDamp.value = MODES[mode].damp;
      u.uTime.value = f.t;

      // Advance the simulation in real time (2 steps per frame at 60 fps for clear water),
      // so wave speed stays the same when the frame rate fluctuates
      stepAcc += f.dt * MODES[mode].rate;
      const steps = Math.min(4, Math.floor(stepAcc));
      stepAcc -= steps;
      for (let s = 0; s < steps; s++) {
        const inject = s === 0;
        u.uSegN.value = inject ? segS.length : 0;
        u.uDropN.value = inject ? drops.length / 3 : 0;
        u.uSwell.value = 0.00025 * (1 - MODES[mode].damp) / 0.012;
        if (inject) {
          for (let i = 0; i < segS.length; i++) {
            (u.uSeg.value[i] as THREE.Vector4).set(segs[i * 4], segs[i * 4 + 1], segs[i * 4 + 2], segs[i * 4 + 3]);
            u.uSegS.value[i] = segS[i];
          }
          for (let i = 0; i < drops.length / 3; i++) (u.uDrop.value[i] as THREE.Vector3).fromArray(drops, i * 3);
        }
        const [src, dst] = rts;
        u.uState.value = src.texture;
        r.setRenderTarget(dst);
        r.render(simScene, cam);
        rts = [dst, src];
      }
      r.setRenderTarget(null);
      viewMat.uniforms.uState.value = rts[0].texture;
      viewMat.uniforms.uTime.value = f.t;
    },

    dispose() {
      rts.forEach((rt) => rt.dispose());
      simMat.dispose();
      viewMat.dispose();
      bubbleGeo.dispose();
      bubbleMat.dispose();
    },
  };
}

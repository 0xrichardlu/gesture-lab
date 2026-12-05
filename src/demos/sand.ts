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
 * - Grains: CPU particles coloured from the live video where they broke off.
 */

const GW = 160, GH = 90;           // erosion grid
const PW = 640, PH = 360;          // clean plate
const MAX_GRAINS = 30000;
const GRAINS_PER_CELL = 5;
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
uniform float uDim, uTime;
varying vec2 vUv;
${CLARITY_GLSL}
float hash(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
vec3 plate(vec2 uv){
  // Push-pull fill: the finest mip level that is mostly known (premultiplied, so rgb / a is the mean colour)
  vec4 s = vec4(0.0);
  for (int l = 0; l < 9; l++) {
    s = textureLod(uPlate, uv, float(l));
    if (s.a > 0.35) break;
  }
  return s.a > 1e-4 ? s.rgb / s.a : vec3(0.3);
}
void main(){
  // A low threshold so the hole reaches the soft edge of the mask (hair, motion blur) and no ghost outline remains
  float m = smoothstep(0.12, 0.42, texture2D(uBody, vUv).r);
  vec2 sc = vec2(1.0 - vUv.x, 1.0 - vUv.y);
  float e = texture2D(uErosion, sc).r;
  if (m * e < 0.003) discard;
  // Grainy edge: per-pixel noise on the threshold, so the front looks like sand, not a soft wipe
  float n = hash(floor(sc * vec2(640.0, 360.0)));
  float gone = smoothstep(0.42, 0.58, e + (n - 0.5) * 0.45);
  float edge = smoothstep(0.15, 0.45, e + (n - 0.5) * 0.45) * (1.0 - gone);
  vec3 room = clarity(plate(vUv)) * uDim;
  vec3 you = clarity(texture2D(uVideo, vUv).rgb) * uDim;
  // The crumbling front catches a little warm light
  vec3 col = mix(you * (1.0 + edge * 0.35) + vec3(1.0, 0.72, 0.4) * edge * 0.05, room, gone);
  gl_FragColor = vec4(col, m * max(gone, edge));
}`;

const grainVert = /* glsl */ `
attribute vec3 aC; attribute float aA; attribute float aGlint;
uniform float uSize, uTime;
varying vec3 vC; varying float vA;
void main(){
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  float tw = aGlint > 0.0 ? 0.6 + 0.8 * max(0.0, sin(uTime * 7.0 + aGlint * 40.0)) : 1.0;
  vC = aC * tw; vA = aA;
  gl_PointSize = uSize * (aGlint > 0.0 ? 1.3 : 1.0);
  gl_Position = projectionMatrix * mv;
}`;
const grainFrag = /* glsl */ `
varying vec3 vC; varying float vA;
void main(){
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  float d = max(abs(p.x), abs(p.y));
  gl_FragColor = vec4(vC, vA * smoothstep(1.0, 0.6, d));
}`;

export function sand(): Demo {
  let ctx!: DemoCtx;
  // Erosion grid (screen space, row 0 = top): current value, per-cell noise, when it was hit, heal start
  const ero = new Float32Array(GW * GH), noise = new Float32Array(GW * GH).map(() => Math.random());
  const healFrom = new Float32Array(GW * GH).fill(Infinity);
  const eroBytes = new Uint8Array(GW * GH);
  let eroTex!: THREE.DataTexture;
  // Clean plate
  let plates!: THREE.WebGLRenderTarget[];
  let plateMat!: THREE.ShaderMaterial, layerMat!: THREE.ShaderMaterial;
  const plateScene = new THREE.Scene(), plateCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  // Grains (world space)
  const gx = new Float32Array(MAX_GRAINS), gy = new Float32Array(MAX_GRAINS), gvx = new Float32Array(MAX_GRAINS), gvy = new Float32Array(MAX_GRAINS);
  const gsx = new Float32Array(MAX_GRAINS), gsy = new Float32Array(MAX_GRAINS), gage = new Float32Array(MAX_GRAINS), glife = new Float32Array(MAX_GRAINS);
  const greturn = new Uint8Array(MAX_GRAINS);
  let gnext = 0, alive = 0;
  let grainGeo!: THREE.BufferGeometry, grainMat!: THREE.ShaderMaterial;
  let pos!: Float32Array, col!: Float32Array, alpha!: Float32Array;
  // Video colours for grains
  const colCanvas = document.createElement('canvas');
  colCanvas.width = GW; colCanvas.height = GH;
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
      colCtx.setTransform(-1, 0, 0, 1, GW, 0);
      colCtx.drawImage(src, 0, 0, GW, GH);
      colData = colCtx.getImageData(0, 0, GW, GH).data;
    } catch { colData = null; }
  }

  function spawn(i: number, j: number, vx: number, vy: number) {
    readColours();
    const k = (j * GW + i) * 4;
    const dim = ctx.stage.bgMat.uniforms.uDim.value as number;
    const r = colData ? lin(colData[k]) : 0.6, g = colData ? lin(colData[k + 1]) : 0.5, b = colData ? lin(colData[k + 2]) : 0.4;
    for (let n = 0; n < GRAINS_PER_CELL; n++) {
      const p = gnext; gnext = (gnext + 1) % MAX_GRAINS;
      ctx.stage.toWorld((i + Math.random()) / GW, (j + Math.random()) / GH, v3);
      gx[p] = gsx[p] = v3.x; gy[p] = gsy[p] = v3.y;
      const s = 0.3 + Math.random() * 0.7;
      gvx[p] = vx * s + (Math.random() - 0.5) * 0.6;
      gvy[p] = vy * s + (Math.random() - 0.3) * 0.6;
      gage[p] = 0; glife[p] = 3 + Math.random() * 3; greturn[p] = 0;
      const shade = 0.85 + Math.random() * 0.3;
      col[p * 3] = r * dim * 1.4 * shade; col[p * 3 + 1] = g * dim * 1.4 * shade; col[p * 3 + 2] = b * dim * 1.4 * shade;
      (grainGeo.attributes.aGlint.array as Float32Array)[p] = Math.random() < 0.1 ? Math.random() + 0.01 : 0;
    }
    grainGeo.attributes.aGlint.needsUpdate = true;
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
      healFrom[c] = time + AUTO_HEAL + noise[c] * 2;
      if (wasWhole) { spawn(i, j, wvx, wvy); n++; }
    }
    return n;
  }

  /** Reassemble: every eroded cell starts healing soon (noise-ordered); grains fly home */
  function reassemble() {
    for (let c = 0; c < GW * GH; c++) if (ero[c] > 0) healFrom[c] = Math.min(healFrom[c], time + 0.35 + noise[c] * 0.7);
    for (let p = 0; p < MAX_GRAINS; p++) if (gage[p] < glife[p]) { greturn[p] = 1; glife[p] = Math.max(glife[p], gage[p] + 2.5); }
    // Grains that already blew away come back in from the edges of the screen
    const { stage } = ctx;
    readColours();
    const dim = stage.bgMat.uniforms.uDim.value as number;
    for (let c = 0; c < GW * GH; c += 3) {
      if (ero[c] < 0.5) continue;
      const p = gnext; gnext = (gnext + 1) % MAX_GRAINS;
      const i = c % GW, j = (c / GW) | 0;
      stage.toWorld((i + 0.5) / GW, (j + 0.5) / GH, v3);
      gsx[p] = v3.x; gsy[p] = v3.y;
      const a = Math.random() * Math.PI * 2;
      gx[p] = v3.x + Math.cos(a) * stage.worldW * 0.7; gy[p] = v3.y + Math.sin(a) * stage.worldH * 0.7;
      gvx[p] = gvy[p] = 0; gage[p] = 0; glife[p] = 2.5; greturn[p] = 1;
      const k = c * 4;
      for (let ch = 0; ch < 3; ch++) col[p * 3 + ch] = (colData ? lin(colData[k + ch]) : 0.5) * dim * 1.4;
    }
  }

  function updateGrid(dt: number, hands: Hand[]) {
    const body = ctx.stage.body;
    // Healing: from the heal time, the cell comes back over ~0.5 s
    for (let c = 0; c < GW * GH; c++) {
      if (ero[c] <= 0) continue;
      if (time >= healFrom[c]) {
        ero[c] = Math.max(0, ero[c] - dt * 2);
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
        ero[c] = 1; healFrom[c] = time + 2.5 + Math.random() * 2;
        spawn(i, j, 0.6 + Math.random() * 0.4, 0.2);
      }
    }
    for (let c = 0; c < GW * GH; c++) eroBytes[c] = ero[c] * 255;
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

  function updateGrains(dt: number) {
    alive = 0;
    const t = time;
    for (let p = 0; p < MAX_GRAINS; p++) {
      if (gage[p] >= glife[p]) { alpha[p] = 0; continue; }
      gage[p] += dt;
      alive++;
      let ax: number, ay: number;
      if (greturn[p]) {
        // Fly home: critically damped spring to where the grain broke off
        const k = 14, c = 2 * Math.sqrt(k);
        ax = (gsx[p] - gx[p]) * k - gvx[p] * c;
        ay = (gsy[p] - gy[p]) * k - gvy[p] * c;
        if (Math.hypot(gsx[p] - gx[p], gsy[p] - gy[p]) < 0.04 && gage[p] > 0.3) { glife[p] = 0; alpha[p] = 0; continue; }
      } else {
        // Blown sand: curl-ish wind, a little gravity, air drag
        const x = gx[p], y = gy[p];
        ax = Math.sin(y * 1.3 + t * 0.9) * 0.9 + Math.sin(y * 2.9 - t * 1.7 + x) * 0.4 + 0.35;
        ay = Math.cos(x * 1.1 - t * 0.8) * 0.6 - 0.5;
        ax -= gvx[p] * 0.8; ay -= gvy[p] * 0.8;
      }
      gvx[p] += ax * dt; gvy[p] += ay * dt;
      gx[p] += gvx[p] * dt; gy[p] += gvy[p] * dt;
      pos[p * 3] = gx[p]; pos[p * 3 + 1] = gy[p]; pos[p * 3 + 2] = 0.1;
      const left = glife[p] - gage[p];
      alpha[p] = greturn[p] ? Math.min(1, gage[p] * 4) : Math.min(1, left / 1.2, gage[p] * 8);
    }
    grainGeo.attributes.position.needsUpdate = true;
    grainGeo.attributes.aC.needsUpdate = true;
    grainGeo.attributes.aA.needsUpdate = true;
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

      eroTex = new THREE.DataTexture(eroBytes, GW, GH, THREE.RedFormat, THREE.UnsignedByteType);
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
        },
      });
      const layer = new THREE.Mesh(c.stage.bg.geometry, layerMat);
      layer.scale.copy(c.stage.bg.scale);
      layer.position.copy(c.stage.bg.position);
      layer.renderOrder = 1;
      layer.frustumCulled = false;
      scene.add(layer);

      pos = new Float32Array(MAX_GRAINS * 3); col = new Float32Array(MAX_GRAINS * 3); alpha = new Float32Array(MAX_GRAINS);
      grainGeo = new THREE.BufferGeometry();
      grainGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
      grainGeo.setAttribute('aC', new THREE.BufferAttribute(col, 3).setUsage(THREE.DynamicDrawUsage));
      grainGeo.setAttribute('aA', new THREE.BufferAttribute(alpha, 1).setUsage(THREE.DynamicDrawUsage));
      grainGeo.setAttribute('aGlint', new THREE.BufferAttribute(new Float32Array(MAX_GRAINS), 1).setUsage(THREE.DynamicDrawUsage));
      grainMat = new THREE.ShaderMaterial({
        vertexShader: grainVert, fragmentShader: grainFrag, transparent: true, depthTest: false, depthWrite: false,
        uniforms: { uSize: { value: 2.5 }, uTime: { value: 0 } },
      });
      const grains = new THREE.Points(grainGeo, grainMat);
      grains.frustumCulled = false;
      grains.renderOrder = 2;
      scene.add(grains);
      c.stage.onResize(() => (grainMat.uniforms.uSize.value = Math.max(2, (c.stage.height * c.stage.renderer.getPixelRatio()) / 330)));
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
      grainMat.uniforms.uTime.value = f.t;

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

/**
 * Starter effect: "Lens". Copy it with `npm run new-effect <name>` and make it your own.
 *
 * It shows the three things most effects need:
 *  1. Hands: fingertip positions (screen coords, 0..1, mirrored like the picture, y down).
 *  2. The real picture: the effect bends the video itself instead of drawing on top of it.
 *  3. The body: the person's silhouette (stage.body) lights up where the trail crosses it.
 */
import * as THREE from 'three';
import type { Frame } from '../core/gestures';
import type { Demo, DemoCtx } from './types';

const TRAIL_W = 320;   // trail buffer width in pixels (height follows the camera's aspect)
const MAX_SEGS = 8;    // fingertip segments drawn per frame

const quadVert = /* glsl */ `varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

// Trail buffer (R = strength): fades every frame; each fingertip adds a soft line from where it was to where it is.
const trailFrag = /* glsl */ `
uniform sampler2D uPrev;
uniform vec4 uSeg[${MAX_SEGS}];
uniform int uN;
uniform float uFade, uAspect;
varying vec2 vUv;
float segDist(vec2 p, vec2 a, vec2 b){
  vec2 pa = p - a, ba = b - a;
  float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-6), 0.0, 1.0);
  return length(pa - ba * h);
}
void main(){
  float v = texture2D(uPrev, vUv).r * uFade;
  vec2 k = vec2(uAspect, 1.0);               // measure distances in frame heights
  for (int i = 0; i < ${MAX_SEGS}; i++) {
    if (i >= uN) break;
    float d = segDist(vUv * k, uSeg[i].xy * k, uSeg[i].zw * k);
    v += exp(-d * d / 0.0005) * 0.3;
  }
  gl_FragColor = vec4(min(v, 1.5), 0.0, 0.0, 1.0);
}`;

// Final image: the trail acts like a thick glass lens. Its slope offsets where we read the video
// (a little differently per colour channel), and where it crosses the person it adds a warm rim light.
const viewFrag = /* glsl */ `
uniform sampler2D uVideo, uTrail, uBody;
uniform vec2 uTexel;
varying vec2 vUv;
void main(){
  float t = texture2D(uTrail, vUv).r;
  vec2 slope = vec2(
    texture2D(uTrail, vUv + vec2(uTexel.x, 0.0)).r - texture2D(uTrail, vUv - vec2(uTexel.x, 0.0)).r,
    texture2D(uTrail, vUv + vec2(0.0, uTexel.y)).r - texture2D(uTrail, vUv - vec2(0.0, uTexel.y)).r);
  vec2 off = slope * 0.03;
  vec2 v = vec2(1.0 - vUv.x, vUv.y);         // the video is mirrored on screen
  vec3 c = vec3(
    texture2D(uVideo, v + vec2(off.x * 1.25, -off.y * 1.25)).r,
    texture2D(uVideo, v + vec2(off.x, -off.y)).g,
    texture2D(uVideo, v + vec2(off.x * 0.75, -off.y * 0.75)).b);
  c *= 0.55 + 0.25 * t;                       // dim the room a little; the lens gathers light
  float body = texture2D(uBody, v).r;         // the body field uses video orientation, like the video
  c += vec3(1.0, 0.72, 0.42) * t * body * 0.35;
  c += vec3(0.9, 0.95, 1.0) * pow(length(slope) * 6.0, 3.0) * 0.35; // bright glints on the steep edges
  gl_FragColor = vec4(c, 1.0);
}`;

export function template(): Demo {
  let ctx: DemoCtx;
  let rts: THREE.WebGLRenderTarget[] = [];
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
  quad.frustumCulled = false;
  const scene = new THREE.Scene().add(quad);
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  let trailMat: THREE.ShaderMaterial, viewMat: THREE.ShaderMaterial;
  const last = new Map<string, { x: number; y: number }>(); // previous fingertip per hand

  return {
    title: 'Lens',
    needsBody: true, // turn on person segmentation
    guide: [
      ['Point a finger', 'draw a glass trail that bends the picture'],
      ['Cross your body', 'the trail lights you up'],
    ],

    init(c) {
      ctx = c;
      c.stage.newScene();
      c.stage.bloom.strength = 0.4;
      c.setHint('point a finger to draw');
      const h = Math.round(TRAIL_W / c.stage.aspect);
      rts = [0, 1].map(() => new THREE.WebGLRenderTarget(TRAIL_W, h, {
        type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false,
      }));
      trailMat = new THREE.ShaderMaterial({
        vertexShader: quadVert, fragmentShader: trailFrag, depthTest: false,
        uniforms: {
          uPrev: { value: null }, uN: { value: 0 }, uFade: { value: 0.96 }, uAspect: { value: c.stage.aspect },
          uSeg: { value: Array.from({ length: MAX_SEGS }, () => new THREE.Vector4()) },
        },
      });
      viewMat = new THREE.ShaderMaterial({
        vertexShader: quadVert, fragmentShader: viewFrag, depthTest: false,
        uniforms: {
          uVideo: { value: c.stage.videoTex }, uTrail: { value: null }, uBody: c.stage.body.uniform,
          uTexel: { value: new THREE.Vector2(1 / TRAIL_W, 1 / h) },
        },
      });
      c.stage.use(scene, cam); // render our own fullscreen scene instead of the default one
    },

    update(f: Frame) {
      const { renderer } = ctx.stage;
      // 1. Collect fingertip segments (landmark 8 = index fingertip) in uv space (y up)
      const segs = trailMat.uniforms.uSeg.value as THREE.Vector4[];
      let n = 0;
      for (const h of f.hands) {
        const tip = h.lm[8];
        const p = last.get(h.id);
        last.set(h.id, { x: tip.x, y: tip.y });
        const drawing = h.fingers[0] && h.gesture !== 'fist';
        if (p && drawing && n < MAX_SEGS) segs[n++].set(p.x, 1 - p.y, tip.x, 1 - tip.y);
      }
      for (const id of last.keys()) if (!f.hands.some((h) => h.id === id)) last.delete(id);
      trailMat.uniforms.uN.value = n;
      trailMat.uniforms.uFade.value = Math.exp(-f.dt / 0.6); // frame-rate independent fade (0.6 s)

      // 2. Advance the trail buffer: read rts[0], write rts[1], then swap
      trailMat.uniforms.uPrev.value = rts[0].texture;
      quad.material = trailMat;
      renderer.setRenderTarget(rts[1]);
      renderer.render(scene, cam);
      renderer.setRenderTarget(null);
      rts.reverse();

      // 3. Show it: the stage renders `scene` (now with the view material) through bloom and the finish pass
      viewMat.uniforms.uTrail.value = rts[0].texture;
      quad.material = viewMat;
    },

    dispose() {
      rts.forEach((rt) => rt.dispose());
      trailMat?.dispose();
      viewMat?.dispose();
      quad.geometry.dispose();
    },
  };
}

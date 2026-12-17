import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { BodyField } from './body';
import { FrameRing } from './frames';

const CAM_Z = 10;
const BG_Z = -30;

/**
 * "Clarity" grade for webcam footage: webcams tend to look flat and hazy, so we firm up
 * the blacks, add a little contrast and saturation. Works in an approximate perceptual
 * space (sqrt) and returns linear color.
 */
export const CLARITY_GLSL = /* glsl */ `
vec3 clarity(vec3 c){
  vec3 p = sqrt(max(c, 0.0));
  p = (p - 0.5) * 1.12 + 0.5 - 0.015;
  float l = dot(p, vec3(0.299, 0.587, 0.114));
  p = clamp(mix(vec3(l), p, 1.12), 0.0, 1.0);
  return p * p;
}`;

const bgVert = /* glsl */ `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
// Video background: light unsharp mask + clarity grade, scaled by the ambient level,
// plus an optional light buffer (used by the fireflies to light up the scene).
// The same shader draws the person cutout (uCut = 1): alpha = body mask, with an optional rim light,
// so the person can be layered in front of effects that should appear behind them.
export interface BgHooks {
  /** Extra uniforms and helper functions, placed before main() */
  head?: string;
  /** Runs first in main(); may rewrite `uv` (the video/mask lookup) — e.g. a lens. `vUv` stays the plane coordinate. */
  warp?: string;
  /** Runs last in main(); may rewrite `col` (linear) and `a` — e.g. a colour grade. */
  post?: string;
}

const makeBgFrag = (h: BgHooks = {}) => /* glsl */ `
uniform sampler2D uVideo, uLight, uBody;
uniform vec2 uTexel, uRes;
uniform vec3 uLightTint;
uniform float uDim, uSharp, uGain, uCut, uRim;
varying vec2 vUv;
${CLARITY_GLSL}
${h.head ?? ''}
void main(){
  vec2 uv = vUv;
  ${h.warp ?? ''}
  vec3 c = texture2D(uVideo, uv).rgb;
  vec3 b = (texture2D(uVideo, uv + vec2(uTexel.x, 0.0)).rgb + texture2D(uVideo, uv - vec2(uTexel.x, 0.0)).rgb
          + texture2D(uVideo, uv + vec2(0.0, uTexel.y)).rgb + texture2D(uVideo, uv - vec2(0.0, uTexel.y)).rgb) * 0.25;
  c = clarity(max(c + (c - b) * uSharp, 0.0));
  vec3 l = texture2D(uLight, gl_FragCoord.xy / uRes).rgb * uGain * uLightTint;
  l = l / (1.0 + l);  // a small light source saturates softly
  vec3 col = c * (uDim + l);
  float a = 1.0;
  if (uCut > 0.5) {
    // Soft edge: the mask is low-res, so average a small disc (a single tap shows stair steps)
    float m = 0.0, ring = 0.0;
    for (int i = 0; i < 8; i++) {
      float an = float(i) * 2.39996, r = sqrt((float(i) + 0.5) / 8.0);
      vec2 d = vec2(cos(an), sin(an));
      m += texture2D(uBody, uv + d * r * vec2(0.0035, 0.0062)).r;
      ring += texture2D(uBody, uv + d * vec2(0.012, 0.021)).r;
    }
    m /= 8.0; ring /= 8.0;
    a = smoothstep(0.3, 0.75, m);
    // Rim: the band just inside the silhouette edge catches extra light, like light wrapping around a body
    float rim = clamp((m - ring) * 2.2, 0.0, 1.0) * a;
    col += l * rim * uRim;
  }
  ${h.post ?? ''}
  gl_FragColor = vec4(col, a);
}`;
const bgFrag = makeBgFrag();

/**
 * Final pass: soft highlight roll-off (linear), sRGB encode, a subtle vignette and fine film grain.
 * Replaces OutputPass, so it writes display-ready sRGB values.
 */
const FinishShader = {
  uniforms: { tDiffuse: { value: null }, uTime: { value: 0 }, uRes: { value: new THREE.Vector2(1, 1) }, uVignette: { value: 0.3 }, uGrain: { value: 0.022 } },
  vertexShader: /* glsl */ `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */ `
uniform sampler2D tDiffuse; uniform float uTime, uVignette, uGrain; uniform vec2 uRes;
varying vec2 vUv;
float hash(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
vec3 toSRGB(vec3 c){ c = clamp(c, 0.0, 1.0); return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
void main(){
  vec3 c = texture2D(tDiffuse, vUv).rgb;
  // Highlights above 0.8 approach 1.0 smoothly instead of clipping
  float m = max(c.r, max(c.g, c.b));
  if (m > 0.8) c *= (0.8 + 0.2 * (1.0 - exp(-(m - 0.8) / 0.2))) / m;
  vec3 s = toSRGB(c);
  // Cinematic grade: a gentle filmic S-curve, cool shadows and warm highlights (split tone), and a
  // touch less saturation in the mids so the light and effects carry the colour
  s = mix(s, s * s * (3.0 - 2.0 * s), 0.28);
  float lum = dot(s, vec3(0.2126, 0.7152, 0.0722));
  s *= mix(vec3(0.95, 1.0, 1.06), vec3(1.05, 1.0, 0.93), smoothstep(0.15, 0.75, lum));
  s = mix(vec3(lum), s, 0.94);
  // Oval vignette, falling off like a lens
  vec2 q = (vUv - 0.5) * vec2(uRes.x / uRes.y, 1.0) * vec2(0.85, 1.0);
  s *= 1.0 - uVignette * smoothstep(0.3, 1.0, length(q));
  // Fine film grain, strongest in the mid-tones
  float g = hash(floor(vUv * uRes) + floor(fract(uTime * 7.0) * 97.0)) - 0.5;
  s += g * uGrain * (4.0 * lum * (1.0 - lum) + 0.25);
  gl_FragColor = vec4(s, 1.0);
}`,
};

/**
 * Three.js stage: the canvas matches the camera's aspect ratio, the mirrored video is the bottom layer,
 * and normalized hand coordinates (x, y in [0, 1]) map onto the z = 0 plane through toWorld().
 */
export class Stage {
  readonly renderer: THREE.WebGLRenderer;
  readonly camera: THREE.PerspectiveCamera;
  readonly composer: EffectComposer;
  readonly bloom: UnrealBloomPass;
  readonly hudCanvas: HTMLCanvasElement;
  readonly hud: CanvasRenderingContext2D;
  /** The camera picture every effect samples: denoised, exposure-corrected and in sync with hand tracking. */
  readonly videoTex: THREE.Texture;
  readonly frames: FrameRing;
  /** Person silhouette from segmentation (enabled per demo). */
  readonly body: BodyField;
  readonly finish: ShaderPass;
  scene!: THREE.Scene;
  bgMat!: THREE.ShaderMaterial;
  private black = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
  private video: HTMLVideoElement;
  /** Full-frame video plane; demos may swap its material (it is mirrored through a negative x scale). */
  bg!: THREE.Mesh;
  width = 1;
  height = 1;
  private renderPass: RenderPass;
  private resizeFns = new Set<() => void>();

  constructor(private el: HTMLElement, video: HTMLVideoElement, public aspect: number) {
    this.video = video;
    this.black.needsUpdate = true;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5)); // 2x bloom is too expensive on integrated GPUs
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    el.appendChild(this.renderer.domElement);

    this.hudCanvas = document.createElement('canvas');
    el.appendChild(this.hudCanvas);
    this.hud = this.hudCanvas.getContext('2d')!;

    this.camera = new THREE.PerspectiveCamera(50, aspect, 0.1, 100);
    this.camera.position.z = CAM_Z;

    this.frames = new FrameRing(this.renderer, video);
    this.videoTex = this.frames.texture;
    this.body = new BodyField(this.renderer);
    this.body.aspect = aspect;

    this.composer = new EffectComposer(this.renderer);
    this.renderPass = new RenderPass(new THREE.Scene(), this.camera);
    this.bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 1.1, 0.55, 0.6);
    this.composer.addPass(this.renderPass);
    this.composer.addPass(this.bloom);
    this.finish = new ShaderPass(FinishShader);
    this.composer.addPass(this.finish);

    this.newScene();
    addEventListener('resize', () => this.resize());
    this.resize();
  }

  /** Called when a demo starts: fresh scene + video background + default post settings. bgDim = perceived brightness of the video. */
  newScene(bgDim = 0.45) {
    this.scene?.traverse((o) => {
      const m = o as THREE.Mesh;
      m.geometry?.dispose();
      const mats = Array.isArray(m.material) ? m.material : m.material ? [m.material] : [];
      mats.forEach((x) => x.dispose());
    });
    this.resizeFns.clear();
    this.scene = new THREE.Scene();
    this.bgMat = new THREE.ShaderMaterial({
      vertexShader: bgVert, fragmentShader: bgFrag, side: THREE.DoubleSide, toneMapped: false,
      uniforms: {
        uVideo: { value: this.videoTex }, uLight: { value: this.black }, uGain: { value: 0 },
        uBody: this.body.uniform, uCut: { value: 0 }, uRim: { value: 0 },
        uLightTint: { value: new THREE.Vector3(1, 0.9, 0.62) }, // warm by default (candle/firefly light)
        uTexel: { value: new THREE.Vector2(1 / (this.video.videoWidth || 1280), 1 / (this.video.videoHeight || 720)) },
        uRes: { value: this.renderer.getDrawingBufferSize(new THREE.Vector2()) },
        uDim: { value: Math.pow(bgDim, 2.2) }, // perceived brightness -> linear
        uSharp: { value: 0.6 },
      },
    });
    const h = 2 * (CAM_Z - BG_Z) * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    const bg = (this.bg = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.bgMat));
    bg.scale.set(-h * this.aspect, h, 1); // negative scale = mirror
    bg.position.z = BG_Z;
    bg.renderOrder = -1;
    this.scene.add(bg);
    this.renderPass.scene = this.scene;
    this.renderPass.camera = this.camera;
    this.bloom.strength = 1.1;
    this.bloom.radius = 0.55;
    this.bloom.threshold = 0.6;
    return this.scene;
  }

  /**
   * The person, redrawn from the video on top of whatever was rendered before it (alpha = body mask).
   * Give it a renderOrder between the "behind you" and "in front of you" layers. Shares every uniform
   * with the background, so dim level, grade and lighting match exactly.
   */
  makeCutout(renderOrder: number) {
    const mat = new THREE.ShaderMaterial({
      vertexShader: bgVert, fragmentShader: this.bgMat.fragmentShader, side: THREE.DoubleSide, toneMapped: false,
      transparent: true, depthTest: false, depthWrite: false,
      uniforms: { ...this.bgMat.uniforms, uCut: { value: 1 } },
    });
    const m = new THREE.Mesh(this.bg.geometry, mat);
    m.scale.copy(this.bg.scale);
    m.position.copy(this.bg.position);
    m.renderOrder = renderOrder;
    m.frustumCulled = false;
    this.scene.add(m);
    return m;
  }

  /**
   * Extends the video background shader (and every cutout made afterwards) with demo code: a UV warp
   * such as a lens, and a colour grade. Call right after newScene(), before makeCutout().
   * The extra uniforms are shared, so updating them moves background and cutout together.
   */
  setBgHooks(hooks: BgHooks, uniforms: Record<string, THREE.IUniform> = {}) {
    Object.assign(this.bgMat.uniforms, uniforms);
    this.bgMat.fragmentShader = makeBgFrag(hooks);
    this.bgMat.needsUpdate = true;
  }

  /** Lets a demo render its own scene/camera instead (e.g. a fullscreen shader). */
  use(scene: THREE.Scene, camera: THREE.Camera) {
    this.renderPass.scene = scene;
    this.renderPass.camera = camera;
  }

  onResize(fn: () => void) {
    this.resizeFns.add(fn);
    fn();
  }

  resize() {
    const wrap = this.el.parentElement!;
    const W = wrap.clientWidth, H = wrap.clientHeight;
    const w = Math.floor(Math.min(W, H * this.aspect));
    const h = Math.floor(w / this.aspect);
    this.width = w;
    this.height = h;
    this.el.style.width = w + 'px';
    this.el.style.height = h + 'px';
    this.renderer.setSize(w, h, false);
    // The composer keeps its own pixel ratio (taken once at construction): keep it in step, or adaptive
    // quality only shrinks the final blit and every pass still renders at the old resolution
    this.composer.setPixelRatio(this.renderer.getPixelRatio());
    this.composer.setSize(w, h);
    this.renderer.getDrawingBufferSize(this.bgMat.uniforms.uRes.value);
    this.renderer.getDrawingBufferSize(this.finish.uniforms.uRes.value);
    this.camera.aspect = this.aspect;
    this.camera.updateProjectionMatrix();
    const dpr = this.renderer.getPixelRatio();
    this.hudCanvas.width = w * dpr;
    this.hudCanvas.height = h * dpr;
    this.hud.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.resizeFns.forEach((f) => f());
  }

  /** World-space size of the visible area on the z = 0 plane */
  get worldH() {
    return 2 * CAM_Z * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
  }
  get worldW() {
    return this.worldH * this.aspect;
  }

  /** Normalized screen coords -> world coords on the z = 0 plane (z pushes the point forward/back) */
  toWorld(x: number, y: number, out = new THREE.Vector3(), z = 0) {
    const s = (CAM_Z - z) / CAM_Z;
    return out.set((x - 0.5) * this.worldW * s, (0.5 - y) * this.worldH * s, z);
  }

  render() {
    this.finish.uniforms.uTime.value = performance.now() / 1000;
    this.composer.render();
  }
}

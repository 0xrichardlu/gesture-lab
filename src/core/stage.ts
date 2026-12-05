import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';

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
const bgFrag = /* glsl */ `
uniform sampler2D uVideo, uLight;
uniform vec2 uTexel, uRes;
uniform float uDim, uSharp, uGain;
varying vec2 vUv;
${CLARITY_GLSL}
void main(){
  vec3 c = texture2D(uVideo, vUv).rgb;
  vec3 b = (texture2D(uVideo, vUv + vec2(uTexel.x, 0.0)).rgb + texture2D(uVideo, vUv - vec2(uTexel.x, 0.0)).rgb
          + texture2D(uVideo, vUv + vec2(0.0, uTexel.y)).rgb + texture2D(uVideo, vUv - vec2(0.0, uTexel.y)).rgb) * 0.25;
  c = clarity(max(c + (c - b) * uSharp, 0.0));
  vec3 l = texture2D(uLight, gl_FragCoord.xy / uRes).rgb * uGain * vec3(1.0, 0.9, 0.62);
  l = l / (1.0 + l);  // a small light source saturates softly
  gl_FragColor = vec4(c * (uDim + l), 1.0);
}`;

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
  readonly videoTex: THREE.VideoTexture;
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

    this.videoTex = new THREE.VideoTexture(video);
    this.videoTex.colorSpace = THREE.SRGBColorSpace;

    this.composer = new EffectComposer(this.renderer);
    this.renderPass = new RenderPass(new THREE.Scene(), this.camera);
    this.bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 1.1, 0.55, 0.6);
    this.composer.addPass(this.renderPass);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());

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
    this.composer.setSize(w, h);
    this.renderer.getDrawingBufferSize(this.bgMat.uniforms.uRes.value);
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
    this.composer.render();
  }
}

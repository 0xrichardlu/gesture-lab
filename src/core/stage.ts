import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';

const CAM_Z = 10;
const BG_Z = -30;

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
  bgMat!: THREE.MeshBasicMaterial;
  /** Full-frame video plane; demos may swap its material (it is mirrored through a negative x scale). */
  bg!: THREE.Mesh;
  width = 1;
  height = 1;
  private renderPass: RenderPass;
  private resizeFns = new Set<() => void>();

  constructor(private el: HTMLElement, video: HTMLVideoElement, public aspect: number) {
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
    this.bgMat = new THREE.MeshBasicMaterial({ map: this.videoTex, side: THREE.DoubleSide, toneMapped: false });
    this.bgMat.color.setScalar(Math.pow(bgDim, 2.2)); // material colors are linear; convert from perceived brightness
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

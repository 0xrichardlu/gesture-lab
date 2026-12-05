import * as THREE from 'three';

/**
 * Camera frames on the GPU, kept with their capture time so the picture can be shown in sync with
 * hand tracking (which finishes ~30-40 ms after a frame arrives).
 *
 * - push(ts): called once per new camera frame. Uploads it, denoises it against the previous frame
 *   (motion-adaptive: static areas are averaged, moving areas pass through) and stores it in a ring.
 * - show(ts): picks the newest stored frame captured at or before ts and "develops" it into a stable
 *   texture (`texture`), applying automatic exposure and white balance.
 */
const RING = 6;
const ONE = new THREE.Vector3(1, 1, 1);

const quadVert = /* glsl */ `varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

// Temporal denoise. Webcam noise flickers frame to frame; a real change is larger and spatially coherent.
// Compare slightly blurred versions so noise doesn't count as motion.
const denoiseFrag = /* glsl */ `
uniform sampler2D uCur, uPrev;
uniform vec2 uTexel;
uniform float uOn;
varying vec2 vUv;
vec3 blur(sampler2D t, vec2 uv){
  return (texture2D(t, uv + vec2(uTexel.x, 0.0)).rgb + texture2D(t, uv - vec2(uTexel.x, 0.0)).rgb
        + texture2D(t, uv + vec2(0.0, uTexel.y)).rgb + texture2D(t, uv - vec2(0.0, uTexel.y)).rgb) * 0.25;
}
void main(){
  vec3 c = texture2D(uCur, vUv).rgb;
  vec3 p = texture2D(uPrev, vUv).rgb;
  vec3 d = sqrt(max(blur(uCur, vUv), 0.0)) - sqrt(max(blur(uPrev, vUv), 0.0)); // perceptual difference
  float motion = smoothstep(0.018, 0.06, length(d));
  float k = 0.55 * (1.0 - motion) * uOn;     // how much of the history to keep
  gl_FragColor = vec4(mix(c, p, k), 1.0);
}`;

const developFrag = /* glsl */ `
uniform sampler2D uSrc;
uniform vec3 uGain;
varying vec2 vUv;
void main(){ gl_FragColor = vec4(texture2D(uSrc, vUv).rgb * uGain, 1.0); }`;

// 16x9 average for metering (each output pixel averages a 4x4 grid of the frame)
const meterFrag = /* glsl */ `
uniform sampler2D uSrc;
varying vec2 vUv;
void main(){
  vec3 s = vec3(0.0);
  for (int i = 0; i < 4; i++) for (int j = 0; j < 4; j++)
    s += texture2D(uSrc, vUv + (vec2(float(i), float(j)) - 1.5) / vec2(64.0, 36.0)).rgb;
  gl_FragColor = vec4(s / 16.0, 1.0);
}`;

export class FrameRing {
  /** The developed frame: what every effect samples as "the video". Stable object, linear colour. */
  readonly texture: THREE.Texture;
  /** Capture time (ms, performance.now()) of the frame currently shown. */
  shownTs = 0;
  denoise = true;
  autoExposure = true;

  private cam: THREE.Texture;
  private ring: { rt: THREE.WebGLRenderTarget; ts: number }[] = [];
  private head = -1;
  private out: THREE.WebGLRenderTarget;
  private meterRT = new THREE.WebGLRenderTarget(16, 9, { depthBuffer: false }); // RGBA8, linear values
  private meterBuf = new Uint8Array(16 * 9 * 4);
  private gain = new THREE.Vector3(1, 1, 1);
  private target = new THREE.Vector3(1, 1, 1);
  private meterAt = 0;
  private scene = new THREE.Scene();
  private camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private quad: THREE.Mesh;
  private denoiseMat: THREE.ShaderMaterial;
  private developMat: THREE.ShaderMaterial;
  private meterMat: THREE.ShaderMaterial;

  constructor(private renderer: THREE.WebGLRenderer, private video: HTMLVideoElement) {
    // Full camera resolution, capped at 1280 wide (more is invisible after the effects and costs bandwidth)
    const w = Math.min(1280, video.videoWidth || 1280);
    const h = Math.round(w * ((video.videoHeight || 720) / (video.videoWidth || 1280)));
    const opts = { colorSpace: THREE.SRGBColorSpace, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter };
    for (let i = 0; i < RING; i++) this.ring.push({ rt: new THREE.WebGLRenderTarget(w, h, opts), ts: -1 });
    this.out = new THREE.WebGLRenderTarget(w, h, opts);
    this.texture = this.out.texture;

    // VideoTexture knows the video's size; push() also flags it, exactly when a new camera frame arrives
    this.cam = new THREE.VideoTexture(video);
    this.cam.colorSpace = THREE.SRGBColorSpace;
    this.cam.minFilter = this.cam.magFilter = THREE.LinearFilter;
    this.cam.generateMipmaps = false;

    const mk = (frag: string, uniforms: Record<string, THREE.IUniform>) =>
      new THREE.ShaderMaterial({ vertexShader: quadVert, fragmentShader: frag, uniforms, depthTest: false, depthWrite: false });
    this.denoiseMat = mk(denoiseFrag, { uCur: { value: this.cam }, uPrev: { value: null }, uTexel: { value: new THREE.Vector2(1 / w, 1 / h) }, uOn: { value: 1 } });
    this.developMat = mk(developFrag, { uSrc: { value: null }, uGain: { value: this.gain } });
    this.meterMat = mk(meterFrag, { uSrc: { value: this.out.texture } });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.denoiseMat);
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);
  }

  private draw(mat: THREE.ShaderMaterial, rt: THREE.WebGLRenderTarget) {
    this.quad.material = mat;
    const prev = this.renderer.getRenderTarget();
    this.renderer.setRenderTarget(rt);
    this.renderer.render(this.scene, this.camera);
    this.renderer.setRenderTarget(prev);
  }

  /** A new camera frame (call from requestVideoFrameCallback, with the frame's timestamp in ms). */
  push(ts: number) {
    if (!this.video.videoWidth) return;
    this.cam.needsUpdate = true;
    const prev = this.head >= 0 ? this.ring[this.head] : null;
    this.head = (this.head + 1) % RING;
    const slot = this.ring[this.head];
    this.denoiseMat.uniforms.uPrev.value = prev ? prev.rt.texture : this.cam;
    this.denoiseMat.uniforms.uOn.value = prev && this.denoise ? 1 : 0;
    this.draw(this.denoiseMat, slot.rt);
    slot.ts = ts;
  }

  /** The newest capture time available. */
  get latestTs() { return this.head >= 0 ? this.ring[this.head].ts : 0; }

  /** Develop the newest frame captured at or before ts (the oldest one if none is that old). */
  show(ts: number, now: number) {
    if (this.head < 0) return;
    let pick: { rt: THREE.WebGLRenderTarget; ts: number } | null = null, oldest = this.ring[this.head];
    for (let k = 0; k < RING; k++) {
      const e = this.ring[(this.head - k + RING) % RING];
      if (e.ts < 0) break;
      oldest = e;
      if (e.ts <= ts) { pick = e; break; }
    }
    pick ??= oldest;
    // Exposure / white balance: slow, smooth corrections towards the metered target
    if (this.autoExposure && now - this.meterAt > 500) { this.meterAt = now; this.meter(); }
    const before = this.gain.x + this.gain.y + this.gain.z;
    this.gain.lerp(this.autoExposure ? this.target : ONE, 0.04);
    // Nothing new to show: skip the pass (matters on slow GPUs)
    if (pick.ts === this.shownTs && Math.abs(this.gain.x + this.gain.y + this.gain.z - before) < 1e-4) return;
    this.shownTs = pick.ts;
    this.developMat.uniforms.uSrc.value = pick.rt.texture;
    this.draw(this.developMat, this.out);
  }

  private metering = false;
  private meter() {
    if (this.metering) return;
    this.meterMat.uniforms.uSrc.value = this.ring[this.head].rt.texture;
    this.draw(this.meterMat, this.meterRT);
    // Asynchronous read-back (PBO + fence): a synchronous readPixels would stall the whole GPU pipeline
    this.metering = true;
    this.renderer.readRenderTargetPixelsAsync(this.meterRT, 0, 0, 16, 9, this.meterBuf)
      .then(() => this.applyMeter())
      .catch(() => {})
      .finally(() => (this.metering = false));
  }

  private applyMeter() {
    const f = (v: number) => v / 255;
    let r = 0, g = 0, b = 0;
    for (let i = 0; i < 16 * 9; i++) { r += f(this.meterBuf[i * 4]); g += f(this.meterBuf[i * 4 + 1]); b += f(this.meterBuf[i * 4 + 2]); }
    const n = 16 * 9;
    r /= n; g /= n; b /= n;
    const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    if (y < 1e-4) return;
    // Exposure: aim the average at ~0.17 linear (a well-exposed room), gently and within limits
    const e = Math.min(1.6, Math.max(0.85, Math.pow(0.17 / y, 0.6)));
    // White balance: half-way towards grey-world, within ±12%
    const wb = (c: number) => Math.min(1.12, Math.max(0.9, 1 + ((y / Math.max(c, 1e-4)) - 1) * 0.5));
    this.target.set(e * wb(r), e * wb(g), e * wb(b));
  }

  dispose() {
    this.ring.forEach((e) => e.rt.dispose());
    this.out.dispose();
    this.meterRT.dispose();
    this.cam.dispose();
  }
}

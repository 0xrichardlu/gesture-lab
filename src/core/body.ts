import * as THREE from 'three';

/** A person-segmentation mask as sent by the worker: row 0 = top of the image, not mirrored, 0..255. */
export interface MaskData { data: Uint8Array; w: number; h: number }

export interface Pt2 { x: number; y: number }

const quadVert = /* glsl */ `varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

// One pass per frame. R = temporally smoothed mask, G = motion (where the silhouette just changed).
// Output is in video-texture orientation (v = 1 is the top of the image, not mirrored), so any shader
// can sample it with the same uv as the video.
const fieldFrag = /* glsl */ `
uniform sampler2D uPrev, uIn;
uniform float uFresh, uRate, uDecay, uOn;
varying vec2 vUv;
void main(){
  vec2 p = texture2D(uPrev, vUv).rg;
  float m = texture2D(uIn, vec2(vUv.x, 1.0 - vUv.y)).r;
  float s = mix(p.r, m, uRate * uFresh);
  float motion = max(p.g * uDecay, abs(m - p.r) * uFresh);
  gl_FragColor = vec4(s * uOn, motion * uOn, 0.0, 1.0);
}`;

/**
 * Body awareness: the person's silhouette from MediaPipe's selfie segmenter.
 * - GPU: a smoothed mask + a "motion" field (texture `texture`, R = mask, G = motion)
 * - CPU: the latest mask for geometry (silhouette stats, outline tracing)
 */
export class BodyField {
  /** Shared uniform holding the current field texture (ping-pong target changes every frame). */
  readonly uniform: { value: THREE.Texture };
  /** Whether a person is currently in view (mask covers > 2% of the frame). */
  present = false;
  /** Silhouette centroid and bounding box in screen coords (mirrored like the display, y down). */
  centroid: Pt2 = { x: 0.5, y: 0.5 };
  bbox = { x0: 0, x1: 0, y0: 0, y1: 0 };
  enabled = false;

  private cpu: MaskData = { data: new Uint8Array(1), w: 1, h: 1 };
  private input: THREE.DataTexture;
  private rts: THREE.WebGLRenderTarget[];
  private mat: THREE.ShaderMaterial;
  private scene = new THREE.Scene();
  private cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private fresh = false;
  private fakeT = -1;

  /** frame width / height; tracing works in physical (aspect-corrected) units */
  aspect = 16 / 9;

  constructor(private renderer: THREE.WebGLRenderer, w = 320, h = 180) {
    this.input = new THREE.DataTexture(new Uint8Array(w * h), w, h, THREE.RedFormat, THREE.UnsignedByteType);
    this.input.minFilter = this.input.magFilter = THREE.LinearFilter;
    this.input.needsUpdate = true;
    this.rts = [0, 1].map(() => new THREE.WebGLRenderTarget(w, h, {
      type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false,
    }));
    this.uniform = { value: this.rts[0].texture };
    this.mat = new THREE.ShaderMaterial({
      vertexShader: quadVert, fragmentShader: fieldFrag, depthTest: false,
      uniforms: {
        uPrev: { value: null }, uIn: { value: this.input }, uFresh: { value: 0 }, uRate: { value: 0.6 },
        uDecay: { value: 0.9 }, uOn: { value: 0 },
      },
    });
    const m = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.mat);
    m.frustumCulled = false;
    this.scene.add(m);
  }

  get texture() { return this.uniform.value; }

  /** Turn segmentation on/off for the current demo; clears the field when switched off. */
  setEnabled(on: boolean) {
    this.enabled = on;
    if (!on) {
      this.present = false;
      for (const rt of this.rts) { this.renderer.setRenderTarget(rt); this.renderer.clear(); }
      this.renderer.setRenderTarget(null);
    }
  }

  /** A new mask from the worker. */
  push(mask: MaskData) {
    if (!this.enabled || this.fakeT >= 0) return;
    this.ingest(mask);
  }

  private ingest(mask: MaskData) {
    const img = this.input.image as { data: Uint8Array; width: number; height: number };
    if (img.width !== mask.w || img.height !== mask.h) {
      this.input.image = { data: mask.data, width: mask.w, height: mask.h };
    } else img.data.set(mask.data);
    this.input.needsUpdate = true;
    this.cpu = mask;
    this.fresh = true;
    this.stats();
  }

  /** Advance the GPU field once per rendered frame. */
  step(dt: number) {
    const u = this.mat.uniforms;
    u.uOn.value = this.enabled ? 1 : 0;
    u.uFresh.value = this.fresh ? 1 : 0;
    u.uDecay.value = Math.exp(-dt / 0.3);
    this.fresh = false;
    const [src, dst] = this.rts;
    u.uPrev.value = src.texture;
    this.renderer.setRenderTarget(dst);
    this.renderer.render(this.scene, this.cam);
    this.renderer.setRenderTarget(null);
    this.rts = [dst, src];
    this.uniform.value = dst.texture;
  }

  /** Debugging / screenshots: a synthetic silhouette (head, torso, a waving arm) instead of the camera. */
  fake(t: number | null, dx = 0) {
    if (t === null) { this.fakeT = -1; return; }
    if (this.fakeT >= 0 && t - this.fakeT < 1 / 20) return;
    this.fakeT = t;
    const w = 320, h = 180, data = new Uint8Array(w * h);
    const sway = Math.sin(t * 0.8) * 0.04;
    const shapes = (x: number, y: number) => {
      // x, y in image coords (not mirrored), y down, aspect-corrected through ax
      const ax = 16 / 9;
      const e = (cx: number, cy: number, rx: number, ry: number) => Math.hypot((x - cx) * ax / rx, (y - cy) / ry);
      const head = e(0.5 + dx + sway, 0.36, 0.11, 0.17);
      const torso = e(0.5 + dx + sway * 0.5, 1.05, 0.42, 0.5);
      const neck = e(0.5 + dx + sway * 0.7, 0.55, 0.06, 0.1);
      // forearm: capsule from elbow to hand, waving
      const ang = -1.2 + Math.sin(t * 1.6) * 0.5;
      const ex = 0.72 + dx, ey = 0.72, hx = ex + Math.cos(ang) * 0.12, hy = ey + Math.sin(ang) * 0.12 * 1.78;
      const vx = hx - ex, vy = hy - ey, k = Math.max(0, Math.min(1, ((x - ex) * vx + (y - ey) * vy) / (vx * vx + vy * vy)));
      const arm = Math.hypot((x - ex - vx * k) * ax, y - ey - vy * k) / 0.05;
      return Math.min(head, torso, neck, arm);
    };
    // Evaluated on a 2x2-coarser grid and interpolated (debug-only code; it shouldn't skew the perf numbers)
    const cw = w / 2 + 1, ch = h / 2 + 1, c = new Float32Array(cw * ch);
    for (let j = 0; j < ch; j++) for (let i = 0; i < cw; i++) {
      c[j * cw + i] = 255 * Math.min(1, Math.max(0, (1.06 - shapes((i * 2) / w, (j * 2) / h)) / 0.12));
    }
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      const ci = i >> 1, cj = j >> 1, a = (i & 1) * 0.5, b = (j & 1) * 0.5, k = cj * cw + ci;
      data[j * w + i] = (c[k] * (1 - a) + c[k + 1] * a) * (1 - b) + (c[k + cw] * (1 - a) + c[k + cw + 1] * a) * b;
    }
    this.ingest({ data, w, h });
  }

  /** Mask value (0..1) at screen coords: x mirrored like the display, y down. Bilinear. */
  sample(x: number, y: number) {
    const { data, w, h } = this.cpu;
    const fx = Math.min(w - 1.001, Math.max(0, (1 - x) * w - 0.5)), fy = Math.min(h - 1.001, Math.max(0, y * h - 0.5));
    const i = Math.floor(fx), j = Math.floor(fy), a = fx - i, b = fy - j;
    const v = (ii: number, jj: number) => data[jj * w + ii] / 255;
    return (v(i, j) * (1 - a) + v(i + 1, j) * a) * (1 - b) + (v(i, j + 1) * (1 - a) + v(i + 1, j + 1) * a) * b;
  }

  /**
   * Walk along the silhouette's outline, keeping just outside it (mask ≈ iso).
   * dir is the preferred direction of travel (screen coords); returns the traced points.
   */
  trace(start: Pt2, dir: Pt2, steps = 60, step = 0.012, iso = 0.2): Pt2[] {
    const out: Pt2[] = [];
    let x = start.x, y = start.y, dx = dir.x, dy = dir.y;
    const e = 0.008;
    for (let k = 0; k < steps; k++) {
      // gradient points into the body
      const A = this.aspect;
      const gx = (this.sample(x + e, y) - this.sample(x - e, y)) / (2 * e) / A;
      const gy = (this.sample(x, y + e) - this.sample(x, y - e)) / (2 * e);
      const gl = Math.hypot(gx, gy);
      if (gl < 0.05) {
        // no edge nearby: keep heading in the current direction
        x += (dx * step) / A; y += dy * step;
      } else {
        const nx = gx / gl, ny = gy / gl;
        let tx = -ny, ty = nx;
        if (tx * dx + ty * dy < 0) { tx = -tx; ty = -ty; }
        dx = dx * 0.6 + tx * 0.4; dy = dy * 0.6 + ty * 0.4;
        const dl = Math.hypot(dx, dy) || 1; dx /= dl; dy /= dl;
        x += (dx * step) / A; y += dy * step;
        // pull back to the iso-line: out of the body if inside, towards it if too far out
        const m = this.sample(x, y);
        x -= (nx * (m - iso) * 0.03) / A; y -= ny * (m - iso) * 0.03;
      }
      if (x < 0.01 || x > 0.99 || y < 0.01 || y > 0.99) break;
      out.push({ x, y });
    }
    return out;
  }

  /** Screen y of the top of the silhouette in the column at screen x, or null if the column is empty. */
  topAt(x: number, iso = 0.5): number | null {
    for (let k = 0; k <= 120; k++) {
      const y = k / 120;
      if (this.sample(x, y) > iso) return y;
    }
    return null;
  }

  /** Points on the left/right outline at a given screen height (y). */
  edgesAt(y: number, iso = 0.5): Pt2[] {
    const res: Pt2[] = [];
    let prev = this.sample(0.005, y) > iso;
    for (let i = 1; i <= 200; i++) {
      const x = i / 200;
      const cur = this.sample(x, y) > iso;
      if (cur !== prev) res.push({ x: x + (cur ? -0.012 : 0.012), y });
      prev = cur;
    }
    return res;
  }

  private stats() {
    const { data, w, h } = this.cpu;
    let n = 0, sx = 0, sy = 0, x0 = 1, x1 = 0, y0 = 1, y1 = 0;
    for (let j = 0; j < h; j += 2) for (let i = 0; i < w; i += 2) {
      if (data[j * w + i] < 128) continue;
      const x = 1 - (i + 0.5) / w, y = (j + 0.5) / h;
      n++; sx += x; sy += y;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
    const total = (w / 2) * (h / 2);
    this.present = n / total > 0.02;
    if (this.present) {
      this.centroid = { x: sx / n, y: sy / n };
      this.bbox = { x0, x1, y0, y1 };
    }
  }
}

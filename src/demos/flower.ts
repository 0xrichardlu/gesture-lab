import * as THREE from 'three';

/**
 * Realistic flowers: curved petals (cupped, tips curling outwards, ruffled edges),
 * translucency (more saturated when backlit), a velvety sheen, veins, real stamens and a shadow.
 * Three kinds: a cup-shaped five-petal flower, a rose with tight spiralling inner rings,
 * and a daisy with many narrow petals around a domed disc.
 */

export interface Palette { throat: string; base: string; tip: string; anther: string }
export type FlowerKind = 'cup' | 'rose' | 'daisy';

export const PALETTES: Record<FlowerKind, Palette[]> = {
  cup: [
    { throat: '#7a1d3c', base: '#d24b7c', tip: '#fbd3e1', anther: '#f2c14e' }, // pink
    { throat: '#8a3412', base: '#e2774a', tip: '#ffe2c8', anther: '#f6d06a' }, // peach
    { throat: '#3e2470', base: '#8b62c9', tip: '#ebe0fb', anther: '#f3d36b' }, // lilac
    { throat: '#6f6a2e', base: '#d9cfb2', tip: '#efe8d8', anther: '#f0b93a' }, // cream
  ],
  rose: [
    { throat: '#3d0610', base: '#a0162b', tip: '#e0475a', anther: '#f2c14e' }, // deep red
    { throat: '#6b1a35', base: '#e0809d', tip: '#fbd6e0', anther: '#f2c14e' }, // blush
    { throat: '#7a3a10', base: '#efa868', tip: '#fde3c4', anther: '#f2c14e' }, // apricot
  ],
  daisy: [
    { throat: '#c8b98a', base: '#e8e2d2', tip: '#f4f1e8', anther: '#e5a91f' }, // white
    { throat: '#b88a1a', base: '#efd36a', tip: '#f8eaa8', anther: '#d9781a' }, // lemon
    { throat: '#7c3a7a', base: '#c98fc7', tip: '#efd6ee', anther: '#e5a91f' }, // pale mauve
  ],
};
export const FLOWER_KINDS: FlowerKind[] = ['cup', 'cup', 'rose', 'daisy'];

const LIGHT = new THREE.Vector3(-0.4, 0.6, 0.7).normalize();

const petalVert = /* glsl */ `
varying vec2 vUv; varying vec3 vN; varying vec3 vV;
void main(){
  vUv = uv;
  vN = normalize(normalMatrix * normal);
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vV = normalize(-mv.xyz);
  gl_Position = projectionMatrix * mv;
}`;

const petalFrag = /* glsl */ `
uniform vec3 uThroat, uBase, uTip, uAmbient, uLight, uWiltC;
uniform float uAlpha, uWilt, uSeed;
varying vec2 vUv; varying vec3 vN; varying vec3 vV;

float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p){
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}

void main(){
  float u = vUv.x - 0.5;   // across, -0.5..0.5 (petal edges at ±0.5)
  float v = vUv.y;         // 0 = petal base, 1 = tip
  vec3 N = normalize(vN);
  if (!gl_FrontFacing) N = -N;
  vec3 V = normalize(vV);

  // Color: dark at the base -> mid -> pale at the tip
  vec3 c = mix(uBase, uTip, smoothstep(0.1, 0.95, v));
  c = mix(uThroat, c, smoothstep(0.0, 0.3, v));

  // Veins: fine lines fanning out from the base, fading towards the tip
  float fan = u / max(0.12, pow(v, 0.6));
  float wob = (noise(vec2(fan * 6.0, v * 4.0 + uSeed)) - 0.5) * 2.5;           // curved, unevenly spaced veins
  float vein = pow(abs(sin(fan * 30.0 + wob)), 18.0);
  vein *= 0.5 + 0.5 * noise(vec2(fan * 20.0, v * 9.0 + uSeed * 3.0));        // broken and uneven in strength
  c = mix(c, uBase * 0.78, vein * 0.16 * (1.0 - v * 0.75));
  c *= 1.0 - 0.1 * exp(-u * u * 300.0) * (1.0 - v);              // midrib
  c *= 0.93 + 0.14 * noise(vUv * vec2(16.0, 28.0) + uSeed * 7.0); // subtle mottling

  // Lighting: soft diffuse + translucency (more saturated when backlit) + velvet sheen
  float ndl = dot(N, uLight);
  float diff = ndl * 0.5 + 0.5;
  diff *= diff;
  float trans = pow(max(-ndl, 0.0), 1.3) * 0.8 + 0.18;
  vec3 col = c * (uAmbient * 0.45 + diff * 0.8) + c * c * trans * 0.9;
  col += vec3(1.0, 0.97, 0.95) * pow(1.0 - abs(dot(N, V)), 4.0) * 0.16;

  col = col / (1.0 + 0.3 * max(col.r, max(col.g, col.b)));  // soft shoulder: highlights never blow out
  col = mix(col, uWiltC * (0.4 + diff * 0.6), uWilt);
  float a = uAlpha * (0.97 - 0.15 * smoothstep(0.32, 0.5, abs(u)));  // thinner, slightly translucent edge
  gl_FragColor = vec4(col, a);
}`;

const shadowFrag = /* glsl */ `
uniform float uI; varying vec2 vUv;
void main(){
  float d = length(vUv - 0.5) * 2.0;
  gl_FragColor = vec4(0.0, 0.0, 0.0, exp(-d * d * 4.0) * uI);
}`;
const shadowVert = /* glsl */ `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;

function petalGeometry(seed: number) {
  const g = new THREE.PlaneGeometry(1, 1, 12, 22);
  const pos = g.attributes.position, uv = g.attributes.uv;
  for (let i = 0; i < pos.count; i++) {
    const u = uv.getX(i) - 0.5, v = uv.getY(i);
    // Outline: an ellipse narrowing at the base with a rounded tip; slight notches on the outer half
    const vv = v * 1.1;
    let w = 0.4 * Math.sqrt(Math.max(0, 1 - ((vv - 0.55) / 0.55) ** 2));
    w *= 1 + 0.07 * Math.sin(v * 13 + seed * 5) * THREE.MathUtils.smoothstep(v, 0.45, 1);
    const x = u * 2 * w;
    const au = Math.abs(2 * u);
    const cup = au * au * w * 0.38;                                     // sides curl up: cupped
    const arch = Math.sin(Math.PI * v) * 0.07;                           // lengthwise arch
    const curl = -((Math.max(v - 0.6, 0) / 0.4) ** 2) * 0.14;              // tip curls outwards
    const ruffle = Math.sin(v * 17 + seed * 3 + u * 5) * 0.028 * au ** 1.5 * v; // ruffled edge
    pos.setXYZ(i, x, v, cup + arch + curl + ruffle);
  }
  g.computeVertexNormals();
  return g;
}

/** Geometry and ambient light shared by every flower */
export class FlowerAssets {
  readonly petalGeos = [0, 1, 2].map((s) => petalGeometry(s * 1.7 + 0.3));
  readonly filamentGeo = new THREE.CylinderGeometry(0.0035, 0.005, 1, 5).translate(0, 0.5, 0);
  readonly antherGeo = new THREE.SphereGeometry(0.02, 8, 6).scale(1, 1.6, 1);
  readonly pistilGeo = new THREE.SphereGeometry(0.055, 16, 10).scale(1, 1, 0.6);
  readonly shadowGeo = new THREE.PlaneGeometry(1, 1);
  readonly discGeo = new THREE.SphereGeometry(0.16, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2).rotateX(Math.PI / 2).scale(1, 1, 0.45);
  readonly floretGeo = new THREE.SphereGeometry(0.014, 6, 4);
  /** Average color of the camera image (linear), shared by all petals */
  readonly ambient = { value: new THREE.Color(1, 1, 1) };

  dispose() {
    this.petalGeos.forEach((g) => g.dispose());
    this.filamentGeo.dispose(); this.antherGeo.dispose(); this.pistilGeo.dispose(); this.shadowGeo.dispose();
    this.discGeo.dispose(); this.floretGeo.dispose();
  }
}

const WILT = new THREE.Color('#6a5636');

interface PetalSlot { pivot: THREE.Object3D; petal: THREE.Mesh; ring: number; jitter: number }

export class FlowerModel {
  readonly group = new THREE.Group();
  readonly petals: THREE.Mesh[] = [];
  readonly shadow: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private slots: PetalSlot[] = [];
  private mats: THREE.ShaderMaterial[] = [];
  private stamens = new THREE.Group();
  private stamenMats: THREE.MeshStandardMaterial[] = [];
  private tiltX = (Math.random() - 0.5) * 0.8;
  private tiltY = (Math.random() - 0.5) * 0.8;
  private phase = Math.random() * 6;
  /** Petal angle (rotation.x) per ring when closed / fully open */
  private closedA: number[] = [];
  private openA: number[] = [];

  constructor(assets: FlowerAssets, pal: Palette, readonly kind: FlowerKind = 'cup') {
    const seed = Math.random() * 10;
    const mk = (shade: number) => {
      const m = new THREE.ShaderMaterial({
        vertexShader: petalVert, fragmentShader: petalFrag, transparent: true, side: THREE.DoubleSide,
        uniforms: {
          uThroat: { value: new THREE.Color(pal.throat) },
          uBase: { value: new THREE.Color(pal.base).multiplyScalar(shade) },
          uTip: { value: new THREE.Color(pal.tip).multiplyScalar(shade) },
          uAmbient: assets.ambient, uLight: { value: LIGHT }, uWiltC: { value: WILT },
          uAlpha: { value: 1 }, uWilt: { value: 0 }, uSeed: { value: seed },
        },
      });
      this.mats.push(m);
      return m;
    };
    const addPetal = (ring: number, angle: number, mat: THREE.ShaderMaterial, sx: number, sy: number, z: number, start = 0) => {
      const pivot = new THREE.Object3D();
      pivot.rotation.z = angle;
      const petal = new THREE.Mesh(assets.petalGeos[(Math.random() * 3) | 0], mat);
      petal.scale.set(sx, sy, sy);
      petal.position.set(0, start, z); // daisy petals start at the rim of the disc
      petal.renderOrder = 3;
      pivot.add(petal);
      this.group.add(pivot);
      this.slots.push({ pivot, petal, ring, jitter: Math.random() });
      this.petals.push(petal);
    };
    const jit = () => (Math.random() - 0.5) * 0.15;

    if (kind === 'rose') {
      // Rings from outside in, each rotated by the golden angle; inner rings stay tightly cupped
      const rings = [[5, 1.0], [5, 0.84], [4, 0.66], [4, 0.5], [3, 0.36]] as const;
      rings.forEach(([n, sc], r) => {
        const mat = mk(1 - r * 0.07);
        for (let i = 0; i < n; i++) {
          const s = sc * (0.92 + Math.random() * 0.14);
          addPetal(r, (i / n) * Math.PI * 2 + r * 2.4 + jit(), mat, s * 1.05, s * 0.9, r * 0.012);
        }
        this.closedA.push(1.45);
        this.openA.push([0.3, 0.75, 1.05, 1.25, 1.38][r]);
      });
    } else if (kind === 'daisy') {
      // Many narrow, nearly flat petals in two offset rings
      const n = 14 + ((Math.random() * 5) | 0);
      for (const r of [0, 1]) {
        const mat = mk(r ? 0.93 : 1);
        for (let i = 0; i < n; i++) {
          const s = (r ? 0.92 : 1) * (0.94 + Math.random() * 0.12);
          addPetal(r, ((i + r * 0.5) / n) * Math.PI * 2 + jit() * 0.5, mat, s * 0.34, s * 0.95, r * 0.008, 0.1);
        }
        this.closedA.push(1.35);
        this.openA.push(r ? 0.2 : 0.06);
      }
    } else {
      // Outer ring + an inner ring offset by half a petal, smaller and opening less
      const n = 5 + ((Math.random() * 2) | 0);
      for (const r of [0, 1]) {
        const mat = mk(r ? 0.94 : 1);
        for (let i = 0; i < n; i++) {
          const s = (r ? 0.78 : 1) * (0.92 + Math.random() * 0.16);
          addPetal(r, ((i + r * 0.5) / n) * Math.PI * 2 + jit(), mat, s * (0.9 + Math.random() * 0.2), s, r * 0.012);
        }
      }
      this.closedA.push(1.3, 1.42);
      this.openA.push(0.16, 0.42);
    }

    if (kind === 'daisy') {
      // Domed disc covered in tiny florets arranged on a sunflower (Fibonacci) spiral
      const discMat = new THREE.MeshStandardMaterial({ color: new THREE.Color(pal.anther).multiplyScalar(0.55), roughness: 0.9, transparent: true });
      const floMat = new THREE.MeshStandardMaterial({ color: pal.anther, roughness: 0.8, transparent: true });
      this.stamenMats.push(discMat, floMat);
      const disc = new THREE.Mesh(assets.discGeo, discMat);
      disc.position.z = 0.03;
      const K = 90;
      const flo = new THREE.InstancedMesh(assets.floretGeo, floMat, K);
      const m = new THREE.Matrix4();
      for (let i = 0; i < K; i++) {
        const r = Math.sqrt((i + 0.5) / K) * 0.15, a = i * 2.39996;
        const z = 0.03 + Math.sqrt(Math.max(0, 1 - (r / 0.16) ** 2)) * 0.072;
        const sc = 0.7 + (r / 0.15) * 0.6;
        m.makeScale(sc, sc, sc).setPosition(Math.cos(a) * r, Math.sin(a) * r, z);
        flo.setMatrixAt(i, m);
      }
      this.stamens.add(disc, flo);
    } else if (kind === 'cup') {
      // Stamens: a pistil plus a ring of filaments and anthers
      const pistilMat = new THREE.MeshStandardMaterial({ color: '#b7c46a', roughness: 0.6, transparent: true });
      const filMat = new THREE.MeshStandardMaterial({ color: '#f3ead0', roughness: 0.7, transparent: true });
      const antMat = new THREE.MeshStandardMaterial({ color: pal.anther, roughness: 0.85, transparent: true });
      this.stamenMats.push(pistilMat, filMat, antMat);
      const pistil = new THREE.Mesh(assets.pistilGeo, pistilMat);
      pistil.position.z = 0.04;
      this.stamens.add(pistil);
      const K = 16;
      const fil = new THREE.InstancedMesh(assets.filamentGeo, filMat, K);
      const ant = new THREE.InstancedMesh(assets.antherGeo, antMat, K);
      const m = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), sc = new THREE.Vector3();
      for (let i = 0; i < K; i++) {
        const a = (i / K) * Math.PI * 2 + Math.random() * 0.3;
        const len = 0.13 + Math.random() * 0.05;
        const lean = 0.5 + Math.random() * 0.35; // tilt outwards from vertical
        // Filament: first tip it over around x (stand it up along +z, then lean out), then rotate around z to its azimuth
        const qz = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), a - Math.PI / 2);
        const qx = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2 - lean);
        q.copy(qz).multiply(qx);
        m.compose(p.set(0, 0, 0.03), q, sc.set(1, len, 1));
        fil.setMatrixAt(i, m);
        const tip = new THREE.Vector3(0, len, 0).applyQuaternion(q).add(p);
        m.compose(tip, q, sc.set(1, 1, 1));
        ant.setMatrixAt(i, m);
      }
      this.stamens.add(fil, ant);
    }
    this.stamens.renderOrder = 4;
    this.group.add(this.stamens);

    this.shadow = new THREE.Mesh(assets.shadowGeo, new THREE.ShaderMaterial({
      vertexShader: shadowVert, fragmentShader: shadowFrag, transparent: true, depthWrite: false, depthTest: false,
      uniforms: { uI: { value: 0 } },
    }));
    this.shadow.renderOrder = 1.8;
  }

  /** o = openness, 0 (bud) .. 1 (full bloom); size = current world size */
  update(o: number, time: number, size: number, x: number, y: number) {
    this.group.position.set(x, y, 0.15);
    this.group.scale.setScalar(size);
    this.group.rotation.set(this.tiltX + Math.sin(time * 0.8 + this.phase) * 0.06, this.tiltY + Math.cos(time * 0.7 + this.phase) * 0.06, 0);
    for (const { petal, ring, jitter } of this.slots) {
      // As a bud the petals stand almost upright and wrap each other; in bloom they spread out.
      // Inner rings open later and less.
      const open = Math.min(1, Math.max(0, o * (1 + ring * 0.15) - ring * 0.12));
      petal.rotation.x = THREE.MathUtils.lerp(this.closedA[ring], this.openA[ring], open)
        + Math.sin(time * 1.6 + jitter * 6) * 0.03 * open;
    }
    this.stamens.scale.setScalar(THREE.MathUtils.lerp(this.kind === 'daisy' ? 0.7 : 0.35, 1, Math.min(1, o)));
    this.shadow.position.set(x + size * 0.12, y - size * 0.16, 0.02);
    this.shadow.scale.setScalar(size * THREE.MathUtils.lerp(0.9, 2.3, Math.min(1, o)));
  }

  /** Extra swing on top of update(): rz turns the head in the picture plane, rx nods it */
  nudge(rz: number, rx: number) {
    this.group.rotation.z += rz;
    this.group.rotation.x += rx;
  }

    setFade(alpha: number, wilt: number) {
    for (const m of this.mats) { m.uniforms.uAlpha.value = alpha; m.uniforms.uWilt.value = wilt; }
    for (const m of this.stamenMats) m.opacity = alpha;
    this.shadow.material.uniforms.uI.value = 0.32 * alpha * (1 - wilt * 0.5);
  }

  dispose() {
    this.mats.forEach((m) => m.dispose());
    this.stamenMats.forEach((m) => m.dispose());
    this.shadow.material.dispose();
  }
}

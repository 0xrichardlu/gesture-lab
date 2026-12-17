import * as THREE from 'three';
import type { Frame, Hand } from '../core/gestures';
import type { Demo, DemoCtx } from './types';
import { burstOrbit, ClapDetector, fadeWellStrength, gravityStrengthForGesture, stepOrbit, type GravityWell, type OrbitParticles } from './orbit-physics';
import { advanceOrbitGame, awardOrbitBonus, collectOrbitShard, createOrbitGameState, damageOrbitCore, type OrbitGameState } from './orbit-game';

/*
 * Orbit: a star sits in your room and bends it. Everything here acts on the real camera picture:
 * the star, your palms and the void shards are gravitational lenses that warp the video (and your
 * silhouette, when the lens is in front of you), their light falls on the room and wraps your edge,
 * and the room is graded to night so the light reads as the only source. The stardust is an
 * accretion disk: hot white-gold near the star, cooling to violet and blue, brighter on the side
 * that moves toward you, and the half below the star passes in front of you.
 */

const PARTICLE_COUNT = 1200;
const MAX_HANDS = 2;
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
const CAMERA_DISTANCE = 10;
const LIGHT_DIV = 4;

// Lens slots: 0 = star, 1-2 = hands, 3-6 = void shards
const N_LENS = 8;
const STAR_LENS_R = 0.085;   // Einstein radius in frame heights
const HAND_LENS_R = 0.06;
const VOID_LENS_R = 0.036;
const STAR_QUAD = 0.44;      // star sprite size in frame heights
// Where the star sits on screen: off to one side, in the room behind you, not behind your face
const CX = 0.7, CY = 0.32;
const OPEN_LIGHT = new THREE.Color(0.55, 0.85, 1.1);
const FIST_LIGHT = new THREE.Color(0.75, 0.42, 1.1);

type ShardKind = 'star' | 'void';
interface GameShard {
  kind: ShardKind;
  x: number; y: number; z: number;
  vx: number; vy: number;
  phase: number;
  sprite: THREE.Mesh;
  glow: THREE.Mesh | null;
}

const BEST_SCORE_KEY = 'gesture-lab-orbit-best';
const readBestScore = () => {
  try { return Math.max(0, Number(localStorage.getItem(BEST_SCORE_KEY)) || 0); }
  catch { return 0; }
};
const saveBestScore = (score: number) => {
  try { localStorage.setItem(BEST_SCORE_KEY, String(Math.max(0, Math.floor(score)))); }
  catch { /* private browsing can disable storage; the round still works */ }
};

// ---------------------------------------------------------------------------------------------
// Background hooks: lens warp + night grade (added to the shared video shader through setBgHooks)

const LENS_HEAD = /* glsl */ `
#define N_LENS ${N_LENS}
uniform vec4 uLens[N_LENS];   // screen x, y (y up), Einstein radius (frame heights), signed mass
uniform vec4 uLensK[N_LENS];  // dark core, ring glow, front (1 = also bends the person), -
uniform vec4 uShock;          // x, y, radius, amplitude
uniform float uAspect, uHurt, uTime, uNight;
`;

const LENS_WARP = /* glsl */ `
  vec2 q = vec2(1.0 - vUv.x, vUv.y);  // the plane is mirrored: screen x = 1 - u
  vec2 disp = vec2(0.0);
  float ringGlow = 0.0, dark = 0.0;
  for (int i = 0; i < N_LENS; i++) {
    vec4 L = uLens[i];
    if (L.z <= 0.0) continue;
    vec4 K = uLensK[i];
    if (uCut > 0.5 && K.z < 0.5) continue;  // a lens behind you does not bend you
    vec2 d = (q - L.xy) * vec2(uAspect, 1.0);
    float r2 = dot(d, d), R2 = L.z * L.z;
    // Thin point lens (source = image - R^2/r), softened in the middle, faded out by ~6 R
    disp += d * (L.w * R2 / (r2 + R2 * 0.12)) * exp(-r2 / (R2 * 36.0));
    float r = sqrt(r2);
    float x = (r - L.z) / (L.z * 0.16);
    ringGlow += K.y * abs(L.w) * exp(-x * x);
    dark = max(dark, K.x * (1.0 - smoothstep(L.z * 0.32, L.z * 0.78, r)));
  }
  {
    // Supernova shock: a travelling refraction ripple
    vec2 d = (q - uShock.xy) * vec2(uAspect, 1.0);
    float r = length(d) + 1e-4;
    float x = (r - uShock.z) / 0.05;
    float g = exp(-x * x);
    disp += d / r * uShock.w * x * g;
    ringGlow += uShock.w * 14.0 * g;
  }
  disp += uHurt * 0.005 * vec2(sin(uTime * 71.0), cos(uTime * 53.0));
  vec2 dq = disp / vec2(uAspect, 1.0);
  vec2 qs = q - dq;
  uv = clamp(vec2(1.0 - qs.x, qs.y), 0.001, 0.999);
  // A little dispersion where the light is bent hardest
  vec2 qR = q - dq * 1.045, qB = q - dq * 0.955;
  vec2 uvR = clamp(vec2(1.0 - qR.x, qR.y), 0.001, 0.999), uvB = clamp(vec2(1.0 - qB.x, qB.y), 0.001, 0.999);
`;

const LENS_POST = /* glsl */ `
  if (dot(dq, dq) > 2.5e-7) {
    vec3 cR = clarity(texture2D(uVideo, uvR).rgb), cB = clarity(texture2D(uVideo, uvB).rgb);
    col.r += (cR.r - c.r) * (uDim + l.r);
    col.b += (cB.b - c.b) * (uDim + l.b);
  }
  // The Einstein ring is where the room is magnified most, so it brightens
  col *= 1.0 + min(ringGlow, 2.0) * 0.6;
  col *= 1.0 - dark;
  // Night grade: shadows sink to deep navy (not grey), the lit parts keep their own colour
  float lum = dot(col, vec3(0.2126, 0.7152, 0.0722));
  vec3 navy = lum * vec3(0.5, 0.7, 1.45);
  col = mix(col, navy, uNight * 0.85 * (1.0 - smoothstep(0.03, 0.3, lum)));
  col *= mix(1.0, 0.8, uNight * (1.0 - smoothstep(0.0, 0.25, lum)));  // deeper blacks
  // The room fades into space toward the edges
  vec2 v = (q - 0.5) * vec2(uAspect, 1.0) * vec2(0.78, 1.0);
  col *= mix(1.0, 1.0 - 0.7 * uNight, smoothstep(0.18, 0.8, length(v)));
  col = mix(col, col * vec3(1.4, 0.68, 0.72), uHurt * 0.65);
`;

// ---------------------------------------------------------------------------------------------
// Stardust (accretion disk)

const PARTICLE_VERT = /* glsl */ `
attribute float aSize, aTemp, aEnergy, aLayer;
attribute vec2 aVelocity;
uniform float uPointScale, uLayer, uFlash;
varying float vTemp, vEnergy, vSpeed;
varying vec2 vVelocity;
void main() {
  vTemp = aTemp;
  vEnergy = aEnergy * (1.0 + uFlash * 1.5);
  vVelocity = aVelocity;
  vSpeed = min(length(aVelocity), 2.8);
  if (uLayer >= 0.0 && abs(aLayer - uLayer) > 0.5) {
    gl_PointSize = 0.0;
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = clamp(uPointScale * aSize * (0.8 + aTemp * 0.5) * (1.0 + vSpeed * 0.1) * (10.0 / -mv.z), 1.0, 48.0);
  gl_Position = projectionMatrix * mv;
}`;

const TEMP_GLSL = /* glsl */ `
vec3 diskColor(float t, vec2 vel) {
  vec3 blue = vec3(0.3, 0.52, 1.25), violet = vec3(0.78, 0.42, 1.08);
  vec3 amber = vec3(1.45, 0.7, 0.26), hot = vec3(1.65, 1.42, 1.12);
  vec3 c = mix(blue, violet, smoothstep(0.0, 0.3, t));
  c = mix(c, amber, smoothstep(0.32, 0.66, t));
  c = mix(c, hot, smoothstep(0.72, 1.0, t));
  // Doppler beaming: the side moving toward you is brighter and bluer, the other dimmer and redder
  float D = clamp(-vel.y * 1.1, -1.0, 1.0);
  c *= 1.0 + 0.55 * D;
  c *= mix(vec3(1.0), D > 0.0 ? vec3(0.82, 0.96, 1.25) : vec3(1.2, 0.84, 0.68), abs(D) * 0.6);
  return c;
}`;

const PARTICLE_FRAG = /* glsl */ `
varying float vTemp, vEnergy, vSpeed;
varying vec2 vVelocity;
${TEMP_GLSL}
void main() {
  vec2 q = (gl_PointCoord - 0.5) * 2.0;
  vec2 dir = normalize(vVelocity + vec2(0.0001, 0.0002));
  vec2 side = vec2(-dir.y, dir.x);
  float along = dot(q, dir), across = dot(q, side);
  float stretch = 1.0 + min(vSpeed, 2.0) * 0.6;
  float d = length(vec2(along / stretch, across * 1.3));
  float core = exp(-d * d * 11.0);
  float halo = exp(-d * d * 3.5) * 0.3;
  float alpha = (core + halo) * vEnergy * smoothstep(1.0, 0.7, d);
  gl_FragColor = vec4(diskColor(vTemp, vVelocity) * alpha, alpha);
}`;

const PARTICLE_LIGHT_FRAG = /* glsl */ `
varying float vTemp, vEnergy, vSpeed;
varying vec2 vVelocity;
${TEMP_GLSL}
void main() {
  vec2 q = (gl_PointCoord - 0.5) * 2.0;
  float g = exp(-dot(q, q) * 3.0);
  // Only the hot inner disk (and fresh burst sparks) is bright enough to light the room
  gl_FragColor = vec4(diskColor(vTemp, vVelocity) * g * vEnergy * 0.07 * vTemp * vTemp, 1.0);
}`;

// ---------------------------------------------------------------------------------------------
// Sprites (camera-facing quads)

const QUAD_VERT = /* glsl */ `varying vec2 vP; void main(){ vP = uv * 2.0 - 1.0; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;

const NOISE_GLSL = /* glsl */ `
float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p){
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
float fbm(vec2 p){ float s = 0.0, a = 0.5; for (int i = 0; i < 4; i++) { s += a * noise(p); p = p * 2.03 + 7.1; a *= 0.5; } return s; }`;

// The star: a small white-hot core, a warm limb, slow corona filaments and a thin photon ring
const STAR_FRAG = /* glsl */ `
uniform float uTime, uRing, uFlash;
varying vec2 vP;
${NOISE_GLSL}
void main(){
  float r = length(vP);
  if (r > 1.0) discard;
  vec2 dir = vP / max(r, 1e-4);
  float core = exp(-pow(r / 0.07, 2.0)) * 3.2;
  float limb = exp(-pow(r / 0.15, 2.0)) * 0.85;
  // Filaments: noise stretched along the radius, drifting outward
  float n = fbm(dir * 2.6 + vec2(r * 1.4 - uTime * 0.07, uTime * 0.03));
  float fil = fbm(vec2(atan(dir.y, abs(dir.x) + 1e-4) * 5.0, r * 2.0 - uTime * 0.12));
  float corona = pow(n * 0.6 + fil * 0.6, 3.0) * exp(-r * 5.0) * 1.6 * smoothstep(0.05, 0.13, r);
  float ring = exp(-pow((r - uRing) / 0.014, 2.0)) * 0.22;
  vec3 col = vec3(1.75, 1.5, 1.2) * core + vec3(1.35, 0.8, 0.38) * limb + vec3(1.25, 0.56, 0.22) * corona
           + vec3(1.0, 0.78, 0.55) * ring;
  col *= 1.0 + uFlash * 0.8;
  gl_FragColor = vec4(col * smoothstep(1.0, 0.8, r), 1.0);
}`;

// A palm well: open = a thin cool ring of captured light, fist = a violet rim around a dark core
const WELL_FRAG = /* glsl */ `
uniform float uS, uTime, uRing;
varying vec2 vP;
${NOISE_GLSL}
void main(){
  float r = length(vP);
  if (r > 1.0) discard;
  float s = abs(uS);
  float a = atan(vP.y, vP.x);
  float flicker = 0.75 + 0.5 * noise(vec2(a * 3.0 + uTime * (uS > 0.0 ? 2.2 : -1.6), uTime * 0.7));
  float ring = exp(-pow((r - uRing) / 0.03, 2.0)) * flicker;
  float inner = exp(-pow(r / 0.16, 2.0)) * 0.35;
  vec3 tint = uS > 0.0 ? vec3(0.62, 0.95, 1.45) : vec3(0.95, 0.42, 1.35);
  vec3 col = tint * (ring * 0.6 + (uS > 0.0 ? inner : 0.0)) * min(s / 1.8, 1.2);
  gl_FragColor = vec4(col * smoothstep(1.0, 0.85, r), 1.0);
}`;

// Cyan star shard: a twinkling glint with four diffraction spikes
const GLINT_FRAG = /* glsl */ `
uniform float uPhase;
varying vec2 vP;
void main(){
  float r = length(vP);
  float c = cos(uPhase * 0.3), s = sin(uPhase * 0.3);
  vec2 p = mat2(c, -s, s, c) * vP;
  float spikes = exp(-abs(p.x) * 46.0) * exp(-abs(p.y) * 3.2) + exp(-abs(p.y) * 46.0) * exp(-abs(p.x) * 3.2);
  float core = exp(-r * r * 260.0) * 2.4 + exp(-r * r * 30.0) * 0.28;
  float tw = 0.75 + 0.25 * sin(uPhase * 2.7);
  vec3 col = vec3(0.75, 1.15, 1.6) * (core + spikes * 0.7 * tw);
  gl_FragColor = vec4(col * smoothstep(1.0, 0.7, r), 1.0);
}`;

// Void shard: a tiny black hole. The darkness and bending come from the background lens; this adds the
// hot, flickering photon ring around it.
const VOID_FRAG = /* glsl */ `
uniform float uPhase, uRing;
varying vec2 vP;
void main(){
  float r = length(vP);
  if (r > 1.0) discard;
  float a = atan(vP.y, vP.x);
  float beam = 0.55 + 0.45 * cos(a - uPhase);  // one side brighter, turning
  float ring = exp(-pow((r - uRing) / 0.05, 2.0)) * beam;
  float haze = exp(-pow((r - uRing) / 0.22, 2.0)) * 0.12;
  vec3 col = vec3(1.25, 0.38, 0.95) * ring * 0.9 + vec3(0.7, 0.25, 0.9) * haze;
  gl_FragColor = vec4(col * smoothstep(1.0, 0.85, r), 1.0);
}`;

// Soft light for the light buffer
const GLOW_FRAG = /* glsl */ `
uniform vec3 uColor; uniform float uI;
varying vec2 vP;
void main(){ float g = exp(-dot(vP, vP) * 4.0); gl_FragColor = vec4(uColor * g * uI, 1.0); }`;

const additive = (fragmentShader: string, uniforms: Record<string, THREE.IUniform>, vertexShader = QUAD_VERT) => new THREE.ShaderMaterial({
  vertexShader, fragmentShader, uniforms,
  transparent: true, depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false,
});

interface HandWell extends GravityWell { id: string | null; releaseElapsed: number; releaseStrength: number }

export function orbit(): Demo {
  let ctx!: DemoCtx;
  const particles: OrbitParticles = {
    x: new Float32Array(PARTICLE_COUNT),
    y: new Float32Array(PARTICLE_COUNT),
    vx: new Float32Array(PARTICLE_COUNT),
    vy: new Float32Array(PARTICLE_COUNT),
    phase: new Float32Array(PARTICLE_COUNT),
  };
  const position = new Float32Array(PARTICLE_COUNT * 3);
  const velocity = new Float32Array(PARTICLE_COUNT * 2);
  const size = new Float32Array(PARTICLE_COUNT);
  const temp = new Float32Array(PARTICLE_COUNT);
  const energy = new Float32Array(PARTICLE_COUNT);
  const baseEnergy = new Float32Array(PARTICLE_COUNT);
  const layer = new Float32Array(PARTICLE_COUNT);
  const burstEnergy = new Float32Array(PARTICLE_COUNT);
  const wells: HandWell[] = [
    { id: null, x: 0, y: 0, strength: 0, releaseElapsed: 0, releaseStrength: 0 },
    { id: null, x: 0, y: 0, strength: 0, releaseElapsed: 0, releaseStrength: 0 },
  ];
  const activeWells: GravityWell[] = [];
  const slotUsed = [false, false];
  const pinchState = new Map<string, boolean>();
  let clap = new ClapDetector();
  const pointGeo = new THREE.BufferGeometry();
  const quadGeo = new THREE.PlaneGeometry(1, 1);
  const materials: THREE.Material[] = [];
  const track = <M extends THREE.Material>(m: M) => { materials.push(m); return m; };

  // Shared background uniforms
  const lensU = Array.from({ length: N_LENS }, () => new THREE.Vector4(0, 0, 0, 0));
  const lensK = Array.from({ length: N_LENS }, () => new THREE.Vector4(0, 0, 0, 0));
  const bgU = {
    uLens: { value: lensU },
    uLensK: { value: lensK },
    uShock: { value: new THREE.Vector4(0.5, 0.5, 0, 0) },
    uAspect: { value: 16 / 9 },
    uHurt: { value: 0 },
    uTime: { value: 0 },
    uNight: { value: 1 },
  };

  const lightScene = new THREE.Scene();
  let lightRT: THREE.WebGLRenderTarget | null = null;
  const pointScale = { value: 6 };
  const lightPointScale = { value: 24 };
  let flashUniform: { value: number } = { value: 0 };
  let starMat!: THREE.ShaderMaterial;
  let star!: THREE.Mesh;
  let starGlow!: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  let burstGlow!: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  let wellSprites: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>[] = [];
  let wellGlows: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>[] = [];
  let worldH = 1;
  let sceneRef: THREE.Scene | null = null;
  let burstAt = -Infinity;
  let burstX = 0.5, burstY = 0.5;
  let burstSource = '';
  let pendingClick: { x: number; y: number } | null = null;
  let clickTarget: HTMLElement | null = null;
  const worldPosition = new THREE.Vector3();
  const shards: GameShard[] = [];
  let bestScore = readBestScore();
  let game: OrbitGameState = createOrbitGameState(bestScore);
  let nextStarAt = 0.8;
  let nextVoidAt = 2.4;
  let gameTimeLast = Number.NaN;
  let damageFlash = 0;
  let randomSeed = 0x71a4d39b;
  const onCanvasClick = (event: MouseEvent) => {
    if (!clickTarget) return;
    const rect = clickTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    pendingClick = {
      x: (event.clientX - rect.left) / rect.width,
      y: (event.clientY - rect.top) / rect.height,
    };
  };

  const random = () => {
    randomSeed ^= randomSeed << 13;
    randomSeed ^= randomSeed >>> 17;
    randomSeed ^= randomSeed << 5;
    return (randomSeed >>> 0) / 0x100000000;
  };

  /** A camera-facing quad of `h` frame heights at screen (x, y) and depth z */
  const placeQuad = (m: THREE.Object3D, x: number, y: number, z: number, h: number) => {
    ctx.stage.toWorld(x, y, m.position, z);
    m.scale.setScalar(h * worldH * (CAMERA_DISTANCE - z) / CAMERA_DISTANCE);
  };

  const makeGlow = (color: THREE.Color) => {
    const m = new THREE.Mesh(quadGeo, track(additive(GLOW_FRAG, { uColor: { value: color }, uI: { value: 0 } })));
    m.frustumCulled = false;
    lightScene.add(m);
    return m;
  };

  const makeShard = (kind: ShardKind, x: number, y: number, z: number): GameShard => {
    const mat = track(kind === 'star'
      ? additive(GLINT_FRAG, { uPhase: { value: 0 } })
      : additive(VOID_FRAG, { uPhase: { value: 0 }, uRing: { value: 0.42 } }));
    const sprite = new THREE.Mesh(quadGeo, mat);
    sprite.frustumCulled = false;
    sprite.renderOrder = kind === 'void' || z <= 0 ? 1 : 3;
    const glow = kind === 'star' ? makeGlow(new THREE.Color(0.5, 0.85, 1.2)) : null;
    return { kind, x, y, z, vx: 0, vy: 0, phase: random() * Math.PI * 2, sprite, glow };
  };

  const removeShard = (index: number) => {
    const [shard] = shards.splice(index, 1);
    if (!shard) return;
    sceneRef?.remove(shard.sprite);
    (shard.sprite.material as THREE.Material).dispose();
    if (shard.glow) { lightScene.remove(shard.glow); (shard.glow.material as THREE.Material).dispose(); }
  };

  const syncBestScore = () => {
    if (game.bestScore > bestScore) {
      bestScore = game.bestScore;
      saveBestScore(bestScore);
    }
  };

  const clearHazardsNear = (x: number, y: number, radius: number) => {
    let cleared = 0;
    for (let i = shards.length - 1; i >= 0; i--) {
      const shard = shards[i];
      if (shard.kind !== 'void') continue;
      const distance = Math.hypot((shard.x - x) * ctx.stage.aspect, shard.y - y);
      if (distance > radius) continue;
      removeShard(i);
      cleared++;
    }
    if (cleared) {
      awardOrbitBonus(game, cleared * 25);
      syncBestScore();
    }
  };

  const emitSupernova = (x: number, y: number, time: number, source: string) => {
    burstOrbit(particles, (x - CX) * ctx.stage.aspect, CY - y, 2.25);
    burstAt = time;
    burstX = x;
    burstY = y;
    burstSource = source;
    // Hottest near the blast, a little uneven, so the disk flares instead of lighting up as a grid
    const bx = (x - CX) * ctx.stage.aspect, by = CY - y;
    for (let i = 0; i < PARTICLE_COUNT; i++) {
      const d2 = (particles.x[i] - bx) ** 2 + (particles.y[i] - by) ** 2;
      burstEnergy[i] = Math.max(burstEnergy[i], 1.8 * Math.exp(-d2 / 0.18) * (0.35 + 0.65 * jitter[(i * 7) % PARTICLE_COUNT]));
    }
    clearHazardsNear(x, y, 0.42);
  };

  const triggerBurst = (x: number, y: number, time: number, source: string) => {
    if (!clap.trigger(time)) return false;
    emitSupernova(x, y, time, source);
    return true;
  };

  const spawnShard = (kind: ShardKind) => {
    const edge = Math.floor(random() * 4);
    const x = edge < 2 ? (edge === 0 ? 0.04 : 0.96) : 0.08 + random() * 0.84;
    const y = edge >= 2 ? (edge === 2 ? 0.08 : 0.92) : 0.12 + random() * 0.76;
    const z = kind === 'star' ? -1.8 + random() * 3.2 : -2.4 + random() * 1.4;
    const shard = makeShard(kind, x, y, z);
    const target = kind === 'void' && ctx.stage.body.present ? ctx.stage.body.centroid : { x: 0.5, y: 0.5 };
    if (kind === 'void') {
      const dx = (target.x - x) * ctx.stage.aspect, dy = target.y - y;
      const d = Math.hypot(dx, dy) || 1;
      shard.vx = dx / d / ctx.stage.aspect * (0.045 + game.elapsed * 0.0007);
      shard.vy = dy / d * (0.045 + game.elapsed * 0.0007);
    } else {
      shard.vx = (0.5 - x) * 0.018 + (random() - 0.5) * 0.025;
      shard.vy = (0.5 - y) * 0.018 + (random() - 0.5) * 0.025;
    }
    shards.push(shard);
    sceneRef?.add(shard.sprite);
  };

  const updateShardWorld = (dt: number, hands: readonly Hand[]) => {
    const body = ctx.stage.body;
    const core = body.present ? body.centroid : { x: 0.5, y: 0.5 };
    for (let i = shards.length - 1; i >= 0; i--) {
      const shard = shards[i];
      let removed = false;
      const stepCount = Math.max(1, Math.ceil(dt / 0.04));
      const step = dt / stepCount;
      for (let s = 0; s < stepCount; s++) {
        if (game.phase !== 'playing' || step <= 0) break;
        for (let h = 0; h < Math.min(hands.length, MAX_HANDS); h++) {
          const hand = hands[h];
          if (hand.gesture !== 'open' && hand.gesture !== 'fist') continue;
          const dx = (hand.palm.x - shard.x) * ctx.stage.aspect;
          const dy = hand.palm.y - shard.y;
          const d2 = dx * dx + dy * dy;
          if (d2 > 0.72) continue;
          const sign = hand.gesture === 'open' ? 1 : -1;
          const force = sign * 0.92 * Math.exp(-d2 / 0.19) / Math.sqrt(d2 + 0.012);
          shard.vx += (dx / ctx.stage.aspect) * force * step;
          shard.vy += dy * force * step;
        }

        if (shard.kind === 'void') {
          const dx = (core.x - shard.x) * ctx.stage.aspect;
          const dy = core.y - shard.y;
          const d = Math.hypot(dx, dy) || 1;
          const pull = 0.035 + game.elapsed * 0.00055;
          shard.vx += dx / d / ctx.stage.aspect * pull * step;
          shard.vy += dy / d * pull * step;
        }

        const speed = Math.hypot(shard.vx * ctx.stage.aspect, shard.vy);
        const maxSpeed = 0.32;
        if (speed > maxSpeed) { shard.vx *= maxSpeed / speed; shard.vy *= maxSpeed / speed; }
        const damping = Math.exp(-step * 0.18);
        shard.vx *= damping; shard.vy *= damping;
        shard.x += shard.vx * step;
        shard.y += shard.vy * step;

        if (shard.kind === 'star') {
          for (let h = 0; h < Math.min(hands.length, MAX_HANDS); h++) {
            const hand = hands[h];
            if (hand.gesture !== 'open') continue;
            if (Math.hypot((hand.palm.x - shard.x) * ctx.stage.aspect, hand.palm.y - shard.y) <= 0.075) {
              collectOrbitShard(game);
              syncBestScore();
              removed = true;
              break;
            }
          }
        } else {
          const overlap = shard.z <= 0 && (body.present
            ? body.sample(shard.x, shard.y) >= 0.5
            : Math.hypot((shard.x - core.x) * ctx.stage.aspect, shard.y - core.y) <= 0.055);
          if (overlap) {
            if (damageOrbitCore(game)) damageFlash = 1;
            syncBestScore();
            removed = true;
          }
        }

        if (removed || shard.x < -0.08 || shard.x > 1.08 || shard.y < -0.08 || shard.y > 1.08) {
          removed = true;
          break;
        }
      }
      if (removed) { removeShard(i); continue; }
      shard.phase += dt * (shard.kind === 'star' ? 1.8 : -1.35);
    }
  };

  /** Sprites, glows and lens slots for the shards (runs every frame, also between rounds) */
  const drawShards = () => {
    let voidSlot = 3;
    for (let i = 3; i < N_LENS; i++) lensU[i].z = 0;
    for (const shard of shards) {
      const mat = shard.sprite.material as THREE.ShaderMaterial;
      mat.uniforms.uPhase.value = shard.phase;
      if (shard.kind === 'star') {
        placeQuad(shard.sprite, shard.x, shard.y, shard.z, 0.13);
        if (shard.glow) {
          placeQuad(shard.glow, shard.x, shard.y, 0, 0.3);
          (shard.glow.material as THREE.ShaderMaterial).uniforms.uI.value = 0.55 + 0.2 * Math.sin(shard.phase * 2.7);
        }
      } else {
        // The ring sits at the lens's Einstein radius: quad half-size = VOID_LENS_R / 0.42
        placeQuad(shard.sprite, shard.x, shard.y, 0, (VOID_LENS_R / 0.42) * 2);
        if (voidSlot < N_LENS) {
          lensU[voidSlot].set(shard.x, 1 - shard.y, VOID_LENS_R, 1);
          lensK[voidSlot].set(0.92, 0.6, 0, 0);
          voidSlot++;
        }
      }
    }
  };

  const handPoint = (hand: Hand) => ({
    x: (hand.palm.x - CX) * ctx.stage.aspect,
    y: CY - hand.palm.y,
  });

  const smoothWell = (well: HandWell, x: number, y: number, strength: number, dt: number) => {
    const posAlpha = 1 - Math.exp(-dt * 14);
    const strengthAlpha = 1 - Math.exp(-dt * 10);
    well.x += (x - well.x) * posAlpha;
    well.y += (y - well.y) * posAlpha;
    well.strength += (strength - well.strength) * strengthAlpha;
  };

  const jitter = new Float32Array(PARTICLE_COUNT);
  const seedParticle = (i: number, angle: number) => {
    // Jittered radius: a clean phyllotaxis reads as a printed dot pattern once the burst lights it all up
    const radius = 0.035 + Math.sqrt((i + 0.5) / PARTICLE_COUNT) * 0.48 * (0.82 + jitter[i] * 0.36);
    particles.x[i] = Math.cos(angle) * radius * ctx.stage.aspect * 0.78;
    particles.y[i] = Math.sin(angle) * radius * 0.58;
    const orbitSpeed = Math.sqrt(radius) * 0.28;
    particles.vx[i] = -Math.sin(angle) * orbitSpeed;
    particles.vy[i] = Math.cos(angle) * orbitSpeed;
  };

  const restartGame = () => {
    for (let i = shards.length - 1; i >= 0; i--) removeShard(i);
    game = createOrbitGameState(bestScore);
    nextStarAt = 0.8;
    nextVoidAt = 2.4;
    damageFlash = 0;
    pendingClick = null;
    burstAt = -Infinity;
    burstSource = '';
    clap = new ClapDetector();
    pinchState.clear();
    slotUsed[0] = false;
    slotUsed[1] = false;
    for (const well of wells) {
      well.id = null;
      well.strength = 0;
      well.releaseElapsed = 0;
      well.releaseStrength = 0;
    }
    for (let i = 0; i < PARTICLE_COUNT; i++) {
      seedParticle(i, particles.phase[i]);
      burstEnergy[i] = 0;
    }
  };

  const drawGameHud = (dt: number) => {
    const g = ctx.hud;
    const w = ctx.stage.width, h = ctx.stage.height;
    g.clearRect(0, 0, w, h);
    if (game.phase === 'over' && game.score > bestScore) syncBestScore();

    // A thin strip of type, no panel: the scene stays the picture
    g.save();
    g.shadowColor = 'rgba(0, 4, 14, 0.85)';
    g.shadowBlur = 10;
    g.textBaseline = 'alphabetic';
    g.font = '600 10px system-ui, sans-serif';
    g.fillStyle = 'rgba(190, 214, 255, 0.62)';
    g.fillText('STARDUST GUARD', 24, 32);
    g.font = '200 30px system-ui, sans-serif';
    g.fillStyle = 'rgba(255, 244, 222, 0.95)';
    g.fillText(String(game.score).padStart(4, '0'), 22, 64);
    const scoreW = g.measureText(String(game.score).padStart(4, '0')).width;
    if (game.combo > 1 && game.comboRemaining > 0) {
      g.font = '500 13px system-ui, sans-serif';
      g.fillStyle = 'rgba(150, 225, 255, 0.95)';
      g.fillText(`×${game.combo}`, 30 + scoreW, 62);
    }
    g.textAlign = 'right';
    g.font = '300 22px system-ui, sans-serif';
    g.fillStyle = game.timeLeft <= 10 ? 'rgba(255, 150, 170, 0.95)' : 'rgba(225, 235, 255, 0.85)';
    g.fillText(`${Math.ceil(game.timeLeft)}`, w - 24, 52);
    g.textAlign = 'left';
    g.shadowBlur = 0;
    for (let i = 0; i < 3; i++) {
      g.beginPath(); g.arc(w - 58 + i * 14, 66, 3.6, 0, Math.PI * 2);
      if (i < game.shield) { g.fillStyle = 'rgba(255, 196, 140, 0.95)'; g.fill(); }
      else { g.strokeStyle = 'rgba(255, 196, 140, 0.35)'; g.lineWidth = 1; g.stroke(); }
    }
    g.restore();

    if (game.phase === 'countdown' || game.phase === 'over') {
      g.save();
      const cy = h * 0.5;
      const veil = g.createRadialGradient(w / 2, cy, 0, w / 2, cy, Math.min(w, h) * 0.42);
      veil.addColorStop(0, 'rgba(2, 4, 12, 0.62)');
      veil.addColorStop(1, 'rgba(2, 4, 12, 0)');
      g.fillStyle = veil; g.fillRect(0, 0, w, h);
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = 'rgba(0, 4, 14, 0.9)'; g.shadowBlur = 14;
      g.fillStyle = 'rgba(190, 214, 255, 0.7)'; g.font = '600 11px system-ui, sans-serif';
      g.fillText(game.phase === 'over' ? 'CORE SECURED' : 'STARDUST GUARD', w / 2, cy - 54);
      if (game.phase === 'countdown') {
        g.fillStyle = 'rgba(255, 244, 222, 0.96)'; g.font = '200 64px system-ui, sans-serif';
        g.fillText(String(Math.max(1, Math.ceil(game.countdown))), w / 2, cy);
        g.fillStyle = 'rgba(214, 222, 236, 0.85)'; g.font = '13px system-ui, sans-serif';
        g.fillText('Open palms collect · fists deflect · clap to burst', w / 2, cy + 52);
      } else {
        g.fillStyle = 'rgba(255, 244, 222, 0.96)'; g.font = '200 48px system-ui, sans-serif';
        g.fillText(String(game.score), w / 2, cy - 6);
        g.fillStyle = 'rgba(190, 205, 225, 0.85)'; g.font = '12px system-ui, sans-serif';
        g.fillText(`BEST  ${bestScore}`, w / 2, cy + 34);
        g.fillText('Tap or click to play again', w / 2, cy + 58);
      }
      g.restore();
    }

    damageFlash = Math.max(0, damageFlash - dt * 1.8);
  };

  return {
    title: 'Orbit',
    get debug() {
      return {
        lastBurstAt: burstAt, burstSource,
        lenses: lensU.filter((l) => l.z > 0).length,
        game: {
          phase: game.phase, countdown: game.countdown, timeLeft: game.timeLeft, elapsed: game.elapsed,
          score: game.score, combo: game.combo, shield: game.shield, shards: shards.length,
          objects: shards.map(({ kind, x, y, z }) => ({ kind, x, y, z })),
        },
      };
    },
    needsBody: true,

    init(c: DemoCtx) {
      ctx = c;
      clickTarget = c.stage.hudCanvas.parentElement;
      clickTarget?.addEventListener('click', onCanvasClick);
      const scene = c.stage.newScene(0.4);
      sceneRef = scene;
      c.stage.bloom.strength = 0.6;
      c.stage.bloom.radius = 0.45;
      c.stage.bloom.threshold = 0.74;
      c.setHint('Catch cyan shards with open palms · repel void shards with fists · clap to supernova');
      worldH = c.stage.worldH;

      // The room: lensed, lit by the star and graded to night
      bgU.uAspect.value = c.stage.aspect;
      lightRT = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, depthBuffer: false });
      c.stage.setBgHooks({ head: LENS_HEAD, warp: LENS_WARP, post: LENS_POST }, bgU);
      c.stage.bgMat.uniforms.uLight.value = lightRT.texture;
      c.stage.bgMat.uniforms.uGain.value = 1.3;
      (c.stage.bgMat.uniforms.uLightTint.value as THREE.Vector3).set(1, 1, 1);
      lensU[0].set(CX, 1 - CY, STAR_LENS_R, 1);
      lensK[0].set(0, 0.55, 0, 0);

      for (let i = 0; i < PARTICLE_COUNT; i++) {
        const angle = i * GOLDEN_ANGLE;
        jitter[i] = random();
        particles.phase[i] = angle + (random() - 0.5) * 0.9;
        seedParticle(i, particles.phase[i]);
        size[i] = 0.45 + ((i * 37) % 100) / 100 * 0.75;
        baseEnergy[i] = 0.22 + ((i * 29) % 100) / 100 * 0.5;
      }

      pointGeo.setAttribute('position', new THREE.BufferAttribute(position, 3).setUsage(THREE.DynamicDrawUsage));
      pointGeo.setAttribute('aVelocity', new THREE.BufferAttribute(velocity, 2).setUsage(THREE.DynamicDrawUsage));
      pointGeo.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
      pointGeo.setAttribute('aTemp', new THREE.BufferAttribute(temp, 1).setUsage(THREE.DynamicDrawUsage));
      pointGeo.setAttribute('aEnergy', new THREE.BufferAttribute(energy, 1).setUsage(THREE.DynamicDrawUsage));
      pointGeo.setAttribute('aLayer', new THREE.BufferAttribute(layer, 1).setUsage(THREE.DynamicDrawUsage));

      flashUniform = { value: 0 };
      const makePoints = (target: THREE.Scene, frag: string, scale: { value: number }, pointLayer: number, renderOrder: number) => {
        const material = track(additive(frag, { uPointScale: scale, uLayer: { value: pointLayer }, uFlash: flashUniform }, PARTICLE_VERT));
        const points = new THREE.Points(pointGeo, material);
        points.frustumCulled = false;
        points.renderOrder = renderOrder;
        target.add(points);
      };

      // Behind you: the star and the far half of the disk
      starMat = track(additive(STAR_FRAG, { uTime: { value: 0 }, uRing: { value: STAR_LENS_R / (STAR_QUAD / 2) }, uFlash: flashUniform }));
      star = new THREE.Mesh(quadGeo, starMat);
      star.frustumCulled = false;
      star.renderOrder = 1;
      scene.add(star);
      makePoints(scene, PARTICLE_FRAG, pointScale, 0, 1);
      const cutout = c.stage.makeCutout(2);
      cutout.material.uniforms.uRim.value = 1.5; // starlight wraps around your edge
      // In front of you: the near half of the disk and your palms
      makePoints(scene, PARTICLE_FRAG, pointScale, 1, 3);

      wellSprites = [0, 1].map(() => {
        const m = new THREE.Mesh(quadGeo, track(additive(WELL_FRAG, { uS: { value: 0 }, uTime: { value: 0 }, uRing: { value: 0.5 } })));
        m.frustumCulled = false;
        m.renderOrder = 3;
        m.visible = false;
        scene.add(m);
        return m;
      });

      // Light buffer: what the star, disk, palms and bursts throw onto the room
      starGlow = makeGlow(new THREE.Color(1.0, 0.72, 0.42));
      wellGlows = [makeGlow(OPEN_LIGHT.clone()), makeGlow(OPEN_LIGHT.clone())];
      burstGlow = makeGlow(new THREE.Color(1.1, 0.8, 0.55));
      makePoints(lightScene, PARTICLE_LIGHT_FRAG, lightPointScale, -1, 0);

      c.stage.onResize(() => {
        const dpr = c.stage.renderer.getPixelRatio();
        pointScale.value = (c.stage.height * dpr) / 90;
        lightPointScale.value = (c.stage.height * dpr) / 150 / LIGHT_DIV * 9;
        lightRT?.setSize(Math.ceil((c.stage.width * dpr) / LIGHT_DIV), Math.ceil((c.stage.height * dpr) / LIGHT_DIV));
      });
    },

    update(f: Frame) {
      const dt = Number.isFinite(f.dt) ? Math.min(Math.max(f.dt, 0), 0.05) : 0;
      let gameDt = dt;
      if (Number.isFinite(f.t)) {
        if (Number.isFinite(gameTimeLast)) gameDt = Math.min(0.5, Math.max(0, f.t - gameTimeLast));
        gameTimeLast = f.t;
      }
      const previousPhase = game.phase;
      advanceOrbitGame(game, gameDt);
      if (previousPhase !== 'over' && game.phase === 'over') syncBestScore();
      if (game.phase === 'playing') {
        const starCount = shards.filter((shard) => shard.kind === 'star').length;
        const voidCount = shards.filter((shard) => shard.kind === 'void').length;
        if (game.elapsed >= nextStarAt && starCount < 6) {
          spawnShard('star');
          nextStarAt = game.elapsed + Math.max(0.82, 1.35 - game.elapsed * 0.008);
        }
        if (game.elapsed >= nextVoidAt && voidCount < 4) {
          spawnShard('void');
          nextVoidAt = game.elapsed + Math.max(1.55, 2.45 - game.elapsed * 0.012);
        }
      }
      slotUsed[0] = false;
      slotUsed[1] = false;
      const handCount = Math.min(f.hands.length, MAX_HANDS);

      for (let h = 0; h < handCount; h++) {
        const hand = f.hands[h];
        let slot = wells.findIndex((well) => well.id === hand.id);
        if (slot < 0) slot = slotUsed[0] ? 1 : 0;
        const well = wells[slot];
        if (well.id !== hand.id) {
          well.id = hand.id;
          well.strength = 0;
          well.releaseElapsed = 0;
          well.releaseStrength = 0;
        }
        slotUsed[slot] = true;
        well.releaseElapsed = 0;
        well.releaseStrength = 0;
        const p = handPoint(hand);
        smoothWell(well, p.x, p.y, gravityStrengthForGesture(hand.gesture), dt);
      }

      const aspect = ctx.stage.aspect;
      for (let slot = 0; slot < MAX_HANDS; slot++) {
        const well = wells[slot];
        if (!slotUsed[slot]) {
          if (well.releaseElapsed === 0) well.releaseStrength = well.strength;
          well.releaseElapsed += dt;
          well.strength = fadeWellStrength(well.releaseStrength, well.releaseElapsed);
          if (well.releaseElapsed >= 0.35) {
            well.id = null;
            well.releaseElapsed = 0;
            well.releaseStrength = 0;
          }
        }
        // Each palm is a lens in front of you: open converges (magnifies), fist diverges (pushes the room away)
        const s = well.strength;
        const sx = CX + well.x / aspect, sy = CY - well.y;
        const k = Math.min(Math.abs(s) / 1.8, 1.25);
        const lens = lensU[1 + slot], kk = lensK[1 + slot];
        if (k > 0.02) {
          lens.set(sx, 1 - sy, HAND_LENS_R * Math.sqrt(k), s > 0 ? 1 : -0.8);
          kk.set(s > 0 ? 0 : 0.35 * k, s > 0 ? 0.5 : 0.25, 1, 0);
        } else lens.z = 0;
        const sprite = wellSprites[slot];
        sprite.visible = k > 0.02;
        if (sprite.visible) {
          placeQuad(sprite, sx, sy, 0.18, (HAND_LENS_R * Math.sqrt(k) / 0.5) * 2);
          sprite.material.uniforms.uS.value = s;
          sprite.material.uniforms.uTime.value = f.t;
        }
        const glow = wellGlows[slot];
        glow.visible = k > 0.02;
        if (glow.visible) {
          glow.material.uniforms.uColor.value.copy(s > 0 ? OPEN_LIGHT : FIST_LIGHT);
          glow.material.uniforms.uI.value = k * (s > 0 ? 0.55 : 0.35);
          placeQuad(glow, sx, sy, 0, 0.55);
        }
      }

      activeWells.length = 0;
      for (const well of wells) if (Math.abs(well.strength) > 0.015) activeWells.push(well);
      stepOrbit(particles, activeWells, dt);

      // Disk: temperature from distance to the star, the near (lower) half passes in front of you,
      // and dust caught by a palm is drawn in front of that palm
      for (let i = 0; i < PARTICLE_COUNT; i++) {
        const px = particles.x[i], py = particles.y[i];
        const r = Math.hypot(px / (aspect * 0.78), py / 0.58);
        burstEnergy[i] *= Math.exp(-dt * 1.5);
        let caught = false;
        for (const well of activeWells) {
          if (well.strength > 0.3 && (px - well.x) ** 2 + (py - well.y) ** 2 < 0.03) { caught = true; break; }
        }
        const front = caught || py < 0;
        layer[i] = front ? 1 : 0;
        const z = caught ? 0.3 : Math.max(-1.6, Math.min(1.6, -py * 2.2));
        const projected = ctx.stage.toWorld(CX + px / aspect, CY - py, worldPosition, z);
        position[i * 3] = projected.x;
        position[i * 3 + 1] = projected.y;
        position[i * 3 + 2] = projected.z;
        velocity[i * 2] = particles.vx[i];
        velocity[i * 2 + 1] = particles.vy[i];
        const heat = Math.max(0, 1 - r / 0.62);
        temp[i] = Math.min(1, heat * heat * 1.25 + burstEnergy[i] * 0.45);
        energy[i] = baseEnergy[i] * (1.1 + heat * 1.6) + burstEnergy[i];
      }
      for (const name of ['position', 'aVelocity', 'aTemp', 'aEnergy', 'aLayer']) {
        (pointGeo.getAttribute(name) as THREE.BufferAttribute).needsUpdate = true;
      }

      let didBurst = false;
      if (pendingClick) {
        if (game.phase === 'over') restartGame();
        else if (game.phase === 'playing' && triggerBurst(pendingClick.x, pendingClick.y, f.t, 'click')) didBurst = true;
        pendingClick = null;
      }
      if (game.phase === 'playing' && handCount === 2) {
        const a = f.hands[0].palm, b = f.hands[1].palm;
        const distance = Math.hypot((a.x - b.x) * aspect, a.y - b.y);
        if (clap.update(distance, f.t)) {
          emitSupernova((a.x + b.x) * 0.5, (a.y + b.y) * 0.5, f.t, 'clap');
          didBurst = true;
        }
      } else {
        clap.update(Number.NaN, f.t);
      }

      for (let h = 0; h < handCount; h++) {
        const hand = f.hands[h];
        const wasPinching = pinchState.get(hand.id) ?? false;
        if (game.phase === 'playing' && hand.pinching && !wasPinching && !didBurst) {
          const p = { x: hand.pinchPt.x, y: hand.pinchPt.y };
          if (triggerBurst(p.x, p.y, f.t, 'pinch')) didBurst = true;
        }
        pinchState.set(hand.id, hand.pinching);
      }
      for (const id of pinchState.keys()) if (!f.hands.some((hand) => hand.id === id)) pinchState.delete(id);

      updateShardWorld(gameDt, f.hands);
      drawShards();

      // Star, supernova and the light they throw
      const age = f.t - burstAt;
      const flash = Math.max(0, 1 - age / 0.55);
      flashUniform.value = flash;
      const shock = bgU.uShock.value;
      if (age >= 0 && age < 1.8) shock.set(burstX, 1 - burstY, age * 0.75, 0.034 * Math.exp(-age * 2.0));
      else shock.w = 0;
      starMat.uniforms.uTime.value = f.t;
      placeQuad(star, CX, CY, 0, STAR_QUAD);
      placeQuad(starGlow, CX, CY, 0, 1.0);
      starGlow.material.uniforms.uI.value = 0.95 + 0.06 * Math.sin(f.t * 1.7) + flash * 0.6;
      burstGlow.visible = age >= 0 && age < 1.2;
      if (burstGlow.visible) {
        placeQuad(burstGlow, burstX, burstY, 0, 0.6 + age * 1.6);
        burstGlow.material.uniforms.uI.value = 2.6 * Math.exp(-age * 4.0);
      }

      drawGameHud(gameDt);
      bgU.uHurt.value = damageFlash;
      bgU.uTime.value = f.t;

      if (lightRT) {
        const r = ctx.stage.renderer;
        r.setRenderTarget(lightRT);
        r.setClearColor(0x000000, 1);
        r.clear();
        r.render(lightScene, ctx.stage.camera);
        r.setRenderTarget(null);
      }
    },

    dispose() {
      clickTarget?.removeEventListener('click', onCanvasClick);
      clickTarget = null;
      for (let i = shards.length - 1; i >= 0; i--) removeShard(i);
      sceneRef = null;
      pointGeo.dispose();
      quadGeo.dispose();
      materials.forEach((material) => material.dispose());
      lightRT?.dispose();
      lightRT = null;
    },
  };
}

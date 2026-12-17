import * as THREE from 'three';
import type { Frame } from '../core/gestures';
import { CLARITY_GLSL } from '../core/stage';
import type { Demo, DemoCtx } from './types';
import { ClapDetector } from './orbit-physics';
import { burstGlassOrbs, createGlassOrbs, heldCount, orbDepth, orbEngaged, stepGlassOrbs, touchHands, type ContactBody, type HandTouch, type OrbHand } from './orbit-glass';
import { READY_HOLD, advanceOrbitGame, awardOrbitBonus, collectOrbitShard, createOrbitGameState, damageOrbitCore, deflectOrbitHazard, orbitDifficulty, startOrbitGame, useSupernova, type OrbitGameState } from './orbit-game';

/*
 * Orbit: a ring of glass planets circles you in your own, untouched room. Every orb is a small ball
 * lens: it shows the real room behind it upside down and magnified, with dispersion toward the rim,
 * a Fresnel reflection of the surroundings, sharp highlights and a caustic crescent. Orbs on the near
 * side of the ring pass in front of you and cast a soft shadow (with a focused caustic spot) on you;
 * the far side passes behind you. Open palms gather orbs into fast little orbits around the hand.
 */

const ORB_COUNT = 54;
const MAX_SPRITES = ORB_COUNT + 16;
const MAX_HANDS = 2;
const CAMERA_DISTANCE = 10;

type ShardKind = 'star' | 'void';
interface GameShard {
  kind: ShardKind;
  /** Screen position (0..1, y down) and velocity per second */
  x: number; y: number;
  vx: number; vy: number;
  r: number;
  phase: number;
  /** Obsidian: seconds left of the warning flash before it launches, its cruise speed,
   *  seconds left of not homing after a swat, and whether a hand ever swatted it */
  warn: number; speed: number; loose: number; swatted: boolean;
  /** Gold: a hand batted it (it no longer steers) */
  batted: boolean;
  /** Contact flash, 0..1 */
  hit: number;
}
interface Popup { text: string; x: number; y: number; age: number; color: string }

const CORE_RADIUS = 0.085;     // the chest core obsidian must not reach (frame heights)
const CORE_DROP = 0.08;        // core sits this far below the ring centre

const BEST_SCORE_KEY = 'gesture-lab-orbit-best';
const readBestScore = () => {
  try { return Math.max(0, Number(localStorage.getItem(BEST_SCORE_KEY)) || 0); }
  catch { return 0; }
};
const saveBestScore = (score: number) => {
  try { localStorage.setItem(BEST_SCORE_KEY, String(Math.max(0, Math.floor(score)))); }
  catch { /* private browsing can disable storage; the round still works */ }
};

// Background: the room stays as it is; only the supernova ripple and the damage shudder touch it
const BG_HEAD = /* glsl */ `uniform vec4 uShock; uniform float uAspect, uHurt, uTime;`;
const BG_WARP = /* glsl */ `
  {
    vec2 q = vec2(1.0 - vUv.x, vUv.y);  // the plane is mirrored: screen x = 1 - u
    vec2 d = (q - uShock.xy) * vec2(uAspect, 1.0);
    float r = length(d) + 1e-4;
    float x = (r - uShock.z) / 0.05;
    vec2 disp = d / r * uShock.w * x * exp(-x * x);
    disp += uHurt * 0.005 * vec2(sin(uTime * 71.0), cos(uTime * 53.0));
    q -= disp / vec2(uAspect, 1.0);
    uv = clamp(vec2(1.0 - q.x, q.y), 0.001, 0.999);
  }
`;
const BG_POST = /* glsl */ `col = mix(col, col * vec3(1.3, 0.72, 0.74), uHurt * 0.5);`;

// One glass sphere per point. aCenter = screen position (x right, y down), aR = radius in frame heights.
const ORB_VERT = /* glsl */ `
attribute vec2 aCenter;
attribute float aR, aPx, aKind, aLayer, aSeed, aHit;
uniform float uLayer;
varying vec2 vC; varying float vR, vKind, vSeed, vHit;
void main(){
  vC = aCenter; vR = aR; vKind = aKind; vSeed = aSeed; vHit = aHit;
  if (abs(aLayer - uLayer) > 0.5 || aPx <= 0.0) { gl_PointSize = 0.0; gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  gl_PointSize = aPx;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const ORB_FRAG = /* glsl */ `
uniform sampler2D uVideo;
uniform float uAspect, uTime;
varying vec2 vC; varying float vR, vKind, vSeed, vHit;
${CLARITY_GLSL}
vec3 vid(vec2 s){ return clarity(texture2D(uVideo, clamp(vec2(1.0 - s.x, 1.0 - s.y), 0.001, 0.999)).rgb); }
void main(){
  vec2 p = gl_PointCoord * 2.0 - 1.0;  // x right, y down
  float d2 = dot(p, p);
  if (d2 > 1.0) discard;
  float d = sqrt(d2);
  vec3 n = vec3(p.x, -p.y, sqrt(1.0 - d2));
  vec2 rs = vec2(vR / uAspect, vR);
  bool gold = vKind > 0.5 && vKind < 1.5, obsidian = vKind > 1.5;

  // Ball lens: the room behind, upside down and magnified; the colours split toward the rim
  float mag = (obsidian ? 2.1 : 1.5) * (1.0 - 0.3 * d2);
  vec2 base = vC - p * rs * mag;
  vec2 disp = p * rs * 0.14 * d2;
  vec3 col = vec3(vid(base - disp).r, vid(base).g, vid(base + disp).b);

  // Faint body tint for some orbs; gold and obsidian for the game
  float t = fract(vSeed * 7.13);
  vec3 tint = t < 0.15 ? vec3(0.9, 0.97, 1.08) : t > 0.88 ? vec3(1.07, 1.0, 0.9) : vec3(1.0);
  if (gold) tint = vec3(1.3, 0.98, 0.55);
  if (obsidian) tint = vec3(0.26, 0.22, 0.32);
  col *= tint;

  // Fresnel: toward the rim the sphere mirrors its surroundings
  float fres = pow(1.0 - n.z, 3.0);
  vec3 env = vid(vC + p * rs * 2.6) * 1.12 + 0.05;
  col = mix(col, obsidian ? env * vec3(0.5, 0.42, 0.62) : env, fres * (obsidian ? 0.8 : 0.55));

  // Total internal reflection band just inside the edge, then a thin bright edge
  // Glass absorbs a little more along the long path near the rim: a darker band reads as solid glass on bright walls
  col *= 1.0 - 0.55 * smoothstep(0.7, 0.9, d) * (1.0 - smoothstep(0.93, 0.985, d));
  col *= 0.93 + 0.07 * n.z;
  col += (obsidian ? vec3(0.75, 0.45, 1.0) : vec3(0.92, 0.96, 1.0)) * smoothstep(0.93, 0.99, d) * 0.4;

  // Light from the top-left: a sharp key highlight, a soft sheen and a small bounce on the other side
  vec3 V = vec3(0.0, 0.0, 1.0);
  vec3 H1 = normalize(normalize(vec3(-0.5, 0.6, 0.65)) + V);
  vec3 H2 = normalize(normalize(vec3(0.55, -0.45, 0.7)) + V);
  float tw = gold ? 0.75 + 0.35 * sin(uTime * 3.1 + vSeed * 40.0) : 1.0;
  float sp = pow(max(dot(n, H1), 0.0), 280.0) * 2.4 * tw + pow(max(dot(n, H1), 0.0), 26.0) * 0.1;
  float sp2 = pow(max(dot(n, H2), 0.0), 90.0) * 0.32;
  col += vec3(1.0, 0.99, 0.96) * sp * (1.0 + 1.5 * vHit) + vec3(0.8, 0.9, 1.0) * sp2;
  // Contact: the glass rings with light where your hand touched it
  col += vec3(0.95, 0.98, 1.0) * vHit * (smoothstep(0.62, 0.97, d) * 0.9 + 0.12);

  // Caustic: the light focused through the ball, a crescent inside the far (bottom-right) side
  float side = pow(max(dot(p / max(d, 1e-4), vec2(0.7071)), 0.0), 2.0);
  float cr = exp(-pow((d - 0.68) / 0.13, 2.0)) * side;
  col += (gold ? vec3(1.3, 0.85, 0.35) : obsidian ? vec3(0.35, 0.18, 0.5) : vec3(0.55, 0.5, 0.42)) * cr * (gold ? 0.9 : 0.5);

  gl_FragColor = vec4(col, smoothstep(1.0, 0.955, d));
}`;

// Shadow cast on you by orbs in front of you: multiplies the picture (only where your silhouette is),
// darker at the edge, with the bright caustic spot a ball lens focuses into the middle of its shadow.
const SHADOW_FRAG = /* glsl */ `
uniform sampler2D uBody;
uniform vec2 uRes;
varying vec2 vC; varying float vR, vKind, vSeed, vHit;
void main(){
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  float d2 = dot(p, p);
  if (d2 > 1.0) discard;
  vec2 f = gl_FragCoord.xy / uRes;
  float body = smoothstep(0.3, 0.75, texture2D(uBody, vec2(1.0 - f.x, f.y)).r);
  float shade = exp(-d2 * 2.6) * 0.42;
  float spot = exp(-dot(p - vec2(0.1, 0.12), p - vec2(0.1, 0.12)) * 28.0) * (vKind > 1.5 ? 0.0 : 0.55);
  gl_FragColor = vec4(vec3(1.0 + (spot - shade) * body), 1.0);
}`;

interface Sprite { sx: number; sy: number; depth: number; r: number; kind: number; seed: number; hit: number }

export function orbit(): Demo {
  let ctx!: DemoCtx;
  const orbs = createGlassOrbs(ORB_COUNT);
  // Each tracked hand keeps a slot (by tracker id) so the orbs it holds stay with it
  const slotIds: (string | null)[] = [null, null];
  const orbHands: (OrbHand | null)[] = [null, null];
  const handPts = [0, 1].map(() => Array.from({ length: 21 }, () => ({ x: 0, y: 0 })));
  const handBuf: OrbHand[] = [0, 1].map((k) => ({ lm: handPts[k], open: 0 }));
  let clap = new ClapDetector();

  // Sprite buffers (rewritten in back-to-front order every frame)
  const geo = new THREE.BufferGeometry();
  const aPos = new Float32Array(MAX_SPRITES * 3);
  const aCenter = new Float32Array(MAX_SPRITES * 2);
  const aR = new Float32Array(MAX_SPRITES);
  const aPx = new Float32Array(MAX_SPRITES);
  const aKind = new Float32Array(MAX_SPRITES);
  const aLayer = new Float32Array(MAX_SPRITES);
  const aSeed = new Float32Array(MAX_SPRITES);
  const aHit = new Float32Array(MAX_SPRITES);
  const shadowGeo = new THREE.BufferGeometry();
  const sPos = new Float32Array(MAX_SPRITES * 3);
  const sPx = new Float32Array(MAX_SPRITES);
  const sprites: Sprite[] = Array.from({ length: MAX_SPRITES }, () => ({ sx: 0, sy: 0, depth: 0, r: 0, kind: 0, seed: 0, hit: 0 }));
  const order: Sprite[] = [];
  const materials: THREE.Material[] = [];

  const bgU = {
    uShock: { value: new THREE.Vector4(0.5, 0.5, 0, 0) },
    uAspect: { value: 16 / 9 },
    uHurt: { value: 0 },
    uTime: { value: 0 },
  };
  const orbU = { uVideo: { value: null as THREE.Texture | null }, uAspect: bgU.uAspect, uTime: bgU.uTime };
  const shadowRes = { value: new THREE.Vector2(1, 1) };

  let centerX = 0.5, centerY = 0.45;
  let burstAt = -Infinity;
  let burstX = 0.5, burstY = 0.5;
  let burstSource = '';
  let pendingClick: { x: number; y: number } | null = null;
  let clickTarget: HTMLElement | null = null;
  const tmp = new THREE.Vector3();
  const shards: GameShard[] = [];
  let bestScore = readBestScore();
  let game: OrbitGameState = createOrbitGameState(bestScore);
  let nextStarAt = 0.8;
  let nextVoidAt = 2.4;
  let lastWave = 1;
  let waveBanner = 9;           // seconds since the last wave banner appeared
  let waveText = '';
  let note = '';
  let noteAge = 9;
  let coreFlash = 0;
  let overFor = 0, againHold = 0;
  const popups: Popup[] = [];
  const contact: ContactBody = { x: 0, y: 0, vx: 0, vy: 0, r: 0 };
  const touch: HandTouch = { slot: -1, impact: 0, open: false };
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
      if (Math.hypot((shard.x - x) * ctx.stage.aspect, shard.y - y) > radius) continue;
      shards.splice(i, 1);
      cleared++;
    }
    if (cleared) {
      const pts = awardOrbitBonus(game, cleared * 25);
      if (pts) popup(`+${pts}`, x, y);
      syncBestScore();
    }
  };

  const emitSupernova = (x: number, y: number, time: number, source: string) => {
    burstGlassOrbs(orbs, (x - centerX) * ctx.stage.aspect, centerY - y, 2.4);
    burstAt = time;
    burstX = x;
    burstY = y;
    burstSource = source;
    clearHazardsNear(x, y, 0.42);
  };

  const popup = (text: string, x: number, y: number, color = 'rgba(255, 226, 160, 1)') => {
    popups.push({ text, x, y, age: 0, color });
    if (popups.length > 12) popups.shift();
  };
  const showNote = (text: string) => { note = text; noteAge = 0; };

  /** A supernova costs a charge (gold charges it) */
  const fireSupernova = (x: number, y: number, time: number, source: string) => {
    if (!useSupernova(game)) { showNote('No supernova charge · catch gold to charge it'); return false; }
    emitSupernova(x, y, time, source);
    return true;
  };
  const triggerBurst = (x: number, y: number, time: number, source: string) => {
    if (!clap.trigger(time)) return false;
    return fireSupernova(x, y, time, source);
  };

  const coreX = () => centerX;
  const coreY = () => centerY + CORE_DROP;

  const spawnShard = (kind: ShardKind) => {
    const aspect = ctx.stage.aspect;
    const shard: GameShard = {
      kind, x: 0, y: 0, vx: 0, vy: 0, r: kind === 'star' ? 0.03 : 0.036, phase: random() * Math.PI * 2,
      warn: 0, speed: 0, loose: 0, swatted: false, batted: false, hit: 0,
    };
    if (kind === 'star') {
      // Gold drifts in from any edge through the space your hands can reach around the ring
      const edge = Math.floor(random() * 4);
      shard.x = edge < 2 ? (edge === 0 ? -0.03 : 1.03) : 0.1 + random() * 0.8;
      shard.y = edge >= 2 ? (edge === 2 ? -0.03 : 1.03) : 0.12 + random() * 0.6;
      const tx = Math.min(0.9, Math.max(0.1, centerX + (random() * 2 - 1) * 0.42 / aspect));
      const ty = Math.min(0.85, Math.max(0.12, centerY + (random() - 0.5) * 0.32));
      const dx = (tx - shard.x) * aspect, dy = ty - shard.y, d = Math.hypot(dx, dy) || 1;
      const v = 0.1 + random() * 0.04;
      shard.vx = dx / d * v / aspect; shard.vy = dy / d * v;
    } else {
      // Obsidian appears inside the left, right or top edge and flashes before it comes for the core
      const edge = Math.floor(random() * 3);
      shard.x = edge === 0 ? 0.05 : edge === 1 ? 0.95 : 0.12 + random() * 0.76;
      shard.y = edge === 2 ? 0.08 : 0.1 + random() * 0.45;
      const diff = orbitDifficulty(game.elapsed);
      shard.warn = diff.warnTime;
      shard.speed = diff.voidSpeed;
    }
    shards.push(shard);
  };

  const updateShardWorld = (dt: number) => {
    if (game.phase !== 'playing' || game.paused || dt <= 0) return;
    const aspect = ctx.stage.aspect;
    const stepCount = Math.max(1, Math.ceil(dt / 0.02));
    const step = dt / stepCount;
    for (let i = shards.length - 1; i >= 0; i--) {
      const shard = shards[i];
      let removed = false;
      for (let s = 0; s < stepCount && !removed && game.phase === 'playing'; s++) {
        if (shard.kind === 'void') {
          if (shard.warn > 0) {
            shard.warn -= step;
            if (shard.warn > 0) continue;
          }
          if (shard.loose > 0) {
            shard.loose -= step;
            const damp = Math.exp(-step * 0.6);
            shard.vx *= damp; shard.vy *= damp;
          } else {
            // Home in on the core, turning smoothly
            const dx = (coreX() - shard.x) * aspect, dy = coreY() - shard.y, d = Math.hypot(dx, dy) || 1;
            const k = Math.min(1, step * 1.6);
            shard.vx += (dx / d * shard.speed / aspect - shard.vx) * k;
            shard.vy += (dy / d * shard.speed - shard.vy) * k;
          }
        }
        shard.x += shard.vx * step;
        shard.y += shard.vy * step;

        // The hand is solid for game objects too (orbit space, same colliders as the glass)
        contact.x = (shard.x - centerX) * aspect; contact.y = centerY - shard.y;
        contact.vx = shard.vx * aspect; contact.vy = -shard.vy; contact.r = shard.r;
        touchHands(orbs, contact, touch);
        if (touch.slot >= 0) {
          if (shard.kind === 'star' && touch.open) {
            const pts = collectOrbitShard(game);
            if (pts) popup(game.combo > 1 ? `+${pts} ×${game.combo}` : `+${pts}`, shard.x, shard.y);
            syncBestScore();
            removed = true;
            break;
          }
          shard.x = contact.x / aspect + centerX; shard.y = centerY - contact.y;
          shard.vx = contact.vx / aspect; shard.vy = -contact.vy;
          const sp = Math.hypot(shard.vx * aspect, shard.vy);
          if (sp > 2.5) { shard.vx *= 2.5 / sp; shard.vy *= 2.5 / sp; }
          shard.hit = Math.min(1, Math.max(shard.hit, 0.4 + touch.impact));
          if (shard.kind === 'star') shard.batted = true;
          else { shard.loose = 1.2; shard.swatted = true; shard.warn = 0; }
        }

        if (shard.kind === 'void' && shard.warn <= 0
            && Math.hypot((shard.x - coreX()) * aspect, shard.y - coreY()) < CORE_RADIUS + shard.r) {
          if (damageOrbitCore(game)) { damageFlash = 1; coreFlash = 1; }
          syncBestScore();
          removed = true;
          break;
        }
        if (shard.x < -0.08 || shard.x > 1.08 || shard.y < -0.08 || shard.y > 1.08) {
          if (shard.kind === 'void' && shard.swatted) {
            const pts = deflectOrbitHazard(game);
            if (pts) popup(`+${pts}`, Math.min(0.95, Math.max(0.05, shard.x)), Math.min(0.92, Math.max(0.1, shard.y)), 'rgba(200, 220, 255, 1)');
            syncBestScore();
          }
          removed = true;
        }
      }
      if (removed) { shards.splice(i, 1); continue; }
      shard.phase += dt * (shard.kind === 'star' ? 1.8 : -1.35);
      shard.hit *= Math.exp(-dt * 5);
    }
  };

  const restartGame = () => {
    shards.length = 0;
    game = createOrbitGameState(bestScore);
    nextStarAt = 0.8;
    nextVoidAt = 2.4;
    lastWave = 1;
    waveBanner = 9;
    noteAge = 9;
    coreFlash = 0;
    popups.length = 0;
    damageFlash = 0;
    pendingClick = null;
    burstAt = -Infinity;
    burstSource = '';
    clap = new ClapDetector();
    orbs.owner.fill(-1);
  };

  /** Gather orbs and shards, sort far to near, and write the point buffers */
  const writeSprites = () => {
    const stage = ctx.stage;
    const aspect = stage.aspect;
    const hPx = stage.height * stage.renderer.getPixelRatio();
    let n = 0;
    for (let i = 0; i < orbs.n; i++) {
      const s = sprites[n++];
      s.sx = centerX + orbs.x[i] / aspect;
      s.sy = centerY - orbs.y[i];
      // Orbs a hand is playing with stay in front of you (never hidden behind your own hand or arm);
      // the rest span the depth of the ring
      s.depth = orbEngaged(orbs, i) ? 0.35 + orbs.radius[i] * 4 : orbDepth(orbs, i) * 1.4;
      s.hit = orbs.hit[i];
      s.r = orbs.radius[i];
      s.kind = 0;
      s.seed = i / orbs.n;
    }
    for (const shard of shards) {
      if (n >= MAX_SPRITES) break;
      const s = sprites[n++];
      // Game objects are always in front of you, where your hands can reach them
      s.sx = shard.x; s.sy = shard.y; s.depth = 0.9;
      s.r = shard.r;
      s.kind = shard.kind === 'star' ? 1 : 2;
      s.seed = ((shard.phase * 0.159) % 1 + 1) % 1;
      // Obsidian about to launch flashes as a warning
      s.hit = shard.warn > 0 ? 0.35 + 0.35 * Math.sin(shard.warn * 22) : shard.hit;
    }
    order.length = 0;
    for (let i = 0; i < n; i++) order.push(sprites[i]);
    order.sort((a, b) => a.depth - b.depth);

    for (let i = 0; i < MAX_SPRITES; i++) {
      const s = order[i];
      if (!s) { aPx[i] = 0; sPx[i] = 0; continue; }
      const persp = CAMERA_DISTANCE / (CAMERA_DISTANCE - s.depth);
      stage.toWorld(s.sx, s.sy, tmp, s.depth);
      aPos[i * 3] = tmp.x; aPos[i * 3 + 1] = tmp.y; aPos[i * 3 + 2] = tmp.z;
      aCenter[i * 2] = s.sx; aCenter[i * 2 + 1] = s.sy;
      aR[i] = s.r * persp;
      aPx[i] = s.r * persp * 2 * hPx;
      aKind[i] = s.kind;
      aSeed[i] = s.seed;
      aHit[i] = s.hit;
      const front = s.depth > 0;
      aLayer[i] = front ? 1 : 0;
      // Only orbs in front of you shadow you: offset down-right (light from the top-left), larger and soft
      if (front) {
        const off = s.r * persp * (0.6 + s.depth * 0.35);
        stage.toWorld(s.sx + off / aspect, s.sy + off * 1.1, tmp, 0);
        sPos[i * 3] = tmp.x; sPos[i * 3 + 1] = tmp.y; sPos[i * 3 + 2] = 0;
        sPx[i] = aPx[i] * 1.5;
      } else sPx[i] = 0;
    }
    for (const name of ['position', 'aCenter', 'aR', 'aPx', 'aKind', 'aLayer', 'aSeed', 'aHit']) {
      (geo.getAttribute(name) as THREE.BufferAttribute).needsUpdate = true;
    }
    for (const name of ['position', 'aPx', 'aKind']) {
      (shadowGeo.getAttribute(name) as THREE.BufferAttribute).needsUpdate = true;
    }
  };

  const drawGameHud = (dt: number) => {
    const g = ctx.hud;
    const w = ctx.stage.width, h = ctx.stage.height;
    g.clearRect(0, 0, w, h);
    if (game.phase === 'over' && game.score > bestScore) syncBestScore();
    const playing = game.phase === 'playing' || game.phase === 'countdown';

    // The core you guard: a faint ring on your chest, red when hit
    if (game.phase === 'playing' || game.phase === 'countdown') {
      const cx = coreX() * w, cy = coreY() * h, r = CORE_RADIUS * h;
      const pulse = 0.5 + 0.5 * Math.sin(performance.now() / 380);
      g.save();
      g.strokeStyle = coreFlash > 0.02
        ? `rgba(255, 110, 120, ${0.5 + 0.5 * coreFlash})`
        : `rgba(255, 236, 200, ${0.42 + 0.2 * pulse})`;
      g.lineWidth = 1.5 + coreFlash * 2;
      g.setLineDash([4, 6]);
      g.beginPath(); g.arc(cx, cy, r * (1 + 0.04 * pulse + coreFlash * 0.3), 0, Math.PI * 2); g.stroke();
      g.restore();
    }

    // A thin strip of type, no panel: the room stays the picture
    g.save();
    g.shadowColor = 'rgba(0, 6, 18, 0.75)';
    g.shadowBlur = 8;
    g.textBaseline = 'alphabetic';
    g.font = '600 10px system-ui, sans-serif';
    g.fillStyle = 'rgba(236, 242, 255, 0.85)';
    g.fillText('STARDUST GUARD', 24, 32);
    g.font = '200 30px system-ui, sans-serif';
    g.fillStyle = 'rgba(255, 255, 255, 0.97)';
    const scoreText = String(game.score).padStart(4, '0');
    g.fillText(scoreText, 22, 64);
    if (game.combo > 1 && game.comboRemaining > 0) {
      g.font = '500 13px system-ui, sans-serif';
      g.fillStyle = 'rgba(255, 222, 150, 1)';
      g.fillText(`×${game.combo}`, 30 + g.measureText(scoreText).width, 62);
    }
    if (playing) {
      g.textAlign = 'right';
      g.font = '300 22px system-ui, sans-serif';
      g.fillStyle = game.timeLeft <= 10 ? 'rgba(255, 170, 180, 1)' : 'rgba(255, 255, 255, 0.95)';
      g.fillText(`${Math.ceil(game.timeLeft)}`, w - 24, 52);
      g.textAlign = 'left';
      // shields (circles) and supernova charges (diamonds, with a thin bar toward the next one)
      for (let i = 0; i < 3; i++) {
        g.beginPath(); g.arc(w - 58 + i * 14, 66, 3.6, 0, Math.PI * 2);
        if (i < game.shield) { g.fillStyle = 'rgba(255, 214, 150, 1)'; g.fill(); }
        else { g.strokeStyle = 'rgba(255, 255, 255, 0.6)'; g.lineWidth = 1; g.stroke(); }
      }
      for (let i = 0; i < 2; i++) {
        const x = w - 44 + i * 14, y = 82;
        g.beginPath(); g.moveTo(x, y - 4.5); g.lineTo(x + 4, y); g.lineTo(x, y + 4.5); g.lineTo(x - 4, y); g.closePath();
        if (i < game.charge) { g.fillStyle = 'rgba(170, 215, 255, 1)'; g.fill(); }
        else { g.strokeStyle = 'rgba(255, 255, 255, 0.6)'; g.lineWidth = 1; g.stroke(); }
      }
      if (game.charge < 2) {
        g.fillStyle = 'rgba(255, 255, 255, 0.25)'; g.fillRect(w - 48, 91, 26, 2);
        g.fillStyle = 'rgba(170, 215, 255, 0.95)'; g.fillRect(w - 48, 91, 26 * game.goldToCharge / 4, 2);
      }
    }
    g.restore();

    // Floating points where they were earned
    g.save();
    g.textAlign = 'center';
    g.font = '600 15px system-ui, sans-serif';
    g.shadowColor = 'rgba(0, 6, 18, 0.7)'; g.shadowBlur = 6;
    for (let i = popups.length - 1; i >= 0; i--) {
      const p = popups[i];
      p.age += dt;
      if (p.age > 1.1) { popups.splice(i, 1); continue; }
      g.globalAlpha = Math.min(1, (1.1 - p.age) * 2.5);
      g.fillStyle = p.color;
      g.fillText(p.text, p.x * w, p.y * h - 18 - p.age * 34);
    }
    g.restore();

    const centerText = (lines: [string, string, number][], cy: number) => {
      g.save();
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = 'rgba(0, 6, 18, 0.8)'; g.shadowBlur = 16;
      let y = cy;
      for (const [text, font, gap] of lines) { g.font = font; g.fillStyle = 'rgba(255, 255, 255, 0.95)'; g.fillText(text, w / 2, y); y += gap; }
      g.restore();
    };

    // Wave banners and short notes
    waveBanner += dt;
    if (waveBanner < 2.2 && game.phase === 'playing') {
      g.save(); g.globalAlpha = Math.min(1, (2.2 - waveBanner) * 1.5, waveBanner * 5);
      centerText([[waveText, '600 15px system-ui, sans-serif', 0]], h * 0.2);
      g.restore();
    }
    noteAge += dt;
    if (noteAge < 2 && game.phase === 'playing') {
      g.save(); g.globalAlpha = Math.min(1, (2 - noteAge) * 1.5);
      centerText([[note, '13px system-ui, sans-serif', 0]], h * 0.26);
      g.restore();
    }

    if (game.phase === 'ready') {
      const cy = h * 0.42;
      centerText([
        ['STARDUST GUARD', '600 11px system-ui, sans-serif', 34],
        ['Raise an open palm to start', '300 24px system-ui, sans-serif', 30],
        ['or click', '12px system-ui, sans-serif', 30],
        ['Catch gold with an open palm · swat obsidian away from the ring on your chest', '13px system-ui, sans-serif', 0],
      ], cy);
      if (game.readyHold > 0) {
        g.save();
        g.strokeStyle = 'rgba(255, 226, 160, 0.95)'; g.lineWidth = 3; g.lineCap = 'round';
        g.beginPath();
        g.arc(w / 2, cy - 64, 16, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.min(1, game.readyHold / READY_HOLD));
        g.stroke(); g.restore();
      }
    } else if (game.phase === 'countdown' && !game.paused) {
      centerText([
        ['STARDUST GUARD', '600 11px system-ui, sans-serif', 54],
        [String(Math.max(1, Math.ceil(game.countdown))), '200 64px system-ui, sans-serif', 52],
        ['Gold charges your supernova · clap or click to fire it', '13px system-ui, sans-serif', 0],
      ], h * 0.5 - 54);
    } else if (game.phase === 'over') {
      const breached = game.outcome === 'breached';
      centerText([
        [breached ? 'CORE BREACHED' : 'CORE SECURED', '600 11px system-ui, sans-serif', 48],
        [String(game.score), '200 48px system-ui, sans-serif', 40],
        [`BEST  ${bestScore}`, '12px system-ui, sans-serif', 24],
        ['Raise an open palm or click to play again', '12px system-ui, sans-serif', 0],
      ], h * 0.5 - 54);
    }
    if (game.paused) {
      g.fillStyle = 'rgba(10, 14, 24, 0.28)';
      g.fillRect(0, 0, w, h);
      centerText([
        ['PAUSED', '600 13px system-ui, sans-serif', 28],
        ['Step back into view to continue', '13px system-ui, sans-serif', 0],
      ], h * 0.5);
    }

    damageFlash = Math.max(0, damageFlash - dt * 1.8);
    coreFlash = Math.max(0, coreFlash - dt * 2);
  };

  return {
    title: 'Orbit',
    get debug() {
      return {
        lastBurstAt: burstAt, burstSource,
        held: heldCount(orbs, 0) + heldCount(orbs, 1),
        hits: [...orbs.hit].filter((h) => h > 0.05).length,
        flying: [...orbs.flight].filter((t) => t > 0).length,
        // mean screen position of the orbs held by hand slot 0 (for latency tests)
        pile: (() => {
          let n = 0, x = 0, y = 0;
          for (let i = 0; i < orbs.n; i++) if (orbs.owner[i] === 0) { n++; x += orbs.x[i]; y += orbs.y[i]; }
          return n ? { x: centerX + x / n / (ctx?.stage.aspect ?? 1), y: centerY - y / n } : null;
        })(),
        center: { x: centerX, y: centerY },
        game: {
          phase: game.phase, countdown: game.countdown, timeLeft: game.timeLeft, elapsed: game.elapsed,
          score: game.score, combo: game.combo, shield: game.shield, shards: shards.length,
          charge: game.charge, paused: game.paused, wave: orbitDifficulty(game.elapsed).wave,
          outcome: game.outcome, readyHold: game.readyHold,
          core: { x: centerX, y: centerY + CORE_DROP },
          objects: shards.map(({ kind, x, y, warn, swatted }) => ({ kind, x, y, warn, swatted })),
        },
      };
    },
    needsBody: true,

    init(c: DemoCtx) {
      ctx = c;
      clickTarget = c.stage.hudCanvas.parentElement;
      clickTarget?.addEventListener('click', onCanvasClick);
      // Full natural brightness; only real highlights bloom
      const scene = c.stage.newScene(1.0);
      c.stage.bloom.strength = 0.45;
      c.stage.bloom.radius = 0.35;
      c.stage.bloom.threshold = 1.05;
      c.setHint('Bat the glass · catch gold with an open palm · swat obsidian away from your chest · clap (charged by gold) for a supernova');
      bgU.uAspect.value = c.stage.aspect;
      c.stage.setBgHooks({ head: BG_HEAD, warp: BG_WARP, post: BG_POST }, bgU);
      orbU.uVideo.value = c.stage.videoTex;

      const dyn = (arr: Float32Array, size: number) => new THREE.BufferAttribute(arr, size).setUsage(THREE.DynamicDrawUsage);
      geo.setAttribute('position', dyn(aPos, 3));
      geo.setAttribute('aCenter', dyn(aCenter, 2));
      geo.setAttribute('aR', dyn(aR, 1));
      geo.setAttribute('aPx', dyn(aPx, 1));
      geo.setAttribute('aKind', dyn(aKind, 1));
      geo.setAttribute('aLayer', dyn(aLayer, 1));
      geo.setAttribute('aSeed', dyn(aSeed, 1));
      geo.setAttribute('aHit', dyn(aHit, 1));
      // The shadow pass reuses the orb vertex shader; it only needs position, size and kind
      shadowGeo.setAttribute('position', dyn(sPos, 3));
      shadowGeo.setAttribute('aPx', dyn(sPx, 1));
      shadowGeo.setAttribute('aKind', dyn(aKind, 1));
      shadowGeo.setAttribute('aCenter', new THREE.BufferAttribute(new Float32Array(MAX_SPRITES * 2), 2));
      shadowGeo.setAttribute('aR', new THREE.BufferAttribute(new Float32Array(MAX_SPRITES), 1));
      shadowGeo.setAttribute('aLayer', new THREE.BufferAttribute(new Float32Array(MAX_SPRITES).fill(1), 1));
      shadowGeo.setAttribute('aSeed', new THREE.BufferAttribute(new Float32Array(MAX_SPRITES), 1));
      shadowGeo.setAttribute('aHit', new THREE.BufferAttribute(new Float32Array(MAX_SPRITES), 1));

      const makeOrbs = (layer: number, renderOrder: number) => {
        const m = new THREE.ShaderMaterial({
          vertexShader: ORB_VERT, fragmentShader: ORB_FRAG,
          uniforms: { ...orbU, uLayer: { value: layer } },
          transparent: true, depthTest: false, depthWrite: false, toneMapped: false,
        });
        materials.push(m);
        const pts = new THREE.Points(geo, m);
        pts.frustumCulled = false;
        pts.renderOrder = renderOrder;
        scene.add(pts);
      };
      makeOrbs(0, 1);                                    // far side of the ring, behind you
      c.stage.makeCutout(2);                             // you
      const shadowMat = new THREE.ShaderMaterial({       // shadows of the near orbs, on you
        vertexShader: ORB_VERT, fragmentShader: SHADOW_FRAG,
        uniforms: { uBody: c.stage.body.uniform, uRes: shadowRes, uLayer: { value: 1 } },
        transparent: true, depthTest: false, depthWrite: false, toneMapped: false,
        blending: THREE.CustomBlending, blendEquation: THREE.AddEquation,
        blendSrc: THREE.DstColorFactor, blendDst: THREE.ZeroFactor,
      });
      materials.push(shadowMat);
      const shadowPts = new THREE.Points(shadowGeo, shadowMat);
      shadowPts.frustumCulled = false;
      shadowPts.renderOrder = 2.5;
      scene.add(shadowPts);
      makeOrbs(1, 3);                                    // near side, in front of you

      c.stage.onResize(() => { c.stage.renderer.getDrawingBufferSize(shadowRes.value); });
      writeSprites();
    },

    update(f: Frame) {
      const dt = Number.isFinite(f.dt) ? Math.min(Math.max(f.dt, 0), 0.05) : 0;
      let gameDt = dt;
      if (Number.isFinite(f.t)) {
        if (Number.isFinite(gameTimeLast)) gameDt = Math.min(0.5, Math.max(0, f.t - gameTimeLast));
        gameTimeLast = f.t;
      }
      const previousPhase = game.phase;
      const present = ctx.stage.body.present || f.hands.length > 0;
      const openPalm = f.hands.some((hand) => hand.openness > 0.6);
      advanceOrbitGame(game, gameDt, { openPalm, present });
      // After a round, an open palm held a moment (once the result has been seen) plays again
      if (game.phase === 'over') {
        overFor += gameDt;
        againHold = openPalm && overFor > 2 ? againHold + gameDt : 0;
        if (againHold >= 0.8) { restartGame(); startOrbitGame(game); }
      } else { overFor = 0; againHold = 0; }
      if (previousPhase !== 'over' && game.phase === 'over') syncBestScore();
      if (game.phase === 'playing' && !game.paused) {
        const diff = orbitDifficulty(game.elapsed);
        if (diff.wave !== lastWave) {
          lastWave = diff.wave;
          waveBanner = 0;
          waveText = diff.wave === 2 ? 'WAVE 2 · obsidian comes faster' : 'WAVE 3 · the storm';
        }
        let starCount = 0, voidCount = 0;
        for (const shard of shards) { if (shard.kind === 'star') starCount++; else voidCount++; }
        if (game.elapsed >= nextStarAt && starCount < 6) {
          spawnShard('star');
          nextStarAt = game.elapsed + diff.starEvery;
        }
        if (game.elapsed >= nextVoidAt && voidCount < diff.maxVoids) {
          spawnShard('void');
          nextVoidAt = game.elapsed + diff.voidEvery;
        }
      }

      // The ring circles your chest and follows you
      const aspect = ctx.stage.aspect;
      const body = ctx.stage.body;
      const tx = body.present ? body.centroid.x : 0.5;
      const ty = body.present ? body.centroid.y - 0.13 : 0.42;
      const ca = 1 - Math.exp(-dt * 6);
      centerX += (tx - centerX) * ca;
      centerY += (ty - centerY) * ca;

      // Hands go in as full skeletons (synced to the picture): the physics treats them as solid
      const handCount = Math.min(f.hands.length, MAX_HANDS);
      orbHands[0] = null; orbHands[1] = null;
      for (let h = 0; h < handCount; h++) {
        const hand = f.hands[h];
        let slot = slotIds.indexOf(hand.id);
        if (slot < 0) {
          // a new hand takes a slot whose hand is not in this frame (an empty one first)
          const free = (k: number) => !f.hands.some((o) => o.id === slotIds[k]);
          slot = slotIds[0] === null ? 0 : slotIds[1] === null ? 1 : free(0) ? 0 : 1;
          slotIds[slot] = hand.id;
        }
        const pts = handPts[slot];
        for (let k = 0; k < 21; k++) {
          pts[k].x = (hand.lm[k].x - centerX) * aspect;
          pts[k].y = centerY - hand.lm[k].y;
        }
        handBuf[slot].open = hand.openness;
        orbHands[slot] = handBuf[slot];
      }

      if (pendingClick) {
        if (game.phase === 'over') { restartGame(); startOrbitGame(game); }
        else if (game.phase === 'ready') startOrbitGame(game);
        else if (game.phase === 'playing' && !game.paused) triggerBurst(pendingClick.x, pendingClick.y, f.t, 'click');
        pendingClick = null;
      }
      if (game.phase === 'playing' && !game.paused && handCount === 2) {
        const a = f.hands[0].palm, b = f.hands[1].palm;
        const distance = Math.hypot((a.x - b.x) * aspect, a.y - b.y);
        if (clap.update(distance, f.t)) fireSupernova((a.x + b.x) * 0.5, (a.y + b.y) * 0.5, f.t, 'clap');
      } else {
        clap.update(Number.NaN, f.t);
      }
      // (No pinch-to-burst: a pinch happens by accident while closing the hand)
      stepGlassOrbs(orbs, orbHands, dt);
      updateShardWorld(gameDt);
      writeSprites();

      // Supernova: a refraction ripple travelling through the room
      const age = f.t - burstAt;
      const shock = bgU.uShock.value;
      if (age >= 0 && age < 1.8) shock.set(burstX, 1 - burstY, age * 0.8, 0.03 * Math.exp(-age * 2.0));
      else shock.w = 0;

      drawGameHud(gameDt);
      bgU.uHurt.value = damageFlash;
      bgU.uTime.value = f.t;
    },

    dispose() {
      clickTarget?.removeEventListener('click', onCanvasClick);
      clickTarget = null;
      shards.length = 0;
      geo.dispose();
      shadowGeo.dispose();
      materials.forEach((m) => m.dispose());
    },
  };
}

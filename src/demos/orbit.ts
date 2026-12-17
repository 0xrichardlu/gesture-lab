import * as THREE from 'three';
import type { Frame, Hand } from '../core/gestures';
import { CLARITY_GLSL } from '../core/stage';
import type { Demo, DemoCtx } from './types';
import { ClapDetector, fadeWellStrength, gravityStrengthForGesture } from './orbit-physics';
import { burstGlassOrbs, createGlassOrbs, orbDepth, stepGlassOrbs, type GlassWell } from './orbit-glass';
import { advanceOrbitGame, awardOrbitBonus, collectOrbitShard, createOrbitGameState, damageOrbitCore, type OrbitGameState } from './orbit-game';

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
  x: number; y: number; z: number;
  vx: number; vy: number;
  phase: number;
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
attribute float aR, aPx, aKind, aLayer, aSeed;
uniform float uLayer;
varying vec2 vC; varying float vR, vKind, vSeed;
void main(){
  vC = aCenter; vR = aR; vKind = aKind; vSeed = aSeed;
  if (abs(aLayer - uLayer) > 0.5 || aPx <= 0.0) { gl_PointSize = 0.0; gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  gl_PointSize = aPx;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const ORB_FRAG = /* glsl */ `
uniform sampler2D uVideo;
uniform float uAspect, uTime;
varying vec2 vC; varying float vR, vKind, vSeed;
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
  col += vec3(1.0, 0.99, 0.96) * sp + vec3(0.8, 0.9, 1.0) * sp2;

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
varying vec2 vC; varying float vR, vKind, vSeed;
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

interface HandWell extends GlassWell { id: string | null; releaseElapsed: number; releaseStrength: number }

interface Sprite { sx: number; sy: number; depth: number; r: number; kind: number; seed: number }

export function orbit(): Demo {
  let ctx!: DemoCtx;
  const orbs = createGlassOrbs(ORB_COUNT);
  const wells: HandWell[] = [
    { id: null, x: 0, y: 0, strength: 0, releaseElapsed: 0, releaseStrength: 0 },
    { id: null, x: 0, y: 0, strength: 0, releaseElapsed: 0, releaseStrength: 0 },
  ];
  const physicsWells: (GlassWell | null)[] = [null, null];
  const slotUsed = [false, false];
  const pinchState = new Map<string, boolean>();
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
  const shadowGeo = new THREE.BufferGeometry();
  const sPos = new Float32Array(MAX_SPRITES * 3);
  const sPx = new Float32Array(MAX_SPRITES);
  const sprites: Sprite[] = Array.from({ length: MAX_SPRITES }, () => ({ sx: 0, sy: 0, depth: 0, r: 0, kind: 0, seed: 0 }));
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
      awardOrbitBonus(game, cleared * 25);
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
    const shard: GameShard = { kind, x, y, z, vx: 0, vy: 0, phase: random() * Math.PI * 2 };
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
      if (removed) { shards.splice(i, 1); continue; }
      shard.phase += dt * (shard.kind === 'star' ? 1.8 : -1.35);
    }
  };

  const restartGame = () => {
    shards.length = 0;
    game = createOrbitGameState(bestScore);
    nextStarAt = 0.8;
    nextVoidAt = 2.4;
    damageFlash = 0;
    pendingClick = null;
    burstAt = -Infinity;
    burstSource = '';
    clap = new ClapDetector();
    pinchState.clear();
    for (const well of wells) {
      well.id = null;
      well.strength = 0;
      well.releaseElapsed = 0;
      well.releaseStrength = 0;
    }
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
      // Held orbs circle just in front of / behind the hand; ring orbs span the depth of the ring
      s.depth = orbs.owner[i] >= 0 ? 0.25 + orbDepth(orbs, i) * 0.45 : orbDepth(orbs, i) * 1.4;
      s.r = orbs.radius[i];
      s.kind = 0;
      s.seed = i / orbs.n;
    }
    for (const shard of shards) {
      if (n >= MAX_SPRITES) break;
      const s = sprites[n++];
      s.sx = shard.x; s.sy = shard.y; s.depth = shard.z;
      s.r = shard.kind === 'star' ? 0.03 : 0.036;
      s.kind = shard.kind === 'star' ? 1 : 2;
      s.seed = ((shard.phase * 0.159) % 1 + 1) % 1;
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
    for (const name of ['position', 'aCenter', 'aR', 'aPx', 'aKind', 'aLayer', 'aSeed']) {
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
    g.textAlign = 'right';
    g.font = '300 22px system-ui, sans-serif';
    g.fillStyle = game.timeLeft <= 10 ? 'rgba(255, 170, 180, 1)' : 'rgba(255, 255, 255, 0.95)';
    g.fillText(`${Math.ceil(game.timeLeft)}`, w - 24, 52);
    g.textAlign = 'left';
    for (let i = 0; i < 3; i++) {
      g.beginPath(); g.arc(w - 58 + i * 14, 66, 3.6, 0, Math.PI * 2);
      if (i < game.shield) { g.fillStyle = 'rgba(255, 214, 150, 1)'; g.fill(); }
      else { g.strokeStyle = 'rgba(255, 255, 255, 0.6)'; g.lineWidth = 1; g.stroke(); }
    }
    g.restore();

    if (game.phase === 'countdown' || game.phase === 'over') {
      g.save();
      const cy = h * 0.5;
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = 'rgba(0, 6, 18, 0.8)'; g.shadowBlur = 16;
      g.fillStyle = 'rgba(236, 242, 255, 0.9)'; g.font = '600 11px system-ui, sans-serif';
      g.fillText(game.phase === 'over' ? 'CORE SECURED' : 'STARDUST GUARD', w / 2, cy - 54);
      if (game.phase === 'countdown') {
        g.fillStyle = '#fff'; g.font = '200 64px system-ui, sans-serif';
        g.fillText(String(Math.max(1, Math.ceil(game.countdown))), w / 2, cy);
        g.fillStyle = 'rgba(255, 255, 255, 0.92)'; g.font = '13px system-ui, sans-serif';
        g.fillText('Open palms catch gold · fists knock obsidian away · clap to ripple the room', w / 2, cy + 52);
      } else {
        g.fillStyle = '#fff'; g.font = '200 48px system-ui, sans-serif';
        g.fillText(String(game.score), w / 2, cy - 6);
        g.fillStyle = 'rgba(255, 255, 255, 0.9)'; g.font = '12px system-ui, sans-serif';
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
        held: [...orbs.owner].filter((k) => k >= 0).length,
        center: { x: centerX, y: centerY },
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
      // Full natural brightness; only real highlights bloom
      const scene = c.stage.newScene(1.0);
      c.stage.bloom.strength = 0.45;
      c.stage.bloom.radius = 0.35;
      c.stage.bloom.threshold = 1.05;
      c.setHint('Glass planets orbit you · open palm gathers them · fist knocks them away · clap to ripple the room');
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
      // The shadow pass reuses the orb vertex shader; it only needs position, size and kind
      shadowGeo.setAttribute('position', dyn(sPos, 3));
      shadowGeo.setAttribute('aPx', dyn(sPx, 1));
      shadowGeo.setAttribute('aKind', dyn(aKind, 1));
      shadowGeo.setAttribute('aCenter', new THREE.BufferAttribute(new Float32Array(MAX_SPRITES * 2), 2));
      shadowGeo.setAttribute('aR', new THREE.BufferAttribute(new Float32Array(MAX_SPRITES), 1));
      shadowGeo.setAttribute('aLayer', new THREE.BufferAttribute(new Float32Array(MAX_SPRITES).fill(1), 1));
      shadowGeo.setAttribute('aSeed', new THREE.BufferAttribute(new Float32Array(MAX_SPRITES), 1));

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

      // The ring circles your chest and follows you
      const aspect = ctx.stage.aspect;
      const body = ctx.stage.body;
      const tx = body.present ? body.centroid.x : 0.5;
      const ty = body.present ? body.centroid.y - 0.13 : 0.42;
      const ca = 1 - Math.exp(-dt * 6);
      centerX += (tx - centerX) * ca;
      centerY += (ty - centerY) * ca;

      // Hands: the palm position goes straight in (tracking is already smoothed and synced to the picture)
      slotUsed[0] = false;
      slotUsed[1] = false;
      const handCount = Math.min(f.hands.length, MAX_HANDS);
      const strengthAlpha = 1 - Math.exp(-dt * 20);
      for (let h = 0; h < handCount; h++) {
        const hand = f.hands[h];
        let slot = wells.findIndex((well) => well.id === hand.id);
        if (slot < 0) slot = slotUsed[0] ? 1 : 0;
        const well = wells[slot];
        if (well.id !== hand.id) {
          well.id = hand.id;
          well.strength = 0;
        }
        slotUsed[slot] = true;
        well.releaseElapsed = 0;
        well.releaseStrength = 0;
        well.x = (hand.palm.x - centerX) * aspect;
        well.y = centerY - hand.palm.y;
        well.strength += (gravityStrengthForGesture(hand.gesture) - well.strength) * strengthAlpha;
      }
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
        physicsWells[slot] = Math.abs(well.strength) > 0.015 ? well : null;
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
          if (triggerBurst(hand.pinchPt.x, hand.pinchPt.y, f.t, 'pinch')) didBurst = true;
        }
        pinchState.set(hand.id, hand.pinching);
      }
      for (const id of pinchState.keys()) if (!f.hands.some((hand) => hand.id === id)) pinchState.delete(id);

      stepGlassOrbs(orbs, physicsWells, dt);
      updateShardWorld(gameDt, f.hands);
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

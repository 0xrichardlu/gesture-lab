import * as THREE from 'three';
import type { Frame, Hand } from '../core/gestures';
import type { Demo, DemoCtx } from './types';
import { burstOrbit, ClapDetector, fadeWellStrength, gravityStrengthForGesture, stepOrbit, type GravityWell, type OrbitParticles } from './orbit-physics';
import { advanceOrbitGame, awardOrbitBonus, collectOrbitShard, createOrbitGameState, damageOrbitCore, type OrbitGameState } from './orbit-game';

const PARTICLE_COUNT = 512;
const MAX_HANDS = 2;
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
const CAMERA_DISTANCE = 10;

type ShardKind = 'star' | 'void';
interface GameShard {
  kind: ShardKind;
  x: number; y: number; z: number;
  vx: number; vy: number;
  phase: number;
  object: THREE.Group;
  core: THREE.Mesh;
  halo: THREE.Mesh;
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

const vertexShader = /* glsl */ `
attribute float aSize, aHue, aEnergy, aLayer;
attribute vec2 aVelocity;
uniform float uPointScale, uLayer, uFlash;
varying float vHue, vEnergy, vSpeed;
varying vec2 vVelocity;
void main() {
  vHue = aHue;
  vEnergy = aEnergy * (1.0 + uFlash * 1.8);
  vVelocity = aVelocity;
  vSpeed = min(length(aVelocity), 2.8);
  if (abs(aLayer - uLayer) > 0.5) {
    gl_PointSize = 0.0;
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = clamp(uPointScale * aSize * (1.0 + vSpeed * 0.12) * (10.0 / -mv.z), 1.0, 42.0);
  gl_Position = projectionMatrix * mv;
}`;

const fragmentShader = /* glsl */ `
varying float vHue, vEnergy, vSpeed;
varying vec2 vVelocity;
void main() {
  vec2 q = (gl_PointCoord - 0.5) * 2.0;
  vec2 dir = normalize(vVelocity + vec2(0.0001, 0.0002));
  vec2 side = vec2(-dir.y, dir.x);
  float along = dot(q, dir), across = dot(q, side);
  float stretch = 1.0 + min(vSpeed, 2.0) * 0.55;
  float d = length(vec2(along / stretch, across * 1.35));
  float core = exp(-d * d * 25.0);
  float halo = exp(-d * d * 4.2) * 0.24;
  vec3 cyan = vec3(0.26, 0.72, 1.25);
  vec3 violet = vec3(0.82, 0.42, 1.3);
  vec3 gold = vec3(1.35, 0.84, 0.4);
  vec3 tint = mix(cyan, violet, smoothstep(0.18, 0.72, vHue));
  tint = mix(tint, gold, smoothstep(0.82, 1.0, vHue) * 0.75);
  float alpha = (core + halo) * vEnergy * smoothstep(1.0, 0.72, d);
  gl_FragColor = vec4(tint * alpha, alpha);
}`;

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
  const hue = new Float32Array(PARTICLE_COUNT);
  const energy = new Float32Array(PARTICLE_COUNT);
  const layer = new Float32Array(PARTICLE_COUNT);
  const depth = new Float32Array(PARTICLE_COUNT);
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
  let pointMats: THREE.ShaderMaterial[] = [];
  const ringGeos: THREE.BufferGeometry[] = [];
  const ringMats: THREE.LineBasicMaterial[] = [];
  let burstRing: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial> | undefined;
  let anchorGeo: THREE.SphereGeometry | undefined;
  let centralStarMat: THREE.MeshBasicMaterial | undefined;
  const shardCoreGeo = new THREE.OctahedronGeometry(0.055, 0);
  const shardHaloGeo = new THREE.SphereGeometry(0.082, 10, 8);
  const starShardMat = new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(0.42, 1.12, 1.65), toneMapped: false });
  const voidShardMat = new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(1.35, 0.3, 0.9), toneMapped: false });
  const starHaloMat = new THREE.MeshBasicMaterial({ color: 0x54cfff, transparent: true, opacity: 0.16, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false });
  const voidHaloMat = new THREE.MeshBasicMaterial({ color: 0xff3fba, transparent: true, opacity: 0.18, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false });
  let anchorMats: THREE.MeshBasicMaterial[] = [];
  let anchors: THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial>[] = [];
  let flashUniform: { value: number } = { value: 0 };
  let worldH = 1;
  let sceneRef: THREE.Scene | null = null;
  let burstAt = -Infinity;
  let burstX = 0, burstY = 0;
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
      y: 0.5 - (event.clientY - rect.top) / rect.height,
    };
  };

  const random = () => {
    randomSeed ^= randomSeed << 13;
    randomSeed ^= randomSeed >>> 17;
    randomSeed ^= randomSeed << 5;
    return (randomSeed >>> 0) / 0x100000000;
  };

  const makeShard = (kind: ShardKind, x: number, y: number, z: number): GameShard => {
    const object = new THREE.Group();
    const core = new THREE.Mesh(shardCoreGeo, kind === 'star' ? starShardMat : voidShardMat);
    const halo = new THREE.Mesh(shardHaloGeo, kind === 'star' ? starHaloMat : voidHaloMat);
    halo.scale.setScalar(1.7);
    object.add(halo, core);
    return { kind, x, y, z, vx: 0, vy: 0, phase: random() * Math.PI * 2, object, core, halo };
  };

  const removeShard = (index: number) => {
    const [shard] = shards.splice(index, 1);
    if (shard) sceneRef?.remove(shard.object);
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
    burstOrbit(particles, (x - 0.5) * ctx.stage.aspect, 0.5 - y, 2.25);
    burstAt = time;
    burstX = (x - 0.5) * ctx.stage.aspect;
    burstY = 0.5 - y;
    burstSource = source;
    burstEnergy.fill(1.8);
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
    sceneRef?.add(shard.object);
  };

  const updateShardWorld = (dt: number, hands: readonly Hand[]) => {
    if (game.phase !== 'playing') return;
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
      shard.core.rotation.set(shard.phase * 0.7, shard.phase, shard.phase * 0.4);
      shard.halo.rotation.z = -shard.phase * 0.3;

      const projected = ctx.stage.toWorld(shard.x, shard.y, worldPosition, shard.z);
      shard.object.position.copy(projected);
      const perspectiveScale = CAMERA_DISTANCE / (CAMERA_DISTANCE - shard.z);
      const pulse = 0.88 + 0.12 * Math.sin(shard.phase * 2);
      shard.object.scale.setScalar(perspectiveScale * pulse);
      const order = shard.z <= 0 ? 1 : 3;
      shard.core.renderOrder = order;
      shard.halo.renderOrder = order;
    }
  };

  const makeRing = (rx: number, ry: number, phase: number) => {
    const points: THREE.Vector3[] = [];
    for (let i = 0; i < 128; i++) {
      const a = i / 128 * Math.PI * 2;
      points.push(new THREE.Vector3(Math.cos(a + phase) * rx, Math.sin(a + phase) * ry, -0.45));
    }
    const geometry = new THREE.BufferGeometry().setFromPoints(points);
    const material = new THREE.LineBasicMaterial({ color: 0x5ca7ed, transparent: true, opacity: 0.12, depthTest: false, depthWrite: false, toneMapped: false });
    const line = new THREE.LineLoop(geometry, material);
    line.renderOrder = 0;
    return { geometry, material, line };
  };

  const handPoint = (hand: Hand) => ({
    x: (hand.palm.x - 0.5) * ctx.stage.aspect,
    y: 0.5 - hand.palm.y,
  });

  const smoothWell = (well: HandWell, x: number, y: number, strength: number, dt: number) => {
    const posAlpha = 1 - Math.exp(-dt * 14);
    const strengthAlpha = 1 - Math.exp(-dt * 10);
    well.x += (x - well.x) * posAlpha;
    well.y += (y - well.y) * posAlpha;
    well.strength += (strength - well.strength) * strengthAlpha;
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
      const angle = particles.phase[i];
      const radius = 0.035 + Math.sqrt((i + 0.5) / PARTICLE_COUNT) * 0.48;
      particles.x[i] = Math.cos(angle) * radius * ctx.stage.aspect * 0.78;
      particles.y[i] = Math.sin(angle) * radius * 0.58;
      const orbitSpeed = Math.sqrt(radius) * 0.28;
      particles.vx[i] = -Math.sin(angle) * orbitSpeed;
      particles.vy[i] = Math.cos(angle) * orbitSpeed;
      burstEnergy[i] = 0;
    }
  };

  const drawGameHud = (dt: number) => {
    const g = ctx.hud;
    const w = ctx.stage.width, h = ctx.stage.height;
    g.clearRect(0, 0, w, h);
    if (game.phase === 'over' && game.score > bestScore) syncBestScore();

    g.save();
    g.textBaseline = 'middle';
    g.fillStyle = 'rgba(5, 9, 22, 0.76)';
    g.strokeStyle = 'rgba(125, 194, 255, 0.25)';
    g.lineWidth = 1;
    g.beginPath(); g.roundRect(16, 16, 314, 76, 13); g.fill(); g.stroke();
    g.font = '600 11px system-ui, sans-serif';
    g.fillStyle = '#92cfff'; g.fillText('STARDUST GUARD', 30, 34);
    g.font = '500 16px system-ui, sans-serif';
    g.fillStyle = '#fff2cd'; g.fillText(`SCORE  ${String(game.score).padStart(4, '0')}`, 30, 63);
    g.font = '600 13px system-ui, sans-serif';
    g.fillStyle = game.timeLeft <= 10 ? '#ff8cb4' : '#d9e8ff';
    g.textAlign = 'right'; g.fillText(`${Math.ceil(game.timeLeft)}s`, 314, 37);
    for (let i = 0; i < 3; i++) {
      g.beginPath(); g.arc(273 + i * 13, 65, 4, 0, Math.PI * 2);
      g.fillStyle = i < game.shield ? '#ff75c7' : 'rgba(255,117,199,.22)'; g.fill();
    }
    g.textAlign = 'left';
    if (game.combo > 1 && game.comboRemaining > 0) {
      g.font = '700 13px system-ui, sans-serif'; g.fillStyle = '#7ce7ff';
      g.fillText(`COMBO  ×${game.combo}`, 30, 82);
    }
    g.restore();

    if (game.phase === 'countdown' || game.phase === 'over') {
      g.save();
      const panelW = Math.min(420, w - 32), panelH = game.phase === 'over' ? 188 : 156;
      const x = (w - panelW) / 2, y = (h - panelH) / 2;
      g.fillStyle = 'rgba(4, 7, 18, 0.82)'; g.strokeStyle = 'rgba(120, 197, 255, 0.36)'; g.lineWidth = 1;
      g.beginPath(); g.roundRect(x, y, panelW, panelH, 18); g.fill(); g.stroke();
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillStyle = '#8edfff'; g.font = '600 11px system-ui, sans-serif';
      g.fillText(game.phase === 'over' ? 'CORE SECURED' : 'STARDUST GUARD', w / 2, y + 32);
      if (game.phase === 'countdown') {
        g.fillStyle = '#fff3d3'; g.font = '300 44px system-ui, sans-serif';
        g.fillText(String(Math.max(1, Math.ceil(game.countdown))), w / 2, y + 82);
        g.fillStyle = '#d6d9e3'; g.font = '13px system-ui, sans-serif';
        g.fillText('Open palms collect · fists deflect · clap to burst', w / 2, y + 124);
      } else {
        g.fillStyle = '#fff3d3'; g.font = '300 32px system-ui, sans-serif';
        g.fillText(`${game.score} points`, w / 2, y + 78);
        g.fillStyle = '#b7c8dc'; g.font = '13px system-ui, sans-serif';
        g.fillText(`BEST  ${bestScore}`, w / 2, y + 112);
        g.fillText('Tap or click to play again', w / 2, y + 150);
      }
      g.restore();
    }

    damageFlash = Math.max(0, damageFlash - dt * 1.8);
    if (damageFlash > 0) {
      const glow = g.createRadialGradient(w / 2, h / 2, h * 0.12, w / 2, h / 2, Math.max(w, h) * 0.62);
      glow.addColorStop(0, 'rgba(255,45,138,0)');
      glow.addColorStop(1, `rgba(255,45,138,${damageFlash * 0.48})`);
      g.fillStyle = glow; g.fillRect(0, 0, w, h);
    }
  };

  return {
    title: 'Orbit',
    get debug() {
      return {
        lastBurstAt: burstAt, burstSource,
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
      const scene = c.stage.newScene(0.36);
      sceneRef = scene;
      c.stage.bloom.strength = 0.82;
      c.stage.bloom.radius = 0.62;
      c.stage.bloom.threshold = 0.62;
      c.setHint('Catch cyan shards with open palms · repel void shards with fists · clap to supernova');
      worldH = c.stage.worldH;

      for (let i = 0; i < PARTICLE_COUNT; i++) {
        const angle = i * GOLDEN_ANGLE;
        const radius = 0.035 + Math.sqrt((i + 0.5) / PARTICLE_COUNT) * 0.48;
        particles.phase[i] = angle;
        particles.x[i] = Math.cos(angle) * radius * c.stage.aspect * 0.78;
        particles.y[i] = Math.sin(angle) * radius * 0.58;
        const orbitSpeed = Math.sqrt(radius) * 0.28;
        particles.vx[i] = -Math.sin(angle) * orbitSpeed;
        particles.vy[i] = Math.cos(angle) * orbitSpeed;
        depth[i] = -1.8 + ((i * 43) % 100) / 100 * 3.2;
        const projected = c.stage.toWorld(0.5 + particles.x[i] / c.stage.aspect, 0.5 - particles.y[i], worldPosition, depth[i]);
        position[i * 3] = projected.x;
        position[i * 3 + 1] = projected.y;
        position[i * 3 + 2] = projected.z;
        velocity[i * 2] = particles.vx[i];
        velocity[i * 2 + 1] = particles.vy[i];
        size[i] = 0.55 + ((i * 37) % 100) / 100 * 0.85;
        hue[i] = ((i * 53) % 100) / 100;
        energy[i] = 0.28 + ((i * 29) % 100) / 100 * 0.62;
        layer[i] = depth[i] <= 0 ? 0 : 1;
      }

      pointGeo.setAttribute('position', new THREE.BufferAttribute(position, 3).setUsage(THREE.DynamicDrawUsage));
      pointGeo.setAttribute('aVelocity', new THREE.BufferAttribute(velocity, 2).setUsage(THREE.DynamicDrawUsage));
      pointGeo.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
      pointGeo.setAttribute('aHue', new THREE.BufferAttribute(hue, 1));
      pointGeo.setAttribute('aEnergy', new THREE.BufferAttribute(energy, 1).setUsage(THREE.DynamicDrawUsage));
      pointGeo.setAttribute('aLayer', new THREE.BufferAttribute(layer, 1));

      const pointScale = { value: 4.2 };
      flashUniform = { value: 0 };
      const makePoints = (pointLayer: number, renderOrder: number) => {
        const material = new THREE.ShaderMaterial({
          vertexShader,
          fragmentShader,
          uniforms: { uPointScale: pointScale, uLayer: { value: pointLayer }, uFlash: flashUniform },
          transparent: true,
          depthTest: false,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
          toneMapped: false,
        });
        pointMats.push(material);
        const points = new THREE.Points(pointGeo, material);
        points.frustumCulled = false;
        points.renderOrder = renderOrder;
        scene.add(points);
      };
      makePoints(0, 1);
      c.stage.makeCutout(2);
      makePoints(1, 3);

      for (const [rx, ry, phase] of [[0.38, 0.22, 0], [0.62, 0.34, 0.45], [0.9, 0.42, -0.28]]) {
        const ring = makeRing(rx * c.stage.aspect * worldH, ry * worldH, phase);
        ringGeos.push(ring.geometry);
        ringMats.push(ring.material);
        scene.add(ring.line);
      }

      centralStarMat = new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(1.7, 1.2, 0.65), toneMapped: false });
      anchorGeo = new THREE.SphereGeometry(0.072 * worldH, 14, 10);
      const centralStar = new THREE.Mesh(anchorGeo, centralStarMat);
      centralStar.renderOrder = 1;
      scene.add(centralStar);
      anchorMats = [
        new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(0.38, 1.05, 1.7), toneMapped: false }),
        new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(1.35, 0.55, 1.65), toneMapped: false }),
      ];
      anchors = anchorMats.map((material, i) => {
        const node = new THREE.Mesh(anchorGeo!, material);
        node.visible = false;
        node.renderOrder = 3;
        node.scale.setScalar(i === 0 ? 0.82 : 0.68);
        scene.add(node);
        return node;
      });

      const ringMaterial = new THREE.MeshBasicMaterial({
        color: new THREE.Color().setRGB(2.0, 1.15, 0.5),
        transparent: true,
        opacity: 0,
        depthTest: false,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        toneMapped: false,
      });
      burstRing = new THREE.Mesh(new THREE.RingGeometry(0.92, 1, 72), ringMaterial);
      burstRing.visible = false;
      burstRing.renderOrder = 1;
      scene.add(burstRing);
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
        anchors[slot].visible = Math.abs(well.strength) > 0.04;
        if (anchors[slot].visible) {
          const anchor = ctx.stage.toWorld(0.5 + well.x / ctx.stage.aspect, 0.5 - well.y, worldPosition, 0.18);
          anchors[slot].position.copy(anchor);
          anchors[slot].scale.setScalar((0.68 + Math.min(Math.abs(well.strength), 2) * 0.1) * CAMERA_DISTANCE / (CAMERA_DISTANCE - 0.18));
        }
      }

      activeWells.length = 0;
      for (const well of wells) if (Math.abs(well.strength) > 0.015) activeWells.push(well);
      stepOrbit(particles, activeWells, dt);

      for (let i = 0; i < PARTICLE_COUNT; i++) {
        const projected = ctx.stage.toWorld(0.5 + particles.x[i] / ctx.stage.aspect, 0.5 - particles.y[i], worldPosition, depth[i]);
        position[i * 3] = projected.x;
        position[i * 3 + 1] = projected.y;
        position[i * 3 + 2] = projected.z;
        velocity[i * 2] = particles.vx[i];
        velocity[i * 2 + 1] = particles.vy[i];
        burstEnergy[i] *= Math.exp(-dt * 1.5);
        energy[i] = 0.28 + ((i * 29) % 100) / 100 * 0.62 + burstEnergy[i];
      }
      (pointGeo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
      (pointGeo.getAttribute('aVelocity') as THREE.BufferAttribute).needsUpdate = true;
      (pointGeo.getAttribute('aEnergy') as THREE.BufferAttribute).needsUpdate = true;

      let didBurst = false;
      if (pendingClick) {
        if (game.phase === 'over') restartGame();
        else if (game.phase === 'playing' && triggerBurst(pendingClick.x, pendingClick.y, f.t, 'click')) didBurst = true;
        pendingClick = null;
      }
      if (game.phase === 'playing' && handCount === 2) {
        const a = f.hands[0].palm, b = f.hands[1].palm;
        const distance = Math.hypot((a.x - b.x) * ctx.stage.aspect, a.y - b.y);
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

      const flash = Math.max(0, 1 - (f.t - burstAt) / 0.55);
      flashUniform.value = flash;
      if (burstRing) {
        burstRing.visible = flash > 0;
        if (burstRing.visible) {
          burstRing.position.set(burstX * worldH, burstY * worldH, 0.08);
          burstRing.scale.setScalar(0.08 + (1 - flash) * worldH * 0.45);
          burstRing.material.opacity = flash * 0.82;
        }
      }
      drawGameHud(gameDt);
    },

    dispose() {
      clickTarget?.removeEventListener('click', onCanvasClick);
      clickTarget = null;
      for (let i = shards.length - 1; i >= 0; i--) removeShard(i);
      sceneRef = null;
      pointGeo.dispose();
      pointMats.forEach((material) => material.dispose());
      ringGeos.forEach((geometry) => geometry.dispose());
      ringMats.forEach((material) => material.dispose());
      burstRing?.geometry.dispose();
      burstRing?.material.dispose();
      anchorGeo?.dispose();
      centralStarMat?.dispose();
      anchorMats.forEach((material) => material.dispose());
      shardCoreGeo.dispose();
      shardHaloGeo.dispose();
      starShardMat.dispose();
      voidShardMat.dispose();
      starHaloMat.dispose();
      voidHaloMat.dispose();
    },
  };
}

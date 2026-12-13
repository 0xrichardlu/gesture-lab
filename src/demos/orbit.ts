import * as THREE from 'three';
import type { Frame, Hand } from '../core/gestures';
import type { Demo, DemoCtx } from './types';
import { burstOrbit, ClapDetector, fadeWellStrength, gravityStrengthForGesture, stepOrbit, type GravityWell, type OrbitParticles } from './orbit-physics';

const PARTICLE_COUNT = 512;
const MAX_HANDS = 2;
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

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
  const burstEnergy = new Float32Array(PARTICLE_COUNT);
  const wells: HandWell[] = [
    { id: null, x: 0, y: 0, strength: 0, releaseElapsed: 0, releaseStrength: 0 },
    { id: null, x: 0, y: 0, strength: 0, releaseElapsed: 0, releaseStrength: 0 },
  ];
  const activeWells: GravityWell[] = [];
  const slotUsed = [false, false];
  const pinchState = new Map<string, boolean>();
  const clap = new ClapDetector();
  const pointGeo = new THREE.BufferGeometry();
  let pointMats: THREE.ShaderMaterial[] = [];
  const ringGeos: THREE.BufferGeometry[] = [];
  const ringMats: THREE.LineBasicMaterial[] = [];
  let burstRing: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial> | undefined;
  let anchorGeo: THREE.SphereGeometry | undefined;
  let centralStarMat: THREE.MeshBasicMaterial | undefined;
  let anchorMats: THREE.MeshBasicMaterial[] = [];
  let anchors: THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial>[] = [];
  let flashUniform: { value: number } = { value: 0 };
  let worldH = 1;
  let burstAt = -Infinity;
  let burstX = 0, burstY = 0;
  let burstSource = '';
  let pendingClick: { x: number; y: number } | null = null;
  let clickTarget: HTMLElement | null = null;
  const onCanvasClick = (event: MouseEvent) => {
    if (!clickTarget) return;
    const rect = clickTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    pendingClick = {
      x: ((event.clientX - rect.left) / rect.width - 0.5) * ctx.stage.aspect,
      y: 0.5 - (event.clientY - rect.top) / rect.height,
    };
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

  const triggerBurst = (x: number, y: number, time: number, source: string) => {
    if (!clap.trigger(time)) return false;
    burstOrbit(particles, x, y, 2.25);
    burstAt = time;
    burstX = x;
    burstY = y;
    burstSource = source;
    burstEnergy.fill(1.8);
    return true;
  };

  const smoothWell = (well: HandWell, x: number, y: number, strength: number, dt: number) => {
    const posAlpha = 1 - Math.exp(-dt * 14);
    const strengthAlpha = 1 - Math.exp(-dt * 10);
    well.x += (x - well.x) * posAlpha;
    well.y += (y - well.y) * posAlpha;
    well.strength += (strength - well.strength) * strengthAlpha;
  };

  return {
    title: 'Orbit',
    get debug() { return { lastBurstAt: burstAt, burstSource }; },
    needsBody: true,
    guide: [
      ['Open your palm', 'pull stardust into orbit'],
      ['Make a fist', 'push the stars away'],
      ['Use both hands', 'shape a binary-star orbit'],
      ['Bring both hands together', 'ignite a supernova'],
    ],

    init(c: DemoCtx) {
      ctx = c;
      clickTarget = c.stage.hudCanvas.parentElement;
      clickTarget?.addEventListener('click', onCanvasClick);
      const scene = c.stage.newScene(0.36);
      c.stage.bloom.strength = 0.82;
      c.stage.bloom.radius = 0.62;
      c.stage.bloom.threshold = 0.62;
      c.setHint('Open palm to attract · fist to repel · bring hands together for a supernova');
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
        position[i * 3] = particles.x[i] * worldH;
        position[i * 3 + 1] = particles.y[i] * worldH;
        position[i * 3 + 2] = (i % 7) * 0.08 - 0.24;
        velocity[i * 2] = particles.vx[i];
        velocity[i * 2 + 1] = particles.vy[i];
        size[i] = 0.55 + ((i * 37) % 100) / 100 * 0.85;
        hue[i] = ((i * 53) % 100) / 100;
        energy[i] = 0.28 + ((i * 29) % 100) / 100 * 0.62;
        layer[i] = i % 3 === 0 ? 0 : 1;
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
        node.renderOrder = 1;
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
          anchors[slot].position.set(well.x * worldH, well.y * worldH, 0.12);
          anchors[slot].scale.setScalar(0.68 + Math.min(Math.abs(well.strength), 2) * 0.1);
        }
      }

      activeWells.length = 0;
      for (const well of wells) if (Math.abs(well.strength) > 0.015) activeWells.push(well);
      stepOrbit(particles, activeWells, dt);

      for (let i = 0; i < PARTICLE_COUNT; i++) {
        position[i * 3] = particles.x[i] * worldH;
        position[i * 3 + 1] = particles.y[i] * worldH;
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
        if (triggerBurst(pendingClick.x, pendingClick.y, f.t, 'click')) didBurst = true;
        pendingClick = null;
      }
      if (handCount === 2) {
        const a = f.hands[0].palm, b = f.hands[1].palm;
        const distance = Math.hypot((a.x - b.x) * ctx.stage.aspect, a.y - b.y);
        if (clap.update(distance, f.t)) {
          const x = ((a.x + b.x) * 0.5 - 0.5) * ctx.stage.aspect;
          const y = 0.5 - (a.y + b.y) * 0.5;
          burstOrbit(particles, x, y, 2.25);
          burstAt = f.t;
          burstX = x;
          burstY = y;
          burstSource = 'clap';
          burstEnergy.fill(1.8);
          didBurst = true;
        }
      } else {
        clap.update(Number.NaN, f.t);
      }

      for (let h = 0; h < handCount; h++) {
        const hand = f.hands[h];
        const wasPinching = pinchState.get(hand.id) ?? false;
        if (hand.pinching && !wasPinching && !didBurst) {
          const p = { x: (hand.pinchPt.x - 0.5) * ctx.stage.aspect, y: 0.5 - hand.pinchPt.y };
          if (triggerBurst(p.x, p.y, f.t, 'pinch')) didBurst = true;
        }
        pinchState.set(hand.id, hand.pinching);
      }
      for (const id of pinchState.keys()) if (!f.hands.some((hand) => hand.id === id)) pinchState.delete(id);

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
    },

    dispose() {
      clickTarget?.removeEventListener('click', onCanvasClick);
      clickTarget = null;
      pointGeo.dispose();
      pointMats.forEach((material) => material.dispose());
      ringGeos.forEach((geometry) => geometry.dispose());
      ringMats.forEach((material) => material.dispose());
      burstRing?.geometry.dispose();
      burstRing?.material.dispose();
      anchorGeo?.dispose();
      centralStarMat?.dispose();
      anchorMats.forEach((material) => material.dispose());
    },
  };
}

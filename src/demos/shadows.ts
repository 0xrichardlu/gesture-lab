import * as THREE from 'three';
import type { Frame, Hand, Pt } from '../core/gestures';
import type { Demo, DemoCtx } from './types';
import { drawCritter, newCritter, stepCritter, type Critter, type Kind } from './critters';

/**
 * Shadows: a campfire below the frame lights the room, and your hands and body throw shadows onto the
 * wall behind you. Classic hand-shadow poses come alive: hold one and the shadow opens its eyes; let go
 * and it jumps off your hand and runs away across the wall.
 *
 * The shadow is a projection: a point P (screen coords, aspect-corrected) lands on the wall at
 * L + (P - L) * K, with the light L below the frame. Hands are drawn crisply from their landmarks into a
 * 2D "shadow canvas" (R = shadow, G = eyes, B = embers); the body's shadow comes from the segmentation
 * mask, sampled through the inverse projection in the shader. The shadow only darkens the wall, not you.
 */

const K = 1.2;            // shadow magnification (how far the wall is behind you)
const LIGHT_Y = 1.25;     // light position below the frame, in frame heights
const HOLD = 0.35;        // seconds a pose is held before the shadow comes alive
const CW = 640;           // shadow canvas width

const quadVert = /* glsl */ `varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const viewFrag = /* glsl */ `
uniform sampler2D uVideo, uBody, uShadow;
uniform vec2 uLight, uShadowTexel;
uniform float uAspect, uK, uFlicker, uPen, uBodyOn;
varying vec2 vUv;

float bodyAt(vec2 s){                      // mask at screen coords (y down), video orientation
  return texture2D(uBody, vec2(1.0 - s.x, 1.0 - s.y)).r;
}
void main(){
  vec2 a = vec2(uAspect, 1.0);
  vec2 s = vec2(vUv.x, 1.0 - vUv.y);       // screen coords, y down
  vec2 vid = vec2(1.0 - vUv.x, vUv.y);     // the video is mirrored on screen
  vec3 c = texture2D(uVideo, vid).rgb;
  // You (the person mask), with a soft edge: the mask is low-res, and a sharp threshold looks cut out
  float pm = 0.0;
  for (int i = 0; i < 8; i++) {
    float an = float(i) * 2.39996, r = sqrt((float(i) + 0.5) / 8.0);
    pm += texture2D(uBody, vid + vec2(cos(an), sin(an)) * r * vec2(0.005 / uAspect, 0.005)).r;
  }
  float person = smoothstep(0.2, 0.8, pm / 8.0) * uBodyOn;

  // Body shadow: which screen point casts onto this spot of the wall (inverse projection), softened
  vec2 p = (uLight + (s * a - uLight) / uK) / a;
  p.y = min(p.y, 0.985);                   // whoever is cut off by the bottom edge continues below it
  // The body is far from the wall, so its shadow has a wide penumbra (this also hides the low-res mask)
  float bs = 0.0;
  for (int i = 0; i < 16; i++) {
    float a = float(i) * 2.39996, r = sqrt((float(i) + 0.5) / 16.0);
    bs += bodyAt(p + vec2(cos(a), sin(a)) * r * vec2(0.016 / uAspect, 0.016));
  }
  bs = smoothstep(0.25, 0.8, bs / 16.0) * uBodyOn;
  if (p.x < 0.0 || p.x > 1.0) bs = 0.0;

  // Hand shadows and lights from the canvas, with a soft penumbra
  vec2 hs = vec2(0.0);
  for (int i = 0; i < 12; i++) {
    float a = float(i) * 2.39996, r = sqrt((float(i) + 0.5) / 12.0);
    hs += texture2D(uShadow, vUv + vec2(cos(a), sin(a)) * r * uShadowTexel * uPen * 1.6).rg;
  }
  hs /= 12.0;
  vec3 sharp = texture2D(uShadow, vUv).rgb;
  float glow = sharp.g, ember = sharp.b;

  float sh = clamp(max(bs, hs.r) * (1.0 - glow), 0.0, 1.0) * (1.0 - person);

  // Fire light: a warm point light below the frame with inverse-square-ish falloff, flickering.
  // Shadows block only the fire; what remains is a faint, neutral night ambient (no blue tint).
  float d = length((s - vec2(uLight.x / uAspect, 1.2)) * a);
  float beam = uFlicker * 0.85 / (0.42 + d * d * 0.9);
  vec3 warm = vec3(1.0, 0.62, 0.32);
  vec3 light = vec3(0.035, 0.037, 0.045) + warm * beam * (1.0 - sh);
  vec3 col = c * light * 1.3;
  // Your body is lit from below: a warm rim along its lower edges
  col += c * warm * person * smoothstep(0.2, 1.0, s.y) * 0.25 * uFlicker;
  col += vec3(1.0, 0.85, 0.6) * glow * 1.25 * (1.0 - person);   // eyes (on the wall, so behind you)
  col += vec3(1.0, 0.45, 0.12) * ember * 1.4;  // embers
  gl_FragColor = vec4(col, 1.0);
}`;

interface Pose {
  kind: Kind;
  held: number;
  lost: number;
  alive: boolean;
  open: number;                 // eye opening 0..1
  at: { x: number; y: number }; // canvas px of the creature's body (for the hand-off)
  eye: { x: number; y: number };
  s: number;
  dir: 1 | -1;
  hands: Hand[];                // the hands making the pose (for the snapshot on release)
}

interface Ember { x: number; y: number; vx: number; vy: number; life: number; r: number }
interface Sprite { img: HTMLCanvasElement; ox: number; oy: number }

export function shadows(): Demo {
  let ctx: DemoCtx;
  let aspect = 16 / 9, CH = 360;
  const canvas = document.createElement('canvas');
  const g = canvas.getContext('2d')!;
  let tex: THREE.CanvasTexture;
  let mat: THREE.ShaderMaterial;
  const scene = new THREE.Scene();
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
  quad.frustumCulled = false;
  scene.add(quad);

  const poses = new Map<string, Pose>();
  type Live = Critter & { sprite?: Sprite; eyeOff?: XY; dir0?: 1 | -1 };
  let critters: Live[] = [];
  let embers: Ember[] = [];
  let lightX = 0.5;
  let time = 0;

  /** Screen coords (0..1, y down) -> shadow position in canvas px */
  const proj = (p: { x: number; y: number }) => {
    const lx = lightX * aspect;
    return { x: ((lx + (p.x * aspect - lx) * K) / aspect) * CW, y: (LIGHT_Y + (p.y - LIGHT_Y) * K) * CH };
  };
  const dist = (a: Pt, b: Pt) => Math.hypot((a.x - b.x) * aspect, a.y - b.y);
  const mix = (a: Pt, b: Pt, t: number) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: 0 });

  // ---- Hand silhouettes from landmarks
  // Finger chains with their half-width at the base (fraction of hand scale); fingers taper to ~65% at the tip
  const CHAINS: [number[], number][] = [
    [[1, 2, 3, 4], 0.13], [[5, 6, 7, 8], 0.1], [[9, 10, 11, 12], 0.105], [[13, 14, 15, 16], 0.098], [[17, 18, 19, 20], 0.085],
  ];
  type XY = { x: number; y: number };
  /** A tapered capsule from a (radius ra) to b (radius rb): the hull of two circles */
  function capsule(gc: CanvasRenderingContext2D, a: XY, b: XY, ra: number, rb: number) {
    const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy);
    gc.beginPath(); gc.arc(a.x, a.y, ra, 0, Math.PI * 2); gc.fill();
    gc.beginPath(); gc.arc(b.x, b.y, rb, 0, Math.PI * 2); gc.fill();
    if (d < 1e-3) return;
    const nx = -dy / d, ny = dx / d;
    gc.beginPath();
    gc.moveTo(a.x + nx * ra, a.y + ny * ra); gc.lineTo(b.x + nx * rb, b.y + ny * rb);
    gc.lineTo(b.x - nx * rb, b.y - ny * rb); gc.lineTo(a.x - nx * ra, a.y - ny * ra);
    gc.fill();
  }
  function drawHand(gc: CanvasRenderingContext2D, h: Hand, arm = true) {
    const P = h.lm.map(proj);
    const u = h.scale * K * CH; // hand scale in canvas px
    gc.lineJoin = 'round';
    if (arm) {
      // Forearm: from the wrist away from the knuckles, widening towards the elbow
      const w = P[0], dx = P[0].x - P[9].x, dy = P[0].y - P[9].y, dl = Math.hypot(dx, dy) || 1;
      capsule(gc, w, { x: w.x + (dx / dl) * 2.6 * u, y: w.y + (dy / dl) * 2.6 * u }, 0.27 * u, 0.4 * u);
    }
    // Palm, with the thumb's fleshy base, and the webbing between the fingers' first segments
    gc.lineWidth = 0.16 * u;
    gc.beginPath();
    const outline = [P[0], mixP(P[1], P[2], 0.6), P[2], P[5], mixP(P[5], P[6], 0.3), mixP(P[9], P[10], 0.3), mixP(P[13], P[14], 0.3), mixP(P[17], P[18], 0.25), P[17]];
    outline.forEach((q, k) => (k ? gc.lineTo(q.x, q.y) : gc.moveTo(q.x, q.y)));
    gc.closePath(); gc.fill(); gc.stroke();
    // Fingers: tapered segments, joint by joint
    for (const [chain, wd] of CHAINS) {
      const pts = chain[0] === 1 ? chain : [chain[0], ...chain.slice(1)];
      for (let k = 0; k < pts.length - 1; k++) {
        const ra = wd * u * (1 - 0.12 * k), rb = wd * u * (1 - 0.12 * (k + 1));
        capsule(gc, P[pts[k]], P[pts[k + 1]], ra, rb);
      }
    }
  }
  const mixP = (a: XY, b: XY, t: number) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });

  /**
   * Snapshot of the posed hands' shadow (no forearm), so the creature that runs away is your own shadow.
   * Returns a red silhouette canvas and the offset of `at` inside it.
   */
  function snapshot(hands: Hand[], at: XY): Sprite | null {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, u = 0;
    for (const h of hands) {
      u = Math.max(u, h.scale * K * CH);
      for (const q of h.lm.map(proj)) { x0 = Math.min(x0, q.x); y0 = Math.min(y0, q.y); x1 = Math.max(x1, q.x); y1 = Math.max(y1, q.y); }
    }
    const m = 0.3 * u;
    const w = Math.ceil(x1 - x0 + 2 * m), hgt = Math.ceil(y1 - y0 + 2 * m);
    if (!(w > 4 && hgt > 4) || w > CW * 1.5) return null;
    const c = document.createElement('canvas');
    c.width = w; c.height = hgt;
    const gc = c.getContext('2d')!;
    gc.fillStyle = gc.strokeStyle = '#f00';
    gc.translate(m - x0, m - y0);
    for (const h of hands) drawHand(gc, h, false);
    return { img: c, ox: at.x - (x0 - m), oy: at.y - (y0 - m) };
  }

  // ---- Pose recognition
  function rabbitPose(h: Hand) {
    return h.fingers[0] && h.fingers[1] && !h.fingers[2] && !h.fingers[3] && !h.pinching;
  }
  function dogPose(h: Hand) {
    const dx = (h.lm[9].x - h.lm[0].x) * aspect, dy = h.lm[9].y - h.lm[0].y;
    const sideways = Math.abs(dx) > 1.2 * Math.abs(dy);
    const thumbUp = h.lm[4].y < Math.min(h.lm[5].y, h.lm[6].y) - 0.2 * h.scale;
    return sideways && h.fingers[0] && h.fingers[1] && thumbUp;
  }
  function birdPair(hands: Hand[]): [Hand, Hand] | null {
    for (let i = 0; i < hands.length; i++) for (let j = i + 1; j < hands.length; j++) {
      const a = hands[i], b = hands[j];
      const s = (a.scale + b.scale) / 2;
      if (a.openness > 0.55 && b.openness > 0.55 && dist(a.lm[0], b.lm[0]) < 1.4 * s) return [a, b];
    }
    return null;
  }

  const touched = new Set<string>();
  function track(key: string, kind: Kind, matched: boolean, dt: number, geo: () => Omit<Pose, 'kind' | 'held' | 'lost' | 'alive' | 'open'>) {
    touched.add(key);
    let p = poses.get(key);
    if (matched) {
      if (!p) { p = { kind, held: 0, lost: 0, alive: false, open: 0, ...geo() }; poses.set(key, p); }
      Object.assign(p, geo());
      p.held += dt;
      p.lost = 0;
      if (!p.alive && p.held > HOLD) { p.alive = true; burst(p.eye.x, p.eye.y, 14); }
    } else if (p) {
      p.lost += dt;
      if (p.lost > 0.2) {
        // Let go: an awake shadow jumps off the hand and lives on its own
        if (p.alive) {
          const c = newCritter(p.kind, p.at.x, p.at.y, p.s, p.dir) as Live;
          const sp = snapshot(p.hands, p.at);
          if (sp) { c.sprite = sp; c.eyeOff = { x: (p.eye.x - p.at.x) * p.dir, y: p.eye.y - p.at.y }; c.dir0 = p.dir; }
          critters.push(c);
        }
        poses.delete(key);
      }
    }
  }

  function updatePoses(hands: Hand[], dt: number) {
    touched.clear();
    const pair = birdPair(hands);
    const inPair = new Set(pair?.map((h) => h.id));
    track('bird', 'bird', !!pair, dt, () => {
      const [a, b] = pair!;
      const head = proj(mix(a.lm[4], b.lm[4], 0.5));
      const body = proj(mix(a.palm, b.palm, 0.5));
      const s = (a.scale + b.scale) * K * CH * 1.3;
      return { at: body, eye: { x: head.x, y: head.y + 0.05 * s }, s, dir: head.x > body.x ? 1 : -1, hands: [a, b] };
    });
    for (const h of hands) {
      const free = !inPair.has(h.id);
      const u = h.scale * K * CH;
      track('rabbit:' + h.id, 'rabbit', free && rabbitPose(h), dt, () => {
        const eye = proj(mix(h.palm, h.lm[5], 0.55));
        const dir: 1 | -1 = h.lm[5].x > h.lm[17].x ? 1 : -1;
        return { at: proj(h.palm), eye, s: u * 1.7, dir, hands: [h] };
      });
      track('dog:' + h.id, 'dog', free && dogPose(h), dt, () => {
        const eye = proj(mix(mix(h.lm[5], h.lm[6], 0.6), mix(h.lm[9], h.lm[10], 0.6), 0.45));
        const dir: 1 | -1 = h.lm[9].x > h.lm[0].x ? 1 : -1;
        return { at: proj(h.palm), eye, s: u * 1.8, dir, hands: [h] };
      });
    }
    // Poses whose hand left the frame count as let go
    for (const [key, p] of poses) if (!touched.has(key)) track(key, p.kind, false, dt, () => p);
    for (const p of poses.values()) {
      const target = p.alive ? 1 : 0;
      p.open += (target - p.open) * Math.min(1, dt * 10);
    }
  }

  function burst(x: number, y: number, n: number) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, v = 20 + Math.random() * 50;
      embers.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 20, life: 0.6 + Math.random() * 0.6, r: 0.8 + Math.random() * 1.2 });
    }
  }

  function summon(kind: Kind, hands: Hand[]) {
    const h = hands[0];
    const at = h ? proj(h.palm) : { x: CW * (0.2 + Math.random() * 0.6), y: CH * (kind === 'bird' ? 0.35 : 0.3) };
    const s = h ? h.scale * K * CH * 1.8 : CH * 0.28;
    const c = newCritter(kind, at.x, at.y, s, Math.random() < 0.5 ? 1 : -1);
    critters.push(c);
    burst(at.x, at.y, 10);
  }

  /** Your own shadow, animated: a rabbit hops (squash and stretch), a dog trots, a bird flaps its two hands */
  function drawSprite(c: Live): { x: number; y: number; r: number } {
    const sp = c.sprite!, flip = c.dir * c.dir0!;
    let ty = 0, rot = 0, sx = 1, sy = 1;
    if (c.kind === 'rabbit') {
      const p = c.pause > 0 ? 0 : c.phase % 1, air = Math.sin(Math.PI * p);
      ty = -air * 0.45 * c.s; rot = -0.22 * Math.cos(Math.PI * p) * air;
      const land = c.pause > 0 ? 0 : Math.max(0, 1 - p * 6) + Math.max(0, p * 6 - 5); // squash at take-off and landing
      sx = 1 + 0.12 * land - 0.06 * air; sy = 1 - 0.12 * land + 0.08 * air;
    } else if (c.kind === 'dog') {
      const walking = c.pause <= 0;
      ty = walking ? -Math.abs(Math.sin(c.phase * Math.PI * 2)) * 0.05 * c.s : 0;
      rot = walking ? Math.sin(c.phase * Math.PI * 2) * 0.05 : (c.bark > 0 ? Math.sin(c.bark * 22) * 0.06 : 0);
    } else {
      ty = Math.sin(c.phase * Math.PI * 2) * 0.04 * c.s;
    }
    g.save();
    g.globalAlpha = c.fade;
    g.translate(c.x, c.y + ty);
    g.rotate(rot * c.dir);
    g.scale(flip * sx, sy);
    if (c.kind === 'bird') {
      // Two halves (one per hand), flapping around the body
      const f = Math.sin(c.phase * Math.PI * 2) * 0.45, W = sp.img.width, H = sp.img.height, cx = sp.ox;
      for (const side of [-1, 1]) {
        g.save();
        g.rotate(side * -f);
        const sx0 = side < 0 ? 0 : cx, sw = side < 0 ? cx : W - cx;
        if (sw > 1) g.drawImage(sp.img, sx0, 0, sw, H, sx0 - sp.ox, -sp.oy, sw, H);
        g.restore();
      }
    } else {
      g.drawImage(sp.img, -sp.ox, -sp.oy);
    }
    const m = g.getTransform();
    g.restore();
    const e = new DOMPoint(c.eyeOff!.x * c.dir0!, c.eyeOff!.y).matrixTransform(m);
    return { x: e.x, y: e.y, r: c.s * 0.03 };
  }

  function eye(x: number, y: number, r: number, open: number) {
    if (open <= 0.01) return;
    // Blink every few seconds
    const blink = Math.sin(time * 1.3) > 0.985 ? 0.15 : 1;
    const rr = Math.max(0.8, r) * (0.4 + 0.6 * open);
    const grd = g.createRadialGradient(x, y, 0, x, y, rr * 1.5);
    grd.addColorStop(0, `rgba(0,255,0,${open})`);
    grd.addColorStop(0.6, `rgba(0,255,0,${open * 0.85})`);
    grd.addColorStop(1, 'rgba(0,255,0,0)');
    g.fillStyle = grd;
    g.beginPath(); g.ellipse(x, y, rr * 1.5, rr * 1.5 * blink, 0, 0, Math.PI * 2); g.fill();
  }

  let lastHands: Hand[] = [];
  return {
    title: 'Shadows',
    needsBody: true,
    guide: [
      ['V sign (two fingers up)', 'a rabbit; hold still and it opens its eyes'],
      ['Hand sideways, thumb up', 'a dog; drop your little finger to open its mouth'],
      ['Two open hands, wrists together', 'a bird'],
      ['Let go', 'it jumps off your hand and runs away'],
      ['1 2 3', 'call a rabbit, a dog or a bird'],
    ],

    init(c) {
      ctx = c;
      c.stage.newScene();
      c.stage.bloom.strength = 0.7;
      c.stage.bloom.radius = 0.5;
      c.stage.bloom.threshold = 1.05;
      c.setHint('make a rabbit, a dog or a bird with your hands · 1 2 3 call one');
      aspect = c.stage.aspect;
      CH = Math.round(CW / aspect);
      canvas.width = CW;
      canvas.height = CH;
      tex = new THREE.CanvasTexture(canvas);
      tex.minFilter = tex.magFilter = THREE.LinearFilter;
      tex.generateMipmaps = false;
      mat = new THREE.ShaderMaterial({
        vertexShader: quadVert, fragmentShader: viewFrag, depthTest: false,
        uniforms: {
          uVideo: { value: c.stage.videoTex }, uBody: c.stage.body.uniform, uShadow: { value: tex },
          uLight: { value: new THREE.Vector2(0.5 * aspect, LIGHT_Y) }, uShadowTexel: { value: new THREE.Vector2(1 / CW, 1 / CH) },
          uAspect: { value: aspect }, uK: { value: K }, uFlicker: { value: 1 }, uPen: { value: 1.5 }, uBodyOn: { value: 1 },
        },
      });
      quad.material = mat;
      c.stage.use(scene, cam);
    },

    update(f: Frame) {
      const dt = Math.min(f.dt, 0.1);
      time += dt;
      lastHands = f.hands;
      // Fire: flicker and a slight sway of the light, so the shadows tremble like real firelight
      const flick = 0.9 + 0.05 * Math.sin(time * 7.3) + 0.035 * Math.sin(time * 13.1 + 1) + 0.025 * Math.sin(time * 23.7 + 2);
      lightX = 0.5 + 0.006 * Math.sin(time * 5.1) + 0.004 * Math.sin(time * 11.3);
      const u = mat.uniforms;
      u.uFlicker.value = flick;
      u.uLight.value.set(lightX * aspect, LIGHT_Y);
      u.uBodyOn.value = ctx.stage.body.present ? 1 : 0;
      // A closer hand casts a softer shadow
      const sc = f.hands.length ? Math.max(...f.hands.map((h) => h.scale)) : 0.12;
      u.uPen.value = 0.8 + sc * 6;

      updatePoses(f.hands, dt);

      // Free creatures run from the nearest hand shadow
      const handPts = f.hands.map((h) => proj(h.palm));
      critters = critters.filter((c) => {
        let near: { x: number; y: number } | null = null, best = Infinity;
        for (const p of handPts) { const d = Math.hypot(p.x - c.x, p.y - c.y); if (d < best) { best = d; near = p; } }
        return !stepCritter(c, dt, CW, CH, near) && c.fade > 0;
      });
      if (critters.length > 12) critters.splice(0, critters.length - 12);

      // Embers rising from the fire
      if (Math.random() < dt * 4) embers.push({ x: CW * (0.3 + Math.random() * 0.4), y: CH + 4, vx: (Math.random() - 0.5) * 30, vy: -60 - Math.random() * 70, life: 2 + Math.random() * 2.5, r: 0.5 + Math.random() * 0.8 });
      for (const e of embers) {
        e.vx += (Math.sin(time * 2 + e.y * 0.05) * 25 - e.vx) * dt; e.vy -= 8 * dt;
        e.x += e.vx * dt; e.y += e.vy * dt; e.life -= dt;
      }
      embers = embers.filter((e) => e.life > 0 && e.y > -10);

      // ---- Paint the shadow canvas: R = shadow, G = eyes, B = embers
      g.globalCompositeOperation = 'source-over';
      g.clearRect(0, 0, CW, CH);
      g.fillStyle = '#f00';
      g.strokeStyle = '#f00';
      for (const h of f.hands) drawHand(g, h);
      const eyes: [number, number, number, number][] = [];
      for (const c of critters) {
        g.fillStyle = `rgba(255,0,0,${c.fade})`;
        const e = c.sprite ? drawSprite(c) : drawCritter(g, c);
        eyes.push([e.x, e.y, e.r, c.fade]);
      }
      g.globalCompositeOperation = 'lighter';
      for (const p of poses.values()) eye(p.eye.x, p.eye.y, p.s * 0.035, p.open);
      for (const [x, y, r, o] of eyes) eye(x, y, r, o);
      for (const e of embers) {
        g.fillStyle = `rgba(0,0,255,${Math.min(1, e.life) * (0.5 + 0.5 * Math.sin(time * 20 + e.x))})`;
        g.beginPath(); g.arc(e.x, e.y, e.r, 0, Math.PI * 2); g.fill();
      }
      tex.needsUpdate = true;
    },

    onKey(e) {
      const kind = ({ '1': 'rabbit', '2': 'dog', '3': 'bird' } as Record<string, Kind>)[e.key];
      if (kind) summon(kind, lastHands);
      else if (e.key === ' ') critters = [];
    },

    get debug() {
      return { poses: [...poses.entries()].map(([k, p]) => `${k}:${p.alive ? 'alive' : p.held.toFixed(2)}`), critters: critters.map((c) => c.kind) };
    },

    dispose() {
      tex?.dispose();
      mat?.dispose();
      quad.geometry.dispose();
    },
  };
}

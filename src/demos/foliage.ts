import * as THREE from 'three';

/**
 * Realistic leaves and vines:
 * - Leaves: a curved surface folded along the midrib, finely serrated edge, midrib + angled
 *   secondary veins, yellow-green translucency when backlit, a faint waxy highlight.
 * - Vines: a flat ribbon shaded as if it were a cylinder (light and dark across its width),
 *   fine lengthwise striations and a narrow highlight.
 * - Both cast soft shadows onto the video.
 */

const LIGHT = new THREE.Vector3(-0.4, 0.6, 0.7).normalize();
const WILT = new THREE.Color('#6a5636');

const NOISE = /* glsl */ `
float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p){
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}`;

// ---------------- Leaves ----------------

export type LeafShape = 'ovate' | 'heart' | 'lance';
export const LEAF_SHAPES: LeafShape[] = ['ovate', 'heart', 'lance'];

/** Leaf blade geometry growing along +x (x = 0 petiole, 1 = tip); uv.x runs lengthwise, uv.y across. */
export function leafGeometry(seed: number, shape: LeafShape = 'ovate') {
  const g = new THREE.PlaneGeometry(1, 1, 28, 12);
  const pos = g.attributes.position, uv = g.attributes.uv;
  const len = shape === 'lance' ? 1.3 : shape === 'heart' ? 0.9 : 1;
  const teeth = shape === 'heart' ? 0.02 : shape === 'lance' ? 0.06 : 0.045;
  for (let i = 0; i < pos.count; i++) {
    const t = uv.getX(i), u = uv.getY(i) - 0.5;
    // The first 8% is a thin petiole, then the blade, narrowing to a pointed tip
    const tb = Math.max(0, (t - 0.08) / 0.92);
    let w: number;
    if (t < 0.08) w = 0.025;
    else if (shape === 'heart') w = 0.36 * Math.pow(Math.sin(Math.PI * Math.pow(tb, 0.5)), 0.85) + 0.05 * (1 - tb);
    else if (shape === 'lance') w = 0.13 * Math.pow(Math.sin(Math.PI * Math.pow(tb, 0.85)), 0.8) + 0.01 * (1 - tb);
    else w = 0.3 * Math.pow(Math.sin(Math.PI * Math.pow(tb, 0.72)), 0.9) + 0.02 * (1 - tb);
    w *= 1 - teeth * ((tb * 22 + seed) % 1) * THREE.MathUtils.smoothstep(tb, 0.05, 0.3); // fine serration
    const au = Math.abs(2 * u);
    // Heart leaves: the two basal lobes reach back past the petiole
    const lobe = shape === 'heart' ? -au * Math.pow(Math.max(0, 1 - tb / 0.3), 2) * 0.16 : 0;
    const fold = au * w * (shape === 'lance' ? 0.7 : 0.5);        // V-fold along the midrib
    const arch = Math.sin(Math.PI * t) * 0.07;                     // lengthwise arch
    const droop = -((Math.max(t - 0.7, 0) / 0.3) ** 2) * 0.09;     // drooping tip
    const wave = Math.sin(t * 11 + seed * 2) * 0.016 * au;         // undulating edge
    pos.setXYZ(i, (t + lobe) * len, u * 2 * w, fold + arch + droop + wave);
  }
  g.computeVertexNormals();
  return g;
}

const leafVert = /* glsl */ `
varying vec2 vUv; varying vec3 vN; varying vec3 vV;
void main(){
  vUv = uv;
  vN = normalize(normalMatrix * normal);
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vV = normalize(-mv.xyz);
  gl_Position = projectionMatrix * mv;
}`;

const leafFrag = /* glsl */ `
uniform vec3 uDark, uLight, uAmbient, uLightDir, uWiltC;
uniform float uAlpha, uWilt, uSeed;
varying vec2 vUv; varying vec3 vN; varying vec3 vV;
${NOISE}
void main(){
  float t = vUv.x, u = vUv.y - 0.5, au = abs(u);
  vec3 N = normalize(vN);
  if (!gl_FrontFacing) N = -N;
  vec3 V = normalize(vV);

  // Base color: a little lighter near the midrib, darker towards the edge and tip
  vec3 c = mix(uDark, uLight, 0.5 + 0.35 * (1.0 - au * 2.0) - 0.25 * t);
  // Midrib
  float rib = 1.0 - smoothstep(0.0, 0.022 * (1.0 - t) + 0.006, au);
  // Secondary veins: leave the midrib at an angle towards the tip, slightly curved and uneven
  float sec = pow(abs(sin((t - au * 1.3) * 3.14159 * 8.0 + (noise(vec2(t * 3.0, au * 4.0 + uSeed)) - 0.5) * 1.2)), 36.0);
  sec *= smoothstep(0.03, 0.08, au) * (1.0 - smoothstep(0.3, 0.48, au)) * smoothstep(0.08, 0.15, t);
  c = mix(c, uLight * 1.3, rib * 0.7 + sec * 0.4);
  c = mix(c, c * vec3(1.08, 1.04, 0.72), smoothstep(0.38, 0.5, au) * 0.45);   // slightly yellow edge
  c *= 0.9 + 0.2 * noise(vUv * vec2(34.0, 12.0) + uSeed * 5.0);                 // mottling

  float ndl = dot(N, uLightDir);
  float diff = ndl * 0.5 + 0.5; diff *= diff;
  float trans = pow(max(-ndl, 0.0), 1.2) * 0.75 + 0.08;
  vec3 col = c * (uAmbient * 0.42 + diff * 0.85) + c * vec3(1.05, 1.2, 0.55) * trans * 0.7; // backlit yellow-green
  col += vec3(1.0, 1.0, 0.95) * pow(max(dot(N, normalize(uLightDir + V)), 0.0), 60.0) * 0.22; // waxy highlight

  col = col / (1.0 + 0.3 * max(col.r, max(col.g, col.b)));  // soft shoulder: highlights never blow out
  col = mix(col, uWiltC * (0.4 + diff * 0.6), uWilt);
  gl_FragColor = vec4(col, uAlpha);
}`;

export function leafMaterial(dark: THREE.Color, light: THREE.Color, ambient: { value: THREE.Color }) {
  return new THREE.ShaderMaterial({
    vertexShader: leafVert, fragmentShader: leafFrag, transparent: true, depthTest: false, side: THREE.DoubleSide,
    uniforms: {
      uDark: { value: dark }, uLight: { value: light }, uAmbient: ambient, uLightDir: { value: LIGHT }, uWiltC: { value: WILT },
      uAlpha: { value: 1 }, uWilt: { value: 0 }, uSeed: { value: Math.random() * 10 },
    },
  });
}

/** Leaf shadow: the same geometry flattened into soft translucent black. */
export function leafShadowMaterial() {
  return new THREE.ShaderMaterial({
    vertexShader: /* glsl */ `varying vec2 vUv; void main(){ vUv = uv; vec4 p = modelMatrix * vec4(position.xy, 0.0, 1.0); gl_Position = projectionMatrix * viewMatrix * p; }`,
    fragmentShader: /* glsl */ `uniform float uAlpha; varying vec2 vUv;
      void main(){ float au = abs(vUv.y - 0.5); gl_FragColor = vec4(0.0, 0.0, 0.0, uAlpha * 0.2 * (1.0 - smoothstep(0.2, 0.5, au))); }`,
    transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide,
    uniforms: { uAlpha: { value: 1 } },
  });
}

// ---------------- Vines ----------------

const vineVert = /* glsl */ `
attribute float aAcross; attribute vec2 aPerp; attribute float aS; attribute float aDist;
uniform vec2 uOffset;
varying float vA; varying vec2 vPerp; varying float vS; varying float vDist; varying vec3 vV;
void main(){
  vA = aAcross; vPerp = aPerp; vS = aS; vDist = aDist;
  vec4 mv = modelViewMatrix * vec4(position.xy + uOffset, position.z, 1.0);
  vV = normalize(-mv.xyz);
  gl_Position = projectionMatrix * mv;
}`;

const vineFrag = /* glsl */ `
uniform vec3 uDark, uLight, uAmbient, uLightDir, uWiltC;
uniform float uAlpha, uWilt, uSeed, uCut;
varying float vA; varying vec2 vPerp; varying float vS; varying float vDist; varying vec3 vV;
${NOISE}
void main(){
  if (vS > uCut) discard;  // tendrils grow by revealing more of their length
  float a = clamp(vA, -1.0, 1.0);
  float z = sqrt(max(0.0, 1.0 - a * a));
  vec3 N = normalize(vec3(vPerp * a, z));          // shade the ribbon as a cylinder

  vec3 c = mix(uDark, uLight, pow(vS, 1.4));
  c *= 0.86 + 0.14 * sin(a * 8.0 + (noise(vec2(vDist * 3.0, a * 2.0 + uSeed)) - 0.5) * 3.0); // lengthwise striations
  c *= 0.9 + 0.2 * noise(vec2(vDist * 16.0, a * 3.0 + uSeed));

  float diff = dot(N, uLightDir) * 0.5 + 0.5; diff *= diff;
  vec3 col = c * (uAmbient * 0.4 + diff * 0.9) * mix(0.55, 1.0, z);          // darker towards both sides
  col += vec3(1.0, 1.0, 0.92) * pow(max(dot(N, normalize(uLightDir + normalize(vV))), 0.0), 40.0) * 0.3;
  col = col / (1.0 + 0.3 * max(col.r, max(col.g, col.b)));  // soft shoulder: highlights never blow out
  col = mix(col, uWiltC * (0.35 + diff * 0.6), uWilt);
  gl_FragColor = vec4(col, uAlpha * smoothstep(1.0, 0.82, abs(vA)));         // anti-aliased edge
}`;

const vineShadowFrag = /* glsl */ `
uniform float uAlpha; varying float vA;
void main(){ gl_FragColor = vec4(0.0, 0.0, 0.0, uAlpha * 0.24 * (1.0 - vA * vA)); }`;

export function vineMaterial(dark: THREE.Color, light: THREE.Color, ambient: { value: THREE.Color }) {
  return new THREE.ShaderMaterial({
    vertexShader: vineVert, fragmentShader: vineFrag, transparent: true, depthTest: false, side: THREE.DoubleSide,
    uniforms: {
      uDark: { value: dark }, uLight: { value: light }, uAmbient: ambient, uLightDir: { value: LIGHT }, uWiltC: { value: WILT },
      uAlpha: { value: 1 }, uWilt: { value: 0 }, uSeed: { value: Math.random() * 10 }, uOffset: { value: new THREE.Vector2() }, uCut: { value: 2 },
    },
  });
}

/** Vine shadow: the same geometry offset down-right, darkest along the center line. */
export function vineShadowMaterial() {
  return new THREE.ShaderMaterial({
    vertexShader: vineVert, fragmentShader: vineShadowFrag, transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide,
    uniforms: { uAlpha: { value: 1 }, uOffset: { value: new THREE.Vector2(0.045, -0.065) } },
  });
}

/** Flower stalk: a short piece of vine (PlaneGeometry uv.y is the cross-section); uPerp gives its orientation. */
export function stemMaterial(dark: THREE.Color, light: THREE.Color, ambient: { value: THREE.Color }) {
  return new THREE.ShaderMaterial({
    vertexShader: /* glsl */ `varying float vA; varying vec2 vUvS; void main(){ vA = uv.y * 2.0 - 1.0; vUvS = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uDark, uLight, uAmbient, uLightDir; uniform vec2 uPerp; uniform float uAlpha;
      varying float vA; varying vec2 vUvS;
      void main(){
        float z = sqrt(max(0.0, 1.0 - vA * vA));
        vec3 N = normalize(vec3(uPerp * vA, z));
        float diff = dot(N, uLightDir) * 0.5 + 0.5; diff *= diff;
        vec3 c = mix(uDark, uLight, 0.4 + 0.5 * vUvS.x);
        vec3 col = c * (uAmbient * 0.4 + diff * 0.9) * mix(0.55, 1.0, z);
        gl_FragColor = vec4(col, uAlpha * smoothstep(1.0, 0.8, abs(vA)));
      }`,
    transparent: true, depthTest: false, side: THREE.DoubleSide,
    uniforms: { uDark: { value: dark }, uLight: { value: light }, uAmbient: ambient, uLightDir: { value: LIGHT }, uPerp: { value: new THREE.Vector2(0, 1) }, uAlpha: { value: 1 } },
  });
}

/**
 * Tendril: a thin ribbon that leaves the vine, then coils into a tightening spiral.
 * Built once in local space with the same attributes as a vine, so it reuses the vine shader.
 */
export function tendrilGeometry(seed: number) {
  const pts: number[] = [];
  let x = 0, y = 0, a = 0;
  const dir = seed % 2 < 1 ? 1 : -1;
  const N = 70;
  for (let k = 0; k < N; k++) {
    pts.push(x, y);
    const t = k / N;
    a += dir * (t < 0.3 ? 0.01 : 0.05 + (t - 0.3) * 0.45);
    const step = 0.012 * (1 - t * 0.6);
    x += Math.cos(a) * step; y += Math.sin(a) * step;
  }
  const pos = new Float32Array(N * 6), perp = new Float32Array(N * 4), sArr = new Float32Array(N * 2), dist = new Float32Array(N * 2), across = new Float32Array(N * 2);
  const idx: number[] = [];
  let d = 0;
  for (let i = 0; i < N; i++) {
    const p = Math.max(0, i - 1), q = Math.min(N - 1, i + 1);
    let tx = pts[q * 2] - pts[p * 2], ty = pts[q * 2 + 1] - pts[p * 2 + 1];
    const tl = Math.hypot(tx, ty) || 1; tx /= tl; ty /= tl;
    const u = i / (N - 1);
    const w = 0.011 * (1 - u * 0.75);
    const px = pts[i * 2], py = pts[i * 2 + 1];
    if (i) d += Math.hypot(px - pts[i * 2 - 2], py - pts[i * 2 - 1]);
    pos.set([px - ty * w, py + tx * w, 0, px + ty * w, py - tx * w, 0], i * 6);
    perp.set([-ty, tx, -ty, tx], i * 4);
    sArr[i * 2] = sArr[i * 2 + 1] = u;
    dist[i * 2] = dist[i * 2 + 1] = d * 6;
    across[i * 2] = 1; across[i * 2 + 1] = -1;
    if (i < N - 1) idx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('aPerp', new THREE.BufferAttribute(perp, 2));
  g.setAttribute('aS', new THREE.BufferAttribute(sArr, 1));
  g.setAttribute('aDist', new THREE.BufferAttribute(dist, 1));
  g.setAttribute('aAcross', new THREE.BufferAttribute(across, 1));
  g.setIndex(idx);
  return g;
}

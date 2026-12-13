import type { Demo } from './types';
import { EFFECTS } from '../effects';
import { drawCritter, newCritter } from './critters';

/** Home page background: just the dimmed live camera. */
export function home(): Demo {
  return {
    title: '',
    init(c) {
      c.stage.newScene(0.55);
      c.setHint('');
    },
    update() {},
  };
}

type Painter = (g: CanvasRenderingContext2D, w: number, h: number, t: number) => void;

/** Water: expanding ripple rings with a thin specular edge. */
const water: Painter = (g, w, h, t) => {
  const bg = g.createLinearGradient(0, 0, 0, h);
  bg.addColorStop(0, '#0b1a22'); bg.addColorStop(1, '#06100f');
  g.fillStyle = bg; g.fillRect(0, 0, w, h);
  const drops = [[0.35, 0.55, 0], [0.68, 0.42, 1.3], [0.52, 0.7, 2.4]];
  for (const [x, y, off] of drops) {
    for (let k = 0; k < 3; k++) {
      const p = ((t * 0.32 + off * 0.31 + k * 0.18) % 1);
      const r = p * w * 0.42;
      const a = (1 - p) * (1 - p);
      g.lineWidth = 1.6 * (1 - p) + 0.4;
      g.strokeStyle = `rgba(200,235,255,${a * 0.85})`;
      g.beginPath(); g.ellipse(x * w, y * h, r, r * 0.42, 0, 0, Math.PI * 2); g.stroke();
      g.strokeStyle = `rgba(20,40,55,${a * 0.6})`;
      g.beginPath(); g.ellipse(x * w, y * h + 2, r * 0.96, r * 0.4, 0, 0, Math.PI * 2); g.stroke();
    }
  }
};

/** Fireflies: drifting glowing dots that pulse in loose sync. */
const flies = Array.from({ length: 26 }, (_, i) => ({ x: Math.random(), y: Math.random(), p: Math.random(), s: 0.6 + Math.random(), i }));
const fireflies: Painter = (g, w, h, t) => {
  g.fillStyle = '#080a07'; g.fillRect(0, 0, w, h);
  g.globalCompositeOperation = 'lighter';
  for (const f of flies) {
    const x = ((f.x + Math.sin(t * 0.21 * f.s + f.i) * 0.08 + t * 0.01) % 1) * w;
    const y = (f.y + Math.cos(t * 0.17 * f.s + f.i * 2) * 0.1) * h;
    const ph = (t * 0.42 + f.p * 0.25) % 1;
    const b = 0.18 + 0.82 * (ph < 0.08 ? ph / 0.08 : Math.exp(-(ph - 0.08) * 7));
    const r = 14 * f.s;
    const grd = g.createRadialGradient(x, y, 0, x, y, r);
    grd.addColorStop(0, `rgba(240,255,170,${b})`);
    grd.addColorStop(0.15, `rgba(200,255,110,${b * 0.55})`);
    grd.addColorStop(1, 'rgba(160,220,80,0)');
    g.fillStyle = grd; g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
  }
  g.globalCompositeOperation = 'source-over';
};

/** Garden: a vine that grows along a curve, sprouts leaves, and opens a flower. */
const garden: Painter = (g, w, h, t) => {
  g.fillStyle = '#0a0c09'; g.fillRect(0, 0, w, h);
  const T = (t % 7) / 5.5; // grow, hold, restart
  const grow = Math.min(1, T);
  const pt = (u: number) => [w * (0.12 + 0.72 * u), h * (0.78 - 0.45 * u + Math.sin(u * 6) * 0.12)];
  const N = 60;
  g.lineCap = 'round';
  for (let i = 1; i <= N * grow; i++) {
    const [x0, y0] = pt((i - 1) / N), [x1, y1] = pt(i / N);
    g.strokeStyle = '#3f6b2c'; g.lineWidth = 4.5 * (1 - (i / N) * 0.6);
    g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke();
    g.strokeStyle = '#7fb257'; g.lineWidth = 1.2;
    g.beginPath(); g.moveTo(x0 - 0.8, y0 - 1.2); g.lineTo(x1 - 0.8, y1 - 1.2); g.stroke();
  }
  for (let k = 1; k <= 5; k++) {
    const u = k / 6;
    if (u > grow) break;
    const s = Math.min(1, (grow - u) * 5);
    const [x, y] = pt(u);
    const side = k % 2 ? 1 : -1;
    g.save(); g.translate(x, y); g.rotate(-0.6 + side * 0.9); g.scale(s, s);
    const lg = g.createLinearGradient(0, 0, 22, 0);
    lg.addColorStop(0, '#2f5a22'); lg.addColorStop(1, '#6f9f45');
    g.fillStyle = lg;
    g.beginPath(); g.moveTo(0, 0); g.quadraticCurveTo(11, -9, 24, 0); g.quadraticCurveTo(11, 9, 0, 0); g.fill();
    g.strokeStyle = '#9cc77255'; g.lineWidth = 0.8; g.beginPath(); g.moveTo(1, 0); g.lineTo(22, 0); g.stroke();
    g.restore();
  }
  if (grow >= 1) {
    const o = Math.min(1, (T - 1) * 5 + 0.2);
    const [x, y] = pt(1);
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + 0.3;
      const pg = g.createRadialGradient(x, y, 0, x, y, 16 * o);
      pg.addColorStop(0, '#a2405f'); pg.addColorStop(1, '#f7c9d9');
      g.fillStyle = pg;
      g.save(); g.translate(x, y); g.rotate(a);
      g.beginPath(); g.ellipse(9 * o, 0, 9 * o, 5.5 * o, 0, 0, Math.PI * 2); g.fill(); g.restore();
    }
    g.fillStyle = '#f2c14e'; g.beginPath(); g.arc(x, y, 2.6 * o, 0, Math.PI * 2); g.fill();
  }
};

/** Ink: coloured ink trails curling through water (layered translucent strokes along drifting curves). */
const ink: Painter = (g, w, h, t) => {
  g.fillStyle = '#0b0f12'; g.fillRect(0, 0, w, h);
  g.globalCompositeOperation = 'lighter';
  const inks = [[70, 110, 255], [255, 70, 130], [40, 210, 200]];
  inks.forEach(([r, gg, b], k) => {
    for (let layer = 0; layer < 14; layer++) {
      const age = layer / 14;
      g.strokeStyle = `rgba(${r},${gg},${b},${0.07 * (1 - age * 0.6)})`;
      g.lineWidth = 3 + age * 16;
      g.beginPath();
      for (let i = 0; i <= 40; i++) {
        const u = i / 40;
        const x = (0.1 + u * 0.8) * w;
        const curl = Math.sin(u * 9 + t * 0.6 + k * 2 + age * 2) * (0.08 + age * 0.12);
        const y = (0.3 + k * 0.2 + Math.sin(u * 3 + t * 0.3 + k) * 0.08 + curl) * h;
        if (i) g.lineTo(x + Math.cos(u * 13 + t + layer) * age * 8, y); else g.moveTo(x, y);
      }
      g.stroke();
    }
  });
  g.globalCompositeOperation = 'source-over';
};

/** Sand: a silhouette whose shoulder crumbles into drifting grains, then re-forms. */
const sandGrains = Array.from({ length: 420 }, () => ({ a: Math.random(), b: Math.random(), s: Math.random() }));
const sand: Painter = (g, w, h, t) => {
  g.fillStyle = '#12110d'; g.fillRect(0, 0, w, h);
  const T = (t % 6) / 6, gone = Math.min(1, T * 3) * (T < 0.75 ? 1 : Math.max(0, 1 - (T - 0.75) * 5));
  // silhouette with the right shoulder cut away by a ragged front
  g.save();
  g.beginPath();
  for (let i = 0; i <= 60; i++) {
    const y = h * (0.15 + i / 60 * 0.85);
    g.rect(w * 0.5 - w * 0.25, y, w * (0.5 - gone * 0.28 * Math.max(0, (i / 60 - 0.2)) - Math.sin(i * 1.7) * 0.01 * gone), h / 60 + 1);
  }
  g.clip();
  g.fillStyle = '#2e3d4f';
  g.beginPath(); g.ellipse(w * 0.5, h * 1.05, w * 0.25, h * 0.55, 0, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#5c4a3e';
  g.beginPath(); g.ellipse(w * 0.5, h * 0.33, w * 0.075, h * 0.2, 0, 0, Math.PI * 2); g.fill();
  g.restore();
  for (const p of sandGrains) {
    const life = (T * 1.4 + p.s) % 1;
    if (gone < 0.05) break;
    const x = w * (0.62 + p.a * 0.1 + life * (0.3 + p.b * 0.3));
    const y = h * (0.45 + p.b * 0.5 - life * 0.25 + Math.sin(life * 6 + p.a * 9) * 0.03);
    g.fillStyle = p.s < 0.6 ? `rgba(150,180,215,${(1 - life) * gone})` : `rgba(235,190,140,${(1 - life) * gone})`;
    g.fillRect(x, y, 1.6, 1.6);
  }
};

/** Shadows: firelight on a wall, a shadow rabbit hopping across with a glinting eye. */
const bunny = newCritter('rabbit', 0, 0, 1, 1);
bunny.pause = 0;
const shadowsP: Painter = (g, w, h, t) => {
  const fl = 0.9 + 0.06 * Math.sin(t * 7.3) + 0.04 * Math.sin(t * 13.1);
  const bg = g.createRadialGradient(w * 0.5, h * 1.25, 0, w * 0.5, h * 1.25, h * 1.6);
  bg.addColorStop(0, `rgba(240,150,70,${fl})`); bg.addColorStop(0.55, '#5a2f17'); bg.addColorStop(1, '#120c0a');
  g.fillStyle = bg; g.fillRect(0, 0, w, h);
  const span = w + h;
  bunny.x = ((t * h * 0.45) % span) - h * 0.5;
  bunny.y = h * 0.6;
  bunny.s = h * 0.42;
  bunny.phase = t * 1.9;
  bunny.t = t;
  g.fillStyle = 'rgba(14,9,8,0.9)';
  const e = drawCritter(g, bunny);
  g.fillStyle = '#ffd28a';
  g.beginPath(); g.arc(e.x, e.y, Math.max(1.2, e.r), 0, Math.PI * 2); g.fill();
};

/** Orbit: a small binary-star field with a warm central flare. */
const orbitPreviewStars = Array.from({ length: 28 }, (_, i) => ({
  rx: 0.08 + ((i * 37) % 40) / 100,
  ry: 0.06 + ((i * 23) % 24) / 100,
  phase: (i * 2.399963) % (Math.PI * 2),
  speed: 0.08 + ((i * 17) % 19) / 100,
  size: 0.8 + ((i * 29) % 11) / 10,
  gold: i % 7 === 0,
}));
const orbit: Painter = (g, w, h, t) => {
  const bg = g.createLinearGradient(0, 0, w, h);
  bg.addColorStop(0, '#070a18'); bg.addColorStop(0.55, '#11152c'); bg.addColorStop(1, '#080913');
  g.fillStyle = bg; g.fillRect(0, 0, w, h);
  const cx = w * 0.5, cy = h * 0.52;
  g.save(); g.translate(cx, cy); g.rotate(-0.18);
  g.strokeStyle = 'rgba(95,154,226,0.22)'; g.lineWidth = 1.1;
  g.beginPath(); g.ellipse(0, 0, w * 0.37, h * 0.24, 0, 0, Math.PI * 2); g.stroke();
  g.strokeStyle = 'rgba(157,111,225,0.16)';
  g.beginPath(); g.ellipse(0, 0, w * 0.25, h * 0.17, 0.42, 0, Math.PI * 2); g.stroke();
  g.restore();
  g.globalCompositeOperation = 'lighter';
  for (const s of orbitPreviewStars) {
    const a = s.phase + t * s.speed;
    const x = cx + Math.cos(a) * s.rx * w;
    const y = cy + Math.sin(a) * s.ry * h;
    const r = s.size * 5;
    const glow = g.createRadialGradient(x, y, 0, x, y, r);
    glow.addColorStop(0, s.gold ? 'rgba(255,209,127,0.9)' : 'rgba(141,205,255,0.9)');
    glow.addColorStop(1, s.gold ? 'rgba(255,173,97,0)' : 'rgba(100,140,255,0)');
    g.fillStyle = glow; g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
  }
  const flare = g.createRadialGradient(cx, cy, 0, cx, cy, h * 0.22);
  flare.addColorStop(0, 'rgba(255,236,190,0.95)'); flare.addColorStop(0.08, 'rgba(144,221,255,0.58)'); flare.addColorStop(1, 'rgba(76,110,255,0)');
  g.fillStyle = flare; g.fillRect(cx - h * 0.22, cy - h * 0.22, h * 0.44, h * 0.44);
  g.globalCompositeOperation = 'source-over';
};

/** Default preview for effects without their own painter: a slow drifting glow. */
const glow: Painter = (g, w, h, t) => {
  g.fillStyle = '#080a09'; g.fillRect(0, 0, w, h);
  for (let i = 0; i < 3; i++) {
    const x = w * (0.5 + 0.3 * Math.sin(t * 0.4 + i * 2.1)), y = h * (0.5 + 0.25 * Math.cos(t * 0.33 + i * 1.7));
    const r = g.createRadialGradient(x, y, 0, x, y, h * 0.6);
    r.addColorStop(0, ['#e9d9a855', '#9fd3e644', '#b9d99a44'][i]); r.addColorStop(1, '#0000');
    g.fillStyle = r; g.fillRect(0, 0, w, h);
  }
};

const PAINTERS: Record<string, Painter> = { water, fireflies, garden, ink, sand, shadows: shadowsP, orbit };

const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII', 'XIII', 'XIV', 'XV', 'XVI'];
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

/** Home cards, one per listed effect in src/effects.ts. */
export function buildCards() {
  const el = document.querySelector('.cards')!;
  el.innerHTML = EFFECTS.filter((e) => !e.hidden).map((e, i) =>
    `<a class="card${e.feature ? ' feature' : ''}" href="#/${e.id}"><canvas data-preview="${e.id}"></canvas>` +
    `<b>${ROMAN[i] ?? i + 1}</b><h2>${esc(e.title)}</h2><p>${esc(e.blurb)}</p>` +
    (e.author ? `<i class="by">by @${esc(e.author)}</i>` : '') + `</a>`).join('');
}

/** Animated thumbnails on the home cards (plain 2D canvas, only runs while the home page is visible). */
export function startCardPreviews() {
  const canvases = [...document.querySelectorAll<HTMLCanvasElement>('canvas[data-preview]')];
  const homeEl = document.getElementById('home')!;
  const t0 = performance.now();
  function frame() {
    requestAnimationFrame(frame);
    if (homeEl.hidden) return;
    const t = (performance.now() - t0) / 1000;
    for (const c of canvases) {
      const dpr = Math.min(devicePixelRatio, 2);
      const w = c.clientWidth, h = c.clientHeight;
      if (c.width !== w * dpr) { c.width = w * dpr; c.height = h * dpr; }
      const g = c.getContext('2d')!;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      (PAINTERS[c.dataset.preview!] ?? glow)(g, w, h, t);
    }
  }
  frame();
}

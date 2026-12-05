import type { Demo } from './types';

/** Home page background: just the dimmed live camera. */
export function home(): Demo {
  return {
    title: '',
    init(c) {
      c.stage.newScene(0.25);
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

const PAINTERS: Record<string, Painter> = { water, fireflies, garden };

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
      PAINTERS[c.dataset.preview!]?.(g, w, h, t);
    }
  }
  frame();
}

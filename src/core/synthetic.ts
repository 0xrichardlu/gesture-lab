import type { GestureName, Hand, Pt } from './gestures';

/**
 * "No camera" mode: a painted room with a person in it stands in for the webcam, and the
 * mouse / touch stands in for a hand. The person sways exactly like BodyField.fake(), so the
 * synthetic silhouette lines up with the painted one.
 *
 * Also the basis for camera-free development, screenshots and CI (?synthetic=1).
 */
const W = 1280, H = 720;

export class SyntheticCamera {
  readonly video = document.createElement('video');
  readonly width = W;
  readonly height = H;
  private canvas = document.createElement('canvas');
  private g: CanvasRenderingContext2D;
  private room = document.createElement('canvas');

  constructor() {
    this.canvas.width = this.room.width = W;
    this.canvas.height = this.room.height = H;
    this.g = this.canvas.getContext('2d')!;
    paintRoom(this.room.getContext('2d')!);
    this.paint(0);
    this.video.srcObject = this.canvas.captureStream(30);
    this.video.muted = true;
    this.video.playsInline = true;
  }

  async start() {
    await this.video.play();
    while (!this.video.videoWidth) await new Promise((r) => setTimeout(r, 30));
  }

  /** Repaint for time t (seconds) and person offset dx, the same values passed to BodyField.fake(). */
  paint(t: number, dx = 0) {
    const g = this.g;
    g.drawImage(this.room, 0, 0);
    const sway = Math.sin(t * 0.8) * 0.04;
    const px = (x: number) => x * W, py = (y: number) => y * H;
    // Shapes match BodyField.fake(): ellipse radii are given in frame-height units
    const ell = (cx: number, cy: number, rx: number, ry: number) => {
      g.beginPath(); g.ellipse(px(cx), py(cy), rx * H, ry * H, 0, 0, Math.PI * 2); g.fill();
    };
    // Arm (behind the torso edge), waving
    const ang = -1.2 + Math.sin(t * 1.6) * 0.5;
    const ex = 0.72 + dx, ey = 0.72, hx = ex + Math.cos(ang) * 0.12, hy = ey + Math.sin(ang) * 0.12 * 1.78;
    g.lineCap = 'round';
    g.strokeStyle = '#34506e'; g.lineWidth = 0.1 * H;
    g.beginPath(); g.moveTo(px(ex), py(ey)); g.lineTo(px(hx), py(hy)); g.stroke();
    g.fillStyle = '#c09a82'; ell(hx, hy, 0.045, 0.05);
    // Torso with a little shading
    const tg = g.createLinearGradient(px(0.5 + dx + sway * 0.5 - 0.24), 0, px(0.5 + dx + sway * 0.5 + 0.24), 0);
    tg.addColorStop(0, '#2f4864'); tg.addColorStop(0.45, '#3d5a7a'); tg.addColorStop(1, '#2a3f58');
    g.fillStyle = tg; ell(0.5 + dx + sway * 0.5, 1.05, 0.42, 0.5);
    // Neck and head
    g.fillStyle = '#b5907a'; ell(0.5 + dx + sway * 0.7, 0.56, 0.055, 0.1);
    const hg = g.createRadialGradient(px(0.5 + dx + sway - 0.02), py(0.31), 4, px(0.5 + dx + sway), py(0.36), 0.17 * H);
    hg.addColorStop(0, '#d2ad94'); hg.addColorStop(1, '#a9836c');
    g.fillStyle = hg; ell(0.5 + dx + sway, 0.36, 0.11, 0.17);
    // Hair
    g.fillStyle = '#2b211b';
    g.beginPath(); g.ellipse(px(0.5 + dx + sway), py(0.27), 0.115 * H, 0.1 * H, 0, Math.PI, Math.PI * 2); g.fill();
  }
}

function paintRoom(g: CanvasRenderingContext2D) {
  const wall = g.createLinearGradient(0, 0, 0, H);
  wall.addColorStop(0, '#d9d2c4'); wall.addColorStop(1, '#a09888');
  g.fillStyle = wall; g.fillRect(0, 0, W, H);
  g.filter = 'blur(2px)';
  // Window with daylight
  const sky = g.createLinearGradient(0, 70, 0, 450);
  sky.addColorStop(0, '#f6fafc'); sky.addColorStop(1, '#dfe9ee');
  g.fillStyle = sky; g.fillRect(760, 70, 420, 380);
  g.fillStyle = '#7d8a8e'; g.fillRect(960, 70, 14, 380); g.fillRect(760, 250, 420, 12);
  // Bookshelf
  g.fillStyle = '#5a4a3a'; g.fillRect(90, 300, 440, 20);
  const cols = ['#8a4b3a', '#46607a', '#a8925c', '#5a6b44', '#7a3d52', '#c9b48a'];
  for (let i = 0; i < 13; i++) { g.fillStyle = cols[i % 6]; g.fillRect(105 + i * 32, 200 + (i % 3) * 12, 24, 100 - (i % 3) * 12); }
  // A plant
  g.fillStyle = '#6b4a36'; g.fillRect(560, 560, 70, 80);
  g.fillStyle = '#4f6b3c';
  for (let i = 0; i < 7; i++) { g.beginPath(); g.ellipse(595 + (i - 3) * 16, 520 - Math.abs(i - 3) * -6, 14, 46, (i - 3) * 0.35, 0, Math.PI * 2); g.fill(); }
  // Floor
  g.fillStyle = '#6a5a4a'; g.fillRect(0, 640, W, 80);
  g.filter = 'none';
  // Soft light from the window
  const lg = g.createRadialGradient(970, 260, 40, 970, 260, 900);
  lg.addColorStop(0, 'rgba(255,248,230,0.25)'); lg.addColorStop(1, 'rgba(255,248,230,0)');
  g.fillStyle = lg; g.fillRect(0, 0, W, H);
}

/** The stand-in walks in from the side over the first seconds of a demo (so Sand can see the room behind them). */
export function walkIn(sinceRoute: number) {
  const k = Math.min(1, Math.max(0, sinceRoute / 2.5));
  return 0.45 * (1 - k) * (1 - k);
}

/**
 * A plausible 21-landmark hand (screen coords, mirrored like real tracked hands), upright.
 * For point / pinch the index fingertip sits at (x, y); for open / fist the palm centre does.
 */
export function makeHand(id: string, x: number, y: number, gesture: GestureName, aspect: number, s = 0.15): Hand {
  // Work in physical units (u = x * aspect), y down; offsets are in hand-scale units relative to the wrist
  const open = gesture === 'open';
  const ext = [open || gesture === 'point' || gesture === 'pinch' || gesture === 'victory', open || gesture === 'victory', open, open];
  const mcp: [number, number][] = [[-0.35, -0.95], [-0.05, -1.0], [0.22, -0.92], [0.45, -0.78]];
  const lean = [-0.15, -0.03, 0.1, 0.25];
  const segs = [[0.42, 0.25, 0.22], [0.47, 0.28, 0.24], [0.43, 0.26, 0.22], [0.33, 0.2, 0.18]];
  const rel: [number, number][] = Array(21).fill([0, 0]);
  rel[0] = [0, 0];
  for (let f = 0; f < 4; f++) {
    const base = 5 + f * 4, [mx, my] = mcp[f], dx = Math.sin(lean[f]), dy = -Math.cos(lean[f]);
    rel[base] = [mx, my];
    if (ext[f]) {
      let cx = mx, cy = my;
      for (let k = 0; k < 3; k++) { cx += dx * segs[f][k]; cy += dy * segs[f][k]; rel[base + 1 + k] = [cx, cy]; }
    } else {
      // Curled: up to the middle joint, then folding back towards the palm
      rel[base + 1] = [mx + dx * 0.28, my + dy * 0.28];
      rel[base + 2] = [mx + dx * 0.3, my + 0.02];
      rel[base + 3] = [mx + dx * 0.18, my + 0.18];
    }
  }
  // Thumb
  rel[1] = [-0.3, -0.25]; rel[2] = [-0.55, -0.45]; rel[3] = [-0.72, -0.62];
  rel[4] = open ? [-0.88, -0.8] : [-0.42, -0.62];
  if (gesture === 'pinch') { rel[3] = [-0.6, -1.0]; rel[4] = [rel[8][0] - 0.03, rel[8][1] + 0.02]; }

  const palmRel = [0, 5, 9, 13, 17].reduce((a, k) => [a[0] + rel[k][0] / 5, a[1] + rel[k][1] / 5], [0, 0]);
  const anchor = gesture === 'point' || gesture === 'pinch' || gesture === 'victory' ? rel[8] : palmRel;
  const ox = x * aspect - anchor[0] * s, oy = y - anchor[1] * s;
  const lm: Pt[] = rel.map(([rx, ry]) => ({ x: (ox + rx * s) / aspect, y: oy + ry * s, z: 0 }));
  const avg = (idx: number[]): Pt => ({
    x: idx.reduce((a, k) => a + lm[k].x, 0) / idx.length, y: idx.reduce((a, k) => a + lm[k].y, 0) / idx.length, z: 0,
  });
  return {
    id, lm, gesture, scale: s, fingers: ext,
    openness: open ? 1 : gesture === 'fist' ? 0 : 0.35,
    palm: avg([0, 5, 9, 13, 17]),
    pinchPt: avg([4, 8]),
    pinching: gesture === 'pinch',
  };
}

/**
 * Mouse / touch as hands.
 * Mouse: drag = pointing finger · click = pinch · right-drag = open palm · hold F = fist.
 * Touch: one finger = pointing finger · tap = pinch · two fingers = open palm · three = fist.
 */
export class PointerHands {
  private ptrs = new Map<number, { x: number; y: number; t0: number; x0: number; y0: number; btn: number; moved: boolean }>();
  private pos = { x: 0.5, y: 0.5 };
  private hover = false;
  private fistKey = false;
  private pinchUntil = 0;
  private pinchAt = { x: 0.5, y: 0.5 };

  constructor(el: HTMLElement, private aspect: number) {
    const norm = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
    };
    el.style.touchAction = 'none';
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    el.addEventListener('pointerdown', (e) => {
      const p = norm(e);
      try { el.setPointerCapture(e.pointerId); } catch { /* synthetic events */ }
      this.ptrs.set(e.pointerId, { ...p, x0: p.x, y0: p.y, t0: performance.now(), btn: e.button, moved: false });
    });
    el.addEventListener('pointermove', (e) => {
      const p = norm(e);
      this.pos = p;
      this.hover = true;
      const s = this.ptrs.get(e.pointerId);
      if (s) {
        s.x = p.x; s.y = p.y;
        if (Math.hypot(p.x - s.x0, p.y - s.y0) > 0.01) s.moved = true;
      }
    });
    const up = (e: PointerEvent) => {
      const s = this.ptrs.get(e.pointerId);
      this.ptrs.delete(e.pointerId);
      if (s && !s.moved && s.btn === 0 && performance.now() - s.t0 < 300 && this.ptrs.size === 0) {
        this.pinchUntil = performance.now() + 180;
        this.pinchAt = { x: s.x, y: s.y };
      }
    };
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    el.addEventListener('pointerleave', () => (this.hover = false));
    addEventListener('keydown', (e) => { if (e.key.toLowerCase() === 'f') this.fistKey = true; });
    addEventListener('keyup', (e) => { if (e.key.toLowerCase() === 'f') this.fistKey = false; });
  }

  hands(now: number): Hand[] {
    const ps = [...this.ptrs.values()];
    const mk = (x: number, y: number, g: GestureName) => [makeHand('P', x, y, g, this.aspect)];
    if (now < this.pinchUntil) return mk(this.pinchAt.x, this.pinchAt.y, 'pinch');
    if (this.fistKey && this.hover) return mk(this.pos.x, this.pos.y, 'fist');
    if (!ps.length) return [];
    const cx = ps.reduce((a, p) => a + p.x, 0) / ps.length, cy = ps.reduce((a, p) => a + p.y, 0) / ps.length;
    if (ps.length >= 3) return mk(cx, cy, 'fist');
    if (ps.length === 2) return mk(cx, cy, 'open');
    const p = ps[0];
    if (p.btn === 2) return mk(p.x, p.y, 'open');
    if (p.btn === 1) return mk(p.x, p.y, 'fist');
    // A press that hasn't moved yet may still become a click (= pinch): wait before drawing
    if (!p.moved && now - p.t0 < 300) return [];
    return mk(p.x, p.y, 'point');
  }
}

import type { HandLandmarkerResult } from '@mediapipe/tasks-vision';

export interface Pt { x: number; y: number; z: number }
export type GestureName = 'none' | 'open' | 'fist' | 'point' | 'victory' | 'pinch';

export interface Hand {
  id: string;
  /** 21 landmarks: mirrored (matching what is on screen) and smoothed; x, y in [0, 1] */
  lm: Pt[];
  palm: Pt;
  pinchPt: Pt;
  pinching: boolean;
  /** 0 = fist, 1 = fully open */
  openness: number;
  /** Wrist to middle-finger knuckle length (normalized by frame height) */
  scale: number;
  /** Whether index, middle, ring and pinky fingers are extended */
  fingers: boolean[];
  gesture: GestureName;
}

export interface Frame {
  t: number; // seconds
  dt: number;
  fps: number;
  hands: Hand[];
}

export const HAND_CONNECTIONS: [number, number][] = [
  [0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [0, 17], [17, 18], [18, 19], [19, 20],
];
export const TIPS = [4, 8, 12, 16, 20];

/** One-Euro filter: heavy smoothing for slow motion (no jitter), low latency for fast motion. */
class OneEuro {
  private x?: number;
  private dx = 0;
  private t = 0;
  constructor(private minCutoff = 4, private beta = 12, private dCutoff = 1) {} // tuned for low latency (display is synced to tracking, so less smoothing is needed)
  private static alpha(cutoff: number, dt: number) {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / dt);
  }
  filter(v: number, t: number) {
    if (this.x === undefined) {
      this.x = v;
      this.t = t;
      return v;
    }
    const dt = Math.max(t - this.t, 1e-3);
    this.t = t;
    const dv = (v - this.x) / dt;
    this.dx += OneEuro.alpha(this.dCutoff, dt) * (dv - this.dx);
    const cutoff = this.minCutoff + this.beta * Math.abs(this.dx);
    this.x += OneEuro.alpha(cutoff, dt) * (v - this.x);
    return this.x;
  }
}

interface Track { filters: OneEuro[]; pinching: boolean; seen: number; prev?: Pt[]; vel?: Pt[] }

export class GestureTracker {
  private tracks = new Map<string, Track>();
  /** aspect = frame width / height, so x and y distances share one scale */
  constructor(public aspect: number) {}

  private last: Hand[] = [];
  private lastT = 0;
  /** Recent results by capture time, for interpolation at the (slightly delayed) display time. */
  private history: { t: number; hands: Hand[] }[] = [];

  update(res: Pick<HandLandmarkerResult, 'landmarks' | 'handedness'> | undefined, t: number): Hand[] {
    if (!res) return [];
    const hands: Hand[] = [];
    const used = new Set<string>();
    res.landmarks.forEach((raw, i) => {
      let id = res.handedness[i]?.[0]?.categoryName ?? 'H';
      if (used.has(id)) id += i;
      used.add(id);
      let tr = this.tracks.get(id);
      if (!tr || t - tr.seen > 0.5) {
        tr = { filters: Array.from({ length: 63 }, () => new OneEuro()), pinching: false, seen: t };
        this.tracks.set(id, tr);
      }
      tr.seen = t;
      const lm = raw.map((p, k) => ({
        x: tr!.filters[k * 3].filter(1 - p.x, t),
        y: tr!.filters[k * 3 + 1].filter(p.y, t),
        z: tr!.filters[k * 3 + 2].filter(p.z, t),
      }));
      // Velocity, used to extrapolate between detections
      if (tr.prev && t > this.lastT) {
        const dt = t - this.lastT;
        tr.vel = lm.map((p, k) => ({ x: (p.x - tr!.prev![k].x) / dt, y: (p.y - tr!.prev![k].y) / dt, z: 0 }));
      } else tr.vel = undefined;
      tr.prev = lm;
      hands.push(this.analyse(id, lm, tr));
    });
    for (const [k, tr] of this.tracks) if (t - tr.seen > 1) { this.tracks.delete(k); }
    for (const tr of this.tracks.values()) if (tr.seen !== t) tr.prev = undefined; // hands missing this frame restart their velocity
    this.last = hands;
    this.lastT = t;
    this.history.push({ t, hands });
    if (this.history.length > 8) this.history.shift();
    return hands;
  }

  /**
   * Hands as they were at capture time t (seconds): interpolated between the two results around t.
   * The picture on screen is shown from the same moment, so effects sit exactly on the hand.
   * Past the newest result this falls back to short extrapolation.
   */
  handsAt(t: number): Hand[] {
    const H = this.history;
    if (!H.length) return [];
    let i = H.length - 1;
    if (t >= H[i].t) return this.extrapolate(t);
    while (i > 0 && H[i - 1].t > t) i--;
    if (i === 0) return H[0].hands;
    const a = H[i - 1], b = H[i];
    const k = (t - a.t) / Math.max(1e-6, b.t - a.t);
    const mix = (p: Pt, q: Pt): Pt => ({ x: p.x + (q.x - p.x) * k, y: p.y + (q.y - p.y) * k, z: p.z + (q.z - p.z) * k });
    return b.hands.map((hb) => {
      const ha = a.hands.find((h) => h.id === hb.id);
      if (!ha) return hb;
      return { ...hb, lm: hb.lm.map((q, j) => mix(ha.lm[j], q)), palm: mix(ha.palm, hb.palm), pinchPt: mix(ha.pinchPt, hb.pinchPt), scale: ha.scale + (hb.scale - ha.scale) * k };
    });
  }

  /** Hands at render time t: extrapolated from the last velocity (at most 40 ms) so visuals keep up with the hand. */
  extrapolate(t: number): Hand[] {
    const dt = Math.min(Math.max(t - this.lastT, 0), 0.04);
    if (dt === 0) return this.last;
    return this.last.map((h) => {
      const vel = this.tracks.get(h.id)?.vel;
      if (!vel) return h;
      const mv = (p: Pt, v: Pt): Pt => ({ x: p.x + v.x * dt, y: p.y + v.y * dt, z: p.z });
      const lm = h.lm.map((p, k) => mv(p, vel[k]));
      return { ...h, lm, palm: mv(h.palm, vel[9]), pinchPt: mv(h.pinchPt, { x: (vel[4].x + vel[8].x) / 2, y: (vel[4].y + vel[8].y) / 2, z: 0 }) };
    });
  }

  private d(a: Pt, b: Pt) {
    return Math.hypot((a.x - b.x) * this.aspect, a.y - b.y);
  }

  private analyse(id: string, lm: Pt[], tr: Track): Hand {
    const d = (i: number, j: number) => this.d(lm[i], lm[j]);
    const scale = d(0, 9);
    // A finger is extended when its tip is clearly farther from the wrist than its middle joint
    const fingers = [[8, 6], [12, 10], [16, 14], [20, 18]].map(([tip, pip]) => d(0, tip) > d(0, pip) * 1.12);
    const n = fingers.filter(Boolean).length;
    const tipMean = (d(0, 8) + d(0, 12) + d(0, 16) + d(0, 20)) / 4 / scale;
    const openness = Math.min(1, Math.max(0, (tipMean - 1.0) / 0.9));

    // Pinch: thumb-tip to index-tip distance with hysteresis; ignore a fist where the thumb rests on the index
    const pr = d(4, 8) / scale;
    const fistLike = n === 0 && d(0, 8) < d(0, 5) * 1.15;
    tr.pinching = !fistLike && (tr.pinching ? pr < 0.45 : pr < 0.28);

    let gesture: GestureName = 'none';
    if (tr.pinching) gesture = 'pinch';
    else if (n === 0) gesture = 'fist';
    else if (n === 4) gesture = 'open';
    else if (fingers[0] && n === 1) gesture = 'point';
    else if (fingers[0] && fingers[1] && n === 2) gesture = 'victory';

    const avg = (idx: number[]): Pt => {
      const p = { x: 0, y: 0, z: 0 };
      for (const k of idx) { p.x += lm[k].x; p.y += lm[k].y; p.z += lm[k].z; }
      p.x /= idx.length; p.y /= idx.length; p.z /= idx.length;
      return p;
    };
    return {
      id, lm, fingers, gesture, openness, scale,
      palm: avg([0, 5, 9, 13, 17]),
      pinchPt: avg([4, 8]),
      pinching: tr.pinching,
    };
  }
}

/** Fires once after a gesture is held for `ms` milliseconds; re-arms when released. */
export class Hold {
  private since = -1;
  private fired = false;
  constructor(private ms = 350) {}
  update(active: boolean, t: number) {
    if (!active) { this.since = -1; this.fired = false; return false; }
    if (this.since < 0) this.since = t;
    if (!this.fired && (t - this.since) * 1000 >= this.ms) { this.fired = true; return true; }
    return false;
  }
}

export const GESTURE_LABEL: Record<GestureName, string> = {
  none: '—', open: 'OPEN', fist: 'FIST', point: 'POINT', victory: 'V', pinch: 'PINCH',
};

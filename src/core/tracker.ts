import type { HandLandmarkerResult } from '@mediapipe/tasks-vision';
import type { MaskData } from './body';

const BASE = import.meta.env.BASE_URL;

export interface HandResult {
  ts: number; // capture time, performance.now()
  landmarks: HandLandmarkerResult['landmarks'];
  handedness: HandLandmarkerResult['handedness'];
  ms: number; // inference time
}
export interface SegResult { ts: number; mask?: MaskData; ms: number }

/** One vision worker: one frame in flight at a time; results are taken once. */
class Channel<R> {
  busy = false;
  latest: R | null = null;
  constructor(readonly worker: Worker) {}

  init(delegate: 'GPU' | 'CPU') {
    return new Promise<string>((resolve, reject) => {
      this.worker.onmessage = (e) => {
        const m = e.data;
        if (m.type === 'ready') resolve(m.delegate ?? '');
        else if (m.type === 'error') reject(new Error(m.message));
        else if (m.type === 'result') { this.latest = m; this.busy = false; }
      };
      this.worker.onerror = (e) => reject(new Error('worker failed to load: ' + (e.message || 'unknown')));
      // The worker lives under /assets/ after a build, so hand it an absolute base URL.
      this.worker.postMessage({ type: 'init', base: new URL(BASE, location.href).href, delegate });
    });
  }

  send(src: CanvasImageSource & ImageBitmapSource, w: number, h: number, ts: number) {
    if (this.busy) return false;
    this.busy = true;
    createImageBitmap(src, { resizeWidth: w, resizeHeight: h, resizeQuality: 'low' })
      .then((bmp) => this.worker.postMessage({ type: 'frame', bmp, ts }, [bmp]))
      .catch(() => (this.busy = false));
    return true;
  }

  take() { const r = this.latest; this.latest = null; return r; }
}

const makeHandWorker = () => new Worker(new URL('./handWorker.ts', import.meta.url), { type: 'module' });

/** Hand tracking and person segmentation, each in its own worker so neither waits for the other. */
export class Tracker {
  // Keep `new Worker(new URL(...))` literal: that is the pattern Vite looks for to bundle a worker.
  hands = new Channel<HandResult>(makeHandWorker());
  readonly seg = new Channel<SegResult>(new Worker(new URL('./segWorker.ts', import.meta.url), { type: 'module' }));
  delegate = '';
  segOk = false;

  /**
   * On some machines (software GL, broken drivers) GPU start-up never finishes. Give it 15 s, then throw
   * that worker away and start a fresh one on the CPU (two models loading in one worker break MediaPipe).
   */
  private async initHands(delegate: 'GPU' | 'CPU') {
    if (delegate === 'CPU') return this.hands.init('CPU');
    const late = Symbol('late');
    const r = await Promise.race([this.hands.init('GPU'), new Promise<typeof late>((res) => setTimeout(() => res(late), 15000))]);
    if (r !== late) return r;
    console.warn('[hands] GPU start-up is taking too long, using the CPU');
    this.hands.worker.terminate();
    this.hands = new Channel<HandResult>(makeHandWorker());
    return this.hands.init('CPU');
  }

  static async create(delegate: 'GPU' | 'CPU') {
    const t = new Tracker();
    const [d, ok] = await Promise.all([
      t.initHands(delegate),
      t.seg.init('CPU').then(() => true, (e) => { console.warn('[seg] unavailable', e); return false; }),
    ]);
    t.delegate = d;
    t.segOk = ok;
    return t;
  }
}

import type { HandLandmarkerResult } from '@mediapipe/tasks-vision';
import type { MaskData } from './body';

const BASE = import.meta.env.BASE_URL;

export interface HandResult {
  ts: number; // capture time, performance.now()
  landmarks: HandLandmarkerResult['landmarks'];
  handedness: HandLandmarkerResult['handedness'];
  ms: number; // total inference time (hands + segmentation)
  segMs: number; // segmentation time
  mask?: MaskData; // person silhouette, when the demo asked for it
}

/** Main-thread side: sends a downscaled video frame to the worker, one at a time (skips while busy). */
export class HandWorker {
  busy = false;
  delegate = '';
  private latest: HandResult | null = null;
  private worker: Worker;

  private constructor() {
    this.worker = new Worker(new URL('./trackWorker.ts', import.meta.url), { type: 'module' });
  }

  static create(delegate: 'GPU' | 'CPU') {
    const hw = new HandWorker();
    return new Promise<HandWorker>((resolve, reject) => {
      hw.worker.onmessage = (e) => {
        const m = e.data;
        if (m.type === 'ready') { hw.delegate = m.delegate; resolve(hw); }
        else if (m.type === 'error') reject(new Error(m.message));
        else if (m.type === 'result') { hw.latest = m; hw.busy = false; }
      };
      // The worker lives under /assets/ after a build, so hand it an absolute base URL.
      hw.worker.postMessage({ type: 'init', base: new URL(BASE, location.href).href, delegate });
    });
  }

  send(video: HTMLVideoElement, w: number, h: number, ts: number) {
    if (this.busy) return;
    this.busy = true;
    createImageBitmap(video, { resizeWidth: w, resizeHeight: h, resizeQuality: 'low' })
      .then((bmp) => this.worker.postMessage({ type: 'frame', bmp, ts }, [bmp]))
      .catch(() => (this.busy = false));
  }

  /** Ask the worker to also run person segmentation (only demos that use the body need it). */
  setBody(on: boolean) {
    this.worker.postMessage({ type: 'config', body: on });
  }

  /** Take the latest result (each result is returned once). */
  take() {
    const r = this.latest;
    this.latest = null;
    return r;
  }
}

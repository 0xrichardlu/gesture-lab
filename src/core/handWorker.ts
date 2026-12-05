// Hand tracking in its own Web Worker: inference never blocks rendering, and segmentation (segWorker.ts)
// runs in parallel instead of delaying every other hand result.
import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';

let hands: HandLandmarker | null = null;
// We don't pull in the "webworker" lib (it clashes with the DOM types used by the main thread),
// so postMessage is typed through the Worker interface instead.
const port = self as unknown as Worker;

async function init(base: string, first: 'GPU' | 'CPU') {
  // `true` = ES-module loader; module workers cannot use importScripts.
  const fs = await FilesetResolver.forVisionTasks(base + 'wasm', true);
  const make = (delegate: 'GPU' | 'CPU') =>
    HandLandmarker.createFromOptions(fs, {
      baseOptions: { modelAssetPath: base + 'models/hand_landmarker.task', delegate },
      runningMode: 'VIDEO',
      numHands: 2,
      minHandDetectionConfidence: 0.6,
      minHandPresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
    });
  try {
    hands = await make(first);
    return first;
  } catch (e) {
    console.warn('[hands] delegate failed, falling back to CPU', e);
    hands = await make('CPU');
    return 'CPU';
  }
}

self.onmessage = async (e: MessageEvent) => {
  const m = e.data;
  if (m.type === 'init') {
    try {
      port.postMessage({ type: 'ready', delegate: await init(m.base, m.delegate) });
    } catch (err) {
      port.postMessage({ type: 'error', message: String(err) });
    }
  } else if (m.type === 'frame') {
    const bmp: ImageBitmap = m.bmp;
    const t0 = performance.now();
    let landmarks: unknown = [], handedness: unknown = [];
    try {
      const r = hands!.detectForVideo(bmp, m.ts);
      landmarks = r.landmarks;
      handedness = r.handedness;
    } finally {
      bmp.close();
    }
    port.postMessage({ type: 'result', ts: m.ts, landmarks, handedness, ms: performance.now() - t0 });
  }
};

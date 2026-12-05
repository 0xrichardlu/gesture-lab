// Hand tracking runs in a Web Worker so inference never blocks rendering on the main thread.
import { FilesetResolver, HandLandmarker, ImageSegmenter } from '@mediapipe/tasks-vision';

let hands: HandLandmarker | null = null;
let segmenter: ImageSegmenter | null = null;
let wantBody = false;
let frameNo = 0;
const MASK_W = 320, MASK_H = 180;
// The selfie model works at 256 px; feeding it a small copy keeps its output (and our downsampling) cheap
let segCanvas: OffscreenCanvas | null = null;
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
  // Person segmentation (the selfie model is tiny; CPU/XNNPACK takes a few ms and needs no GPU readback)
  // The module loader is pulled in with import(); a second task would hit the cached module whose
  // global ModuleFactory was already consumed ("ModuleFactory not set"), so give it its own URL.
  const fsSeg = { ...fs, wasmLoaderPath: fs.wasmLoaderPath + '?seg' };
  const makeSeg = (delegate: 'GPU' | 'CPU') => ImageSegmenter.createFromOptions(fsSeg, {
    baseOptions: { modelAssetPath: base + 'models/selfie_segmenter.tflite', delegate },
    runningMode: 'VIDEO',
    outputCategoryMask: false,
    outputConfidenceMasks: true,
  });
  segmenter = await makeSeg(first).catch(() => makeSeg('CPU')).catch((e) => { console.warn('[worker] segmenter unavailable', e); return null; });
  try {
    hands = await make(first);
    return first;
  } catch (e) {
    console.warn('[worker] delegate failed, falling back to CPU', e);
    hands = await make('CPU');
    return 'CPU';
  }
}

self.onmessage = async (e: MessageEvent) => {
  const m = e.data;
  if (m.type === 'init') {
    try {
      const delegate = await init(m.base, m.delegate);
      port.postMessage({ type: 'ready', delegate });
    } catch (err) {
      port.postMessage({ type: 'error', message: String(err) });
    }
  } else if (m.type === 'config') {
    wantBody = !!m.body;
  } else if (m.type === 'frame') {
    const bmp: ImageBitmap = m.bmp;
    const t0 = performance.now();
    let landmarks: unknown = [], handedness: unknown = [];
    let mask: { data: Uint8Array; w: number; h: number } | undefined;
    let segMs = 0;
    try {
      const r = hands!.detectForVideo(bmp, m.ts);
      landmarks = r.landmarks;
      handedness = r.handedness;
      // Segment every other frame: the silhouette changes slowly and is smoothed on the main thread
      if (wantBody && segmenter && frameNo++ % 2 === 0) {
        const t1 = performance.now();
        const sh = 144, sw = Math.round((bmp.width / bmp.height) * sh);
        segCanvas ??= new OffscreenCanvas(sw, sh);
        const g = segCanvas.getContext('2d')!;
        g.drawImage(bmp, 0, 0, sw, sh);
        segmenter.segmentForVideo(segCanvas as unknown as ImageBitmap, m.ts, (res) => {
          const cm = res.confidenceMasks?.[res.confidenceMasks.length - 1];
          if (!cm) return;
          // Downsample the full-size confidence mask to MASK_W x MASK_H bytes
          const f = cm.getAsFloat32Array(), W = cm.width, H = cm.height;
          const data = new Uint8Array(MASK_W * MASK_H);
          for (let j = 0; j < MASK_H; j++) {
            const row = Math.min(H - 1, Math.floor(((j + 0.5) * H) / MASK_H)) * W;
            for (let i = 0; i < MASK_W; i++) data[j * MASK_W + i] = f[row + Math.min(W - 1, Math.floor(((i + 0.5) * W) / MASK_W))] * 255;
          }
          mask = { data, w: MASK_W, h: MASK_H };
        });
        segMs = performance.now() - t1;
      }
    } finally {
      bmp.close();
    }
    const msg = { type: 'result', ts: m.ts, landmarks, handedness, mask, ms: performance.now() - t0, segMs };
    port.postMessage(msg, mask ? [mask.data.buffer] : []);
  }
};

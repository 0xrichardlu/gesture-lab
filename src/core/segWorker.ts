// Person segmentation in its own Web Worker (selfie segmenter), in parallel with hand tracking.
import { FilesetResolver, ImageSegmenter } from '@mediapipe/tasks-vision';

let segmenter: ImageSegmenter | null = null;
const MASK_W = 320, MASK_H = 180;
const port = self as unknown as Worker;

async function init(base: string, first: 'GPU' | 'CPU') {
  const fs = await FilesetResolver.forVisionTasks(base + 'wasm', true);
  // A second task in the same page would hit the cached loader module whose global ModuleFactory was
  // already consumed ("ModuleFactory not set"), so give the loader its own URL.
  const fsSeg = { ...fs, wasmLoaderPath: fs.wasmLoaderPath + '?seg' };
  const make = (delegate: 'GPU' | 'CPU') => ImageSegmenter.createFromOptions(fsSeg, {
    baseOptions: { modelAssetPath: base + 'models/selfie_segmenter.tflite', delegate },
    runningMode: 'VIDEO',
    outputCategoryMask: false,
    outputConfidenceMasks: true,
  });
  // The selfie model is tiny; CPU/XNNPACK takes a few ms and needs no GPU readback
  segmenter = await make(first).catch(() => make('CPU'));
}

self.onmessage = async (e: MessageEvent) => {
  const m = e.data;
  if (m.type === 'init') {
    try { await init(m.base, 'CPU'); port.postMessage({ type: 'ready' }); }
    catch (err) { port.postMessage({ type: 'error', message: String(err) }); }
  } else if (m.type === 'frame') {
    const bmp: ImageBitmap = m.bmp;
    const t0 = performance.now();
    let mask: { data: Uint8Array; w: number; h: number } | undefined;
    try {
      segmenter!.segmentForVideo(bmp, m.ts, (res) => {
        const cm = res.confidenceMasks?.[res.confidenceMasks.length - 1];
        if (!cm) return;
        // Downsample the confidence mask to MASK_W x MASK_H bytes
        const f = cm.getAsFloat32Array(), W = cm.width, H = cm.height;
        const data = new Uint8Array(MASK_W * MASK_H);
        for (let j = 0; j < MASK_H; j++) {
          const row = Math.min(H - 1, Math.floor(((j + 0.5) * H) / MASK_H)) * W;
          for (let i = 0; i < MASK_W; i++) data[j * MASK_W + i] = f[row + Math.min(W - 1, Math.floor(((i + 0.5) * W) / MASK_W))] * 255;
        }
        mask = { data, w: MASK_W, h: MASK_H };
      });
    } finally {
      bmp.close();
    }
    port.postMessage({ type: 'result', ts: m.ts, mask, ms: performance.now() - t0 }, mask ? [mask.data.buffer] : []);
  }
};

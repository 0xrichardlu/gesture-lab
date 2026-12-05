/** Output framing: the camera's own aspect, square (feeds / Xiaohongshu) or vertical (Reels / Douyin / Shorts). */
export type Framing = 'wide' | 'square' | 'tall';

export interface Clip { blob: Blob; url: string; ext: 'mp4' | 'webm'; framing: Framing }

const WATERMARK_URL = '0xrichardlu.github.io/gesture-lab';

/**
 * Composites the WebGL canvas and the HUD canvas into a clip, with a small watermark that
 * carries the link (every shared clip should lead back to the live demo).
 * MP4 (H.264) when the browser can record it, WebM otherwise.
 */
export class Recorder {
  private canvas = document.createElement('canvas');
  private ctx = this.canvas.getContext('2d')!;
  private rec?: MediaRecorder;
  private chunks: Blob[] = [];
  private framing: Framing = 'wide';
  private started = 0;
  /** Horizontal centre of the crop (0..1, screen coords); set from the person's position. */
  focusX = 0.5;
  /** Seconds per clip (0 = until stopped). */
  duration = 6;
  get active() { return !!this.rec; }
  /** 0..1 progress of the current clip. */
  get progress() { return this.rec && this.duration ? Math.min(1, (performance.now() - this.started) / 1000 / this.duration) : 0; }

  constructor(private layers: HTMLCanvasElement[], private onClip: (c: Clip) => void) {}

  static mime() {
    const types = ['video/mp4;codecs=avc1.640028', 'video/mp4;codecs=avc1.4d002a', 'video/mp4;codecs=avc1', 'video/mp4',
      'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
    return types.find((m) => MediaRecorder.isTypeSupported(m)) ?? '';
  }

  /** Call after rendering each frame (reading the WebGL canvas in the same frame avoids preserveDrawingBuffer). */
  capture() {
    if (!this.rec) return;
    if (this.duration && this.progress >= 1) { this.stop(); return; }
    const [base] = this.layers;
    const bw = base.width, bh = base.height;
    // Crop rectangle in source pixels
    const ratio = this.framing === 'square' ? 1 : this.framing === 'tall' ? 9 / 16 : bw / bh;
    const sh = bh, sw = Math.min(bw, Math.round(bh * ratio));
    const sx = Math.round(Math.min(bw - sw, Math.max(0, this.focusX * bw - sw / 2)));
    // Output size: keep the source resolution, capped at 1080 on the short side; even numbers for H.264
    const k = Math.min(1, 1080 / Math.min(sw, sh));
    const ow = Math.round((sw * k) / 2) * 2, oh = Math.round((sh * k) / 2) * 2;
    if (this.canvas.width !== ow || this.canvas.height !== oh) { this.canvas.width = ow; this.canvas.height = oh; }
    const g = this.ctx;
    for (const l of this.layers) g.drawImage(l, (sx / bw) * l.width, 0, (sw / bw) * l.width, l.height, 0, 0, ow, oh);
    this.watermark(g, ow, oh);
  }

  private watermark(g: CanvasRenderingContext2D, w: number, h: number) {
    const u = Math.min(w, h) / 720;
    const pad = 22 * u;
    g.save();
    g.textAlign = 'right';
    g.textBaseline = 'alphabetic';
    g.shadowColor = 'rgba(0,0,0,0.55)';
    g.shadowBlur = 8 * u;
    g.fillStyle = 'rgba(243,236,214,0.82)';
    g.font = `600 ${15 * u}px Inter, "Segoe UI", system-ui, sans-serif`;
    g.letterSpacing = `${3 * u}px`;
    g.fillText('GESTURE LAB', w - pad, h - pad - 20 * u);
    g.letterSpacing = '0px';
    g.fillStyle = 'rgba(243,236,214,0.62)';
    g.font = `400 ${13 * u}px Inter, "Segoe UI", system-ui, sans-serif`;
    g.fillText(WATERMARK_URL, w - pad, h - pad);
    g.restore();
  }

  start(framing: Framing) {
    if (this.rec) return;
    this.framing = framing;
    const mime = Recorder.mime();
    this.rec = new MediaRecorder(this.canvas.captureStream(30), { mimeType: mime || undefined, videoBitsPerSecond: 10e6 });
    this.capture(); // size the canvas before the first frame is encoded
    this.started = performance.now();
    this.chunks = [];
    const ext = mime.startsWith('video/mp4') ? 'mp4' : 'webm';
    this.rec.ondataavailable = (e) => e.data.size && this.chunks.push(e.data);
    this.rec.onstop = () => {
      const blob = new Blob(this.chunks, { type: ext === 'mp4' ? 'video/mp4' : 'video/webm' });
      this.rec = undefined;
      if (blob.size) this.onClip({ blob, url: URL.createObjectURL(blob), ext, framing });
    };
    this.rec.start(250);
  }

  stop() {
    if (this.rec && this.rec.state !== 'inactive') this.rec.stop();
  }
}

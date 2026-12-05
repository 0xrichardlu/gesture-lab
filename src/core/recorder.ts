/** Composites the WebGL canvas and the HUD canvas and records them to a .webm file. */
export class Recorder {
  private canvas = document.createElement('canvas');
  private ctx = this.canvas.getContext('2d')!;
  private rec?: MediaRecorder;
  private chunks: Blob[] = [];
  get active() { return !!this.rec; }

  constructor(private layers: HTMLCanvasElement[]) {}

  /** Call after rendering each frame (reading the WebGL canvas in the same frame avoids preserveDrawingBuffer). */
  capture() {
    if (!this.rec) return;
    const [base] = this.layers;
    if (this.canvas.width !== base.width || this.canvas.height !== base.height) {
      this.canvas.width = base.width;
      this.canvas.height = base.height;
    }
    for (const l of this.layers) this.ctx.drawImage(l, 0, 0, this.canvas.width, this.canvas.height);
  }

  toggle() {
    if (this.rec) { this.rec.stop(); return false; }
    const mime = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find((m) => MediaRecorder.isTypeSupported(m));
    this.capture();
    this.rec = new MediaRecorder(this.canvas.captureStream(30), { mimeType: mime, videoBitsPerSecond: 12e6 });
    this.chunks = [];
    this.rec.ondataavailable = (e) => e.data.size && this.chunks.push(e.data);
    this.rec.onstop = () => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob(this.chunks, { type: 'video/webm' }));
      a.download = `gesture-lab-${new Date().toISOString().replace(/[:.]/g, '-')}.webm`;
      a.click();
      this.rec = undefined;
    };
    this.rec.start(250);
    return true;
  }
}

/** Fixed-capacity percentile window for live performance diagnostics. */
export class PerfWindow {
  private readonly samples: Float64Array;
  private cursor = 0;
  private size = 0;

  constructor(capacity = 300) {
    if (!Number.isInteger(capacity) || capacity < 1) throw new RangeError('capacity must be a positive integer');
    this.samples = new Float64Array(capacity);
  }

  add(value: number) {
    if (!Number.isFinite(value)) return;
    this.samples[this.cursor] = value;
    this.cursor = (this.cursor + 1) % this.samples.length;
    this.size = Math.min(this.size + 1, this.samples.length);
  }

  percentiles() {
    if (!this.size) return { p50: null, p95: null };
    const sorted = Array.from(this.samples.subarray(0, this.size)).sort((a, b) => a - b);
    const rank = (p: number) => sorted[Math.max(0, Math.ceil(p * this.size) - 1)];
    return { p50: rank(0.5), p95: rank(0.95) };
  }
}

/** Choose a display moment the latest hand sample can describe. Timestamps use performance.now(). */
export function chooseDisplayTime(now: number, latency: number, handsTs: number, maxDelay = 130, headroom = 4) {
  const target = now - Math.min(maxDelay, Math.max(0, latency) + headroom);
  return handsTs > 0 ? Math.min(target, handsTs) : target;
}

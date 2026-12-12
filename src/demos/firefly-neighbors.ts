/** Reusable exact neighbor-pair iteration for a 2D uniform grid. */
export class NeighborGrid {
  private readonly cells = new Map<number, number>();
  private readonly head: Int32Array;
  private readonly tail: Int32Array;
  private readonly next: Int32Array;
  private readonly cellX: Int32Array;
  private readonly cellY: Int32Array;
  private cellCount = 0;

  constructor(capacity: number) {
    this.head = new Int32Array(capacity);
    this.tail = new Int32Array(capacity);
    this.next = new Int32Array(capacity);
    this.cellX = new Int32Array(capacity);
    this.cellY = new Int32Array(capacity);
  }

  forEachPair(
    x: Float32Array,
    y: Float32Array,
    radius: number,
    visit: (i: number, j: number, distanceSquared: number) => void,
  ) {
    if (!(radius > 0) || x.length !== y.length || x.length > this.next.length) {
      throw new RangeError('NeighborGrid requires a positive radius and matching arrays within its capacity');
    }

    this.cells.clear();
    this.cellCount = 0;
    const r2 = radius * radius;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (let i = 0; i < x.length; i++) {
      const cx = Math.floor(x[i] / radius), cy = Math.floor(y[i] / radius);
      minX = Math.min(minX, cx); maxX = Math.max(maxX, cx);
      minY = Math.min(minY, cy); maxY = Math.max(maxY, cy);
    }
    const columns = maxX - minX + 1, rows = maxY - minY + 1;

    // Append indices so each bucket has deterministic ascending particle order.
    for (let i = 0; i < x.length; i++) {
      const cx = Math.floor(x[i] / radius), cy = Math.floor(y[i] / radius);
      const key = (cy - minY) * columns + cx - minX;
      let cell = this.cells.get(key);
      if (cell === undefined) {
        cell = this.cellCount++;
        this.cells.set(key, cell);
        this.cellX[cell] = cx - minX;
        this.cellY[cell] = cy - minY;
        this.head[cell] = -1;
        this.tail[cell] = -1;
      }
      this.next[i] = -1;
      if (this.head[cell] < 0) this.head[cell] = i;
      else this.next[this.tail[cell]] = i;
      this.tail[cell] = i;
    }

    for (let cell = 0; cell < this.cellCount; cell++) {
      const cx = this.cellX[cell], cy = this.cellY[cell];
      for (let oy = 0; oy <= 1; oy++) {
        for (let ox = -1; ox <= 1; ox++) {
          if (oy === 0 && ox < 0) continue;
          const nx = cx + ox, ny = cy + oy;
          if (nx < 0 || nx >= columns || ny >= rows) continue;
          const other = this.cells.get(ny * columns + nx);
          if (other === undefined) continue;

          if (other === cell) {
            for (let i = this.head[cell]; i >= 0; i = this.next[i]) {
              for (let j = this.next[i]; j >= 0; j = this.next[j]) {
                const dx = x[j] - x[i], dy = y[j] - y[i], d2 = dx * dx + dy * dy;
                if (d2 <= r2) visit(i, j, d2);
              }
            }
          } else {
            for (let i = this.head[cell]; i >= 0; i = this.next[i]) {
              for (let j = this.head[other]; j >= 0; j = this.next[j]) {
                const dx = x[j] - x[i], dy = y[j] - y[i], d2 = dx * dx + dy * dy;
                if (d2 <= r2) visit(Math.min(i, j), Math.max(i, j), d2);
              }
            }
          }
        }
      }
    }
  }
}

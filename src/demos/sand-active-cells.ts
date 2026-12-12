/** Packed, de-duplicated set of grid cells that can currently change. */
export class ActiveCells {
  readonly indices: Int32Array;
  private readonly present: Uint8Array;
  length = 0;

  constructor(capacity: number) {
    this.indices = new Int32Array(capacity);
    this.present = new Uint8Array(capacity);
  }

  add(index: number) {
    if (this.present[index]) return;
    this.present[index] = 1;
    this.indices[this.length++] = index;
  }

  /** Remove quiet cells in-place, retaining the relative order of those still active. */
  compact(keep: (index: number) => boolean) {
    let write = 0;
    for (let read = 0; read < this.length; read++) {
      const index = this.indices[read];
      if (keep(index)) this.indices[write++] = index;
      else this.present[index] = 0;
    }
    this.length = write;
  }
}

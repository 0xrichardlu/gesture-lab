import assert from 'node:assert/strict';
import test from 'node:test';
import { NeighborGrid } from '../src/demos/firefly-neighbors.ts';

test('grid emits each and only within-radius pair exactly once', () => {
  const x = new Float32Array([0, 0.4, 1.3, 1.3001, -0.8, 3.9, 3.9, -2.6]);
  const y = new Float32Array([0, 0.2, 0, 0, 0.6, 3.9, 3.9, 0]);
  const radius = 1.3;
  const emitted = new Map();

  new NeighborGrid(x.length).forEachPair(x, y, radius, (i, j, d2) => {
    const key = `${i},${j}`;
    emitted.set(key, (emitted.get(key) ?? 0) + 1);
    assert.equal(d2, (x[j] - x[i]) ** 2 + (y[j] - y[i]) ** 2);
  });

  const brute = new Set();
  for (let i = 0; i < x.length; i++) {
    for (let j = i + 1; j < x.length; j++) {
      const dx = x[j] - x[i], dy = y[j] - y[i];
      if (dx * dx + dy * dy <= radius * radius) brute.add(`${i},${j}`);
    }
  }

  assert.deepEqual(new Set(emitted.keys()), brute);
  assert.ok([...emitted.values()].every((count) => count === 1));
});

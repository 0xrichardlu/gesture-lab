import test from 'node:test';
import assert from 'node:assert/strict';
import { ActiveCells } from '../src/demos/sand-active-cells.ts';

test('active cells deduplicate ignition events and retain indexes in insertion order', () => {
  const active = new ActiveCells(8);
  active.add(6);
  active.add(2);
  active.add(6);
  assert.deepEqual(Array.from(active.indices.subarray(0, active.length)), [6, 2]);
});

test('compaction removes inactive cells and clears their membership for later reactivation', () => {
  const active = new ActiveCells(8);
  for (const cell of [1, 3, 5, 7]) active.add(cell);
  active.compact((cell) => cell >= 5);
  assert.deepEqual(Array.from(active.indices.subarray(0, active.length)), [5, 7]);
  active.add(1);
  assert.deepEqual(Array.from(active.indices.subarray(0, active.length)), [5, 7, 1]);
});

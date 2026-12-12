import test from 'node:test';
import assert from 'node:assert/strict';
import { PerfWindow, chooseDisplayTime } from '../src/core/perf-window.ts';

test('reports nearest-rank p50 and p95 from the current window', () => {
  const samples = new PerfWindow(5);
  for (const value of [5, 1, 3]) samples.add(value);
  assert.deepEqual(samples.percentiles(), { p50: 3, p95: 5 });
});

test('keeps only the newest samples and ignores non-finite values', () => {
  const samples = new PerfWindow(5);
  for (const value of [5, 1, 3, 10, 20, Number.NaN, Number.POSITIVE_INFINITY, 30]) samples.add(value);
  assert.deepEqual(samples.percentiles(), { p50: 10, p95: 30 });
});

test('reports no percentiles before a valid sample arrives', () => {
  const samples = new PerfWindow(5);
  assert.deepEqual(samples.percentiles(), { p50: null, p95: null });
});

test('keeps the display timestamp at or before the latest completed hand sample', () => {
  assert.equal(chooseDisplayTime(1000, 60, 920), 920);
  assert.equal(chooseDisplayTime(1000, 60, 980), 936);
});

test('uses the latency target while hand tracking is warming up', () => {
  assert.equal(chooseDisplayTime(1000, 60, 0), 936);
});

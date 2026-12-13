import assert from 'node:assert/strict';
import test from 'node:test';
import { EFFECTS } from '../src/effects.ts';

test('Orbit is the seventh public effect after the existing six', () => {
  const visible = EFFECTS.filter((effect) => !effect.hidden);
  assert.deepEqual(visible.map((effect) => effect.id), [
    'water', 'fireflies', 'garden', 'ink', 'sand', 'shadows', 'orbit',
  ]);
  assert.equal(visible[6].title, 'Orbit');
  assert.match(visible[6].blurb, /palm|hand/i);
});

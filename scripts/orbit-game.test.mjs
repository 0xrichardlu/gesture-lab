import assert from 'node:assert/strict';
import test from 'node:test';
import { advanceOrbitGame, awardOrbitBonus, collectOrbitShard, createOrbitGameState, damageOrbitCore } from '../src/demos/orbit-game.ts';

const advance = (state, duration) => {
  for (let elapsed = 0; elapsed < duration; elapsed += 0.1) advanceOrbitGame(state, Math.min(0.1, duration - elapsed));
};

const playing = (best = 0) => {
  const state = createOrbitGameState(best);
  advance(state, 3);
  return state;
};

test('a round counts down for three seconds before the 45-second clock starts', () => {
  const state = createOrbitGameState();
  advanceOrbitGame(state, 0.24);
  assert.ok(Math.abs(state.countdown - 2.76) < 1e-8, 'game clock should consume real frame intervals above the physics step cap');
  advance(state, 2.5);
  assert.equal(state.phase, 'countdown');
  assert.equal(state.timeLeft, 45);
  advance(state, 0.26);
  assert.equal(state.phase, 'playing');
  advance(state, 2);
  assert.equal(state.timeLeft, 43);
});

test('catches score ten points and build a capped x5 combo inside 2.2 seconds', () => {
  const state = playing();
  assert.equal(collectOrbitShard(state), 10);
  assert.equal(collectOrbitShard(state), 20);
  assert.equal(state.combo, 2);
  collectOrbitShard(state); collectOrbitShard(state); collectOrbitShard(state);
  assert.equal(collectOrbitShard(state), 50);
  assert.equal(state.combo, 5);
});

test('a combo returns to x1 when its 2.2-second window expires', () => {
  const state = playing();
  collectOrbitShard(state);
  advance(state, 2.21);
  assert.equal(collectOrbitShard(state), 10);
  assert.equal(state.combo, 1);
});

test('body hits remove one shield pip and ignore repeated hits during invulnerability', () => {
  const state = playing();
  assert.equal(damageOrbitCore(state), true);
  assert.equal(state.shield, 2);
  assert.equal(damageOrbitCore(state), false);
  advance(state, 1.21);
  assert.equal(damageOrbitCore(state), true);
  assert.equal(state.shield, 1);
});

test('the round ends when the timer expires or the final shield pip is lost', () => {
  const timed = playing();
  advance(timed, 45);
  assert.equal(timed.phase, 'over');
  const broken = playing();
  damageOrbitCore(broken); advance(broken, 1.21);
  damageOrbitCore(broken); advance(broken, 1.21);
  assert.equal(damageOrbitCore(broken), true);
  assert.equal(broken.phase, 'over');
});

test('best score persists as the maximum of the stored and current round scores', () => {
  const state = playing(35);
  collectOrbitShard(state);
  assert.equal(state.bestScore, 35);
  collectOrbitShard(state);
  assert.equal(state.bestScore, 35);
  collectOrbitShard(state);
  assert.equal(state.bestScore, 60);
});

test('supernova bonuses are awarded only during an active round', () => {
  const state = playing();
  assert.equal(awardOrbitBonus(state, 25), 25);
  assert.equal(state.score, 25);
  state.phase = 'over';
  assert.equal(awardOrbitBonus(state, 25), 0);
  assert.equal(state.score, 25);
});

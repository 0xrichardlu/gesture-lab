import assert from 'node:assert/strict';
import test from 'node:test';
import { advanceOrbitGame, awardOrbitBonus, collectOrbitShard, createOrbitGameState, damageOrbitCore, deflectOrbitHazard, orbitDifficulty, startOrbitGame, useSupernova } from '../src/demos/orbit-game.ts';

const HERE = { openPalm: false, present: true };
const advance = (state, duration, input = HERE) => {
  for (let elapsed = 0; elapsed < duration - 1e-9; elapsed += 0.1) advanceOrbitGame(state, Math.min(0.1, duration - elapsed), input);
};

const playing = (best = 0) => {
  const state = createOrbitGameState(best);
  startOrbitGame(state);
  advance(state, 3);
  return state;
};

test('a round counts down for three seconds before the 45-second clock starts', () => {
  const state = createOrbitGameState();
  startOrbitGame(state);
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
  assert.equal(timed.outcome, 'secured');
  const broken = playing();
  damageOrbitCore(broken); advance(broken, 1.21);
  damageOrbitCore(broken); advance(broken, 1.21);
  assert.equal(damageOrbitCore(broken), true);
  assert.equal(broken.phase, 'over');
  assert.equal(broken.outcome, 'breached');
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

test('a round waits for an open palm held half a second (or a click)', () => {
  const state = createOrbitGameState();
  advance(state, 5);
  assert.equal(state.phase, 'ready');
  advance(state, 0.3, { openPalm: true, present: true });
  advance(state, 0.1);
  assert.equal(state.phase, 'ready', 'a brief open palm must not start the round');
  advance(state, 0.5, { openPalm: true, present: true });
  assert.equal(state.phase, 'countdown');
  const clicked = createOrbitGameState();
  startOrbitGame(clicked);
  assert.equal(clicked.phase, 'countdown');
});

test('the round pauses while nobody is there and resumes with a moment of grace', () => {
  const state = playing();
  advance(state, 2);
  const left = state.timeLeft;
  advance(state, 5, { openPalm: false, present: false });
  assert.equal(state.paused, true);
  assert.ok(left - state.timeLeft <= 1.01, 'the clock kept running while nobody was there');
  assert.equal(collectOrbitShard(state), 0);
  assert.equal(damageOrbitCore(state), false);
  advance(state, 0.1);
  assert.equal(state.paused, false);
  assert.equal(damageOrbitCore(state), false, 'no damage right after coming back');
  advance(state, 1.1);
  assert.equal(damageOrbitCore(state), true);
});

test('gold charges the supernova: start with one, +1 per four gold, at most two', () => {
  const state = playing();
  assert.equal(state.charge, 1);
  assert.equal(useSupernova(state), true);
  assert.equal(useSupernova(state), false);
  for (let i = 0; i < 4; i++) collectOrbitShard(state);
  assert.equal(state.charge, 1);
  for (let i = 0; i < 12; i++) collectOrbitShard(state);
  assert.equal(state.charge, 2);
  assert.equal(useSupernova(state), true);
  assert.equal(state.charge, 1);
});

test('the three waves get harder and swatting obsidian scores', () => {
  const [a, b, c] = [orbitDifficulty(5), orbitDifficulty(20), orbitDifficulty(40)];
  assert.deepEqual([a.wave, b.wave, c.wave], [1, 2, 3]);
  assert.ok(a.voidEvery > b.voidEvery && b.voidEvery > c.voidEvery);
  assert.ok(a.voidSpeed < b.voidSpeed && b.voidSpeed < c.voidSpeed);
  assert.ok(a.maxVoids <= b.maxVoids && b.maxVoids <= c.maxVoids);
  assert.ok(c.warnTime > 0);
  const state = playing();
  assert.equal(deflectOrbitHazard(state), 15);
});

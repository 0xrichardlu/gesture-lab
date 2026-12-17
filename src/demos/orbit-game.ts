/**
 * Stardust Guard rules (pure, tested in scripts/orbit-game.test.mjs).
 *
 * A round waits until you hold up an open palm (or click), counts down, then runs 45 seconds in three
 * waves that get harder. Gold caught with an open hand scores and charges the supernova; obsidian that
 * reaches the core on your chest costs a shield, obsidian you swat out of the frame scores. The round
 * pauses while nobody is in front of the camera.
 */
export type OrbitGamePhase = 'ready' | 'countdown' | 'playing' | 'over';
export type OrbitGameOutcome = 'secured' | 'breached' | null;

export interface OrbitGameState {
  phase: OrbitGamePhase;
  /** Seconds an open palm has been held while ready (starts the round at READY_HOLD) */
  readyHold: number;
  countdown: number;
  timeLeft: number;
  elapsed: number;
  score: number;
  bestScore: number;
  combo: number;
  comboRemaining: number;
  shield: number;
  invulnerableFor: number;
  /** Supernova charges, and gold caught toward the next one */
  charge: number;
  goldToCharge: number;
  paused: boolean;
  absentFor: number;
  outcome: OrbitGameOutcome;
}

export interface OrbitGameInput {
  /** Some hand is held open */
  openPalm: boolean;
  /** Someone is in front of the camera (a body or a hand) */
  present: boolean;
}

export interface OrbitDifficulty {
  wave: 1 | 2 | 3;
  starEvery: number;
  voidEvery: number;
  maxVoids: number;
  voidSpeed: number;
  warnTime: number;
}

export const ROUND_SECONDS = 45;
export const READY_HOLD = 0.5;
export const GOLD_PER_CHARGE = 4;
export const MAX_CHARGE = 2;
const COUNTDOWN_SECONDS = 3;
const MAX_DT = 0.5;
const COMBO_SECONDS = 2.2;
const INVULNERABILITY_SECONDS = 1.2;
const RESUME_GRACE = 1;
const ABSENT_PAUSE = 1;
const MAX_COMBO = 5;

const WAVES: OrbitDifficulty[] = [
  { wave: 1, starEvery: 1.3, voidEvery: 3.2, maxVoids: 2, voidSpeed: 0.12, warnTime: 0.8 },
  { wave: 2, starEvery: 1.1, voidEvery: 2.2, maxVoids: 3, voidSpeed: 0.17, warnTime: 0.8 },
  { wave: 3, starEvery: 0.9, voidEvery: 1.5, maxVoids: 4, voidSpeed: 0.22, warnTime: 0.8 },
];

export function orbitDifficulty(elapsed: number): OrbitDifficulty {
  const e = Number.isFinite(elapsed) ? elapsed : 0;
  return WAVES[e < 15 ? 0 : e < 30 ? 1 : 2];
}

export function createOrbitGameState(bestScore = 0): OrbitGameState {
  return {
    phase: 'ready',
    readyHold: 0,
    countdown: COUNTDOWN_SECONDS,
    timeLeft: ROUND_SECONDS,
    elapsed: 0,
    score: 0,
    bestScore: Number.isFinite(bestScore) ? Math.max(0, Math.floor(bestScore)) : 0,
    combo: 0,
    comboRemaining: 0,
    shield: 3,
    invulnerableFor: 0,
    charge: 1,
    goldToCharge: 0,
    paused: false,
    absentFor: 0,
    outcome: null,
  };
}

/** Start now (a click): from ready, or a fresh round after one is over */
export function startOrbitGame(state: OrbitGameState): void {
  if (state.phase === 'over') Object.assign(state, createOrbitGameState(state.bestScore));
  if (state.phase === 'ready') { state.phase = 'countdown'; state.countdown = COUNTDOWN_SECONDS; state.readyHold = 0; }
}

export function advanceOrbitGame(state: OrbitGameState, dt: number, input: OrbitGameInput = { openPalm: false, present: true }): void {
  if (!Number.isFinite(dt) || dt <= 0 || state.phase === 'over') return;
  let step = Math.min(dt, MAX_DT);

  if (state.phase === 'ready') {
    state.readyHold = input.openPalm ? state.readyHold + step : 0;
    if (state.readyHold >= READY_HOLD - 1e-9) startOrbitGame(state);
    return;
  }

  // Nobody there: freeze everything until they come back
  state.absentFor = input.present ? 0 : state.absentFor + step;
  if (state.absentFor >= ABSENT_PAUSE) { state.paused = true; return; }
  if (state.paused) {
    if (!input.present) return;
    state.paused = false;
    state.invulnerableFor = Math.max(state.invulnerableFor, RESUME_GRACE);
  }

  if (state.phase === 'countdown') {
    const countdownStep = Math.min(step, state.countdown);
    state.countdown = Math.max(0, state.countdown - countdownStep);
    step -= countdownStep;
    if (state.countdown <= 1e-6) {
      state.countdown = 0;
      state.phase = 'playing';
    }
  }

  if (state.phase !== 'playing' || step <= 0) return;
  state.elapsed += step;
  state.timeLeft = Math.max(0, ROUND_SECONDS - state.elapsed);
  state.comboRemaining = Math.max(0, state.comboRemaining - step);
  state.invulnerableFor = Math.max(0, state.invulnerableFor - step);
  if (state.comboRemaining <= 0) state.combo = 0;
  if (state.timeLeft <= 0) finishOrbitGame(state, 'secured');
}

const live = (state: OrbitGameState) => state.phase === 'playing' && !state.paused;

/** A gold orb caught: 10 x combo, and progress toward a supernova charge */
export function collectOrbitShard(state: OrbitGameState): number {
  if (!live(state)) return 0;
  state.combo = state.comboRemaining > 0 ? Math.min(MAX_COMBO, state.combo + 1) : 1;
  state.comboRemaining = COMBO_SECONDS;
  const points = 10 * state.combo;
  state.score += points;
  state.bestScore = Math.max(state.bestScore, state.score);
  if (state.charge < MAX_CHARGE) {
    state.goldToCharge++;
    if (state.goldToCharge >= GOLD_PER_CHARGE) { state.charge++; state.goldToCharge = 0; }
  } else state.goldToCharge = 0;
  return points;
}

/** Obsidian swatted out of the frame */
export function deflectOrbitHazard(state: OrbitGameState): number {
  return awardOrbitBonus(state, 15);
}

/** Spend a supernova charge; false if there is none */
export function useSupernova(state: OrbitGameState): boolean {
  if (!live(state) || state.charge <= 0) return false;
  state.charge--;
  return true;
}

export function awardOrbitBonus(state: OrbitGameState, points: number): number {
  if (!live(state) || !Number.isFinite(points) || points <= 0) return 0;
  const awarded = Math.floor(points);
  state.score += awarded;
  state.bestScore = Math.max(state.bestScore, state.score);
  return awarded;
}

export function damageOrbitCore(state: OrbitGameState): boolean {
  if (!live(state) || state.invulnerableFor > 0) return false;
  state.shield = Math.max(0, state.shield - 1);
  state.invulnerableFor = INVULNERABILITY_SECONDS;
  state.combo = 0;
  state.comboRemaining = 0;
  if (state.shield <= 0) finishOrbitGame(state, 'breached');
  return true;
}

export function finishOrbitGame(state: OrbitGameState, outcome: OrbitGameOutcome = 'secured'): void {
  state.phase = 'over';
  state.countdown = 0;
  state.paused = false;
  state.outcome = outcome;
  state.bestScore = Math.max(state.bestScore, state.score);
}

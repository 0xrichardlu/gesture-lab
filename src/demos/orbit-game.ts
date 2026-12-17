export type OrbitGamePhase = 'countdown' | 'playing' | 'over';

export interface OrbitGameState {
  phase: OrbitGamePhase;
  countdown: number;
  timeLeft: number;
  elapsed: number;
  score: number;
  bestScore: number;
  combo: number;
  comboRemaining: number;
  shield: number;
  invulnerableFor: number;
}

const ROUND_SECONDS = 45;
const COUNTDOWN_SECONDS = 3;
const MAX_DT = 0.5;
const COMBO_SECONDS = 2.2;
const INVULNERABILITY_SECONDS = 1.2;
const MAX_COMBO = 5;

export function createOrbitGameState(bestScore = 0): OrbitGameState {
  return {
    phase: 'countdown',
    countdown: COUNTDOWN_SECONDS,
    timeLeft: ROUND_SECONDS,
    elapsed: 0,
    score: 0,
    bestScore: Number.isFinite(bestScore) ? Math.max(0, Math.floor(bestScore)) : 0,
    combo: 0,
    comboRemaining: 0,
    shield: 3,
    invulnerableFor: 0,
  };
}

export function advanceOrbitGame(state: OrbitGameState, dt: number): void {
  if (!Number.isFinite(dt) || dt <= 0 || state.phase === 'over') return;
  let step = Math.min(dt, MAX_DT);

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
  if (state.timeLeft <= 0) finishOrbitGame(state);
}

export function collectOrbitShard(state: OrbitGameState): number {
  if (state.phase !== 'playing') return 0;
  state.combo = state.comboRemaining > 0 ? Math.min(MAX_COMBO, state.combo + 1) : 1;
  state.comboRemaining = COMBO_SECONDS;
  const points = 10 * state.combo;
  state.score += points;
  state.bestScore = Math.max(state.bestScore, state.score);
  return points;
}

export function awardOrbitBonus(state: OrbitGameState, points: number): number {
  if (state.phase !== 'playing' || !Number.isFinite(points) || points <= 0) return 0;
  const awarded = Math.floor(points);
  state.score += awarded;
  state.bestScore = Math.max(state.bestScore, state.score);
  return awarded;
}

export function damageOrbitCore(state: OrbitGameState): boolean {
  if (state.phase !== 'playing' || state.invulnerableFor > 0) return false;
  state.shield = Math.max(0, state.shield - 1);
  state.invulnerableFor = INVULNERABILITY_SECONDS;
  state.combo = 0;
  state.comboRemaining = 0;
  if (state.shield <= 0) finishOrbitGame(state);
  return true;
}

export function finishOrbitGame(state: OrbitGameState): void {
  state.phase = 'over';
  state.countdown = 0;
  state.bestScore = Math.max(state.bestScore, state.score);
}

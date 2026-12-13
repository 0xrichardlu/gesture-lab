export interface OrbitParticles {
  x: Float32Array;
  y: Float32Array;
  vx: Float32Array;
  vy: Float32Array;
  phase: Float32Array;
}

export interface GravityWell {
  x: number;
  y: number;
  strength: number;
}

export function gravityStrengthForGesture(gesture: string): number {
  if (gesture === 'open') return 1.8;
  if (gesture === 'fist') return -1.8;
  return 0;
}

export function fadeWellStrength(strength: number, elapsed: number): number {
  if (!Number.isFinite(strength) || !Number.isFinite(elapsed)) return 0;
  const t = clamp(elapsed / 0.35, 0, 1);
  if (t >= 1) return 0;
  const smooth = t * t * (3 - 2 * t);
  return strength * (1 - smooth);
}

const MAX_DT = 0.05;
const MAX_SPEED = 2.8;
const MAX_WELL_STRENGTH = 2.5;
const CLAP_DISTANCE = 0.14;
const CLAP_SPEED = 0.9;
const CLAP_COOLDOWN = 1.2;

const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));

export function stepOrbit(particles: OrbitParticles, wells: readonly GravityWell[], dt: number): void {
  if (!Number.isFinite(dt) || dt <= 0) return;
  const step = Math.min(dt, MAX_DT);
  const n = Math.min(particles.x.length, particles.y.length, particles.vx.length, particles.vy.length, particles.phase.length);
  const damping = Math.exp(-0.42 * step);

  for (let i = 0; i < n; i++) {
    let x = particles.x[i], y = particles.y[i];
    let vx = particles.vx[i], vy = particles.vy[i];
    if (!Number.isFinite(x)) x = 0;
    if (!Number.isFinite(y)) y = 0;
    if (!Number.isFinite(vx)) vx = 0;
    if (!Number.isFinite(vy)) vy = 0;

    let ax = 0, ay = 0;
    if (wells.length === 0) {
      // Soft central pull plus a tangential drift keeps the empty scene in slow orbit.
      ax += -x * 0.16 - y * 0.13;
      ay += -y * 0.16 + x * 0.13;
    }

    for (const well of wells) {
      if (!Number.isFinite(well.x) || !Number.isFinite(well.y) || !Number.isFinite(well.strength)) continue;
      const dx = well.x - x, dy = well.y - y;
      const softenedD2 = dx * dx + dy * dy + 0.012;
      const d = Math.sqrt(softenedD2);
      const strength = clamp(well.strength, -MAX_WELL_STRENGTH, MAX_WELL_STRENGTH);
      const pull = strength * Math.exp(-softenedD2 / 2.5) / d;
      ax += dx * pull;
      ay += dy * pull;
    }

    vx = (vx + ax * step) * damping;
    vy = (vy + ay * step) * damping;
    const speed = Math.hypot(vx, vy);
    if (speed > MAX_SPEED) { vx *= MAX_SPEED / speed; vy *= MAX_SPEED / speed; }
    x += vx * step;
    y += vy * step;

    particles.x[i] = x;
    particles.y[i] = y;
    particles.vx[i] = vx;
    particles.vy[i] = vy;
    if (!Number.isFinite(particles.phase[i])) particles.phase[i] = 0;
  }
}

export function burstOrbit(particles: OrbitParticles, x: number, y: number, impulse: number): void {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(impulse) || impulse <= 0) return;
  const n = Math.min(particles.x.length, particles.y.length, particles.vx.length, particles.vy.length, particles.phase.length);
  const kick = Math.min(impulse, MAX_SPEED);
  for (let i = 0; i < n; i++) {
    let px = particles.x[i], py = particles.y[i];
    let vx = particles.vx[i], vy = particles.vy[i];
    if (!Number.isFinite(px)) px = 0;
    if (!Number.isFinite(py)) py = 0;
    if (!Number.isFinite(vx)) vx = 0;
    if (!Number.isFinite(vy)) vy = 0;
    const dx = px - x, dy = py - y, d = Math.hypot(dx, dy);
    const phase = Number.isFinite(particles.phase[i]) ? particles.phase[i] : i * 2.399963;
    const nx = d > 1e-5 ? dx / d : Math.cos(phase);
    const ny = d > 1e-5 ? dy / d : Math.sin(phase);
    vx += nx * kick;
    vy += ny * kick;
    const speed = Math.hypot(vx, vy);
    if (speed > MAX_SPEED) { vx *= MAX_SPEED / speed; vy *= MAX_SPEED / speed; }
    particles.x[i] = px;
    particles.y[i] = py;
    particles.vx[i] = vx;
    particles.vy[i] = vy;
    particles.phase[i] = phase;
  }
}

export class ClapDetector {
  private previous: { distance: number; time: number } | null = null;
  private cooldownUntil = -Infinity;

  update(distance: number, time: number): boolean {
    if (!Number.isFinite(distance) || distance < 0 || !Number.isFinite(time)) {
      this.previous = null;
      return false;
    }
    const previous = this.previous;
    this.previous = { distance, time };
    if (!previous) return false;
    const dt = time - previous.time;
    if (!(dt > 0) || dt > 0.25) return false;
    const closingSpeed = (previous.distance - distance) / dt;
    const crossed = previous.distance > CLAP_DISTANCE && distance <= CLAP_DISTANCE;
    return crossed && closingSpeed > CLAP_SPEED ? this.trigger(time) : false;
  }

  trigger(time: number): boolean {
    if (!Number.isFinite(time) || time < this.cooldownUntil) return false;
    this.cooldownUntil = time + CLAP_COOLDOWN;
    this.previous = null;
    return true;
  }
}

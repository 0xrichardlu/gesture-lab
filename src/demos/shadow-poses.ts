import type { Hand } from '../core/gestures';
import type { Kind } from './critters';

export interface ShadowPoseMatch {
  kind: Kind;
  key: string;
  hands: Hand[];
  /** Dog jaw opening, normalized to 0..1. Other poses return 0. */
  value: number;
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const d = (a: { x: number; y: number }, b: { x: number; y: number }, aspect: number) =>
  Math.hypot((a.x - b.x) * aspect, a.y - b.y);

function axis(h: Hand, aspect: number) {
  return { x: (h.lm[9].x - h.lm[0].x) * aspect, y: h.lm[9].y - h.lm[0].y };
}

function sideways(h: Hand, aspect: number) {
  const a = axis(h, aspect);
  return Math.abs(a.x) > Math.abs(a.y) * 1.2;
}

function facesSameWay(a: Hand, b: Hand, aspect: number) {
  return axis(a, aspect).x * axis(b, aspect).x > 0;
}

function birdPair(hands: Hand[], aspect: number): [Hand, Hand] | null {
  for (let i = 0; i < hands.length; i++) for (let j = i + 1; j < hands.length; j++) {
    const a = hands[i], b = hands[j];
    const scale = (a.scale + b.scale) / 2;
    if (a.gesture === 'open' && b.gesture === 'open' && a.openness > 0.55 && b.openness > 0.55 && d(a.lm[0], b.lm[0], aspect) < 1.4 * scale) {
      return a.palm.x < b.palm.x ? [a, b] : [b, a];
    }
  }
  return null;
}

function dogPair(hands: Hand[], aspect: number): { upper: Hand; lower: Hand; jaw: number } | null {
  for (let i = 0; i < hands.length; i++) for (let j = i + 1; j < hands.length; j++) {
    const a = hands[i], b = hands[j];
    const upper = a.gesture === 'victory' ? a : b.gesture === 'victory' ? b : null;
    const lower = a.gesture === 'fist' ? a : b.gesture === 'fist' ? b : null;
    if (!upper || !lower || !sideways(upper, aspect) || !sideways(lower, aspect) || !facesSameWay(upper, lower, aspect)) continue;

    const scale = (upper.scale + lower.scale) / 2;
    const gap = lower.palm.y - upper.palm.y;
    const alignment = Math.abs((lower.palm.x - upper.palm.x) * aspect);
    const ratio = gap / scale;
    if (ratio < 0.15 || ratio > 1.3 || alignment > 1.4 * scale) continue;
    return { upper, lower, jaw: clamp01((ratio - 0.25) / 0.75) };
  }
  return null;
}

/** Local Shadow vocabulary; the app-wide GestureName set stays unchanged. */
export function recognizeShadowPoses(hands: Hand[], aspect: number): ShadowPoseMatch[] {
  const bird = birdPair(hands, aspect);
  if (bird) return [{ kind: 'bird', key: 'bird', hands: bird, value: 0 }];

  const dog = dogPair(hands, aspect);
  if (dog) return [{ kind: 'dog', key: 'dog', hands: [dog.upper, dog.lower], value: dog.jaw }];

  return hands.flatMap((h) => {
    const a = axis(h, aspect);
    const upright = a.y < -Math.abs(a.x) * 1.2;
    return h.gesture === 'victory' && upright
      ? [{ kind: 'rabbit' as const, key: `rabbit:${h.id}`, hands: [h], value: 0 }]
      : [];
  });
}

import { HAND_CONNECTIONS, GESTURE_LABEL, type Hand } from './gestures';

/** Debug overlay: draws landmarks and the gesture name on the HUD canvas. */
export function drawDebug(ctx: CanvasRenderingContext2D, hands: Hand[], w: number, h: number) {
  ctx.save();
  ctx.lineWidth = 2;
  ctx.font = '12px Consolas, monospace';
  for (const hand of hands) {
    ctx.strokeStyle = '#0f8';
    ctx.beginPath();
    for (const [a, b] of HAND_CONNECTIONS) {
      ctx.moveTo(hand.lm[a].x * w, hand.lm[a].y * h);
      ctx.lineTo(hand.lm[b].x * w, hand.lm[b].y * h);
    }
    ctx.stroke();
    ctx.fillStyle = '#ff0';
    hand.lm.forEach((p, i) => {
      ctx.beginPath();
      ctx.arc(p.x * w, p.y * h, i % 4 === 0 && i ? 4 : 2.5, 0, Math.PI * 2);
      ctx.fill();
    });
    const wr = hand.lm[0];
    ctx.fillStyle = '#fff';
    ctx.fillText(
      `${hand.id} ${GESTURE_LABEL[hand.gesture]} open=${hand.openness.toFixed(2)} [${hand.fingers.map(Number).join('')}]`,
      wr.x * w - 60, wr.y * h + 22,
    );
  }
  ctx.restore();
}

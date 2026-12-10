import { BRAND } from '../types';

export interface DuckOpts {
  /** 0..1: how squeezed the duck looks (wider and flatter). */
  squash?: number;
  /** Pulsing glow ring, used for "this is the target" cues. */
  highlight?: boolean;
  /** 1 -> 0 after being hit: wobble and squint. */
  hit?: number;
}

/** Original little rubber duck, drawn centred on (x, y). size = body width in px. */
export function drawDuck(
  ctx: CanvasRenderingContext2D, x: number, y: number, size: number, opts: DuckOpts = {},
): void {
  const squash = opts.squash ?? 0;
  const hit = opts.hit ?? 0;
  const r = size / 2;
  const sx = 1 + squash * 0.25;
  const sy = 1 - squash * 0.3;

  ctx.save();
  ctx.translate(x, y + r * 0.8 * (1 - sy));
  ctx.scale(sx, sy);
  if (hit > 0) ctx.rotate(Math.sin(hit * 20) * 0.28 * hit);

  if (opts.highlight) {
    const pulse = 0.5 + 0.5 * Math.sin(performance.now() / 120);
    ctx.fillStyle = `rgba(255,210,63,${0.12 + 0.1 * pulse})`;
    ctx.beginPath(); ctx.arc(0, 0, r * (1.55 + 0.15 * pulse), 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = `rgba(255,210,63,${0.6 + 0.3 * pulse})`;
    ctx.lineWidth = Math.max(2, size * 0.06);
    ctx.stroke();
  }

  ctx.lineJoin = 'round';
  ctx.lineWidth = Math.max(1.5, size * 0.045);
  ctx.strokeStyle = 'rgba(11,26,58,0.55)';

  // Tail tuft
  ctx.fillStyle = BRAND.duck;
  ctx.beginPath();
  ctx.moveTo(-r * 0.75, r * 0.05);
  ctx.lineTo(-r * 1.25, -r * 0.3);
  ctx.lineTo(-r * 0.8, r * 0.4);
  ctx.closePath(); ctx.fill(); ctx.stroke();

  // Body
  ctx.beginPath(); ctx.ellipse(0, r * 0.15, r * 0.98, r * 0.78, 0, 0, Math.PI * 2);
  ctx.fill(); ctx.stroke();

  // Wing
  ctx.fillStyle = '#f2b705';
  ctx.beginPath(); ctx.ellipse(-r * 0.1, r * 0.25, r * 0.5, r * 0.3, -0.3, 0, Math.PI * 2);
  ctx.fill();

  // Head
  ctx.fillStyle = BRAND.duck;
  ctx.beginPath(); ctx.arc(r * 0.35, -r * 0.55, r * 0.52, 0, Math.PI * 2);
  ctx.fill(); ctx.stroke();

  // Beak
  ctx.fillStyle = BRAND.beak;
  ctx.beginPath(); ctx.ellipse(r * 0.95, -r * 0.45, r * 0.4, r * 0.2, 0.08, 0, Math.PI * 2);
  ctx.fill(); ctx.stroke();

  // Eye: dot, or a happy squint right after a hit
  ctx.fillStyle = '#16213a';
  ctx.strokeStyle = '#16213a';
  if (hit > 0.25) {
    ctx.lineWidth = Math.max(1.5, size * 0.05);
    ctx.beginPath();
    ctx.moveTo(r * 0.4, -r * 0.7); ctx.lineTo(r * 0.55, -r * 0.62); ctx.lineTo(r * 0.4, -r * 0.54);
    ctx.stroke();
  } else {
    ctx.beginPath(); ctx.arc(r * 0.5, -r * 0.62, r * 0.1, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.beginPath(); ctx.arc(r * 0.53, -r * 0.65, r * 0.035, 0, Math.PI * 2); ctx.fill();
  }
  ctx.restore();
}

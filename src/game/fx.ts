import { BRAND } from '../types';

const DEG = Math.PI / 180;
const MAX_PARTICLES = 160;
const MAX_TEXTS = 8;
const CONFETTI = ['#9ad1ff', '#9be7b0', '#ffb98a', '#ffd23f', '#f4f1e8'];

function easeOutBack(t: number): number {
  const c1 = 1.9, c3 = c1 + 1, u = t - 1;
  return 1 + c3 * u * u * u + c1 * u * u;
}

/** Chunky outlined text, centred on (x, y). Reused by scene banners. */
export function drawOutlinedText(
  ctx: CanvasRenderingContext2D, text: string, x: number, y: number, size: number,
  fill: string, outline = '#101a33',
): void {
  ctx.font = `800 ${size}px ${BRAND.font}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.lineWidth = size * 0.2;
  ctx.strokeStyle = outline;
  ctx.strokeText(text, x, y);
  ctx.fillStyle = fill;
  ctx.fillText(text, x, y);
}

interface Particle {
  on: boolean; x: number; y: number; vx: number; vy: number;
  rot: number; vr: number; age: number; life: number;
  feather: boolean; color: string; size: number;
}
interface PopText {
  on: boolean; text: string; x: number; y: number; rot: number;
  age: number; life: number; size: number; color: string; big: boolean;
}

/** Quack text, particles, muzzle flash and screen shake. Pools only: no per-frame allocation. */
export class Fx {
  reducedMotion = false;
  shakeX = 0;
  shakeY = 0;
  private w = 1;
  private h = 1;
  private shakeMag = 0;
  private flashT = 0;
  private flashX = 0;
  private flashY = 0;
  private flashA = 0;
  private parts: Particle[] = [];
  private texts: PopText[] = [];

  constructor() {
    for (let i = 0; i < MAX_PARTICLES; i++) {
      this.parts.push({ on: false, x: 0, y: 0, vx: 0, vy: 0, rot: 0, vr: 0, age: 0, life: 1, feather: true, color: '', size: 6 });
    }
    for (let i = 0; i < MAX_TEXTS; i++) {
      this.texts.push({ on: false, text: '', x: 0, y: 0, rot: 0, age: 0, life: 1, size: 40, color: '', big: false });
    }
  }

  setSize(w: number, h: number): void { this.w = w; this.h = h; }

  shake(mag: number): void {
    if (this.reducedMotion) return;
    this.shakeMag = Math.max(this.shakeMag, mag);
  }

  flash(x: number, y: number, angle: number): void {
    this.flashT = 0.09; this.flashX = x; this.flashY = y; this.flashA = angle;
  }

  /** Big yellow "QUACK!" near a duck. */
  quack(x: number, y: number): void {
    const size = Math.max(40, Math.min(92, this.w * 0.09));
    this.pop('QUACK!', x, y, size, BRAND.duck, 0.9, true);
  }

  /** Smaller floating label, e.g. "+82  240ms". */
  popText(text: string, x: number, y: number, color: string = BRAND.ink, size = 30): void {
    this.pop(text, x, y, size, color, 1.1, false);
  }

  private pop(text: string, x: number, y: number, size: number, color: string, life: number, big: boolean): void {
    let t = this.texts[0];
    for (const c of this.texts) {
      if (!c.on) { t = c; break; }
      if (c.age > t.age) t = c;
    }
    t.on = true; t.text = text; t.x = x; t.y = y; t.age = 0; t.life = life;
    t.size = size; t.color = color; t.big = big;
    t.rot = big && !this.reducedMotion ? (Math.random() * 16 - 8) * DEG : 0;
  }

  /** Feathers and confetti flying out of (x, y). */
  burst(x: number, y: number, count: number): void {
    const n = this.reducedMotion ? Math.ceil(count / 3) : count;
    for (let i = 0; i < n; i++) {
      const p = this.free();
      if (!p) return;
      const a = Math.random() * Math.PI * 2;
      const sp = 120 + Math.random() * 280;
      p.on = true; p.x = x; p.y = y;
      p.vx = Math.cos(a) * sp; p.vy = Math.sin(a) * sp - 120;
      p.rot = Math.random() * 6.28; p.vr = (Math.random() - 0.5) * 12;
      p.age = 0; p.life = 0.8 + Math.random() * 0.7;
      p.feather = Math.random() < 0.6;
      p.color = p.feather ? (Math.random() < 0.7 ? BRAND.duck : BRAND.ink) : CONFETTI[(Math.random() * CONFETTI.length) | 0];
      p.size = 5 + Math.random() * 6;
    }
  }

  private free(): Particle | null {
    for (const p of this.parts) if (!p.on) return p;
    return null;
  }

  update(dt: number): void {
    this.shakeMag *= Math.exp(-dt * 11);
    if (this.shakeMag < 0.2) { this.shakeMag = 0; this.shakeX = 0; this.shakeY = 0; }
    else {
      this.shakeX = (Math.random() * 2 - 1) * this.shakeMag;
      this.shakeY = (Math.random() * 2 - 1) * this.shakeMag;
    }
    if (this.flashT > 0) this.flashT -= dt;
    const drag = Math.exp(-dt * 1.8);
    for (const p of this.parts) {
      if (!p.on) continue;
      p.age += dt;
      if (p.age >= p.life) { p.on = false; continue; }
      p.vx *= drag; p.vy = p.vy * drag + 520 * dt;
      p.x += p.vx * dt; p.y += p.vy * dt; p.rot += p.vr * dt;
    }
    for (const t of this.texts) {
      if (!t.on) continue;
      t.age += dt;
      if (t.age >= t.life) t.on = false;
    }
  }

  drawParticles(ctx: CanvasRenderingContext2D): void {
    for (const p of this.parts) {
      if (!p.on) continue;
      const k = p.age / p.life;
      ctx.globalAlpha = k < 0.6 ? 1 : 1 - (k - 0.6) / 0.4;
      ctx.fillStyle = p.color;
      ctx.save();
      ctx.translate(p.x, p.y); ctx.rotate(p.rot);
      if (p.feather) {
        ctx.beginPath(); ctx.ellipse(0, 0, p.size, p.size * 0.38, 0, 0, Math.PI * 2); ctx.fill();
      } else {
        ctx.fillRect(-p.size * 0.5, -p.size * 0.3, p.size, p.size * 0.6);
      }
      ctx.restore();
    }
    ctx.globalAlpha = 1;
  }

  drawFlash(ctx: CanvasRenderingContext2D): void {
    if (this.flashT <= 0) return;
    const k = this.flashT / 0.09;
    const len = 46 * (0.6 + 0.4 * k);
    ctx.save();
    ctx.translate(this.flashX, this.flashY);
    ctx.rotate(this.flashA);
    ctx.globalAlpha = Math.min(1, k * 1.4);
    // 8-point star, long along the barrel
    ctx.fillStyle = '#fff3b0';
    ctx.beginPath();
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      const l = i % 2 === 0 ? len * (i % 4 === 0 ? 1 : 0.55) : len * 0.22;
      const px = Math.cos(a) * l, py = Math.sin(a) * l * 0.7;
      if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    }
    ctx.closePath(); ctx.fill();
    ctx.fillStyle = BRAND.beak;
    ctx.beginPath(); ctx.arc(0, 0, len * 0.22, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }

  drawTexts(ctx: CanvasRenderingContext2D): void {
    for (const t of this.texts) {
      if (!t.on) continue;
      const age = t.age;
      const popDur = 0.2;
      const s = age < popDur
        ? (this.reducedMotion ? age / popDur : easeOutBack(age / popDur))
        : 1;
      const fadeStart = t.life * 0.6;
      const alpha = age < fadeStart ? 1 : Math.max(0, 1 - (age - fadeStart) / (t.life - fadeStart));
      const rise = this.reducedMotion ? 0 : age * 22;
      ctx.font = `800 ${t.size}px ${BRAND.font}`;
      const half = ctx.measureText(t.text).width * 0.5 * Math.max(s, 0.1) + 10;
      const x = Math.max(half, Math.min(this.w - half, t.x));
      const y = Math.max(t.size * 0.7, Math.min(this.h - t.size, t.y - rise));
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.translate(x, y); ctx.rotate(t.rot); ctx.scale(s, s);
      drawOutlinedText(ctx, t.text, 0, 0, t.size, t.color);
      ctx.restore();
    }
  }
}

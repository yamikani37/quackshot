import { BRAND, Emitter, debugStats, type DuckTrigger, type GameModeId } from '../types';
import { Bystanders } from './bystanders';
import { drawDuck } from './duck';
import { Fx, drawOutlinedText } from './fx';
import { Hunter } from './hunter';
import { createMode, type GameMode, type ModeHost, type StageTarget } from './modes';

/** Sound hooks injected by the app so the game stays decoupled from sfx.ts. */
export interface SfxHooks { shot(): void; quack(): void; cheer(): void; tick(n: number): void; wrong(): void }

const MAX_DUCKS = 16;
const N_STARS = 70;

/** Per-duck visual state, indexed by id & 15. */
interface DuckVis { x: number; y: number; shown: boolean; squash: number; hit: number; pend: number; wob: number }

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export class Scene {
  readonly onScore = new Emitter<number>();
  reducedMotion: boolean;

  private ctx: CanvasRenderingContext2D;
  private w = 1;
  private h = 1;
  private dpr = 1;
  private raf = 0;
  private running = false;
  private last = 0;
  private time = 0;
  private fpsFrames = 0;
  private fpsT = 0;

  private hunter = new Hunter();
  private by = new Bystanders();
  private fx = new Fx();

  private targets: StageTarget[] = [];
  private pool: StageTarget[] = [];
  private vis: DuckVis[] = [];
  private duckSize = 40;
  private hlId = -1;

  private score = 0;
  private streak = 0;
  private lastShotMs = 0;
  private mode: GameMode;
  private modeId: GameModeId = 'free';

  private banText = '';
  private banSub = '';
  private banAge = 99;

  private stars = new Float32Array(N_STARS * 4);   // x, y, radius, phase
  private bg: CanvasGradient | null = null;
  private vignette: CanvasGradient | null = null;
  private ro: ResizeObserver;

  private host: ModeHost;

  constructor(private canvas: HTMLCanvasElement, private sfx: SfxHooks) {
    this.ctx = canvas.getContext('2d')!;
    this.reducedMotion = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    for (let i = 0; i < MAX_DUCKS; i++) {
      this.pool.push({ id: 0, nx: 0, ny: 0, tx: 0, ty: 0 });
      this.vis.push({ x: 0, y: 0, shown: false, squash: 0, hit: 0, pend: 0, wob: 0 });
    }
    for (let i = 0; i < N_STARS; i++) {
      this.stars[i * 4] = Math.random(); this.stars[i * 4 + 1] = Math.random() * 0.85;
      this.stars[i * 4 + 2] = 0.6 + Math.random() * 1.2; this.stars[i * 4 + 3] = Math.random() * 6.28;
    }

    this.host = {
      targets: this.targets,
      sfx,
      shoot: (id) => this.shoot(id),
      shrug: () => this.hunter.shrug(),
      highlight: (id) => { this.hlId = id; },
      setScore: (n) => this.setScore(n),
      popText: (text, id, color) => {
        const v = this.vis[id & 15];
        this.fx.popText(text, v.x, v.y + this.duckSize * 1.1, color, clamp(this.w * 0.05, 22, 36));
      },
      banner: (text, sub = '') => { this.banText = text; this.banSub = sub; this.banAge = 0; },
      clearBanner: () => { this.banText = ''; this.banSub = ''; },
      wobble: () => { for (const v of this.vis) v.wob = 1; },
    };
    this.mode = createMode('free', this.host);
    this.mode.enter();

    this.hunter.onFire = (id, tx, ty) => this.onFire(id, tx, ty);

    this.resize();
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(canvas);
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.last = performance.now();
    this.raf = requestAnimationFrame(this.frame);
  }

  stop(): void {
    this.running = false;
    cancelAnimationFrame(this.raf);
  }

  /** x,y are normalised camera coords of each duck (un-mirrored). */
  setTargets(list: { id: number; x: number; y: number }[]): void {
    const prev = this.targets.map((t) => t.id).join(',');
    const seen = new Set<number>();
    this.targets.length = 0;
    for (const d of list) {
      if (this.targets.length >= MAX_DUCKS) break;
      const t = this.pool[this.targets.length];
      t.id = d.id; t.nx = clamp(d.x, 0, 1); t.ny = clamp(d.y, 0, 1);
      this.mapTarget(t);
      const v = this.vis[d.id & 15];
      if (!v.shown) { v.x = t.tx; v.y = t.ty; v.shown = true; }
      seen.add(d.id & 15);
      this.targets.push(t);
    }
    for (let i = 0; i < MAX_DUCKS; i++) if (!seen.has(i)) this.vis[i].shown = false;
    if (this.targets.map((t) => t.id).join(',') !== prev) this.mode.onTargetsChanged();
  }

  trigger(t: DuckTrigger): void {
    if (!this.targets.some((d) => d.id === t.duckId)) return;
    this.vis[t.duckId & 15].squash = 1;
    this.mode.onTrigger(t.duckId);
  }

  setMode(id: GameModeId): void {
    this.mode.exit();
    this.modeId = id;
    this.hlId = -1; this.banText = ''; this.banSub = '';
    this.setScore(0);
    this.mode = createMode(id, this.host);
    this.mode.enter();
  }

  get currentMode(): GameModeId { return this.modeId; }

  // ---- game actions -------------------------------------------------------

  private setScore(n: number): void {
    if (n === this.score) return;
    this.score = n;
    this.onScore.emit(n);
  }

  private shoot(id: number): boolean {
    const t = this.targets.find((d) => d.id === id);
    if (!t) return false;
    const v = this.vis[id & 15];
    return this.hunter.enqueue(id, v.x, v.y);
  }

  private onFire(id: number, tx: number, ty: number): void {
    this.sfx.shot();
    this.fx.shake(7);
    this.fx.flash(this.hunter.muzzleX, this.hunter.muzzleY, this.hunter.barrelAngle);
    this.vis[id & 15].pend = 0.07;           // the duck reacts a beat after the bang
    const now = performance.now();
    this.streak = now - this.lastShotMs < 3000 ? this.streak + 1 : 1;
    this.lastShotMs = now;
    const cheer = this.streak % 3 === 0;
    this.by.onShot(tx, ty, cheer);
    if (cheer) this.sfx.cheer();
  }

  private onHit(id: number): void {
    const v = this.vis[id & 15];
    v.hit = 1; v.squash = 0.6;
    this.sfx.quack();
    this.fx.quack(v.x, v.y + this.duckSize * 1.2);
    this.fx.burst(v.x, v.y, 14);
    this.fx.shake(4);
  }

  // ---- layout -------------------------------------------------------------

  private mapTarget(t: StageTarget): void {
    const margin = this.w * 0.08;
    t.tx = margin + t.nx * (this.w - margin * 2);
    t.ty = this.h * 0.09 + this.duckSize * 0.5 + t.ny * this.h * 0.26;
  }

  private resize(): void {
    const cw = this.canvas.clientWidth || window.innerWidth;
    const ch = this.canvas.clientHeight || window.innerHeight;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.w = Math.max(1, cw); this.h = Math.max(1, ch);
    this.canvas.width = Math.round(this.w * this.dpr);
    this.canvas.height = Math.round(this.h * this.dpr);
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.fx.setSize(this.w, this.h);

    const s = clamp(Math.min(this.h / 700, this.w / 520), 0.5, 1.3);
    const gy = this.h * 0.9;
    this.hunter.x = this.w * 0.5; this.hunter.groundY = gy; this.hunter.scale = s;
    this.by.layout(this.w, gy, s * 0.8);
    this.duckSize = clamp(Math.min(this.w * 0.8 / Math.max(this.targets.length, 3), this.h * 0.13), 30, 70);
    for (const t of this.targets) this.mapTarget(t);

    const g = this.ctx.createLinearGradient(0, 0, 0, this.h);
    g.addColorStop(0, BRAND.bgTop); g.addColorStop(1, BRAND.bgBottom);
    this.bg = g;
    const r = Math.hypot(this.w, this.h) * 0.6;
    const vg = this.ctx.createRadialGradient(this.w / 2, this.h * 0.55, r * 0.45, this.w / 2, this.h * 0.55, r);
    vg.addColorStop(0, 'rgba(5,10,30,0)'); vg.addColorStop(1, 'rgba(5,10,30,0.55)');
    this.vignette = vg;
  }

  // ---- loop ---------------------------------------------------------------

  private frame = (now: number): void => {
    if (!this.running) return;
    this.raf = requestAnimationFrame(this.frame);
    const dt = Math.min(0.05, Math.max(0, (now - this.last) / 1000));
    this.last = now;
    this.fpsFrames++; this.fpsT += dt;
    if (this.fpsT >= 0.5) { debugStats.renderFps = Math.round(this.fpsFrames / this.fpsT); this.fpsFrames = 0; this.fpsT = 0; }
    this.update(dt);
    this.draw();
  };

  private update(dt: number): void {
    this.time += dt;
    this.fx.reducedMotion = this.reducedMotion;
    const k = 1 - Math.exp(-dt * 14);
    for (const t of this.targets) {
      this.mapTarget(t);
      const v = this.vis[t.id & 15];
      v.x += (t.tx - v.x) * k; v.y += (t.ty - v.y) * k;
      this.hunter.retarget(t.id, v.x, v.y);
    }
    for (const v of this.vis) {
      v.squash *= Math.exp(-dt * 9);
      v.wob = Math.max(0, v.wob - dt * 0.7);
      if (v.hit > 0) v.hit = Math.max(0, v.hit - dt * 1.8);
      if (v.pend > 0) {
        v.pend -= dt;
      }
    }
    for (const t of this.targets) {
      const v = this.vis[t.id & 15];
      if (v.pend < 0 && v.pend > -1) { v.pend = 0; this.onHit(t.id); }
    }
    this.mode.update(dt);
    this.hunter.update(dt);
    this.by.update(dt);
    this.fx.update(dt);
    this.banAge += dt;
  }

  private draw(): void {
    const ctx = this.ctx, w = this.w, h = this.h;
    ctx.fillStyle = this.bg ?? BRAND.bgTop;
    ctx.fillRect(0, 0, w, h);
    this.drawStars(ctx);

    ctx.save();
    ctx.translate(this.fx.shakeX, this.fx.shakeY);
    this.drawGround(ctx);
    this.by.draw(ctx);
    this.hunter.draw(ctx);
    this.drawDucks(ctx);
    this.fx.drawParticles(ctx);
    this.fx.drawFlash(ctx);
    this.fx.drawTexts(ctx);
    this.drawBanner(ctx);
    ctx.restore();

    if (this.vignette) { ctx.fillStyle = this.vignette; ctx.fillRect(0, 0, w, h); }
    if (this.targets.length === 0) this.drawEmpty(ctx);
  }

  private drawStars(ctx: CanvasRenderingContext2D): void {
    ctx.fillStyle = BRAND.ink;
    for (let i = 0; i < N_STARS; i++) {
      const tw = this.reducedMotion ? 0.6 : 0.5 + 0.5 * Math.sin(this.time * 1.5 + this.stars[i * 4 + 3]);
      ctx.globalAlpha = 0.12 + 0.35 * tw;
      ctx.beginPath();
      ctx.arc(this.stars[i * 4] * this.w, this.stars[i * 4 + 1] * this.h, this.stars[i * 4 + 2], 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  private drawGround(ctx: CanvasRenderingContext2D): void {
    const gy = this.hunter.groundY;
    ctx.fillStyle = 'rgba(5,10,30,0.35)';
    ctx.fillRect(-20, gy, this.w + 40, this.h - gy + 20);
    ctx.strokeStyle = BRAND.ink; ctx.lineWidth = 3; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(-20, gy); ctx.lineTo(this.w + 20, gy); ctx.stroke();
  }

  private drawDucks(ctx: CanvasRenderingContext2D): void {
    for (const t of this.targets) {
      const v = this.vis[t.id & 15];
      const hl = t.id === this.hlId;
      const bob = Math.sin(this.time * 2 + t.id) * 3 * (this.reducedMotion ? 0 : 1)
        + (hl && !this.reducedMotion ? -Math.abs(Math.sin(this.time * 8)) * 8 : 0);
      const wob = v.wob > 0 && !this.reducedMotion ? Math.sin(this.time * 30) * 6 * v.wob : 0;
      drawDuck(ctx, v.x + wob, v.y + bob, this.duckSize * (hl ? 1.15 : 1), { squash: v.squash, highlight: hl, hit: v.hit });
    }
  }

  private drawBanner(ctx: CanvasRenderingContext2D): void {
    if (!this.banText) return;
    const a = this.banAge;
    const pop = a < 0.22 ? (this.reducedMotion ? a / 0.22 : 1 + 1.9 * Math.pow(a / 0.22 - 1, 3) + 0.9 * Math.pow(a / 0.22 - 1, 2)) : 1;
    let size = clamp(this.h * 0.16, 40, 150);
    ctx.font = `800 ${size}px ${BRAND.font}`;
    const tw = ctx.measureText(this.banText).width;
    if (tw > this.w * 0.85) size *= (this.w * 0.85) / tw;
    const cy = this.h * 0.47;
    ctx.save();
    ctx.translate(this.w / 2, cy); ctx.scale(pop, pop);
    drawOutlinedText(ctx, this.banText, 0, 0, size, BRAND.duck);
    if (this.banSub) drawOutlinedText(ctx, this.banSub, 0, size * 0.75, size * 0.34, BRAND.ink);
    ctx.restore();
  }

  private drawEmpty(ctx: CanvasRenderingContext2D): void {
    const cx = this.w / 2, cy = this.h * 0.3;
    const bob = this.reducedMotion ? 0 : Math.sin(this.time * 2) * 6;
    drawDuck(ctx, cx, cy + bob, clamp(this.h * 0.2, 70, 150), {});
    const size = clamp(this.w * 0.08, 28, 64);
    drawOutlinedText(ctx, 'Calibrate your ducks', cx, cy + clamp(this.h * 0.2, 70, 150) * 0.95, size, BRAND.ink);
  }
}

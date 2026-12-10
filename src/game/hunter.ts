import { BRAND } from '../types';

const IDLE_ANGLE = -1.35;          // rifle held up, resting
const QUEUE_MAX = 3;
const enum Phase { Idle, Aim, Recover }

/** Stick-figure hunter: eased aim, flickering red laser, fire with recoil. */
export class Hunter {
  x = 0;
  groundY = 0;
  scale = 1;
  /** Muzzle position and barrel angle, valid after update(). Scene uses them for the flash. */
  muzzleX = 0;
  muzzleY = 0;
  barrelAngle = IDLE_ANGLE;
  /** Called at the moment the shot goes off. */
  onFire: (id: number, tx: number, ty: number) => void = () => {};

  private angle = IDLE_ANGLE;
  private targetAngle = IDLE_ANGLE;
  private phase: Phase = Phase.Idle;
  private time = 0;
  private aimT = 0;
  private recT = 0;
  private idleT = 99;
  private recoil = 0;
  private shrugT = 0;
  private laserA = 0;
  private shoulderX = 0;
  private shoulderY = 0;
  private curId = 0;
  private curX = 0;
  private curY = 0;
  private qId = [0, 0, 0];
  private qX = [0, 0, 0];
  private qY = [0, 0, 0];
  private qn = 0;

  /** Queue a shot. Returns false when 3 are already waiting. */
  enqueue(id: number, x: number, y: number): boolean {
    if (this.qn >= QUEUE_MAX) return false;
    this.qId[this.qn] = id; this.qX[this.qn] = x; this.qY[this.qn] = y; this.qn++;
    return true;
  }

  /** Little "oh well" gag. */
  shrug(): void { this.shrugT = 1.1; }

  /** Update the position of the target currently being aimed at (ducks drift). */
  retarget(id: number, x: number, y: number): void {
    if (this.phase !== Phase.Idle && this.curId === id) { this.curX = x; this.curY = y; }
  }

  private startNext(): void {
    this.curId = this.qId[0]; this.curX = this.qX[0]; this.curY = this.qY[0];
    for (let i = 1; i < this.qn; i++) { this.qId[i - 1] = this.qId[i]; this.qX[i - 1] = this.qX[i]; this.qY[i - 1] = this.qY[i]; }
    this.qn--;
    this.phase = Phase.Aim; this.aimT = 0;
  }

  private pose(): void {
    const s = this.scale;
    const breathe = Math.sin(this.time * 2.1) * 1.2 * s;
    const sway = Math.sin(this.time * 0.9) * 1.5 * s;
    const kick = -Math.sign(Math.cos(this.angle) || 1) * 0.1 * this.recoil;
    const a = this.angle + kick;
    this.barrelAngle = a;
    const back = this.recoil * 5 * s;
    this.shoulderX = this.x + sway - Math.cos(a) * back;
    this.shoulderY = this.groundY - 105 * s + breathe - Math.sin(a) * back;
    const reach = (14 + 42 - this.recoil * 6) * s;
    this.muzzleX = this.shoulderX + Math.cos(a) * reach;
    this.muzzleY = this.shoulderY + Math.sin(a) * reach;
  }

  update(dt: number): void {
    this.time += dt;
    this.pose();
    this.recoil *= Math.exp(-dt * 12);
    if (this.shrugT > 0) this.shrugT -= dt;

    if (this.phase === Phase.Idle) {
      this.idleT += dt;
      if (this.qn > 0) this.startNext();
      else if (this.idleT > 1.4) this.targetAngle = IDLE_ANGLE;
    }
    if (this.phase === Phase.Aim) {
      this.aimT += dt;
      this.targetAngle = Math.max(-Math.PI + 0.05, Math.min(-0.05,
        Math.atan2(this.curY - this.shoulderY, this.curX - this.shoulderX)));
      const hold = this.qn > 0 ? 0.14 : 0.26;       // rapid pokes: shorter hold
      const settled = Math.abs(this.angle - this.targetAngle) < 0.03;
      if ((this.aimT >= hold && settled) || this.aimT > 0.6) this.fire();
    } else if (this.phase === Phase.Recover) {
      this.recT -= dt;
      if (this.recT <= 0) {
        if (this.qn > 0) this.startNext(); else { this.phase = Phase.Idle; this.idleT = 0; }
      }
    }

    // Critically-damped-style ease: ~95% of the way in 150ms.
    this.angle += (this.targetAngle - this.angle) * (1 - Math.exp(-dt * 20));
    const want = this.phase !== Phase.Idle || this.idleT < 0.9 ? 1 : 0;
    this.laserA += (want - this.laserA) * (1 - Math.exp(-dt * 8));
    this.pose();
  }

  private fire(): void {
    this.recoil = 1;
    this.phase = Phase.Recover;
    this.recT = this.qn > 0 ? 0.1 : 0.22;
    this.pose();
    this.onFire(this.curId, this.curX, this.curY);
  }

  draw(ctx: CanvasRenderingContext2D): void {
    const s = this.scale, gy = this.groundY, x = this.x;
    const sx = this.shoulderX, sy = this.shoulderY;
    const shrug = this.shrugT > 0 && this.phase === Phase.Idle ? Math.min(1, this.shrugT * 3) : 0;
    const headShake = shrug ? Math.sin(this.time * 14) * 3 * s : 0;
    const hipX = x + (sx - x) * 0.3, hipY = gy - 55 * s;

    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.strokeStyle = BRAND.ink; ctx.lineWidth = 3 * s;

    // legs + torso
    ctx.beginPath();
    ctx.moveTo(x - 14 * s, gy); ctx.lineTo(hipX, hipY); ctx.lineTo(x + 14 * s, gy);
    ctx.moveTo(hipX, hipY); ctx.lineTo(sx, sy);
    ctx.stroke();

    // head
    const hx = sx + headShake, hy = sy - 20 * s;
    ctx.fillStyle = BRAND.heads[2];
    ctx.beginPath(); ctx.arc(hx, hy, 14 * s, 0, Math.PI * 2); ctx.fill(); ctx.stroke();

    // rifle
    const a = this.barrelAngle, ca = Math.cos(a), sa = Math.sin(a);
    const gx = sx + ca * 14 * s, gyy = sy + sa * 14 * s;
    ctx.lineWidth = 5 * s;
    ctx.beginPath();
    ctx.moveTo(gx - ca * 20 * s, gyy - sa * 20 * s);
    ctx.lineTo(this.muzzleX, this.muzzleY);
    ctx.stroke();
    ctx.lineWidth = 2 * s; ctx.strokeStyle = '#1c3d7a';
    ctx.beginPath();
    ctx.moveTo(gx - ca * 6 * s, gyy - sa * 6 * s); ctx.lineTo(gx + ca * 34 * s, gyy + sa * 34 * s);
    ctx.stroke();

    // arms: front hand on the barrel, rear hand on the grip (or open for a shrug)
    ctx.strokeStyle = BRAND.ink; ctx.lineWidth = 3 * s;
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.quadraticCurveTo(sx + ca * 15 * s, sy + sa * 15 * s + 9 * s, sx + ca * 32 * s, sy + sa * 32 * s);
    ctx.moveTo(sx, sy);
    if (shrug > 0) {
      ctx.quadraticCurveTo(sx - 20 * s, sy + 14 * s, sx - 26 * s, sy - 4 * s * shrug);
    } else {
      ctx.quadraticCurveTo(sx + ca * 4 * s, sy + 12 * s, sx + ca * 12 * s, sy + sa * 12 * s + 3 * s);
    }
    ctx.stroke();

    this.drawLaser(ctx);
  }

  private drawLaser(ctx: CanvasRenderingContext2D): void {
    if (this.laserA < 0.02) return;
    const flick = 0.75 + 0.2 * Math.sin(this.time * 70) + Math.random() * 0.05;
    const dist = Math.hypot(this.curX - this.muzzleX, this.curY - this.muzzleY);
    const len = Math.max(60, dist);
    const a = this.angle;
    const ex = this.muzzleX + Math.cos(a) * len, ey = this.muzzleY + Math.sin(a) * len;
    ctx.globalAlpha = this.laserA * flick;
    ctx.strokeStyle = BRAND.laser;
    ctx.lineWidth = 5 * this.scale; ctx.globalAlpha *= 0.25;
    ctx.beginPath(); ctx.moveTo(this.muzzleX, this.muzzleY); ctx.lineTo(ex, ey); ctx.stroke();
    ctx.globalAlpha = this.laserA * flick;
    ctx.lineWidth = Math.max(1.2, 1.6 * this.scale);
    ctx.beginPath(); ctx.moveTo(this.muzzleX, this.muzzleY); ctx.lineTo(ex, ey); ctx.stroke();
    ctx.fillStyle = BRAND.laser;
    ctx.beginPath(); ctx.arc(ex, ey, 4 * this.scale, 0, Math.PI * 2); ctx.fill();
    ctx.globalAlpha = 1;
  }
}

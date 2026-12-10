import { BRAND } from '../types';

const enum Pose { Idle, Flinch, Point, Cheer }
const PI = Math.PI;

interface Bystander {
  fx: number;            // x as a fraction of stage width
  head: string;
  x: number;
  pose: Pose;
  poseT: number;         // seconds left in the current reaction
  phase: number;
  armL: number;          // arm angles (0 = right, PI/2 = down), eased
  armR: number;
  lean: number;          // horizontal lean in px at unit scale
  crouch: number;        // 0..1 flinch squash
  pointA: number;        // angle to the duck when pointing
}

/** 2-3 stick onlookers that react to each shot. */
export class Bystanders {
  groundY = 0;
  scale = 1;
  private list: Bystander[] = [];
  private time = 0;

  constructor() {
    const spec: [number, string][] = [[0.12, BRAND.heads[0]], [0.27, BRAND.heads[1]], [0.88, BRAND.heads[0]]];
    for (const [fx, head] of spec) {
      this.list.push({
        fx, head, x: 0, pose: Pose.Idle, poseT: 0, phase: Math.random() * 6,
        armL: PI / 2 + 0.2, armR: PI / 2 - 0.2, lean: 0, crouch: 0, pointA: 0,
      });
    }
  }

  layout(w: number, groundY: number, scale: number): void {
    this.groundY = groundY; this.scale = scale;
    for (const b of this.list) b.x = b.fx * w;
  }

  /** One shot landed at (tx, ty). `cheer` = the player is on a streak: everyone celebrates. */
  onShot(tx: number, ty: number, cheer: boolean): void {
    if (cheer) {
      for (const b of this.list) this.react(b, Pose.Cheer, 1.4, tx, ty);
      return;
    }
    const b = this.list[(Math.random() * this.list.length) | 0];
    const r = Math.random();
    this.react(b, r < 0.45 ? Pose.Point : r < 0.8 ? Pose.Flinch : Pose.Cheer, r < 0.8 ? 0.9 : 0.9, tx, ty);
  }

  private react(b: Bystander, pose: Pose, secs: number, tx: number, ty: number): void {
    b.pose = pose; b.poseT = secs;
    b.pointA = Math.atan2(ty - (this.groundY - 95 * this.scale), tx - b.x);
  }

  update(dt: number): void {
    this.time += dt;
    const k = 1 - Math.exp(-dt * 14);
    for (const b of this.list) {
      if (b.poseT > 0) { b.poseT -= dt; if (b.poseT <= 0) b.pose = Pose.Idle; }
      const sw = Math.sin(this.time * 2 + b.phase) * 0.06;
      let l = PI / 2 + 0.2 + sw, r = PI / 2 - 0.2 - sw, lean = 0, crouch = 0;
      switch (b.pose) {
        case Pose.Flinch:   // duck down, hands up by the face
          l = -PI * 0.7; r = -PI * 0.3; crouch = 1; lean = b.x < 0 ? -3 : 3; break;
        case Pose.Point: {  // one arm points at the duck
          const pointsRight = Math.cos(b.pointA) >= 0;
          if (pointsRight) r = b.pointA; else l = b.pointA;
          break;
        }
        case Pose.Cheer: {
          const w = Math.sin(this.time * 14 + b.phase) * 0.25;
          l = -PI / 2 - 0.5 + w; r = -PI / 2 + 0.5 - w; break;
        }
        default: break;
      }
      b.armL += (l - b.armL) * k; b.armR += (r - b.armR) * k;
      b.lean += (lean - b.lean) * k; b.crouch += (crouch - b.crouch) * k;
    }
  }

  draw(ctx: CanvasRenderingContext2D): void {
    const s = this.scale, gy = this.groundY;
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.strokeStyle = BRAND.ink; ctx.lineWidth = 2.6 * s;
    for (const b of this.list) {
      const bob = b.pose === Pose.Cheer
        ? -Math.abs(Math.sin(this.time * 9 + b.phase)) * 8 * s
        : Math.sin(this.time * 2.4 + b.phase) * 1.4 * s;
      const squat = b.crouch * 12 * s;
      const hipY = gy - 48 * s + squat * 0.5 + Math.min(0, bob);
      const shY = gy - 88 * s + squat + bob;
      const shX = b.x + b.lean * s;
      const hipX = b.x;
      const arm = 26 * s;
      ctx.beginPath();
      ctx.moveTo(b.x - 11 * s, gy); ctx.lineTo(hipX, hipY); ctx.lineTo(b.x + 11 * s, gy);
      ctx.moveTo(hipX, hipY); ctx.lineTo(shX, shY);
      ctx.moveTo(shX, shY); ctx.lineTo(shX + Math.cos(b.armL) * arm, shY + Math.sin(b.armL) * arm);
      ctx.moveTo(shX, shY); ctx.lineTo(shX + Math.cos(b.armR) * arm, shY + Math.sin(b.armR) * arm);
      ctx.stroke();
      ctx.fillStyle = b.head;
      ctx.beginPath(); ctx.arc(shX, shY - 17 * s, 12 * s, 0, PI * 2); ctx.fill(); ctx.stroke();
    }
  }
}

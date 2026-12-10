import { BRAND, type GameModeId } from '../types';
import type { SfxHooks } from './scene';

/** One calibrated duck as the scene sees it (normalised camera pos + stage pos). */
export interface StageTarget { id: number; nx: number; ny: number; tx: number; ty: number }

/** What a mode may ask the scene to do. */
export interface ModeHost {
  readonly targets: ReadonlyArray<StageTarget>;
  readonly sfx: SfxHooks;
  /** Hunter aims and fires at a duck. False if unknown id or queue full. */
  shoot(id: number): boolean;
  shrug(): void;
  /** Glow one duck (-1 = none). */
  highlight(id: number): void;
  setScore(n: number): void;
  /** Floating label under a duck. */
  popText(text: string, id: number, color?: string): void;
  /** Big text above the hunter. */
  banner(text: string, sub?: string): void;
  clearBanner(): void;
  /** Ducks wobble: the "oops" animation. */
  wobble(): void;
}

export interface GameMode {
  enter(): void;
  exit(): void;
  update(dt: number): void;
  onTrigger(duckId: number): void;
  onTargetsChanged(): void;
}

function randomTarget(host: ModeHost, not = -1): number {
  const t = host.targets;
  if (t.length === 0) return -1;
  let id = t[(Math.random() * t.length) | 0].id;
  if (t.length > 1) while (id === not) id = t[(Math.random() * t.length) | 0].id;
  return id;
}

/** Every trigger = aim, fire, QUACK, +1. */
class FreePlay implements GameMode {
  private score = 0;
  constructor(private host: ModeHost) {}
  enter(): void { this.score = 0; this.host.setScore(0); }
  exit(): void {}
  update(): void {}
  onTargetsChanged(): void {}
  onTrigger(id: number): void {
    if (this.host.shoot(id)) this.host.setScore(++this.score);
  }
}

type CdPhase = 'idle' | 'wait' | 'count' | 'go' | 'result';

/** 3-2-1, then one duck glows. Poke it fast. Faster = more points. */
class Countdown implements GameMode {
  private score = 0;
  private phase: CdPhase = 'idle';
  private t = 0;
  private n = 3;
  private target = -1;
  constructor(private host: ModeHost) {}

  enter(): void { this.score = 0; this.host.setScore(0); this.begin(); }
  exit(): void { this.host.highlight(-1); this.host.clearBanner(); }
  onTargetsChanged(): void { this.begin(); }

  private begin(): void {
    this.host.highlight(-1);
    this.t = 0;
    if (this.host.targets.length === 0) { this.phase = 'idle'; this.host.clearBanner(); return; }
    this.phase = 'wait';
    this.host.banner('Get ready', 'Poke the glowing duck');
  }

  update(dt: number): void {
    if (this.phase === 'idle') { if (this.host.targets.length > 0) this.begin(); return; }
    this.t += dt;
    switch (this.phase) {
      case 'wait':
        if (this.t > 1.1) { this.phase = 'count'; this.n = 3; this.t = 0; this.host.banner('3'); this.host.sfx.tick(3); }
        break;
      case 'count':
        if (this.t >= 0.8) {
          this.t = 0; this.n--;
          if (this.n > 0) { this.host.banner(String(this.n)); this.host.sfx.tick(this.n); }
          else this.go();
        }
        break;
      case 'go':
        if (this.t > 4) {               // game time: stops while paused
          this.host.highlight(-1); this.host.shrug();
          this.host.banner('Too slow!');
          this.phase = 'result'; this.t = 0;
        }
        break;
      case 'result':
        if (this.t > 1.5) this.begin();
        break;
    }
  }

  private go(): void {
    this.target = randomTarget(this.host);
    this.host.highlight(this.target);
    this.host.banner('GO!');
    this.t = 0;                       // reaction clock starts at GO
    this.phase = 'go';
  }

  onTrigger(id: number): void {
    if (this.phase !== 'go') return;           // pokes before GO are ignored
    this.host.highlight(-1);
    this.t = 0; this.phase = 'result';
    if (id === this.target) {
      const ms = Math.round(this.t * 1000);
      // 100 pts at <=300ms, losing 1 pt per 20ms, never below 10.
      const pts = Math.max(10, Math.min(100, Math.round(100 - (ms - 300) / 20)));
      this.host.shoot(id);
      this.score += pts;
      this.host.setScore(this.score);
      this.host.popText(`+${pts}  ${ms}ms`, id, BRAND.duck);
      this.host.banner(`${ms} ms`, `+${pts}`);
    } else {
      this.host.sfx.wrong();
      this.host.shrug();
      this.host.popText('Nope!', id, BRAND.laser);
      this.host.banner('Wrong duck!');
    }
  }
}

type SimPhase = 'idle' | 'intro' | 'show' | 'input' | 'success' | 'fail';

/** Watch the ducks flash, then poke the same order. Score = longest sequence. */
class SimonQuacks implements GameMode {
  private seq: number[] = [];
  private best = 0;
  private phase: SimPhase = 'idle';
  private t = 0;
  private step = 0;     // index being shown, or expected input index
  private lit = false;
  constructor(private host: ModeHost) {}

  enter(): void { this.best = 0; this.host.setScore(0); this.restart(); }
  exit(): void { this.host.highlight(-1); this.host.clearBanner(); }
  onTargetsChanged(): void { this.best = 0; this.host.setScore(0); this.restart(); }

  private restart(): void {
    this.host.highlight(-1);
    this.seq.length = 0;
    if (this.host.targets.length === 0) { this.phase = 'idle'; this.host.clearBanner(); return; }
    this.seq.push(randomTarget(this.host));
    this.toIntro();
  }

  private toIntro(): void {
    this.phase = 'intro'; this.t = 0;
    this.host.banner('Watch!', `Round ${this.seq.length}`);
  }

  update(dt: number): void {
    if (this.phase === 'idle') { if (this.host.targets.length > 0) this.restart(); return; }
    this.t += dt;
    switch (this.phase) {
      case 'intro':
        if (this.t > 1.0) { this.phase = 'show'; this.step = 0; this.t = 0; this.lit = false; }
        break;
      case 'show':
        // each step: 0.2s gap, then 0.5s flash
        if (!this.lit && this.t > 0.2) {
          this.lit = true; this.t = 0;
          this.host.highlight(this.seq[this.step]);
          this.host.sfx.tick(this.step + 1);
        } else if (this.lit && this.t > 0.5) {
          this.lit = false; this.t = 0;
          this.host.highlight(-1);
          if (++this.step >= this.seq.length) {
            this.phase = 'input'; this.step = 0;
            this.host.banner('Your turn!', `${this.seq.length} to repeat`);
          }
        }
        break;
      case 'success':
        if (this.t > 0.9) {
          this.seq.push(randomTarget(this.host, this.seq[this.seq.length - 1]));
          this.toIntro();
        }
        break;
      case 'fail':
        if (this.t > 1.6) this.restart();
        break;
      default: break;
    }
  }

  onTrigger(id: number): void {
    if (this.phase !== 'input') return;
    if (id !== this.seq[this.step]) {
      this.phase = 'fail'; this.t = 0;
      this.host.sfx.wrong(); this.host.wobble(); this.host.shrug();
      this.host.popText('Oops!', id, BRAND.laser);
      this.host.banner('Oops!', 'Try again');
      return;
    }
    this.host.shoot(id);
    if (++this.step >= this.seq.length) {
      this.phase = 'success'; this.t = 0;
      if (this.seq.length > this.best) { this.best = this.seq.length; this.host.setScore(this.best); }
      this.host.banner('Nice!');
    }
  }
}

export function createMode(id: GameModeId, host: ModeHost): GameMode {
  switch (id) {
    case 'countdown': return new Countdown(host);
    case 'simon': return new SimonQuacks(host);
    default: return new FreePlay(host);
  }
}

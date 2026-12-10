import { Emitter } from './types';

/** All sounds are synthesised with Web Audio. No audio files. */
let ctx: AudioContext | null = null;
let master: GainNode | null = null;
let noiseBuf: AudioBuffer | null = null;
let _muted = false;
const onPlay = new Emitter<number>();

function ac(): AudioContext | null {
  if (ctx) return ctx;
  const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AC) return null;
  ctx = new AC();
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -14; comp.knee.value = 20; comp.ratio.value = 6;
  comp.attack.value = 0.003; comp.release.value = 0.15;
  master = ctx.createGain();
  master.gain.value = _muted ? 0 : 0.8;
  master.connect(comp); comp.connect(ctx.destination);
  return ctx;
}

function noise(c: AudioContext): AudioBuffer {
  if (!noiseBuf) {
    noiseBuf = c.createBuffer(1, c.sampleRate, c.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  return noiseBuf;
}

/** Returns context if sounds may play now (and announces duration). */
function ready(durMs: number): AudioContext | null {
  const c = ac();
  if (!c || !master || _muted) return null;
  if (c.state === 'suspended') void c.resume();
  onPlay.emit(durMs);
  return c;
}

/** Envelope helper: quick attack, exponential decay. */
function env(g: GainNode, t: number, peak: number, dur: number, attack = 0.005): void {
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(peak, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
}

function tone(c: AudioContext, type: OscillatorType, f0: number, f1: number, t: number, dur: number, peak: number): void {
  const o = c.createOscillator(), g = c.createGain();
  o.type = type;
  o.frequency.setValueAtTime(f0, t);
  o.frequency.exponentialRampToValueAtTime(Math.max(1, f1), t + dur);
  env(g, t, peak, dur);
  o.connect(g); g.connect(master!);
  o.start(t); o.stop(t + dur + 0.02);
}

export const sfx = {
  unlock(): void {
    const c = ac();
    if (c && c.state === 'suspended') void c.resume();
  },
  setMuted(m: boolean): void {
    _muted = m;
    if (master && ctx) master.gain.setTargetAtTime(m ? 0 : 0.8, ctx.currentTime, 0.02);
  },
  get muted(): boolean { return _muted; },

  /** Filtered noise burst + low thump. */
  shot(): void {
    const c = ready(300); if (!c) return;
    const t = c.currentTime;
    const n = c.createBufferSource(); n.buffer = noise(c);
    const f = c.createBiquadFilter(); f.type = 'lowpass';
    f.frequency.setValueAtTime(5000, t); f.frequency.exponentialRampToValueAtTime(300, t + 0.2);
    const g = c.createGain(); env(g, t, 0.9, 0.22, 0.002);
    n.connect(f); f.connect(g); g.connect(master!);
    n.start(t, Math.random() * 0.5, 0.3);
    tone(c, 'sine', 160, 45, t, 0.25, 1);
  },

  /** Cartoony two-syllable quack, a little different every time. */
  quack(): void {
    const c = ready(420); if (!c) return;
    const t0 = c.currentTime;
    const base = 330 * (0.9 + Math.random() * 0.25);
    const syl = (t: number, dur: number, f: number, vowel: number) => {
      const o = c.createOscillator(); o.type = 'sawtooth';
      o.frequency.setValueAtTime(f * 1.25, t);
      o.frequency.exponentialRampToValueAtTime(f * 0.8, t + dur);
      const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 4;
      bp.frequency.setValueAtTime(vowel, t);                  // formant sweep
      bp.frequency.exponentialRampToValueAtTime(vowel * 2.2, t + dur * 0.8);
      const g = c.createGain(); env(g, t, 0.9, dur, 0.01);
      o.connect(bp); bp.connect(g); g.connect(master!);
      o.start(t); o.stop(t + dur + 0.02);
    };
    syl(t0, 0.13, base, 500);
    syl(t0 + 0.17, 0.17, base * 0.92, 450);
  },

  /** Ascending arpeggio + sparkle. */
  cheer(): void {
    const c = ready(800); if (!c) return;
    const t = c.currentTime;
    [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => tone(c, 'triangle', f, f, t + i * 0.07, 0.25, 0.45));
    for (let i = 0; i < 6; i++) {
      const f = 2000 + Math.random() * 3000;
      tone(c, 'sine', f, f * 1.3, t + 0.28 + i * 0.04, 0.12, 0.15);
    }
  },

  /** Countdown beep; n=0 is a higher, longer 'go'. */
  tick(n: number): void {
    const c = ready(n === 0 ? 350 : 150); if (!c) return;
    const t = c.currentTime;
    if (n === 0) tone(c, 'square', 880, 880, t, 0.3, 0.35);
    else tone(c, 'square', 440, 440, t, 0.12, 0.3);
  },

  /** Descending 'bwomp'. */
  wrong(): void {
    const c = ready(400); if (!c) return;
    const t = c.currentTime;
    const o = c.createOscillator(); o.type = 'sawtooth';
    o.frequency.setValueAtTime(220, t); o.frequency.exponentialRampToValueAtTime(70, t + 0.3);
    const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 700;
    const g = c.createGain(); env(g, t, 0.6, 0.34, 0.01);
    o.connect(lp); lp.connect(g); g.connect(master!);
    o.start(t); o.stop(t + 0.4);
  },

  click(): void {
    const c = ready(60); if (!c) return;
    tone(c, 'square', 1200, 600, c.currentTime, 0.04, 0.15);
  },

  onPlay,
};

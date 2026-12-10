/**
 * Squeak detection ("method C"): a short, high-pitched burst from the mic.
 *
 * Maths, per analyser frame (fftSize 2048 => ~21.5 Hz bins at 44.1 kHz):
 *   band  = mean linear power of bins 1..4 kHz
 *   low   = mean linear power of bins 80..800 Hz   (speech fundamentals, thumps, hum)
 *   floor = slow EMA of `band` (the rolling noise floor, only adapted while quiet)
 * A squeak is declared when ALL hold:
 *   - band / floor  >= riseThr           (sharp rise above the noise floor)
 *   - band / low    >= 2                 (1-4 kHz dominates: rejects speech/thumps)
 *   - band is above an absolute minimum  (don't trigger on silence)
 *   - >=2 consecutive hot frames, and the burst ends within ~400 ms
 *     (sustained sounds like music/fans/speech never "end" and are ignored)
 *   - 300 ms refractory since the last squeak
 * The squeak is emitted at the burst's END (or as soon as it is clearly a
 * short burst), with strength from the peak ratio.
 * Sensitivity 0..1 maps riseThr from 12 (low) down to 3 (high).
 */
import { Emitter, debugStats } from '../types';

const BAND_LO = 1000, BAND_HI = 4000;
const LOW_LO = 80, LOW_HI = 800;
const REFRACTORY_MS = 300;
const MAX_BURST_MS = 400;

export class SqueakDetector {
  sensitivity = 0.5;
  readonly onSqueak = new Emitter<{ strength: number; at: number }>();

  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private analyser: AnalyserNode | null = null;
  private src: MediaStreamAudioSourceNode | null = null;
  private timer = 0;
  private mutedUntil = 0;

  private floor = 1e-9;
  private hotFrames = 0;
  private hotStart = 0;
  private peakRatio = 0;
  private lastSqueak = -1e9;

  /** Suppress detection for `ms` (e.g. while the game plays its own SFX). */
  muteFor(ms: number): void {
    this.mutedUntil = Math.max(this.mutedUntil, performance.now() + ms);
    this.hotFrames = 0;
  }

  async start(): Promise<void> {
    if (this.ctx) return;
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
    const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    this.ctx = new AC();
    if (this.ctx.state === 'suspended') await this.ctx.resume();
    this.src = this.ctx.createMediaStreamSource(this.stream);
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 2048;
    this.analyser.smoothingTimeConstant = 0;   // we do our own temporal logic
    this.src.connect(this.analyser);           // not connected to destination: no feedback

    const bins = this.analyser.frequencyBinCount;
    const freq = new Float32Array(new ArrayBuffer(bins * 4));       // dB, reused every poll
    const hz = this.ctx.sampleRate / this.analyser.fftSize;
    const b1 = Math.max(1, Math.round(BAND_LO / hz)), b2 = Math.min(bins - 1, Math.round(BAND_HI / hz));
    const l1 = Math.max(1, Math.round(LOW_LO / hz)), l2 = Math.round(LOW_HI / hz);
    this.floor = 1e-9; this.hotFrames = 0;

    this.timer = window.setInterval(() => this.poll(freq, hz, b1, b2, l1, l2), 1000 / 60 * 2); // ~30 Hz
  }

  private poll(freq: Float32Array<ArrayBuffer>, hz: number, b1: number, b2: number, l1: number, l2: number): void {
    const an = this.analyser; if (!an) return;
    an.getFloatFrequencyData(freq);
    const now = performance.now();

    // dB -> linear power, mean over band; track the loudest bin for the debug Hz.
    let band = 0, low = 0, peakDb = -Infinity, peakBin = 0;
    for (let i = b1; i <= b2; i++) {
      const db = freq[i];
      band += Math.pow(10, db / 10);
      if (db > peakDb) { peakDb = db; peakBin = i; }
    }
    for (let i = l1; i <= l2; i++) low += Math.pow(10, freq[i] / 10);
    band /= (b2 - b1 + 1); low /= (l2 - l1 + 1);

    // Debug meter: map mean band power (-90..-30 dB) to 0..1.
    const bandDb = 10 * Math.log10(band + 1e-12);
    debugStats.micLevel = Math.min(1, Math.max(0, (bandDb + 90) / 60));
    debugStats.micPeakHz = peakBin * hz;

    if (now < this.mutedUntil) { this.hotFrames = 0; return; }

    const riseThr = 12 - 9 * Math.min(1, Math.max(0, this.sensitivity));
    const ratio = band / Math.max(this.floor, 1e-12);
    const abovePower = bandDb > -85;                    // absolute minimum
    const hot = ratio >= riseThr && band / Math.max(low, 1e-12) >= 2 && abovePower;

    if (hot) {
      if (this.hotFrames === 0) { this.hotStart = now; this.peakRatio = 0; }
      this.hotFrames++;
      this.peakRatio = Math.max(this.peakRatio, ratio);
      if (now - this.hotStart > MAX_BURST_MS) this.hotFrames = -1000; // too long: sustained sound, ignore until it stops
      if (this.hotFrames < 0) this.floor += (band - this.floor) * 0.01; // let the floor creep up so a new steady noise level stops being "hot"
    } else {
      if (this.hotFrames >= 2 && now - this.lastSqueak >= REFRACTORY_MS) {
        this.lastSqueak = now;
        const strength = Math.min(1, Math.log(this.peakRatio / riseThr + 1) / Math.log(4));
        this.onSqueak.emit({ strength: Math.max(0.2, strength), at: now });
      }
      this.hotFrames = 0;
      // Adapt the noise floor only while NOT hot: fast down, slow up.
      const a = band < this.floor ? 0.2 : 0.02;
      this.floor += (band - this.floor) * a;
    }
  }

  stop(): void {
    if (this.timer) { clearInterval(this.timer); this.timer = 0; }
    try { this.src?.disconnect(); } catch { /* */ }
    this.stream?.getTracks().forEach(t => t.stop());
    void this.ctx?.close().catch(() => {});
    this.ctx = null; this.stream = null; this.analyser = null; this.src = null;
    debugStats.micLevel = 0; debugStats.micPeakHz = 0;
  }
}

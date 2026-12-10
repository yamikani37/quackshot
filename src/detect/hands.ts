/**
 * Hand touch detection ("method B"): MediaPipe HandLandmarker on the 320x240
 * detection canvas. A touch fires when a fingertip (thumb 4, index 8, middle 12)
 * enters a duck's bounding box padded by 15%.
 *
 * The MediaPipe bundle is dynamically imported so it is split out of the entry
 * chunk and only downloaded when hand mode is switched on. Model + wasm are
 * self-hosted under /mediapipe (see scripts/fetch-mediapipe.mjs).
 */
import { debugStats, type DetectionFrame, type Duck, type DuckTrigger, type NPoint } from '../types';

const TIPS = [4, 8, 12];
const PAD = 0.15;
const MIN_INTERVAL_MS = 1000 / 12;   // ~12 fps
const DEBOUNCE_MS = 400;

// Minimal structural type so we don't need the library types at module load.
interface Landmarker {
  detectForVideo(src: CanvasImageSource, ts: number): { landmarks: { x: number; y: number }[][] };
  close(): void;
}

export class HandTracker {
  private lastRun = -1e9;
  private lastTs = 0;
  private inside = new Map<number, boolean>();   // duckId -> a tip was inside last run
  private lastFire = new Map<number, number>();

  private constructor(private lm: Landmarker) {}

  static async create(): Promise<HandTracker> {
    const vision = await import('@mediapipe/tasks-vision');
    const fileset = await vision.FilesetResolver.forVisionTasks('/mediapipe/wasm');
    const make = (delegate: 'GPU' | 'CPU') => vision.HandLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: '/mediapipe/hand_landmarker.task', delegate },
      runningMode: 'VIDEO',
      numHands: 2,
    });
    let lm;
    try { lm = await make('GPU'); }
    catch (e) { console.warn('[hands] GPU delegate failed, using CPU', e); lm = await make('CPU'); }
    return new HandTracker(lm as unknown as Landmarker);
  }

  /** Returns [] on throttled/skipped calls. `t` is performance.now(). */
  detect(frame: DetectionFrame, ducks: Duck[], t: number): DuckTrigger[] {
    if (t - this.lastRun < MIN_INTERVAL_MS) return [];
    this.lastRun = t;
    // detectForVideo needs strictly increasing timestamps.
    const ts = Math.max(t, this.lastTs + 1);
    this.lastTs = ts;

    let res;
    try { res = this.lm.detectForVideo(frame.canvas as CanvasImageSource, ts); }
    catch (e) { console.warn('[hands] detect failed', e); return []; }

    const hands: NPoint[][] = res.landmarks.map(h => h.map(p => ({ x: p.x, y: p.y })));
    debugStats.hands = hands;

    const tips: NPoint[] = [];
    for (const h of hands) for (const i of TIPS) if (h[i]) tips.push(h[i]);

    const out: DuckTrigger[] = [];
    for (const d of ducks) {
      const px = d.box.w * PAD, py = d.box.h * PAD;
      const x0 = d.box.x - px, x1 = d.box.x + d.box.w + px;
      const y0 = d.box.y - py, y1 = d.box.y + d.box.h + py;
      let hit = false;
      for (const p of tips) if (p.x >= x0 && p.x <= x1 && p.y >= y0 && p.y <= y1) { hit = true; break; }
      const was = this.inside.get(d.id) ?? false;
      this.inside.set(d.id, hit);
      // Fire on entry only: the tip must leave the box before it can fire again.
      if (hit && !was && t - (this.lastFire.get(d.id) ?? -1e9) >= DEBOUNCE_MS) {
        this.lastFire.set(d.id, t);
        out.push({ duckId: d.id, kind: 'touch', at: t, strength: 0.7 });
      }
    }
    return out;
  }

  close(): void {
    try { this.lm.close(); } catch { /* already closed */ }
    debugStats.hands = [];
  }
}

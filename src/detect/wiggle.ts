/**
 * "Wiggle to find": the player shakes ONE object for ~2 s and we pick the
 * colourful thing that moved. Works for any colour, and static background
 * (a yellow painting, an orange wall) can never win because it doesn't move.
 *
 * While collecting, per frame (320x240):
 *   1. luma = (77R + 150G + 29B) >> 8   (fast integer Rec.601 approximation)
 *   2. a pixel "moved" if |luma - previous luma| > MOVE_T
 *   3. heat[pixel]++ for every frame it moved
 *   4. moving pixels that are vivid (s >= 0.3, v >= 0.2) vote into a 36-bin
 *      hue histogram, weighted by saturation, so colourful movers dominate
 *
 * At the end:
 *   5. take the top hue peaks of that histogram as candidate colours
 *   6. find object-shaped blobs of each colour in the LAST frame (findBlobs
 *      already rejects sparse/stringy/huge regions)
 *   7. skip skin-toned blobs (hands move too; skin is a low-saturation orange),
 *      score the rest: movedFrac (share of its box that moved in >= 2 frames)
 *      x vividness x size, and return the best one if it clearly moved.
 */
import { findBlobs, sampleColor } from './color';
import type { Blob, DetectionFrame, HSV, NRect } from '../types';

const MOVE_T = 22;          // luma change (0..255) that counts as motion
const BINS = 36;            // 10° hue bins
const MIN_MOVED_FRAC = 0.2; // a winner must have moved over >= 20% of its box
const FIND_TOL = { h: 18, sMin: 0.25, vMin: 0.2 };

export interface WiggleResult { color: HSV; blob: Blob; score: number }

export class WiggleFinder {
  private prev: Uint8Array | null = null;
  private heat: Uint16Array | null = null;
  private hist = new Float32Array(BINS);
  private last: DetectionFrame | null = null;
  frames = 0;
  /** Share of pixels that moved in the latest frame (0..1): drives the UI meter. */
  motion = 0;

  reset(): void {
    this.prev = null; this.heat = null; this.last = null;
    this.hist.fill(0); this.frames = 0; this.motion = 0;
  }

  add(frame: DetectionFrame): void {
    const n = frame.width * frame.height, d = frame.image.data;
    if (!this.prev || this.prev.length !== n) {
      this.prev = new Uint8Array(n); this.heat = new Uint16Array(n);
      for (let i = 0; i < n; i++) { const j = i * 4; this.prev[i] = (77 * d[j] + 150 * d[j + 1] + 29 * d[j + 2]) >> 8; }
      this.last = frame;
      return;
    }
    const prev = this.prev, heat = this.heat!, hist = this.hist;
    let moved = 0;
    for (let i = 0; i < n; i++) {
      const j = i * 4, r = d[j], g = d[j + 1], b = d[j + 2];
      const l = (77 * r + 150 * g + 29 * b) >> 8;
      const dl = l - prev[i];
      prev[i] = l;
      if (dl < MOVE_T && dl > -MOVE_T) continue;
      heat[i]++; moved++;
      // Inline RGB -> HSV (no allocation per pixel).
      const max = r > g ? (r > b ? r : b) : (g > b ? g : b);
      const min = r < g ? (r < b ? r : b) : (g < b ? g : b);
      const c = max - min;
      if (max < 51 || c < 0.3 * max) continue; // v < 0.2 or s < 0.3: not vivid
      let h: number;
      if (max === r) h = 60 * (((g - b) / c + 6) % 6);
      else if (max === g) h = 60 * ((b - r) / c + 2);
      else h = 60 * ((r - g) / c + 4);
      hist[Math.min(BINS - 1, (h / 10) | 0)] += c / max; // weight by saturation
    }
    this.motion = moved / n;
    this.frames++;
    this.last = frame;
  }

  /** Best moving object, ignoring blobs centred inside `exclude` (ducks already found). */
  result(exclude: NRect[] = []): WiggleResult | null {
    const frame = this.last, heat = this.heat;
    if (!frame || !heat || this.frames < 4) return null;
    const w = frame.width, h = frame.height;

    // Candidate hues: up to 4 histogram peaks, smoothed over neighbouring bins.
    const hist = this.hist, smooth = new Float32Array(BINS);
    for (let i = 0; i < BINS; i++) smooth[i] = hist[(i + BINS - 1) % BINS] * 0.5 + hist[i] + hist[(i + 1) % BINS] * 0.5;
    const peaks: number[] = [];
    const used = new Uint8Array(BINS);
    for (let k = 0; k < 4; k++) {
      let best = -1;
      for (let i = 0; i < BINS; i++) if (!used[i] && (best < 0 || smooth[i] > smooth[best])) best = i;
      if (best < 0 || smooth[best] <= 0) break;
      peaks.push(best);
      for (let o = -1; o <= 1; o++) used[(best + o + BINS) % BINS] = 1; // suppress neighbours
    }

    const inside = (b: Blob) => exclude.some((r) =>
      b.center.x >= r.x && b.center.x <= r.x + r.w && b.center.y >= r.y && b.center.y <= r.y + r.h);

    let winner: WiggleResult | null = null;
    for (const bin of peaks) {
      const target: HSV = { h: bin * 10 + 5, s: 0.6, v: 0.6 };
      for (const blob of findBlobs(frame, target, FIND_TOL)) {
        if (inside(blob)) continue;
        // Share of the blob's box that moved in at least 2 frames.
        const x0 = Math.floor(blob.box.x * w), y0 = Math.floor(blob.box.y * h);
        const x1 = Math.min(w, Math.ceil((blob.box.x + blob.box.w) * w));
        const y1 = Math.min(h, Math.ceil((blob.box.y + blob.box.h) * h));
        let moved = 0, total = 0;
        for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { total++; if (heat[y * w + x] >= 2) moved++; }
        const movedFrac = total ? moved / total : 0;
        if (movedFrac < MIN_MOVED_FRAC) continue;

        const color = sampleColor(frame, blob.center);
        // Skin: orange-ish hue with modest saturation. Hands always move while
        // wiggling, so skin-toned blobs are skipped outright. Vivid oranges
        // (an orange duck, s ~0.85) are far more saturated and still count.
        if ((color.h < 45 || color.h > 345) && color.s < 0.6) continue;
        const score = movedFrac * (0.4 + color.s) * Math.sqrt(blob.area);
        if (!winner || score > winner.score) winner = { color, blob, score };
      }
    }
    return winner;
  }
}

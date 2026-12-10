/**
 * Colour blob detection ("method A" in the brief).
 *
 * Pipeline per frame (320x240 RGBA):
 *   1. HSV threshold  -> binary mask (Uint8Array, reused between calls)
 *   2. 3x3 cross opening (erode then dilate) -> removes speckle noise
 *   3. connected components (iterative 4-neighbour flood fill, explicit stack)
 *   4. drop blobs < 0.15% of the frame, sort by area desc, keep 12
 *
 * Everything on the hot path uses preallocated typed arrays; the only
 * allocations are the small Blob objects returned.
 */
import {
  debugStats,
  type Blob, type Calibration, type DetectionFrame, type Duck, type DuckTrigger,
  type HSV, type NPoint,
} from '../types';

/* ------------------------------------------------------------------ */
/* HSV helpers                                                         */
/* ------------------------------------------------------------------ */

/** Standard RGB (0..255) -> HSV (h 0..360, s 0..1, v 0..1). */
export function rgbToHsv(r: number, g: number, b: number): HSV {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d > 0) {
    if (max === r) h = 60 * (((g - b) / d + 6) % 6);
    else if (max === g) h = 60 * ((b - r) / d + 2);
    else h = 60 * ((r - g) / d + 4);
  }
  return { h, s: max === 0 ? 0 : d / max, v: max / 255 };
}

/** Smallest angular distance between two hues in degrees (wrap-around safe), 0..180. */
function hueDist(a: number, b: number): number {
  let d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

/* ------------------------------------------------------------------ */
/* Reusable scratch buffers                                            */
/* ------------------------------------------------------------------ */

let scratchN = 0;
let maskA = new Uint8Array(0);
let maskB = new Uint8Array(0);
let stack = new Int32Array(0);

function ensureScratch(n: number): void {
  if (n === scratchN) return;
  scratchN = n;
  maskA = new Uint8Array(n);
  maskB = new Uint8Array(n);
  stack = new Int32Array(n);
}

/** Minimum blob size: 0.15% of the frame (~115 px at 320x240). */
const MIN_AREA_FRAC = 0.0015;
const MAX_BLOBS = 12;

/* ------------------------------------------------------------------ */
/* Thresholding                                                        */
/* ------------------------------------------------------------------ */

/**
 * Write 1 into `mask` where the pixel is within the colour range.
 * A pixel matches when ALL hold:
 *   v >= vMin           <=>  max(r,g,b) >= vMin*255
 *   s >= sMin           <=>  (max-min) >= sMin*max        (avoids a division)
 *   hueDist(h, H) <= tol.h  (circular distance, so red at 359 vs 1 works)
 * Cheap rejects (v, s) run first so hue (a branchy calc) only runs on candidates.
 */
function threshold(data: Uint8ClampedArray, n: number, target: HSV, tolH: number, sMin: number, vMin: number, mask: Uint8Array): void {
  const vMinI = vMin * 255;
  const H = target.h;
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const r = data[p], g = data[p + 1], b = data[p + 2];
    let max = r, min = r;
    if (g > max) max = g; else if (g < min) min = g;
    if (b > max) max = b; else if (b < min) min = b;
    const d = max - min;
    if (max < vMinI || d < sMin * max || d === 0) { mask[i] = 0; continue; }
    // hue in degrees
    let h: number;
    if (max === r) { h = 60 * ((g - b) / d); if (h < 0) h += 360; }
    else if (max === g) h = 60 * ((b - r) / d + 2);
    else h = 60 * ((r - g) / d + 4);
    let dh = h - H; if (dh < 0) dh = -dh; if (dh > 180) dh = 360 - dh;
    mask[i] = dh <= tolH ? 1 : 0;
  }
}

/** 3x3 cross opening: erode (src->tmp) then dilate (tmp->src). Border pixels are cleared. */
function open(src: Uint8Array, tmp: Uint8Array, w: number, h: number): void {
  tmp.fill(0);
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const i = row + x;
      if (src[i] && src[i - 1] && src[i + 1] && src[i - w] && src[i + w]) tmp[i] = 1;
    }
  }
  src.fill(0);
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const i = row + x;
      if (tmp[i] || tmp[i - 1] || tmp[i + 1] || tmp[i - w] || tmp[i + w]) src[i] = 1;
    }
  }
}

/* ------------------------------------------------------------------ */
/* Blobs                                                               */
/* ------------------------------------------------------------------ */

const MIN_FILL = 0.35;        // blobs sparser than this are texture, not objects
const MAX_ASPECT = 3.5;       // longer and thinner than this: an edge or stripe
const MAX_AREA_FRAC = 0.15;   // bigger than 15% of the frame: a wall, not a duck

/** Find object-like colour blobs matching `target` within `tol`. Sorted by area desc, max 12. */
export function findBlobs(frame: DetectionFrame, target: HSV, tol: Calibration['tolerance']): Blob[] {
  const w = frame.width, h = frame.height, n = w * h;
  ensureScratch(n);
  threshold(frame.image.data, n, target, tol.h, tol.sMin, tol.vMin, maskA);
  open(maskA, maskB, w, h);

  const minArea = Math.max(4, Math.round(n * MIN_AREA_FRAC));
  const out: Blob[] = [];
  const m = maskA;
  for (let start = 0; start < n; start++) {
    if (!m[start]) continue;
    // Iterative flood fill (4-connected). Clearing the mask cell doubles as "visited".
    let sp = 0;
    stack[sp++] = start; m[start] = 0;
    let area = 0, sx = 0, sy = 0, minX = w, maxX = 0, minY = h, maxY = 0;
    while (sp > 0) {
      const i = stack[--sp];
      const y = (i / w) | 0, x = i - y * w;
      area++; sx += x; sy += y;
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (x > 0 && m[i - 1]) { m[i - 1] = 0; stack[sp++] = i - 1; }
      if (x < w - 1 && m[i + 1]) { m[i + 1] = 0; stack[sp++] = i + 1; }
      if (y > 0 && m[i - w]) { m[i - w] = 0; stack[sp++] = i - w; }
      if (y < h - 1 && m[i + w]) { m[i + w] = 0; stack[sp++] = i + w; }
    }
    if (area < minArea) continue;
    // Shape check: a real object (duck, ball, toy) is a solid, compact patch.
    // Textured backgrounds (a painting, curtains, wood grain) that happen to
    // share the colour form sparse, stringy or huge regions instead.
    //   fill   = pixels / bounding-box pixels: a disc is ~0.79, a duck ~0.6,
    //            scattered streaks are well under 0.35
    //   aspect = long side / short side of the box: rods and edges > 3.5
    const bw = maxX - minX + 1, bh = maxY - minY + 1;
    const fill = area / (bw * bh);
    const aspect = bw > bh ? bw / bh : bh / bw;
    if (fill < MIN_FILL || aspect > MAX_ASPECT || area > n * MAX_AREA_FRAC) continue;
    out.push({
      center: { x: (sx / area + 0.5) / w, y: (sy / area + 0.5) / h },
      box: { x: minX / w, y: minY / h, w: (maxX - minX + 1) / w, h: (maxY - minY + 1) / h },
      area,
    });
  }
  out.sort((a, b) => b.area - a.area);
  if (out.length > MAX_BLOBS) out.length = MAX_BLOBS;
  return out;
}

/* ------------------------------------------------------------------ */
/* Sampling and auto-detect                                            */
/* ------------------------------------------------------------------ */

/**
 * Median colour over a 7x7 patch around p. s and v use the median (robust to
 * glints/edges); hue uses the circular mean (sum of unit vectors) because a
 * plain median/mean breaks across the 0/360 seam.
 */
export function sampleColor(frame: DetectionFrame, p: NPoint): HSV {
  const w = frame.width, h = frame.height, d = frame.image.data;
  const cx = Math.min(w - 1, Math.max(0, Math.round(p.x * w - 0.5)));
  const cy = Math.min(h - 1, Math.max(0, Math.round(p.y * h - 0.5)));
  const ss: number[] = [], vs: number[] = [];
  let sinS = 0, cosS = 0, wsum = 0;
  for (let y = Math.max(0, cy - 3); y <= Math.min(h - 1, cy + 3); y++) {
    for (let x = Math.max(0, cx - 3); x <= Math.min(w - 1, cx + 3); x++) {
      const i = (y * w + x) * 4;
      const c = rgbToHsv(d[i], d[i + 1], d[i + 2]);
      ss.push(c.s); vs.push(c.v);
      // weight hue by saturation so grey pixels (undefined hue) don't pollute it
      const rad = (c.h * Math.PI) / 180;
      sinS += Math.sin(rad) * c.s; cosS += Math.cos(rad) * c.s; wsum += c.s;
    }
  }
  const med = (a: number[]) => { a.sort((x, y) => x - y); return a[a.length >> 1]; };
  let hue = wsum > 0 ? (Math.atan2(sinS, cosS) * 180) / Math.PI : 0;
  if (hue < 0) hue += 360;
  return { h: hue, s: med(ss), v: med(vs) };
}

const AUTO_TOL = { h: 14, sMin: 0.45, vMin: 0.35 };
const AUTO_HUES = [40, 45, 50, 55, 60];

/**
 * Find yellow ducks with no calibration. Tries a few hue centres (warm indoor
 * light shifts yellow towards orange) and keeps the one with the most
 * "duck-sized" blobs (0.15%..6% of frame), ties broken by total area.
 * The returned colour is refined by sampling the largest blob of the winner.
 */
export function autoDetect(frame: DetectionFrame): { color: HSV; blobs: Blob[] } {
  const n = frame.width * frame.height;
  let best: { hue: number; blobs: Blob[]; score: number; tie: number } | null = null;
  for (const hue of AUTO_HUES) {
    const blobs = findBlobs(frame, { h: hue, s: 0.8, v: 0.8 }, AUTO_TOL);
    // Duck-sized, and not cut off by the frame edge: things touching the edge
    // are usually background or only half in view.
    const edge = 0.01;
    const sized = blobs.filter(b => b.area <= n * 0.06
      && b.box.x > edge && b.box.y > edge
      && b.box.x + b.box.w < 1 - edge && b.box.y + b.box.h < 1 - edge);
    const score = sized.length;
    const tie = sized.reduce((a, b) => a + b.area, 0);
    if (!best || score > best.score || (score === best.score && tie > best.tie)) {
      best = { hue, blobs: sized, score, tie };
    }
  }
  const b = best!;
  let color: HSV = { h: b.hue, s: 0.8, v: 0.9 };
  if (b.blobs.length) color = sampleColor(frame, b.blobs[0].center);
  // Re-find with the refined colour so the blobs match what the tracker will see.
  const refined = b.blobs.length
    ? findBlobs(frame, color, AUTO_TOL).filter(x => x.area <= n * 0.06)
    : [];
  const blobs = (refined.length ? refined : b.blobs).slice(0, 8).sort((p, q) => p.center.x - q.center.x);
  return { color, blobs };
}

/* ------------------------------------------------------------------ */
/* ColorTracker                                                        */
/* ------------------------------------------------------------------ */

const DEBOUNCE_MS = 400;
const EMA = 0.5;                 // centre smoothing (higher = snappier)
const REST_SLOW = 0.02;          // rest follows centre slowly while armed
const REST_SETTLE = 0.2;         // ...and fast once a fired duck holds still
const MISSING_FRAMES = 2;        // frames absent before a return counts as "lifted"
const LOST_FRAMES = 12;          // ~0.5 s absent: the object left the view; search the whole frame
const LOST_PENALTY = 10;         // sorts lost-duck pairs after every normal pair
// Distractors: same-coloured blobs that are not ducks and don't move (a yellow
// painting breaks into duck-sized patches). Once confirmed, a duck may only be
// matched to one if the duck is already sitting right on it.
const DISTRACT_R = 0.035;        // same spot = within 3.5% of the frame
const DISTRACT_CONFIRM = 36;     // ~1.5 s unclaimed and still -> distractor (> LOST_FRAMES)
const DISTRACT_EXPIRE_MS = 10000;
const DISTRACT_MAX = 40;

interface Distractor { x: number; y: number; hits: number; lastSeen: number }

interface DuckState {
  center: NPoint;      // smoothed
  rest: NPoint;        // slow-moving resting position
  area: number;        // smoothed blob area
  restArea: number;    // slow-moving resting area (starts at baseArea)
  missing: number;     // consecutive frames with no matching blob
  armed: boolean;
  lastFire: number;
  seen: boolean;
}

interface Group { color: HSV; ducks: Duck[] }

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);

export class ColorTracker {
  private state = new Map<number, DuckState>();
  private lastT = 0;
  private fps = 0;

  private cal: Calibration;
  private distractors: Distractor[] = [];
  constructor(cal: Calibration) {
    this.cal = cal;
    // Seed from calibration: those are known non-ducks from the start.
    // lastSeen -1 = never expire until we've actually seen it again once.
    for (const p of cal.ignore ?? []) this.distractors.push({ x: p.x, y: p.y, hits: DISTRACT_CONFIRM, lastSeen: -1 });
  }

  /** Is this blob a confirmed stationary non-duck? */
  private isDistractor(b: Blob): boolean {
    for (const q of this.distractors) {
      if (q.hits >= DISTRACT_CONFIRM && Math.abs(q.x - b.center.x) < DISTRACT_R && Math.abs(q.y - b.center.y) < DISTRACT_R) return true;
    }
    return false;
  }

  /** Learn from blobs no duck claimed this frame: still ones become distractors. */
  private learnDistractors(unclaimed: Blob[], t: number): void {
    for (const b of unclaimed) {
      const q = this.distractors.find((q) => Math.abs(q.x - b.center.x) < DISTRACT_R && Math.abs(q.y - b.center.y) < DISTRACT_R);
      if (q) { q.hits++; q.lastSeen = t; q.x += (b.center.x - q.x) * 0.2; q.y += (b.center.y - q.y) * 0.2; }
      else if (this.distractors.length < DISTRACT_MAX) this.distractors.push({ x: b.center.x, y: b.center.y, hits: 1, lastSeen: t });
    }
    // Unconfirmed candidates must keep showing up; confirmed ones fade after 10 s unseen.
    this.distractors = this.distractors.filter((q) => q.lastSeen < 0
      || (q.hits >= DISTRACT_CONFIRM ? t - q.lastSeen < DISTRACT_EXPIRE_MS : t - q.lastSeen < 400));
  }

  get ducks(): Duck[] { return this.cal.ducks; }

  /** Group ducks whose calibrated colours are near-identical so we threshold once per colour. */
  private groups(): Group[] {
    const gs: Group[] = [];
    for (const d of this.cal.ducks) {
      const g = gs.find(g => hueDist(g.color.h, d.color.h) < 8 && Math.abs(g.color.s - d.color.s) < 0.15 && Math.abs(g.color.v - d.color.v) < 0.2);
      if (g) g.ducks.push(d); else gs.push({ color: d.color, ducks: [d] });
    }
    return gs;
  }

  /**
   * sensitivity 0..1 (higher = triggers more easily):
   *   move threshold    : 0.06 -> 0.015 of the frame (centroid distance from rest)
   *   squeeze threshold : 0.55 -> 0.15 relative area change (0.35 at 0.5)
   */
  update(frame: DetectionFrame, sensitivity: number): DuckTrigger[] {
    const t = frame.t;
    if (this.lastT > 0 && t > this.lastT) {
      const inst = 1000 / (t - this.lastT);
      this.fps = this.fps ? this.fps * 0.9 + inst * 0.1 : inst;
      debugStats.detectFps = this.fps;
    }
    this.lastT = t;

    const s = clamp01(sensitivity);
    const moveThr = 0.06 - 0.045 * s;
    const sqThr = 0.55 - 0.4 * s;
    const triggers: DuckTrigger[] = [];
    const allBlobs: Blob[] = [];
    const stats: typeof debugStats.perDuck = [];

    // drop state for removed ducks
    const ids = new Set(this.cal.ducks.map(d => d.id));
    for (const id of this.state.keys()) if (!ids.has(id)) this.state.delete(id);

    for (const g of this.groups()) {
      const blobs = findBlobs(frame, g.color, this.cal.tolerance);
      for (const b of blobs) allBlobs.push(b);

      // Greedy nearest matching: all (duck, blob) pairs sorted by distance, gated.
      const pairs: { d: Duck; bi: number; dist: number }[] = [];
      for (const d of g.ducks) {
        const st = this.state.get(d.id);
        const ref = st ? st.center : d.center;
        // gate widens the longer the duck has been missing (it may have been carried away)
        const gate = Math.min(0.45, 0.2 + 0.05 * (st?.missing ?? 0));
        // A duck gone for a while (taken out of view) may come back anywhere.
        // Search the whole frame, but only accept blobs of a similar size, and
        // only after every visible duck has picked its blob (the penalty).
        const lost = (st?.missing ?? 0) >= LOST_FRAMES;
        const refArea = st ? st.restArea : d.baseArea;
        blobs.forEach((b, bi) => {
          const dist = Math.hypot(b.center.x - ref.x, b.center.y - ref.y);
          // Never jump onto a known non-duck; only stay on it if already there.
          if (dist > DISTRACT_R && this.isDistractor(b)) return;
          if (dist <= gate) pairs.push({ d, bi, dist });
          else if (lost && b.area > refArea * 0.25 && b.area < refArea * 4) pairs.push({ d, bi, dist: dist + LOST_PENALTY });
        });
      }
      pairs.sort((a, b) => a.dist - b.dist);
      const usedB = new Set<number>(), matched = new Map<number, Blob>();
      for (const p of pairs) {
        if (usedB.has(p.bi) || matched.has(p.d.id)) continue;
        usedB.add(p.bi); matched.set(p.d.id, blobs[p.bi]);
      }
      this.learnDistractors(blobs.filter((_, bi) => !usedB.has(bi)), t);

      for (const d of g.ducks) {
        let st = this.state.get(d.id);
        if (!st) {
          st = {
            center: { ...d.center }, rest: { ...d.center }, area: d.baseArea,
            restArea: d.baseArea, missing: 0, armed: true, lastFire: -1e9, seen: false,
          };
          this.state.set(d.id, st);
        }
        const blob = matched.get(d.id);
        if (!blob) {
          st.missing++;
          stats.push({ id: d.id, motion: 0, areaRatio: st.restArea ? st.area / st.restArea : 1, threshold: moveThr });
          continue;
        }

        const wasMissing = st.missing;
        st.missing = 0;
        if (st.seen && wasMissing >= LOST_FRAMES) {
          // Re-found after leaving the view: adopt the new spot as rest, quietly.
          // Bringing an object back is not a poke, so don't fire.
          st.center = { ...blob.center }; st.rest = { ...blob.center };
          st.area = blob.area; st.restArea = blob.area; st.armed = true;
          d.center = { ...blob.center }; d.box = blob.box;
          stats.push({ id: d.id, motion: 0, areaRatio: 1, threshold: moveThr });
          continue;
        }
        const prevX = st.center.x, prevY = st.center.y;
        if (!st.seen || wasMissing >= MISSING_FRAMES) {
          // (re)acquired: take the blob position directly, no smoothing lag
          st.center.x = blob.center.x; st.center.y = blob.center.y; st.area = blob.area;
        } else {
          st.center.x += (blob.center.x - st.center.x) * EMA;
          st.center.y += (blob.center.y - st.center.y) * EMA;
          st.area += (blob.area - st.area) * EMA;
        }
        if (!st.seen) { st.rest = { ...st.center }; st.restArea = blob.area; }
        d.center = { x: st.center.x, y: st.center.y };
        d.box = blob.box;

        const motion = Math.hypot(st.center.x - st.rest.x, st.center.y - st.rest.y);
        const areaDev = st.restArea > 0 ? st.area / st.restArea - 1 : 0;
        const speed = Math.hypot(st.center.x - prevX, st.center.y - prevY);
        const settled = motion < moveThr * 0.5 && Math.abs(areaDev) < sqThr * 0.5;

        let kind: DuckTrigger['kind'] | null = null;
        let strength = 0;
        if (st.seen && wasMissing >= MISSING_FRAMES) {
          // disappeared then reappeared => picked up / covered
          kind = 'move'; strength = 0.6;
        } else if (st.seen) {
          if (Math.abs(areaDev) > sqThr) { kind = 'squeeze'; strength = clamp01(0.3 + 0.7 * (Math.abs(areaDev) / sqThr - 1)); }
          else if (motion > moveThr) { kind = 'move'; strength = clamp01(0.3 + 0.7 * (motion / moveThr - 1) / 2); }
        }

        if (kind && st.armed && t - st.lastFire >= DEBOUNCE_MS) {
          triggers.push({ duckId: d.id, kind, at: t, strength });
          st.lastFire = t; st.armed = false;
        } else if (!st.armed && settled && t - st.lastFire >= DEBOUNCE_MS) {
          st.armed = true; // returned near rest: next touch may fire
        }

        // Rest tracking: follows slowly (so slow drift is absorbed); after a
        // fire it catches up fast once the duck holds still, so it can re-arm.
        const a = !st.armed && speed < 0.004 ? REST_SETTLE : REST_SLOW;
        st.rest.x += (st.center.x - st.rest.x) * a;
        st.rest.y += (st.center.y - st.rest.y) * a;
        if (settled || (!st.armed && speed < 0.004)) st.restArea += (st.area - st.restArea) * a;
        st.seen = true;

        stats.push({ id: d.id, motion, areaRatio: st.restArea ? st.area / st.restArea : 1, threshold: moveThr });
      }
    }

    debugStats.perDuck = stats;
    debugStats.blobs = allBlobs;
    return triggers;
  }
}

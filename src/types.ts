/**
 * Shared contracts for Quack Duck. Every module codes against these.
 * Change only with the lead's agreement: four people build on this file.
 */

/** Normalised coordinates: 0..1 across the camera frame, ALREADY un-mirrored
 *  (x = 0 is the left edge of the player's real-world view, as they see it). */
export interface NPoint { x: number; y: number }
export interface NRect { x: number; y: number; w: number; h: number }

/** HSV colour sample. h 0..360, s 0..1, v 0..1 */
export interface HSV { h: number; s: number; v: number }

/** One calibrated duck. id is stable 0..7; colour is what the user sampled or auto-detected. */
export interface Duck {
  id: number;
  color: HSV;
  /** Last known centre and box in normalised camera space. */
  center: NPoint;
  box: NRect;
  /** Pixel area at calibration (in the 320x240 detection frame) for squeeze detection. */
  baseArea: number;
}

export interface Calibration {
  deviceKey: string;           // deviceId or facingMode string
  ducks: Duck[];
  /** Hue tolerance in degrees and min s/v used for blobs. */
  tolerance: { h: number; sMin: number; vMin: number };
  /** Centres of same-coloured things that are NOT ducks (a yellow painting,
   *  a cushion) seen at calibration. Ducks are never allowed to jump onto them. */
  ignore?: NPoint[];
}

export type TriggerKind = 'move' | 'squeeze' | 'touch' | 'squeak' | 'key';

/** The single event the game consumes. Detectors emit; the game reacts. */
export interface DuckTrigger {
  duckId: number;
  kind: TriggerKind;
  at: number;                  // performance.now()
  strength: number;            // 0..1, how strong the motion/squeak was
}

/** A detected colour blob in the 320x240 detection frame, normalised. */
export interface Blob {
  center: NPoint;
  box: NRect;
  area: number;                // pixel count in the detection frame
}

/** Frame source handed to detectors: a 320x240 canvas redrawn each detection tick,
 *  already un-mirrored. Detectors must NOT redraw it. */
export interface DetectionFrame {
  canvas: OffscreenCanvas | HTMLCanvasElement;
  ctx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;
  image: ImageData;            // getImageData of the full frame, taken once per tick
  width: number;               // 320
  height: number;              // 240
  t: number;                   // performance.now()
}

/** Tiny typed event bus so modules stay decoupled. */
export type Listener<T> = (v: T) => void;
export class Emitter<T> {
  private ls = new Set<Listener<T>>();
  on(fn: Listener<T>): () => void { this.ls.add(fn); return () => this.ls.delete(fn); }
  emit(v: T): void { for (const fn of this.ls) fn(v); }
}

/** Debug stats every module may write into; the debug overlay reads it. */
export interface DebugStats {
  detectFps: number;
  renderFps: number;
  micLevel: number;            // 0..1
  micPeakHz: number;
  perDuck: { id: number; motion: number; areaRatio: number; threshold: number }[];
  blobs: Blob[];
  hands: NPoint[][];           // landmarks per hand, normalised, un-mirrored
}
export const debugStats: DebugStats = {
  detectFps: 0, renderFps: 0, micLevel: 0, micPeakHz: 0, perDuck: [], blobs: [], hands: [],
};

/** User settings persisted in localStorage via storage.ts. */
export interface Settings {
  muted: boolean;
  useColor: boolean;
  useHands: boolean;
  useMic: boolean;
  micSensitivity: number;      // 0..1
  motionSensitivity: number;   // 0..1
  mode: GameModeId;
}
export type GameModeId = 'free' | 'countdown' | 'simon';
export const defaultSettings: Settings = {
  muted: false, useColor: true, useHands: false, useMic: false,
  micSensitivity: 0.5, motionSensitivity: 0.5, mode: 'free',
};

/** Brand tokens. Original palette; keep everything on-brand. */
export const BRAND = {
  name: 'Quack Duck',
  bgTop: '#0b1a3a',
  bgBottom: '#1c3d7a',
  ink: '#f4f1e8',            // stick figures, ground line
  duck: '#ffd23f',           // QUACK! text, mascot body
  beak: '#ff8a1f',
  laser: '#ff2d3d',
  heads: ['#9ad1ff', '#9be7b0', '#ffb98a'],
  font: '"Baloo 2", "Arial Rounded MT Bold", system-ui, sans-serif',
} as const;

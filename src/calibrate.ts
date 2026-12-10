// Calibration screen: find the ducks (wiggle, auto-detect or tap), outline and number them.
import type { Camera } from './camera';
import { WiggleFinder } from './detect/wiggle';
import { saveCalibration } from './storage';
import type { Blob, Calibration, DetectionFrame, Duck, HSV, NPoint } from './types';

interface Deps {
  autoDetect: (f: DetectionFrame) => { color: HSV; blobs: Blob[] };
  sampleColor: (f: DetectionFrame, p: NPoint) => HSV;
  findBlobs: (f: DetectionFrame, target: HSV, tol: Calibration['tolerance']) => Blob[];
}

const MAX_DUCKS = 8;
const WIGGLE_MS = 2000;
// Hue window ±14°: wide enough for lighting changes across the table, narrow
// enough that a yellow-green tennis ball doesn't also match a warm-yellow wall.
const DEFAULT_TOL: Calibration['tolerance'] = { h: 14, sMin: 0.35, vMin: 0.35 };

const dist = (a: NPoint, b: NPoint) => Math.hypot(a.x - b.x, a.y - b.y);
const inside = (p: NPoint, b: Duck['box'], pad = 0.02) =>
  p.x >= b.x - pad && p.x <= b.x + b.w + pad && p.y >= b.y - pad && p.y <= b.y + b.h + pad;
const nearest = (blobs: Blob[], p: NPoint): Blob | null =>
  blobs.reduce<Blob | null>((best, b) => (!best || dist(b.center, p) < dist(best.center, p) ? b : best), null);

export function mountCalibration(
  root: HTMLElement, camera: Camera, deps: Deps, existing: Calibration | null,
): Promise<Calibration> {
  const tolerance = { ...(existing?.tolerance ?? DEFAULT_TOL) };
  let ducks: Duck[] = existing ? existing.ducks.map((d) => ({ ...d })) : [];

  // ---- DOM ----
  const el = document.createElement('div');
  el.className = 'qd-screen qd-calib';
  el.innerHTML = `
    <h2 class="qd-h2">Find your ducks</h2>
    <p class="qd-sub" data-hint></p>
    <div class="qd-stage-wrap"><canvas class="qd-overlay" aria-label="Camera view: tap a duck to add or remove it"></canvas></div>
    <div class="qd-row">
      <button class="qd-btn qd-btn-primary" data-wiggle>Wiggle to add</button>
      <button class="qd-btn qd-btn-ghost" data-auto>Auto-detect</button>
      <button class="qd-btn qd-btn-ghost" data-clear>Clear</button>
      <button class="qd-btn qd-btn-primary" data-done>Done</button>
    </div>`;
  root.appendChild(el);

  const wrap = el.querySelector<HTMLElement>('.qd-stage-wrap')!;
  const overlay = el.querySelector<HTMLCanvasElement>('canvas')!;
  const hint = el.querySelector<HTMLElement>('[data-hint]')!;
  const doneBtn = el.querySelector<HTMLButtonElement>('[data-done]')!;
  const ctx = overlay.getContext('2d')!;

  // Preview: mirror with CSS only for mirrored cameras. object-fit fill keeps
  // video and overlay coordinates identical (0..1 across the box).
  const video = camera.video;
  video.className = 'qd-video' + (camera.mirrored ? ' qd-mirrored' : '');
  wrap.insertBefore(video, overlay);

  const setHint = () => {
    doneBtn.disabled = ducks.length === 0;
    hint.textContent = ducks.length === 0
      ? 'Press "Wiggle to add", then shake one colourful object. Or tap it on the picture.'
      : `${ducks.length} duck${ducks.length > 1 ? 's' : ''} found. Wiggle the next one, or press Done. Tap an outline to remove it.`;
  };
  setHint();

  // Same-coloured things that aren't ducks (a yellow painting): outlines must
  // never jump onto them, and the tracker gets the list at Done.
  let ignore: NPoint[] = existing?.ignore ? [...existing.ignore] : [];
  const IGNORE_R = 0.035;
  const nearIgnore = (p: NPoint) => ignore.some((q) => Math.abs(q.x - p.x) < IGNORE_R && Math.abs(q.y - p.y) < IGNORE_R);
  function snapshotIgnore() {
    const frame = camera.grabFrame();
    if (!frame || !ducks.length) { ignore = []; return; }
    const pts: NPoint[] = [];
    for (const d of ducks) {
      for (const b of deps.findBlobs(frame, d.color, tolerance)) {
        if (ducks.some((o) => inside(b.center, o.box, 0.03))) continue;
        if (!pts.some((q) => Math.abs(q.x - b.center.x) < IGNORE_R && Math.abs(q.y - b.center.y) < IGNORE_R)) pts.push(b.center);
      }
    }
    ignore = pts;
  }

  const freeId = () => { for (let i = 0; i < MAX_DUCKS; i++) if (!ducks.some((d) => d.id === i)) return i; return -1; };

  // Any colourful object works: relax the saturation/brightness floors just
  // enough for this object's shadowed side (65% of its saturation, 55% of its
  // brightness). Relaxing further makes dull backgrounds of a similar hue
  // turn into solid blobs. Never below 0.2.
  function relaxFor(color: HSV) {
    tolerance.sMin = Math.min(tolerance.sMin, Math.max(0.2, color.s * 0.65));
    tolerance.vMin = Math.min(tolerance.vMin, Math.max(0.2, color.v * 0.55));
  }

  // ---- Actions ----
  function addAt(p: NPoint) {
    const frame = camera.grabFrame();
    const id = freeId();
    if (!frame || id < 0) return;
    const color = deps.sampleColor(frame, p);
    // Colour tracking needs some colour: white, grey and black objects can't be
    // told apart from the room by hue alone.
    if (color.s < 0.18 || color.v < 0.15) {
      hint.textContent = 'That looks white, grey or dark. Pick something brightly coloured.';
      return;
    }
    relaxFor(color);
    const blob = nearest(deps.findBlobs(frame, color, tolerance), p);
    if (!blob) { hint.textContent = 'That doesn\'t look like one object. Tap the middle of a ball, duck or toy.'; return; }
    ducks.push({ id, color, center: blob.center, box: blob.box, baseArea: blob.area });
    snapshotIgnore();
    setHint();
  }

  function removeAt(p: NPoint): boolean {
    const hit = ducks.find((d) => inside(p, d.box));
    if (!hit) return false;
    ducks = ducks.filter((d) => d !== hit);
    setHint();
    return true;
  }

  // ---- Wiggle to add: shake one object for 2 s, keep the colourful thing that moved ----
  const wiggleBtn = el.querySelector<HTMLButtonElement>('[data-wiggle]')!;
  const finder = new WiggleFinder();
  let wiggleStart = 0, lastWiggleGrab = 0;
  const buttons = () => [...el.querySelectorAll<HTMLButtonElement>('button')];

  wiggleBtn.addEventListener('click', () => {
    if (wiggleStart) return;
    if (freeId() < 0) { hint.textContent = 'That\'s 8 ducks, the most there can be.'; return; }
    finder.reset();
    wiggleStart = performance.now();
    buttons().forEach((b) => (b.disabled = true));
    hint.textContent = 'Wiggle one object now!';
  });

  function finishWiggle() {
    wiggleStart = 0;
    buttons().forEach((b) => (b.disabled = false));
    const r = finder.result(ducks.map((d) => d.box));
    const id = freeId();
    if (!r || id < 0) {
      setHint();
      hint.textContent = 'Didn\'t catch that. Keep one colourful object in view and shake it, not just your hand.';
      return;
    }
    relaxFor(r.color);
    ducks.push({ id, color: r.color, center: r.blob.center, box: r.blob.box, baseArea: r.blob.area });
    snapshotIgnore();
    setHint();
    hint.textContent = `Got it: duck ${id + 1}! Wiggle the next one, or press Done.`;
  }

  overlay.addEventListener('pointerdown', (e) => {
    if (wiggleStart) return;
    const r = overlay.getBoundingClientRect();
    const p = { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
    if (!removeAt(p)) addAt(p);
  });

  el.querySelector('[data-auto]')!.addEventListener('click', () => {
    const frame = camera.grabFrame();
    if (!frame) return;
    const { color, blobs } = deps.autoDetect(frame);
    // Biggest blobs win; number them left to right so ids read naturally.
    const picked = [...blobs].sort((a, b) => b.area - a.area).slice(0, MAX_DUCKS).sort((a, b) => a.center.x - b.center.x);
    ducks = picked.map((b, i) => ({ id: i, color, center: b.center, box: b.box, baseArea: b.area }));
    snapshotIgnore();
    if (!ducks.length) hint.textContent = 'No yellow ducks found. Tap your objects on the picture instead.';
    else setHint();
  });
  el.querySelector('[data-clear]')!.addEventListener('click', () => { ducks = []; ignore = []; Object.assign(tolerance, DEFAULT_TOL); setHint(); });

  // ---- Live outline loop (blob search throttled to ~10 Hz) ----
  let raf = 0;
  let lastTrack = 0;
  const loop = (now: number) => {
    raf = requestAnimationFrame(loop);
    const w = wrap.clientWidth, h = wrap.clientHeight, dpr = window.devicePixelRatio || 1;
    if (overlay.width !== Math.round(w * dpr) || overlay.height !== Math.round(h * dpr)) {
      overlay.width = Math.round(w * dpr); overlay.height = Math.round(h * dpr);
    }
    if (wiggleStart) {
      if (now - lastWiggleGrab > 60) { // ~15 fps is plenty to see motion
        lastWiggleGrab = now;
        const frame = camera.grabFrame();
        if (frame) finder.add(frame);
      }
      if (now - wiggleStart >= WIGGLE_MS) finishWiggle();
    } else if (now - lastTrack > 100 && ducks.length) {
      lastTrack = now;
      const frame = camera.grabFrame();
      if (frame) for (const d of ducks) {
        // Drop known non-ducks, unless this duck is sitting right on that spot.
        const blobs = deps.findBlobs(frame, d.color, tolerance)
          .filter((b) => !nearIgnore(b.center) || dist(b.center, d.center) < IGNORE_R);
        // Follow the object nearby; if it's gone from there (taken out of view
        // and brought back), accept the nearest blob of a similar size anywhere.
        const near = nearest(blobs, d.center);
        const b = near && dist(near.center, d.center) < 0.2
          ? near
          : nearest(blobs.filter((x) => x.area > d.baseArea * 0.25 && x.area < d.baseArea * 4
              && !ducks.some((o) => o !== d && dist(o.center, x.center) < 0.05)), d.center);
        if (b) { d.center = b.center; d.box = b.box; }
      }
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.lineWidth = 3;
    ctx.font = 'bold 18px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const d of ducks) {
      const x = d.box.x * w, y = d.box.y * h, bw = d.box.w * w, bh = d.box.h * h;
      ctx.strokeStyle = '#ffd23f';
      ctx.strokeRect(x, y, bw, bh);
      ctx.fillStyle = '#ffd23f';
      ctx.beginPath(); ctx.arc(x, y, 13, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#0b1a3a';
      ctx.fillText(String(d.id + 1), x, y + 1);
    }
    if (wiggleStart) {
      // Progress along the bottom, plus a glow that grows with how much moved.
      const p = Math.min(1, (now - wiggleStart) / WIGGLE_MS);
      const glow = Math.min(1, finder.motion * 12);
      ctx.fillStyle = 'rgba(11,26,58,0.55)';
      ctx.fillRect(0, h - 14, w, 14);
      ctx.fillStyle = '#ffd23f';
      ctx.fillRect(0, h - 14, w * p, 14);
      ctx.strokeStyle = `rgba(255,210,63,${0.25 + 0.75 * glow})`;
      ctx.lineWidth = 4 + 8 * glow;
      ctx.strokeRect(0, 0, w, h);
    }
  };
  raf = requestAnimationFrame(loop);

  return new Promise<Calibration>((resolve) => {
    doneBtn.addEventListener('click', () => {
      if (!ducks.length) return;
      cancelAnimationFrame(raf);
      snapshotIgnore();
      const calib: Calibration = {
        deviceKey: camera.deviceKey,
        ducks: [...ducks].sort((a, b) => a.id - b.id),
        tolerance,
        ignore,
      };
      saveCalibration(calib);
      video.remove(); // camera keeps running; only the DOM goes
      el.remove();
      resolve(calib);
    });
  });
}

// Hidden debug overlay: camera preview with blobs/hands, motion bars, mic meter, fps.
import type { Camera } from '../camera';
import { debugStats, type Calibration } from '../types';

export function mountDebug(
  root: HTMLElement, camera: Camera, getCalibration: () => Calibration | null,
): { toggle(): void; destroy(): void } {
  const el = document.createElement('div');
  el.className = 'qd-debug';
  el.hidden = true;
  el.innerHTML = `
    <canvas class="qd-debug-cv" width="320" height="240"></canvas>
    <div class="qd-debug-text" data-fps></div>
    <div data-bars></div>
    <div class="qd-debug-mic"><div data-mic></div></div>
    <div class="qd-debug-text" data-hz></div>`;
  const hot = document.createElement('button');
  hot.className = 'qd-debug-hot';
  hot.setAttribute('aria-label', 'Toggle debug overlay');
  root.append(el, hot);

  const cv = el.querySelector('canvas')!;
  const c = cv.getContext('2d')!;
  const fpsEl = el.querySelector<HTMLElement>('[data-fps]')!;
  const barsEl = el.querySelector<HTMLElement>('[data-bars]')!;
  const micEl = el.querySelector<HTMLElement>('[data-mic]')!;
  const hzEl = el.querySelector<HTMLElement>('[data-hz]')!;
  const W = cv.width, H = cv.height;

  let raf = 0;
  const draw = () => {
    raf = requestAnimationFrame(draw);
    // Draw the live video with the same flip the player sees, so overlays line up.
    c.setTransform(1, 0, 0, 1, 0, 0);
    if (camera.video.videoWidth) {
      if (camera.mirrored) c.setTransform(-1, 0, 0, 1, W, 0);
      c.drawImage(camera.video, 0, 0, W, H);
      c.setTransform(1, 0, 0, 1, 0, 0);
    } else c.clearRect(0, 0, W, H);

    c.lineWidth = 2;
    c.strokeStyle = '#ffd23f';
    for (const b of debugStats.blobs) c.strokeRect(b.box.x * W, b.box.y * H, b.box.w * W, b.box.h * H);
    c.fillStyle = '#ff2d3d';
    for (const hand of debugStats.hands) for (const p of hand) c.fillRect(p.x * W - 2, p.y * H - 2, 4, 4);
    c.fillStyle = '#f4f1e8';
    c.font = '12px system-ui, sans-serif';
    for (const d of getCalibration()?.ducks ?? []) c.fillText(String(d.id + 1), d.center.x * W - 3, d.center.y * H + 4);

    fpsEl.textContent = `detect ${debugStats.detectFps.toFixed(0)} fps | render ${debugStats.renderFps.toFixed(0)} fps`;
    barsEl.innerHTML = debugStats.perDuck.map((d) => {
      const pct = Math.min(100, (d.motion / Math.max(d.threshold * 2, 1e-6)) * 100);
      const mark = 50; // threshold sits at the half-way line
      return `<div class="qd-bar"><span>#${d.id + 1}</span><i style="width:${pct.toFixed(0)}%" class="${d.motion >= d.threshold ? 'hot' : ''}"></i><u style="left:${mark}%"></u></div>`;
    }).join('');
    micEl.style.width = `${Math.min(1, debugStats.micLevel) * 100}%`;
    hzEl.textContent = `mic peak ${debugStats.micPeakHz.toFixed(0)} Hz`;
  };

  const toggle = () => {
    el.hidden = !el.hidden;
    cancelAnimationFrame(raf);
    if (!el.hidden) raf = requestAnimationFrame(draw); // only draw while visible
  };
  const onKey = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement | null;
    if (t && /^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName)) return;
    if (e.key === 'd' || e.key === 'D') toggle();
  };
  window.addEventListener('keydown', onKey);
  hot.addEventListener('click', toggle);

  return {
    toggle,
    destroy() {
      cancelAnimationFrame(raf);
      window.removeEventListener('keydown', onKey);
      el.remove(); hot.remove();
    },
  };
}

// Pure-Node test + benchmark for src/detect/color.ts (Node 22.13+/24: uses module.stripTypeScriptTypes).
import { stripTypeScriptTypes } from 'node:module';
// Run: node scripts/test-color.mjs
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = mkdtempSync(join(tmpdir(), 'qd-color-'));
mkdirSync(join(out, 'detect'));
const tr = (f, o) => writeFileSync(o, stripTypeScriptTypes(readFileSync(join(root, f), 'utf8'), { mode: 'strip' })
  .replace(/from '\.\.\/types'/g, "from '../types.mjs'"));
tr('src/types.ts', join(out, 'types.mjs'));
tr('src/detect/color.ts', join(out, 'detect/color.mjs'));
const { findBlobs, autoDetect, sampleColor, rgbToHsv, ColorTracker } = await import(pathToFileURL(join(out, 'detect/color.mjs')));

const W = 320, H = 240;
function frame(ducks, t = 0) {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) { data[i * 4] = 40; data[i * 4 + 1] = 60; data[i * 4 + 2] = 90; data[i * 4 + 3] = 255; }
  for (const [cx, cy, r] of ducks) for (let y = cy - r; y <= cy + r; y++) for (let x = cx - r; x <= cx + r; x++) {
    if ((x - cx) ** 2 + (y - cy) ** 2 > r * r) continue;
    const i = (y * W + x) * 4; data[i] = 255; data[i + 1] = 210; data[i + 2] = 30;
  }
  // salt noise
  for (let k = 0; k < 150; k++) { const i = ((Math.random() * W * H) | 0) * 4; data[i] = 255; data[i + 1] = 210; data[i + 2] = 30; }
  return { canvas: null, ctx: null, image: { data, width: W, height: H }, width: W, height: H, t };
}
let fails = 0;
const ok = (c, m) => { if (!c) { fails++; console.error('FAIL', m); } else console.log('ok  ', m); };

const tol = { h: 14, sMin: 0.45, vMin: 0.35 };
const yellow = rgbToHsv(255, 210, 30);
ok(Math.abs(yellow.h - 49) < 2, 'rgbToHsv yellow hue ~49');
let f = frame([[60, 120, 12], [160, 120, 10], [260, 120, 14]]);
let b = findBlobs(f, yellow, tol);
ok(b.length === 3, '3 blobs found despite salt noise (got ' + b.length + ')');
ok(b[0].area >= b[1].area && b[1].area >= b[2].area, 'sorted by area desc');
const a = autoDetect(f);
ok(a.blobs.length === 3 && a.blobs[0].center.x < a.blobs[2].center.x, 'autoDetect 3 blobs left->right');
const sc = sampleColor(f, { x: 160 / W, y: 120 / H });
ok(Math.abs(sc.h - 49) < 3 && sc.s > 0.8, 'sampleColor');

// Tracker: still, then move duck 1, then hold, then return
const cal = { deviceKey: 'x', tolerance: tol, ducks: a.blobs.map((bl, i) => ({ id: i, color: yellow, center: bl.center, box: bl.box, baseArea: bl.area })) };
const tk = new ColorTracker(cal);
let t = 0, fired = [];
const step = (d) => { t += 66; for (const tr of tk.update(frame(d, t), 0.5)) fired.push(tr); };
for (let i = 0; i < 10; i++) step([[60, 120, 12], [160, 120, 10], [260, 120, 14]]);
ok(fired.length === 0, 'no triggers while still (' + fired.length + ')');
for (let i = 1; i <= 6; i++) step([[60, 120, 12], [160 + i * 4, 120, 10], [260, 120, 14]]);
for (let i = 0; i < 10; i++) step([[60, 120, 12], [184, 120, 10], [260, 120, 14]]);
ok(fired.length === 1 && fired[0].duckId === 1 && fired[0].kind === 'move', 'one move trigger on duck 1 (' + JSON.stringify(fired.map(x => [x.duckId, x.kind])) + ')');
for (let i = 0; i < 12; i++) step([[60, 120, 12], [160, 120, 10], [260, 120, 14]]);
fired = [];
for (let i = 0; i < 5; i++) step([[60, 120, 12], [260, 120, 14]]);
step([[60, 120, 12], [160, 120, 10], [260, 120, 14]]);
ok(fired.length === 1 && fired[0].duckId === 1, 'lift (disappear/reappear) triggers once');

// Leave the view for ~2 s, come back far away (beyond the near gate): re-found
// quietly, then a nudge at the new spot fires as normal.
for (let i = 0; i < 12; i++) step([[60, 120, 12], [160, 120, 10], [260, 120, 14]]);
fired = [];
for (let i = 0; i < 30; i++) step([[60, 120, 12], [260, 120, 14]]);
for (let i = 0; i < 6; i++) step([[60, 120, 12], [160, 215, 10], [260, 120, 14]]);
const d1 = tk.ducks.find((d) => d.id === 1);
ok(Math.abs(d1.center.y - 215 / H) < 0.03, 'lost duck re-found at its new spot (y=' + (d1.center.y * H).toFixed(0) + ')');
ok(fired.length === 0, 'coming back into view does not fire (' + fired.length + ')');
ok(tk.ducks.find((d) => d.id === 0).center.x < 0.25 && tk.ducks.find((d) => d.id === 2).center.x > 0.75, 'other ducks keep their own blobs');
for (let i = 1; i <= 6; i++) step([[60, 120, 12], [160 + i * 4, 215, 10], [260, 120, 14]]);
for (let i = 0; i < 6; i++) step([[60, 120, 12], [184, 215, 10], [260, 120, 14]]);
ok(fired.length === 1 && fired[0].duckId === 1, 'nudge after return fires once (' + fired.length + ')');

// A streaky yellow "painting" on the left edge (like a sunburst artwork) plus
// one ball: only the ball is an object. Rays are 3px wide so they survive the
// noise filter, as real brush strokes do.
{
  const pf = frame([[200, 150, 11]], 0);
  const d = pf.image.data;
  for (let k = 0; k < 24; k++) {
    const ang = (k / 24) * Math.PI * 2;
    for (let r = 4; r < 70; r++) {
      const cx = 45 + Math.cos(ang) * r, cy = 90 + Math.sin(ang) * r * 1.4;
      for (let o = -1; o <= 1; o++) {
        const x = Math.round(cx - Math.sin(ang) * o), y = Math.round(cy + Math.cos(ang) * o);
        if (x < 0 || x >= W || y < 0 || y >= H) continue;
        const i = (y * W + x) * 4; d[i] = 235; d[i + 1] = 200; d[i + 2] = 40;
      }
    }
  }
  const pa = autoDetect(pf);
  ok(pa.blobs.length === 1 && Math.abs(pa.blobs[0].center.x - 200 / W) < 0.03,
    'auto-detect ignores a streaky painting, finds the ball (' + pa.blobs.map(b => (b.center.x * W).toFixed(0)).join(',') + ')');
  const tapped = findBlobs(pf, rgbToHsv(235, 200, 40), { h: 18, sMin: 0.3, vMin: 0.3 });
  ok(tapped.every(b => b.center.x > 0.5), 'tapping the painting colour still yields no painting blobs (' + tapped.length + ')');
}

// Real-camera case: a painting that breaks into ball-sized, saturated yellow
// patches that never move. While the ball is hidden, the duck must not hop onto
// a patch (one is within the normal search gate), and it must be re-found when
// the ball returns elsewhere. Run once learning the patches on the fly, once
// seeded from calibration's `ignore` list.
{
  const patches = [[30, 60, 10], [50, 110, 9], [20, 150, 10], [140, 120, 10]];
  const ballAt = (x, y) => [...patches, [x, y, 11]];
  for (const seeded of [false, true]) {
    const f0 = frame(ballAt(180, 140), 0);
    const bb = findBlobs(f0, yellow, tol).find((b) => Math.abs(b.center.x * W - 180) < 5);
    const c = { deviceKey: 'p', tolerance: tol, ducks: [{ id: 0, color: yellow, center: bb.center, box: bb.box, baseArea: bb.area }],
      ignore: seeded ? patches.map(([x, y]) => ({ x: x / W, y: y / H })) : undefined };
    const trk = new ColorTracker(c);
    let tt = 0, fr = [];
    const go = (shapes) => { tt += 42; for (const x of trk.update(frame(shapes, tt), 0.5)) fr.push(x); };
    for (let i = 0; i < (seeded ? 5 : 45); i++) go(ballAt(180, 140));   // unseeded: ~1.9 s to learn
    fr = [];
    let hopped = false;
    for (let i = 0; i < 40; i++) {                                         // ~1.7 s hidden
      go(patches);
      const dc = trk.ducks[0].center;
      if (patches.some(([x, y]) => Math.abs(dc.x * W - x) < 6 && Math.abs(dc.y * H - y) < 6)) hopped = true;
    }
    ok(!hopped, `${seeded ? 'seeded' : 'learned'}: duck never hops onto a painting patch while hidden`);
    for (let i = 0; i < 6; i++) go(ballAt(250, 200));
    const dc = trk.ducks[0].center;
    ok(Math.abs(dc.x * W - 250) < 6 && Math.abs(dc.y * H - 200) < 6, `${seeded ? 'seeded' : 'learned'}: ball re-found at its new spot (${(dc.x * W).toFixed(0)},${(dc.y * H).toFixed(0)})`);
    ok(fr.length === 0, `${seeded ? 'seeded' : 'learned'}: no false shots from the painting (${fr.length})`);
  }
}

// Benchmark
const fr = frame([[60, 120, 12], [160, 120, 10], [260, 120, 14], [100, 40, 9]]);
for (let i = 0; i < 50; i++) findBlobs(fr, yellow, tol);
const N = 500, t0 = performance.now();
for (let i = 0; i < N; i++) findBlobs(fr, yellow, tol);
console.log('findBlobs 320x240: ' + ((performance.now() - t0) / N).toFixed(2) + ' ms/frame');
const t1 = performance.now(); for (let i = 0; i < 100; i++) autoDetect(fr);
console.log('autoDetect: ' + ((performance.now() - t1) / 100).toFixed(2) + ' ms');
process.exit(fails ? 1 : 0);

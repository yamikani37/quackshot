// Pure-Node test for src/detect/wiggle.ts (Node 22.13+: uses module.stripTypeScriptTypes).
// Run: node scripts/test-wiggle.mjs
import { stripTypeScriptTypes } from 'node:module';
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = mkdtempSync(join(tmpdir(), 'qd-wiggle-'));
mkdirSync(join(out, 'detect'));
const tr = (f, o) => writeFileSync(o, stripTypeScriptTypes(readFileSync(join(root, f), 'utf8'), { mode: 'strip' })
  .replace(/from '\.\.\/types'/g, "from '../types.mjs'")
  .replace(/from '\.\/color'/g, "from './color.mjs'"));
tr('src/types.ts', join(out, 'types.mjs'));
tr('src/detect/color.ts', join(out, 'detect/color.mjs'));
tr('src/detect/wiggle.ts', join(out, 'detect/wiggle.mjs'));
const { WiggleFinder } = await import(pathToFileURL(join(out, 'detect/wiggle.mjs')));

const W = 320, H = 240;
const YELLOW = [235, 200, 40], RED = [220, 40, 50], SKIN = [205, 150, 115];
let seed = 7;
const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);

/** shapes: [kind, cx, cy, rx, ry, rgb]; kind 'disc' or 'painting' (static yellow sunburst). */
function frame(shapes, t) {
  const d = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) {
    const n = (rnd() * 8) | 0; // sensor noise, well under the motion threshold
    d[i * 4] = 150 + n; d[i * 4 + 1] = 90 + n; d[i * 4 + 2] = 70 + n; d[i * 4 + 3] = 255; // warm wall
  }
  const put = (x, y, c) => { if (x < 0 || y < 0 || x >= W || y >= H) return; const i = (y * W + x) * 4; d[i] = c[0]; d[i + 1] = c[1]; d[i + 2] = c[2]; };
  for (const [kind, cx, cy, rx, ry, c] of shapes) {
    if (kind === 'painting') {
      for (let k = 0; k < 24; k++) {
        const a = (k / 24) * Math.PI * 2;
        for (let r = 4; r < 70; r++) for (let o = -1; o <= 1; o++)
          put(Math.round(cx + Math.cos(a) * r - Math.sin(a) * o), Math.round(cy + Math.sin(a) * r * 1.4 + Math.cos(a) * o), YELLOW);
      }
    } else {
      for (let y = cy - ry; y <= cy + ry; y++) for (let x = cx - rx; x <= cx + rx; x++)
        if (((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1) put(x, y, c);
    }
  }
  return { canvas: null, ctx: null, image: { data: d, width: W, height: H }, width: W, height: H, t };
}

let fails = 0;
const ok = (c, m) => { if (!c) { fails++; console.error('FAIL', m); } else console.log('ok  ', m); };
const px = (r) => r ? `(${(r.blob.center.x * W).toFixed(0)},${(r.blob.center.y * H).toFixed(0)}) h=${r.color.h.toFixed(0)}` : 'null';

/** ~2 s at 15 fps; `ball` wiggles ±7 px, the hand holding it moves with it. */
function run(ball, { withHand = true, still = false, exclude = [] } = {}) {
  const wf = new WiggleFinder();
  for (let k = 0; k < 30; k++) {
    const dx = still ? 0 : Math.round(Math.sin(k * 1.3) * 7), dy = still ? 0 : Math.round(Math.cos(k * 1.7) * 5);
    const shapes = [
      ['painting', 45, 90],
      ['disc', 270, 60, 11, 11, YELLOW],            // a second, untouched yellow object
    ];
    if (withHand) shapes.push(['disc', ball.x + dx + 4, ball.y + dy + 22, 16, 13, SKIN]);
    shapes.push(['disc', ball.x + dx, ball.y + dy, 11, 11, ball.c]);
    wf.add(frame(shapes, k * 66));
  }
  return wf.result(exclude);
}

const r1 = run({ x: 180, y: 140, c: RED });
ok(r1 && Math.abs(r1.blob.center.x * W - 180) < 12 && Math.abs(r1.blob.center.y * H - 140) < 12 && (r1.color.h < 15 || r1.color.h > 345),
  'wiggled red ball wins over hand, painting and still yellow ball ' + px(r1));

const r2 = run({ x: 180, y: 140, c: YELLOW });
ok(r2 && Math.abs(r2.blob.center.x * W - 180) < 12 && Math.abs(r2.blob.center.y * H - 140) < 12,
  'wiggled yellow ball wins over the same-colour painting and still yellow ball ' + px(r2));

const r3 = run({ x: 180, y: 140, c: RED }, { still: true });
ok(r3 === null, 'nothing moves: no result ' + px(r3));

const r4 = run({ x: 180, y: 140, c: RED }, { exclude: [{ x: 150 / W, y: 110 / H, w: 60 / W, h: 60 / H }] });
ok(!r4 || Math.abs(r4.blob.center.x * W - 180) > 20 || Math.abs(r4.blob.center.y * H - 140) > 20,
  'a ball that is already a duck is not added twice ' + px(r4));

const r5 = run({ x: 180, y: 140, c: SKIN }, { withHand: false });
ok(r5 === null, 'an empty wiggling hand is not taken for a duck ' + px(r5));

// Speed: one add() on a 320x240 frame.
const wf = new WiggleFinder(), f0 = frame([['disc', 100, 100, 11, 11, RED]], 0), f1 = frame([['disc', 108, 100, 11, 11, RED]], 66);
wf.add(f0);
const t0 = performance.now(); for (let i = 0; i < 200; i++) wf.add(i % 2 ? f0 : f1);
console.log('WiggleFinder.add 320x240: ' + ((performance.now() - t0) / 200).toFixed(2) + ' ms/frame');
process.exit(fails ? 1 : 0);

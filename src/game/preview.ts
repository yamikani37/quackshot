// Dev-only: run the scene with fake ducks and fake triggers (no camera needed).
// Open /game-preview.html. Keys 1-8 poke a duck, click pokes the nearest one,
// M = next mode, +/- = add/remove ducks, R = reduced motion.
import { debugStats, type GameModeId } from '../types';
import { Scene, type SfxHooks } from './scene';

const canvas = document.getElementById('c') as HTMLCanvasElement;
const hud = document.getElementById('hud')!;
const scoreEl = document.getElementById('score')!;

const log: string[] = [];
const say = (s: string) => { log.push(s); if (log.length > 4) log.shift(); };
const sfx: SfxHooks = {
  shot: () => say('sfx: shot'), quack: () => say('sfx: quack'), cheer: () => say('sfx: cheer'),
  tick: (n) => say(`sfx: tick ${n}`), wrong: () => say('sfx: wrong'),
};

const scene = new Scene(canvas, sfx);
scene.onScore.on((n) => { scoreEl.textContent = String(n); });

let count = 5;
function ducks(): { id: number; x: number; y: number }[] {
  const out = [];
  for (let i = 0; i < count; i++) out.push({ id: i, x: count === 1 ? 0.5 : i / (count - 1), y: 0.5 + 0.4 * Math.sin(i * 1.7) });
  return out;
}
scene.setTargets(ducks());

const modes: GameModeId[] = ['free', 'countdown', 'simon'];
let modeIdx = 0;
const poke = (id: number) => scene.trigger({ duckId: id, kind: 'key', at: performance.now(), strength: 1 });

window.addEventListener('keydown', (e) => {
  if (e.key >= '1' && e.key <= '8') poke(Number(e.key) - 1);
  else if (e.key === 'm') { modeIdx = (modeIdx + 1) % modes.length; scene.setMode(modes[modeIdx]); }
  else if (e.key === '+' || e.key === '=') { count = Math.min(8, count + 1); scene.setTargets(ducks()); }
  else if (e.key === '-') { count = Math.max(0, count - 1); scene.setTargets(ducks()); }
  else if (e.key === 'r') scene.reducedMotion = !scene.reducedMotion;
});
canvas.addEventListener('pointerdown', (e) => {
  if (count === 0) return;
  const f = e.clientX / canvas.clientWidth;
  poke(Math.max(0, Math.min(count - 1, Math.round(f * (count - 1)))));
});

scene.start();
setInterval(() => {
  hud.textContent = `mode ${modes[modeIdx]} | ducks ${count} | ${debugStats.renderFps} fps | reduced ${scene.reducedMotion}\n` +
    `keys: 1-8 poke  M mode  +/- ducks  R reduced motion  click = nearest duck\n` + log.join('\n');
}, 200);

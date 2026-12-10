// App bootstrap + screen routing: setup → calibrate → play.
import './ui/styles.css';
import { Camera } from './camera';
import { mountCalibration } from './calibrate';
import { autoDetect, ColorTracker, findBlobs, sampleColor } from './detect/color';
import type { HandTracker } from './detect/hands';
import { SqueakDetector } from './detect/audio';
import { Scene } from './game/scene';
import { sfx } from './sfx';
import { loadCalibration, loadSettings } from './storage';
import { mountDebug } from './ui/debug';
import { mountHud, showSetup } from './ui/screens';
import { debugStats, type Calibration, type DuckTrigger, type Settings } from './types';

const app = document.getElementById('app')!;
app.innerHTML = '<canvas id="stage" aria-label="Quack Duck stage"></canvas><div id="ui"></div>';
const stage = app.querySelector<HTMLCanvasElement>('#stage')!;
const ui = app.querySelector<HTMLElement>('#ui')!;

const camera = new Camera();
let settings: Settings = loadSettings();
let calibration: Calibration | null = null;
sfx.setMuted(settings.muted);

// Audio can only start after a user gesture (iOS/Chrome autoplay rules).
const unlock = () => sfx.unlock();
addEventListener('pointerdown', unlock, { once: true });
addEventListener('keydown', unlock, { once: true });

const scene = new Scene(stage, sfx);
scene.reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
scene.start(); // the stage idles behind the setup screens

const debug = mountDebug(ui, camera, () => calibration);
void debug;

// ---------- Detection ----------
let tracker: ColorTracker | null = null;
let hands: HandTracker | null = null;
let handsLoading = false;
const squeak = new SqueakDetector();
sfx.onPlay.on((ms) => squeak.muteFor(ms + 120)); // don't let our own quacks trigger the mic

let lastDuck = -1;          // most recently moved/touched duck, for pairing squeaks
let lastDuckAt = 0;
let detectTimer = 0;
let lastTargetsAt = 0;

function fire(t: DuckTrigger) {
  if (t.kind !== 'squeak') { lastDuck = t.duckId; lastDuckAt = t.at; }
  scene.trigger(t);
}

squeak.onSqueak.on(({ strength, at }) => {
  if (paused) return;
  const ducks = calibration?.ducks ?? [];
  if (!ducks.length) return;
  // Pair with the duck that moved in the last 2 s, else pick one at random.
  const id = lastDuck >= 0 && at - lastDuckAt < 2000
    ? lastDuck
    : ducks[Math.floor(Math.random() * ducks.length)].id;
  fire({ duckId: id, kind: 'squeak', at, strength });
});

function detectTick() {
  const frame = camera.grabFrame();
  if (!frame || !calibration) return;
  if (settings.useColor && tracker) {
    for (const t of tracker.update(frame, settings.motionSensitivity)) fire(t);
  }
  if (settings.useHands && hands) {
    for (const t of hands.detect(frame, calibration.ducks, frame.t)) fire(t);
  }
  // Let on-screen targets follow ducks that get nudged around (5 Hz is plenty).
  if (frame.t - lastTargetsAt > 200) {
    lastTargetsAt = frame.t;
    scene.setTargets(calibration.ducks.map((d) => ({ id: d.id, x: d.center.x, y: d.center.y })));
  }
}

function startDetection() {
  stopDetection();
  detectTimer = window.setInterval(detectTick, 1000 / 24); // ~24 fps detection
}
function stopDetection() {
  clearInterval(detectTimer);
  detectTimer = 0;
}

async function applyDetectors(s: Settings) {
  // Hands: lazy-load MediaPipe only when switched on.
  if (s.useHands && !hands && !handsLoading) {
    handsLoading = true;
    try {
      const { HandTracker } = await import('./detect/hands');
      hands = await HandTracker.create();
    } catch (e) {
      console.warn('Hand tracking unavailable', e);
      settings = { ...settings, useHands: false };
    } finally { handsLoading = false; }
  } else if (!s.useHands && hands) {
    hands.close(); hands = null;
  }
  // Mic: start/stop with the toggle (the toggle click is the user gesture it needs).
  squeak.sensitivity = s.micSensitivity;
  if (s.useMic) {
    try { await squeak.start(); } catch (e) { console.warn('Microphone unavailable', e); settings = { ...settings, useMic: false }; }
  } else squeak.stop();
}

// ---------- Pause ----------
// Freezes the scene (and with it the countdown's game clock), stops detection
// and ignores squeaks. Space / P / Esc toggle it; leaving the tab pauses too.
let paused = false;
let pauseEl: HTMLElement | null = null;

function pause() {
  if (paused || !hud) return;
  paused = true;
  stopDetection();
  scene.stop();
  pauseEl = document.createElement('div');
  pauseEl.className = 'qd-screen qd-pause';
  pauseEl.setAttribute('role', 'dialog');
  pauseEl.setAttribute('aria-label', 'Paused');
  pauseEl.innerHTML = `
    <h2 class="qd-h2">Paused</h2>
    <div class="qd-row">
      <button class="qd-btn qd-btn-primary" data-resume>Resume</button>
      <button class="qd-btn qd-btn-ghost" data-recal>Recalibrate ducks</button>
    </div>
    <p class="qd-tip">Press Space to resume</p>`;
  pauseEl.querySelector('[data-resume]')!.addEventListener('click', resume);
  pauseEl.querySelector('[data-recal]')!.addEventListener('click', () => { closePause(); scene.start(); void calibrate(); });
  ui.appendChild(pauseEl);
  pauseEl.querySelector<HTMLButtonElement>('[data-resume]')!.focus();
}

function closePause() {
  paused = false;
  pauseEl?.remove(); pauseEl = null;
}

function resume() {
  if (!paused) return;
  closePause();
  scene.start();
  startDetection();
}

document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); });

// ---------- Screens ----------
let hud: ReturnType<typeof mountHud> | null = null;
const scoreOff = scene.onScore.on((n) => hud?.setScore(n));
void scoreOff;

async function calibrate() {
  stopDetection();
  hud?.destroy(); hud = null;
  calibration = await mountCalibration(ui, camera, { autoDetect, sampleColor, findBlobs }, loadCalibration(camera.deviceKey));
  play();
}

function play() {
  if (!calibration) return;
  tracker = new ColorTracker(calibration);
  scene.setTargets(calibration.ducks.map((d) => ({ id: d.id, x: d.center.x, y: d.center.y })));
  scene.setMode(settings.mode);
  hud = mountHud(ui, {
    settings,
    onChange: (s) => {
      const prev = settings;
      settings = s;
      sfx.setMuted(s.muted);
      if (s.mode !== prev.mode) scene.setMode(s.mode);
      if (s.useHands !== prev.useHands || s.useMic !== prev.useMic || s.micSensitivity !== prev.micSensitivity) void applyDetectors(s);
    },
    onRecalibrate: () => void calibrate(),
    onPause: pause,
  });
  void applyDetectors(settings);
  startDetection();
}

// Space / P / Esc pause and resume. Keys 1–8 poke a duck (testing without a camera).
addEventListener('keydown', (e) => {
  if (!calibration || (e.target as HTMLElement)?.closest?.('input, select, textarea')) return;
  if (e.key === ' ' || e.key === 'p' || e.key === 'P' || e.key === 'Escape') {
    if (!hud) return;                 // only during play
    e.preventDefault();               // Space would also click a focused button
    if (paused) resume(); else pause();
    return;
  }
  if (paused) return;
  const n = Number(e.key);
  if (n >= 1 && n <= 8 && calibration.ducks.some((d) => d.id === n - 1)) {
    fire({ duckId: n - 1, kind: 'key', at: performance.now(), strength: 1 });
  }
});

// Leaving the page: release camera and mic.
addEventListener('pagehide', () => { stopDetection(); squeak.stop(); camera.stop(); });

// Dev only: lets us inspect the live game from the browser console.
if (import.meta.env.DEV) {
  Object.assign(window, { __qd: { debugStats, scene, camera, get calibration() { return calibration; }, get settings() { return settings; }, get paused() { return paused; } } });
}

void showSetup(ui, camera, { onReady: () => void calibrate() });

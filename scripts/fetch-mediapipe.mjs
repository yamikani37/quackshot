// Copies MediaPipe wasm from node_modules and downloads the hand model into
// public/mediapipe/ (git-ignored). Run: node scripts/fetch-mediapipe.mjs
import { cpSync, existsSync, mkdirSync, writeFileSync, statSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const wasmSrc = join(root, 'node_modules/@mediapipe/tasks-vision/wasm');
const outDir = join(root, 'public/mediapipe');
const wasmOut = join(outDir, 'wasm');
const modelOut = join(outDir, 'hand_landmarker.task');
const MODEL_URL = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

if (!existsSync(wasmSrc)) {
  console.error('Missing ' + wasmSrc + ' - run npm install first.');
  process.exit(1);
}
mkdirSync(wasmOut, { recursive: true });
cpSync(wasmSrc, wasmOut, { recursive: true });
console.log('wasm: copied ' + readdirSync(wasmOut).length + ' files -> public/mediapipe/wasm');

if (existsSync(modelOut) && statSync(modelOut).size > 1e6) {
  console.log('model: already present, skipping');
} else {
  console.log('model: downloading ' + MODEL_URL);
  const res = await fetch(MODEL_URL);
  if (!res.ok) { console.error('model download failed: HTTP ' + res.status); process.exit(1); }
  writeFileSync(modelOut, Buffer.from(await res.arrayBuffer()));
  console.log('model: saved ' + (statSync(modelOut).size / 1e6).toFixed(1) + ' MB');
}

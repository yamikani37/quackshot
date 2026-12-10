import { defineConfig } from 'vite';

export default defineConfig({
  build: { target: 'es2022', assetsInlineLimit: 0 },
  // MediaPipe is lazy-loaded with a dynamic import; keep it out of the entry chunk.
  optimizeDeps: { exclude: ['@mediapipe/tasks-vision'] },
});

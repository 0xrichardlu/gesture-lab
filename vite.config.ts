import { defineConfig } from 'vite';

// Relative base so the build works both at the domain root and under /gesture-lab/ on GitHub Pages.
export default defineConfig({
  base: './',
  worker: { format: 'es' },
  build: { chunkSizeWarningLimit: 800 }, // three.js is most of the main chunk
});

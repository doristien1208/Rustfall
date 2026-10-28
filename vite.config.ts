import { resolve } from 'node:path';
import { defineConfig } from 'vite';

export default defineConfig({
  root: 'client',
  base: './',
  build: {
    outDir: '../dist/public',
    emptyOutDir: true,
    target: 'es2022',
    // three.js alone is about 700 kB; the game is loaded once over the office network
    chunkSizeWarningLimit: 1500,
    rollupOptions: {
      input: {
        main: resolve(import.meta.dirname, 'client/index.html'),
        viewer: resolve(import.meta.dirname, 'client/viewer.html'),
        gallery: resolve(import.meta.dirname, 'client/gallery.html'),
      },
    },
  },
  server: {
    // 5173 is 水球大亂鬥's and 5174 八方討伐's; all three can run side by side
    port: 5175,
    // The game server runs on 3200 during development; the browser only talks to Vite.
    proxy: { '/ws': { target: 'ws://localhost:3200', ws: true } },
  },
});

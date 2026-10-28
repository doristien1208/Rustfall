import { defineConfig } from 'vite';

export default defineConfig({
  root: 'client',
  base: './',
  build: {
    outDir: '../dist/public',
    emptyOutDir: true,
    target: 'es2022',
    chunkSizeWarningLimit: 1500,
  },
  server: {
    // 5173 is 水球大亂鬥's and 5174 八方討伐's; all three can run side by side
    port: 5175,
  },
});

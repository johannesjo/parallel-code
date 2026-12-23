import { defineConfig } from 'vite';
import { solidPlugin } from '../../vite.solid.ts';
import path from 'path';

export default defineConfig({
  base: './',
  root: path.resolve(__dirname),
  plugins: [solidPlugin()],
  build: {
    outDir: path.resolve(__dirname, '../../dist-remote'),
    emptyOutDir: true,
  },
});

import path from 'path';
import { defineConfig, type Plugin } from 'vite';
import { solidPlugin } from '../vite.solid.ts';
import { vizPagePlugin } from './vite.viz-page.ts';

const rootDir = path.resolve(process.cwd());
const parentDir = path.resolve(rootDir, '..');

/**
 * Content-Security-Policy for the packaged renderer. The renderer can spawn
 * processes through IPC, so any script injection in it is code execution on
 * the user's machine; the policy makes sure only the bundle itself runs.
 *
 * - script-src: the bundle plus 'wasm-unsafe-eval' for shiki's oniguruma
 *   engine (WebAssembly instantiation is blocked without it).
 * - style-src 'unsafe-inline': Solid `style={{}}` attributes plus the style
 *   elements xterm and mermaid inject.
 * - img-src http(s): images linked from rendered markdown (notes, plans).
 *
 * Applied at build time only: the dev server injects its own client and HMR
 * socket, which this policy would block.
 */
export const RENDERER_CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: http: https:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "worker-src 'self'",
  "media-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'none'",
  // The embedded pages: the sandbox visualizations run in (electron/shared/viz-frame.ts)
  // and viewed HTML pages (electron/html-page/).
  'frame-src pc-viz: pc-page:',
].join('; ');

function rendererCspPlugin(): Plugin {
  return {
    name: 'parallel-code:renderer-csp',
    apply: 'build',
    transformIndexHtml() {
      return [
        {
          tag: 'meta',
          attrs: { 'http-equiv': 'Content-Security-Policy', content: RENDERER_CSP },
          injectTo: 'head-prepend',
        },
      ];
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [solidPlugin(), rendererCspPlugin(), vizPagePlugin()],
  clearScreen: false,
  server: {
    port: 1421,
    strictPort: true,
    watch: {
      // Creating git worktrees inside this repo would otherwise look like a giant
      // source-tree change to Vite in dev mode, causing the renderer to reload
      // right when Parallel Code creates a task for itself. The function ignores
      // anything resolving outside the project root (e.g. host parent dirs).
      ignored: (watchedPath: string) => {
        const resolvedPath = path.resolve(watchedPath);
        // Match nested worktrees relative to this checkout, not its ancestors.
        return (
          path.relative(rootDir, resolvedPath).split(path.sep).includes('.worktrees') ||
          (resolvedPath.startsWith(parentDir) && !resolvedPath.startsWith(rootDir))
        );
      },
    },
  },
});

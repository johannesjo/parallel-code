import { defineConfig } from 'vitest/config';
import { vizPagePlugin } from './electron/vite.viz-page.ts';
import { solidPlugin } from './vite.solid.ts';
import { testMaxWorkers } from './vitest.config.ts';

export default defineConfig({
  // No HMR in tests: solid-refresh wraps components and renames them to
  // `[solid-refresh]<Name>`, so tests would see different functions than the app.
  plugins: [solidPlugin({ ssr: false, hot: false }), vizPagePlugin()],
  test: {
    environment: 'happy-dom',
    // The app's default window. In happy-dom's own 1024 × 768 the sidebar hides by itself.
    environmentOptions: { happyDOM: { width: 1400, height: 900 } },
    maxWorkers: testMaxWorkers,
    // Tests see CSS as empty unless listed: the visualization cards' sheet is
    // sent into a frame as text, so tests read it.
    css: { include: [/ui-kit\.css/] },
    setupFiles: ['./vitest.setup.ts'],
    include: ['src/**/*.client.test.tsx'],
  },
});

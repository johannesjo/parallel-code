import { defineConfig } from 'vitest/config';
import solidPlugin from 'vite-plugin-solid';
import { vizPagePlugin } from './electron/vite.viz-page.ts';

export default defineConfig({
  // No HMR in tests: solid-refresh wraps components and renames them to
  // `[solid-refresh]<Name>`, so tests would see different functions than the app.
  plugins: [solidPlugin({ ssr: false, hot: false }), vizPagePlugin()],
  test: {
    environment: 'happy-dom',
    // Tests see CSS as empty unless listed: the visualization cards' sheet is
    // sent into a frame as text, so tests read it.
    css: { include: [/ui-kit\.css/] },
    setupFiles: ['./vitest.setup.ts'],
    include: ['src/**/*.client.test.tsx'],
  },
});

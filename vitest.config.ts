import { availableParallelism } from 'node:os';
import { defineConfig } from 'vitest/config';
import { vizPagePlugin } from './electron/vite.viz-page.ts';
import { solidPlugin } from './vite.solid.ts';

/**
 * Worker cap for both test configs. Vitest's default, one worker per core minus
 * one, lets a single run take the whole machine, and agents in other worktrees
 * often test at the same time. Machines with 7 or fewer cores, CI included, keep
 * the default. `--maxWorkers` on the command line overrides it.
 */
export const testMaxWorkers = Math.max(1, Math.min(6, availableParallelism() - 1));

export default defineConfig({
  plugins: [solidPlugin({ ssr: true }), vizPagePlugin()],
  test: {
    environment: 'node',
    maxWorkers: testMaxWorkers,
    setupFiles: ['./vitest.setup.ts'],
    include: ['src/**/*.test.ts', 'electron/**/*.test.ts', 'scripts/**/*.test.mjs'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html', 'json-summary'],
      reportsDirectory: './coverage',
      // A floor, not a target: ~3 points under the measured totals (58/56/45/54
      // at the time of writing) so CI fails when a change drops coverage
      // noticeably, without failing on noise. Raise these as coverage grows.
      thresholds: {
        lines: 55,
        statements: 53,
        functions: 42,
        branches: 50,
      },
      exclude: [
        'coverage/**',
        'dist/**',
        'dist-electron/**',
        'dist-remote/**',
        'build/**',
        '**/*.test.ts',
      ],
    },
  },
});

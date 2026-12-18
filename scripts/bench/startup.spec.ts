/**
 * How startup cost grows with the number of restored tasks. Seeds a workspace
 * of N tasks (two thirds chat view, one third terminal agents), quits and
 * restarts the app on it, and measures the restart: time until the project is
 * visible, how long the renderer's main thread stays blocked (long animation
 * frames since navigation) over the first seconds, and the main process's CPU time.
 *
 * Sizes: BENCH_TASKS=5,40 (default). Views: BENCH_VIEWS=board,tiles (default).
 * Build the app first (`npm run compile && npm run build:mcp && npm run build:frontend`),
 * then run `npx playwright test --config scripts/bench/playwright.config.ts startup.spec.ts`.
 */
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { type Page, test } from '@playwright/test';
import { DATES_CHAT, FORECAST_CHAT, PLAN_CHAT } from '../showcase/chats';
import type { DemoTask } from '../showcase/demo-workspace';
import { launchShowcaseApp } from '../showcase/electron-app';
import { OFFLINE_SESSION, README_SESSION, UNITS_SESSION } from '../showcase/transcripts';

const SIZES = (process.env.BENCH_TASKS ?? '5,40').split(',').map(Number);
const VIEWS = (process.env.BENCH_VIEWS ?? 'board,tiles').split(',') as ('board' | 'tiles')[];
// Long enough for restored agents to connect and the board to settle.
const OBSERVE_MS = Number(process.env.BENCH_OBSERVE_MS ?? 12_000);
const OUT_DIR = path.join(import.meta.dirname, '..', '..', '.tmp', 'bench');

const CHATS = [FORECAST_CHAT, DATES_CHAT, PLAN_CHAT];
const SESSIONS = [README_SESSION, UNITS_SESSION, OFFLINE_SESSION];

const benchTask = (i: number): DemoTask => {
  const base = {
    slug: `t${i}`,
    name: `Bench task ${i}`,
    prepare: (worktree: string) =>
      fs.writeFileSync(path.join(worktree, `change-${i}.ts`), `export const v${i} = ${i};\n`),
  };
  if (i % 3 === 2) {
    return { ...base, session: SESSIONS[i % SESSIONS.length], agentName: 'Codex CLI' };
  }
  return { ...base, chat: { ...CHATS[i % CHATS.length], sessionId: randomUUID() } };
};

type Loaf = { startTime: number; duration: number };

/** Long animation frames since navigation, plus any that arrive within `ms`. */
const collectLoafs = (page: Page, ms: number) =>
  page.evaluate(async (wait) => {
    const seen: Loaf[] = [];
    const observer = new PerformanceObserver((list) => {
      for (const { startTime, duration } of list.getEntries()) seen.push({ startTime, duration });
    });
    observer.observe({ type: 'long-animation-frame', buffered: true });
    await new Promise((resolve) => setTimeout(resolve, wait));
    observer.disconnect();
    return { loafs: seen, timeOrigin: performance.timeOrigin };
  }, ms);

type Row = Record<string, number | string>;
const rows: Row[] = [];

test.describe.configure({ mode: 'serial' });

for (const size of SIZES) {
  for (const view of VIEWS) {
    test(`${size} tasks, ${view}`, async () => {
      const tasks = Array.from({ length: size }, (_, i) => benchTask(i));
      const first = await launchShowcaseApp({ tasks, board: view === 'board' });
      let launchedAt = 0;
      const run = await first.restart('quit', () => {
        launchedAt = Date.now();
      });
      try {
        const visibleMs = Date.now() - launchedAt;
        const { loafs, timeOrigin } = await collectLoafs(run.page, OBSERVE_MS);
        const navAt = timeOrigin - launchedAt;
        const durations = loafs.map((loaf) => loaf.duration);
        const last = loafs.at(-1);
        const main = await run.app.evaluate(() => process.cpuUsage());
        rows.push({
          tasks: size,
          view,
          visibleMs,
          navAtMs: Math.round(navAt),
          loafs: loafs.length,
          loafTotalMs: Math.round(durations.reduce((sum, d) => sum + d, 0)),
          loafMaxMs: Math.round(Math.max(0, ...durations)),
          settledAtMs: last ? Math.round(navAt + last.startTime + last.duration) : 0,
          mainCpuMs: Math.round((main.user + main.system) / 1000),
        });
      } finally {
        await run.close();
      }
    });
  }
}

test.afterAll(() => {
  if (!rows.length) return;
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const file = path.join(OUT_DIR, `startup-${new Date().toISOString().replace(/:/g, '-')}.json`);
  fs.writeFileSync(file, JSON.stringify(rows, null, 2));
  console.table(rows);
  console.log(`Results: ${file}`);
});

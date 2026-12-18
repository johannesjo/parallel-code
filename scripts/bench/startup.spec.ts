/**
 * How startup cost grows with the number of restored tasks. Seeds a workspace
 * of N tasks (two thirds chat view, one third terminal agents), quits and
 * restarts the app on it, and measures the restart: time until the project is
 * visible, how long the renderer's main thread stays blocked (long animation
 * frames since navigation) over the first seconds, and the main process's CPU time.
 *
 * Sizes: BENCH_TASKS=5,40 (default). Views: BENCH_VIEWS=board,tiles (default).
 * BENCH_ORIGIN=1 gives the repo an origin and each task a commit and an
 * uncommitted file, pushing every third task branch, as in a real workspace.
 * BENCH_COUNT_GIT=1 counts the git commands the app runs after the restart.
 * Build the app first (`npm run compile && npm run build:mcp && npm run build:frontend`),
 * then run `npx playwright test --config scripts/bench/playwright.config.ts startup.spec.ts`.
 */
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { type Page, test } from '@playwright/test';
import { DATES_CHAT, FORECAST_CHAT, PLAN_CHAT } from '../showcase/chats';
import { commit, type DemoTask, git, writeFiles } from '../showcase/demo-workspace';
import { launchShowcaseApp } from '../showcase/electron-app';
import { OFFLINE_SESSION, README_SESSION, UNITS_SESSION } from '../showcase/transcripts';

const SIZES = (process.env.BENCH_TASKS ?? '5,40').split(',').map(Number);
const VIEWS = (process.env.BENCH_VIEWS ?? 'board,tiles').split(',') as ('board' | 'tiles')[];
// Long enough for restored agents to connect and the board to settle.
const OBSERVE_MS = Number(process.env.BENCH_OBSERVE_MS ?? 12_000);
const OUT_DIR = path.join(import.meta.dirname, '..', '..', '.tmp', 'bench');
const WITH_ORIGIN = process.env.BENCH_ORIGIN === '1';
const GIT_LOG = process.env.BENCH_COUNT_GIT === '1' ? path.join(OUT_DIR, 'git.log') : undefined;

const CHATS = [FORECAST_CHAT, DATES_CHAT, PLAN_CHAT];
const SESSIONS = [README_SESSION, UNITS_SESSION, OFFLINE_SESSION];

/** A commit, an uncommitted file, and every third branch pushed to an origin made on first use. */
const prepareWithOrigin = (worktree: string, i: number): void => {
  // Worktrees sit at <repo>/.worktrees/task/<slug>.
  const repo = path.resolve(worktree, '..', '..', '..');
  const origin = path.join(path.dirname(repo), 'origin.git');
  if (!fs.existsSync(origin)) {
    git(path.dirname(repo), ['init', '-q', '--bare', '-b', 'main', origin]);
    git(repo, ['remote', 'add', 'origin', origin]);
    git(repo, ['push', '-q', 'origin', 'main']);
    git(repo, ['remote', 'set-head', 'origin', 'main']);
  }
  writeFiles(worktree, { [`change-${i}.ts`]: `export const v${i} = ${i};\n` });
  commit(worktree, `feat: change ${i}`);
  writeFiles(worktree, { [`wip-${i}.ts`]: `export const w${i} = ${i};\n` });
  if (i % 3 === 0) git(worktree, ['push', '-q', '-u', 'origin', `task/t${i}`]);
};

const benchTask = (i: number): DemoTask => {
  const base = {
    slug: `t${i}`,
    name: `Bench task ${i}`,
    prepare: (worktree: string) =>
      WITH_ORIGIN
        ? prepareWithOrigin(worktree, i)
        : fs.writeFileSync(path.join(worktree, `change-${i}.ts`), `export const v${i} = ${i};\n`),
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

/** Puts a git on PATH that logs each command to GIT_LOG before running the real one. */
const installGitCounter = (log: string): void => {
  const bin = path.join(path.dirname(log), 'git-counter');
  // The test worker inherits PATH from Playwright's runner, which loaded this file too.
  const rest = (process.env.PATH ?? '').split(path.delimiter).filter((dir) => dir !== bin);
  const real = execFileSync('sh', ['-c', 'command -v git'], {
    encoding: 'utf8',
    env: { ...process.env, PATH: rest.join(path.delimiter) },
  }).trim();
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(
    path.join(bin, 'git'),
    `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\nexec '${real}' "$@"\n`,
    { mode: 0o755 },
  );
  process.env.PATH = [bin, ...rest].join(path.delimiter);
};

const countLines = (file: string): number =>
  fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).length : 0;

type Row = Record<string, number | string>;
const rows: Row[] = [];

test.describe.configure({ mode: 'serial' });

if (GIT_LOG) installGitCounter(GIT_LOG);

for (const size of SIZES) {
  for (const view of VIEWS) {
    test(`${size} tasks, ${view}`, async () => {
      const tasks = Array.from({ length: size }, (_, i) => benchTask(i));
      const first = await launchShowcaseApp({ tasks, board: view === 'board' });
      let launchedAt = 0;
      const run = await first.restart('quit', () => {
        launchedAt = Date.now();
        // Only the restart's commands count, not seeding's or the first launch's.
        if (GIT_LOG) fs.writeFileSync(GIT_LOG, '');
      });
      try {
        const visibleMs = Date.now() - launchedAt;
        const { loafs, timeOrigin } = await collectLoafs(run.page, OBSERVE_MS);
        const navAt = timeOrigin - launchedAt;
        const durations = loafs.map((loaf) => loaf.duration);
        const last = loafs.at(-1);
        const main = await run.app.evaluate(() => process.cpuUsage());
        const gitCommands = GIT_LOG ? countLines(GIT_LOG) : undefined;
        // The app takes its PATH from the login shell; a shell profile that rebuilds
        // PATH drops the counting wrapper, and the count would read as zero.
        if (gitCommands === 0) throw new Error('No git command was counted: wrapper not on PATH?');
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
          ...(gitCommands !== undefined && {
            gitCommands,
            gitPerTask: Math.round((gitCommands / size) * 10) / 10,
          }),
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

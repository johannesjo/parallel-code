/**
 * What chats nobody sees cost, and what opening one for the first time costs.
 * Restores several long chats under the board or behind one task in focus mode,
 * and measures the renderer: startup, the first and second time a hidden chat is
 * opened, (from focus mode) the switch to side-by-side tiles, and a jump from the search
 * to the start of a chat.
 *
 * `cpuMs` is the renderer's CPU time, which a busy machine distorts less than the
 * blocked times; those are long animation frames, as in startup.spec.ts.
 *
 * BENCH_CHATS=8, BENCH_ENTRIES=600, BENCH_VIEWS=board,focus (defaults).
 * BENCH_PROFILE=1 also lists where the first opening's JavaScript time went.
 * Build the app first (`npm run compile && npm run build:mcp && npm run build:frontend`), then run
 * `npx playwright test --config scripts/bench/playwright.config.ts hidden-chats.spec.ts`.
 */
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { type ElectronApplication, type Page, test } from '@playwright/test';
import type { DemoChat } from '../showcase/chats';
import type { DemoTask } from '../showcase/demo-workspace';
import { launchShowcaseApp } from '../showcase/electron-app';
import { startProfile, summarizeProfile } from './profile-summary';

const CHATS = Number(process.env.BENCH_CHATS ?? 8);
const ENTRIES = Number(process.env.BENCH_ENTRIES ?? 600);
const VIEWS = (process.env.BENCH_VIEWS ?? 'board,focus').split(',') as ('board' | 'focus')[];
const PROFILE = process.env.BENCH_PROFILE === '1';
const OUT_DIR = path.join(import.meta.dirname, '..', '..', '.tmp', 'bench');
const LAST_ENTRY = 'History end.';
/** The main thread counts as settled after this long without a long frame. */
const QUIET_MS = 2500;

const CODE = Array.from({ length: 25 }, (_, i) => `const value${i} = compute(${i}); // step ${i}`);
const longAnswer = (i: number): string =>
  [
    `Round ${i}: I checked \`src/module-${i}.ts\` and found the issue.`,
    ...Array.from({ length: 4 }, () =>
      'The loader retries **without backoff**, and the cache key ignores the locale. '.repeat(4),
    ),
    '- The loader retries without backoff\n- The cache key ignores the locale',
    ['```ts', ...CODE, '```'].join('\n'),
    'Next I will update the tests and run them again.',
  ].join('\n\n');
const FILE = Array.from({ length: 40 }, (_, i) => `${i + 1}\tconst line${i} = load(${i});`);

/** One in ten entries is a long answer with code; the rest are calls and short answers. */
const history = (): DemoChat['history'] =>
  Array.from({ length: ENTRIES - 2 }, (_, i): DemoChat['history'][number] => {
    const file_path = `src/module-${i}.ts`;
    if (i % 10 === 0) return { text: longAnswer(i) };
    if (i % 10 === 5) return { text: `Short note ${i}.\n\nThe tests in \`src/\` pass.` };
    if (i % 3 === 0) return { tool: 'Read', input: { file_path }, result: FILE.join('\n') };
    if (i % 3 === 1) {
      const input = { file_path, old_string: CODE[0], new_string: CODE[1] };
      return { tool: 'Edit', input, result: 'The file has been updated.' };
    }
    return { tool: 'Bash', input: { command: 'npm test' }, result: FILE.join('\n') };
  }).concat({ text: LAST_ENTRY });

const benchTask = (i: number): DemoTask => ({
  slug: `t${i}`,
  name: `Bench task ${i}`,
  prepare: () => {},
  chat: { sessionId: randomUUID(), prompt: 'Work through the backlog', history: history() },
});

type LongFrame = { startTime: number; duration: number };
declare global {
  interface Window {
    benchLongFrames?: LongFrame[];
  }
}

/** Collects the long frames since navigation, for settle. */
const collectLongFrames = (page: Page): Promise<void> =>
  page.evaluate(() => {
    const frames: LongFrame[] = (window.benchLongFrames = []);
    new PerformanceObserver((list) => frames.push(...list.getEntries())).observe({
      type: 'long-animation-frame',
      buffered: true,
    });
  });

/** The long frames since `start`, once the main thread has been free for QUIET_MS. */
const settle = (page: Page, start = 0) =>
  page.evaluate(
    async ({ start, quietMs }) => {
      const frames = () => (window.benchLongFrames ?? []).filter((f) => f.startTime >= start);
      const end = (frame?: LongFrame) => (frame ? frame.startTime + frame.duration : 0);
      let busyUntil = performance.now();
      while (performance.now() - busyUntil < quietMs) {
        const asleep = performance.now();
        await new Promise((resolve) => setTimeout(resolve, 100));
        // A frame is only reported once it is over, which can take longer than quietMs.
        if (performance.now() - asleep > 200) busyUntil = performance.now();
        busyUntil = Math.max(busyUntil, end(frames().at(-1)));
      }
      const durations = frames().map((frame) => frame.duration);
      return {
        blockedMs: Math.round(durations.reduce((sum, ms) => sum + ms, 0)),
        longestMs: Math.round(Math.max(0, ...durations)),
        settledMs: Math.max(0, Math.round(end(frames().at(-1)) - start)),
      };
    },
    { start, quietMs: QUIET_MS },
  );

/**
 * Clicks `selector` in the page, then waits for a frame to paint, for the last entry of
 * `taskId`'s chat to show, and for the main thread to settle.
 */
const click = async (page: Page, selector: string, taskId: string) => {
  const { start, ...shown } = await page.evaluate(
    async ({ selector, taskId, lastEntry }) => {
      const painted = () =>
        new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve)));
      const target = document.querySelector<HTMLElement>(selector);
      if (!target) throw new Error(`Nothing to click at ${selector}`);
      const start = performance.now();
      target.click();
      await painted();
      const paintedMs = performance.now() - start;
      const shown = () => {
        const last = document.querySelector(
          `[data-task-id="${taskId}"] .chat-transcript > :last-child`,
        );
        if (!last?.textContent?.includes(lastEntry)) return false;
        const { top, height } = last.getBoundingClientRect();
        return (
          last.checkVisibility({ visibilityProperty: true }) &&
          height > 0 &&
          top > 0 &&
          top < innerHeight
        );
      };
      while (!shown()) {
        if (performance.now() - start > 60_000) throw new Error('The last entry never showed');
        await painted();
      }
      const shownMs = performance.now() - start;
      return { start, paintedMs: Math.round(paintedMs), shownMs: Math.round(shownMs) };
    },
    { selector, taskId, lastEntry: LAST_ENTRY },
  );
  const blocked = await settle(page, start);
  const entries = await page.locator(`[data-task-id="${taskId}"] .chat-transcript > *`).count();
  return { ...shown, ...blocked, entries };
};

/** Searches `taskId`'s chat for its first answer, as fast as a quick typist, and jumps to it. */
const jumpToStart = (page: Page, taskId: string) =>
  page.evaluate(async (taskId) => {
    const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    const task = document.querySelector(`[data-task-id="${taskId}"]`);
    const composer = task?.querySelector('.chat-conversation textarea');
    composer?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true }),
    );
    await wait(1000);
    const input = task?.querySelector<HTMLInputElement>('.chat-search-panel input');
    if (!input) throw new Error('The search did not open');
    input.value = 'Round 0:';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await wait(1000);
    const start = performance.now();
    task?.querySelector<HTMLElement>('.chat-search-results button')?.click();
    await new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve)));
    const shownMs = Math.round(performance.now() - start);
    const match = document.activeElement;
    const { top, bottom } = match?.getBoundingClientRect() ?? { top: 0, bottom: 0 };
    if (!match?.textContent?.includes('Round 0:') || bottom <= 0 || top >= innerHeight)
      throw new Error(
        `The jump did not reach the first answer: ${match?.className} from ${top} to ${bottom}`,
      );
    return { shownMs, entries: task?.querySelectorAll('.chat-transcript > *').length ?? 0 };
  }, taskId);

/** CPU time the app window's renderer process has used so far. */
const rendererCpuMs = (app: ElectronApplication): Promise<number> =>
  app.evaluate(({ app: electron, BrowserWindow }) => {
    const pid = BrowserWindow.getAllWindows()[0]?.webContents.getOSProcessId();
    const metric = electron.getAppMetrics().find((process) => process.pid === pid);
    return Math.round((metric?.cpu.cumulativeCPUUsage ?? 0) * 1000);
  });

const rows: Record<string, number | string>[] = [];

test.describe.configure({ mode: 'serial' });

for (const view of VIEWS) {
  test(`${CHATS} chats of ${ENTRIES} entries, ${view}`, async () => {
    const tasks = Array.from({ length: CHATS }, (_, i) => benchTask(i));
    const run = await launchShowcaseApp({
      tasks,
      board: view === 'board',
      focus: view === 'focus' ? 't0' : undefined,
    });
    const { app, page } = run;
    const measure = async (step: string, act: () => Promise<Record<string, number>>) => {
      const before = step === 'startup' ? 0 : await rendererCpuMs(app);
      const result = await act();
      rows.push({ view, step, ...result, cpuMs: (await rendererCpuMs(app)) - before });
    };
    const opener = (slug: string) =>
      view === 'board'
        ? `[data-board-card="task-${slug}"] .task-board-title`
        : `#sidebar-task-task-${slug}`;
    try {
      await page.waitForFunction(
        (count) => document.querySelectorAll('.chat-ui').length >= count,
        CHATS,
      );
      await collectLongFrames(page);
      await measure('startup', () => settle(page));
      const stop = PROFILE
        ? await startProfile(await page.context().newCDPSession(page))
        : undefined;
      await measure('first open', () => click(page, opener('t3'), 'task-t3'));
      if (stop) console.log(summarizeProfile(await stop(), 30));
      await measure('open another', () => click(page, opener('t5'), 'task-t5'));
      await measure('open again', () => click(page, opener('t3'), 'task-t3'));
      if (view === 'focus')
        await measure('to tiles', () => click(page, '[aria-label^="Tiles:"]', 'task-t3'));
      await measure('jump to start', () => jumpToStart(page, 'task-t3'));
    } finally {
      await run.close();
    }
  });
}

test.afterAll(() => {
  if (!rows.length) return;
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/:/g, '-');
  const file = path.join(OUT_DIR, `hidden-chats-${stamp}.json`);
  fs.writeFileSync(file, JSON.stringify(rows, null, 2));
  console.table(rows);
  console.log(`Results: ${file}`);
});

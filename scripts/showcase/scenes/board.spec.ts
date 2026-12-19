import * as path from 'node:path';
import { expect, test } from '@playwright/test';
import { DEMO_DIR } from '../demo-dir';
import { launchShowcaseApp, sendChatMessage } from '../electron-app';
import { DEMO_AGENT } from '../demo-workspace';
import { publishPrState } from '../pr-state';

const OUTPUT = path.join(import.meta.dirname, '..', '..', '..', '.tmp', 'showcase', 'board.png');

const PR = (n: number): string => `https://github.com/example/weather-app/pull/${n}`;

// The contrast task's agent without its spinner: it stops after the transcript
// and sits idle, which fills the Stopped lane.
const idleAgent = (slug: string, name: string): Record<string, unknown> => ({
  ...DEMO_AGENT,
  id: `demo-${slug}`,
  name,
  args: ['--transcript', path.join(DEMO_DIR, 'transcripts', `${slug}.ansi`)],
});

test('board: ten agents across every lane', async () => {
  // Pull requests the app would learn from GitHub: seeded here, their state sent below.
  const { app, page, close } = await launchShowcaseApp({
    board: true,
    miniCards: true,
    taskState: {
      'readme-setup': { prUrl: PR(40) },
      'rain-alerts': { prUrl: PR(43) },
      'dark-contrast': { agentDef: idleAgent('dark-contrast', 'Copilot CLI') },
    },
  });
  try {
    const card = (name: string) => page.locator('.task-board-card', { hasText: name });
    await card('Add a 5-day forecast view').getByRole('button').first().click();
    await sendChatMessage(page, 'five-day-forecast', 'Also show min/max temperature per day.');
    await expect(card('Add a 5-day forecast view')).toHaveClass(/state-active/);
    await expect(card('Fix dates a day off in Sydney')).toHaveClass(/state-needs_input/);
    await expect(card('Add a °C/°F toggle')).toHaveClass(/state-needs_input/);
    // A merged PR only counts as Done once git status confirms nothing is left
    // behind; the first poll skips tasks that just printed output, the next
    // one, 30 s later, reads them.
    for (const name of ['Document local setup', 'Rain alerts at 8 am']) {
      await expect(card(name)).toHaveClass(/state-ready/, { timeout: 45_000 });
    }
    await publishPrState(app, {
      slug: 'hourly-chart',
      prUrl: PR(42),
      state: { kind: 'running', passing: 3, pending: 2 },
    });
    await publishPrState(app, {
      slug: 'rain-alerts',
      prUrl: PR(43),
      state: { kind: 'ready', passing: 5 },
    });
    await publishPrState(app, { slug: 'readme-setup', prUrl: PR(40), state: { kind: 'merged' } });
    const lane = (title: string) =>
      page.locator('.task-board-lane', {
        has: page.locator('.task-board-lane-title', { hasText: title }),
      });
    await expect(lane('Done')).toContainText('Document local setup');
    await expect(lane('Ready to merge')).toContainText('Rain alerts at 8 am');
    // The idle agent only counts as stopped after 15 s without output.
    await expect(lane('Stopped')).toContainText('Fix contrast in the dark theme', {
      timeout: 30_000,
    });
    // The open task beside the board: scroll to the lanes the panel leaves room for.
    await page.locator('.task-board-lanes').evaluate((el) => el.scrollTo({ left: el.scrollWidth }));
    await page.mouse.move(0, 0);
    await page.waitForTimeout(500);
    await page.screenshot({ path: OUTPUT.replace('board.png', 'board-open.png') });
    // Every lane needs the full window width, so the open task gets its own still.
    await page.getByRole('button', { name: 'Close side panel' }).click();
    await expect(page.locator('.board-side-panel-close')).toHaveCount(0);
    await page.mouse.move(0, 0);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.waitForTimeout(500);
    await page.screenshot({ path: OUTPUT });
  } finally {
    await close();
  }
});

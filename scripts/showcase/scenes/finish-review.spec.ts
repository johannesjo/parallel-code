import * as path from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import {
  launchShowcaseApp,
  STEP_WINDOW,
  taskColumn,
  type ShowcaseApp,
  type WindowSize,
} from '../electron-app';
import { FINISH_MERGE_TASK, FINISH_REVIEW_PR, FINISH_REVIEW_TASK } from '../finish-review-seed';
import type { DemoTask } from '../demo-workspace';
import { ghStub } from '../gh-stub';
import { publishPrState } from '../pr-state';

const OUTPUT_DIR = path.join(import.meta.dirname, '..', '..', '..', '.tmp', 'showcase');

/** Opens Finish on a task whose PR is ready, with the file list folded. */
const openFinish = async (task: DemoTask, window?: WindowSize): Promise<ShowcaseApp> => {
  const launched = await launchShowcaseApp({
    tasks: [task],
    focus: 'rain-alerts',
    miniCards: true,
    ghStub: ghStub({ slug: 'rain-alerts', number: 43, title: 'Rain alerts at 8 am' }),
    window,
  });
  const { app, page } = launched;
  try {
    await publishPrState(app, {
      slug: 'rain-alerts',
      prUrl: FINISH_REVIEW_PR,
      state: { kind: 'ready', passing: 5 },
    });
    // Until the PR state lands the task shows a spinner, which reads as still working.
    await expect(
      taskColumn(page, 'rain-alerts').getByRole('img', { name: 'Ready to merge' }).first(),
    ).toBeVisible();
    await page
      .getByRole('button', { name: /^Finish/ })
      .first()
      .click();
    await expect(page.getByText('Finish task')).toBeVisible();
    // Fold the file list so the review and what follows share the first view.
    await page.getByText('Commits and changed files', { exact: false }).first().click();
    await expect(page.getByText('Could not load the pull request')).toHaveCount(0);
  } catch (error) {
    // A failed step would leave the app running for the next scene.
    await launched.close();
    throw error;
  }
  return launched;
};

const settle = async (page: Page): Promise<void> => {
  await page.mouse.move(0, 0);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.waitForTimeout(600);
};

test('finish review: scores, loose ends and the pull request', async () => {
  const { page, close } = await openFinish(FINISH_REVIEW_TASK);
  try {
    // The review is folded by default; open it to show the scores.
    await page.getByRole('button', { name: /^Review ·/ }).click();
    // Loose ends can be sent to the agent only once it has gone idle after its transcript.
    await expect(page.getByText(/Can't send yet/)).toHaveCount(0, { timeout: 30_000 });
    await settle(page);
    await page.screenshot({ path: path.join(OUTPUT_DIR, 'finish-review.png') });

    // The dialog body scrolls; show the pull request section below the review.
    await page.evaluate(() => {
      for (const el of document.querySelectorAll<HTMLElement>('*')) {
        if (el.scrollHeight > el.clientHeight + 40 && getComputedStyle(el).overflowY === 'auto')
          el.scrollTop = el.scrollHeight;
      }
    });
    await settle(page);
    await page.screenshot({ path: path.join(OUTPUT_DIR, 'finish-review-2.png') });
  } finally {
    await close();
  }
});

test('finish merge step: a clean review above the merge button', async () => {
  const { page, close } = await openFinish(FINISH_MERGE_TASK, STEP_WINDOW);
  try {
    // Folded, the review's one line sits above the pull request and the merge button.
    await expect(page.getByRole('button', { name: /^Review · \d+% · nothing open/ })).toBeVisible();
    await settle(page);
    await page.screenshot({ path: path.join(OUTPUT_DIR, 'step-merge.png') });
  } finally {
    await close();
  }
});

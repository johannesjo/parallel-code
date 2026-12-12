import * as path from 'node:path';
import { expect, test } from '@playwright/test';
import { launchShowcaseApp } from '../electron-app';
import { FINISH_REVIEW_PR, FINISH_REVIEW_TASK } from '../finish-review-seed';
import { ghStub } from '../gh-stub';
import { publishPrState } from '../pr-state';

const OUTPUT_DIR = path.join(import.meta.dirname, '..', '..', '..', '.tmp', 'showcase');

test('finish review: scores, loose ends and the pull request', async () => {
  const { app, page, close } = await launchShowcaseApp({
    tasks: [FINISH_REVIEW_TASK],
    focus: 'rain-alerts',
    miniCards: true,
    ghStub: ghStub({ slug: 'rain-alerts', number: 43, title: 'Rain alerts at 8 am' }),
  });
  try {
    await publishPrState(app, {
      slug: 'rain-alerts',
      prUrl: FINISH_REVIEW_PR,
      state: { kind: 'ready', passing: 5 },
    });
    await page
      .getByRole('button', { name: /^Finish/ })
      .first()
      .click();
    await expect(page.getByText('Finish task')).toBeVisible();
    // Fold the file list so the loose ends and the scores share the first view.
    await page.getByText('Commits and changed files', { exact: false }).first().click();
    // The review is folded by default; open it to show the scores.
    await page.getByRole('button', { name: /^Review ·/ }).click();
    await expect(page.getByText('Could not load the pull request')).toHaveCount(0);
    // Loose ends can be sent to the agent only once it has gone idle after its transcript.
    await expect(page.getByText(/Can't send yet/)).toHaveCount(0, { timeout: 30_000 });

    const settle = async (): Promise<void> => {
      await page.mouse.move(0, 0);
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await page.waitForTimeout(600);
    };
    await settle();
    await page.screenshot({ path: path.join(OUTPUT_DIR, 'finish-review.png') });

    // The dialog body scrolls; show the pull request section below the review.
    await page.evaluate(() => {
      for (const el of document.querySelectorAll<HTMLElement>('*')) {
        if (el.scrollHeight > el.clientHeight + 40 && getComputedStyle(el).overflowY === 'auto')
          el.scrollTop = el.scrollHeight;
      }
    });
    await settle();
    await page.screenshot({ path: path.join(OUTPUT_DIR, 'finish-review-2.png') });
  } finally {
    await close();
  }
});

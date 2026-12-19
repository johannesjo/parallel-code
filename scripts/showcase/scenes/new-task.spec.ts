import * as path from 'node:path';
import { expect, test } from '@playwright/test';
import { launchShowcaseApp, STEP_WINDOW } from '../electron-app';

const OUTPUT = path.join(
  import.meta.dirname,
  '..',
  '..',
  '..',
  '.tmp',
  'showcase',
  'step-start.png',
);

test('new task: a prompt with Claude Code picked, other tasks running', async () => {
  const { page, close } = await launchShowcaseApp({
    withTasks: true,
    focus: 'five-day-forecast',
    window: STEP_WINDOW,
  });
  try {
    await page
      .locator('.sidebar-panel')
      .getByRole('button', { name: 'New task', exact: true })
      .click();
    const prompt = page.getByPlaceholder('What should the agent work on?');
    // A task not yet in the sidebar, so the dialog reads as starting something new.
    await prompt.fill('Send a rain alert at 8 am when rain is likely today. No new dependency.');
    await page.getByRole('radio', { name: 'Claude Code' }).click();
    await expect(page.getByRole('radio', { name: 'Claude Code' })).toBeChecked();
    // Focus back in the prompt, where someone writing a task would be.
    await prompt.click();
    await page.mouse.move(0, 0);
    await page.waitForTimeout(600);
    await page.screenshot({ path: OUTPUT });
  } finally {
    await close();
  }
});

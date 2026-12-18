import * as path from 'node:path';
import { expect, test } from '@playwright/test';
import { launchShowcaseApp } from '../electron-app';

const OUT = path.join(
  import.meta.dirname,
  '..',
  '..',
  '..',
  '.tmp',
  'showcase',
  'project-plan.png',
);

test('project-plan: the plan and Project chat side by side', async () => {
  const { page, close } = await launchShowcaseApp({ board: true, projectPlan: true });
  try {
    await page.locator('.project-row').first().click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Plan', exact: true }).click();
    const card = (name: string) => page.locator('.plan-card', { hasText: name });
    await expect(card('Fix dates a day off in Sydney')).toBeVisible();
    // The sidebar would push the Done column off screen.
    await page.keyboard.press('Control+b');
    await expect(page.locator('.chat-took:visible')).toBeVisible();
    // Statuses on the cards follow the tasks' git and agent state, which settles after a poll.
    await expect(
      card('Fix dates a day off in Sydney').getByText('Needs input').first(),
    ).toBeVisible();
    await expect(card('Document local setup').getByText('Ready')).toBeVisible();
    await page.mouse.move(0, 0);
    await page.waitForTimeout(500);
    await page.screenshot({ path: OUT });
  } finally {
    await close();
  }
});

import * as path from 'node:path';
import { expect, test } from '@playwright/test';
import { DEMO_DIR, launchShowcaseApp } from '../electron-app';
import { seedArenaMatch } from '../arena-seed';

const OUTPUT = path.join(import.meta.dirname, '..', '..', '..', '.tmp', 'showcase', 'arena.png');

test('arena: three agents, one prompt, ready to pick a winner', async () => {
  const { page, statePath, close } = await launchShowcaseApp();
  try {
    // Written after launch, before the overlay opens: it reads the history on mount.
    seedArenaMatch(path.join(DEMO_DIR, 'weather-app'), path.dirname(statePath));
    await page.getByRole('button', { name: 'Arena' }).click();
    // Scoped to the overlay: each task's Prompt history button matches "history" too.
    const arena = page.getByRole('dialog', { name: 'AI Arena' });
    await arena.getByRole('button', { name: 'View match history' }).click();
    await page.locator('.arena-history-row').click();
    const results = page.locator('.arena-results');
    await expect(results.locator('.arena-result-column')).toHaveCount(3);
    await expect(results.getByText('FiveDay.tsx').first()).toBeVisible();
    await expect(results.getByRole('button', { name: 'Merge' })).toHaveCount(3);
    // Open all three outputs so the columns stay level and show what each agent said.
    for (const toggle of await results.getByRole('button', { name: 'Terminal output' }).all()) {
      await toggle.click();
    }
    await expect(results.locator('.arena-output-pre')).toHaveCount(3);
    await page.mouse.move(0, 0);
    await page.waitForTimeout(1500);
    await page.screenshot({ path: OUTPUT });
  } finally {
    await close();
  }
});

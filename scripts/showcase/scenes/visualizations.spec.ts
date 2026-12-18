import * as fs from 'node:fs';
import * as path from 'node:path';
import { expect, test } from '@playwright/test';
import { DEMO_DIR } from '../demo-dir';
import { launchShowcaseApp } from '../electron-app';
import { addSecondProject } from '../viz-second-project';

const OUT = path.join(import.meta.dirname, '..', '..', '..', '.tmp', 'showcase');
const VIEWS = [
  { name: 'Village', file: 'viz-village' },
  { name: 'Star map', file: 'viz-star-map' },
  { name: 'Star map 3D', file: 'viz-star-map-3d' },
  { name: 'Skyline', file: 'viz-skyline' },
  { name: 'Garden', file: 'viz-garden' },
] as const;

test('visualizations: one still per built-in view', async () => {
  test.setTimeout(300_000);
  const first = await launchShowcaseApp({ board: true });
  // A second project, added while the app is closed, gives Star map and Village
  // two suns and two hamlets.
  const { page, close } = await first.restart('quit', () =>
    addSecondProject(first.statePath, DEMO_DIR),
  );
  try {
    const card = (name: string) => page.locator('.task-board-card', { hasText: name });
    await expect(card('Rate-limit the forecast endpoint')).toHaveClass(/state-active/);
    await expect(card('Fix dates a day off in Sydney')).toHaveClass(/state-needs_input/);
    await expect(card('Require an API key header')).toHaveClass(/state-needs_input/);
    // The next git poll, 30 s after the first, marks committed tasks ready.
    for (const name of ['Rain alerts at 8 am', 'Write the OpenAPI spec']) {
      await expect(card(name)).toHaveClass(/state-ready/, { timeout: 60_000 });
    }
    // The board's toolbar has its own Visualizations button (the sidebar is hidden).
    await page.getByRole('button', { name: /^Visualizations: live map/ }).click();
    const picker = page.getByLabel('Visualization', { exact: true });
    await expect(picker).toBeVisible();
    // Build / Import / Remove / Close are view controls, not part of the picture.
    await page.addStyleTag({ content: '.viz-actions { visibility: hidden; }' });
    for (const { name, file } of VIEWS) {
      await picker.selectOption({ label: name });
      await expect(page.locator('.viz-frame')).toBeVisible();
      // Long enough for agents to move, beams to sweep and the page to settle.
      await page.waitForTimeout(9_000);
      await page.mouse.move(0, 0);
      const png = path.join(OUT, `${file}.png`);
      const noWebgl = page.frameLocator('.viz-frame').getByText('3D drawing is not available');
      if (await noWebgl.isVisible()) {
        // Headless Electron has no GPU; a still of the fallback notice is no hero shot.
        fs.rmSync(png, { force: true });
        test.info().annotations.push({ type: 'skipped', description: `${name}: no WebGL` });
        continue;
      }
      await page.screenshot({ path: png });
    }
  } finally {
    await close();
  }
});

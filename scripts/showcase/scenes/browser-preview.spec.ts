import * as path from 'node:path';
import { type ElectronApplication, expect, type Page, test } from '@playwright/test';
import { launchShowcaseApp } from '../electron-app';
import { PREVIEW_TASK, servePreview } from '../browser-preview-seed';

const OUTPUT = path.join(
  import.meta.dirname,
  '..',
  '..',
  '..',
  '.tmp',
  'showcase',
  'browser-preview.png',
);
const TARGET = '.day:nth-child(4) .rain';

/** Runs `action` against the browser preview's page, the window's only native child view. */
type GuestAction = 'hover' | 'click' | 'capture';
const guest = (app: ElectronApplication, action: GuestAction): Promise<string> =>
  app.evaluate(
    async ({ BrowserWindow }, [what, selector]) => {
      const view = BrowserWindow.getAllWindows()[0].contentView.children[0] as unknown as {
        webContents: Electron.WebContents;
      };
      const wc = view.webContents;
      if (what === 'capture') return (await wc.capturePage()).toDataURL();
      const rect = (await wc.executeJavaScript(
        `(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
      )) as { x: number; y: number };
      const at = { x: Math.round(rect.x), y: Math.round(rect.y) };
      wc.sendInputEvent({ type: 'mouseMove', ...at });
      if (what === 'click') {
        wc.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...at });
        wc.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...at });
      }
      return '';
    },
    [action, TARGET],
  );

/**
 * Headless captures leave out native views, so the page is pasted over the
 * viewport as an image: it is the page's own rendering, picker highlight included.
 */
const showPageSnapshot = (page: Page, dataUrl: string): Promise<void> =>
  page.locator('.task-browser-viewport').evaluate((viewport, src) => {
    const img = document.createElement('img');
    img.src = src;
    img.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;object-fit:fill';
    viewport.style.position = 'relative';
    viewport.append(img);
  }, dataUrl);

test('browser preview: point at the element, tell the agent what to fix', async () => {
  const server = await servePreview();
  try {
    const { app, page, close } = await launchShowcaseApp({
      tasks: [PREVIEW_TASK],
      focus: 'five-day-forecast',
    });
    try {
      // The task column's rounded corner clips the viewport's last pixel, and the
      // app then hides the native page; a small inset keeps it inside.
      await page.addStyleTag({ content: '.task-browser-viewport { margin: 0 8px 8px 0; }' });
      await expect(page.getByRole('button', { name: 'Pick element' })).toBeEnabled();
      await expect
        .poll(() => guest(app, 'capture').then((url) => url.length))
        .toBeGreaterThan(5000);
      await page.getByRole('button', { name: 'Pick element' }).click();
      await guest(app, 'hover');
      await page.waitForTimeout(500);
      const hovered = await guest(app, 'capture');
      await guest(app, 'click');
      await page.waitForTimeout(1000);
      // The reference lands in the draft; the instruction goes above it.
      const composer = page.getByRole('combobox', { name: 'Message Claude' });
      await expect(composer).toHaveValue(/Selected browser element/);
      const reference = await composer.inputValue();
      await composer.fill(`The rain chance is too small to read. Make it larger.\n\n${reference}`);
      // The filled draft keeps the scroll position of its end.
      await composer.evaluate((el) => {
        el.scrollTop = 0;
      });
      await showPageSnapshot(page, hovered);
      // The side cards fill from git once the task has loaded; the shot shows their edge.
      await expect(page.getByText('No conflicts with main')).toBeVisible({ timeout: 30_000 });
      await expect(page.getByRole('region', { name: 'Diff size' })).toBeVisible();
      await page.mouse.move(0, 0);
      await page.screenshot({ path: OUTPUT });
    } finally {
      await close();
    }
  } finally {
    // Also when the launch fails, so port PREVIEW_PORT is free for the next run.
    server.close();
  }
});

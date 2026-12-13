import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { htmlNeedsScripts } from './html-scripts.js';

let dir: string | undefined;
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

function page(name: string, content: string): string {
  dir ??= mkdtempSync(path.join(tmpdir(), 'html-scripts-'));
  const file = path.join(dir, name);
  writeFileSync(file, content);
  return file;
}

describe('htmlNeedsScripts', () => {
  it('says yes for a page its script builds', async () => {
    const file = page(
      'recap.html',
      '<!DOCTYPE html><body><main id="app"></main><script>render()</script>',
    );
    expect(await htmlNeedsScripts(file)).toBe(true);
  });

  it('says yes for an external script, in any case', async () => {
    expect(await htmlNeedsScripts(page('a.htm', '<html><SCRIPT src="x.js"></SCRIPT>'))).toBe(true);
  });

  it('says no for a static page', async () => {
    const file = page(
      'static.html',
      '<!DOCTYPE html><body><p>No <code>&lt;script&gt;</code> here</p>',
    );
    expect(await htmlNeedsScripts(file)).toBe(false);
  });

  it.skipIf(process.platform === 'win32')(
    'refuses a link named .html to another file',
    async () => {
      const secret = page('secret.txt', '<script>');
      const link = page('decoy.html', '');
      rmSync(link);
      symlinkSync(secret, link);
      await expect(htmlNeedsScripts(link)).rejects.toThrow(/HTML/);
    },
  );

  it('refuses anything but an HTML file', async () => {
    await expect(htmlNeedsScripts(page('notes.md', '<script></script>'))).rejects.toThrow(/HTML/);
  });
});

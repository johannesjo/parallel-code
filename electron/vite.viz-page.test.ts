import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bundleVizPage, vizPagePlugin } from './vite.viz-page';

let dir = '';
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'viz-page-'));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

async function fixture(files: Record<string, string>): Promise<string> {
  for (const [name, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(dir, name)), { recursive: true });
    await writeFile(path.join(dir, name), text);
  }
  return path.join(dir, 'page.html');
}

const page = '<html><body><script src="main.ts"></script></body></html>';

describe('bundleVizPage', () => {
  it('replaces the script tag with the script and its imports written inline', async () => {
    const html = await fixture({
      'page.html': page,
      'main.ts': "import { word } from './word'; document.title = word;",
      'word.ts': "export const word = 'ZEBRA_MARKER';",
    });
    const result = await bundleVizPage(html);
    expect(result.html).not.toContain('src=');
    expect(result.html).toMatch(/^<html><body><script>.*<\/script><\/body><\/html>$/s);
    expect(result.html).toContain('ZEBRA_MARKER');
  });

  it('lists the page and every file it was made from', async () => {
    const html = await fixture({
      'page.html': page,
      'main.ts': "import './a'; import './sub/b';",
      'a.ts': 'export {};',
      'sub/b.ts': 'export {};',
    });
    const { inputs } = await bundleVizPage(html);
    expect(inputs.sort()).toEqual(
      [html, ...['main.ts', 'a.ts', 'sub/b.ts'].map((f) => path.join(dir, f))].sort(),
    );
  });

  it('escapes a closing script tag in the code', async () => {
    const html = await fixture({
      'page.html': page,
      'main.ts': "document.body.append('</script><b>');",
    });
    const result = await bundleVizPage(html);
    expect(result.html.match(/<\/script/gi)).toHaveLength(1);
  });

  it('keeps a dollar sign in the code as it is', async () => {
    const html = await fixture({ 'page.html': page, 'main.ts': "document.title = '$&$1';" });
    expect((await bundleVizPage(html)).html).toContain('$&$1');
  });

  it('rejects a page with no script tag', async () => {
    const html = await fixture({ 'page.html': '<html></html>' });
    await expect(bundleVizPage(html)).rejects.toThrow(/no <script src/);
  });

  it('rejects code containing an HTML comment opener', async () => {
    const html = await fixture({ 'page.html': page, 'main.ts': "document.title = '<!--';" });
    await expect(bundleVizPage(html)).rejects.toThrow(/<!--/);
  });
});

describe('vizPagePlugin', () => {
  const load = (id: string, addWatchFile = vi.fn()) => {
    const hook = vizPagePlugin().load;
    if (typeof hook !== 'function') throw new Error('Expected a load function');
    return hook.call({ addWatchFile } as never, id);
  };

  it('answers a ?viz-page import with the page as the default export', async () => {
    const html = await fixture({ 'page.html': page, 'main.ts': 'export {};' });
    const addWatchFile = vi.fn();
    const code = await load(`${html}?viz-page`, addWatchFile);
    expect(code).toMatch(/^export default "<html>.*<\/html>";$/s);
    expect(addWatchFile).toHaveBeenCalledWith(html);
    expect(addWatchFile).toHaveBeenCalledWith(path.join(dir, 'main.ts'));
  });

  it('leaves other imports alone', async () => {
    expect(await load('/some/file.html')).toBeNull();
  });

  it('has the dev server reload the page when a file it was bundled from changes', async () => {
    const html = await fixture({
      'page.html': page,
      'main.ts': "import { word } from './word'; document.title = word;",
      'word.ts': "export const word = 'a';",
      'other.ts': 'export {};',
    });
    const plugin = vizPagePlugin();
    const { load: loadPage, hotUpdate } = plugin;
    if (typeof loadPage !== 'function' || typeof hotUpdate !== 'function')
      throw new Error('Expected load and hotUpdate functions');
    await loadPage.call({ addWatchFile: vi.fn() } as never, `${html}?viz-page`);
    // The dev server's own record of the page, kept under its HTML file.
    const pageModule = { id: `${html}?viz-page` };
    const getModulesByFile = (file: string) =>
      file === html.replaceAll('\\', '/') ? new Set([pageModule]) : undefined;
    const changed = (name: string, modules: unknown[] = []) =>
      hotUpdate.call(
        { environment: { moduleGraph: { getModulesByFile } } } as never,
        { file: path.join(dir, name).replaceAll('\\', '/'), modules } as never,
      );
    expect(changed('word.ts')).toEqual([pageModule]);
    const own = { id: 'main' };
    expect(changed('main.ts', [own])).toEqual([own, pageModule]);
    // Not part of the page: left to the dev server.
    expect(changed('other.ts', [own])).toBeUndefined();
  });
});

describe('the Star map 3D page', () => {
  it('is one self-contained HTML text under 1 MB', async () => {
    const { html } = await bundleVizPage(
      path.resolve(__dirname, '../src/viz/star-map-3d/page.html'),
    );
    expect(html.match(/<script\b[^>]*>/gi)).toEqual(['<script>']);
    expect(html).not.toMatch(/<script[^>]*\ssrc=/i);
    expect(html).not.toMatch(/\bimport\s*\(/);
    expect(Buffer.byteLength(html)).toBeLessThan(1_000_000);
  });
});

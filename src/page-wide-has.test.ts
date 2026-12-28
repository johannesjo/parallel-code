import { globSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// `body:has(…)` asks about the whole page, so the browser answers it again after
// every change anywhere in it, searching every element when nothing matches. With
// several agents writing, that took most of the main thread. Set an attribute on
// <html> instead, as `src/lib/window-frame.ts` does.
const PAGE_WIDE = /(?<![\w-])(?::root|html|body|\.app-shell)(?![\w-])[^\s,{>+~]*:has\(/g;

const withoutComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');

describe('desktop stylesheets', () => {
  const files = globSync('**/*.css', { cwd: __dirname }).filter((f) => !f.startsWith('remote'));

  it('are found', () => {
    expect(files).toContain('styles.css');
    expect(files.length).toBeGreaterThan(10);
  });

  it('recognise a page-wide :has()', () => {
    expect(':root:has(.a):not(:has(.b)) {'.match(PAGE_WIDE)).toHaveLength(1);
    expect("html[data-look^='clean'] .card:has(.a) {".match(PAGE_WIDE)).toBeNull();
    expect('.prompt-peek-body:has(> .a) {'.match(PAGE_WIDE)).toBeNull();
  });

  it.each(files)('%s asks nothing about the whole page with :has()', (file) => {
    const css = withoutComments(readFileSync(resolve(__dirname, file), 'utf8'));
    expect(css.match(PAGE_WIDE) ?? []).toEqual([]);
  });
});

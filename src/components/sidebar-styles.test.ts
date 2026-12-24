import { readFileSync } from 'fs';
import { resolve } from 'path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(resolve(__dirname, 'sidebar.css'), 'utf8');

describe('sidebar icon buttons', () => {
  it.each(['.sidebar-projects-header', '.project-row-item'])(
    'have a 24px target in %s',
    (container) => {
      const rule = css.match(/\n:is\(([^)]*)\) \.icon-btn \{([^}]*)\}/);
      expect(rule?.[1].split(', ')).toContain(container);
      expect(rule?.[2]).toMatch(/\bwidth: 24px;/);
      expect(rule?.[2]).toMatch(/\bheight: 24px;/);
    },
  );

  it("show a project's actions to the pointer and to the keyboard", () => {
    expect(css).toMatch(/\.project-row-actions \{[^}]*opacity: 0;/);
    expect(css).toMatch(
      /\.project-row-item:is\(\s*:hover,\s*:has\(:focus-visible\)[^{]*\.project-row-actions \{\s*opacity: 1;/,
    );
  });
});

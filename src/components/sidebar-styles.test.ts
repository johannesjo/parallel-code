import { readFileSync } from 'fs';
import { resolve } from 'path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(resolve(__dirname, '../styles.css'), 'utf8');

describe('sidebar icon buttons', () => {
  it.each(['.sidebar-attention-tray-header', '.sidebar-projects-header', '.project-row-item'])(
    'have a 24px target in %s',
    (container) => {
      const rule = css.match(/\n:is\(([^)]*)\) \.icon-btn \{([^}]*)\}/);
      expect(rule?.[1].split(', ')).toContain(container);
      expect(rule?.[2]).toMatch(/\bwidth: 24px;/);
      expect(rule?.[2]).toMatch(/\bheight: 24px;/);
    },
  );

  it("show a project's menu button to the pointer and to the keyboard", () => {
    expect(css).toMatch(/\.project-row-item \.icon-btn \{[^}]*opacity: 0;/);
    expect(css).toMatch(
      /\.project-row-item:is\(:hover, :has\(:focus-visible\)[^{]*\.icon-btn \{\s*opacity: 1;/,
    );
  });
});

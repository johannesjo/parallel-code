import { readFileSync } from 'fs';
import { resolve } from 'path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(resolve(__dirname, '../styles.css'), 'utf8');
const nav = readFileSync(resolve(__dirname, 'CommitNavBar.tsx'), 'utf8');
const BOX = 18;
const BORDER = 1;

/** How far a button's target reaches past its box on each side. */
function reach(selector: string) {
  const rule = css.match(new RegExp(`\\${selector}::before\\s*\\{\\s*inset:\\s*([^;]+);`));
  expect(rule, `no inset for ${selector}`).not.toBeNull();
  const [top, right, bottom, left] = (rule?.[1] ?? '')
    .split(' ')
    .map((side) => -parseFloat(side) - BORDER);
  return { top, right, bottom, left };
}

describe('compact commit navigation', () => {
  it('gives Previous and Next 24px targets that leave their neighbours alone', () => {
    expect(nav).toContain(`compact() ? '${BOX}px'`);
    const previous = reach('.commit-nav-previous');
    const next = reach('.commit-nav-next');
    for (const side of [previous, next]) {
      expect(BOX + side.top + side.bottom).toBeGreaterThanOrEqual(24);
      expect(BOX + side.left + side.right).toBeGreaterThanOrEqual(24);
    }

    const gap = Number(nav.match(/gap: compact\(\) \? '(\d+)px'/)?.[1]);
    const margin = Number(css.match(/\.commit-nav-next \{\s*margin-right: (\d+)px/)?.[1]);
    expect(previous.right + next.left).toBeLessThanOrEqual(gap);
    expect(next.right).toBeLessThanOrEqual(gap + margin);
  });
});

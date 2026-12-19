import { readFileSync } from 'fs';
import { resolve } from 'path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(resolve(__dirname, '../styles.css'), 'utf8');
const indicators = readFileSync(resolve(__dirname, 'FocusModeTaskIndicators.tsx'), 'utf8');

describe('focus-mode task indicator strip (#212 item 5)', () => {
  it('pins the compact pill counter so a long name can only ellipsize, never wrap it', () => {
    // A bare text node inside the inline-flex pill shrinks proportionally
    // with the name and, having normal white-space, wraps onto several lines
    // once the pill hits its 180px cap. The counter span pins itself instead:
    // flex:none + nowrap keeps it on one line and hands all shrinking to the
    // name span (which ellipsizes via min-width:0 on .focus-mode-task-indicator-name).
    const countRule = css.match(/\.focus-mode-task-indicator-count\s*\{([^}]*)\}/);
    expect(countRule).not.toBeNull();
    expect(countRule?.[1]).toMatch(/flex:\s*none/);
    expect(countRule?.[1]).toMatch(/white-space:\s*nowrap/);

    // The name span keeps the shrink side of the deal.
    const nameRule = css.match(/\.focus-mode-task-indicator-name\s*\{([^}]*)\}/);
    expect(nameRule).not.toBeNull();
    expect(nameRule?.[1]).toMatch(/min-width:\s*0/);
    expect(nameRule?.[1]).toMatch(/text-overflow:\s*ellipsis/);

    // The pill caps at 180px so the pair stays inside the title bar's
    // reserved padding.
    const pillRule = css.match(/\.focus-mode-task-indicator\s*\{([^}]*)\}/);
    expect(pillRule).not.toBeNull();
    expect(pillRule?.[1]).toMatch(/max-width:\s*180px/);
    expect(pillRule?.[1]).toMatch(/min-width:\s*0/);
  });

  it('emits the name and counter spans from the compact pill', () => {
    expect(indicators).toMatch(
      /class="focus-mode-task-indicator active focus-mode-task-indicator-compact"/,
    );
    expect(indicators).toMatch(/class="focus-mode-task-indicator-name"/);
    expect(indicators).toMatch(/class="focus-mode-task-indicator-count"/);
  });

  it('widens the compact pill past 180px and clips overflow for long names + attention', () => {
    const compactRule = css.match(/\.focus-mode-task-indicator-compact\s*\{([^}]*)\}/);
    expect(compactRule).not.toBeNull();
    expect(compactRule?.[1]).toMatch(/max-width:\s*min\(360px,\s*100%\)/);
    expect(compactRule?.[1]).toMatch(/overflow:\s*hidden/);
  });

  it('pins the attention hint like the counter, in the needs-you hue', () => {
    // The hint is a flex item of the compact pill too: flex:none +
    // nowrap keeps it whole and hands all shrinking to the name span.
    const attentionRule = css.match(/\.focus-mode-task-indicator-attention\s*\{([^}]*)\}/);
    expect(attentionRule).not.toBeNull();
    expect(attentionRule?.[1]).toMatch(/flex:\s*none/);
    expect(attentionRule?.[1]).toMatch(/white-space:\s*nowrap/);
    expect(attentionRule?.[1]).toMatch(/color:\s*var\(--warning\)/);

    expect(indicators).toMatch(/class="focus-mode-task-indicator-attention"/);
  });
});

import { readFileSync } from 'fs';
import { resolve } from 'path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(resolve(__dirname, './documents.css'), 'utf8');
const appCss = readFileSync(resolve(__dirname, '../styles.css'), 'utf8');

/** The declarations of one top-level rule, by its exact selector. */
function rule(selector: string): string {
  const start = css.indexOf(`\n${selector} {`);
  expect(start, `no rule for ${selector}`).toBeGreaterThanOrEqual(0);
  return css.slice(start, css.indexOf('}', start));
}

/* The annotation popover opens on hover, so the path from the marker to the
   panel is part of its behaviour: these guard the two rules that make the
   panel reachable with a mouse at all. */
describe('annotation popover styles', () => {
  it('contains authored stacking contexts below workspace controls in every viewer', () => {
    expect(rule('.docws-content')).toMatch(/isolation:\s*isolate/);
  });

  it('floats the popover over the window, placed by the marker with nothing to cross', () => {
    const pop = rule('.docws-marker-pop');

    // Fixed, so a page element clipping its overflow cannot trap it; the
    // marker sets top and right from the symbol's on-screen position.
    expect(pop).toMatch(/position:\s*fixed/);
    expect(pop).toMatch(/z-index:\s*var\(--docws-floating-z\)/);
    expect(pop).not.toMatch(/top:/);
    expect(pop).not.toMatch(/margin-top:/);
  });

  it('holds the popover open briefly after the pointer leaves, but not long', () => {
    const pop = rule('.docws-marker-pop');

    // The grace lets a pointer that cuts the corner get back in; while it runs
    // the panel is still a hit target over the prose, so it stays short.
    const grace = pop.match(/visibility 0s linear (\d*\.?\d+)s/);
    expect(grace, 'popover has no delayed visibility').not.toBeNull();
    expect(Number(grace?.[1])).toBeGreaterThan(0);
    expect(Number(grace?.[1])).toBeLessThanOrEqual(0.25);
  });

  it('lets the timestamp give way so the buttons beside it keep their row', () => {
    const time = rule('.docws-bubble-time');

    expect(time).toMatch(/min-width:\s*0/);
    expect(time).toMatch(/text-overflow:\s*ellipsis/);
  });
});

/* A page's CSS is scoped to the element standing in for its body and can
   restyle that element, `contain` included, so the containment that keeps
   the page's fixed elements inside the viewer sits on the frame around it. */
describe('page containment', () => {
  it('contains a page on the frame its own CSS cannot select', () => {
    expect(rule('.docws-page-frame')).toMatch(/contain:\s*layout/);
    expect(rule('.docws-page-body')).not.toMatch(/contain:/);
  });

  // A formatting context of its own would keep the body's margin apart from
  // its first child's, so a page's first heading would sit lower than a browser puts it.
  it('grows the body to hold its floats, as a browser lets its background cover them', () => {
    expect(rule('.docws-page-body::after')).toMatch(/clear:\s*both/);
    expect(rule('.docws-page-body')).not.toMatch(/display:|overflow:|contain:/);
  });

  // The slot that hides the viewer during an inline review sits between the
  // column and the page; without this the page stops short of the pane's
  // bottom and leaves an empty strip below it.
  it('passes the column height through the viewer slot to the page', () => {
    const slot = rule('.docws-doc.is-page > .docws-viewer-slot:not([hidden])');
    expect(slot).toMatch(/display:\s*flex/);
    expect(slot).toMatch(/flex:\s*1/);
    expect(slot).toMatch(/flex-direction:\s*column/);
    expect(rule('.docws-doc.is-page .docws-page')).toMatch(/flex:\s*1/);
  });
});

/* The viewer carries the app's dialog prose classes, and that style has a
   width cap of its own. Full width is the column's choice, so the cap must
   not come back through the prose. */
describe('document width', () => {
  it('lets the prose fill the column, which alone sets the reading measure', () => {
    expect(rule('.docws-doc')).toMatch(/max-width:\s*800px/);
    expect(rule('.docws-doc.is-full-width')).toMatch(/max-width:\s*none/);
    expect(rule('.docws-doc .docws-content')).toMatch(/max-width:\s*none/);
  });

  it('keeps a comment marker inside the column padding, so it never widens the page', () => {
    // A marker past the padding overflows any pane narrower than the column,
    // and the whole document gains a horizontal scrollbar.
    const px = (value: string | undefined) => Number(value?.replace('px', ''));
    const padding = px(rule('.docws-doc').match(/padding:\s*\S+\s+(\S+)/)?.[1]);
    const blockBleed = -px(
      rule('.docws-content:not(.docws-page) .doc-block').match(/margin:\s*0\s+(\S+);/)?.[1],
    );
    const markerOffset = -px(
      rule('.docws-content:not(.docws-page) .docws-marker').match(/right:\s*(\S+);/)?.[1],
    );

    expect(blockBleed + markerOffset).toBeLessThanOrEqual(padding);
  });
});

describe('block actions', () => {
  it('shows no tooltip below its labels', () => {
    // The bar already reads its labels; a tooltip below it would cover the
    // passage the user just selected.
    expect(css).not.toMatch(/\.docws-block-action::after/);
  });
});

describe('header drag region', () => {
  // The document actions share the draggable header, so a click on the
  // "N resolved" label must toggle it rather than start a window drag.
  it('carves labels out of the window drag region along with the controls', () => {
    expect(css).toMatch(/\.docws-header label,[^{]*\{[^}]*-webkit-app-region:\s*no-drag/);
  });
});

describe('rail and toolbar layout', () => {
  it('keeps document actions and window controls on one row', () => {
    for (const selector of ['.docws-header', '.docws-toolbar', '.docws-header-actions']) {
      expect(rule(selector)).toMatch(/display:\s*flex/);
      expect(rule(selector)).not.toMatch(/flex-wrap:\s*wrap/);
    }
  });

  it('hides the agent tab instead of unmounting it', () => {
    expect(rule('.docws-agent-tab.is-hidden')).toMatch(/display:\s*none/);
  });
});

/* The workspace fills a tile and carries the same rounded frame as coding tasks. */
describe('workspace frame', () => {
  it('fills its tile and rounds it like a task column', () => {
    const ws = rule('.docws-workspace');

    expect(ws).toMatch(/position:\s*relative/);
    expect(ws).toMatch(/height:\s*100%/);
    expect(ws).not.toMatch(/inset:/);
    expect(ws).toMatch(/border-radius:\s*var\(--radius-lg\)/);
    expect(ws).toMatch(/border:\s*1px solid var\(--border\)/);
  });
});

/* documents.css loads only with the lazy workspace panel. Without this rule the
   task strip's wrapper grows to its full content width, so <main> scrolls
   instead of the strip and focus mode renders off-screen. */
describe('task workspace styles', () => {
  it('keeps the task workspace rule in the eagerly loaded app stylesheet', () => {
    const start = appCss.indexOf('\n.task-workspace {');
    expect(start, 'no .task-workspace rule in styles.css').toBeGreaterThanOrEqual(0);
    expect(appCss.slice(start, appCss.indexOf('}', start))).toMatch(/min-width:\s*0/);
    expect(css).not.toContain('.task-workspace');
  });
});

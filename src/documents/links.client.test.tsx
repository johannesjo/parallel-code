import { describe, expect, it } from 'vitest';
import { findAnchorTarget } from './links';

function rendered(html: string): HTMLElement {
  const container = document.createElement('div');
  container.innerHTML = html;
  return container;
}

describe('findAnchorTarget', () => {
  // Rendered Markdown keeps its ids under DOMPurify's prefix, as GitHub's does.
  it('finds the prefixed id rendered Markdown gives an anchor', () => {
    const doc = rendered(
      '<p><a href="#faq">FAQ</a></p><h3 id="user-content-setup-steps">How to set it up</h3><a id="user-content-faq"></a>',
    );
    expect(findAnchorTarget(doc, 'faq')?.id).toBe('user-content-faq');
    expect(findAnchorTarget(doc, 'setup-steps')?.id).toBe('user-content-setup-steps');
    expect(findAnchorTarget(doc, 'user-content-faq')?.id).toBe('user-content-faq');
  });

  it('prefers an id as written, which is what an HTML page keeps', () => {
    const doc = rendered('<div id="user-content-faq"></div><section id="faq"></section>');
    expect(findAnchorTarget(doc, 'faq')?.tagName).toBe('SECTION');
  });

  it('falls back to the heading whose slug matches, and else finds nothing', () => {
    const doc = rendered('<h2>Getting Started</h2>');
    expect(findAnchorTarget(doc, 'getting-started')?.tagName).toBe('H2');
    expect(findAnchorTarget(doc, 'missing')).toBeNull();
  });
});

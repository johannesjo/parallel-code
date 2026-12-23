import { describe, expect, it } from 'vitest';
import { followPrefixedIds, markdownClasses, textOnlyStyle } from './sanitize';

describe('textOnlyStyle', () => {
  it('keeps the colour spans code highlighting is made of', () => {
    const style = 'color:var(--code-keyword, #ff959d)';
    expect(textOnlyStyle(style)).toBe(style);
  });

  it('keeps text styling and drops everything that places or sizes markup', () => {
    expect(
      textOnlyStyle(
        'position: fixed; inset: 0; z-index: 99999; color: rgb(255, 0, 0); font-weight: bold; transform: scale(9)',
      ),
    ).toBe('color:rgb(255, 0, 0);font-weight:bold');
  });

  it('drops a style that only lays out', () => {
    expect(textOnlyStyle('position:absolute;top:0;left:0;pointer-events:none')).toBe('');
  });

  it('drops values that could load or escape a declaration', () => {
    expect(textOnlyStyle('background-color: url(https://example.com/x)')).toBe('');
    expect(textOnlyStyle('color: red !important')).toBe('');
    expect(textOnlyStyle('color: "red"')).toBe('');
    expect(textOnlyStyle('color: burlywood')).toBe('color:burlywood');
  });

  it('does not read a property name spelled with escapes as a colour', () => {
    expect(textOnlyStyle('\\63 olor: red; \\70 osition: fixed')).toBe('');
  });
});

describe('markdownClasses', () => {
  it("keeps the renderers' own classes and drops the app's", () => {
    expect(markdownClasses('dialog-overlay mermaid-lightbox shiki-block')).toBe('shiki-block');
    expect(markdownClasses(' mermaid-block\tmd-table-scroll ')).toBe(
      'mermaid-block md-table-scroll',
    );
    expect(markdownClasses('viz-overlay task-board language-sh')).toBe('');
  });
});

describe('followPrefixedIds', () => {
  const svg = (localName: string) => ({ namespaceURI: 'http://www.w3.org/2000/svg', localName });
  const html = (localName: string) => ({ namespaceURI: 'http://www.w3.org/1999/xhtml', localName });

  it("points an inline SVG's references at the prefixed ids of its parts", () => {
    expect(followPrefixedIds(svg('path'), 'marker-end', 'url(#arrow)')).toBe(
      'url(#user-content-arrow)',
    );
    expect(followPrefixedIds(svg('rect'), 'fill', `URL( "#glow" ) url('#g') red`)).toBe(
      `URL( "#user-content-glow" ) url('#user-content-g') red`,
    );
    expect(followPrefixedIds(svg('textpath'), 'href', '#curve')).toBe('#user-content-curve');
    expect(followPrefixedIds(svg('lineargradient'), 'xlink:href', '#base')).toBe(
      '#user-content-base',
    );
  });

  // DOMPurify leaves an id that already starts with the prefix as it is.
  it('leaves a reference to an id that already has the prefix', () => {
    expect(followPrefixedIds(svg('path'), 'clip-path', 'url(#user-content-c)')).toBe(
      'url(#user-content-c)',
    );
    expect(followPrefixedIds(svg('mpath'), 'href', '#user-content-route')).toBe(
      '#user-content-route',
    );
  });

  it('leaves links, other documents and HTML as they are', () => {
    expect(followPrefixedIds(svg('a'), 'href', '#faq')).toBe('#faq');
    expect(followPrefixedIds(html('a'), 'href', '#faq')).toBe('#faq');
    expect(followPrefixedIds(svg('image'), 'href', 'pic.svg#icon')).toBe('pic.svg#icon');
    expect(followPrefixedIds(svg('rect'), 'fill', 'url(sprites.svg#g)')).toBe('url(sprites.svg#g)');
    expect(followPrefixedIds(html('span'), 'title', 'url(#arrow)')).toBe('url(#arrow)');
  });
});

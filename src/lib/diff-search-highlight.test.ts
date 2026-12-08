import { describe, expect, it } from 'vitest';
import { highlightSearchInHtml } from './diff-search-highlight';

const mark = (html: string, query: string) => highlightSearchInHtml(html, query, '<mark>');
const span = (text: string) => `<span style="color:#f00">${text}</span>`;

describe('highlightSearchInHtml', () => {
  it('marks matches in plain and colored text, ignoring case', () => {
    expect(mark(`${span('const')} Foo = foo;`, 'foo')).toBe(
      `${span('const')} <mark>Foo</mark> = <mark>foo</mark>;`,
    );
  });

  it('never matches inside markup or splits an escaped character', () => {
    expect(mark(span('a &gt; b'), 'gt')).toBe(span('a &gt; b'));
    expect(mark(span('a &gt; b'), 'color')).toBe(span('a &gt; b'));
  });

  it('matches the characters a line shows, escaped ones included', () => {
    expect(mark(span('if (a &lt; b &amp;&amp; c)'), '< b &&')).toBe(
      span('if (a <mark>&lt; b &amp;&amp;</mark> c)'),
    );
  });

  it('marks a match that spans several tokens, inside each one', () => {
    expect(mark(`${span('foo')}.${span('bar')}`, 'foo.bar')).toBe(
      `<span style="color:#f00"><mark>foo</mark></span><mark>.</mark><span style="color:#f00"><mark>bar</mark></span>`,
    );
  });

  it('leaves a line without a match, or without a query, as it is', () => {
    expect(mark(span('x'), 'y')).toBe(span('x'));
    expect(highlightSearchInHtml(span('x'), undefined, '<mark>')).toBe(span('x'));
  });

  describe('with a styled mark', () => {
    const marked = (text: string) => `<mark style="m">${text}</mark>`;
    const highlight = (html: string, query?: string) =>
      highlightSearchInHtml(html, query, '<mark style="m">');

    it('finds text that the line escapes', () => {
      expect(highlight('if (a &amp;&amp; b) x = &quot;&lt;y&gt;&quot;', '&& b')).toBe(
        `if (a ${marked('&amp;&amp; b')}) x = &quot;&lt;y&gt;&quot;`,
      );
      expect(highlight('&quot;&lt;y&gt;&quot;', '"<y>"')).toBe(marked('&quot;&lt;y&gt;&quot;'));
    });

    it('never matches inside an entity', () => {
      const html = 'a &amp; b &lt; c';
      expect(highlight(html, 'amp')).toBe(html);
      expect(highlight(html, 'lt')).toBe(html);
    });

    it('marks a match that crosses token spans in each span', () => {
      expect(
        highlight('<span style="color:#1">foo</span><span style="color:#2">(x)</span>', 'o('),
      ).toBe(
        `<span style="color:#1">fo${marked('o')}</span><span style="color:#2">${marked('(')}x)</span>`,
      );
    });
  });
});

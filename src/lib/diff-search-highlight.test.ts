import { describe, expect, it } from 'vitest';
import { highlightSearchInHtml } from './diff-search-highlight';

const mark = (text: string) => `<mark style="m">${text}</mark>`;
const highlight = (html: string, query?: string) => highlightSearchInHtml(html, query, 'm');

describe('highlightSearchInHtml', () => {
  it('leaves the line alone without a query or a match', () => {
    const html = '<span style="color:#fff">const</span> a';
    expect(highlight(html)).toBe(html);
    expect(highlight(html, 'zzz')).toBe(html);
  });

  it('marks every match case-insensitively and keeps the tags', () => {
    expect(highlight('<span style="color:#fff">Foo</span> foo', 'foo')).toBe(
      `<span style="color:#fff">${mark('Foo')}</span> ${mark('foo')}`,
    );
  });

  it('finds text that the line escapes', () => {
    expect(highlight('if (a &amp;&amp; b) x = &quot;&lt;y&gt;&quot;', '&& b')).toBe(
      `if (a ${mark('&amp;&amp; b')}) x = &quot;&lt;y&gt;&quot;`,
    );
    expect(highlight('&quot;&lt;y&gt;&quot;', '"<y>"')).toBe(mark('&quot;&lt;y&gt;&quot;'));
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
      `<span style="color:#1">fo${mark('o')}</span><span style="color:#2">${mark('(')}x)</span>`,
    );
  });
});

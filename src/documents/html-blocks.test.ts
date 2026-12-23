import { describe, expect, it, vi } from 'vitest';

// DOMPurify needs a DOM; sanitization itself is its job, not this module's.
// Callable too: the Markdown sanitizer makes an instance of its own.
vi.mock('dompurify', () => {
  const purify = { sanitize: (html: string) => html, addHook: () => {} };
  return { default: Object.assign(() => purify, purify) };
});

import { relocateAnchor } from './annotation-anchor';
import { renderHtmlBlocks, scopePageCss } from './html-blocks';
import { sectionRange } from './markdown-blocks';
import { blockText, pageSelectionRange } from './page-selection-blocks';

const box = { left: 0, top: 0, width: 10, height: 10 };

const page = [
  '<!doctype html>',
  '<html lang="en">',
  '<head>',
  '  <title>Spec</title>',
  '  <style>body { color: #222 }</style>',
  '</head>',
  '<body>',
  '  <h1>Spec</h1>',
  '  <p>First paragraph',
  '  continues here.</p>',
  '  <!-- a comment -->',
  '  <h2 id="goals">Goals</h2>',
  '  <ul>',
  '    <li>one</li>',
  '    <li>two</li>',
  '  </ul>',
  '  Stray text',
  '  <script>alert(1)</script>',
  '  <style>h2 { color: red }</style>',
  '</body>',
  '</html>',
].join('\n');

describe('renderHtmlBlocks', () => {
  it('makes one block per block-level element with its source lines', () => {
    const { blocks } = renderHtmlBlocks(page);
    expect(blocks.map((b) => [b.type, b.startLine, b.endLine])).toEqual([
      ['h1', 8, 8],
      ['p', 9, 10],
      ['h2', 12, 12],
      // A list is structure: each item is a block of its own, so one can be marked.
      ['li', 14, 14],
      ['li', 15, 15],
      ['text', 17, 17],
    ]);
    expect(blocks[1].raw).toBe('<p>First paragraph\n  continues here.</p>');
    expect(blocks[4].raw).toBe('<li>two</li>');
    expect(blocks[5].html).toBe('Stray text');
    expect(blocks.map((b) => b.index)).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it('keeps headings selectable as sections', () => {
    const { blocks } = renderHtmlBlocks(page);
    expect(blocks[0]).toMatchObject({ headingLevel: 1, headingText: 'Spec' });
    expect(blocks[2]).toMatchObject({ headingLevel: 2, headingText: 'Goals' });
    expect(sectionRange(blocks, 2)).toEqual([2, 5]);
  });

  it('collects every stylesheet in document order and never renders scripts', () => {
    const { stylesheet, blocks, html } = renderHtmlBlocks(page);
    expect(stylesheet).toBe('body { color: #222 }\nh2 { color: red }');
    expect(blocks.some((b) => b.type === 'script' || b.type === 'style')).toBe(false);
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<style');
  });

  it('marks every block in the page markup, wrapping bare text', () => {
    const { html } = renderHtmlBlocks(page);
    expect(html).toContain('<h1 data-block-index="0" class="doc-block">Spec</h1>');
    expect(html).toContain('<h2 id="goals" data-block-index="2" class="doc-block">Goals</h2>');
    expect(html).toContain('<ul>\n    <li data-block-index="3" class="doc-block">one</li>');
    expect(html).toContain(
      '<span data-block-index="5" class="doc-block">\n  Stray text\n  </span>',
    );
  });

  it('looks through wrappers to the innermost blocks and keeps the wrappers', () => {
    const { blocks, html } = renderHtmlBlocks(
      [
        '<!doctype html>',
        '<body>',
        '<main>',
        '  <h1>T</h1>',
        '  <section class="s"><h2>A</h2><p>x</p></section>',
        '  <div class="row"><span>inline only</span></div>',
        '  <blockquote><p>quoted</p></blockquote>',
        '</main>',
        '</body>',
      ].join('\n'),
    );
    expect(blocks.map((b) => [b.type, b.startLine])).toEqual([
      ['h1', 4],
      ['h2', 5],
      ['p', 5],
      ['div', 6],
      ['p', 7],
    ]);
    expect(html).toContain('<main>');
    expect(html).toContain('<section class="s"><h2 data-block-index="1" class="doc-block">');
    expect(html).toContain('<div class="row doc-block" data-block-index="3">');
    expect(html).toContain('<blockquote><p data-block-index="4" class="doc-block">');
  });

  const nestedList = [
    '<!doctype html>',
    '<body>',
    '<ol>',
    '  <li><strong>Plan</strong>: first',
    '    <ul>',
    '      <li>inner a</li>',
    '      <li>inner b</li>',
    '    </ul>',
    '  </li>',
    '  <li><p>Loose</p>',
    '    <p>item</p></li>',
    '</ol>',
    '</body>',
  ].join('\n');

  it('marks the items of a nested list one by one, and the text of the item around them', () => {
    const { blocks, html } = renderHtmlBlocks(nestedList);
    expect(blocks.map((b) => [b.type, b.startLine, b.endLine, b.raw])).toEqual([
      ['span', 4, 4, '<strong>Plan</strong>: first'],
      ['li', 6, 6, '<li>inner a</li>'],
      ['li', 7, 7, '<li>inner b</li>'],
      // An item of paragraphs nests no list: it stays one block.
      ['li', 10, 11, '<li><p>Loose</p>\n    <p>item</p></li>'],
    ]);
    for (const b of blocks) expect(nestedList.slice(b.startOffset, b.endOffset)).toBe(b.raw);
    expect(html).toContain(
      '<li><span data-block-index="0" class="doc-block"><strong>Plan</strong>: first\n    </span><ul>',
    );
    expect(html).toContain('<li data-block-index="3" class="doc-block"><p>Loose</p>');
  });

  it('places a selection or hover in a nested list on the one item it touches', () => {
    const { blocks } = renderHtmlBlocks(nestedList);
    const at = (text: string) =>
      pageSelectionRange(blocks, { text, before: '', after: '', rect: box });
    expect(at('Plan: first')).toEqual({ start: 0, end: 0 });
    expect(at('inner b')).toEqual({ start: 2, end: 2 });
    expect(at('inner b Loose')).toEqual({ start: 2, end: 3 });
  });

  it('still finds a comment made when the whole list was one block', () => {
    const anchor = {
      path: 'spec.html',
      baseSha: null,
      startLine: 13,
      endLine: 16,
      quote: '<ul>\n    <li>one</li>\n    <li>two</li>\n  </ul>',
      prefix: '<h2 id="goals">Goals</h2>',
      suffix: 'Stray text',
      heading: 'Goals',
    };
    expect(relocateAnchor(anchor, renderHtmlBlocks(page).blocks)).toMatchObject({
      startBlock: 3,
      endBlock: 4,
    });
  });

  it('ends an unclosed paragraph where the next block starts', () => {
    const { blocks } = renderHtmlBlocks('<!doctype html>\n<p>open\n<div>next</div>\n');
    expect(blocks.map((b) => [b.type, b.startLine, b.endLine, b.raw])).toEqual([
      ['p', 2, 2, '<p>open'],
      ['div', 3, 3, '<div>next</div>'],
    ]);
  });

  it('keeps embedded images whole and every block at its place in the source', () => {
    const image = `data:image/png;base64,${'A'.repeat(5000)}`;
    const split = `data:image/png;base64,${'B'.repeat(2000)}&amp;${'C'.repeat(2000)}`;
    const source = [
      '<!doctype html>',
      `<html><head><style>.hero { background: url(${image}) }</style></head>`,
      '<body>',
      `<p><img src="${image}" alt="one"></p>`,
      `<p><img src='${split}'></p>`,
      `<script>const IMG = "${'D'.repeat(3000)}";</script>`,
      `<pre>${image}</pre>`,
      '<p>after</p>',
      '</body></html>',
    ].join('\n');
    const { blocks, html, stylesheet } = renderHtmlBlocks(source);
    expect(blocks.map((b) => [b.startLine, b.endLine])).toEqual([
      [4, 4],
      [5, 5],
      [7, 7],
      [8, 8],
    ]);
    for (const b of blocks) expect(source.slice(b.startOffset, b.endOffset)).toBe(b.raw);
    expect(blocks[3]?.raw).toBe('<p>after</p>');
    expect(blocks[0]?.html).toContain(`src="${image}"`);
    // Its `&amp;` is a character reference, read and serialized back as it always was.
    expect(blocks[1]?.html).toContain(`src="${split}"`);
    expect(blocks[2]?.html).toBe(`<pre>${image}</pre>`);
    expect(html).toContain(`src="${image}"`);
    expect(stylesheet).toBe(`.hero { background: url(${image}) }`);
  });

  it('reads a long run after a character reference or as a tag name as it always did', () => {
    const run = 'E'.repeat(1100);
    const { blocks } = renderHtmlBlocks(
      `<!doctype html>\n<body>\n<p>&amp${run}</p>\n<div><${run}>x</${run}></div>\n<p-${run} data-${run}="1">y</p-${run}>\n</body>`,
    );
    expect(blocks[0]?.html).toBe(`<p>&amp;${run}</p>`);
    const tag = run.toLowerCase();
    expect(blocks[1]?.html).toBe(`<div><${tag}>x</${tag}></div>`);
    expect(blocks[2]?.html).toBe(`<p-${tag} data-${tag}="1">y</p-${tag}>`);
  });

  // parse5 before 8.1.1 read two low surrogates in a row as one character that
  // cannot exist and threw a RangeError (CVE-2026-133245).
  it('shows a page with unpaired surrogates as written, however many there are', () => {
    const text = 'a\uDC00\uDC00b \uD800\uD800 c\uDFFF \u{1F600}';
    const run = '\uDC00'.repeat(200_000);
    const source = `<!doctype html>\n<body>\n<p>${text}</p>\n<p>${run}</p>\n<p>after</p>\n</body>`;
    const { blocks, html } = renderHtmlBlocks(source);
    expect(blocks.map((b) => [b.type, b.startLine, b.html.length])).toEqual([
      ['p', 3, 20],
      ['p', 4, 200_007],
      ['p', 5, 12],
    ]);
    expect(blocks[0]?.html).toBe(`<p>${text}</p>`);
    expect(blocks[2]?.html).toBe('<p>after</p>');
    expect(html).toContain(`<p data-block-index="0" class="doc-block">${text}</p>`);
    for (const b of blocks) expect(source.slice(b.startOffset, b.endOffset) === b.raw).toBe(true);
    expect(blockText(blocks[0])).toBe(text);
  }, 2_000);

  it('renders a page without a body as no blocks', () => {
    expect(renderHtmlBlocks('<!doctype html><html><head></head></html>').blocks).toEqual([]);
  });
});

describe('scopePageCss', () => {
  it('wraps the rules in @scope for the given root', () => {
    const css = scopePageCss('h1 { color: red }', '[data-page="main"]');
    expect(css).toContain(
      '@scope ([data-page="main"]) to (.docws-marker-anchor, .docws-block-actions) {',
    );
    expect(css.indexOf(':where(:scope, :scope *) { margin: revert;')).toBeLessThan(
      css.indexOf('h1 {'),
    );
    expect(css).toContain('h1 { color: red }');
  });

  it('points html, :root and body rules at the scope root and leaves look-alikes alone', () => {
    const css = scopePageCss(
      'html, body { margin: 0 }\n:root { --brand: red }\nbody.dark > p { x: y }\n.body { a: b }\ntbody { c: d }\n@media print { body { e: f } }',
      '.r',
    );
    expect(css).toContain(':scope, :scope { margin: 0 }');
    expect(css).toContain(':scope { --brand: red }');
    expect(css).toContain(':scope.dark > p { x: y }');
    expect(css).toContain('.body { a: b }');
    expect(css).toContain('tbody { c: d }');
    expect(css).toContain('@media print { :scope { e: f } }');
  });

  it('gives universal selectors a :scope twin so a page reset reaches its body', () => {
    const css = scopePageCss('*, *::before { margin: 0 }\n* p { a: b }\n.c * { d: e }', '.r');
    expect(css).toContain('*, *::before, :scope, :scope::before { margin: 0 }');
    // Only a selector that is nothing but `*` can mean the root element.
    expect(css).toContain('* p { a: b }');
    expect(css).toContain('.c * { d: e }');
  });

  it('resolves rem against the root size the page set, and leaves other pages alone', () => {
    const moved = scopePageCss(
      ':root { font-size: 62.5% }\nh1 { font-size: 3.2rem; margin: 1rem }',
      '.r',
    );
    expect(moved).toContain('h1 { font-size: 32px; margin: 10px }');
    const untouched = scopePageCss('h1 { font-size: 3.2rem }', '.r');
    expect(untouched).toContain('h1 { font-size: 3.2rem }');
    // A page whose root sits at the browser default needs no rewriting either.
    const default16 = scopePageCss('html { font-size: 16px }\nh1 { font-size: 2rem }', '.r');
    expect(default16).toContain('h1 { font-size: 2rem }');
  });

  it('keeps a stray closing brace from ending the scope and going global', () => {
    const css = scopePageCss('p { a: b }\n} .docws-marker-anchor { display: none }', '.r');
    // One `{` for the wrapper, one for the browser defaults, one per page rule:
    // as many closers as openers means nothing escaped to the app.
    expect((css.match(/{/g) ?? []).length).toBe((css.match(/}/g) ?? []).length);
    expect(css.trimEnd().endsWith('}')).toBe(true);
    expect(css).not.toContain('}\n} .docws-marker-anchor');
  });

  it.each([
    [
      'a quoted brace',
      'x { content: "{" }} .docws-marker-anchor { display: none }',
      'x { content: "{" } .docws-marker-anchor',
    ],
    [
      'an escaped brace',
      'x\\{ } .docws-marker-anchor { display: none }',
      'x\\{  .docws-marker-anchor',
    ],
    [
      'a brace in an unquoted url',
      'x { background: url({) }} .docws-marker-anchor { display: none }',
      'x { background: url({) } .docws-marker-anchor',
    ],
    // Each name below is `url` to the browser, so the brace is inside a url.
    [
      'a brace in a url named with an escape',
      'x { background: u\\rl({) }} .docws-marker-anchor { display: none }',
      'x { background: u\\rl({) } .docws-marker-anchor',
    ],
    [
      'a brace in a url named with a hex escape',
      'x { background: \\75 rl({) }} .docws-marker-anchor { display: none }',
      'x { background: \\75 rl({) } .docws-marker-anchor',
    ],
    [
      'a brace in a url whose first letter is escaped',
      'x { background: \\url({) }} .docws-marker-anchor { display: none }',
      'x { background: \\url({) } .docws-marker-anchor',
    ],
    // A form feed is a newline to the browser, so the string ends at it.
    [
      'a brace after a form feed that ends a string',
      'x { content: "A\f}} .docws-marker-anchor { display: none }',
      'x { content: "A\n} .docws-marker-anchor',
    ],
    // A hex escape takes the whitespace after it, so the string runs on past
    // the newline and the brace on the next line is inside it.
    [
      'a brace a hex escape carries past the end of the line',
      'x { content: "\\41\n{" }} .docws-marker-anchor { display: none }',
      'x { content: "\\41\n{" } .docws-marker-anchor',
    ],
    [
      'a brace six hex digits carry past a CRLF',
      "x { content: '\\00004a\r\n{' }} .docws-marker-anchor { display: none }",
      "x { content: '\\00004a\n{' } .docws-marker-anchor",
    ],
    // `#url(` is a hash and a bracket, not a url, so the string inside it ends
    // at its own quote and the brace after it is the browser's.
    [
      'a brace after a hash named url',
      'x { a: #url(a ")" } ) }\n} .docws-marker-anchor { display: none }',
      'x { a: #url(a ")" } ) \n .docws-marker-anchor',
    ],
  ])('keeps %s from closing the scope early', (_name, sheet, kept) => {
    // The browser reads no block in the brace, so the closer after it would end
    // the @scope wrapper and the next rule would style the app. It is dropped.
    expect(scopePageCss(sheet, '.r')).toContain(kept);
  });

  it('hoists only the font face, not the rules after a brace in its string', () => {
    const css = scopePageCss(
      '@font-face { font-family: F; src: local("{") }\nbody * { visibility: hidden }',
      '.r',
    );
    const scopeAt = css.indexOf('@scope');
    expect(css.slice(0, scopeAt)).toContain('@font-face');
    expect(css.slice(0, scopeAt)).not.toContain('visibility');
    expect(css.indexOf(':scope * { visibility: hidden }')).toBeGreaterThan(scopeAt);
  });

  // Deleted, the inner comment would join the outer slashes and stars into a
  // second one, and deleting that would join `url` to its bracket.
  it('keeps a comment from joining the tokens around it into a url', () => {
    const css = scopePageCss('x { background: url//**/**/({) }} .a { b: c }', '.r');
    expect(css).toContain('x { background: url//**/**/({) }} .a { b: c }');
  });

  it('keeps a comment inside a selector from making its parts descendants', () => {
    const css = scopePageCss(
      '.a/* x */.b { c: d }\nbody/**/.dark { e: f }\n.g /* h */ .i { j: k }\n/*! v1 */:root { --l: m }',
      '.r',
    );
    expect(css).toContain('.a/**/.b { c: d }');
    expect(css).toContain(':scope/**/.dark { e: f }');
    expect(css).toContain('.g   .i { j: k }');
    expect(css).toContain(' :scope { --l: m }');
  });

  it.each([
    ['ends at a semicolon', '@font-face; .docws-marker-anchor { display: none }'],
    ['meets a stray brace', '@font-face } .a { } .docws-marker-anchor { display: none }'],
  ])('hoists only the font face when it %s before any block', (_name, sheet) => {
    const css = scopePageCss(sheet, '.r');
    const scopeAt = css.indexOf('@scope');
    expect(css.slice(0, scopeAt).trim()).toMatch(/^@font-face ?;$/);
    expect(css.indexOf('.docws-marker-anchor { display: none }')).toBeGreaterThan(scopeAt);
  });

  it('balances again after a universal selector copies a quote into the sheet', () => {
    // The string running to the end of the sheet ends at its `:scope` twin's
    // quote, so the browser reads `{}}` after it, whose second brace would
    // close the scope.
    const css = scopePageCss('*:s("):t{}}.a{b:c}', '.r');
    expect(css).toContain('*:s("):t, :scope:s("):t {}.a{b:c}\n}');
  });

  it('keeps a comment opener inside a string as text', () => {
    const css = scopePageCss('p::before { content: "/*" }\nh1 { color: red }', '.r');
    expect(css).toContain('p::before { content: "/*" }');
    expect(css).toContain('h1 { color: red }');
  });

  it('closes what the page left open instead of letting it swallow the wrapper', () => {
    const css = scopePageCss('p { a: b', '.r');
    expect((css.match(/{/g) ?? []).length).toBe((css.match(/}/g) ?? []).length);
  });

  it('hoists font faces and keyframes out of the scope and drops imports', () => {
    const css = scopePageCss(
      '@import url(remote.css);\n@font-face { font-family: F; src: url(f.woff) }\np { a: b }\n@keyframes spin { to { transform: rotate(1turn) } }',
      '.r',
    );
    const scopeAt = css.indexOf('@scope');
    expect(css.indexOf('@font-face')).toBeLessThan(scopeAt);
    expect(css.indexOf('@keyframes spin')).toBeLessThan(scopeAt);
    expect(css.indexOf('p { a: b }')).toBeGreaterThan(scopeAt);
    expect(css).not.toContain('@import');
  });
});

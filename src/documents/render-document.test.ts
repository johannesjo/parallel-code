import { describe, expect, it, vi } from 'vitest';

vi.mock('../lib/shiki-highlighter', () => ({
  highlightLines: async (code: string) => code.split('\n').map((l) => `<span>${l}</span>`),
}));
// Callable too: the Markdown sanitizer makes an instance of its own.
vi.mock('dompurify', () => {
  const purify = { sanitize: (html: string) => html, addHook: () => {} };
  return { default: Object.assign(() => purify, purify) };
});

import { renderDocument } from './render-document';

describe('renderDocument', () => {
  it('renders markdown with no stylesheet', async () => {
    const result = await renderDocument('# Title\n\nText <b>with</b> html.\n');
    expect(result.page).toBeNull();
    expect(result.blocks.map((b) => b.type)).toEqual(['heading', 'paragraph']);
  });

  it('renders a whole page as element blocks with its stylesheet', async () => {
    const result = await renderDocument(
      '<!doctype html>\r\n<html><head><style>p { x: y }</style></head>\r\n<body>\r\n<p>Hi</p>\r\n</body></html>',
    );
    expect(result.page?.stylesheet).toBe('p { x: y }');
    expect(result.blocks.map((b) => [b.type, b.startLine])).toEqual([['p', 4]]);
  });

  it('leaves code uncoloured on request and says so', async () => {
    const source = '# T\n\n```ts\nconst a = 1;\n```\n';
    const plain = await renderDocument(source, { highlight: false });
    expect(plain.plainCode).toBe(true);
    expect(plain.blocks[1]?.html).toContain('<code>const a = 1;</code>');

    const coloured = await renderDocument(source);
    expect(coloured.plainCode).toBe(false);
    expect(coloured.blocks[1]?.html).toContain('<span>const a = 1;</span>');
  });

  it('has nothing to colour later without code, or for a whole page', async () => {
    const diagram = '```mermaid\ngraph TD; A-->B\n```\n';
    expect((await renderDocument('Text.\n', { highlight: false })).plainCode).toBe(false);
    expect((await renderDocument(diagram, { highlight: false })).plainCode).toBe(false);
    const page = '<!doctype html><html><body><pre><code>x</code></pre></body></html>';
    expect((await renderDocument(page, { highlight: false })).plainCode).toBe(false);
  });
});

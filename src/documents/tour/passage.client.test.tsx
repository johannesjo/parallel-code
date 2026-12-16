import { afterEach, describe, expect, it } from 'vitest';
import { blockText, htmlText, rangeOf } from './passage';

afterEach(() => document.body.replaceChildren());

/** A rendered block as the viewer mounts it: the prose, plus what the app adds around it. */
function mountBlock(html: string): HTMLElement {
  const block = document.createElement('div');
  block.setAttribute('data-block-index', '0');
  block.innerHTML = `<button class="docws-section-btn">Collapse</button><div>${html}</div>`;
  document.body.append(block);
  return block;
}

describe('a block as the reader sees it', () => {
  it('reads the prose and leaves out the controls the app adds', () => {
    const block = mountBlock('<p>The <strong>op log</strong> is replayed.</p>');

    expect(blockText(block)).toBe('The op log is replayed.');
  });

  it('reads the same text from the block’s HTML before it is on the page', () => {
    expect(htmlText('<p>The <strong>op log</strong> is replayed.</p>')).toBe(
      'The op log is replayed.',
    );
  });
});

describe('a quote on the page', () => {
  const span = { start: { block: 0, offset: 4 }, end: { block: 0, offset: 13 } };

  it('covers exactly the quoted words, across inline markup', () => {
    const block = mountBlock('<p>The <strong>op log</strong> is replayed.</p>');

    const range = rangeOf(span, () => block, ['The op log is replayed.']);

    expect(range?.toString()).toBe('op log is');
  });

  it('is not marked when the page shows other text than the tour read', () => {
    const block = mountBlock('<p>A diagram, drawn in place of its source.</p>');

    expect(rangeOf(span, () => block, ['The op log is replayed.'])).toBeNull();
  });

  it('is not marked while its block is off the page', () => {
    expect(rangeOf(span, () => null, ['The op log is replayed.'])).toBeNull();
  });
});

import { describe, expect, it } from 'vitest';
import { quoteLocator } from './quote-locator';

const locateQuote = (blocks: string[], quote: string) => quoteLocator(blocks)(quote);

/** The text a span covers, read back from the blocks it points into. */
function textOf(blocks: string[], quote: string): string | null {
  const span = locateQuote(blocks, quote);
  if (!span) return null;
  if (span.start.block === span.end.block) {
    return blocks[span.start.block].slice(span.start.offset, span.end.offset);
  }
  return `${blocks[span.start.block].slice(span.start.offset)}|${blocks[span.end.block].slice(0, span.end.offset)}`;
}

describe('locateQuote', () => {
  const blocks = [
    'Browser preview',
    'The main process owns the WebContentsView; URL validation and sender checks happen there.',
    'Repeated opens therefore reuse a session. Reopening starts with fresh site data.',
  ];

  it('finds a sentence in the block that holds it', () => {
    expect(locateQuote(blocks, 'URL validation and sender checks happen there.')).toEqual({
      start: { block: 1, offset: 43 },
      end: { block: 1, offset: 89 },
    });
  });

  it('matches rendered text against a quote copied from Markdown source', () => {
    expect(textOf(blocks, 'The **main process** owns the `WebContentsView`; URL validation')).toBe(
      'The main process owns the WebContentsView; URL validation',
    );
  });

  it('ignores a link target the rendered text does not show', () => {
    expect(
      textOf(['See the limits section for details.'], 'See the [limits section](#limits) for'),
    ).toBe('See the limits section for');
  });

  it('ignores differences in case, whitespace and typographic punctuation', () => {
    expect(textOf(['It’s  “armed”\nonly while picking.'], 'it\'s "armed" only while picking')).toBe(
      'It’s  “armed”\nonly while picking.',
    );
  });

  it('keeps the punctuation that closes the quoted words', () => {
    expect(textOf(['He said (quietly, for once) nothing.'], 'quietly, for once')).toBe(
      '(quietly, for once)',
    );
  });

  it('spans from the first excerpt to the second when an ellipsis joins them', () => {
    expect(textOf(blocks, 'Repeated opens therefore … fresh site data')).toBe(
      'Repeated opens therefore reuse a session. Reopening starts with fresh site data.',
    );
  });

  it('covers the first excerpt alone when the second is not in the text', () => {
    expect(textOf(blocks, 'Repeated opens therefore ... never clears anything')).toBe(
      'Repeated opens therefore',
    );
  });

  it('runs across blocks when the quote does', () => {
    expect(
      textOf(['Using it', 'Pick an element to hand it over.'], 'Using it Pick an element'),
    ).toBe('Using it|Pick an element');
  });

  it('points at the right place after characters outside the basic plane', () => {
    expect(textOf(['𝒳 marks the spot where the preview opens.'], 'the spot where')).toBe(
      'the spot where',
    );
  });

  it('returns null for words the text does not have', () => {
    expect(locateQuote(blocks, 'This sentence is not in the document.')).toBeNull();
  });

  it('returns null for a quote too short to place', () => {
    expect(locateQuote(blocks, 'opens')).toBeNull();
  });
});

describe('a quote the document repeats', () => {
  const repeated = [
    'Retries are bounded.',
    'Each queue has its own limit.',
    'Retries are bounded.',
  ];

  it('is found at or after the block the reading has reached', () => {
    expect(quoteLocator(repeated)('Retries are bounded.', 1)).toEqual({
      start: { block: 2, offset: 0 },
      end: { block: 2, offset: 20 },
    });
  });

  it('is found at its first place without one', () => {
    expect(quoteLocator(repeated)('Retries are bounded.')?.start.block).toBe(0);
  });

  it('is still found when it only comes before that block', () => {
    expect(quoteLocator(repeated)('Each queue has its own limit.', 2)?.start.block).toBe(1);
  });
});

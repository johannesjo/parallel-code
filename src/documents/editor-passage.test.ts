import { describe, expect, it } from 'vitest';
import { blockRangeForLines, pickedExcerpt } from './editor-passage';
import type { DocumentBlock } from './markdown-blocks';

const block = (index: number, startLine: number, endLine: number): DocumentBlock => ({
  index,
  type: 'paragraph',
  startLine,
  endLine,
  raw: '',
  html: '',
});
const blocks = [block(0, 1, 1), block(1, 3, 4), block(2, 6, 6)];

describe('blockRangeForLines', () => {
  it('finds the block a line is in', () => {
    expect(blockRangeForLines(blocks, 4, 4)).toEqual({ start: 1, end: 1 });
  });

  it('spans every block the lines touch', () => {
    expect(blockRangeForLines(blocks, 1, 6)).toEqual({ start: 0, end: 2 });
  });

  it('takes the next block for a line in a gap', () => {
    expect(blockRangeForLines(blocks, 2, 2)).toEqual({ start: 1, end: 1 });
  });

  it('is null past the last block', () => {
    expect(blockRangeForLines(blocks, 9, 9)).toBeNull();
  });
});

describe('pickedExcerpt', () => {
  it('keeps the picked words without the blank space around them', () => {
    // Picked 5 characters into the passage: " two words\n" starts its words at 6.
    expect(pickedExcerpt(' two words\n', 5)).toEqual({ offset: 6, text: 'two words' });
  });

  it('starts at the passage when the pick began in the blank gap before it', () => {
    expect(pickedExcerpt('\n\nFirst words', -2)).toEqual({ offset: 0, text: 'First words' });
  });

  it('has none when only blank space was picked', () => {
    expect(pickedExcerpt(' \n ', 3)).toBeUndefined();
  });
});

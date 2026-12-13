import { describe, expect, it } from 'vitest';
import { plainMarkdownLine } from './plain-markdown';

describe('plainMarkdownLine', () => {
  it('drops code span backticks', () => {
    expect(plainMarkdownLine('`dayKey()` uses `toISOString()` for the date')).toBe(
      'dayKey() uses toISOString() for the date',
    );
  });

  it('keeps emphasis markup inside code as written', () => {
    expect(plainMarkdownLine('Run ``a **b** c`` now')).toBe('Run a **b** c now');
  });

  it('drops bold, italic and link markup', () => {
    expect(plainMarkdownLine('**Done:** see [the PR](https://x.test/1) and *why*')).toBe(
      'Done: see the PR and why',
    );
  });

  it('drops a heading, quote or list marker', () => {
    expect(plainMarkdownLine('## Summary')).toBe('Summary');
    expect(plainMarkdownLine('> Note')).toBe('Note');
    expect(plainMarkdownLine('- First item')).toBe('First item');
    expect(plainMarkdownLine('2. Second item')).toBe('Second item');
  });

  it('leaves arithmetic, snake_case and lone backticks alone', () => {
    expect(plainMarkdownLine('2 * 3 * 4 in snake_case_name')).toBe('2 * 3 * 4 in snake_case_name');
    expect(plainMarkdownLine('a ` b')).toBe('a ` b');
  });
});

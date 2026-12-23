import { describe, expect, it } from 'vitest';
import { plainMarkdownLine, plainMarkdownText } from './plain-markdown';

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

describe('plainMarkdownText', () => {
  it('reads a list as its items, one after another', () => {
    expect(plainMarkdownText('- **Monday:** Fog at dawn.\n- **Tuesday:** Clear skies.')).toBe(
      'Monday: Fog at dawn. Tuesday: Clear skies.',
    );
  });

  it('reads a table as its cells, without the pipes and the rule under the header', () => {
    expect(plainMarkdownText('| Item | Count |\n| --- | :---: |\n| Lamp wicks | 14 |')).toBe(
      'Item · Count Lamp wicks · 14',
    );
  });

  it('skips blank lines', () => {
    expect(plainMarkdownText('# Title\n\nBody')).toBe('Title Body');
  });

  it('reads underscore bold that wraps onto the next line', () => {
    expect(plainMarkdownText('Fixed the __date\nparsing__ bug.')).toBe(
      'Fixed the date parsing bug.',
    );
  });

  it('keeps single asterisks that sit on different lines or in different cells', () => {
    expect(plainMarkdownText('- src/*.ts\n- lib/*.ts\n| a*b | c*d |')).toBe(
      'src/*.ts lib/*.ts a*b · c*d',
    );
  });

  it('reads markup that wraps onto the next line', () => {
    expect(plainMarkdownText('Fixed the **date\nparsing** in [the\nPR](https://x.test/1).')).toBe(
      'Fixed the date parsing in the PR.',
    );
  });
});

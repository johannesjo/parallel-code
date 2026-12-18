import { describe, expect, it } from 'vitest';
import type { PageSelection } from '../components/page-selection';
import type { DocumentBlock } from './markdown-blocks';
import {
  blockText,
  isUnplacedSelection,
  pageSelectionRange,
  readableQuote,
  unplacedSelection,
} from './page-selection-blocks';
import { relocateAnchor, unplacedAnchor } from './annotation-anchor';

function page(...raws: string[]): DocumentBlock[] {
  return raws.map((raw, index) => ({
    index,
    type: 'paragraph',
    raw,
    html: raw,
    startLine: index + 1,
    endLine: index + 1,
  }));
}

const picked = (text: string, before = '', after = ''): PageSelection => ({
  text,
  before,
  after,
  rect: { left: 0, top: 0, width: 10, height: 10 },
});

const report = page(
  '<h1>Quarterly report</h1>',
  '<p>Revenue grew <b>12</b>% in the north.</p>',
  '<p>Costs held steady.</p>',
  '<p>Revenue grew 12% in the south.</p>',
  '<script>drawChart()</script>',
);

describe('the text of a page block', () => {
  it('is what a reader sees: no markup, no script, entities decoded', () => {
    expect(blockText(report[1])).toBe('Revenue grew 12% in the north.');
    expect(blockText(report[4])).toBe('');
    expect(blockText(page('<p>Fish &amp; chips<br>and <i>more</i></p>')[0])).toBe(
      'Fish & chips and more',
    );
  });
});

describe('a quote as the reader saw it', () => {
  const html = '<!doctype html><html><body></body></html>';

  it('is the text of an HTML page quote, without its markup', () => {
    expect(readableQuote('<p>Costs <b>held</b>\n steady.</p>', html, false)).toBe(
      'Costs held steady.',
    );
  });

  it('keeps the markup of a block with no text, and any Markdown quote', () => {
    expect(readableQuote('<img src="chart.png">', html, false)).toBe('<img src="chart.png">');
    expect(readableQuote('Use <kbd>Ctrl</kbd>', '# Notes\n', false)).toBe('Use <kbd>Ctrl</kbd>');
  });

  it('keeps text the reader selected outside the blocks as it is, tags and all', () => {
    expect(readableQuote('Use <div> tags', html, true)).toBe('Use <div> tags');
  });
});

describe('placing a selection from the running page in the blocks', () => {
  it('finds the block that holds the text, across inline markup', () => {
    const north = picked('grew 12% in', 'Revenue', 'the north.');
    expect(pageSelectionRange(report, north)).toEqual({ start: 1, end: 1 });
    expect(pageSelectionRange(report, picked('Costs held'))).toEqual({ start: 2, end: 2 });
  });

  it('finds a selection that runs across blocks', () => {
    expect(pageSelectionRange(report, picked('north. Costs held'))).toEqual({ start: 1, end: 2 });
  });

  it('takes the occurrence whose surroundings fit when the text appears twice', () => {
    const south = picked('Revenue grew', 'Costs held steady.', '12% in the south.');
    expect(pageSelectionRange(report, south)).toEqual({ start: 3, end: 3 });
    const north = picked('Revenue grew', 'Quarterly report', '12% in the north.');
    expect(pageSelectionRange(report, north)).toEqual({ start: 1, end: 1 });
  });

  it('places nothing when nothing tells the occurrences apart', () => {
    expect(pageSelectionRange(report, picked('Revenue grew'))).toBeNull();
  });

  it('finds nothing for text a script drew', () => {
    expect(pageSelectionRange(report, picked('Q3 revenue: 4.2M'))).toBeNull();
    expect(pageSelectionRange(report, picked('   '))).toBeNull();
  });
});

describe('a comment on text the blocks do not hold', () => {
  it('is an ordinary anchor with the quote, which no passage matches', () => {
    const anchor = unplacedAnchor('chart.html', 'abc1234', ' Q3  revenue:\n4.2M ');
    expect(anchor).toEqual({
      path: 'chart.html',
      baseSha: 'abc1234',
      startLine: 1,
      endLine: 1,
      quote: 'Q3 revenue: 4.2M',
      prefix: '',
      suffix: '',
    });
    expect(relocateAnchor(anchor, report)).toBeNull();
  });

  it('has a selection with no block', () => {
    const selection = unplacedSelection(picked('Q3  revenue'));
    expect(selection.quote).toBe('Q3 revenue');
    expect(isUnplacedSelection(selection)).toBe(true);
    expect(isUnplacedSelection({ startBlock: 0 })).toBe(false);
  });
});

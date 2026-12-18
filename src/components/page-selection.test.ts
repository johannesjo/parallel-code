import { describe, expect, it } from 'vitest';
import {
  MAX_SELECTION_CONTEXT,
  MAX_SELECTION_TEXT,
  readPageHover,
  readPageSelection,
} from './page-selection';

const frame = { left: 100, top: 50, width: 400, height: 300 };

describe('readPageSelection', () => {
  it('moves the page box into the window and squashes whitespace', () => {
    expect(
      readPageSelection(
        {
          pcPage: 'selection',
          text: '  op   log\n is ',
          before: 'The ',
          after: ' replayed.',
          rect: { left: 10, top: 20, width: 30, height: 40 },
        },
        frame,
      ),
    ).toEqual({
      text: 'op log is',
      before: 'The',
      after: 'replayed.',
      rect: { left: 110, top: 70, width: 30, height: 40 },
    });
  });

  it('is not a selection message for other messages, and null once the text is gone', () => {
    expect(readPageSelection({ pcPage: 'close' }, frame)).toBeUndefined();
    expect(readPageSelection('selection', frame)).toBeUndefined();
    expect(readPageSelection(null, frame)).toBeUndefined();
    expect(readPageSelection({ pcPage: 'selection', text: '   ' }, frame)).toBeNull();
    expect(readPageSelection({ pcPage: 'selection' }, frame)).toBeNull();
  });

  it('cuts oversized text and context, and keeps the box inside the frame', () => {
    const picked = readPageSelection(
      {
        pcPage: 'selection',
        text: 'x'.repeat(MAX_SELECTION_TEXT + 500),
        before: 'b'.repeat(1000),
        after: 7,
        rect: { left: 390, top: -5, width: 1e9, height: Number.NaN },
      },
      frame,
    );
    expect(picked?.text).toHaveLength(2000);
    expect(picked?.before).toHaveLength(MAX_SELECTION_CONTEXT);
    expect(picked?.after).toBe('');
    expect(picked?.rect).toEqual({ left: 490, top: 50, width: 10, height: 0 });
  });
});

describe('readPageHover', () => {
  it('reads the block under the pointer as safely as a selection, and nothing else as one', () => {
    const hover = {
      pcPage: 'hover',
      text: ' Revenue  grew ',
      before: 'x'.repeat(1000),
      after: 'Costs',
      rect: { left: 10, top: 20, width: 1e9, height: 40 },
    };
    expect(readPageHover(hover, frame)).toEqual({
      text: 'Revenue grew',
      before: 'x'.repeat(MAX_SELECTION_CONTEXT),
      after: 'Costs',
      rect: { left: 110, top: 70, width: 390, height: 40 },
    });
    expect(readPageHover({ pcPage: 'hover', text: '' }, frame)).toBeNull();
    expect(readPageHover({ ...hover, pcPage: 'selection' }, frame)).toBeUndefined();
    expect(readPageSelection(hover, frame)).toBeUndefined();
  });
});

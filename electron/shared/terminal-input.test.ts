import { describe, expect, it } from 'vitest';
import {
  followTerminalDraft,
  keepsTerminalDraft,
  submitsTerminalDraft,
  type TerminalDraft,
} from './terminal-input.js';

describe('submitsTerminalDraft', () => {
  it('submits a draft typed in the same chunk as its Enter', () => {
    expect(submitsTerminalDraft(false, 'follow-up\r')).toBe(true);
    expect(submitsTerminalDraft(false, 'follow-up\x1b[13u')).toBe(true);
  });

  it('submits a pending draft on a plain or kitty Enter', () => {
    expect(submitsTerminalDraft(true, '\r')).toBe(true);
    expect(submitsTerminalDraft(true, '\x1b[13;1u')).toBe(true);
  });

  it('does not submit an empty line', () => {
    expect(submitsTerminalDraft(false, '\r')).toBe(false);
    expect(submitsTerminalDraft(false, '\x1b[13u')).toBe(false);
  });

  it('does not submit on newlines or kitty Enter inside a paste', () => {
    expect(submitsTerminalDraft(false, '\x1b[200~one\rtwo\x1b[201~')).toBe(false);
    expect(submitsTerminalDraft(false, '\x1b[200~one\x1b[13utwo\x1b[201~')).toBe(false);
  });

  it('does not submit on Shift+Enter or a cleared line', () => {
    expect(submitsTerminalDraft(true, '\x1b[13;2u')).toBe(false);
    expect(submitsTerminalDraft(true, '\x03')).toBe(false);
    expect(submitsTerminalDraft(true, '\x15')).toBe(false);
  });
});

describe('keepsTerminalDraft', () => {
  it.each([
    ['typed text', 'also run the tests ü'],
    ['Enter', '\r'],
    ['kitty Enter', '\x1b[13u'],
    ['Shift+Enter', '\x1b[13;2u'],
    ['Alt+Enter', '\x1b\r'],
    ['Left', '\x1b[D'],
    ['Ctrl+Right', '\x1b[1;5C'],
    ['End', '\x1b[F'],
    ['Alt+B', '\x1bb'],
    ['Ctrl+A', '\x01'],
    ['Shift+Tab', '\x1b[Z'],
    ['a paste with tabs, line breaks and backslashes', '\x1b[200~one\r\n\tC:\\two\x1b[201~'],
    ['a focus report', '\x1b[I'],
    ['a mouse report', '\x1b[<35;3;5M'],
  ])('is true for %s', (_name, data) => {
    expect(keepsTerminalDraft(data)).toBe(true);
  });

  it.each([
    ['Backspace', '\x7f'],
    ['Alt+Backspace', '\x1b\x7f'],
    ['Delete', '\x1b[3~'],
    ['Ctrl+C', '\x03'],
    ['Ctrl+D', '\x04'],
    ['Ctrl+K', '\x0b'],
    ['Ctrl+U', '\x15'],
    ['kitty Ctrl+U', '\x1b[117;5u'],
    ['Ctrl+W', '\x17'],
    ['Escape', '\x1b'],
    ['Up, which may recall history', '\x1b[A'],
    ['Tab, which may complete', '\t'],
    ['Ctrl+J, which adds a line', '\n'],
    ['a backslash, after which Enter adds a line', '\\'],
    ['a file mention, where Enter picks the file', 'see @src'],
    ['a removal between other keys', 'x\x15y\r'],
  ])('is false for %s', (_name, data) => {
    expect(keepsTerminalDraft(data)).toBe(false);
  });
});

describe('followTerminalDraft', () => {
  /** Feeds keystrokes one onData chunk at a time, as a terminal delivers them. */
  function type(...chunks: string[]): TerminalDraft {
    let draft: TerminalDraft = { pending: false, partialKill: false };
    for (const chunk of chunks) {
      const next = followTerminalDraft(draft, chunk);
      draft = { pending: next.pending, partialKill: next.partialKill };
    }
    return draft;
  }

  it('lets Ctrl+U clear a draft typed up to the cursor', () => {
    expect(type('h', 'i', '\x15').pending).toBe(false);
  });

  it('keeps the draft when the cursor moved back before Ctrl+U', () => {
    for (const move of [
      '\x1b[D',
      '\x1bOD',
      '\x1b[1;5D',
      '\x1b[H',
      '\x1b[1~',
      '\x01',
      '\x02',
      '\x1bb',
    ])
      expect(type('hello', move, '\x15').pending, JSON.stringify(move)).toBe(true);
  });

  it('keeps the draft after typing that follows a cursor move', () => {
    expect(type('hello', '\x1b[D', 'x', '\x15', '\x15').pending).toBe(true);
  });

  it('keeps a draft that spans lines, since Ctrl+U clears only one', () => {
    expect(type('one', '\x1b\r', 'two', '\x15').pending).toBe(true);
    expect(type('one', '\x1b[13;2u', 'two', '\x15').pending).toBe(true);
    expect(type('\x1b[200~one\ntwo\x1b[201~', '\x15').pending).toBe(true);
    expect(type('\x1b[A', '\x15').pending).toBe(true);
  });

  it('keeps the draft after a click, which may have moved the cursor in an agent that tracks the mouse', () => {
    expect(type('hello', '\x1b[<0;3;5M', '\x1b[<0;3;5m', '\x15').pending).toBe(true);
    // Pointer moves and the wheel move no cursor.
    expect(type('hello', '\x1b[<35;3;5M', '\x15').pending).toBe(false);
    expect(type('hello', '\x1b[<64;3;5M', '\x15').pending).toBe(false);
  });

  it('forgets the cursor move once Enter or Ctrl+C ends the draft', () => {
    expect(type('hello', '\x1b[D', '\r', 'next', '\x15').pending).toBe(false);
    expect(type('hello', '\x1b[D', '\x03', 'next', '\x15').pending).toBe(false);
  });

  it('does not take Ctrl+A or Ctrl+B on an empty line for a draft', () => {
    expect(type('\x01')).toEqual({ pending: false, partialKill: false });
    expect(type('\x02', '\x15').pending).toBe(false);
  });
});

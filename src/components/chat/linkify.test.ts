import { describe, expect, it } from 'vitest';
import { splitLinks } from './linkify';

describe('splitLinks', () => {
  it('returns plain text unchanged', () => {
    expect(splitLinks('Which scope?')).toEqual(['Which scope?']);
  });

  it('splits out web addresses', () => {
    expect(splitLinks('See https://example.com/a?b=1 and http://x.io now')).toEqual([
      'See ',
      { url: 'https://example.com/a?b=1' },
      ' and ',
      { url: 'http://x.io' },
      ' now',
    ]);
  });

  it('leaves sentence punctuation and closing brackets outside the link', () => {
    expect(splitLinks('Open (https://github.com/o/r/pull/12).')).toEqual([
      'Open (',
      { url: 'https://github.com/o/r/pull/12' },
      ').',
    ]);
  });

  it('keeps balanced parentheses that belong to the address', () => {
    expect(splitLinks('https://en.wikipedia.org/wiki/Foo_(bar), ok')).toEqual([
      { url: 'https://en.wikipedia.org/wiki/Foo_(bar)' },
      ', ok',
    ]);
  });

  it('leaves emphasis markers and full-width punctuation outside the link', () => {
    expect(splitLinks('see **https://x.com/a**。')).toEqual([
      'see **',
      { url: 'https://x.com/a' },
      '**。',
    ]);
  });

  it('does not link other schemes or a bare scheme', () => {
    expect(splitLinks('javascript:alert(1) file:///etc https://')).toEqual([
      'javascript:alert(1) file:///etc https://',
    ]);
  });
});

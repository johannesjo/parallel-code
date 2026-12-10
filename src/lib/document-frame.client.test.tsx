import { afterEach, describe, expect, it } from 'vitest';
import { isOnDocumentFrame } from './document-frame';

describe('isOnDocumentFrame', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  function setup() {
    document.body.innerHTML = `
      <div class="frame"><div class="gutter"><div class="docws-workspace"><p class="text"></p></div></div></div>
      <div class="portal"><button class="resolve"></button></div>`;
    const q = (s: string) => document.querySelector(s) as Element;
    return { frame: q('.frame'), q };
  }

  it('counts the frame and the gutter around the document', () => {
    const { frame, q } = setup();
    expect(isOnDocumentFrame(frame, frame)).toBe(true);
    expect(isOnDocumentFrame(frame, q('.gutter'))).toBe(true);
  });

  it('ignores clicks in the document', () => {
    const { frame, q } = setup();
    expect(isOnDocumentFrame(frame, q('.text'))).toBe(false);
  });

  it('ignores clicks in popups portaled out of the document', () => {
    const { frame, q } = setup();
    expect(isOnDocumentFrame(frame, q('.resolve'))).toBe(false);
  });
});

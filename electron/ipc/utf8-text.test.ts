import { describe, expect, it } from 'vitest';
import { utf8Text } from './utf8-text.js';

describe('utf8Text', () => {
  it('keeps every character whole, however the bytes are cut into chunks', () => {
    const text = 'Ça marche — 日本語 👍';
    const bytes = Buffer.from(text);
    const received: string[] = [];
    const onData = utf8Text((chunk) => received.push(chunk));
    for (let i = 0; i < bytes.length; i++) onData(bytes.subarray(i, i + 1));
    expect(received.join('')).toBe(text);
    expect(received.every((chunk) => !chunk.includes('�'))).toBe(true);
  });

  it('hands on nothing while a character is unfinished, and text as it is', () => {
    const received: string[] = [];
    const onData = utf8Text((chunk) => received.push(chunk));
    onData(Buffer.from([0xc3]));
    expect(received).toEqual([]);
    onData(Buffer.from([0xa9, 0x21]));
    onData('already text');
    expect(received).toEqual(['é!', 'already text']);
  });
});

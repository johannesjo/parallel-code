import { StringDecoder } from 'string_decoder';

/**
 * A `data` listener that hands on a stream's chunks as UTF-8 text. A character
 * split between two chunks is held back until it is whole: decoded chunk by
 * chunk, its halves would each turn into a replacement character. Give each
 * stream a listener of its own, since it carries that stream's unfinished bytes.
 */
export function utf8Text(onText: (text: string) => void): (chunk: Buffer | string) => void {
  const decoder = new StringDecoder('utf8');
  return (chunk) => {
    const text = typeof chunk === 'string' ? chunk : decoder.write(chunk);
    if (text) onText(text);
  };
}

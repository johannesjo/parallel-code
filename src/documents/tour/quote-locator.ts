import { normalizeForMatch } from '../../lib/markdown-outline';

/** A place in the document's text: a block and an offset into that block's text. */
export interface TextPoint {
  block: number;
  offset: number;
}

/** A stretch of text, from `start` up to but not including `end`. */
export interface QuoteSpan {
  start: TextPoint;
  end: TextPoint;
}

/** Shortest run of letters and digits worth looking for; shorter ones match almost anywhere. */
const MIN_FRAGMENT_CHARS = 8;
/** A quote joins two excerpts at most; see the tour prompt. */
const MAX_FRAGMENTS = 2;
/** Widest stretch an ellipsis may skip, counted in letters and digits. */
const MAX_ELLIPSIS_GAP_CHARS = 300;
const WORD_CHAR = /[\p{L}\p{N}]/u;
const ELLIPSIS = /…|\.{3}/;
/** Punctuation that belongs to the words it touches, such as a closing full stop or quote. */
const CLINGING = /[^\s\p{L}\p{N}]/u;

interface Letter extends TextPoint {
  /** Length of the character in its block; an astral letter takes two. */
  length: number;
}

interface Corpus {
  /** Letters and digits of every block, lowercased and run together. */
  text: string;
  /** Where each character of `text` came from. */
  letters: Letter[];
  /** Where each block begins in `text`. */
  starts: number[];
}

/**
 * A quote is copied from the Markdown source while the reader sees rendered
 * text, so the two differ in markers, punctuation, entities and whitespace.
 * Their letters and digits are the same, in the same order.
 */
function lettersOf(text: string): string {
  let out = '';
  for (const char of text) if (WORD_CHAR.test(char)) out += char.toLowerCase();
  return out;
}

function corpusOf(blockTexts: readonly string[]): Corpus {
  let text = '';
  const letters: Letter[] = [];
  const starts: number[] = [];
  blockTexts.forEach((blockText, block) => {
    starts.push(text.length);
    let offset = 0;
    for (const char of blockText) {
      if (WORD_CHAR.test(char)) {
        const lower = char.toLowerCase();
        text += lower;
        // Lowercasing can lengthen a character; every unit maps back to the same place.
        for (let i = 0; i < lower.length; i++) letters.push({ block, offset, length: char.length });
      }
      offset += char.length;
    }
  });
  return { text, letters, starts };
}

function fragmentsOf(quote: string): string[] {
  return (
    quote
      .split(ELLIPSIS)
      // Inline HTML in Markdown source never reaches the rendered text.
      .map((fragment) => lettersOf(normalizeForMatch(fragment.replace(/<[^>]+>/g, ''))))
      .filter((fragment) => fragment.length >= MIN_FRAGMENT_CHARS)
      .slice(0, MAX_FRAGMENTS)
  );
}

/** Takes in the punctuation right before and after, so a sentence keeps its full stop. */
function widen(span: QuoteSpan, blockTexts: readonly string[]): QuoteSpan {
  const before = blockTexts[span.start.block] ?? '';
  const after = blockTexts[span.end.block] ?? '';
  let from = span.start.offset;
  let to = span.end.offset;
  while (from > 0 && CLINGING.test(before[from - 1])) from--;
  while (to < after.length && CLINGING.test(after[to])) to++;
  return { start: { ...span.start, offset: from }, end: { ...span.end, offset: to } };
}

function locate(corpus: Corpus, quote: string, fromBlock: number): QuoteSpan | null {
  const [first, second] = fragmentsOf(quote);
  if (first === undefined) return null;
  const ahead = corpus.text.indexOf(first, corpus.starts[fromBlock] ?? 0);
  // Words that only come before that block are still the words quoted.
  const from = ahead >= 0 ? ahead : corpus.text.indexOf(first);
  if (from < 0) return null;
  let last = from + first.length - 1;
  if (second !== undefined) {
    const next = corpus.text.indexOf(second, last + 1);
    if (next >= 0 && next - last - 1 <= MAX_ELLIPSIS_GAP_CHARS) last = next + second.length - 1;
  }
  const start = corpus.letters[from];
  const end = corpus.letters[last];
  return {
    start: { block: start.block, offset: start.offset },
    end: { block: end.block, offset: end.offset + end.length },
  };
}

/**
 * Finds quotes in the text of a document's blocks. An ellipsis may join two
 * excerpts; the span then runs from the first to the second when the second
 * follows closely, and covers the first alone otherwise. Words the document
 * repeats are taken at or after `fromBlock`, where the reading has got to.
 * Null when the words are not there. The document is indexed once, on the
 * first quote.
 */
export function quoteLocator(
  blockTexts: readonly string[],
): (quote: string, fromBlock?: number) => QuoteSpan | null {
  let corpus: Corpus | undefined;
  return (quote, fromBlock = 0) => {
    corpus ??= corpusOf(blockTexts);
    const span = locate(corpus, quote, fromBlock);
    return span && widen(span, blockTexts);
  };
}

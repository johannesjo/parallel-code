// Code spans come first in the alternation, so markup inside them stays as written.
// Code, strong and links may wrap onto the next line. A single `*` may not: on two
// lines it is more often two file patterns than emphasis.
const INLINE =
  /(`+)([^]+?)\1|\*\*([^]+?)\*\*|__([^]+?)__|\[([^\]]+)\]\([^)\s]*\)|\*([^*\s](?:[^*\n]*[^*\s])?)\*/g;
const BLOCK_MARKER = /^(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)/;
const HEADING_OR_QUOTE = /^(?:#{1,6}\s+|>\s*)/;

/**
 * One line of an agent's Markdown as plain text, for places that show it as a
 * text preview: drops a heading, quote or list marker and the code, emphasis
 * and link markup, keeping what they wrap. Single underscores stay, since they
 * are far more often part of a name than emphasis.
 */
export function plainMarkdownLine(line: string): string {
  return plainInline(line.replace(BLOCK_MARKER, ''));
}

function plainInline(text: string): string {
  return text.replace(INLINE, (match, _ticks, code, strong, under, link, em) => {
    const inner: unknown = code ?? strong ?? under ?? link ?? em;
    return typeof inner === 'string' ? inner.trim() || match : match;
  });
}

// A table's header rule, and a row between its outer pipes. The rule also drops a
// thematic break (`---`) or an empty bullet, which a one-line preview can do without.
const TABLE_RULE = /^\s*\|?[\s:|-]*-[\s:|-]*$/;
const TABLE_ROW = /^\s*\|(.*)\|\s*$/;
const CODE_BLOCK = /^[ \t]*(`{3,}|~{3,})[^\n]*\n([^]*?)\n?^[ \t]*\1[ \t]*$/gm;

/**
 * A Markdown passage as one line of plain text, for a one-line preview: the
 * markup `plainMarkdownLine` drops, a table's cells kept apart by a dot.
 */
export function plainMarkdownText(text: string): string {
  return plainLines(text.split('\n'), BLOCK_MARKER).replace(/\n/g, ' ');
}

export interface PlainBlock {
  text: string;
  code: boolean;
}

/**
 * The paragraphs and code blocks of a Markdown text as plain text. A paragraph keeps its
 * lines and the marks of a list, since an answer may name an option by its number; code
 * is as written, since the answer may approve it.
 */
export function plainMarkdownBlocks(text: string): PlainBlock[] {
  // `split` also returns what the groups caught: prose, fence, code, prose, …
  return text
    .split(CODE_BLOCK)
    .flatMap((part, i) => {
      if (i % 3 === 1) return [];
      if (i % 3 === 2) return [{ text: part, code: true }];
      return part.split(/\n\s*\n/).map((paragraph) => ({
        text: plainLines(paragraph.split('\n'), HEADING_OR_QUOTE),
        code: false,
      }));
    })
    .filter((block) => block.text.trim());
}

function plainLines(lines: string[], marker: RegExp): string {
  const joined = lines
    .filter((line) => !TABLE_RULE.test(line))
    .map((line) => {
      const cells = TABLE_ROW.exec(line)?.[1]?.split('|') ?? [line];
      return cells
        .map((cell) => cell.trim().replace(marker, ''))
        .filter(Boolean)
        .join('\n· ');
    })
    .filter(Boolean)
    .join('\n');
  // Before any lines are joined, so markup is read across a break only where it may wrap.
  return plainInline(joined).replace(/\n· /g, ' · ');
}

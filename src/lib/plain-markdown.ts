// Code spans come first in the alternation, so markup inside them stays as written.
// Code, strong and links may wrap onto the next line. A single `*` may not: on two
// lines it is more often two file patterns than emphasis.
const INLINE =
  /(`+)([^]+?)\1|\*\*([^]+?)\*\*|__([^]+?)__|\[([^\]]+)\]\([^)\s]*\)|\*([^*\s](?:[^*\n]*[^*\s])?)\*/g;
const BLOCK_MARKER = /^(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)/;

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

/**
 * A Markdown passage as one line of plain text, for a one-line preview: the
 * markup `plainMarkdownLine` drops, a table's cells kept apart by a dot.
 */
export function plainMarkdownText(text: string): string {
  const joined = text
    .split('\n')
    .filter((line) => !TABLE_RULE.test(line))
    .map((line) => {
      const cells = TABLE_ROW.exec(line)?.[1]?.split('|') ?? [line];
      return cells
        .map((cell) => cell.trim().replace(BLOCK_MARKER, ''))
        .filter(Boolean)
        .join('\n· ');
    })
    .filter(Boolean)
    .join('\n');
  // Before the lines become one, so markup is read across a break only where it may wrap.
  return plainInline(joined).replace(/\n/g, ' ');
}

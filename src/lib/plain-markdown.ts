// Code spans come first in the alternation, so markup inside them stays as written.
const INLINE =
  /(`+)(.+?)\1|\*\*(.+?)\*\*|__(.+?)__|\[([^\]]+)\]\([^)\s]*\)|\*([^*\s](?:[^*]*[^*\s])?)\*/g;
const BLOCK_MARKER = /^(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)/;

/**
 * One line of an agent's Markdown as plain text, for places that show it as a
 * text preview: drops a heading, quote or list marker and the code, emphasis
 * and link markup, keeping what they wrap. Single underscores stay, since they
 * are far more often part of a name than emphasis.
 */
export function plainMarkdownLine(line: string): string {
  return line
    .replace(BLOCK_MARKER, '')
    .replace(INLINE, (match, _ticks, code, strong, under, link, em) => {
      const inner: unknown = code ?? strong ?? under ?? link ?? em;
      return typeof inner === 'string' ? inner.trim() || match : match;
    });
}

// Search highlighting for diff lines that `highlightLines` turned into HTML.

// Markup and escaped characters, as `highlightLines` writes them.
const HTML_UNIT = /<[^>]*>|&(?:amp|lt|gt|quot|#\d+|#x[\da-f]+);/gi;
const ENTITY_TEXT: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
};

function entityText(entity: string): string {
  const named = ENTITY_TEXT[entity.toLowerCase()];
  if (named) return named;
  const code =
    entity[2] === 'x' || entity[2] === 'X'
      ? parseInt(entity.slice(3), 16)
      : parseInt(entity.slice(2), 10);
  return Number.isFinite(code) && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
}

/**
 * Marks each occurrence of `query` in a line of highlighted HTML. Occurrences
 * are found in the text the line shows, as the match count finds them, so one
 * can span several colored tokens and an escaped character is never split.
 */
export function highlightSearchInHtml(
  html: string,
  query: string | undefined,
  markOpen: string,
): string {
  if (!query) return html;
  // The line as units: a tag, or one shown character with the markup for it.
  const units: { tag: boolean; source: string; text: string }[] = [];
  let last = 0;
  const pushText = (text: string) => {
    for (const ch of text) units.push({ tag: false, source: ch, text: ch });
  };
  for (const match of html.matchAll(HTML_UNIT)) {
    pushText(html.slice(last, match.index));
    const source = match[0];
    if (source.startsWith('<')) units.push({ tag: true, source, text: '' });
    else units.push({ tag: false, source, text: entityText(source) });
    last = match.index + source.length;
  }
  pushText(html.slice(last));

  const shown = units.map((u) => u.text).join('');
  const lowerShown = shown.toLowerCase();
  const lowerQuery = query.toLowerCase();
  // Lowercasing can change a string's length; then offsets no longer line up.
  if (lowerShown.length !== shown.length) return html;
  const starts = new Set<number>();
  let found = lowerShown.indexOf(lowerQuery);
  while (found !== -1) {
    starts.add(found);
    found = lowerShown.indexOf(lowerQuery, found + lowerQuery.length);
  }
  if (starts.size === 0) return html;

  let out = '';
  let offset = 0;
  let matchEnd = -1;
  let inMark = false;
  for (const unit of units) {
    if (unit.tag) {
      // A mark cannot straddle a token's span: close it, then reopen inside.
      if (inMark) out += '</mark>';
      inMark = false;
      out += unit.source;
      continue;
    }
    if (starts.has(offset)) matchEnd = offset + lowerQuery.length;
    if (offset < matchEnd && !inMark) {
      out += markOpen;
      inMark = true;
    }
    out += unit.source;
    offset += unit.text.length;
    if (inMark && offset >= matchEnd) {
      out += '</mark>';
      inMark = false;
    }
  }
  return inMark ? `${out}</mark>` : out;
}

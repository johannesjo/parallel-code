/** The entities `highlightLines` in shiki-highlighter.ts escapes text with. */
const DECODE: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"' };
const ENCODE: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };

const decode = (html: string) => html.replace(/&(?:amp|lt|gt|quot);/g, (e) => DECODE[e] ?? e);
const encode = (text: string) => text.replace(/[&<>"]/g, (c) => ENCODE[c] ?? c);

/**
 * Wraps each case-insensitive match of `query` in a highlighted line of diff
 * HTML in `<mark>`. Matches are found in the line's text, as the match count
 * reads it: across token spans, and never inside an escaped entity.
 */
export function highlightSearchInHtml(
  html: string,
  query: string | undefined,
  markStyle: string,
): string {
  if (!query) return html;
  // Even indices hold escaped text, odd ones the tags between it.
  const parts = html.split(/(<[^>]*>)/);
  const texts = parts.map((part, i) => (i % 2 === 0 ? decode(part) : ''));
  const line = texts.join('').toLowerCase();
  const needle = query.toLowerCase();
  const matches: Array<[number, number]> = [];
  for (let at = line.indexOf(needle); at !== -1; at = line.indexOf(needle, at + needle.length)) {
    matches.push([at, at + needle.length]);
  }
  if (matches.length === 0) return html;

  const open = `<mark style="${markStyle}">`;
  let offset = 0;
  return parts
    .map((part, i) => {
      if (i % 2 === 1) return part;
      const text = texts[i];
      const start = offset;
      offset += text.length;
      let out = '';
      let pos = 0;
      for (const [from, to] of matches) {
        const a = Math.max(from - start, 0);
        const b = Math.min(to - start, text.length);
        if (a >= b) continue;
        out += `${encode(text.slice(pos, a))}${open}${encode(text.slice(a, b))}</mark>`;
        pos = b;
      }
      return out + encode(text.slice(pos));
    })
    .join('');
}

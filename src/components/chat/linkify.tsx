import { For } from 'solid-js';

export type TextPart = string | { url: string };

const WEB_URL = /https?:\/\/[^\s<>"'`]+/gi;
// Markdown emphasis and full-width punctuation end an address as ASCII punctuation does.
const TRAILING = /[.,;:!?'"\]*_~。、，：；！？）」』】…]$/u;

/** Sentence punctuation after an address ends the sentence; a `)` belongs to the
 *  address only when it closes a `(` inside it, as in Wikipedia links. */
function trimUrl(url: string): string {
  let end = url;
  for (;;) {
    if (TRAILING.test(end)) end = end.slice(0, -1);
    else if (end.endsWith(')') && end.split('(').length < end.split(')').length)
      end = end.slice(0, -1);
    else return end;
  }
}

/** Splits text into plain runs and the web addresses in it. Only http(s) links:
 *  the text is the agent's, and any other scheme could run something on click. */
export function splitLinks(text: string): TextPart[] {
  const parts: TextPart[] = [];
  let at = 0;
  for (const match of text.matchAll(WEB_URL)) {
    const url = trimUrl(match[0]);
    if (!/^https?:\/\/[^/]/i.test(url)) continue;
    if (match.index > at) parts.push(text.slice(at, match.index));
    parts.push({ url });
    at = match.index + url.length;
  }
  if (at < text.length) parts.push(text.slice(at));
  return parts;
}

/**
 * Agent text shown verbatim, with its web addresses clickable. Not Markdown: an
 * approval's text is the command itself, and link labels could disguise it.
 * `_blank` hands the link to the system browser on desktop and keeps the phone UI open.
 */
export function LinkifiedText(props: { text: string }) {
  return (
    <For each={splitLinks(props.text)}>
      {(part) =>
        typeof part === 'string' ? (
          part
        ) : (
          <a href={part.url} target="_blank" rel="noopener noreferrer">
            {part.url}
          </a>
        )
      }
    </For>
  );
}

import type { DocumentAnnotation } from './types';
import type { DocumentSelection } from './store';

/**
 * The message typed into the interactive session for a scoped instruction.
 * That session runs in the checkout with the user watching, so it is asked to
 * edit directly and told where. The user's own words come first: the bar over
 * the terminal shows the start of the last prompt, and it should read them,
 * not the scaffolding.
 */
export function buildInteractivePrompt(
  documentPath: string,
  selection: DocumentSelection,
  instruction: string,
): string {
  const where = selection.wholeDocument
    ? 'the whole document'
    : selection.heading
      ? `lines ${selection.startLine}-${selection.endLine} (under "${selection.heading}")`
      : `lines ${selection.startLine}-${selection.endLine}`;
  const parts = [instruction.trim(), `Document: ${documentPath}`, `Scope: ${where}.`];
  if (!selection.wholeDocument && selection.quote.trim()) {
    const quote = selection.quote
      .split('\n')
      .map((line) => `> ${line}`)
      .join('\n');
    parts.push(`The passage, verbatim:\n${quote}`);
  }
  return plainText(parts.join('\n\n'));
}

/** What a comment carries into the prompt; ids and timestamps mean nothing to the agent. */
export type PromptComment = Pick<DocumentAnnotation, 'kind' | 'text' | 'anchor' | 'answer'>;

/**
 * One message that hands the agent every listed comment at once, so it can
 * address them in a single pass. Each names its passage by quote rather than
 * line numbers: the anchors were taken against an older version and may have
 * drifted, the quote is what the agent can search for.
 */
export function buildCommentsPrompt(documentPath: string, comments: PromptComment[]): string {
  const items = comments.map((c, i) => {
    const label = c.kind === 'note' ? 'Comment' : 'Question';
    const under = c.anchor.heading ? ` (under "${c.anchor.heading}")` : '';
    const lines = [`${i + 1}. ${label}${under}:`, c.text.trim()];
    if (c.answer) lines.push(`Earlier answer from ${c.answer.agentName}:`, c.answer.text.trim());
    const quote = c.anchor.quote.trim();
    if (quote) {
      const quoted = quote
        .split('\n')
        .map((line) => `> ${line}`)
        .join('\n');
      lines.push(`On the passage:\n${quoted}`);
    }
    return lines.join('\n');
  });
  const count = comments.length === 1 ? 'comment' : `${comments.length} comments`;
  const parts = [
    // Questions want an answer, not an edit; one rule covers both kinds.
    `Address my ${count} on this document: edit it where a comment asks for a change, and answer any question here.`,
    `Document: ${documentPath}`,
    ...items,
  ];
  return plainText(parts.join('\n\n'));
}

/**
 * The passage comes from a file the app did not write and is pasted into a
 * live terminal. An ESC or a stray `\r` in it would arrive as keystrokes —
 * enough to end the paste and answer the agent's next prompt — so every C0
 * control but tab and newline is dropped.
 */
function plainText(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '');
}

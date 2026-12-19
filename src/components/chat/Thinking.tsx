import type { ChatItem } from '../../../electron/shared/agent-chat-types';
import { createChatMarkdown } from './chat-markdown';

/** A thought's first line, without the bold Codex sets its headings in. */
function headline(text: string) {
  return text.trim().split('\n', 1)[0].replace(/\*\*/g, '');
}

/** What the agent shared of its reasoning, folded away until the reader opens it:
 *  few want it, and it can run long. */
export function Thinking(props: { item: ChatItem }) {
  const html = createChatMarkdown(
    () => props.item.text,
    () => false,
  );
  return (
    // The id sits outside the fold, so a search jump opens it like a tool row.
    <div data-chat-id={props.item.id}>
      <details class="chat-tool chat-thinking">
        <summary>
          <span class="chat-tool-type">Thinking</span>
          <span class="chat-tool-label">{headline(props.item.text)}</span>
        </summary>
        <div
          class="chat-markdown chat-activity-narration chat-thinking-body"
          // eslint-disable-next-line solid/no-innerhtml -- sanitized by renderChatMarkdown
          innerHTML={html()}
        />
      </details>
    </div>
  );
}

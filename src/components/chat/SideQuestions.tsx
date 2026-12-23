import { For, Show, createEffect, createSignal, on, useContext } from 'solid-js';
import type { ChatCommand, SideExchange } from '../../../electron/shared/agent-chat-types';
import { ChatFilesContext, renderChatMarkdown } from './chat-markdown';

/** Asks the agent a question beside the conversation, with the earlier answers. */
export type AskSideQuestion = (question: string, history: SideExchange[]) => Promise<string>;

/** Offered in completion: answered by the app's panel, not sent as a message. */
export const BTW_COMMAND: ChatCommand = {
  name: 'btw',
  description: 'Ask a quick side question without interrupting or adding to the conversation',
  argumentHint: '<question>',
};

interface Exchange {
  id: number;
  question: string;
  response?: string;
  error?: string;
}

/** The question in a `/btw` draft: empty when none is typed yet, undefined for other drafts. */
export function sideQuestion(text: string): string | undefined {
  const match = /^\/btw(?:\s+([\s\S]*))?$/.exec(text.trim());
  return match ? (match[1] ?? '').trim() : undefined;
}

/**
 * `/btw` questions and their answers, kept until the panel closes, as in Claude's
 * apps. Closing forgets them; they were never part of the conversation.
 */
export function createSideQuestions(agent: () => AskSideQuestion | undefined) {
  const [exchanges, setExchanges] = createSignal<Exchange[]>([]);
  let nextId = 0;
  // An answer that lands after the panel closed has no row left to fill.
  const settle = (id: number, patch: Partial<Exchange>) =>
    setExchanges((list) => list.map((entry) => (entry.id === id ? { ...entry, ...patch } : entry)));

  async function ask(question: string) {
    const askAgent = agent();
    if (!askAgent) return;
    const history = exchanges().flatMap((entry) =>
      entry.response === undefined ? [] : [{ question: entry.question, response: entry.response }],
    );
    const id = nextId++;
    setExchanges((list) => [...list, { id, question }]);
    try {
      settle(id, { response: await askAgent(question, history) });
    } catch (error) {
      // Electron wraps every IPC rejection; the reason after the prefix is what users need.
      const reason = error instanceof Error ? error.message : String(error);
      settle(id, {
        error: reason.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, ''),
      });
    }
  }

  return { exchanges, ask, close: () => setExchanges([]) };
}

type SideQuestions = ReturnType<typeof createSideQuestions>;

function Answer(props: { exchange: Exchange }) {
  const files = useContext(ChatFilesContext);
  return (
    <Show
      when={props.exchange.response !== undefined}
      fallback={
        <Show when={props.exchange.error} fallback={<p class="chat-aside-pending">Answering…</p>}>
          <p class="chat-aside-error" role="alert">
            {props.exchange.error}
          </p>
        </Show>
      }
    >
      <div
        class="chat-markdown"
        // eslint-disable-next-line solid/no-innerhtml -- sanitized by renderChatMarkdown
        innerHTML={renderChatMarkdown(props.exchange.response ?? '', files)}
      />
    </Show>
  );
}

/** A narrow panel beside the conversation for `/btw` answers and their follow-ups. */
export function SideQuestionPanel(props: { side: SideQuestions; onClose: () => void }) {
  let log: HTMLDivElement | undefined;
  let input: HTMLTextAreaElement | undefined;
  // Each question and answer arrives at the bottom; keep it in view.
  createEffect(() => {
    if (props.side.exchanges().length && log) log.scrollTop = log.scrollHeight;
  });
  // The keyboard follows the panel: Esc in the composer would stop Claude's turn instead.
  createEffect(
    on(
      () => props.side.exchanges().length > 0,
      (open) => open && input?.focus(),
    ),
  );
  function onPanelKeyDown(event: KeyboardEvent) {
    if (event.key !== 'Escape' || event.isComposing) return;
    // Handled here, so the app's own Esc shortcut leaves other views alone.
    event.preventDefault();
    event.stopPropagation();
    props.onClose();
  }
  function onKeyDown(event: KeyboardEvent & { currentTarget: HTMLTextAreaElement }) {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    const question = event.currentTarget.value.trim();
    if (!question) return;
    event.currentTarget.value = '';
    void props.side.ask(question);
  }
  return (
    <Show when={props.side.exchanges().length}>
      <aside class="chat-aside" aria-label="Side question" onKeyDown={onPanelKeyDown}>
        <header class="chat-aside-header">
          <span title="Answered from this conversation, without tools. Not added to it.">
            Side question
          </span>
          <button
            type="button"
            class="chat-aside-close"
            aria-label="Close side question"
            title="Close (Esc)"
            onClick={() => props.onClose()}
          >
            ×
          </button>
        </header>
        <div ref={log} class="chat-aside-log">
          <For each={props.side.exchanges()}>
            {(exchange) => (
              <div class="chat-aside-exchange">
                <p class="chat-aside-question">{exchange.question}</p>
                <Answer exchange={exchange} />
              </div>
            )}
          </For>
        </div>
        <textarea
          ref={input}
          class="chat-aside-input"
          rows={2}
          placeholder="Ask a follow-up…"
          aria-label="Follow-up side question"
          onKeyDown={onKeyDown}
        />
      </aside>
    </Show>
  );
}

import { createSignal, For, Show, untrack } from 'solid-js';
import type {
  AgentPromptPeek,
  PromptMenu,
  PromptMenuOption,
} from '../../electron/shared/prompt-menu';
import { errMessage } from '../lib/log';
import { getAgentHookStatus } from '../store/agentHookStatus';
import { pickPromptOption, replyToPrompt } from '../store/promptPeek';
import { AnswerText } from './board/CardAnswers';
import type { Draft } from './thread-reply-drafts';
import './prompt-peek.css';

// The same dialog still on screen after this has not taken the answer, or asks again.
const REARM_MS = 3000;

interface PromptAnswerOptions {
  target: { taskId: string; agentId: string };
  /** The agent's screen as last read; empty when there is none to answer. */
  peek: () => AgentPromptPeek | null | undefined;
  /** Held by the caller, so a reply half typed or on its way can outlive this view of it. */
  draft: Draft;
  /** For a choice that asks for typing. */
  focusReply?: () => void;
  onAnswered?: () => void;
}

/** Answers what a terminal agent asks, from its dialog's choices or with typed text. */
export function createPromptAnswer(opts: PromptAnswerOptions) {
  const { text, setText, busy, setBusy, error, setError } = opts.draft;
  // What went wrong before says something here only about a reply that is still unsent.
  if (!untrack(() => busy() || text().trim())) setError('');
  const [answered, setAnswered] = createSignal<PromptMenu | null>(null);
  const menu = () => opts.peek()?.menu ?? null;
  /** Part of it is not shown, so what a choice would approve cannot be read here. */
  const cut = () => !!menu()?.cut;
  /** An approval whose choices cannot be read: what is typed there could accept it. */
  const unread = () =>
    !!opts.peek() && !menu() && getAgentHookStatus(opts.target.agentId)?.prompt === 'permission';
  // One action at a time: a second key before the agent redraws would still match.
  const run = async (action: () => Promise<boolean>) => {
    const shown = menu();
    if (busy()) return;
    setBusy(true);
    setError('');
    try {
      if (!(await action())) return void setError('The question changed. Look again.');
      setAnswered(shown);
      setTimeout(() => setAnswered(null), REARM_MS);
      opts.onAnswered?.();
    } catch (err) {
      setError(errMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const pick = (option: PromptMenuOption) => {
    const shown = menu();
    if (option.typed) opts.focusReply?.();
    else if (shown && !shown.cut) void run(() => pickPromptOption(opts.target, shown, option));
  };
  const send = () => {
    const reply = text();
    if (!reply.trim()) return;
    void run(async () => {
      await replyToPrompt({ target: opts.target, menu: menu(), text: reply });
      // More may have been typed while it was on its way.
      if (text() === reply) setText('');
      return true;
    });
  };
  const choices = () => (cut() ? [] : (menu()?.options.filter((o) => !o.typed) ?? []));
  const canReply = () =>
    !!opts.peek() && !cut() && !unread() && (!menu() || !!menu()?.options.some((o) => o.typed));
  /** Why it takes no answer here. */
  const note = () => {
    if (cut()) return 'Part of it is not shown. Open the task to answer.';
    return unread() ? 'Open the task to answer.' : '';
  };
  /** The dialog on screen has its answer; it goes once the agent redraws. */
  const done = () => answered() !== null && answered() === menu();
  return { menu, choices, canReply, note, error, pick, send, done };
}

/** The question as the agent's screen shows it. */
export function PromptText(props: {
  peek: AgentPromptPeek | null | undefined;
  note: string;
  /** Where the text scrolls, for a caller that limits its height. */
  ref?: (box: HTMLElement) => void;
  /** Laid over the text's last visible line while its end has yet to be scrolled to. */
  more?: string;
}) {
  const menu = () => props.peek?.menu;
  return (
    <>
      <div class="prompt-peek-screen">
        <pre
          ref={(box) => props.ref?.(box)}
          class="prompt-peek-text"
          classList={{ 'thread-screen': !menu() }}
          tabIndex={props.ref ? 0 : undefined}
        >
          {(menu()?.body ?? props.peek?.tail ?? []).join('\n')}
        </pre>
        <Show when={props.more}>
          <p class="prompt-peek-more">{props.more}</p>
        </Show>
      </div>
      <Show when={props.note}>
        <p class="prompt-peek-note">{props.note}</p>
      </Show>
    </>
  );
}

/** A dialog's choices, with the number that picks each where a key press does. */
export function PromptChoices(props: {
  options: PromptMenuOption[];
  numbers?: boolean;
  disabled?: boolean;
  onPick: (option: PromptMenuOption) => void;
}) {
  return (
    <ul class="prompt-peek-choices">
      <For each={props.options}>
        {(option) => (
          <li>
            <button type="button" disabled={props.disabled} onClick={() => props.onPick(option)}>
              <Show when={props.numbers}>
                <kbd>{option.n}</kbd>
              </Show>
              <AnswerText option={option} />
            </button>
          </li>
        )}
      </For>
    </ul>
  );
}

export function ReplyBox(props: { draft: Draft; label?: string; onSend: () => void }) {
  const text = () => props.draft.text();
  return (
    <div class="prompt-peek-reply">
      <textarea
        class="prompt-peek-input"
        rows={2}
        placeholder="Type a reply, Enter sends"
        aria-label={props.label ?? 'Reply'}
        value={text()}
        onInput={(event) => props.draft.setText(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
          event.preventDefault();
          props.onSend();
        }}
      />
      <button
        type="button"
        class="prompt-peek-send"
        disabled={props.draft.busy() || !text().trim()}
        onClick={() => props.onSend()}
      >
        Send
      </button>
    </div>
  );
}

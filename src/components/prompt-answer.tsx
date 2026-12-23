import { createSignal, For, Show } from 'solid-js';
import type {
  AgentPromptPeek,
  PromptMenu,
  PromptMenuOption,
} from '../../electron/shared/prompt-menu';
import { errMessage } from '../lib/log';
import { pickPromptOption, replyToPrompt } from '../store/promptPeek';
import { answerLabel } from './board/CardAnswers';
import './prompt-peek.css';

// The same dialog still on screen after this has not taken the answer, or asks again.
const REARM_MS = 3000;

/** A reply being typed. */
export interface Draft {
  text: () => string;
  setText: (text: string) => void;
}

interface PromptAnswerOptions {
  target: { taskId: string; agentId: string };
  /** The agent's screen as last read; empty when there is none to answer. */
  peek: () => AgentPromptPeek | null | undefined;
  /** Held by the caller, so a half-typed reply can outlive this view of it. */
  draft: Draft;
  /** For a choice that asks for typing. */
  focusReply?: () => void;
  onAnswered?: () => void;
}

/** Answers what a terminal agent asks, from its dialog's choices or with typed text. */
export function createPromptAnswer(opts: PromptAnswerOptions) {
  const { text, setText } = opts.draft;
  const [error, setError] = createSignal('');
  const [answered, setAnswered] = createSignal<PromptMenu | null>(null);
  const menu = () => opts.peek()?.menu ?? null;
  // One action at a time: a second key before the agent redraws would still match.
  let busy = false;
  const run = async (action: () => Promise<boolean>) => {
    const shown = menu();
    if (busy) return;
    busy = true;
    setError('');
    try {
      if (!(await action())) return void setError('The question changed. Look again.');
      setAnswered(shown);
      setTimeout(() => setAnswered(null), REARM_MS);
      opts.onAnswered?.();
    } catch (err) {
      setError(errMessage(err));
    } finally {
      busy = false;
    }
  };
  const pick = (option: PromptMenuOption) => {
    const shown = menu();
    if (option.typed) opts.focusReply?.();
    else if (shown) void run(() => pickPromptOption(opts.target, shown, option));
  };
  const send = () => {
    const reply = text();
    if (!reply.trim()) return;
    void run(async () => {
      await replyToPrompt({ target: opts.target, menu: menu(), text: reply });
      setText('');
      return true;
    });
  };
  const choices = () => menu()?.options.filter((o) => !o.typed) ?? [];
  const canReply = () => !!opts.peek() && (!menu() || !!menu()?.options.some((o) => o.typed));
  /** The dialog on screen has its answer; it goes once the agent redraws. */
  const done = () => answered() !== null && answered() === menu();
  return { menu, choices, canReply, error, pick, send, done };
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
            <button
              type="button"
              title={option.detail}
              disabled={props.disabled}
              onClick={() => props.onPick(option)}
            >
              <Show when={props.numbers}>
                <kbd>{option.n}</kbd>
              </Show>
              {answerLabel(option)}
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
        disabled={!text().trim()}
        onClick={() => props.onSend()}
      >
        Send
      </button>
    </div>
  );
}

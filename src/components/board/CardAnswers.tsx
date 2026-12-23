import { createSignal, For, Show } from 'solid-js';
import type { PromptMenu, PromptMenuOption } from '../../../electron/shared/prompt-menu';
import { warn as logWarn } from '../../lib/log';
import { createPromptPeek, pickPromptOption } from '../../store/promptPeek';
import { getTaskOpenQuestion } from '../../store/taskStatus';
import { AskRow } from './TaskStatus';

/** The agent's open dialog and where to send a choice, as CardAnswers takes them. */
export interface CardQuestion {
  target: { taskId: string; agentId: string };
  menu: PromptMenu;
}

/**
 * The asking agent's dialog on `taskId`, read off its screen while `watch`
 * holds; undefined while nothing is read or part of it is not shown, so the card
 * shows its plain Answer.
 */
export function createCardQuestion(
  taskId: () => string,
  watch: () => boolean,
): () => CardQuestion | undefined {
  const question = () => getTaskOpenQuestion(taskId());
  const peek = createPromptPeek(() => (watch() ? question()?.agentId : undefined));
  return () => {
    const agentId = question()?.agentId;
    const menu = peek()?.menu;
    return agentId && menu && !menu.cut
      ? { target: { taskId: taskId(), agentId }, menu }
      : undefined;
  };
}

/** A number key on a focused card presses that answer, if the card offers it, the way the dialog takes it. */
export function pressAnswerKey(event: KeyboardEvent, card: HTMLElement | undefined): void {
  if (event.repeat || event.altKey || event.ctrlKey || event.metaKey) return;
  if (!/^[1-9]$/.test(event.key) || event.target instanceof HTMLInputElement) return;
  const button = card?.querySelector<HTMLElement>(`[data-answer="${event.key}"]`);
  if (!button) return;
  event.preventDefault();
  button.click();
}

/** The dialog's text without its blank lines, for the card; the peek shows it whole. */
export function questionText(menu: PromptMenu): string {
  return menu.body.filter(Boolean).join('\n');
}

/** Options that ask for typing open the peek, so their button says so. */
export function answerLabel(option: PromptMenuOption): string {
  if (!option.typed) return option.label;
  return /^no\b/i.test(option.label) ? 'No…' : 'Reply…';
}

/** A choice that permits something, in the words agents use for it. */
const GRANTS = /^(?:yes|allow|always|approve|accept|proceed|(?:i )?trust|use this|don['’]t ask)\b/i;

/**
 * A choice in full. The rows below its label can hold the rest of a wrapped one,
 * such as the folder a lasting permission covers, so they show beside it. `brief`
 * leaves them out where they can only describe an option of a plain question.
 */
export function AnswerText(props: { option: PromptMenuOption; brief?: boolean }) {
  const detail = () => {
    const { typed, label, detail } = props.option;
    return typed || (props.brief && !GRANTS.test(label)) ? undefined : detail;
  };
  return (
    <span class="answer-text">
      {answerLabel(props.option)}
      <Show when={detail()}>{(text) => <span class="answer-detail"> {text()}</span>}</Show>
    </span>
  );
}

/**
 * The agent's choices on a Needs-you card. A choice is typed into the agent
 * only if the same dialog is still on screen; options that need a typed answer
 * open the peek instead. Unless the card shows the dialog `whole`, it offers only
 * Answer, for the peek: nobody should approve a command they saw part of.
 */
export function CardAnswers(props: {
  target: { taskId: string; agentId: string };
  menu: PromptMenu;
  whole: boolean;
  /** Opens the peek beside `anchor`; `reply` puts the keyboard in its reply box. */
  onPeek: (anchor: HTMLElement, reply: boolean) => void;
}) {
  // One answer per dialog read: until the agent redraws, a second press would
  // still match and its key would land in whatever comes next.
  const [answered, setAnswered] = createSignal<PromptMenu | null>(null);
  const done = () => answered() === props.menu;
  // A dialog that changed in the meantime takes no key; the next read redraws the buttons.
  const pick = (option: PromptMenuOption, button: HTMLElement) => {
    if (done()) return;
    if (option.typed) return props.onPeek(button, true);
    const menu = props.menu;
    setAnswered(menu);
    pickPromptOption(props.target, menu, option).then(
      (sent) => sent || setAnswered(null),
      (err: unknown) => {
        setAnswered(null);
        logWarn('card-answers', 'answer failed', { err });
      },
    );
  };
  return (
    <Show
      when={props.whole}
      fallback={
        <AskRow
          label="Not all shown"
          action="Answer"
          onAct={(button) => props.onPeek(button, false)}
        />
      }
    >
      <div class="task-board-ask task-board-answers">
        <For each={props.menu.options}>
          {(option, i) => (
            <button
              type="button"
              class="task-board-act"
              classList={{ primary: i() === 0 }}
              data-answer={option.n}
              title={[option.label, option.detail].filter(Boolean).join('\n')}
              aria-keyshortcuts={String(option.n)}
              disabled={done()}
              onClick={(event) => pick(option, event.currentTarget)}
            >
              <span class="task-board-answer-n" aria-hidden="true">
                {option.n}
              </span>
              <AnswerText option={option} brief />
            </button>
          )}
        </For>
      </div>
    </Show>
  );
}

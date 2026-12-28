import { createEffect, createSignal, on, Show, untrack } from 'solid-js';
import { Portal } from 'solid-js/web';
import { isAgentChat } from '../store/agent-chat';
import { store } from '../store/core';
import { createPromptPeek } from '../store/promptPeek';
import { computeAttentionEntries, jumpToWaitingTask } from '../store/sidebar-attention';
import { getTaskOpenQuestion } from '../store/taskStatus';
import { createPopover } from './create-popover';
import { createReadToEnd } from './create-read-to-end';
import { askingPanel } from '../store/task-state';
import { createPromptAnswer, PromptChoices, PromptText, ReplyBox } from './prompt-answer';
import { createDraft } from './thread-reply-drafts';

interface PeekTarget {
  taskId: string;
  agentId: string;
  anchor: HTMLElement;
  /** Opened to type an answer: the reply box gets focus. */
  reply: boolean;
}

const [target, setTarget] = createSignal<PeekTarget | null>(null);
// The panel's CSS width, so it can be placed before it renders.
const PANEL_WIDTH = 384;
const GAP = 8;

/** Opens the peek beside `anchor` for the task's waiting agent; nothing when none waits. */
export function openPromptPeek(taskId: string, anchor: HTMLElement, reply = false): void {
  const agentId = getTaskOpenQuestion(taskId)?.agentId;
  if (agentId) setTarget({ taskId, agentId, anchor, reply });
}

export function closePromptPeek(): void {
  setTarget(null);
}

/** A terminal agent's question can be read and answered here; a chat agent's opens its chat. */
export function canPeekTask(taskId: string): boolean {
  const agentId = getTaskOpenQuestion(taskId)?.agentId;
  return !!agentId && !isAgentChat(store.tasks[taskId], agentId);
}

/** The next task the peek can answer, in the sidebar's Needs-you order, wrapping around. */
export function nextWaitingTaskId(taskId: string): string | null {
  const ids = [
    ...new Set(
      computeAttentionEntries()
        .filter((entry) => entry.kind === 'question' && canPeekTask(entry.taskId))
        .map((entry) => entry.taskId),
    ),
  ];
  const next = ids[(ids.indexOf(taskId) + 1) % ids.length];
  return next && next !== taskId ? next : null;
}

// The next task's card or sidebar row, matching where the peek was opened from.
function anchorFor(taskId: string, previous: HTMLElement): HTMLElement {
  const selector = previous.closest('[data-board-card]')
    ? `[data-board-card="${CSS.escape(taskId)}"]`
    : `[data-attention-task="${CSS.escape(taskId)}"]`;
  return document.querySelector<HTMLElement>(selector) ?? previous;
}

// Beside the anchor's card (or the anchor itself, like a sidebar row), on the side
// with room, kept inside the window: beside a card's button it would cover the cards below.
// The stylesheet moves it up from `--peek-top` when it would reach past the window.
function placement(anchor: HTMLElement): Record<'left' | 'top' | '--peek-top', string> {
  const rect = (anchor.closest<HTMLElement>('[data-board-card]') ?? anchor).getBoundingClientRect();
  const right = rect.right + GAP;
  const left =
    right + PANEL_WIDTH <= window.innerWidth ? right : Math.max(GAP, rect.left - GAP - PANEL_WIDTH);
  const top = Math.min(Math.max(GAP, rect.top), Math.max(GAP, window.innerHeight - 320));
  return { left: `${left}px`, top: `${top}px`, '--peek-top': `${top}px` };
}

/**
 * The agent's full question beside its card or sidebar row, answerable without
 * opening the task: a number picks a choice once the question's end was in view,
 * the reply box sends a typed answer,
 * Tab moves to the next waiting question, O opens this one and Esc closes.
 */
export function PromptPeek() {
  let panel: HTMLDivElement | undefined;
  // Kept past closing: Escape hands focus back to it after the target is cleared.
  let anchor: HTMLElement | undefined;
  const popover = createPopover(
    () => target()?.anchor ?? anchor,
    () => panel,
  );
  createEffect(() => {
    anchor = target()?.anchor ?? anchor;
  });
  // After an answer the keyboard goes back where it was, unless the task opened.
  const close = (refocus: boolean) => {
    popover.setShown(false);
    if (refocus && anchor?.isConnected) anchor.focus();
  };
  createEffect(() => popover.setShown(target() !== null));
  createEffect(() => {
    if (!popover.open()) setTarget(null);
  });
  return (
    // Keyed: each task gets a fresh body, so a half-typed reply never follows Tab.
    // Portalled: the app shell's layout would otherwise pin the fixed panel to itself.
    <Show when={target()} keyed>
      {(t) => (
        <Portal>
          <div
            ref={panel}
            class="prompt-peek"
            role="dialog"
            tabIndex={-1}
            aria-label={`Question from ${store.tasks[t.taskId]?.name ?? 'task'}`}
            style={placement(t.anchor)}
          >
            <PeekBody
              target={t}
              onDone={close}
              onOpenTask={() => jumpToWaitingTask(t.taskId, askingPanel(t.taskId))}
              onNext={() => goNext(t)}
              autoFocus
            />
          </div>
        </Portal>
      )}
    </Show>
  );
}

/**
 * The question, its choices and the reply box, for one waiting agent. Mount a
 * new one for another agent.
 */
export function PeekBody(props: {
  target: { taskId: string; agentId: string; reply: boolean };
  /** Answered, or about to open the task: whether focus should go back where it was. */
  onDone: (refocus: boolean) => void;
  /** Shows the task itself, after `onDone(false)`: nothing to read here, or O was pressed. */
  onOpenTask: () => void;
  /** Tab: the next waiting question. */
  onNext: () => void;
  /** Takes the keyboard once the question shows. */
  autoFocus?: boolean;
}) {
  let body: HTMLDivElement | undefined;
  let text: HTMLElement | undefined;
  // The parent is keyed on the target, so this body never sees another one.
  const target = untrack(() => props.target);
  const peek = createPromptPeek(() => target.agentId);
  const draft = createDraft();
  const { menu, choices, canReply, note, error, pick, send } = createPromptAnswer({
    target,
    peek,
    draft,
    focusReply: () => body?.querySelector<HTMLElement>('textarea')?.focus(),
    onAnswered: () => props.onDone(true),
  });
  const readToEnd = createReadToEnd(
    () => menu() ?? !!peek(),
    () => text,
  );
  /** Nobody should approve a command whose end they have not had in view. */
  const held = () => choices().length > 0 && !readToEnd();
  const more = () => {
    if (!peek() || readToEnd()) return '';
    return held() ? 'More below. Scroll to the end to answer.' : 'More below';
  };
  // Focus lands once the first read shows what there is to focus.
  createEffect(
    on(
      () => peek() !== undefined,
      (loaded) => {
        if (!loaded) return;
        // Nothing to read (no terminal mirror): the task itself is the only place to answer.
        if (peek() === null) return openTask();
        if (!props.autoFocus) return;
        queueMicrotask(() => {
          const reply = body?.querySelector<HTMLElement>('textarea');
          const first = body?.querySelector<HTMLElement>('.prompt-peek-choices button');
          // On the text while the choices wait for it, so the arrow keys scroll it.
          if (target.reply && reply) return reply.focus();
          // In a small window the choices can be below the fold: the text shows first.
          ((held() ? text : first) || reply || body)?.focus({ preventScroll: true });
        });
      },
    ),
  );
  const openTask = () => {
    props.onDone(false);
    props.onOpenTask();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.target instanceof HTMLTextAreaElement) return;
    if (event.repeat || event.altKey || event.ctrlKey || event.metaKey) return;
    const option = menu()?.options.find((o) => String(o.n) === event.key);
    if (option && (option.typed || !held())) pick(option);
    else if (option) text?.focus();
    // Shift+Tab stays the browser's, so focus can still move back inside the popup.
    else if (event.key === 'Tab' && !event.shiftKey) props.onNext();
    else if (event.key.toLowerCase() === 'o') openTask();
    else return;
    event.preventDefault();
  };
  return (
    <div ref={body} class="prompt-peek-body" tabIndex={-1} onKeyDown={onKeyDown}>
      <p class="prompt-peek-head">{store.tasks[target.taskId]?.name}</p>
      <Show when={peek()} fallback={<p class="prompt-peek-note">Reading…</p>}>
        <PromptText peek={peek()} note={note()} ref={(box) => (text = box)} more={more()} />
      </Show>
      <Show when={choices().length > 0}>
        <PromptChoices options={choices()} numbers disabled={held()} onPick={pick} />
      </Show>
      <Show when={canReply()}>
        <ReplyBox draft={draft} onSend={send} />
      </Show>
      <p class="prompt-peek-error" role="alert">
        {error()}
      </p>
      <PeekKeys />
    </div>
  );
}

function goNext(current: PeekTarget): void {
  const next = nextWaitingTaskId(current.taskId);
  if (next) openPromptPeek(next, anchorFor(next, current.anchor));
}

function PeekKeys() {
  return (
    <p class="prompt-peek-foot">
      <span>
        <kbd>Tab</kbd> next question
      </span>
      <span>
        <kbd>O</kbd> open task
      </span>
      <span>
        <kbd>Esc</kbd> close
      </span>
    </p>
  );
}

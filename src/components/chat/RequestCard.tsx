import { For, Show, createEffect, createSignal, on, onCleanup, untrack } from 'solid-js';
import { getDeepActiveElement } from '../../lib/dom-focus';
import { errMessage } from '../../lib/log';
import type {
  ChatDecision,
  ChatQuestion,
  ChatReply,
  ChatRequest,
} from '../../../electron/shared/agent-chat-types';
import { CheckIcon, CloseIcon, SendIcon } from '../icons';
import { DiffView } from './DiffView';
import { LinkifiedText } from './linkify';

export type RespondToRequest = (request: ChatRequest, reply: ChatReply) => Promise<void>;

/**
 * Whether the user has words in flight here. Focusing the composer is how the app
 * hands a chat panel the keyboard, so a focused *empty* composer means "waiting",
 * not "typing" — only unsent text is worth protecting the caret for.
 */
const holdsUnsentText = (node: Element | null): boolean => {
  if (node instanceof HTMLTextAreaElement || node instanceof HTMLInputElement)
    return node.value.trim() !== '';
  return node instanceof HTMLElement && node.isContentEditable && !!node.textContent?.trim();
};

const modalOpen = () => !!document.querySelector('[aria-modal="true"]');

// Modified keys belong to the app, e.g. Alt+Arrow switches panes.
const modified = (event: KeyboardEvent) =>
  event.altKey || event.ctrlKey || event.metaKey || event.shiftKey;

const NEXT_KEYS = new Set(['ArrowDown', 'ArrowRight']);
const PREVIOUS_KEYS = new Set(['ArrowUp', 'ArrowLeft']);

/**
 * Cards holding focus the app gave them rather than the user. Keys pressed then
 * may have been meant for the composer, so Enter answers, as the hint says, but
 * the Space after a typed word must not approve anything. Focus arriving without
 * a Tab or a press on the card counts as given, such as a closing dialog handing
 * it back; Tab, the arrow keys or the pointer hand the card to the user.
 */
const placedFocus = new WeakSet<Element>();

export const writtenAnswer = (card: Element): HTMLInputElement | undefined =>
  [...card.querySelectorAll('input')].find(holdsUnsentText);

/**
 * Gives the keyboard to a request card's default choice so Enter alone answers it.
 * Questions have nothing safe to preselect, so they start on their first control.
 * An answer already given goes first: typing on and pressing Enter must not approve
 * or switch to another option.
 * Returns whether the card now holds focus.
 */
export function focusRequestCard(card: Element | null | undefined): boolean {
  if (!card) return false;
  (
    writtenAnswer(card) ??
    card.querySelector<HTMLElement>('.chat-request-default, [aria-pressed="true"]') ??
    card.querySelector<HTMLElement>('button, input')
  )?.focus();
  const holds = card.contains(getDeepActiveElement());
  if (holds) placedFocus.add(card);
  return holds;
}

interface RequestProps {
  agentName: string;
  request: ChatRequest;
  onOpenFile?: (path: string) => void;
  canOpenFile?: (path: string) => boolean;
}

/** What the user picked and typed into a request that is not answered yet. */
export function createRequestDraft() {
  // Options and typed text are kept apart, so a click never writes into the text field.
  const [selected, setSelected] = createSignal<Record<string, string[]>>({});
  const [typed, setTyped] = createSignal<Record<string, string>>({});
  // What to do instead of the approval; Decline sends it with the refusal.
  const [note, setNote] = createSignal('');
  return { selected, setSelected, typed, setTyped, note, setNote };
}

export type RequestDraft = ReturnType<typeof createRequestDraft>;

/** What the agent wants to do, with the change it would make; a question has only the heading. */
function RequestSubject(props: RequestProps) {
  return (
    <>
      <strong>
        {props.request.kind === 'question'
          ? `${props.agentName} needs your input`
          : // Naming the action still has to read as a gate, not as a status line.
            `Approval needed${props.request.action ? `: ${props.request.action}` : ''}`}
      </strong>
      <Show when={props.request.kind === 'approval'}>
        <p class="chat-request-text">
          <LinkifiedText text={props.request.text} />
        </p>
        <For each={props.request.diffs}>
          {(diff) => (
            <DiffView
              diff={diff}
              applied={false}
              onOpenFile={props.onOpenFile}
              canOpenFile={props.canOpenFile}
            />
          )}
        </For>
        <Show when={props.request.details}>
          <details class="chat-request-details" open={props.request.partial}>
            <summary>Details</summary>
            <pre>{props.request.details}</pre>
          </details>
        </Show>
      </Show>
    </>
  );
}

/** A request shown to someone who may only watch: what the agent asks, with the way to
 *  be allowed to reply in place of the answers. */
export function ViewOnlyRequest(props: RequestProps & { onEnableReplies: () => void }) {
  return (
    <section
      class="chat-request"
      data-default={props.request.defaultToNo ? 'decline' : 'allow'}
      aria-label={`${props.agentName} request`}
    >
      <RequestSubject {...props} />
      <For each={props.request.questions}>
        {(q) => (
          <div class="chat-request-question">
            <LinkifiedText text={q.question} />
            <Show when={q.options.length}>
              <ul class="chat-option-list">
                <For each={q.options}>
                  {(option) => (
                    <li>
                      {option.label}
                      <Show when={option.description}>
                        <span class="chat-option-description">{option.description}</span>
                      </Show>
                    </li>
                  )}
                </For>
              </ul>
            </Show>
          </div>
        )}
      </For>
      <div class="chat-options">
        <button onClick={() => props.onEnableReplies()}>Enable replies</button>
      </div>
    </section>
  );
}

/**
 * One pending approval or question from the agent, answerable from the keyboard:
 * the card opens on its default choice so Enter alone resolves it.
 */
export function RequestCard(
  props: RequestProps & {
    respond: RespondToRequest;
    /** The user is looking at this chat and this is the request they should answer first. */
    autoFocus: boolean;
    onResolved: () => void;
    /** Moves the keyboard to the field that takes text typed while a button has it. */
    onTyping: () => void;
    /** Where the host keeps what is typed, if this card can go while its request stays. */
    draft?: RequestDraft;
  },
) {
  // A card belongs to one request, so its draft never changes.
  const { selected, setSelected, typed, setTyped, note, setNote } = untrack(
    () => props.draft ?? createRequestDraft(),
  );
  const [inNote, setInNote] = createSignal(false);
  const [pending, setPending] = createSignal(false);
  const [error, setError] = createSignal('');
  let card: HTMLElement | undefined;
  const userFocus = () => card && placedFocus.delete(card);
  // Set while a Tab or a press on the card moves focus. Focus moves as that input's
  // default action, in the same task, so the mark ends with the task.
  let navigating = false;
  let navigationTimer: ReturnType<typeof setTimeout> | undefined;
  const navigate = () => {
    navigating = true;
    clearTimeout(navigationTimer);
    navigationTimer = setTimeout(() => (navigating = false));
  };
  // Captured on the document: a Tab's keydown fires on the element focus is leaving.
  const onTab = (event: KeyboardEvent) => {
    if (event.key === 'Tab' && !event.altKey && !event.ctrlKey && !event.metaKey) navigate();
  };
  document.addEventListener('keydown', onTab, true);
  onCleanup(() => {
    document.removeEventListener('keydown', onTab, true);
    clearTimeout(navigationTimer);
  });
  /** Focus arriving from outside is the user's only if they moved it here: a dialog
   *  handing it back as it closes looks just like a visit by Tab. */
  const arrive = (event: FocusEvent) => {
    const from = event.relatedTarget;
    if (!card || (from instanceof Node && card.contains(from))) return;
    if (navigating) placedFocus.delete(card);
    else placedFocus.add(card);
  };
  const allowIsDefault = () => props.request.kind === 'approval' && !props.request.defaultToNo;
  // Only an approval can be remembered; an answer to a question is not a permission.
  const canRemember = () =>
    props.request.kind === 'approval' && props.request.canAlwaysAllow === true;
  // Open the card on the choice the user most likely wants so Enter alone answers it.
  createEffect(
    on(
      () => props.autoFocus,
      (autoFocus) => {
        if (!autoFocus || modalOpen()) return;
        const active = getDeepActiveElement();
        const inChat =
          card?.closest('.chat-ui')?.contains(active) && !active?.closest('.chat-cards');
        // Focus elsewhere in the app (a dialog, another panel, a card the host shows in the
        // chat) belongs to that place.
        if (active && active !== document.body && !inChat) return;
        // Never pull the caret out of a half-written message — Enter there means "send
        // my message" — and never re-grab focus this card already holds.
        if (card?.contains(active) || holdsUnsentText(active)) return;
        focusRequestCard(card);
      },
    ),
  );
  async function submit(decision: ChatDecision) {
    if (pending()) return;
    const element = card;
    const heldFocus = !!element?.contains(getDeepActiveElement());
    setPending(true);
    setError('');
    try {
      const instead = decision === 'decline' ? note().trim() : '';
      await props.respond(props.request, {
        decision,
        answers: answers(),
        ...(instead ? { note: instead } : {}),
      });
      // The state notification may remove the card before the IPC response arrives,
      // which leaves focus on the body rather than on anything the user chose.
      const active = getDeepActiveElement();
      if (
        heldFocus &&
        !modalOpen() &&
        (element?.contains(active) || active === document.body || active === null)
      )
        props.onResolved();
    } catch (error) {
      setError(errMessage(error));
    } finally {
      setPending(false);
    }
  }
  /** A single choice is an option or typed text, never both; a multi-select adds any
   *  typed text to the options it ticks. Typed text goes out as entered: a secret's
   *  spaces may be part of it. */
  const answerTo = (q: ChatQuestion) =>
    [...(selected()[q.id] ?? []), typed()[q.id] ?? ''].filter((part) => part.trim()).join(', ');
  const answers = () =>
    Object.fromEntries((props.request.questions ?? []).map((q) => [q.id, answerTo(q)]));
  const isPicked = (q: ChatQuestion, label: string) => (selected()[q.id] ?? []).includes(label);
  const pick = (q: ChatQuestion, label: string) => {
    const previous = selected()[q.id] ?? [];
    const next = !q.multiSelect
      ? [label]
      : previous.includes(label)
        ? previous.filter((entry) => entry !== label)
        : [...previous, label];
    setSelected({ ...selected(), [q.id]: next });
    if (!q.multiSelect) setTyped({ ...typed(), [q.id]: '' });
  };
  const type = (q: ChatQuestion, text: string) => {
    setTyped({ ...typed(), [q.id]: text });
    if (!q.multiSelect) setSelected({ ...selected(), [q.id]: [] });
  };
  const hint = () => {
    const choices = props.request.questions?.filter((q) => q.options.length) ?? [];
    if (choices.some((q) => !q.multiSelect)) return 'Arrow keys move, Enter chooses';
    if (choices.length) return 'Arrow keys move, Enter toggles';
    if (props.request.kind === 'question') return '';
    if (inNote())
      return note().trim() ? 'Enter declines and sends your note' : 'Type what to do instead';
    return allowIsDefault() ? 'Enter allows once' : 'Enter declines';
  };
  /** Swallows a Space on a button the app focused; returns whether it did. */
  const ignoreStraySpace = (event: KeyboardEvent): boolean => {
    if (event.key === 'Tab' || NEXT_KEYS.has(event.key) || PREVIOUS_KEYS.has(event.key))
      userFocus();
    if (
      !card ||
      !placedFocus.has(card) ||
      event.key !== ' ' ||
      !(event.target instanceof HTMLButtonElement)
    )
      return false;
    event.preventDefault();
    return true;
  };
  /** The card can take the keyboard while the user is about to write, or while the Enter that
   *  opened its task is still held. The text goes on in a field, so the Enter that ends it
   *  approves nothing, and a held Enter answers nothing. Returns whether it was either. */
  const wasNotForCard = (event: KeyboardEvent): boolean => {
    if (!(event.target instanceof HTMLButtonElement)) return false;
    if (event.altKey || event.ctrlKey || event.metaKey) return false;
    if (event.key === 'Enter' && event.repeat) event.preventDefault();
    // The browser enters the character where the focus is once this handler is through.
    else if (event.key.length === 1 && event.key !== ' ') props.onTyping();
    else return false;
    return true;
  };
  /** Arrow keys walk the card's choices like a menu; text inputs keep them for the caret. */
  const moveFocus = (event: KeyboardEvent) => {
    const step = NEXT_KEYS.has(event.key) ? 1 : PREVIOUS_KEYS.has(event.key) ? -1 : 0;
    if (!step || modified(event) || !(event.target instanceof HTMLButtonElement) || !card) return;
    const choices = [
      ...card.querySelectorAll<HTMLButtonElement>('.chat-options button:not(:disabled)'),
    ];
    const at = choices.indexOf(event.target);
    if (at < 0) return;
    event.preventDefault();
    choices[(at + step + choices.length) % choices.length]?.focus();
  };
  /** Enter on a single choice answers its question, then moves on to the next open
   *  question, or sends the answers once none is left — one keystroke per question. */
  const choose = (q: ChatQuestion, label: string) => {
    pick(q, label);
    const open = (props.request.questions ?? []).findIndex((other) => !answerTo(other));
    if (open < 0) return void submit('accept');
    card
      ?.querySelectorAll('.chat-request-question')
      [open]?.querySelector<HTMLElement>('button, input')
      ?.focus();
  };
  return (
    <section
      class="chat-request"
      data-default={props.request.defaultToNo ? 'decline' : 'allow'}
      aria-label={`${props.agentName} request`}
      ref={card}
      onKeyDown={(event) => {
        if (!wasNotForCard(event) && !ignoreStraySpace(event)) moveFocus(event);
      }}
      // A button clicks on Space's keyup, so that is swallowed as well.
      onKeyUp={ignoreStraySpace}
      // Opening the file or unfolding the diff keeps the keyboard where it was, so Enter
      // still answers. A Space is then meant for what was clicked, never for the choice.
      onPointerDown={(event) => {
        if (event.target.closest('.chat-diff button')) {
          if (card) placedFocus.add(card);
          return;
        }
        userFocus();
        navigate();
      }}
      onMouseDown={(event) => {
        if (event.target.closest('.chat-diff button')) event.preventDefault();
      }}
      onFocusIn={arrive}
    >
      <RequestSubject {...props} />
      <For each={props.request.questions}>
        {(q) => (
          // Not a <label>: a label forwards a click on its text to the first option.
          <div class="chat-request-question" role="group" aria-label={q.question}>
            <LinkifiedText text={q.question} />
            <div class="chat-options">
              <For each={q.options}>
                {(option) => (
                  <button
                    disabled={pending()}
                    aria-pressed={isPicked(q, option.label)}
                    // A click only marks the choice, so a stray click or tap never sends.
                    onClick={() => pick(q, option.label)}
                    // A multi-select keeps native Enter: it toggles and waits for more.
                    onKeyDown={(event) => {
                      if (q.multiSelect || event.key !== 'Enter' || modified(event)) return;
                      event.preventDefault();
                      // A held Enter would otherwise answer every question with its first option.
                      if (!event.repeat) choose(q, option.label);
                    }}
                  >
                    {option.label}
                    <Show when={option.description}>
                      <span class="chat-option-description">{option.description}</span>
                    </Show>
                  </button>
                )}
              </For>
            </div>
            <input
              aria-label={q.question}
              placeholder={
                !q.options.length
                  ? 'Your answer'
                  : q.multiSelect
                    ? 'Add your own answer'
                    : 'Or type your own answer'
              }
              type={q.isSecret ? 'password' : 'text'}
              value={typed()[q.id] ?? ''}
              onInput={(event) => type(q, event.currentTarget.value)}
            />
          </div>
        )}
      </For>
      <div class="chat-options">
        <button
          class={allowIsDefault() ? 'chat-request-default btn-with-icon' : 'btn-with-icon'}
          disabled={pending() || props.request.questions?.some((q) => !answerTo(q))}
          onClick={() => void submit('accept')}
        >
          <Show when={props.request.kind === 'question'} fallback={<CheckIcon size={14} />}>
            <SendIcon size={14} />
          </Show>
          {props.request.kind === 'question' ? 'Submit answers' : 'Allow once'}
        </button>
        <Show when={canRemember()}>
          <button
            class="btn-with-icon"
            disabled={pending()}
            title={props.request.alwaysAllowNote}
            onClick={() => void submit('accept-always')}
          >
            <CheckIcon size={14} />
            Always allow
          </button>
        </Show>
        <Show when={props.request.kind === 'approval'}>
          <button
            class={
              props.request.defaultToNo ? 'chat-request-default btn-with-icon' : 'btn-with-icon'
            }
            disabled={pending()}
            onClick={() => void submit('decline')}
          >
            <CloseIcon size={14} />
            Decline
          </button>
        </Show>
      </div>
      <Show when={props.request.kind === 'approval'}>
        <input
          class="chat-request-instead"
          aria-label={`Decline and tell ${props.agentName} what to do instead`}
          placeholder={`Or tell ${props.agentName} what to do instead`}
          // Names the on-screen keyboard's Enter key, where the hint below is not shown.
          enterkeyhint="send"
          disabled={pending()}
          value={note()}
          onInput={(event) => setNote(event.currentTarget.value)}
          onFocus={() => setInNote(true)}
          onBlur={() => setInNote(false)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || modified(event) || event.isComposing) return;
            event.preventDefault();
            // An empty note decides nothing; a plain decline is the Decline button.
            if (note().trim()) void submit('decline');
          }}
        />
      </Show>
      <Show when={canRemember() && props.request.alwaysAllowNote}>
        {/* Said out loud, not hidden in a tooltip: remembering can outlive the session. */}
        <p class="chat-request-note">Always allow will {props.request.alwaysAllowNote}.</p>
      </Show>
      <Show when={hint()}>
        <p class="chat-request-hint">{hint()}</p>
      </Show>
      <Show when={error()}>
        <p role="alert">{error()}</p>
      </Show>
    </section>
  );
}

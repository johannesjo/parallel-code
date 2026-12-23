import { render } from 'solid-js/web';
import { Show, createSignal } from 'solid-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RequestCard, focusRequestCard } from './RequestCard';
import { createFocusRestore } from '../../lib/focus-restore';
import type { ChatRequest } from '../../../electron/shared/agent-chat-types';

let host: HTMLDivElement;
let composer: HTMLTextAreaElement;
let container: HTMLDivElement;
let dispose: () => void;
let shown: (next: { request: ChatRequest; autoFocus: boolean } | undefined) => void;
const respond = vi.fn(async () => undefined);
const onResolved = vi.fn(() => composer.focus());
/** What the host can open; none by default, as in a card outside a task's chat. */
let files: { onOpenFile?: (path: string) => void; canOpenFile?: (path: string) => boolean };
const approval = (overrides: Partial<ChatRequest> = {}): ChatRequest => ({
  id: 7,
  since: 1,
  kind: 'approval',
  text: 'Run npm test?',
  ...overrides,
});
const edit = () =>
  approval({
    action: 'Edit',
    text: 'Edit: src/dates.ts',
    diffs: [{ path: 'src/dates.ts', diff: '-old line\n+new line', added: 1, removed: 1 }],
  });
const question = (): ChatRequest =>
  approval({
    kind: 'question',
    text: 'Claude needs your input',
    questions: [
      {
        id: 'scope',
        question: 'Which scope?',
        isSecret: false,
        options: [{ label: 'Narrow', description: 'Only this file' }],
      },
    ],
  });
const focused = () => document.activeElement?.textContent;
// An option's first text is its label; its description follows.
const button = (label: string) =>
  [...container.querySelectorAll('button')].find(
    (node) => node.textContent === label || node.firstChild?.textContent === label,
  );
/** Presses Space where focus is; returns whether the card swallowed it. */
const space = (type: 'keydown' | 'keyup') => {
  const event = new KeyboardEvent(type, { key: ' ', bubbles: true, cancelable: true });
  document.activeElement?.dispatchEvent(event);
  return event.defaultPrevented;
};
/** A Tab press: its keydown fires where focus is leaving, then focus moves, which happy-dom
 *  leaves to the test. */
function tabTo(target: HTMLElement | undefined) {
  document.activeElement?.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }),
  );
  target?.focus();
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
async function act(action: () => unknown) {
  await action();
  await settle();
}
/** Shows the card; the same request object keeps its card, as the store's reconcile does. */
async function show(request: ChatRequest, autoFocus = true) {
  await act(() => shown({ request, autoFocus }));
}
const hide = () => act(() => shown(undefined));

beforeEach(() => {
  vi.clearAllMocks();
  files = {};
  host = document.createElement('div');
  document.body.append(host);
  host.className = 'chat-ui';
  container = document.createElement('div');
  composer = document.createElement('textarea');
  host.append(container, composer);
  const [current, setCurrent] = createSignal<{ request: ChatRequest; autoFocus: boolean }>();
  shown = setCurrent;
  dispose = render(
    () => (
      <Show when={current()?.request} keyed>
        {(request) => (
          <RequestCard
            request={request}
            respond={respond}
            agentName="Claude"
            autoFocus={current()?.autoFocus ?? false}
            onResolved={onResolved}
            onTyping={() => composer.focus()}
            {...files}
          />
        )}
      </Show>
    ),
    container,
  );
});
afterEach(() => {
  dispose();
  host.remove();
});

const twoQuestions = (): ChatRequest =>
  approval({
    kind: 'question',
    text: 'Claude needs your input',
    questions: [
      {
        id: 'scope',
        question: 'Which scope?',
        isSecret: false,
        options: [
          { label: 'Narrow', description: '' },
          { label: 'Wide', description: '' },
        ],
      },
      {
        id: 'tests',
        question: 'Add tests?',
        isSecret: false,
        options: [
          { label: 'Yes', description: '' },
          { label: 'No', description: '' },
        ],
      },
    ],
  });

describe('approval card keyboard handling', () => {
  it('leaves focus in an external input, including an empty dialog input', async () => {
    const outside = document.createElement('input');
    document.body.append(outside);
    try {
      outside.focus();
      await show(approval());
      expect(document.activeElement).toBe(outside);
    } finally {
      outside.remove();
    }
  });

  it('leaves focus in a card the host shows inside the chat', async () => {
    const cards = document.createElement('div');
    cards.className = 'chat-cards';
    const start = document.createElement('button');
    cards.append(start);
    host.prepend(cards);
    start.focus();
    await show(approval());
    expect(document.activeElement).toBe(start);
  });

  it('does not focus an approval behind a modal even if its input has not focused yet', async () => {
    const modal = document.createElement('div');
    modal.setAttribute('aria-modal', 'true');
    document.body.append(modal);
    try {
      composer.focus();
      await show(approval());
      expect(document.activeElement).toBe(composer);
    } finally {
      modal.remove();
    }
  });

  it('restores focus when the state update removes the card before IPC resolves', async () => {
    let release = () => {};
    respond.mockImplementationOnce(
      () =>
        new Promise<undefined>((resolve) => {
          release = () => resolve(undefined);
        }),
    );
    await show(approval());
    await act(() => button('Allow once')?.click());
    await hide();
    await act(() => release());
    expect(onResolved).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(composer);
  });

  it('does not restore focus after removal if the user moved to another input', async () => {
    let release = () => {};
    respond.mockImplementationOnce(
      () =>
        new Promise<undefined>((resolve) => {
          release = () => resolve(undefined);
        }),
    );
    await show(approval());
    await act(() => button('Allow once')?.click());
    await hide();
    composer.focus();
    await act(() => release());
    expect(onResolved).not.toHaveBeenCalled();
  });

  it('opens on Allow once so Enter approves, then hands the keyboard back', async () => {
    await show(approval());
    expect(focused()).toBe('Allow once');
    expect(button('Allow once')?.className).toContain('chat-request-default');
    // A focused button is what makes Enter mean "allow"; prove it reaches respond.
    await act(() => (document.activeElement as HTMLButtonElement).click());
    expect(respond).toHaveBeenCalledWith(approval(), { decision: 'accept', answers: {} });
    expect(onResolved).toHaveBeenCalled();
  });

  it('ignores a Space meant for the composer on the choice it focused itself', async () => {
    composer.focus();
    await show(approval());
    // The user started typing a message as the card arrived: no click may follow.
    expect(space('keydown')).toBe(true);
    expect(space('keyup')).toBe(true);
    // Once the user moves through the choices, Space works as on any button.
    document.activeElement?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }),
    );
    expect(focused()).toBe('Decline');
    expect(space('keydown')).toBe(false);
  });

  it('ignores a stray Space on a choice the chat view focused, too', async () => {
    // Switching to the task hands the keyboard to its pending request.
    await show(approval(), false);
    composer.focus();
    expect(focusRequestCard(container.querySelector('.chat-request'))).toBe(true);
    expect(focused()).toBe('Allow once');
    const event = new KeyboardEvent('keyup', { key: ' ', bubbles: true, cancelable: true });
    document.activeElement?.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    // A later visit by Tab is the user's own.
    composer.focus();
    tabTo(button('Allow once'));
    const later = new KeyboardEvent('keyup', { key: ' ', bubbles: true, cancelable: true });
    document.activeElement?.dispatchEvent(later);
    expect(later.defaultPrevented).toBe(false);
  });

  it('returns to a half-written answer, where Enter cannot approve', async () => {
    await show(approval(), false);
    const instead = container.querySelector<HTMLInputElement>('.chat-request-instead');
    if (!instead) throw new Error('Missing note field');
    instead.value = 'Use pnpm';
    composer.focus();
    expect(focusRequestCard(container.querySelector('.chat-request'))).toBe(true);
    expect(document.activeElement).toBe(instead);
  });

  it('returns to the option already picked, so Enter sends that one', async () => {
    await show(twoQuestions(), false);
    button('Wide')?.click();
    composer.focus();
    expect(focusRequestCard(container.querySelector('.chat-request'))).toBe(true);
    expect(focused()).toBe('Wide');
  });

  it('lets Space press a choice the user tabbed to', async () => {
    await show(approval(), false);
    tabTo(button('Decline'));
    const event = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true });
    document.activeElement?.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  });

  it('lets Space press a choice the user clicked into', async () => {
    composer.focus();
    await show(approval(), false);
    // A press focuses what it lands on as its mousedown's default action, which happy-dom skips.
    button('Decline')?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    button('Decline')?.focus();
    expect(space('keydown')).toBe(false);
  });

  it('answers nothing with a Space after a click in the diff', async () => {
    files = { onOpenFile: vi.fn(), canOpenFile: () => true };
    const clickFileName = () => {
      const name = container.querySelector('.chat-diff-path');
      name?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      name?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    };
    await show(edit());
    expect(focused()).toBe('Allow once');
    // The click leaves the keyboard on the choice; Space is for what was clicked, or to scroll.
    clickFileName();
    expect(space('keydown')).toBe(true);
    expect(space('keyup')).toBe(true);
    // So it is when the user had moved the keyboard to the choice before.
    tabTo(button('Allow once'));
    expect(space('keydown')).toBe(false);
    clickFileName();
    expect(space('keydown')).toBe(true);
  });

  it('ignores a stray Space on a choice a closing dialog hands focus back to', async () => {
    // A dialog that hands focus back once it closes, as the app's dialogs do.
    const [open, setOpen] = createSignal(false);
    const layer = document.createElement('div');
    document.body.append(layer);
    const disposeDialog = render(() => {
      createFocusRestore(open);
      return (
        <Show when={open()}>
          <div role="dialog" aria-modal="true">
            <input aria-label="Name" />
          </div>
        </Show>
      );
    }, layer);
    try {
      composer.focus();
      await show(approval());
      expect(focused()).toBe('Allow once');
      await act(() => setOpen(true));
      layer.querySelector('input')?.focus();
      // The dialog closes as the user types in it: their next Space lands on the choice.
      await act(() => setOpen(false));
      await vi.waitFor(() => expect(focused()).toBe('Allow once'));
      expect(space('keydown')).toBe(true);
      expect(space('keyup')).toBe(true);
      // Tab hands the card to the user, as it always does.
      tabTo(button('Decline'));
      expect(space('keydown')).toBe(false);
    } finally {
      disposeDialog();
      layer.remove();
    }
  });

  it('opens on Decline when the agent forbids a one-keystroke approval', async () => {
    await show(approval({ defaultToNo: true }));
    expect(focused()).toBe('Decline');
    expect(button('Decline')?.className).toContain('chat-request-default');
    expect(button('Allow once')?.className).not.toContain('chat-request-default');
  });

  it('leaves the keyboard alone for a chat the user is not working in', async () => {
    composer.focus();
    await show(approval(), false);
    expect(document.activeElement).toBe(composer);
  });

  it('never pulls the caret out of a half-written message', async () => {
    composer.value = 'also please check the';
    composer.focus();
    await show(approval());
    expect(document.activeElement).toBe(composer);
    // The card still marks its default, so Enter in the card means allow once.
    expect(button('Allow once')?.className).toContain('chat-request-default');
  });

  it('takes focus from an empty composer, which is how a chat panel idles', async () => {
    // Focusing the composer is how the app hands this panel the keyboard, so an
    // empty focused composer must not be mistaken for the user typing.
    composer.focus();
    await show(approval());
    expect(focused()).toBe('Allow once');
  });

  it('keeps the keyboard where the user moved it during the response round-trip', async () => {
    let release = () => {};
    respond.mockImplementationOnce(
      () => new Promise<undefined>((resolve) => (release = () => resolve(undefined))),
    );
    await show(approval());
    await act(() => (document.activeElement as HTMLButtonElement).click());
    composer.focus(); // The user clicked away while the IPC call was in flight.
    await act(() => {
      release();
    });
    expect(onResolved).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(composer);
  });

  it('does not re-grab focus when an older request resolves ahead of it', async () => {
    const request = approval();
    await show(request, false);
    const decline = button('Decline');
    decline?.focus();
    // The card ahead of this one resolved, so this one becomes the first request.
    await show(request, true);
    expect(document.activeElement).toBe(decline);
  });

  it('starts a question on its first answer control instead of a default choice', async () => {
    await show(question());
    expect(document.activeElement).toBe(button('Narrow'));
    expect(button('Submit answers')?.disabled).toBe(true);
  });
});

describe('choosing with arrow keys and Enter', () => {
  /** Dispatches like a keyboard does; returns whether the browser default still runs. */
  const press = async (key: string, init: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
    document.activeElement?.dispatchEvent(event);
    await settle();
    return !event.defaultPrevented;
  };

  it('walks the approval choices with arrow keys, wrapping at the ends', async () => {
    await show(approval());
    await press('ArrowRight');
    expect(focused()).toBe('Decline');
    await press('ArrowDown');
    expect(focused()).toBe('Allow once');
    await press('ArrowUp');
    expect(focused()).toBe('Decline');
  });

  it('answers a single question with arrows and one Enter', async () => {
    await show(question());
    expect(await press('Enter')).toBe(false);
    expect(respond).toHaveBeenCalledWith(question(), {
      decision: 'accept',
      answers: { scope: 'Narrow' },
    });
  });

  it('moves to the next open question, then sends once every question is answered', async () => {
    const request = twoQuestions();
    await show(request);
    await press('ArrowDown');
    expect(focused()).toBe('Wide');
    await press('Enter');
    expect(respond).not.toHaveBeenCalled();
    expect(focused()).toBe('Yes');
    await press('ArrowRight');
    await press('Enter');
    expect(respond).toHaveBeenCalledWith(request, {
      decision: 'accept',
      answers: { scope: 'Wide', tests: 'No' },
    });
  });

  it('moves on to a question that only takes typed text', async () => {
    const request = twoQuestions();
    request.questions = [
      ...(request.questions?.slice(0, 1) ?? []),
      { id: 'why', question: 'Why?', isSecret: false, options: [] },
    ];
    await show(request);
    await press('Enter');
    expect(respond).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(container.querySelectorAll('input')[1]);
  });

  it('moves from a single choice to an open multi-select instead of sending', async () => {
    const request = twoQuestions();
    request.questions = request.questions?.map((q, index) => ({ ...q, multiSelect: index === 1 }));
    await show(request);
    await press('Enter');
    expect(respond).not.toHaveBeenCalled();
    expect(focused()).toBe('Yes');
  });

  it('leaves Enter native on a multi-select so it toggles instead of sending', async () => {
    const request = twoQuestions();
    request.questions = request.questions?.map((q) => ({ ...q, multiSelect: true }));
    await show(request);
    expect(await press('Enter')).toBe(true);
    expect(respond).not.toHaveBeenCalled();
    expect(container.querySelector('.chat-request-hint')?.textContent).toBe(
      'Arrow keys move, Enter toggles',
    );
  });

  it('leaves modified arrows to the app, where Alt+Arrow switches panes', async () => {
    await show(approval());
    expect(await press('ArrowRight', { altKey: true })).toBe(true);
    expect(focused()).toBe('Allow once');
  });

  it('does not let a held Enter rush through every question', async () => {
    await show(twoQuestions());
    await press('Enter');
    expect(focused()).toBe('Yes');
    // Auto-repeat must neither pick nor fall through to a native click.
    expect(await press('Enter', { repeat: true })).toBe(false);
    expect(respond).not.toHaveBeenCalled();
    expect(button('Yes')?.getAttribute('aria-pressed')).toBe('false');
  });

  // A click on a waiting task puts the keyboard on Allow once, not where the user may be typing.
  it('moves text typed on a choice to the message field, so its Enter answers nothing', async () => {
    for (const request of [approval(), question()]) {
      await show(request);
      expect(document.activeElement).toBeInstanceOf(HTMLButtonElement);
      expect(await press('N', { shiftKey: true })).toBe(true);
      expect(document.activeElement).toBe(composer);
    }
  });

  it('leaves letters pressed with a modifier to the app', async () => {
    await show(approval());
    await press('k', { ctrlKey: true });
    expect(focused()).toBe('Allow once');
  });

  it('does not approve with an Enter still held from opening the task', async () => {
    await show(approval());
    expect(await press('Enter', { repeat: true })).toBe(false);
    // Pressed anew, it is the button's own.
    expect(await press('Enter')).toBe(true);
  });

  it('keeps arrow keys for the caret in a typed answer', async () => {
    await show(question());
    container.querySelector('input')?.focus();
    expect(await press('ArrowLeft')).toBe(true);
    expect(document.activeElement).toBe(container.querySelector('input'));
  });
});

describe('choosing with the mouse', () => {
  const field = (index = 0) => container.querySelectorAll('input')[index];
  async function type(text: string, index = 0) {
    const input = field(index);
    input.value = text;
    await act(() => input.dispatchEvent(new Event('input', { bubbles: true })));
  }

  it('marks a choice on click and leaves sending to Submit', async () => {
    const request = twoQuestions();
    await show(request);
    await act(() => button('Wide')?.click());
    await act(() => button('No')?.click());
    // A stray click or tap must never send; the user confirms with Submit.
    expect(respond).not.toHaveBeenCalled();
    expect(button('Wide')?.getAttribute('aria-pressed')).toBe('true');
    expect(field().value).toBe('');
    await act(() => button('Submit answers')?.click());
    expect(respond).toHaveBeenCalledWith(request, {
      decision: 'accept',
      answers: { scope: 'Wide', tests: 'No' },
    });
  });

  it('lets a later click change a choice before sending', async () => {
    const request = question();
    request.questions = request.questions?.map((q) => ({
      ...q,
      options: [...q.options, { label: 'Wide', description: '' }],
    }));
    await show(request);
    await act(() => button('Narrow')?.click());
    await act(() => button('Wide')?.click());
    expect(button('Narrow')?.getAttribute('aria-pressed')).toBe('false');
    expect(respond).not.toHaveBeenCalled();
    await act(() => button('Submit answers')?.click());
    expect(respond).toHaveBeenCalledWith(request, {
      decision: 'accept',
      answers: { scope: 'Wide' },
    });
  });

  it('lets a typed answer replace a single choice instead of adding to it', async () => {
    const request = twoQuestions();
    await show(request);
    await act(() => button('Wide')?.click());
    await type('Only the parser');
    expect(button('Wide')?.getAttribute('aria-pressed')).toBe('false');
    await act(() => button('No')?.click());
    await act(() => button('Submit answers')?.click());
    expect(respond).toHaveBeenCalledWith(request, {
      decision: 'accept',
      answers: {
        scope: 'Only the parser',
        tests: 'No',
      },
    });
  });

  it('lets a clicked option replace a typed single answer', async () => {
    const request = twoQuestions();
    await show(request);
    await type('Only the parser');
    await act(() => button('Narrow')?.click());
    expect(field().value).toBe('');
    await act(() => button('Yes')?.click());
    await act(() => button('Submit answers')?.click());
    expect(respond).toHaveBeenCalledWith(request, {
      decision: 'accept',
      answers: { scope: 'Narrow', tests: 'Yes' },
    });
  });

  it('keeps a typed extra next to the ticked options of a multi-select', async () => {
    const request = twoQuestions();
    request.questions = request.questions?.map((q) => ({ ...q, multiSelect: true }));
    await show(request);
    await type('Docs too');
    await act(() => button('Narrow')?.click());
    await act(() => button('Wide')?.click());
    await act(() => button('Narrow')?.click());
    expect(field().value).toBe('Docs too');
    await act(() => button('Yes')?.click());
    expect(respond).not.toHaveBeenCalled();
    await act(() => button('Submit answers')?.click());
    expect(respond).toHaveBeenCalledWith(request, {
      decision: 'accept',
      answers: {
        scope: 'Wide, Docs too',
        tests: 'Yes',
      },
    });
  });

  it('sends a typed secret exactly as entered', async () => {
    const request = approval({
      kind: 'question',
      questions: [{ id: 'token', question: 'Token?', isSecret: true, options: [] }],
    });
    await show(request);
    await type('  pass phrase ');
    await act(() => button('Submit answers')?.click());
    expect(respond).toHaveBeenCalledWith(request, {
      decision: 'accept',
      answers: { token: '  pass phrase ' },
    });
  });

  it('shows what each option means on the card, not only in a tooltip', async () => {
    await show(question());
    expect(button('Narrow')?.textContent).toContain('Only this file');
  });
});

describe('approval card contents', () => {
  it('offers Always allow only when the agent said this ask can be remembered', async () => {
    await show(approval());
    expect(button('Always allow')).toBeUndefined();
    const remembered = approval({
      canAlwaysAllow: true,
      alwaysAllowNote: 'always allow Bash(npm test:*) in this checkout’s local settings',
    });
    await show(remembered);
    // Remembering is never one keystroke away: Enter still allows once.
    expect(focused()).toBe('Allow once');
    // What it writes is on the card, not only in a tooltip.
    expect(container.querySelector('.chat-request-note')?.textContent).toContain(
      'this checkout’s local settings',
    );
    await act(() => button('Always allow')?.click());
    expect(respond).toHaveBeenCalledWith(remembered, { decision: 'accept-always', answers: {} });
  });

  it('does not pick an option when the question text is clicked', async () => {
    await show(question());
    const text = [...container.querySelectorAll<HTMLElement>('*')].find(
      (node) =>
        node.firstChild?.nodeType === Node.TEXT_NODE &&
        node.firstChild.textContent === 'Which scope?',
    );
    expect(text).toBeDefined();
    await act(() => text?.click());
    expect(button('Narrow')?.getAttribute('aria-pressed')).toBe('false');
    expect(button('Submit answers')?.disabled).toBe(true);
  });

  it('never offers to remember an answer to a question', async () => {
    await show({ ...question(), canAlwaysAllow: true, alwaysAllowNote: 'always allow Read' });
    expect(button('Always allow')).toBeUndefined();
    expect(container.querySelector('.chat-request-note')).toBeNull();
  });

  it('leads with the prompt sentence and keeps the raw arguments folded away', async () => {
    const request = approval({
      action: 'Run command',
      text: 'Claude wants to run npm test',
      details: 'Bash\n{\n  "command": "npm test"\n}',
    });
    await show(request);
    // Naming the action must not cost the card its "this is a gate" framing.
    expect(container.querySelector('strong')?.textContent).toBe('Approval needed: Run command');
    expect(container.querySelector('.chat-request-text')?.textContent).toBe(
      'Claude wants to run npm test',
    );
    const details = container.querySelector('details');
    expect(details?.open).toBe(false);
    expect(details?.querySelector('pre')?.textContent).toContain('"command": "npm test"');
  });

  it('opens on the raw arguments when its text leaves some out', async () => {
    await show(
      approval({
        text: 'Bash: npm test … (+1 more line)',
        details: 'Bash\ncommand:\n  npm test\n  npm publish',
        partial: true,
      }),
    );
    const details = container.querySelector('details');
    expect(details?.open).toBe(true);
    expect(details?.querySelector('pre')?.textContent).toContain('npm publish');
  });

  it('shows the change an edit asks to make without unfolding anything', async () => {
    await show(edit());
    const diff = container.querySelector('.chat-diff');
    expect(diff?.closest('details')).toBeNull();
    expect(diff?.querySelector('.chat-diff-path')?.textContent).toBe('src/dates.ts');
    // It scrolls, so it can take the keyboard focus and needs a name to be read out.
    expect(diff?.querySelector('[role="group"]')?.getAttribute('aria-label')).toBe(
      'Changes to src/dates.ts',
    );
    const lines = diff?.querySelectorAll('.chat-diff-line');
    expect(Array.from(lines ?? [], (line) => line.getAttribute('data-kind'))).toEqual([
      'del',
      'add',
    ]);
    expect(Array.from(lines ?? [], (line) => line.textContent)).toEqual(['old line', 'new line']);
  });

  it('opens the file an edit names on a click, which leaves Enter to the approval', async () => {
    const onOpenFile = vi.fn();
    files = { onOpenFile };
    await show(edit());
    expect(focused()).toBe('Allow once');
    const path = button('src/dates.ts');
    const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    path?.dispatchEvent(press);
    // The press alone would move the focus here, and Enter would then open the file again.
    expect(press.defaultPrevented).toBe(true);
    await act(() => path?.click());
    expect(onOpenFile.mock.calls).toEqual([['src/dates.ts']]);
    expect(focused()).toBe('Allow once');
    expect(respond).not.toHaveBeenCalled();
  });

  it('keeps the file name out of the choices the arrow keys walk', async () => {
    files = { onOpenFile: vi.fn() };
    await show(edit());
    const arrow = async (key: string) =>
      act(() =>
        document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })),
      );
    await arrow('ArrowRight');
    expect(focused()).toBe('Decline');
    await arrow('ArrowRight');
    expect(focused()).toBe('Allow once');
    tabTo(button('src/dates.ts'));
    await arrow('ArrowDown');
    expect(focused()).toBe('src/dates.ts');
  });

  it('shows the file name as plain text where the file cannot be opened', async () => {
    await show(edit());
    const path = () => container.querySelector('.chat-diff-path');
    expect(path()?.tagName).toBe('SPAN');
    files = { onOpenFile: vi.fn(), canOpenFile: () => false };
    await show(edit());
    expect(path()?.tagName).toBe('SPAN');
    expect(path()?.textContent).toBe('src/dates.ts');
  });
});

describe('declining with a note', () => {
  const note = () => container.querySelector<HTMLInputElement>('.chat-request-instead');
  async function write(text: string) {
    note()?.focus();
    await act(() => {
      const field = note();
      if (!field) return;
      field.value = text;
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }
  const enter = () =>
    act(() =>
      note()?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      ),
    );

  it('declines with the note on Enter, so the user sends no separate message', async () => {
    await show(approval());
    await write('  Use pnpm instead  ');
    expect(container.querySelector('.chat-request-hint')?.textContent).toBe(
      'Enter declines and sends your note',
    );
    // A phone shows no hint, so its keyboard's Enter key has to say it.
    expect(note()?.getAttribute('enterkeyhint')).toBe('send');
    await enter();
    expect(respond).toHaveBeenCalledWith(approval(), {
      decision: 'decline',
      answers: {},
      note: 'Use pnpm instead',
    });
  });

  it('sends a typed note with the Decline button too', async () => {
    await show(approval());
    await write('Run only the unit tests');
    await act(() => button('Decline')?.click());
    expect(respond).toHaveBeenCalledWith(approval(), {
      decision: 'decline',
      answers: {},
      note: 'Run only the unit tests',
    });
  });

  it('decides nothing on Enter in an empty note', async () => {
    await show(approval());
    await write('   ');
    expect(container.querySelector('.chat-request-hint')?.textContent).toBe(
      'Type what to do instead',
    );
    await enter();
    expect(respond).not.toHaveBeenCalled();
  });

  it('keeps a note out of an approval: it only says what to do instead', async () => {
    await show(approval());
    await write('Use pnpm instead');
    await act(() => button('Allow once')?.click());
    expect(respond).toHaveBeenCalledWith(approval(), { decision: 'accept', answers: {} });
  });

  it('offers no note on a question, which is answered rather than declined', async () => {
    await show(question());
    expect(note()).toBeNull();
  });
});

describe('links', () => {
  const links = () =>
    [...container.querySelectorAll('a')].map((link) => [link.textContent, link.target]);

  it('makes web addresses in a question clickable', async () => {
    const request = question();
    request.questions = request.questions?.map((q) => ({
      ...q,
      question: 'Merge https://github.com/o/r/pull/12?',
    }));
    await show(request);
    expect(links()).toEqual([['https://github.com/o/r/pull/12', '_blank']]);
    expect(container.querySelector('.chat-request-question')?.textContent).toContain(
      'Merge https://github.com/o/r/pull/12?',
    );
  });

  it('makes web addresses in an approval clickable but shows its text verbatim', async () => {
    await show(approval({ text: 'curl https://example.com/x  [a](https://b.c)' }));
    expect(container.querySelector('.chat-request-text')?.textContent).toBe(
      'curl https://example.com/x  [a](https://b.c)',
    );
    expect(links()).toEqual([
      ['https://example.com/x', '_blank'],
      ['https://b.c', '_blank'],
    ]);
  });
});

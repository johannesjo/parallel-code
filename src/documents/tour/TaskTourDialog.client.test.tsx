import { render } from 'solid-js/web';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '../../lib/ipc';
import { GIST_LABEL } from '../../lib/understanding-tour';
import { createTaskDocTour, type TaskDocTour, type TouredDocument } from './create-task-doc-tour';
import { TaskTourDialog } from './TaskTourDialog';

const channels = vi.hoisted(
  () =>
    [] as {
      onmessage: ((message: { type: string; text?: string; exitCode?: number }) => void) | null;
    }[],
);
vi.mock('../../lib/ipc', () => ({
  invoke: vi.fn(() => Promise.resolve()),
  Channel: class {
    onmessage = null;
    dispose = vi.fn();
    constructor() {
      channels.push(this);
    }
  },
}));
vi.mock('../../store/store', async () => {
  const { createStore } = await import('solid-js/store');
  const [store] = createStore({ askCodeProvider: 'minimax', agentEnvFiles: {} });
  return { store };
});

const disposers: (() => void)[] = [];
afterEach(() => {
  disposers.splice(0).forEach((dispose) => dispose());
  document.body.replaceChildren();
  channels.length = 0;
  vi.clearAllMocks();
});

// Long enough to be worth a tour; the tour refuses a document it could repeat whole.
const FILLER = 'The rest of this design note goes into detail nobody needs here. '.repeat(30);
const SYNC: TouredDocument = {
  kind: 'document',
  subject: 'docs/sync.md',
  content: [
    '# Sync design',
    'Devices exchange **operations**, never whole files.',
    '## Replay',
    'Every device replays the op log in order, so two devices end with the same state.',
    FILLER,
  ].join('\n\n'),
};
const PLAN: TouredDocument = { kind: 'plan', subject: 'plan.md', content: '# Plan\n\nShip it.' };

const card = (over: Record<string, unknown>) => ({
  label: 'KEY DECISION',
  body: 'Body text.',
  tone: 'neutral',
  ...over,
});
const TOUR_JSON = JSON.stringify({
  gist: card({ label: GIST_LABEL, title: 'Sync in one line' }),
  cards: [
    card({
      title: 'Operations, not files',
      source: 'Devices exchange operations, never whole files.',
    }),
  ],
});

async function flush() {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
}

/** A task's tour host and its view, as the task panel mounts the two. */
function mountTask() {
  const notify = vi.fn();
  const onImprove = vi.fn();
  const onCardView = vi.fn();
  let host: TaskDocTour | undefined;
  const root = document.createElement('div');
  document.body.append(root);
  disposers.push(
    render(() => {
      const made = createTaskDocTour({
        taskName: () => 'Task',
        worktreePath: () => '/repo',
        notify,
      });
      host = made;
      return (
        <TaskTourDialog host={made} onImprove={onImprove} onCardView={onCardView} zIndex={1450} />
      );
    }, root),
  );
  if (!host) throw new Error('The tour host was not created');
  return { host, notify, onImprove, onCardView };
}

/** Lets the model's answer to the run in flight arrive. */
async function finishRun(json = TOUR_JSON) {
  await flush();
  const run = channels[channels.length - 1];
  run?.onmessage?.({ type: 'chunk', text: json });
  run?.onmessage?.({ type: 'done', exitCode: 0 });
  await flush();
}

/** A task with a tour of `toured` on screen: written by one click, opened by the next. */
async function openTour(toured = SYNC) {
  const mounted = mountTask();
  mounted.host.request(toured);
  await finishRun();
  mounted.host.request(toured);
  await vi.waitFor(() => expect(document.querySelector('[data-block-index]')).not.toBeNull());
  return mounted;
}

const view = () => document.querySelector<HTMLElement>('.dialog-panel');
const balloon = () => {
  const el = document.querySelector<HTMLElement>('.doc-tour-balloon');
  if (!el) throw new Error('No balloon on screen');
  return el;
};
const button = (name: string) => {
  const found = [...document.querySelectorAll<HTMLButtonElement>('.dialog-panel button')].find(
    (el) => el.textContent?.trim() === name || el.getAttribute('aria-label') === name,
  );
  if (!found) throw new Error(`No button named ${name}`);
  return found;
};
/** What the model was asked, one entry per request. */
const prompts = () =>
  vi
    .mocked(invoke)
    .mock.calls.map(([, args]) => (args as { prompt?: string } | undefined)?.prompt)
    .filter((prompt): prompt is string => typeof prompt === 'string');

describe('a document tour in a task', () => {
  it('is written behind its button on the first click and plays on the document on the next', async () => {
    const { host, notify } = mountTask();

    host.request(SYNC);
    await flush();
    // Writing runs behind the task: nothing opens over it.
    expect(view()).toBeNull();
    expect(host.tour.controller.isLoading('document', 'docs/sync.md')).toBe(true);
    expect(notify).not.toHaveBeenCalled();

    await finishRun();
    expect(notify).toHaveBeenCalledExactlyOnceWith('Tour ready: docs/sync.md');
    expect(view()).toBeNull();

    host.request(SYNC);
    await vi.waitFor(() => expect(document.querySelector('[data-block-index]')).not.toBeNull());
    expect(view()?.textContent).toContain('Tour of docs/sync.md');
    // The document itself is on screen, with the tour's balloon on it.
    expect(view()?.querySelector('[data-block-index="0"]')?.textContent?.trim()).toBe(
      'Sync design',
    );
    expect(balloon().querySelector('.doc-tour-title')?.textContent).toBe('Sync in one line');
    expect(prompts()).toHaveLength(1);
  });

  it('switches to cards from the pressed focus view button, leaving the tour as it was', async () => {
    const { host, onCardView } = await openTour();

    expect(button('Focus view').getAttribute('aria-pressed')).toBe('true');
    button('Focus view').click();
    expect(onCardView).toHaveBeenCalledOnce();
    expect(host.tour.active()).toBe(true);
  });

  it('keeps the balloon inside the view, where Tab can reach it', async () => {
    await openTour();

    expect(view()?.contains(balloon())).toBe(true);
  });

  it('asks for a tour that can play on the page: every card quoting its passage', async () => {
    const { host } = mountTask();

    host.request(SYNC);
    await flush();

    expect(prompts()[0]).toContain('You explain a Markdown document');
    expect(prompts()[0]).toContain('copied character for character from the document');
  });

  it('tours the task’s plan as a plan, however short it is', async () => {
    const { host, notify } = mountTask();

    host.request(PLAN);
    await flush();

    expect(notify).not.toHaveBeenCalled();
    expect(prompts()[0]).toContain('You explain an implementation plan');
    expect(prompts()[0]).toContain('copied character for character from the document');
    expect(host.tour.controller.isLoading('plan', 'plan.md')).toBe(true);
  });

  it('says why a short document gets no tour, without a model run', async () => {
    const { host, notify } = mountTask();

    host.request({ kind: 'document', subject: 'docs/todo.md', content: '# To do\n\nNothing yet.' });
    await flush();

    expect(notify).toHaveBeenCalledExactlyOnceWith('This document is too short for a tour.');
    expect(prompts()).toHaveLength(0);
    expect(view()).toBeNull();
  });

  it('cancels a tour that is being written when its button is clicked again', async () => {
    const { host } = mountTask();

    host.request(SYNC);
    await flush();
    host.request(SYNC);
    await flush();

    expect(host.tour.controller.isLoading('document', 'docs/sync.md')).toBe(false);
    expect(prompts()).toHaveLength(1);
    expect(view()).toBeNull();
  });

  it('reports a tour that could not be written, and opens nothing', async () => {
    const { host, notify } = mountTask();

    host.request(SYNC);
    await finishRun('not json');

    expect(notify).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('Tour failed:'), {
      tone: 'error',
    });
    expect(view()).toBeNull();
  });

  it('closes with the tour, from the view’s own button', async () => {
    const { host } = await openTour();

    button('Close tour').click();

    expect(view()).toBeNull();
    expect(host.tour.active()).toBe(false);
  });

  it('closes on Escape with the focus in the document, one step at a time', async () => {
    const { host } = await openTour();
    host.tour.showNotes();

    const escape = () =>
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
    escape();
    // The notes go first; the tour and its view stay.
    expect(host.tour.view()).toBe('stops');
    expect(view()).not.toBeNull();

    escape();
    expect(view()).toBeNull();
  });

  it('opens a finished tour again without a second model run', async () => {
    const { host } = await openTour();
    button('Close tour').click();

    host.request(SYNC);

    expect(view()).not.toBeNull();
    expect(prompts()).toHaveLength(1);
  });

  it('writes the tour again when the text changed since, never playing the old one on it', async () => {
    const { host } = mountTask();
    host.request(SYNC);
    await finishRun();

    // The agent rewrote the document between the two clicks.
    host.request({
      ...SYNC,
      content: SYNC.content.replace('never whole files', 'not whole files'),
    });
    await flush();

    expect(view()).toBeNull();
    expect(prompts()).toHaveLength(2);
    expect(prompts()[1]).toContain('not whole files');
  });

  it('hands its notes to the task as a request that names the document, and steps aside', async () => {
    const { host, onImprove } = await openTour();
    button('Next').click();
    const shown = host.tour.controller.currentNode();
    if (!shown) throw new Error('No card on show');
    host.tour.toggleUnclear(shown);
    host.tour.showNotes();
    await flush();

    button('Improve the document').click();

    expect(onImprove).toHaveBeenCalledOnce();
    const request = String(onImprove.mock.calls[0][0]);
    expect(request.startsWith('Document: docs/sync.md\n\nImprove this document')).toBe(true);
    expect(request).toContain('"Devices exchange operations, never whole files."');
    // The task's prompt lies behind the view.
    expect(view()).toBeNull();
  });

  it('forgets its tours when the task changes', async () => {
    const { host } = await openTour();

    host.reset();
    expect(view()).toBeNull();
    expect(host.toured()).toBeNull();

    host.request(SYNC);
    await flush();
    // Nothing is left to open: the tour is written again.
    expect(view()).toBeNull();
    expect(prompts()).toHaveLength(2);
  });
});

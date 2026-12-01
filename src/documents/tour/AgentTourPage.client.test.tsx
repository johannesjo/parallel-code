import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { afterEach, expect, it, vi } from 'vitest';
import {
  createUnderstandingTour,
  type UnderstandingTourController,
} from '../../lib/create-understanding-tour';
import { invoke } from '../../lib/ipc';
import { parseAgentTour, type TourRef } from '../../lib/understanding-tour';
import { createAgentTourPage, type AgentTourPage } from './create-agent-tour-page';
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
  const [store] = createStore({ askCodeProvider: 'claude', agentEnvFiles: {} });
  return { store };
});

const disposers: (() => void)[] = [];
afterEach(() => {
  disposers.splice(0).forEach((dispose) => dispose());
  document.body.replaceChildren();
  channels.length = 0;
  vi.clearAllMocks();
});

function card(title: string, refs: TourRef[] = []) {
  return { label: 'KEY DECISION', title, body: `${title} body.`, tone: 'neutral', refs };
}

/** An agent's tour on its page, as the task panel shows it: on screen until the reader closes it. */
async function mountPage() {
  const [shown, setShown] = createSignal(true);
  const onClose = vi.fn(() => setShown(false));
  const openRef = vi.fn();
  const onCardView = vi.fn();
  let made: { controller: UnderstandingTourController; page: AgentTourPage } | undefined;
  const root = document.createElement('div');
  document.body.append(root);
  disposers.push(
    render(() => {
      const controller = createUnderstandingTour();
      controller.publish({
        subject: 'the retry bug',
        tour: parseAgentTour({
          subject: 'the retry bug',
          // The gist names a later card's title, so a stop found by its words would land
          // here; its own numbered heading would draw a stop found by number alone.
          gist: {
            ...card('Retries hide the failure'),
            body: 'The queue retries; see Backoff.\n\n## 2. Steps\n\nRetry, then wait.',
          },
          cards: [
            {
              ...card('Queue', [{ filePath: 'src/queue.ts', line: 4 }]),
              notes: 'Retries back off.',
            },
            card('Backoff'),
          ],
        }),
        context: '',
        worktreePath: '/repo',
      });
      const page = createAgentTourPage({ controller, shown, onClose, openRef });
      made = { controller, page };
      return <TaskTourDialog host={page} onCardView={onCardView} />;
    }, root),
  );
  if (!made) throw new Error('The page was not created');
  await vi.waitFor(() => expect(document.querySelector('[data-block-index]')).not.toBeNull());
  return { ...made, setShown, onClose, openRef, onCardView };
}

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
/** The page's block that holds a section heading. */
const sectionBlock = (heading: string) => {
  const found = [...document.querySelectorAll<HTMLElement>('.docws-doc [data-block-index]')].find(
    (el) => el.textContent?.trim() === heading,
  );
  if (!found) throw new Error(`No section ${heading}`);
  return Number(found.dataset.blockIndex);
};

async function answer(reply: string) {
  await vi.waitFor(() => expect(channels).toHaveLength(1));
  channels[0]?.onmessage?.({ type: 'chunk', text: reply });
  channels[0]?.onmessage?.({ type: 'done', exitCode: 0 });
}

it('shows the tour as a page of its cards and walks it section by section, writing nothing', async () => {
  const { page, openRef } = await mountPage();
  expect(document.querySelector('.task-tour-title')?.textContent).toBe('Tour of the retry bug');
  expect(page.tour.target()?.block).toBe(sectionBlock('1. Retries hide the failure'));
  expect(balloon().querySelector('.doc-tour-count')?.textContent).toBe('1 of 3');
  // The page shows the card; the balloon only carries what reading it needs.
  expect(balloon().querySelector('.doc-tour-title')).toBeNull();
  // Nothing on this page can be noted for a rewrite: the agent's tour is not a document.
  expect(document.querySelector('.doc-tour-notes-btn')).toBeNull();

  button('Next').click();
  expect(page.tour.target()?.block).toBe(sectionBlock('2. Queue'));
  // The badge numbers the stop already; the section's own number is not said twice.
  expect(balloon().querySelector('.doc-tour-where')?.textContent?.trim()).toBe('Queue');
  // The page has no fold for a card's notes, so they read as the section's last words.
  const notes = [...document.querySelectorAll('.docws-doc [data-block-index]')].find(
    (block) => block.textContent?.trim() === 'Retries back off.',
  );
  expect(notes?.previousElementSibling?.textContent?.trim()).toBe('Notes');
  expect(notes?.nextElementSibling?.textContent?.trim()).toBe('Refs: src/queue.ts:4');
  const ref = balloon().querySelector<HTMLButtonElement>('.understanding-ref');
  expect(ref?.textContent).toBe('src/queue.ts:4');
  ref?.click();
  expect(openRef).toHaveBeenCalledWith({ filePath: 'src/queue.ts', line: 4 });

  button('Next').click();
  expect(page.tour.target()?.block).toBe(sectionBlock('3. Backoff'));
  // The agent wrote the tour; the page never has one written.
  expect(vi.mocked(invoke)).not.toHaveBeenCalled();
  expect(channels).toHaveLength(0);
});

it('answers in the balloon without notes on a document, and finishing closes the page', async () => {
  const { page, controller, onClose } = await mountPage();
  void controller.ask('Why?');
  await answer(JSON.stringify({ cards: [card('Because')] }));
  await vi.waitFor(() =>
    expect(balloon().querySelector('.doc-tour-title')?.textContent).toBe('Because'),
  );
  expect(balloon().textContent).not.toContain('No passage in the document');
  expect(balloon().textContent).not.toContain('Unclear in the doc');
  // An answer has no section of its own; the balloon stays on its card's.
  expect(page.tour.target()?.block).toBe(sectionBlock('1. Retries hide the failure'));

  controller.navigate(2);
  button('Finish').click();
  expect(onClose).toHaveBeenCalledOnce();
  expect(page.tour.active()).toBe(false);
  expect(document.querySelector('.doc-tour-balloon')).toBeNull();
});

it('steps aside for the cards without dropping a question still being answered', async () => {
  const { page, controller, setShown, onClose, onCardView } = await mountPage();
  button('Focus view').click();
  expect(onCardView).toHaveBeenCalledOnce();

  void controller.ask('Why?');
  await vi.waitFor(() => expect(channels).toHaveLength(1));
  setShown(false);
  expect(page.tour.active()).toBe(false);
  expect(controller.asking()).toBe(true);
  expect(onClose).not.toHaveBeenCalled();

  setShown(true);
  expect(page.tour.active()).toBe(true);
});

it('takes a newer tour from the agent onto the open page, even under another subject', async () => {
  const { page, controller, onClose } = await mountPage();
  button('Next').click();
  controller.publish({
    subject: 'the cache',
    tour: parseAgentTour({
      subject: 'the cache',
      gist: card('Stale reads'),
      cards: [card('Expiry')],
    }),
    context: '',
    worktreePath: '/repo',
  });

  await vi.waitFor(() =>
    expect(document.querySelector('.task-tour-title')?.textContent).toBe('Tour of the cache'),
  );
  expect(onClose).not.toHaveBeenCalled();
  expect(page.tour.active()).toBe(true);
  // The page renders the new tour's Markdown a moment later.
  await vi.waitFor(() => expect(page.tour.target()?.block).toBe(sectionBlock('1. Stale reads')));
});

it('asks about a passage the reader picks on the page, and answers beside it', async () => {
  const { page, controller } = await mountPage();
  const passage = [...document.querySelectorAll<HTMLElement>('.docws-doc [data-block-index]')].find(
    (block) => block.textContent?.trim() === 'Retry, then wait.',
  );
  const block = Number(passage?.dataset.blockIndex);

  page.tour.pickBlock(block);
  page.tour.askAboutPick('Why wait?');
  await answer(JSON.stringify({ cards: [card('So the queue drains')] }));

  await vi.waitFor(() =>
    expect(balloon().querySelector('.doc-tour-title')?.textContent).toBe('So the queue drains'),
  );
  expect(controller.currentNode()?.question).toContain('Retry, then wait.');
  expect(page.tour.target()?.block).toBe(block);
});

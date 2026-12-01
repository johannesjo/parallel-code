import { render } from 'solid-js/web';
import { afterEach, expect, it, vi } from 'vitest';
import { createUnderstandingTour } from '../../lib/create-understanding-tour';
import { openFileInEditor } from '../../lib/shell';
import { parseAgentTour, type TourRef } from '../../lib/understanding-tour';
import { TourFocusCard } from './TourFocusCard';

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
  const [store] = createStore({
    askCodeProvider: 'claude',
    agentEnvFiles: {},
    editorCommand: 'code',
  });
  return { store, showNotification: vi.fn() };
});
vi.mock('../../lib/mermaid', () => ({ renderMermaidIn: vi.fn() }));
vi.mock('../../lib/shell', () => ({ openFileInEditor: vi.fn(() => Promise.resolve()) }));

const disposers: (() => void)[] = [];
afterEach(() => {
  disposers.splice(0).forEach((dispose) => dispose());
  channels.length = 0;
  document.body.replaceChildren();
  vi.clearAllMocks();
});

function card(title: string, refs: TourRef[] = []) {
  return { label: 'KEY DECISION', title, body: `${title} body.`, tone: 'neutral', refs };
}

function mount() {
  const tour = createUnderstandingTour();
  tour.publish({
    subject: 'Retry queue',
    tour: parseAgentTour({
      subject: 'Retry queue',
      gist: card('Gist'),
      cards: [
        card('Queue', [
          { filePath: 'src/queue.ts', line: 4 },
          { filePath: 'docs/queue.md', line: 2 },
        ]),
        card('Backoff'),
      ],
    }),
    context: '',
    worktreePath: '/repo',
  });
  const props = {
    show: vi.fn((ref: TourRef) => ref.filePath === 'src/queue.ts'),
    onCards: vi.fn(),
    onClose: vi.fn(),
  };
  const host = document.createElement('div');
  document.body.append(host);
  disposers.push(
    render(
      () => (
        <TourFocusCard
          tour={tour}
          worktreePath="/repo"
          show={props.show}
          onCards={props.onCards}
          onClose={props.onClose}
        />
      ),
      host,
    ),
  );
  return { host, tour, ...props };
}

const title = (host: HTMLElement) => host.querySelector('.understanding-card-title')?.textContent;
function button(host: HTMLElement, label: string): HTMLButtonElement {
  const found = [...host.querySelectorAll('button')].find(
    (candidate) =>
      candidate.getAttribute('aria-label') === label || candidate.textContent?.trim() === label,
  );
  if (!found) throw new Error(`No button ${label}`);
  return found;
}

it('reads the tour card by card and finishes it on the last one', () => {
  const { host, onClose } = mount();
  expect(title(host)).toBe('Gist');
  expect(host.querySelector('.understanding-count')?.textContent).toBe('1 / 3');
  // The view it was switched from is gone, so the way on takes the keyboard.
  expect(document.activeElement).toBe(button(host, 'Next'));

  button(host, 'Next').click();
  expect(title(host)).toBe('Queue');
  button(host, 'Previous').focus();
  button(host, 'Previous').dispatchEvent(
    new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
  );
  expect(title(host)).toBe('Backoff');

  button(host, 'Finish tour').click();
  expect(onClose).toHaveBeenCalledOnce();
});

it('brings a ref up in the diff when the diff has it, and opens the editor otherwise', () => {
  const { host, show } = mount();
  button(host, 'Next').click();
  const [inDiff, elsewhere] = [...host.querySelectorAll<HTMLButtonElement>('.understanding-ref')];

  inDiff?.click();
  expect(show).toHaveBeenLastCalledWith({ filePath: 'src/queue.ts', line: 4 });
  expect(openFileInEditor).not.toHaveBeenCalled();

  elsewhere?.click();
  expect(openFileInEditor).toHaveBeenCalledWith('/repo', 'docs/queue.md', {
    line: 2,
    editorCommand: 'code',
  });
});

it('goes back to the cards from its pressed focus toggle', () => {
  const { host, onCards } = mount();
  const toggle = button(host, 'Focus view');
  expect(toggle.getAttribute('aria-pressed')).toBe('true');
  expect(toggle.title).toBe('Back to cards');
  toggle.click();
  expect(onCards).toHaveBeenCalledOnce();
});

async function answer(tour: ReturnType<typeof mount>['tour'], reply: string) {
  void tour.ask('Why?');
  await vi.waitFor(() => expect(channels).toHaveLength(1));
  channels[0]?.onmessage?.({ type: 'chunk', text: reply });
  channels[0]?.onmessage?.({ type: 'done', exitCode: 0 });
  await vi.waitFor(() => expect(tour.asking()).toBe(false));
}

it('says why a question failed, above the card', async () => {
  const { host, tour } = mount();
  await answer(tour, 'not json');
  expect(host.querySelector('[role="alert"]')?.textContent).toBe(tour.error());
  expect(tour.error()).not.toBe('');
});

it('marks the cards that have answers in its progress strip', async () => {
  const { host, tour } = mount();
  button(host, 'Next').click();
  await answer(tour, JSON.stringify({ cards: [card('Deep one')] }));
  const segments = host.querySelectorAll('.understanding-segments > button');
  expect(segments[1]?.getAttribute('aria-label')).toContain('(has answers)');
  expect(segments[0]?.getAttribute('aria-label')).not.toContain('(has answers)');
});

import { Show, createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IPC } from '../../../electron/ipc/channels';
import { invoke } from '../../lib/ipc';
import { GIST_LABEL } from '../../lib/understanding-tour';
import type { DocumentBlock } from '../markdown-blocks';
import { createDocTour, type DocTour } from './create-doc-tour';
import { DocTourLayer } from './DocTourLayer';
import { TourRoute } from './TourRoute';

type Message = { type: string; text?: string; exitCode?: number };
const channels = vi.hoisted(() => [] as { onmessage: ((message: Message) => void) | null }[]);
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
vi.mock('../../store/store', () => ({ store: { askCodeProvider: 'claude', agentEnvFiles: {} } }));

// Long enough to be worth a tour; the tour refuses a document it could repeat whole.
const DETAIL = 'The rest of this design note goes into detail nobody needs here.';
const RETRIES = 'A failed upload is retried five times before the queue gives up.';
const REPLAY = 'Every device replays the op log in order, so two devices end with the same state.';
type Prose = [type: string, html: string, raw: string][];
const PROSE: Prose = [
  ['heading', '<h1>Sync design</h1>', '# Sync design'],
  // A link: the words a stop quotes are found in what the reader sees, which the source interrupts.
  [
    'paragraph',
    `<p>${RETRIES.replace('five times', '<a href="https://example.com/retries">five times</a>')}</p>`,
    RETRIES.replace('five times', '[five times](https://example.com/retries)'),
  ],
  ['heading', '<h2>Replay</h2>', '## Replay'],
  ['paragraph', `<p>${REPLAY}</p>`, REPLAY],
  ['paragraph', `<p>${`${DETAIL} `.repeat(30)}</p>`, `${DETAIL} `.repeat(30)],
];
const blocks: DocumentBlock[] = PROSE.map(([type, html, raw], index) => ({
  index,
  type,
  html,
  raw,
  startLine: index * 2 + 1,
  endLine: index * 2 + 1,
  ...(type === 'heading' && {
    headingLevel: raw.startsWith('## ') ? 2 : 1,
    headingText: raw.replace(/^#+ /, ''),
  }),
}));
const SOURCE = blocks.map((block) => block.raw).join('\n\n');

const card = (over: Record<string, unknown>) => ({
  label: 'KEY DECISION',
  body: 'Body text.',
  tone: 'neutral',
  ...over,
});
const TOUR = JSON.stringify({
  gist: card({ label: GIST_LABEL, title: 'Sync in one line' }),
  cards: [
    card({ title: 'Uploads give up', source: RETRIES }),
    card({ title: 'Replay keeps devices equal', source: 'Every device replays the op log' }),
  ],
});

const disposers: (() => void)[] = [];
afterEach(() => {
  disposers.splice(0).forEach((dispose) => dispose());
  document.body.replaceChildren();
  channels.length = 0;
  vi.clearAllMocks();
});

async function flush() {
  for (let i = 0; i < 12; i += 1) await Promise.resolve();
}

/** The document pane as the workspace mounts it: the tour while it is on, else the route of one already written. */
function mount() {
  const [source, setSource] = createSignal(SOURCE);
  const [blocked, setBlocked] = createSignal(false);
  let tour: DocTour | undefined;
  const scroller = document.createElement('div');
  for (const block of blocks) {
    const el = document.createElement('div');
    el.setAttribute('data-block-index', String(block.index));
    el.innerHTML = block.html;
    scroller.append(el);
  }
  const host = document.createElement('div');
  document.body.append(host);
  const blockElement = (index: number) =>
    host.querySelector<HTMLElement>(`[data-block-index="${index}"]`);
  disposers.push(
    render(() => {
      const made = createDocTour({
        projectName: () => 'Route',
        projectPath: () => '/repo',
        documentPath: () => 'docs/sync.md',
        source,
        blocks: () => blocks,
        isHtml: () => false,
        blocked,
      });
      tour = made;
      return (
        <>
          {scroller}
          <Show when={made.active()}>
            <DocTourLayer
              tour={made}
              scroller={() => scroller}
              blockElement={blockElement}
              onImprove={() => undefined}
            />
          </Show>
          <Show when={made.route().length > 0}>
            <TourRoute tour={made} scroller={() => scroller} blockElement={blockElement} />
          </Show>
        </>
      );
    }, host),
  );
  if (!tour) throw new Error('The tour was not created');
  return { tour, setSource, setBlocked };
}

/** Starts the tour, lets the model's answer arrive, and ends it. */
async function toured() {
  const mounted = mount();
  mounted.tour.start();
  await flush();
  channels.at(-1)?.onmessage?.({ type: 'chunk', text: TOUR });
  channels.at(-1)?.onmessage?.({ type: 'done', exitCode: 0 });
  await flush();
  mounted.tour.stop();
  return mounted;
}

const pins = () =>
  [...document.querySelectorAll<HTMLButtonElement>('.doc-tour-pin')].map((pin) =>
    pin.getAttribute('aria-label'),
  );
const button = (name: string) => {
  const found = [...document.querySelectorAll<HTMLButtonElement>('.doc-tour button')].find(
    (el) => el.textContent?.trim() === name || el.getAttribute('aria-label') === name,
  );
  if (!found) throw new Error(`No button named ${name}`);
  return found;
};
const tourRuns = () =>
  vi.mocked(invoke).mock.calls.filter(([channel]) => channel === IPC.AskAboutCode).length;

describe('the route before the tour', () => {
  it('is not there before a tour of the text was written', () => {
    const { tour } = mount();
    expect(tour.route()).toEqual([]);
    expect(document.querySelector('.doc-tour-rail')).toBeNull();
  });

  it('shows the stops of the tour that was played, and nothing a tour not yet on has', async () => {
    await toured();

    expect(document.querySelector('.doc-tour-balloon')).toBeNull();
    expect(pins()).toEqual([
      'Start the tour at stop 1: Sync in one line',
      'Start the tour at stop 2: Uploads give up',
      'Start the tour at stop 3: Replay keeps devices equal',
    ]);
    expect(document.querySelector('.doc-tour-pin[aria-current]')).toBeNull();
    expect(document.querySelector('.doc-tour-notes-btn')).toBeNull();
  });

  it('has each stop on the passage it will light, as the tour itself does', async () => {
    const { tour } = await toured();
    expect(tour.route().map((stop) => stop.passage?.block)).toEqual([0, 1, 3]);
  });

  it('starts the tour at the stop that is clicked, without writing it again', async () => {
    const { tour } = await toured();

    button('Start the tour at stop 3: Replay keeps devices equal').click();

    expect(tour.active()).toBe(true);
    expect(document.querySelector('.doc-tour-balloon .doc-tour-title')?.textContent).toBe(
      'Replay keeps devices equal',
    );
    expect(button('Stop 3: Replay keeps devices equal').getAttribute('aria-current')).toBe('step');
    expect(tourRuns()).toBe(1);
  });

  it('is gone once the text reads differently, and back when it reads the same again', async () => {
    const { setSource } = await toured();

    setSource(`${SOURCE}\n\nOne more paragraph.`);
    expect(pins()).toEqual([]);

    setSource(SOURCE);
    expect(pins()).toHaveLength(3);
  });

  it('is not shown for a start that would write another tour: one that checks the code', async () => {
    const { tour } = await toured();

    tour.setCodeCheck(true);
    expect(pins()).toEqual([]);

    tour.setCodeCheck(false);
    expect(pins()).toHaveLength(3);
  });

  it('steps aside while something else has the document', async () => {
    const { setBlocked } = await toured();
    setBlocked(true);
    expect(pins()).toEqual([]);
  });
});

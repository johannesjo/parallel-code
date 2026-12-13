import { Show, createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC } from '../../../electron/ipc/channels';
import { diffFingerprint } from '../../lib/diff-excerpt';
import { invoke } from '../../lib/ipc';
import { GIST_LABEL } from '../../lib/understanding-tour';
import type { DocumentBlock } from '../markdown-blocks';
import type { SavedTourNote, SavedTourNotes } from '../types';
import { createDocTour, type DocTour } from './create-doc-tour';
import { DocTourLayer } from './DocTourLayer';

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
  ['paragraph', `<p>${RETRIES}</p>`, RETRIES],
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
const tourOf = (titles: [string, string], outdated?: unknown) =>
  JSON.stringify({
    gist: card({ label: GIST_LABEL, title: 'Sync in one line' }),
    cards: [
      card({ title: titles[0], source: RETRIES }),
      card({ title: titles[1], source: 'Every device replays the op log' }),
    ],
    ...(outdated !== undefined && { outdated }),
  });
const TOUR = tourOf(['Uploads give up', 'Replay keeps devices equal']);
/** Another tour of the same text: other cards, the same passages. */
const LATER_TOUR = tourOf(['Why uploads stop', 'Order matters']);

const MARKED: SavedTourNote = {
  kind: 'unclear',
  heading: 'Sync design',
  claim: 'Uploads give up',
  quote: RETRIES,
  block: 1,
  ticked: true,
};
const CITE = { filePath: 'src/limits.ts', line: 2, code: '  retries: 3,' };
const STALE: SavedTourNote = {
  kind: 'outdated',
  heading: 'Sync design',
  claim: 'Uploads are retried three times.',
  quote: RETRIES,
  cite: CITE,
  block: 1,
  ticked: true,
};

/** The notes file, by document; and what the citation checker answers. */
const disk = new Map<string, SavedTourNotes>();
let held: (number | null)[] | Error = [];
/** What the host answers when the notes file is there but cannot be read. */
let unreadable: Error | null = null;
type StoreArgs = { documentPath: string; saved: SavedTourNotes };
const disposers: (() => void)[] = [];
beforeEach(() => {
  disk.clear();
  held = [];
  unreadable = null;
  vi.mocked(invoke).mockImplementation(((channel: IPC, args: StoreArgs) => {
    if (channel === IPC.LoadDocumentTourNotes)
      return unreadable
        ? Promise.reject(unreadable)
        : Promise.resolve(disk.get(args.documentPath) ?? null);
    if (channel === IPC.SaveDocumentTourNotes) {
      if (args.saved.notes.length > 0) disk.set(args.documentPath, structuredClone(args.saved));
      else disk.delete(args.documentPath);
    }
    if (channel === IPC.VerifyTourCitations)
      return held instanceof Error ? Promise.reject(held) : Promise.resolve(held);
    return Promise.resolve();
  }) as typeof invoke);
});
afterEach(() => {
  disposers.splice(0).forEach((dispose) => dispose());
  document.body.replaceChildren();
  channels.length = 0;
  vi.clearAllMocks();
});

async function flush() {
  for (let i = 0; i < 12; i += 1) await Promise.resolve();
}

/** Notes left by an earlier tour of the text on screen. */
function seed(notes: SavedTourNote[], textHash = diffFingerprint(SOURCE)) {
  disk.set('docs/sync.md', { textHash, notes });
}

/** The document pane with the tour, as the workspace mounts it; `close` is the pane being closed. */
function mount(keepsNotes = true, codeFolder?: () => string | null | undefined) {
  const onImprove = vi.fn();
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
  const dispose = render(() => {
    const made = createDocTour({
      projectName: () => 'Notes',
      projectPath: () => '/repo',
      documentPath: () => 'docs/sync.md',
      source: () => SOURCE,
      blocks: () => blocks,
      isHtml: () => false,
      blocked: () => false,
      keepsNotes,
      ...(codeFolder && { codeFolder }),
    });
    tour = made;
    return (
      <>
        {scroller}
        <Show when={made.active()}>
          <DocTourLayer
            tour={made}
            scroller={() => scroller}
            blockElement={(index) => host.querySelector(`[data-block-index="${index}"]`)}
            onImprove={onImprove}
          />
        </Show>
      </>
    );
  }, host);
  disposers.push(dispose);
  if (!tour) throw new Error('The tour was not created');
  const close = () => {
    dispose();
    host.remove();
  };
  return { tour, host, onImprove, close };
}

const button = (name: string) => {
  const found = [...document.querySelectorAll<HTMLButtonElement>('.doc-tour button')].find(
    (el) => el.textContent?.trim() === name || el.getAttribute('aria-label') === name,
  );
  if (!found) throw new Error(`No button named ${name}`);
  return found;
};
const noteItems = () => [...document.querySelectorAll<HTMLElement>('.doc-tour-notes li')];
/** Each listed note: its tick, its kind, and who raised it where. */
const listed = () =>
  noteItems().map((item) => [
    item.querySelector('input')?.checked,
    item.querySelector('.doc-tour-kind')?.textContent,
    item.querySelector('.doc-tour-under:last-child')?.textContent,
  ]);
const callsTo = (channel: IPC) =>
  vi.mocked(invoke).mock.calls.filter(([called]) => called === channel);
const saves = () => callsTo(IPC.SaveDocumentTourNotes).map(([, args]) => args);

function answer(json: string) {
  channels.at(-1)?.onmessage?.({ type: 'chunk', text: json });
  channels.at(-1)?.onmessage?.({ type: 'done', exitCode: 0 });
  return flush();
}

/** Starts the tour and lets the model's answer arrive. */
async function play(mounted: ReturnType<typeof mount>, json: string) {
  mounted.tour.start();
  await flush();
  await answer(json);
}

/** Asks at the stop on show, and has the tour answer from nothing in the document. */
async function ask(question: string, title: string) {
  const field = document.querySelector<HTMLInputElement>('.doc-tour-ask input');
  if (!field) throw new Error('Nothing to type a question into');
  field.value = question;
  field.dispatchEvent(new InputEvent('input', { bubbles: true }));
  field.form?.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true }));
  await flush();
  await answer(JSON.stringify({ cards: [card({ title })] }));
}

describe('what a tour noted, saved with the document', () => {
  it('is written down as soon as it is noted, and not before', async () => {
    const mounted = mount();
    await play(mounted, TOUR);
    expect(saves()).toEqual([]);

    button('Next').click();
    button('Unclear in the doc').click();
    await flush();

    expect(saves().at(-1)).toEqual({
      projectRoot: '/repo',
      documentPath: 'docs/sync.md',
      saved: { textHash: expect.stringMatching(/\S/), notes: [MARKED] },
    });
  });

  it('is offered again on the next tour of the same text, after the view was closed', async () => {
    const first = mount();
    await play(first, TOUR);
    button('Next').click();
    button('Unclear in the doc').click();
    await ask('How often, really?', 'Three, in fact');
    button('Notes for the doc: 2').click();
    noteItems()[1].querySelector('input')?.click();
    await flush();
    first.close();

    const second = mount();
    await play(second, LATER_TOUR);

    expect(button('Stop 2: Why uploads stop').classList.contains('has-note')).toBe(true);
    button('Next').click();
    expect(button('Marked unclear').getAttribute('aria-pressed')).toBe('true');
    button('Notes for the doc: 2').click();
    expect(listed()).toEqual([
      [true, 'Unclear', 'Raised by you · under “Sync design”'],
      [
        false,
        'Not in the doc',
        'Raised by your question · under “Sync design” · from an earlier tour',
      ],
    ]);
    button('Improve the document').click();
    const brief = second.onImprove.mock.calls[0][0] as string;
    expect(brief).toContain(`the reader marked the passage as unclear: "${RETRIES}"`);
    expect(brief).not.toContain('How often, really?');
  });

  it('stays through a new tour of the same text in the same view', async () => {
    const mounted = mount();
    await play(mounted, TOUR);
    button('Next').click();
    await ask('How often, really?', 'Three, in fact');
    mounted.tour.stop();

    // Asking for the code check has the same text toured anew.
    mounted.tour.setCodeCheck(true);
    await play(mounted, tourOf(['Why uploads stop', 'Order matters'], []));

    expect(mounted.tour.controller.tree().flatMap((root) => root.children)).toEqual([]);
    expect(mounted.tour.notes().map((note) => [note.kind, note.question, note.earlier])).toEqual([
      ['missing', 'How often, really?', true],
    ]);
  });

  it('is not offered for another text', async () => {
    seed([MARKED], 'of-another-text');
    const mounted = mount();
    await play(mounted, TOUR);
    expect(mounted.tour.notes()).toEqual([]);
    expect(button('Notes for the doc: 0')).toBeTruthy();
  });

  it('keeps its place when the new tour has no stop on its passage', async () => {
    seed([{ kind: 'unclear', claim: 'The detail', quote: DETAIL, block: 4, ticked: true }]);
    const mounted = mount();
    await play(mounted, LATER_TOUR);

    expect(button('Stop 3: Order matters').classList.contains('has-note')).toBe(true);
    button('Notes for the doc: 1').click();
    expect(listed()).toEqual([[true, 'Unclear', 'Raised by you · from an earlier tour']]);
  });

  it('is not written again by a tour that changes nothing', async () => {
    seed([MARKED, STALE]);
    held = [2];
    const mounted = mount();
    // The same cards: a card under another title would say so in the mark on its passage.
    await play(mounted, TOUR);
    expect(mounted.tour.notes()).toHaveLength(2);
    expect(saves()).toEqual([]);
  });

  it('is forgotten when the reader takes a mark back', async () => {
    seed([MARKED]);
    const mounted = mount();
    await play(mounted, LATER_TOUR);
    button('Next').click();
    button('Marked unclear').click();
    await flush();

    expect(mounted.tour.notes()).toEqual([]);
    expect(disk.has('docs/sync.md')).toBe(false);
  });
});

describe('a saved note that names a file and line', () => {
  const GONE: SavedTourNote = {
    ...STALE,
    quote: REPLAY,
    cite: { filePath: 'src/gone.ts', line: 5, code: 'replayAll();' },
    block: 3,
  };
  const ANSWERED: SavedTourNote = {
    kind: 'missing',
    question: 'How often, really?',
    claim: 'Three, in fact',
    cite: { filePath: 'src/retry.ts', line: 7, code: 'const RETRIES = 3;' },
    block: 1,
    ticked: true,
  };

  it('is checked against the file again, and shown only as far as it still holds', async () => {
    seed([STALE, GONE, ANSWERED]);
    held = [9, null, null];
    const mounted = mount();
    await play(mounted, TOUR);

    expect(callsTo(IPC.VerifyTourCitations)[0][1]).toEqual({
      worktreePath: '/repo',
      citations: [CITE, GONE.cite, ANSWERED.cite],
    });
    button('Notes for the doc: 2').click();
    const texts = noteItems().map((item) => item.textContent ?? '');
    expect(texts[0]).toContain('The code says: Uploads are retried three times. src/limits.ts:9');
    expect(texts[1]).toContain('How often, really?');
    expect(texts.join(' ')).not.toContain('src/gone.ts');
    expect(texts.join(' ')).not.toContain('src/retry.ts');
  });

  it('is checked where the code lies, and read from the folder the document is worked on in', async () => {
    seed([STALE]);
    held = [9];
    const mounted = mount(true, () => '/original');
    await play(mounted, TOUR);

    expect(callsTo(IPC.LoadDocumentTourNotes)[0][1]).toEqual({
      projectRoot: '/repo',
      documentPath: 'docs/sync.md',
    });
    expect(callsTo(IPC.VerifyTourCitations)[0][1]).toEqual({
      worktreePath: '/original',
      citations: [CITE],
    });
    expect(mounted.tour.notes().map((note) => note.kind)).toEqual(['outdated']);
  });

  it('waits until it is known where the code lies, and overwrites nothing meanwhile', async () => {
    seed([STALE]);
    held = [9];
    const [codeFolder, setCodeFolder] = createSignal<string | null | undefined>(undefined);
    // eslint-disable-next-line solid/reactivity -- the tour tracks this signal in its own effects
    const mounted = mount(true, codeFolder);
    await play(mounted, TOUR);
    expect(mounted.tour.notes()).toEqual([]);

    button('Next').click();
    button('Unclear in the doc').click();
    await flush();
    expect(saves()).toEqual([]);
    expect(callsTo(IPC.VerifyTourCitations)).toEqual([]);

    setCodeFolder('/original');
    await flush();
    expect(mounted.tour.notes().map((note) => note.kind)).toEqual(['unclear', 'outdated']);
    expect(disk.get('docs/sync.md')?.notes.map((note) => note.kind)).toEqual([
      'unclear',
      'outdated',
    ]);
  });

  // No code found may only mean it cannot be reached just now: dropping the note would erase it for good.
  it('is left as it was saved, and not offered, where no code is found to check it against', async () => {
    seed([STALE, MARKED]);
    const mounted = mount(true, () => null);
    await play(mounted, TOUR);
    expect(callsTo(IPC.VerifyTourCitations)).toEqual([]);
    expect(mounted.tour.notes()).toEqual([]);

    button('Next').click();
    button('Unclear in the doc').click();
    await flush();
    expect(saves()).toEqual([]);
    expect(disk.get('docs/sync.md')?.notes).toEqual([STALE, MARKED]);
  });

  it('is not needed for marks that name none: they are offered where no code is found', async () => {
    seed([MARKED]);
    const mounted = mount(true, () => null);
    await play(mounted, TOUR);

    expect(mounted.tour.notes().map((note) => note.kind)).toEqual(['unclear']);
  });

  it('is left as it was saved, and not offered, when the file cannot be checked', async () => {
    seed([STALE]);
    held = new Error('The project folder is gone.');
    const mounted = mount();
    await play(mounted, TOUR);
    expect(mounted.tour.notes()).toEqual([]);

    button('Next').click();
    button('Unclear in the doc').click();
    await flush();
    expect(mounted.tour.notes().map((note) => note.kind)).toEqual(['unclear']);
    expect(saves()).toEqual([]);
    expect(disk.get('docs/sync.md')?.notes).toEqual([STALE]);
  });

  // Every save rewrites the host's whole file: one saved over an unread file would wipe every document's notes.
  it('is left as it was saved, and not offered, when the notes file cannot be read', async () => {
    seed([STALE]);
    held = [9];
    unreadable = new Error('Tour notes are not saved while the file cannot be read.');
    const mounted = mount();
    await play(mounted, TOUR);
    expect(mounted.tour.notes()).toEqual([]);

    button('Next').click();
    button('Unclear in the doc').click();
    await flush();
    expect(mounted.tour.notes().map((note) => note.kind)).toEqual(['unclear']);
    expect(saves()).toEqual([]);
    expect(disk.get('docs/sync.md')?.notes).toEqual([STALE]);
  });
});

describe('a tour that keeps no notes', () => {
  it('reads and writes none', async () => {
    seed([MARKED]);
    const mounted = mount(false);
    await play(mounted, TOUR);
    button('Next').click();
    await ask('How often, really?', 'Three, in fact');

    expect(mounted.tour.notes().map((note) => note.kind)).toEqual(['missing']);
    expect(callsTo(IPC.LoadDocumentTourNotes)).toEqual([]);
    expect(saves()).toEqual([]);
  });
});

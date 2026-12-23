import { Show, createEffect, createRoot, createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IPC } from '../../../electron/ipc/channels';
import { invoke } from '../../lib/ipc';
import { GIST_LABEL } from '../../lib/understanding-tour';
import { store as appStore } from '../../store/core';
import { clearNotification } from '../../store/notification';
import { renderHtmlBlocks } from '../html-blocks';
import type { DocumentBlock } from '../markdown-blocks';
import { dismissPinnedBubbles, registerPinnedBubble, stepOutOfDocumentTour } from '../workspace-ui';
import { createDocTour, type DocTour } from './create-doc-tour';
import { DocTourLayer } from './DocTourLayer';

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
const voiceSetting = vi.hoisted(() => ({ enabled: false }));
const microphone = vi.hoisted(() => ({
  start: vi.fn(async () => undefined),
  stop: vi.fn(async () => new Float32Array(16_000)),
  cancel: vi.fn(),
}));
vi.mock('../../voice/microphone', () => ({ createMicrophone: () => microphone }));
vi.mock('../../store/store', async () => {
  const { createStore } = await import('solid-js/store');
  const { createSignal } = await import('solid-js');
  // A signal behind the flag, so a test can switch voice tours off mid-tour.
  const [enabled, setEnabled] = createSignal(false);
  Object.defineProperty(voiceSetting, 'enabled', { get: enabled, set: setEnabled });
  const [store] = createStore({
    askCodeProvider: 'minimax',
    agentEnvFiles: {},
    get voiceToursEnabled() {
      return voiceSetting.enabled;
    },
  });
  return { store };
});

const disposers: (() => void)[] = [];
afterEach(() => {
  voiceSetting.enabled = false;
  disposers.splice(0).forEach((dispose) => dispose());
  document.body.replaceChildren();
  channels.length = 0;
  clearNotification();
  vi.clearAllMocks();
});

// Long enough to be worth a tour; the tour refuses a document it could repeat whole.
const FILLER = 'The rest of this design note goes into detail nobody needs here. '.repeat(30);
const PROSE: Prose = [
  ['heading', '<h1>Sync design</h1>', '# Sync design'],
  [
    'paragraph',
    '<p>Devices exchange <strong>operations</strong>, never whole files.</p>',
    'Devices exchange **operations**, never whole files.',
  ],
  ['heading', '<h2>Replay</h2>', '## Replay'],
  [
    'paragraph',
    '<p>Every device replays the op log in order, so two devices end with the same state.</p>',
    'Every device replays the op log in order, so two devices end with the same state.',
  ],
  ['paragraph', `<p>${FILLER}</p>`, FILLER],
];
type Prose = [type: string, html: string, raw: string][];
const blocksOf = (prose: Prose): DocumentBlock[] =>
  prose.map(([type, html, raw], index) => ({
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
const blocks = blocksOf(PROSE);
const sourceOf = (doc: DocumentBlock[]) => doc.map((block) => block.raw).join('\n\n');

function card(over: Record<string, unknown>) {
  return { label: 'KEY DECISION', body: 'Body text.', tone: 'neutral', ...over };
}
/** A document that says one sentence twice, under different headings. */
const REPEATED = blocksOf([
  ['heading', '<h1>Queues</h1>', '# Queues'],
  ['paragraph', '<p>Retries are bounded.</p>', 'Retries are bounded.'],
  ['heading', '<h2>Uploads</h2>', '## Uploads'],
  [
    'paragraph',
    '<p>Uploads wait in a queue of their own.</p>',
    'Uploads wait in a queue of their own.',
  ],
  ['paragraph', '<p>Retries are bounded.</p>', 'Retries are bounded.'],
  ['paragraph', `<p>${FILLER}</p>`, FILLER],
]);
const REPEATED_JSON = JSON.stringify({
  gist: card({ label: GIST_LABEL, title: 'Queues in one line' }),
  cards: [
    card({ title: 'Uploads queue alone', source: 'Uploads wait in a queue of their own.' }),
    card({ title: 'Upload retries stop', source: 'Retries are bounded.' }),
  ],
});
const TOUR_JSON = JSON.stringify({
  gist: card({ label: GIST_LABEL, title: 'Sync in one line' }),
  cards: [
    card({
      title: 'Operations, not files',
      source: 'Devices exchange operations, never whole files.',
    }),
    card({
      title: 'Replay keeps devices equal',
      source: 'Every device replays the op log in order',
    }),
  ],
});

async function flush() {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
}

/** The rendered document: one element per block, as the viewer lays them out. */
function renderedDocument(doc: DocumentBlock[]): HTMLDivElement {
  const pane = document.createElement('div');
  for (const block of doc) {
    const el = document.createElement('div');
    el.setAttribute('data-block-index', String(block.index));
    el.innerHTML = block.html;
    pane.append(el);
  }
  return pane;
}

/** The document pane with a tour on it, as the workspace mounts the two. */
function mount(doc = blocks, isHtml = false) {
  const onImprove = vi.fn();
  let tour: DocTour | undefined;
  const [source, setSource] = createSignal(sourceOf(doc));
  const [path, setPath] = createSignal('docs/sync.md');
  const scroller = renderedDocument(doc);
  const host = document.createElement('div');
  document.body.append(host);
  disposers.push(
    render(() => {
      const made = createDocTour({
        projectName: () => 'Notes',
        projectPath: () => '/repo',
        documentPath: path,
        source,
        blocks: () => doc,
        isHtml: () => isHtml,
        blocked: () => false,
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
    }, host),
  );
  if (!tour) throw new Error('The tour was not created');
  return { tour, host, onImprove, setSource, setPath };
}

/** Starts the tour and lets the model's answer arrive. */
async function startTour(json = TOUR_JSON, doc = blocks, isHtml = false) {
  const mounted = mount(doc, isHtml);
  mounted.tour.start();
  await flush();
  channels[0]?.onmessage?.({ type: 'chunk', text: json });
  channels[0]?.onmessage?.({ type: 'done', exitCode: 0 });
  await flush();
  return mounted;
}

const balloon = () => {
  const el = document.querySelector<HTMLElement>('.doc-tour-balloon');
  if (!el) throw new Error('No balloon on screen');
  return el;
};
const title = () => balloon().querySelector('.doc-tour-title')?.textContent;
const button = (name: string) => {
  const found = [...document.querySelectorAll<HTMLButtonElement>('.doc-tour button')].find(
    (el) => el.textContent?.trim() === name || el.getAttribute('aria-label') === name,
  );
  if (!found) throw new Error(`No button named ${name}`);
  return found;
};
const press = (key: string) =>
  balloon().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
/** What the model was asked, one entry per request. */
const prompts = () =>
  vi
    .mocked(invoke)
    .mock.calls.map(([, args]) => (args as { prompt?: string } | undefined)?.prompt)
    .filter((prompt): prompt is string => typeof prompt === 'string');
const askField = () => {
  const field = balloon().querySelector<HTMLInputElement>('.doc-tour-ask input');
  if (!field) throw new Error('Nothing to type a question into');
  return field;
};
function ask(question: string): void {
  askField().value = question;
  askField().dispatchEvent(new InputEvent('input', { bubbles: true }));
  askField().form?.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true }));
}

/** Lets the model's answer to the question in flight arrive. */
async function answer(...cards: Record<string, unknown>[]) {
  const run = channels[channels.length - 1];
  run?.onmessage?.({ type: 'chunk', text: JSON.stringify({ cards }) });
  run?.onmessage?.({ type: 'done', exitCode: 0 });
  await flush();
}
/** How the notes list files its notes, and how many of them are ticked. */
const filed = () => ({
  kinds: [...balloon().querySelectorAll('.doc-tour-kind')].map((el) => el.textContent?.trim()),
  ticked: balloon().querySelectorAll('.doc-tour-notes input:checked').length,
});

describe('a tour on the document', () => {
  it('opens at once and says the tour is being written', async () => {
    const { tour } = mount();

    tour.start();
    await flush();

    expect(balloon().textContent).toContain('Reading the document');
  });

  it('opens on the gist and walks the stops, each pointing at the passage it quotes', async () => {
    const { tour } = await startTour();

    expect(title()).toBe('Sync in one line');
    expect(balloon().querySelector('.doc-tour-count')?.textContent).toBe('1 of 3');

    button('Next').click();

    expect(title()).toBe('Operations, not files');
    // The quote runs through bold text in the source; on the page it is one run of words.
    expect(tour.target()).toEqual({
      block: 1,
      span: { start: { block: 1, offset: 0 }, end: { block: 1, offset: 47 } },
    });
    expect(balloon().querySelector('.doc-tour-where')?.textContent).toBe('Sync design');
  });

  it('takes the keyboard as it opens, so the arrow keys work without a click first', async () => {
    // As a browser has it: an element that is still hidden takes no focus.
    const focus = HTMLElement.prototype.focus;
    const spy = vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (
      this: HTMLElement,
      options?: FocusOptions,
    ) {
      if (this.style.visibility !== 'hidden') focus.call(this, options);
    });
    disposers.push(() => spy.mockRestore());
    // The reader clicked the toolbar's Tour button, and the focus is still on it.
    const starter = document.createElement('button');
    document.body.append(starter);
    starter.focus();

    await startTour();

    expect(document.activeElement).toBe(balloon());
  });

  it('moves between stops with the arrow keys', async () => {
    const { tour } = await startTour();

    press('ArrowRight');
    press('ArrowRight');

    expect(title()).toBe('Replay keeps devices equal');
    expect(tour.target()?.block).toBe(3);

    press('ArrowLeft');

    expect(title()).toBe('Operations, not files');
  });

  it('jumps to a stop from its pin on the route', async () => {
    await startTour();

    button('Stop 3: Replay keeps devices equal').click();

    expect(title()).toBe('Replay keeps devices equal');
    expect(button('Stop 3: Replay keeps devices equal').getAttribute('aria-current')).toBe('step');
  });

  it('turns a stop marked unclear into a note, and the ticked notes into a brief', async () => {
    const { onImprove } = await startTour();
    button('Next').click();

    button('Unclear in the doc').click();

    expect(button('Marked unclear').getAttribute('aria-pressed')).toBe('true');
    expect(button('Stop 2: Operations, not files').classList.contains('has-note')).toBe(true);

    button('Notes for the doc: 1').click();

    expect(title()).toBe('Notes for the doc');
    expect(balloon().querySelectorAll('.doc-tour-notes input:checked')).toHaveLength(1);

    button('Improve the document').click();

    expect(onImprove).toHaveBeenCalledTimes(1);
    expect(onImprove.mock.calls[0][0]).toContain(
      '1. Under "Sync design", the reader marked the passage as unclear: "Devices exchange operations, never whole files.". Rewrite it so it reads clearly the first time.',
    );
  });

  it('puts a clicked passage up for a question of the reader’s own', async () => {
    const { host, tour } = await startTour();

    host.querySelector<HTMLElement>('[data-block-index="3"] p')?.click();

    expect(balloon().querySelector('.doc-tour-quote')?.textContent).toBe(
      'Every device replays the op log in order, so two devices end with the same state.',
    );
    expect(tour.target()).toEqual({ block: 3, span: null });
    // The click was for a question, so the next key typed is its first letter.
    expect(document.activeElement).toBe(askField());
  });

  it('asks about a picked passage in the reader’s own words, the passage sent along', async () => {
    const { host } = await startTour();
    button('Next').click();
    host.querySelector<HTMLElement>('[data-block-index="3"] p')?.click();

    ask('Why in order?');
    await flush();

    expect(balloon().querySelector('.doc-tour-asked')?.textContent).toBe('Why in order?');
    // The prompt carries the question as a JSON string.
    expect(prompts()[1]).toContain(
      JSON.stringify(
        'Why in order? (about this passage under "Replay": "Every device replays the op log in order, so two devices end with the same state.")',
      ),
    );
  });

  it('stays on the picked passage while its answer is being written', async () => {
    const { host, tour } = await startTour();
    button('Next').click();
    host.querySelector<HTMLElement>('[data-block-index="3"] p')?.click();
    const shown: (number | undefined)[] = [];
    disposers.push(
      createRoot((dispose) => {
        createEffect(() => shown.push(tour.target()?.block));
        return dispose;
      }),
    );

    ask('Why in order?');
    await flush();

    // Asked from stop 2, on block 1: a look back there, however short, scrolls the page away and back.
    expect(shown).toEqual([3]);
  });

  it('keeps an answer that quotes nothing on the passage it was asked about', async () => {
    const { host, tour } = await startTour();
    button('Next').click();
    host.querySelector<HTMLElement>('[data-block-index="3"] p')?.click();
    ask('Why in order?');
    await flush();

    channels[1]?.onmessage?.({
      type: 'chunk',
      text: JSON.stringify({ cards: [card({ title: 'So devices converge' })] }),
    });
    channels[1]?.onmessage?.({ type: 'done', exitCode: 0 });
    await flush();

    expect(title()).toBe('So devices converge');
    // Asked from stop 2, which sits on block 1; the question was about block 3.
    expect(tour.target()?.block).toBe(3);
    // Shown on that passage, yet no words of it back the answer.
    expect(balloon().querySelector('.doc-tour-origin')?.textContent).toBe(
      'No passage in the document says this.',
    );
  });

  it('keeps that answer on the picked passage where the document says the same twice', async () => {
    const { host, tour } = await startTour(REPEATED_JSON, REPEATED);
    host.querySelector<HTMLElement>('[data-block-index="4"] p')?.click();
    ask('Bounded by what?');
    await flush();

    channels[1]?.onmessage?.({
      type: 'chunk',
      text: JSON.stringify({ cards: [card({ title: 'The document does not say' })] }),
    });
    channels[1]?.onmessage?.({ type: 'done', exitCode: 0 });
    await flush();

    expect(title()).toBe('The document does not say');
    // Blocks 1 and 4 read the same; the click was on block 4.
    expect(tour.target()?.block).toBe(4);
  });

  it('asks for plain cards in an answer too, which is all the balloon shows', async () => {
    await startTour();
    button('Next').click();

    ask('Why not whole files?');
    await flush();

    expect(prompts()[1]).toContain(
      'Use plain slide cards only: no diagram, comparison or flow forms.',
    );
  });

  it('asks a narrated tour and its answers for what the voice says', async () => {
    voiceSetting.enabled = true;
    await startTour();
    button('Next').click();
    ask('Why not whole files?');
    await flush();

    // The tour's request is quoted into its prompt; the answer rule is not.
    expect(prompts()[0]).toMatch(/Give every card a \\?"say\\?"/);
    expect(prompts()[1]).toMatch(/Give every card a \\?"say\\?"/);
  });

  it('asks for no spoken script while voice tours are off', async () => {
    await startTour();
    button('Next').click();
    ask('Why not whole files?');
    await flush();

    expect(prompts()[0]).not.toMatch(/a \\?"say/);
    expect(prompts()[1]).not.toMatch(/a \\?"say/);
  });

  it('offers Play while voice tours are on', async () => {
    voiceSetting.enabled = true;
    await startTour();
    expect(button('Play narration').disabled).toBe(false);
  });

  it('starts narration from the keyboard with Caps Lock on, too', async () => {
    voiceSetting.enabled = true;
    await startTour();
    press('P');
    await vi.waitFor(() => button('Pause narration'));
  });

  it('offers no Play and no asking by voice while voice tours are off', async () => {
    await startTour();
    expect(() => button('Play narration')).toThrow();
    expect(() => button('Ask by voice')).toThrow();
  });

  it('asks the question said out loud, and reads its answer aloud', async () => {
    voiceSetting.enabled = true;
    vi.mocked(invoke).mockImplementation((channel) =>
      Promise.resolve(
        {
          [IPC.VoiceStatus]: { state: 'ready', downloadedBytes: 0, totalBytes: 115_000_000 },
          [IPC.VoiceTranscribe]: 'Why not whole files?',
          [IPC.VoiceSpeak]: { samples: new Float32Array(), sampleRate: 22_050 },
        }[channel as string],
      ),
    );
    disposers.push(() => vi.mocked(invoke).mockImplementation(() => Promise.resolve()));
    const spoken = () =>
      vi
        .mocked(invoke)
        .mock.calls.filter(([channel]) => channel === IPC.VoiceSpeak)
        .map(([, args]) => (args as { text: string }).text);
    await startTour();
    expect(button('Ask by voice').disabled).toBe(false);

    press('v');
    await vi.waitFor(() => expect(microphone.start).toHaveBeenCalled());
    expect(balloon().textContent).toContain('Listening…');
    // Held long enough to be a question, then let go.
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 1_000);
    disposers.push(() => clock.mockRestore());
    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'v' }));

    await vi.waitFor(() =>
      expect(balloon().querySelector('.doc-tour-asked')?.textContent).toBe('Why not whole files?'),
    );
    expect(spoken()).toContain('Let me check that.');
    await answer(card({ title: 'Files would clash', say: 'Whole files overwrite each other.' }));
    expect(title()).toBe('Files would clash');
    await vi.waitFor(() => expect(spoken()).toContain('Whole files overwrite each other.'));
  });

  it('keeps an answer silent when voice tours were switched off while its question was out', async () => {
    voiceSetting.enabled = true;
    vi.mocked(invoke).mockImplementation((channel) =>
      Promise.resolve(
        {
          [IPC.VoiceStatus]: { state: 'ready', downloadedBytes: 0, totalBytes: 115_000_000 },
          [IPC.VoiceTranscribe]: 'Why not whole files?',
          [IPC.VoiceSpeak]: { samples: new Float32Array(), sampleRate: 22_050 },
        }[channel as string],
      ),
    );
    disposers.push(() => vi.mocked(invoke).mockImplementation(() => Promise.resolve()));
    const spoken = () =>
      vi
        .mocked(invoke)
        .mock.calls.filter(([channel]) => channel === IPC.VoiceSpeak)
        .map(([, args]) => (args as { text: string }).text);
    await startTour();
    press('v');
    await vi.waitFor(() => expect(microphone.start).toHaveBeenCalled());
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 1_000);
    disposers.push(() => clock.mockRestore());
    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'v' }));
    await vi.waitFor(() =>
      expect(balloon().querySelector('.doc-tour-asked')?.textContent).toBe('Why not whole files?'),
    );

    voiceSetting.enabled = false;
    await answer(card({ title: 'Files would clash', say: 'Whole files overwrite each other.' }));
    expect(title()).toBe('Files would clash');
    await flush();
    expect(spoken()).not.toContain('Whole files overwrite each other.');
  });

  it('falls silent and turns the microphone off when voice tours are switched off mid-tour', async () => {
    voiceSetting.enabled = true;
    vi.mocked(invoke).mockImplementation((channel) =>
      channel === IPC.VoiceSpeak
        ? // Speech still being voiced, so the guide stays mid-narration.
          new Promise(() => undefined)
        : Promise.resolve(
            channel === IPC.VoiceStatus
              ? { state: 'ready', downloadedBytes: 0, totalBytes: 115_000_000 }
              : undefined,
          ),
    );
    disposers.push(() => vi.mocked(invoke).mockImplementation(() => Promise.resolve()));
    await startTour();
    button('Play narration').click();
    await vi.waitFor(() => button('Pause narration'));
    voiceSetting.enabled = false;
    voiceSetting.enabled = true;
    expect(button('Play narration')).toBeTruthy();

    press('v');
    await vi.waitFor(() => expect(microphone.start).toHaveBeenCalled());
    voiceSetting.enabled = false;
    expect(microphone.cancel).toHaveBeenCalled();
  });

  it('drops a spoken question when the reader moved to another stop before it was heard', async () => {
    voiceSetting.enabled = true;
    let hear: (text: string) => void = () => undefined;
    vi.mocked(invoke).mockImplementation((channel) =>
      channel === IPC.VoiceTranscribe
        ? new Promise((resolve) => (hear = resolve))
        : Promise.resolve(
            {
              [IPC.VoiceStatus]: { state: 'ready', downloadedBytes: 0, totalBytes: 115_000_000 },
              [IPC.VoiceSpeak]: { samples: new Float32Array(), sampleRate: 22_050 },
            }[channel as string],
          ),
    );
    disposers.push(() => vi.mocked(invoke).mockImplementation(() => Promise.resolve()));
    await startTour();
    const asked = prompts().length;
    press('v');
    await vi.waitFor(() => expect(microphone.start).toHaveBeenCalled());
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 1_000);
    disposers.push(() => clock.mockRestore());
    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'v' }));
    await vi.waitFor(() => expect(microphone.stop).toHaveBeenCalled());
    const first = title();
    press('ArrowRight');
    expect(title()).not.toBe(first);

    hear('Why not whole files?');
    await flush();
    expect(prompts()).toHaveLength(asked);
    expect(balloon().textContent).toContain("You moved on, so the question wasn't sent.");
  });

  it('offers the one-time download when Play finds no voice on this machine', async () => {
    voiceSetting.enabled = true;
    vi.mocked(invoke).mockImplementation((channel) =>
      Promise.resolve(
        channel === IPC.VoiceStatus
          ? { state: 'missing', downloadedBytes: 0, totalBytes: 115_000_000 }
          : undefined,
      ),
    );
    disposers.push(() => vi.mocked(invoke).mockImplementation(() => Promise.resolve()));
    await startTour();
    button('Play narration').click();
    await flush();

    expect(balloon().textContent).toContain('Voice needs a one-time download (115 MB).');
    expect(button('Play narration')).toBeTruthy();
    button('Not now').click();
    expect(balloon().textContent).not.toContain('one-time download');
  });

  it('asks an answer for the passage that backs it, so one without says the document is silent', async () => {
    await startTour();
    button('Next').click();

    ask('Why not whole files?');
    await flush();

    expect(prompts()[1]).toContain(
      'Give every card a "source" when a passage of the document backs it: one sentence or phrase copied character for character from the document. Leave it out only when the document does not say it.',
    );
  });

  it('notes a question as not in the doc when its answer only quotes the passage asked about', async () => {
    const { host } = await startTour();
    button('Next').click();
    host.querySelector<HTMLElement>('[data-block-index="3"] p')?.click();
    ask('Why in order?');
    await flush();

    await answer(
      card({ title: 'So devices converge', source: 'Every device replays the op log in order' }),
    );
    button('Notes for the doc: 1').click();

    // The reader had that passage in front of them and still had to ask.
    expect(filed()).toEqual({ kinds: ['Not in the doc'], ticked: 1 });
  });

  it('notes it the same way when a stop’s own passage is all the answer quotes', async () => {
    await startTour();
    button('Next').click();
    ask('Why not whole files?');
    await flush();

    await answer(
      card({
        title: 'Whole files would overwrite each other',
        source: 'Devices exchange operations, never whole files.',
      }),
    );
    button('Notes for the doc: 1').click();

    expect(filed()).toEqual({ kinds: ['Not in the doc'], ticked: 1 });
  });

  it('notes it as answered elsewhere, and unticked, when another passage holds the answer', async () => {
    await startTour();
    button('Next').click();
    ask('How do two devices end up equal?');
    await flush();

    // Asked on stop 2, which sits on block 1; the answer quotes block 3.
    await answer(
      card({
        title: 'Each replays the same log',
        source: 'Every device replays the op log in order',
      }),
    );
    button('Notes for the doc: 1').click();

    expect(filed()).toEqual({ kinds: ['Answered elsewhere'], ticked: 0 });
  });

  it('files a picked question the same way after another document was toured in between', async () => {
    const { host, tour, setPath } = await startTour();
    button('Next').click();
    host.querySelector<HTMLElement>('[data-block-index="3"] p')?.click();
    ask('Why in order?');
    await flush();
    await answer(
      card({ title: 'So devices converge', source: 'Every device replays the op log in order' }),
    );

    setPath('docs/other.md');
    tour.start();
    await flush();
    const other = channels[channels.length - 1];
    other?.onmessage?.({ type: 'chunk', text: TOUR_JSON });
    other?.onmessage?.({ type: 'done', exitCode: 0 });
    await flush();
    setPath('docs/sync.md');
    tour.start();
    await flush();
    button('Notes for the doc: 1').click();

    // Asked on block 3 and answered from block 3: still missing there, not "answered elsewhere".
    expect(filed()).toEqual({ kinds: ['Not in the doc'], ticked: 1 });
    expect(prompts()).toHaveLength(3);
  });

  it('takes words the document repeats where the reading has got to', async () => {
    const { tour } = await startTour(REPEATED_JSON, REPEATED);

    expect(tour.stops().map((stop) => stop.passage?.block)).toEqual([0, 3, 4]);
  });

  it('tours a web page from the words on it, each stop on the element it quotes', async () => {
    const page = renderHtmlBlocks(
      `<!doctype html><html><head><title>Sync</title></head><body>
<h1>Sync design</h1>
<p>Devices exchange <strong>operations</strong>, never whole files.</p>
<h2>Replay</h2>
<p>Every device replays the op log in order, so two devices end with the same state.</p>
<p>${FILLER}</p>
</body></html>`,
    ).blocks;

    const { tour } = await startTour(TOUR_JSON, page, true);

    // The model reads the page as text, its headings marked; the prompt carries it as a JSON string.
    expect(prompts()[0]).toContain(
      '# Sync design\\n\\nDevices exchange operations, never whole files.\\n\\n## Replay\\n\\nEvery device replays the op log in order, so two devices end with the same state.',
    );
    expect(tour.stops().map((stop) => stop.passage?.block)).toEqual([0, 1, 3]);
    button('Next').click();
    expect(title()).toBe('Operations, not files');
    expect(tour.target()?.block).toBe(1);
  });

  it('drops a question still being answered when the tour ends', async () => {
    const { tour } = await startTour();
    button('Next').click();
    ask('Why operations?');
    await flush();
    expect(tour.controller.asking()).toBe(true);

    tour.stop();

    expect(tour.controller.asking()).toBe(false);
  });

  it('ends when the document changes under it, so no card explains words that are gone', async () => {
    const { tour, setSource } = await startTour();

    setSource(`${sourceOf(blocks)}\n\nA paragraph written since.`);

    expect(tour.active()).toBe(false);
  });

  it('steps out one level per Escape: the pick, the notes, then the tour', async () => {
    const { host, tour } = await startTour();
    host.querySelector<HTMLElement>('[data-block-index="3"] p')?.click();

    press('Escape');

    expect(tour.pick()).toBeNull();
    expect(tour.active()).toBe(true);

    button('Notes for the doc: 0').click();
    press('Escape');

    expect(title()).toBe('Sync in one line');

    // With the focus in the document, the window's Escape reaches the tour all the same.
    expect(stepOutOfDocumentTour()).toBe(true);

    expect(tour.active()).toBe(false);
    expect(document.querySelector('.doc-tour')).toBeNull();
    expect(stepOutOfDocumentTour()).toBe(false);
  });

  it('leaves Escape to a pinned note first, which lies on top of the tour', async () => {
    const { host, tour } = await startTour();
    host.querySelector<HTMLElement>('[data-block-index="3"] p')?.click();
    const closeNote = vi.fn();
    const unpin = registerPinnedBubble(closeNote);
    disposers.push(unpin);

    // The window's Escape, as the app chains it: pinned notes, then the tour.
    expect(dismissPinnedBubbles()).toBe(true);
    press('Escape');

    expect(closeNote).toHaveBeenCalledTimes(2);
    expect(tour.pick()).not.toBeNull();

    unpin();
    press('Escape');

    expect(tour.pick()).toBeNull();
  });

  it('keeps its notes when the tour is ended and started again, without a second model run', async () => {
    const { tour } = await startTour();
    button('Next').click();
    button('Unclear in the doc').click();

    tour.stop();
    tour.start();
    await flush();

    expect(button('Notes for the doc: 1').isConnected).toBe(true);
    expect(prompts()).toHaveLength(1);
  });

  it('says so when the notes cannot be copied', async () => {
    const writeText = vi.fn(() => Promise.reject(new Error('Write permission denied.')));
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    await startTour();
    button('Next').click();
    button('Unclear in the doc').click();
    button('Notes for the doc: 1').click();

    button('Copy as context').click();
    await flush();

    expect(appStore.notification).toBe('Could not copy the notes: Write permission denied.');
    expect(button('Copy as context').isConnected).toBe(true);
  });
});

const DIAGRAM_LINE = 'A[Client] --> B[Auth server]';
const DIAGRAM_SOURCE = `graph LR\n  ${DIAGRAM_LINE}`;
const DIAGRAM_DOC = blocksOf([
  ['heading', '<h1>Login</h1>', '# Login'],
  ['paragraph', '<p>Logging in takes two hops.</p>', 'Logging in takes two hops.'],
  [
    'code',
    `<div class="mermaid-block">${DIAGRAM_SOURCE.replace('>', '&gt;')}</div>`,
    `\`\`\`mermaid\n${DIAGRAM_SOURCE}\n\`\`\``,
  ],
  ['paragraph', `<p>${FILLER}</p>`, FILLER],
]);
const DIAGRAM_TOUR = (diagramCard: Record<string, unknown>) =>
  JSON.stringify({
    gist: card({ label: GIST_LABEL, title: 'Login in one line' }),
    cards: [
      card({ title: 'Two hops', source: 'Logging in takes two hops.' }),
      card({ source: DIAGRAM_LINE, ...diagramCard }),
    ],
  });

/** Draws the diagram block as Mermaid would once it has rendered. */
function drawDiagram(host: HTMLElement): void {
  const block = host.querySelector('[data-block-index="2"] .mermaid-block');
  if (!block) throw new Error('No diagram block');
  block.classList.add('mermaid-rendered');
  block.innerHTML = `<svg>
    <g class="node" id="client"><text>Client</text></g>
    <g class="node" id="auth"><text>Auth server</text></g>
  </svg>`;
}
const lit = () => [...document.querySelectorAll('.docws-tour-focus')].map((el) => el.id);

describe('a tour that stops on a diagram', () => {
  it('lights up the parts of the diagram its card names, and clears them on leaving', async () => {
    const { host } = await startTour(
      DIAGRAM_TOUR({ title: 'The client asks the auth server' }),
      DIAGRAM_DOC,
    );
    drawDiagram(host);
    button('Next').click();
    button('Next').click();
    await flush();

    expect(title()).toBe('The client asks the auth server');
    expect(lit()).toEqual(['client', 'auth']);
    button('Previous').click();
    await flush();
    expect(lit()).toEqual([]);
  });

  it('lights up a diagram that is drawn only after its stop is on screen', async () => {
    const { host } = await startTour(
      DIAGRAM_TOUR({ title: 'The client asks the auth server' }),
      DIAGRAM_DOC,
    );
    button('Next').click();
    button('Next').click();
    await flush();
    drawDiagram(host);
    await flush();
    expect(lit()).toEqual(['client', 'auth']);
  });

  it('tells the tour it may stop on diagrams and name their boxes', async () => {
    await startTour(DIAGRAM_TOUR({ title: 'Diagram' }), DIAGRAM_DOC);
    expect(prompts()[0]).toContain(
      'A standalone Mermaid diagram in the document can be a stop of its own',
    );
  });

  it('offers a walk through the diagram on a diagram stop only, and asks for one', async () => {
    const { host } = await startTour(DIAGRAM_TOUR({ title: 'Diagram' }), DIAGRAM_DOC);
    drawDiagram(host);
    button('Next').click();
    expect(() => button('Walk through diagram')).toThrow();
    button('Next').click();
    await flush();

    button('Walk through diagram').click();
    await flush();
    expect(prompts().at(-1)).toContain('Walk me through the diagram this card points at');
    expect(balloon().querySelector('.doc-tour-asked')?.textContent).toBe('Walk through diagram');
    await answer(card({ title: 'Client', source: DIAGRAM_LINE }));
    expect(title()).toBe('Client');
    expect(() => button('Walk through diagram')).toThrow();
  });

  it('keeps a stop on a blockquote containing multiple diagrams as a passage stop', async () => {
    const doc = DIAGRAM_DOC.map((block) =>
      block.type === 'code'
        ? {
            ...block,
            type: 'blockquote',
            html: `<blockquote>${block.html}${block.html}</blockquote>`,
          }
        : block,
    );
    const { host, tour } = await startTour(DIAGRAM_TOUR({ title: 'Client' }), doc);
    drawDiagram(host);
    button('Next').click();
    button('Next').click();
    expect(tour.target()?.block).toBe(2);
    expect(() => button('Walk through diagram')).toThrow();
    expect(lit()).toEqual([]);
  });

  it('reopens the existing walkthrough without asking for a duplicate', async () => {
    await startTour(DIAGRAM_TOUR({ title: 'Login hops' }), DIAGRAM_DOC);
    button('Next').click();
    button('Next').click();
    button('Walk through diagram').click();
    await answer(card({ title: 'Client', source: DIAGRAM_LINE }));
    const requests = prompts().length;
    button('Login hops').click();
    const actions = [...balloon().querySelectorAll('button')].filter(
      (action) => action.textContent?.trim() === 'Walk through diagram',
    );
    expect(actions).toHaveLength(1);
    actions[0].click();
    await flush();
    expect(title()).toBe('Client');
    expect(prompts()).toHaveLength(requests);
  });

  it('keeps a walkthrough on its diagram when two diagrams share a source line', async () => {
    const earlierDiagram = {
      ...DIAGRAM_DOC[2],
      html: DIAGRAM_DOC[2].html.replace('graph LR', 'graph TD'),
    };
    const doc = [earlierDiagram, ...DIAGRAM_DOC].map((block, index) => ({ ...block, index }));
    const { tour } = await startTour(DIAGRAM_TOUR({ title: 'Login hops' }), doc);
    button('Next').click();
    button('Next').click();
    expect(tour.target()?.block).toBe(3);
    button('Walk through diagram').click();
    await flush();
    expect(prompts().at(-1)).toContain(JSON.stringify(DIAGRAM_SOURCE));
    expect(prompts().at(-1)).not.toContain('graph TD');
    await answer(card({ title: 'Client', source: DIAGRAM_LINE }));
    expect(tour.target()?.block).toBe(3);
  });

  it('places a short diagram quote and keeps unsupported answers on that diagram', async () => {
    const line = 'A --> B';
    const doc = DIAGRAM_DOC.map((block) => ({
      ...block,
      html: block.html.replace('A[Client] --&gt; B[Auth server]', 'A --&gt; B'),
      raw: block.raw.replace(DIAGRAM_LINE, line),
    }));
    const { tour } = await startTour(DIAGRAM_TOUR({ title: 'A to B', source: line }), doc);
    button('Next').click();
    button('Next').click();
    expect(tour.target()?.block).toBe(2);
    button('Walk through diagram').click();
    await answer(card({ title: 'B', source: 'C --> D' }));
    expect(tour.target()?.block).toBe(2);
    expect(balloon().querySelector('.doc-tour-origin')?.textContent).toBe(
      'No passage in the document says this.',
    );
  });

  it('lights up what the voice is saying, and reads a walk-through card after card', async () => {
    voiceSetting.enabled = true;
    vi.mocked(invoke).mockImplementation((channel) =>
      Promise.resolve(
        {
          [IPC.VoiceStatus]: { state: 'ready', downloadedBytes: 0, totalBytes: 115_000_000 },
          [IPC.VoiceSpeak]: { samples: new Float32Array(), sampleRate: 22_050 },
        }[channel as string],
      ),
    );
    disposers.push(() => vi.mocked(invoke).mockImplementation(() => Promise.resolve()));
    const spoken = () =>
      vi
        .mocked(invoke)
        .mock.calls.filter(([channel]) => channel === IPC.VoiceSpeak)
        .map(([, args]) => (args as { text: string }).text);
    const { host } = await startTour(
      DIAGRAM_TOUR({ title: 'Login hops', say: 'It starts at the client. Then the auth server.' }),
      DIAGRAM_DOC,
    );
    drawDiagram(host);
    button('Next').click();
    button('Next').click();
    button('Play narration').click();
    await vi.waitFor(() => expect(spoken()).toContain('Then the auth server.'));
    await vi.waitFor(() => expect(lit()).toEqual(['auth']));

    button('Walk through diagram').click();
    await answer(
      card({ title: 'Client', source: DIAGRAM_LINE, say: 'The client sends the password.' }),
      card({ title: 'Auth server', source: DIAGRAM_LINE, say: 'The auth server checks it.' }),
    );
    // The guide takes its one-second breath between the two cards.
    await vi.waitFor(() => expect(spoken()).toContain('The auth server checks it.'), {
      timeout: 3_000,
    });
    expect(spoken()).toContain('The client sends the password.');
    expect(title()).toBe('Auth server');
  });

  it('keeps a walk-through silent when narration was not playing', async () => {
    voiceSetting.enabled = true;
    vi.mocked(invoke).mockImplementation((channel) =>
      Promise.resolve(
        {
          [IPC.VoiceStatus]: { state: 'ready', downloadedBytes: 0, totalBytes: 115_000_000 },
          [IPC.VoiceSpeak]: { samples: new Float32Array(), sampleRate: 22_050 },
        }[channel as string],
      ),
    );
    disposers.push(() => vi.mocked(invoke).mockImplementation(() => Promise.resolve()));
    await startTour(DIAGRAM_TOUR({ title: 'Login hops' }), DIAGRAM_DOC);
    button('Next').click();
    button('Next').click();
    await flush();

    button('Walk through diagram').click();
    await answer(card({ title: 'Client', source: DIAGRAM_LINE, say: 'The client sends it.' }));
    await flush();
    expect(title()).toBe('Client');
    expect(vi.mocked(invoke).mock.calls.some(([channel]) => channel === IPC.VoiceSpeak)).toBe(
      false,
    );
  });
});

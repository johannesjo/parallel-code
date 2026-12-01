import { createSignal, Show } from 'solid-js';
import { render } from 'solid-js/web';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC } from '../../../electron/ipc/channels';
import { invoke } from '../../lib/ipc';
import { GIST_LABEL } from '../../lib/understanding-tour';
import type { DocumentBlock } from '../markdown-blocks';
import { createDocTour, type DocTour } from './create-doc-tour';
import { DocTourLayer } from './DocTourLayer';
import { TourCodeCheck } from './TourCodeCheck';

type Message = { type: string; text?: string; exitCode?: number };
const channels = vi.hoisted(() => [] as { onmessage: ((message: Message) => void) | null }[]);
const provider = vi.hoisted(() => ({ set: (_name: string): void => undefined }));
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
  const [store, setStore] = createStore({ askCodeProvider: 'claude', agentEnvFiles: {} });
  provider.set = (name) => setStore('askCodeProvider', name);
  return { store };
});

// Long enough to be worth a tour; the tour refuses a document it could repeat whole.
const FILLER = 'The rest of this design note goes into detail nobody needs here. '.repeat(30);
const RETRIES = 'A failed upload is retried five times before the queue gives up.';
const REPLAY = 'Every device replays the op log in order, so two devices end with the same state.';
type Prose = [type: string, html: string, raw: string][];
const PROSE: Prose = [
  ['heading', '<h1>Sync design</h1>', '# Sync design'],
  ['paragraph', `<p>${RETRIES}</p>`, RETRIES],
  ['heading', '<h2>Replay</h2>', '## Replay'],
  ['paragraph', `<p>${REPLAY}</p>`, REPLAY],
  ['paragraph', `<p>${FILLER}</p>`, FILLER],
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

const card = (over: Record<string, unknown>) => ({
  label: 'KEY DECISION',
  body: 'Body text.',
  tone: 'neutral',
  ...over,
});
/** What the code is reported to contradict: the first holds up, the second does not. */
const STALE_RETRIES = {
  quote: RETRIES,
  actual: 'Uploads are retried three times.',
  filePath: 'src/limits.ts',
  line: 2,
  code: '  retries: 3,',
};
const STALE_REPLAY = {
  quote: 'Every device replays the op log in order',
  actual: 'Devices replay only what follows their last snapshot.',
  filePath: 'src/replay.ts',
  line: 40,
  code: 'replayAfter(snapshot);',
};
const tourJson = (outdated?: unknown) =>
  JSON.stringify({
    gist: card({ label: GIST_LABEL, title: 'Sync in one line' }),
    cards: [
      card({ title: 'Uploads give up', source: RETRIES }),
      card({ title: 'Replay keeps devices equal', source: 'Every device replays the op log' }),
    ],
    ...(outdated !== undefined && { outdated }),
  });

/** The lines the citation checker finds, one per citation asked about. */
let held: (number | null)[] = [];
const disposers: (() => void)[] = [];
beforeEach(() => {
  held = [];
  provider.set('claude');
  vi.mocked(invoke).mockImplementation(((channel: IPC) =>
    Promise.resolve(channel === IPC.VerifyTourCitations ? held : undefined)) as typeof invoke);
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

/** The document pane with the tour and its switch, as the workspace mounts them. */
function mount(isHtml = false, codeFolder?: () => string | null | undefined) {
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
  disposers.push(
    render(() => {
      const made = createDocTour({
        projectName: () => 'Notes',
        projectPath: () => '/repo',
        documentPath: () => 'docs/sync.md',
        source: () => blocks.map((block) => block.raw).join('\n\n'),
        blocks: () => blocks,
        isHtml: () => isHtml,
        blocked: () => false,
        ...(codeFolder && { codeFolder }),
      });
      tour = made;
      return (
        <>
          <TourCodeCheck tour={made} />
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
  return { tour, host, onImprove };
}

const checkbox = () => {
  const found = [...document.querySelectorAll('label')].find((label) =>
    label.textContent?.includes('Check against the code'),
  );
  const input = found?.querySelector('input');
  if (!found || !input) throw new Error('No switch for the code check');
  return { label: found, input };
};
const button = (name: string) => {
  const found = [...document.querySelectorAll<HTMLButtonElement>('.doc-tour button')].find(
    (el) => el.textContent?.trim() === name || el.getAttribute('aria-label') === name,
  );
  if (!found) throw new Error(`No button named ${name}`);
  return found;
};
const balloon = () => document.querySelector<HTMLElement>('.doc-tour-balloon');
const noteItems = () => [...document.querySelectorAll<HTMLElement>('.doc-tour-notes li')];
const asked = () =>
  vi
    .mocked(invoke)
    .mock.calls.filter(([channel]) => channel === IPC.AskAboutCode)
    .map(([, args]) => args as { purpose: string; prompt: string; cwd: string });
/** The folders whose files were read to check what the tour cites. */
const checkedIn = () =>
  vi
    .mocked(invoke)
    .mock.calls.filter(([channel]) => channel === IPC.VerifyTourCitations)
    .map(([, args]) => (args as { worktreePath: string }).worktreePath);

/** Starts the tour and lets the model's answer arrive. */
async function play(mounted: ReturnType<typeof mount>, json: string) {
  mounted.tour.start();
  await flush();
  channels.at(-1)?.onmessage?.({ type: 'chunk', text: json });
  channels.at(-1)?.onmessage?.({ type: 'done', exitCode: 0 });
  await flush();
}

describe('the code check, off', () => {
  it('is off until asked for, and the tour then runs as it always did', async () => {
    const mounted = mount();
    expect(checkbox().input.checked).toBe(false);

    await play(mounted, tourJson([STALE_RETRIES]));

    expect(asked()).toHaveLength(1);
    expect(asked()[0].purpose).toBe('understand');
    expect(asked()[0].prompt).not.toContain('outdated');
    expect(vi.mocked(invoke).mock.calls.some(([c]) => c === IPC.VerifyTourCitations)).toBe(false);
    expect(mounted.tour.notes()).toEqual([]);
    expect(balloon()?.textContent).not.toContain('the code');
  });

  it('cannot be switched on for a provider that cannot read the repository', async () => {
    provider.set('minimax');
    const mounted = mount();
    expect(checkbox().input.disabled).toBe(true);
    expect(checkbox().label.title).toContain('needs Claude Code or Codex');

    mounted.tour.setCodeCheck(true);
    mounted.tour.start();
    await flush();
    expect(asked()[0].purpose).toBe('understand');
  });
});

describe('the code check, for a document whose code lies elsewhere', () => {
  it('reads and checks the code where it lies, and leaves a plain tour where it ran before', async () => {
    const mounted = mount(false, () => '/original');
    await play(mounted, tourJson());
    expect(asked().map((request) => request.cwd)).toEqual(['/repo']);
    mounted.tour.stop();

    mounted.tour.setCodeCheck(true);
    held = [2];
    await play(mounted, tourJson([STALE_RETRIES]));

    expect(asked().map((request) => request.cwd)).toEqual(['/repo', '/original']);
    expect(checkedIn()).toEqual(['/original']);
    expect(mounted.tour.notes().map((note) => note.kind)).toEqual(['outdated']);
  });

  // Not yet looked up is not the same as none: the box waits, without saying none was found.
  it('waits, without a wrong reason, while the code is still being looked for', () => {
    const [codeFolder, setCodeFolder] = createSignal<string | null | undefined>(undefined);
    // eslint-disable-next-line solid/reactivity -- the tour reads the accessor in its own tracked scopes
    mount(false, codeFolder);
    expect(checkbox().input.disabled).toBe(true);
    expect(checkbox().label.title).not.toContain('No code was found');
    expect(checkbox().label.title).toContain('Looking for');

    setCodeFolder('/original');
    expect(checkbox().input.disabled).toBe(false);
  });

  it('cannot be switched on where no code lies beside the document', async () => {
    const mounted = mount(false, () => null);
    expect(checkbox().input.disabled).toBe(true);
    expect(checkbox().label.title).toContain('No code was found');

    mounted.tour.setCodeCheck(true);
    mounted.tour.start();
    await flush();
    expect(asked()[0].purpose).toBe('understand');
    expect(mounted.tour.codeChecked()).toBe(false);
  });
});

describe('the code check, on', () => {
  async function playChecked(isHtml = false, outdated: unknown = [STALE_RETRIES, STALE_REPLAY]) {
    const mounted = mount(isHtml);
    checkbox().input.click();
    held = [2, null];
    await play(mounted, tourJson(outdated));
    return mounted;
  }

  it('says while waiting that the code is read too', async () => {
    const mounted = mount();
    checkbox().input.click();
    mounted.tour.start();
    await flush();
    expect(asked()[0].purpose).toBe('understand-code');
    expect(balloon()?.textContent).toContain('Reading the document and the code');
    // The choice belongs to the tour being started; it cannot change under a running one.
    expect(checkbox().input.disabled).toBe(true);
  });

  it('notes the passage the code contradicts, and drops the report no file bears out', async () => {
    const mounted = await playChecked();

    expect(button('Stop 2: Uploads give up').classList.contains('has-note')).toBe(true);
    expect(button('Stop 3: Replay keeps devices equal').classList.contains('has-note')).toBe(false);
    button('Notes for the doc: 1').click();

    const [note] = noteItems();
    expect(note.querySelector('.doc-tour-kind')?.textContent).toBe('Out of date');
    expect(note.textContent).toContain(`“${RETRIES}”`);
    expect(note.textContent).toContain('The code says: Uploads are retried three times.');
    expect(note.querySelector('code')?.textContent).toBe('src/limits.ts:2');
    expect(note.textContent).toContain('Raised by the guide');
    expect(note.textContent).toContain('under “Sync design”');
    expect(note.querySelector('input')?.checked).toBe(true);

    button('Improve the document').click();
    expect(mounted.onImprove.mock.calls[0][0]).toContain(
      `1. Under "Sync design", the document says: "${RETRIES}". The tour's guide read the code and found otherwise: "Uploads are retried three times." (src/limits.ts:2).`,
    );
  });

  it('works on an HTML page as on a Markdown document', async () => {
    await playChecked(true);
    expect(asked()[0].purpose).toBe('understand-code');
    button('Notes for the doc: 1').click();
    expect(noteItems()[0].querySelector('code')?.textContent).toBe('src/limits.ts:2');
  });

  it('says that it checked when nothing is out of date', async () => {
    await playChecked(false, []);
    button('Notes for the doc: 0').click();
    expect(balloon()?.textContent).toContain('Checked against the code: nothing out of date');
  });

  // "Nothing found" would be wrong here: the guide found something, and the file did not bear it out.
  it('says that a finding was left out, not that nothing was found', async () => {
    const mounted = mount();
    checkbox().input.click();
    held = [null];
    await play(mounted, tourJson([STALE_REPLAY]));
    button('Notes for the doc: 0').click();
    expect(balloon()?.textContent).not.toContain('nothing out of date');
    expect(balloon()?.textContent).toContain('could not be confirmed, and so are not shown: 1');
  });

  it('says so beside the findings that did hold, too', async () => {
    await playChecked();
    button('Notes for the doc: 1').click();
    expect(balloon()?.textContent).toContain('could not be confirmed, and so are not shown: 1');
  });

  it('says of every note who raised it: the guide, your question, or you', async () => {
    await playChecked();
    button('Next').click();
    button('Unclear in the doc').click();
    const field = balloon()?.querySelector<HTMLInputElement>('.doc-tour-ask input');
    if (!field) throw new Error('Nothing to type a question into');
    field.value = 'Why five?';
    field.dispatchEvent(new InputEvent('input', { bubbles: true }));
    field.form?.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true }));
    await flush();
    channels.at(-1)?.onmessage?.({
      type: 'chunk',
      text: JSON.stringify({ cards: [card({ title: 'The document does not say' })] }),
    });
    channels.at(-1)?.onmessage?.({ type: 'done', exitCode: 0 });
    await flush();

    button('Notes for the doc: 3').click();
    expect(
      noteItems().map((item) => item.querySelector('.doc-tour-under:last-child')?.textContent),
    ).toEqual([
      'Raised by the guide · under “Sync design”',
      'Raised by you · under “Sync design”',
      'Raised by your question · under “Sync design”',
    ]);
  });
});

describe('an answer while the code check is on', () => {
  const CITE = { filePath: 'src/limits.ts', line: 2, code: '  retries: 3,' };

  /** A checked tour, a question at its second stop, and the answer to it. */
  async function answered(over: Record<string, unknown>, lines: (number | null)[]) {
    const mounted = mount();
    checkbox().input.click();
    await play(mounted, tourJson([]));
    button('Next').click();
    const field = balloon()?.querySelector<HTMLInputElement>('.doc-tour-ask input');
    if (!field) throw new Error('Nothing to type a question into');
    field.value = 'How often, really?';
    field.dispatchEvent(new InputEvent('input', { bubbles: true }));
    field.form?.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true }));
    await flush();
    held = lines;
    channels.at(-1)?.onmessage?.({
      type: 'chunk',
      text: JSON.stringify({ cards: [card({ title: 'Three, in fact', ...over })] }),
    });
    channels.at(-1)?.onmessage?.({ type: 'done', exitCode: 0 });
    await flush();
    return mounted;
  }
  const origins = () =>
    [...document.querySelectorAll<HTMLElement>('.doc-tour-balloon .doc-tour-origin')].map(
      (el) => el.textContent,
    );

  it('may read the code, and shows the file and line it rests on', async () => {
    const mounted = await answered({ cite: CITE }, [2]);

    expect(asked().at(-1)?.purpose).toBe('understand-code');
    expect(origins()).toEqual(['From the code: src/limits.ts:2']);
    expect(balloon()?.querySelector('.doc-tour-origin code')?.textContent).toBe('src/limits.ts:2');
    expect(balloon()?.querySelector('.is-unbacked')).toBeNull();

    button('Notes for the doc: 1').click();
    expect(noteItems()[0].textContent).toContain('Answered from the code: src/limits.ts:2');
    button('Improve the document').click();
    expect(mounted.onImprove.mock.calls[0][0]).toContain('"Three, in fact" (src/limits.ts:2).');
  });

  it('shows no file and line the real file does not bear out', async () => {
    await answered({ cite: CITE }, [null]);
    expect(origins()).toEqual(['No passage in the document says this.']);
    expect(balloon()?.textContent).not.toContain('src/limits.ts');
  });

  it('still says so when an answer has no source at all', async () => {
    await answered({}, []);
    expect(origins()).toEqual(['No passage in the document says this.']);
  });

  it('names the passage and the code when an answer rests on both', async () => {
    await answered({ cite: CITE, source: REPLAY }, [2]);
    expect(origins()).toEqual([
      'From the document, under “Replay”.',
      'From the code: src/limits.ts:2',
    ]);
  });
});

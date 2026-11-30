import { createRoot } from 'solid-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC } from '../../electron/ipc/channels';
import { createUnderstandingTour } from './create-understanding-tour';
import { invoke } from './ipc';
import { GIST_LABEL } from './understanding-tour';

type Message = { type: string; text?: string; exitCode?: number };
const channels = vi.hoisted(() => [] as { onmessage: ((message: Message) => void) | null }[]);
vi.mock('./ipc', () => ({
  invoke: vi.fn(() => Promise.resolve()),
  Channel: class {
    onmessage = null;
    dispose = vi.fn();
    constructor() {
      channels.push(this);
    }
  },
}));
vi.mock('../store/store', async () => {
  const { createStore } = await import('solid-js/store');
  const [store] = createStore({ askCodeProvider: 'claude', agentEnvFiles: {} });
  return { store };
});

const DOCUMENT = [
  '# Sync design',
  '',
  'A failed upload is retried five times before the queue gives up.',
  '',
  'Every device replays the op log in order.',
].join('\n');

const INPUT = {
  kind: 'document',
  taskName: 'Task',
  worktreePath: '/repo',
  content: DOCUMENT,
  subject: 'docs/sync.md',
} as const;

const card = (title: string) => ({ label: 'KEY DECISION', title, body: 'Body.', tone: 'neutral' });
const retries = {
  quote: 'A failed upload is retried five times before the queue gives up.',
  actual: 'Uploads are retried three times.',
  filePath: 'src/limits.ts',
  line: 2,
  code: '  retries: 3,',
};
const replay = {
  quote: 'Every device replays the op log in order.',
  actual: 'Devices replay only what follows their last snapshot.',
  filePath: 'src/replay.ts',
  line: 40,
  code: 'replayAfter(snapshot);',
};
const response = (outdated?: unknown) =>
  JSON.stringify({
    gist: { ...card('Gist'), label: GIST_LABEL },
    cards: [card('One'), card('Two')],
    ...(outdated !== undefined && { outdated }),
  });

/** What the citation checker answers; each test says which lines the files hold. */
let held: (number | null)[] | Error = [];

const disposers: (() => void)[] = [];
beforeEach(() => {
  held = [];
  vi.mocked(invoke).mockImplementation(((channel: IPC) => {
    if (channel !== IPC.VerifyTourCitations) return Promise.resolve(undefined);
    return held instanceof Error ? Promise.reject(held) : Promise.resolve(held);
  }) as typeof invoke);
});
afterEach(() => {
  disposers.splice(0).forEach((dispose) => dispose());
  channels.length = 0;
  vi.clearAllMocks();
});

async function flush(): Promise<void> {
  for (let i = 0; i < 12; i += 1) await Promise.resolve();
}
function setup() {
  let controller: ReturnType<typeof createUnderstandingTour> | undefined;
  disposers.push(
    createRoot((dispose) => {
      controller = createUnderstandingTour();
      return dispose;
    }),
  );
  if (!controller) throw new Error('Controller was not created');
  return controller;
}
async function answer(text: string): Promise<void> {
  await flush();
  const channel = channels.at(-1);
  channel?.onmessage?.({ type: 'chunk', text });
  channel?.onmessage?.({ type: 'done', exitCode: 0 });
  await flush();
}
const callsTo = (channel: IPC) =>
  vi.mocked(invoke).mock.calls.filter(([called]) => called === channel);
const lastAsk = () => callsTo(IPC.AskAboutCode).at(-1)?.[1] as { purpose: string; prompt: string };

describe('a tour without the code check', () => {
  it('runs as it always did: no tools, no report asked for, nothing checked', async () => {
    const tour = setup();
    void tour.generate(INPUT);
    // A model that volunteers a report it was not asked for is not believed either.
    await answer(response([retries]));
    expect(lastAsk().purpose).toBe('understand');
    expect(lastAsk().prompt).not.toContain('outdated');
    expect(tour.tour()?.cards).toHaveLength(3);
    expect(tour.tour()?.outdated).toBeUndefined();
    expect(callsTo(IPC.VerifyTourCitations)).toHaveLength(0);
  });
});

describe('a tour that checks the document against the code', () => {
  it('may read the repository, and keeps only the reports the files bear out', async () => {
    const tour = setup();
    void tour.generate({ ...INPUT, codeCheck: true });
    held = [2, null];
    await answer(response([retries, replay]));
    expect(lastAsk().purpose).toBe('understand-code');
    expect(lastAsk().prompt).toContain('"outdated":[OUTDATED, ...]');
    expect(callsTo(IPC.VerifyTourCitations)[0][1]).toEqual({
      worktreePath: '/repo',
      citations: [
        { filePath: 'src/limits.ts', line: 2, code: '  retries: 3,' },
        { filePath: 'src/replay.ts', line: 40, code: 'replayAfter(snapshot);' },
      ],
    });
    expect(tour.tour()?.outdated).toEqual([
      {
        quote: retries.quote,
        actual: 'Uploads are retried three times.',
        filePath: 'src/limits.ts',
        line: 2,
        code: '  retries: 3,',
      },
    ]);
  });

  it('says it checked even when it found nothing', async () => {
    const tour = setup();
    void tour.generate({ ...INPUT, codeCheck: true });
    await answer(response([]));
    expect(tour.tour()?.outdated).toEqual([]);
    expect(tour.error()).toBe('');
  });

  it('shows no tour whose citations could not be checked', async () => {
    const tour = setup();
    void tour.generate({ ...INPUT, codeCheck: true });
    held = new Error('The project folder is gone.');
    await answer(response([retries]));
    expect(tour.tour()).toBeNull();
    expect(tour.error()).toContain('The project folder is gone.');
  });
});

describe('a cached tour and the code check', () => {
  it('is written again when it never checked the code and the check is now asked for', async () => {
    const tour = setup();
    void tour.generate(INPUT);
    await answer(response());
    expect(tour.open(INPUT)).toBe(true);
    expect(tour.open({ ...INPUT, codeCheck: true })).toBe(false);
  });

  it('is reused with the check off, so turning it off costs nothing', async () => {
    const tour = setup();
    void tour.generate({ ...INPUT, codeCheck: true });
    held = [2];
    await answer(response([retries]));
    expect(tour.open(INPUT)).toBe(true);
    expect(tour.open({ ...INPUT, codeCheck: true })).toBe(true);
    expect(tour.tour()?.outdated).toHaveLength(1);
    expect(callsTo(IPC.AskAboutCode)).toHaveLength(1);
  });

  it('is not the tour a start with the check would show, and stays for a start without', async () => {
    const tour = setup();
    void tour.generate(INPUT);
    await answer(response());
    expect(tour.peek({ ...INPUT, codeCheck: true })).toBeUndefined();
    expect(tour.peek(INPUT)?.map((node) => node.card.title)).toEqual(['Gist', 'One', 'Two']);
  });
});

describe('a follow-up answer and the code', () => {
  const cite = { filePath: 'src/limits.ts', line: 2, code: '  retries: 3,' };
  const answerCards = (...cites: unknown[]) =>
    JSON.stringify({ cards: cites.map((entry) => ({ ...card('Three, in fact'), cite: entry })) });

  async function asking(answersFromCode: boolean) {
    let controller: ReturnType<typeof createUnderstandingTour> | undefined;
    disposers.push(
      createRoot((dispose) => {
        controller = createUnderstandingTour({ answersFromCode: () => answersFromCode });
        return dispose;
      }),
    );
    if (!controller) throw new Error('Controller was not created');
    void controller.generate(INPUT);
    await answer(response());
    void controller.ask('How often is an upload retried?');
    return controller;
  }

  it('may read the repository and name the line it rests on, shown once the file bears it out', async () => {
    const tour = await asking(true);
    held = [2];
    await answer(answerCards(cite));
    expect(lastAsk().purpose).toBe('understand-code');
    expect(lastAsk().prompt).toContain('"cite":{"filePath"');
    expect(callsTo(IPC.VerifyTourCitations).at(-1)?.[1]).toEqual({
      worktreePath: '/repo',
      citations: [cite],
    });
    expect(tour.currentNode()?.card.cited).toEqual(cite);
  });

  it('shows the line the code is really on, and no citation the file does not bear out', async () => {
    const tour = await asking(true);
    held = [14, null];
    await answer(answerCards(cite, { ...cite, filePath: 'src/gone.ts' }));
    const cards = tour
      .tree()
      .flatMap((root) => root.children)
      .map((node) => node.card.cited);
    expect(cards).toEqual([{ ...cite, line: 14 }, undefined]);
  });

  it('keeps the answer, without its citations, when they could not be checked', async () => {
    const tour = await asking(true);
    held = new Error('The project folder is gone.');
    await answer(answerCards(cite));
    expect(tour.currentNode()?.card.title).toBe('Three, in fact');
    expect(tour.currentNode()?.card.cited).toBeUndefined();
    expect(tour.error()).toBe('');
  });

  it('answers from the document alone unless asked to read the code', async () => {
    const tour = await asking(false);
    // A citation nobody asked for is not believed, and not looked up either.
    await answer(answerCards(cite));
    expect(lastAsk().purpose).toBe('understand');
    expect(lastAsk().prompt).not.toContain('"cite"');
    expect(tour.currentNode()?.card.cited).toBeUndefined();
    expect(callsTo(IPC.VerifyTourCitations)).toHaveLength(0);
  });
});

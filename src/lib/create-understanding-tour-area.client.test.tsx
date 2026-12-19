import { createRoot } from 'solid-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC } from '../../electron/ipc/channels';
import { createUnderstandingTour } from './create-understanding-tour';
import { invoke } from './ipc';
import { parseTourFile } from './tour-file';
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

const QUESTION = 'How does sync handle conflicts?';
const INPUT = {
  kind: 'area',
  taskName: 'Task',
  worktreePath: '/repo',
  subject: QUESTION,
} as const;

const slide = (title: string) => ({
  label: 'KEY PART',
  title,
  points: ['One point', 'Another point'],
  tone: 'neutral',
});
const RESPONSE = JSON.stringify({
  gist: { ...slide('Three parts settle every conflict'), label: GIST_LABEL },
  cards: [slide('The queue retries'), slide('The server decides')],
});
const cite = { filePath: 'src/sync/merge.ts', line: 12, code: 'return newest(a, b);' };
const ANSWER = JSON.stringify({ cards: [{ ...slide('The newest edit wins'), cite }] });

/** The line the citation checker finds the cited code on. */
let held: (number | null)[] = [];

const disposers: (() => void)[] = [];
beforeEach(() => {
  held = [];
  vi.mocked(invoke).mockImplementation(((channel: IPC) =>
    Promise.resolve(channel === IPC.VerifyTourCitations ? held : undefined)) as typeof invoke);
});
afterEach(() => {
  disposers.splice(0).forEach((dispose) => dispose());
  channels.length = 0;
  vi.clearAllMocks();
});

async function flush(): Promise<void> {
  for (let i = 0; i < 12; i += 1) await Promise.resolve();
}
function setup(onReady?: (subject: string) => void) {
  let controller: ReturnType<typeof createUnderstandingTour> | undefined;
  disposers.push(
    createRoot((dispose) => {
      controller = createUnderstandingTour({ onReady });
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
const lastAsk = () =>
  vi
    .mocked(invoke)
    .mock.calls.filter(([channel]) => channel === IPC.AskAboutCode)
    .at(-1)?.[1] as { purpose: string; prompt: string; cwd: string };

describe('a tour of an area of the code', () => {
  it('reads the repository to answer the question, and is ready under that question', async () => {
    const onReady = vi.fn();
    const tour = setup(onReady);
    void tour.generate(INPUT);
    await answer(RESPONSE);

    expect(lastAsk().purpose).toBe('understand-code');
    expect(lastAsk().cwd).toBe('/repo');
    expect(lastAsk().prompt).toContain(JSON.stringify(QUESTION));
    expect(tour.tour()?.cards.map((card) => card.title)).toEqual([
      'Three parts settle every conflict',
      'The queue retries',
      'The server decides',
    ]);
    expect(tour.isReady('area', QUESTION)).toBe(true);
    expect(tour.isReady('area', 'How do retries work?')).toBe(false);
    expect(onReady).toHaveBeenCalledExactlyOnceWith(QUESTION);
  });

  it('answers a follow-up from the code, with the line it cites looked up', async () => {
    const tour = setup();
    void tour.generate(INPUT);
    await answer(RESPONSE);
    held = [14];
    void tour.ask('Who wins a tie?');
    await answer(ANSWER);

    expect(lastAsk().purpose).toBe('understand-code');
    expect(lastAsk().prompt).toContain('"cite":{"filePath"');
    expect(tour.currentNode()?.card.cited).toEqual({ ...cite, line: 14 });
  });

  it('reopens from its saved file as a tour that still reads the code', async () => {
    const tour = setup();
    const text = `---\nparallel-code-tour: 1\nkind: area\nsubject: "${QUESTION}"\n---\n## Three parts settle every conflict\n- a point\n`;
    await tour.restore({
      file: parseTourFile(text),
      text,
      savedPath: 'how-does-sync-handle-conflicts.tour.md',
      worktreePath: '/repo',
      taskName: 'Task',
    });
    expect(tour.kind()).toBe('area');
    expect(tour.subject()).toBe(QUESTION);

    void tour.ask('Who wins a tie?');
    await flush();
    expect(lastAsk().purpose).toBe('understand-code');
  });
});

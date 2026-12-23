import { createRoot, createSignal } from 'solid-js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IPC } from '../../../electron/ipc/channels';
import { invoke } from '../../lib/ipc';
import { createCodeFolder } from './create-code-folder';

vi.mock('../../lib/ipc', () => ({ invoke: vi.fn() }));

const QUICK_EDIT = {
  path: '/data/quick-edits/ab12/spec.md',
  quickEditSource: '/work/app/docs/spec.md',
};
const WRITING = { path: '/work/notes' };

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  vi.clearAllMocks();
});

async function flush() {
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
}

function codeFolderOf(project: () => { path: string; quickEditSource?: string }) {
  return createRoot((disposeRoot) => {
    dispose = disposeRoot;
    return createCodeFolder(project);
  });
}

describe('where the code of a document lies', () => {
  it('is asked by the original of a quick edit, and unknown until answered', async () => {
    vi.mocked(invoke).mockResolvedValue('/work/app');
    const folder = codeFolderOf(() => QUICK_EDIT);
    expect(folder()).toBeUndefined();

    await flush();
    expect(vi.mocked(invoke).mock.calls).toEqual([
      [
        IPC.DocumentCodeFolder,
        {
          projectRoot: '/data/quick-edits/ab12/spec.md',
          quickEditSource: '/work/app/docs/spec.md',
        },
      ],
    ]);
    expect(folder()).toBe('/work/app');
  });

  it('is nowhere for a folder of writing', async () => {
    vi.mocked(invoke).mockResolvedValue(null);
    const folder = codeFolderOf(() => WRITING);

    await flush();
    expect(folder()).toBeNull();
  });

  it('is nowhere when it cannot be found out, so the check is not offered', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.mocked(invoke).mockRejectedValue(new Error('The folder is gone.'));
    const folder = codeFolderOf(() => QUICK_EDIT);

    await flush();
    expect(folder()).toBeNull();
  });

  it('is asked again for another project, whose answer is the one that counts', async () => {
    const answers: ((folder: string | null) => void)[] = [];
    vi.mocked(invoke).mockImplementation(
      () => new Promise((resolve) => answers.push(resolve as (folder: string | null) => void)),
    );
    const [project, setProject] = createSignal<{ path: string; quickEditSource?: string }>(
      QUICK_EDIT,
    );
    // eslint-disable-next-line solid/reactivity -- createCodeFolder tracks this signal in its effect
    const folder = codeFolderOf(project);
    await flush();
    setProject(WRITING);
    await flush();

    answers[1](null);
    answers[0]('/work/app');
    await flush();
    expect(folder()).toBeNull();
  });
});

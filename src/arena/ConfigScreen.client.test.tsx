import { render } from 'solid-js/web';
import { afterEach, expect, it, vi } from 'vitest';
import { IPC } from '../../electron/ipc/channels';
import { invoke } from '../lib/ipc';
import { ConfigScreen } from './ConfigScreen';
import { arenaStore, resetForNewMatch, setCwd, setPrompt, updateCompetitor } from './store';

vi.mock('./persistence', () => ({ saveArenaPresets: vi.fn(() => Promise.resolve()) }));
vi.mock('../lib/ipc', () => ({ invoke: vi.fn() }));

let dispose: (() => void) | undefined;
afterEach(async () => {
  dispose?.();
  document.body.replaceChildren();
  await resetForNewMatch();
  vi.mocked(invoke).mockReset();
});

it('removes the worktrees it made when another one cannot be created', async () => {
  vi.mocked(invoke).mockImplementation(async (channel: string, args?: unknown) => {
    if (channel !== IPC.CreateArenaWorktree) return undefined;
    const { branchName } = args as { branchName: string };
    if (branchName.startsWith('arena/beta-')) throw new Error('branch exists');
    return { path: `/wt/${branchName}`, branch: branchName };
  });
  const [first, second] = arenaStore.competitors;
  updateCompetitor(first.id, { name: 'alpha', command: 'claude' });
  updateCompetitor(second.id, { name: 'beta', command: 'codex' });
  setPrompt('Fix the bug');
  setCwd('/repo');
  dispose = render(() => <ConfigScreen />, document.body);

  document.querySelector<HTMLButtonElement>('.arena-fight-btn')?.click();

  await vi.waitFor(() =>
    expect(document.querySelector('.arena-merge-error')?.textContent).toContain('branch exists'),
  );
  const removed = vi
    .mocked(invoke)
    .mock.calls.filter(([channel]) => channel === IPC.RemoveArenaWorktree)
    .map(([, args]) => (args as { branchName: string }).branchName);
  expect(removed).toHaveLength(1);
  expect(removed[0]).toMatch(/^arena\/alpha-/);
  expect(arenaStore.phase).toBe('config');
});

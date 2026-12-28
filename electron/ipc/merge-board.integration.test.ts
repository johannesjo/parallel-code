// Integration test against real git: the project's board while a merge works in
// its checkout, where KANBAN.md holds what git put there.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import path from 'path';

/** Files that cannot be written for now, as on a full disk. */
const full = vi.hoisted(() => ({ for: undefined as string | undefined }));
vi.mock('../mcp/atomic.js', async (original) => {
  const actual = await original<typeof import('../mcp/atomic.js')>();
  return {
    ...actual,
    atomicWriteFileSync: (...args: Parameters<typeof actual.atomicWriteFileSync>) => {
      if (full.for && args[0].endsWith(full.for)) throw new Error('no space left on device');
      actual.atomicWriteFileSync(...args);
    },
  };
});

import { mergeTask } from './git.js';
import { gitOperationsRunning, stopGitOperations } from './git-operations.js';
import { readKanbanBoard, writeKanbanBoard } from './kanban.js';
import { recoverMerges, reopenMerges } from './merge-checkout.js';
import {
  BOARD,
  BRANCH,
  createRepo,
  EDITED_BOARD,
  git,
  hangingHook,
  hookRuns,
  releaseHook,
  snapshot,
  tempFolder,
  type TestRepo,
  write,
} from './merge-test-helpers.js';

vi.setConfig({ testTimeout: 60_000 });

let base: string;
let journal: string;
beforeAll(() => {
  base = tempFolder('merge-board-it-');
  journal = path.join(base, 'merge-journal.json');
  reopenMerges(journal);
});
afterEach(() => {
  full.for = undefined;
});
afterAll(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

const merge = ({ root, worktree }: TestRepo) =>
  mergeTask(root, BRANCH, false, null, false, 'main', worktree, undefined, true);
const onDisk = ({ root }: TestRepo) => fs.readFileSync(path.join(root, 'KANBAN.md'), 'utf8');
const ONE_MORE = `${EDITED_BOARD}- [ ] Added during the merge\n`;
const TWO_MORE = `${ONE_MORE}- [ ] And another\n`;

// Hooks here are shell scripts.
describe.skipIf(process.platform === 'win32')('while a merge runs', () => {
  /** A merge that waits on the base branch, with the board as committed there. */
  async function merging(): Promise<{ repo: TestRepo; running: ReturnType<typeof merge> }> {
    const repo = createRepo(base);
    hangingHook(repo, 'post-merge', { in: repo.root });
    const running = merge(repo);
    await hookRuns(repo, running);
    expect(onDisk(repo)).toBe(BOARD);
    return { repo, running };
  }

  it('shows the board as the user left it, and keeps what they change', async () => {
    const { repo, running } = await merging();
    expect(readKanbanBoard(repo.root)).toBe(EDITED_BOARD);
    writeKanbanBoard(repo.root, ONE_MORE, EDITED_BOARD);
    expect(readKanbanBoard(repo.root)).toBe(ONE_MORE);
    expect(() => writeKanbanBoard(repo.root, 'x', EDITED_BOARD)).toThrow('reload the board');
    // Already where a crash does not lose it.
    const { merges } = JSON.parse(fs.readFileSync(journal, 'utf8'));
    expect(Buffer.from(merges[0].board.bytes, 'base64').toString()).toBe(ONE_MORE);
    expect(onDisk(repo)).toBe(BOARD);

    releaseHook(repo);
    expect(await running).not.toHaveProperty('warning');
    expect(onDisk(repo)).toBe(ONE_MORE);
    writeKanbanBoard(repo.root, TWO_MORE, ONE_MORE);
    expect(onDisk(repo)).toBe(TWO_MORE);
    expect(fs.existsSync(journal)).toBe(false);
  });

  it('refuses a change it cannot save', async () => {
    const { repo, running } = await merging();
    full.for = 'merge-journal.json';
    expect(() => writeKanbanBoard(repo.root, ONE_MORE, EDITED_BOARD)).toThrow('no space left');
    expect(readKanbanBoard(repo.root)).toBe(EDITED_BOARD);
    releaseHook(repo);
    await running;
    expect(onDisk(repo)).toBe(EDITED_BOARD);
    // Nothing is left to be done, though that could not be noted step by step.
    expect(fs.existsSync(journal)).toBe(false);
  });

  it('keeps another version that someone wrote to the file', async () => {
    const { repo, running } = await merging();
    const theirs = BOARD.replace('Card A', 'Card A, reworded by an editor');
    write(repo.root, 'KANBAN.md', theirs);
    writeKanbanBoard(repo.root, ONE_MORE.replace('Card A', 'Card A, by hand'), EDITED_BOARD);
    releaseHook(repo);
    const { warning } = await running;
    expect(onDisk(repo)).toBe(ONE_MORE.replace('Card A', 'Card A, by hand'));
    const other = /that version is in (KANBAN .+\.md)\./.exec(warning ?? '')?.[1] ?? '';
    expect(fs.readFileSync(path.join(repo.root, other), 'utf8')).toBe(theirs);
  });

  it('says at the next start what the app did not get to say as it quit', async () => {
    const repo = createRepo(base, 'merge commit');
    hangingHook(repo, 'pre-merge-commit', { in: repo.root });
    const running = merge(repo).catch((err: unknown) => err);
    await hookRuns(repo, running);
    write(repo.root, 'README.md', 'edited meanwhile\n');
    full.for = 'KANBAN.md';
    await stopGitOperations();
    await running;
    const [outcome] = await recoverMerges(reopenMerges(journal));
    expect(outcome).toContain(`Edits made meanwhile to README.md in ${repo.root} are saved`);
    expect(outcome).toContain('could not be written: no space left on device');
    full.for = undefined;
    expect(await recoverMerges(reopenMerges(journal))).toEqual([]);
    expect(onDisk(repo)).toBe(EDITED_BOARD);
  });
});

describe('when the disk is full', () => {
  it('merges nothing unless it can save first what a crash would lose', async () => {
    const repo = createRepo(base);
    const before = snapshot(repo);
    full.for = 'merge-journal.json';
    await expect(merge(repo)).rejects.toThrow(
      'Parallel Code could not save what a crash would lose: no space left on device',
    );
    expect(snapshot(repo)).toEqual(before);
    expect(readKanbanBoard(repo.root)).toBe(EDITED_BOARD);
    full.for = undefined;
    writeKanbanBoard(repo.root, ONE_MORE, EDITED_BOARD);
    expect(onDisk(repo)).toBe(ONE_MORE);
  });

  /** A merge that has landed, but could not write the board. */
  async function unwritten(): Promise<TestRepo> {
    const repo = createRepo(base);
    full.for = 'KANBAN.md';
    const { warning } = await merge(repo);
    expect(warning).toBe(
      `KANBAN.md in ${repo.root} could not be written: no space left on device. Parallel Code ` +
        'keeps its edits, and tries again at the next merge or start.',
    );
    expect(onDisk(repo)).toBe(BOARD);
    // It can still be used.
    expect(readKanbanBoard(repo.root)).toBe(EDITED_BOARD);
    writeKanbanBoard(repo.root, ONE_MORE, EDITED_BOARD);
    return repo;
  }

  it('puts the board back at the next merge', async () => {
    const repo = await unwritten();
    write(repo.worktree, 'more.txt', 'more\n');
    git(repo.worktree, 'add', 'more.txt');
    git(repo.worktree, 'commit', '-qm', 'more');
    // Not while it still cannot: that merge would have to set the board aside again.
    await expect(merge(repo)).rejects.toThrow(
      `An earlier merge in ${repo.root} could not put everything back yet.`,
    );
    full.for = undefined;
    expect(await merge(repo)).not.toHaveProperty('warning');
    expect(git(repo.root, 'show', 'main:more.txt')).toBe('more');
    expect(onDisk(repo)).toBe(ONE_MORE);
    expect(fs.existsSync(journal)).toBe(false);
  });

  it('puts the board back at the next start that can', async () => {
    const repo = await unwritten();
    const [outcome] = await recoverMerges(reopenMerges(journal));
    // The merge itself had landed, and says so no more.
    expect(outcome).toMatch(/^KANBAN\.md in .+ could not be written: no space left on device\./);
    full.for = undefined;
    const interrupted = reopenMerges(journal);
    expect(readKanbanBoard(repo.root)).toBe(ONE_MORE);
    const recovering = recoverMerges(interrupted);
    // Quitting the app waits for it.
    expect(gitOperationsRunning()).toBe(true);
    expect(await recovering).toEqual([]);
    expect(onDisk(repo)).toBe(ONE_MORE);
    expect(readKanbanBoard(repo.root)).toBe(ONE_MORE);
    expect(fs.existsSync(journal)).toBe(false);
  });
});

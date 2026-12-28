// Integration tests against real git: closing a task whose worktree belongs to another
// repository than the one its project is linked to now.
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import { removeWorktree } from './git.js';
import { deleteTask } from './tasks.js';

let base: string;
let dir: string;

beforeAll(() => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'worktree-owner-it-')));
});

afterAll(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(base, 'case-'));
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
}

function makeRepo(name: string): string {
  const root = path.join(dir, name);
  fs.mkdirSync(root);
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.email', 'test@test.local');
  git(root, 'config', 'user.name', 'Test');
  git(root, 'config', 'commit.gpgsign', 'false');
  git(root, 'commit', '-q', '--allow-empty', '-m', `initial of ${name}`);
  return root;
}

/** Where the app puts it, with a file git has no copy of. */
function addWorktree(root: string): { worktree: string; notes: string } {
  const worktree = path.join(root, '.worktrees', 'task', 'one');
  git(root, 'worktree', 'add', '-q', '-b', 'task/one', worktree);
  const notes = path.join(worktree, 'notes.txt');
  fs.writeFileSync(notes, 'mine\n');
  return { worktree, notes };
}

/** A project linked to `b`, whose task still has its worktree in `a`; both have its branch. */
function relinked() {
  const a = makeRepo('a');
  const b = makeRepo('b');
  git(b, 'branch', 'task/one');
  return { a, b, ...addWorktree(a) };
}

const branches = (root: string) => git(root, 'branch', '--list', '--format=%(refname:short)');

function actAsOnWindows(): void {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
  onTestFinished(() => {
    if (platform) Object.defineProperty(process, 'platform', platform);
  });
}

describe('a worktree of another repository', () => {
  it.each<[string, () => void]>([
    ['here', () => undefined],
    ['on Windows', actAsOnWindows],
  ])('stays, and so does the branch of the same name %s', async (_where, arrange) => {
    const { a, b, worktree, notes } = relinked();
    arrange();

    await expect(removeWorktree(b, 'task/one', true, worktree)).rejects.toThrow(
      'belongs to another repository',
    );

    expect(fs.readFileSync(notes, 'utf8')).toBe('mine\n');
    expect(git(worktree, 'branch', '--show-current')).toBe('task/one');
    expect(branches(a)).toBe('main\ntask/one');
    expect(branches(b)).toBe('main\ntask/one');
  });

  it('keeps the branch of the same name when the worktree itself is already gone', async () => {
    const { b, worktree } = relinked();
    fs.rmSync(worktree, { recursive: true });

    await expect(removeWorktree(b, 'task/one', true, worktree)).rejects.toThrow(
      'belongs to another repository',
    );
    expect(branches(b)).toBe('main\ntask/one');

    // Nothing to delete, so nothing to refuse.
    await removeWorktree(b, 'task/one', false, worktree);
    expect(branches(b)).toBe('main\ntask/one');
  });

  it.each([
    ['its .git file is gone', (worktree: string) => fs.rmSync(path.join(worktree, '.git'))],
    [
      'its .git file is broken',
      (worktree: string) => fs.writeFileSync(path.join(worktree, '.git'), 'broken\n'),
    ],
  ])('stays even if %s', async (_what, breakIt) => {
    const { b, worktree, notes } = relinked();
    breakIt(worktree);

    await expect(removeWorktree(b, 'task/one', true, worktree)).rejects.toThrow(
      'belongs to another repository',
    );
    expect(fs.existsSync(notes)).toBe(true);
    expect(branches(b)).toBe('main\ntask/one');
  });

  it('says where it belongs, what was deleted, and how to close the task', async () => {
    const { a, b, worktree } = relinked();
    await expect(removeWorktree(b, 'task/one', true, worktree)).rejects.toThrow(
      `The task's worktree belongs to another repository (${a}) than its project (${b}), ` +
        `so nothing was deleted. To take the task out of the app and leave ${worktree} and ` +
        'its branch as they are, close it and choose “Remove from app”.',
    );
  });

  it('is left alone before the teardown script of the project runs in it', async () => {
    const { b, worktree, notes } = relinked();
    await expect(
      deleteTask({
        agentIds: [],
        branchName: 'task/one',
        deleteBranch: true,
        projectRoot: b,
        worktreePath: worktree,
        teardownScript: 'rm notes.txt',
      }),
    ).rejects.toThrow('belongs to another repository');
    expect(fs.existsSync(notes)).toBe(true);
  });
});

describe('a worktree of the same repository', () => {
  const registration = (root: string) => path.join(root, '.git', 'worktrees', 'one');

  it.each<[string, (root: string, worktree: string) => void]>([
    ['is intact', () => undefined],
    ['has no .git file', (_root, worktree) => fs.rmSync(path.join(worktree, '.git'))],
    [
      'has a broken .git file',
      (_root, worktree) => fs.writeFileSync(path.join(worktree, '.git'), 'broken\n'),
    ],
    ['is no longer registered', (root) => fs.rmSync(registration(root), { recursive: true })],
    [
      'has a registration without its common dir',
      (root) => fs.rmSync(path.join(registration(root), 'commondir')),
    ],
  ])('is deleted with its branch when it %s', async (_what, arrange) => {
    const root = makeRepo('a');
    const { worktree } = addWorktree(root);
    arrange(root, worktree);

    await removeWorktree(root, 'task/one', true, worktree);

    expect(fs.existsSync(worktree)).toBe(false);
    expect(branches(root)).toBe('main');
  });

  it('is deleted when the repository moved and nothing connected the two again', async () => {
    const root = makeRepo('a');
    addWorktree(root);
    const moved = path.join(dir, 'moved');
    fs.renameSync(root, moved);
    const worktree = path.join(moved, '.worktrees', 'task', 'one');

    await removeWorktree(moved, 'task/one', true, worktree);

    expect(fs.existsSync(worktree)).toBe(false);
    expect(branches(moved)).toBe('main');
  });

  it('is deleted when the project is reached through links', async () => {
    const root = makeRepo('a');
    const { worktree } = addWorktree(root);
    fs.renameSync(path.join(root, '.git'), path.join(dir, 'git-dir'));
    fs.symlinkSync(path.join(dir, 'git-dir'), path.join(root, '.git'));
    const alias = path.join(dir, 'alias');
    fs.symlinkSync(root, alias);

    await removeWorktree(alias, 'task/one', true, path.join(alias, '.worktrees/task/one'));

    expect(fs.existsSync(worktree)).toBe(false);
    expect(branches(root)).toBe('main');
  });

  describe('with a link to one of its folders as the project', () => {
    function linkedProject(): { root: string; project: string; worktree: string } {
      const root = makeRepo('a');
      fs.mkdirSync(path.join(root, 'packages/app'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'links'));
      const project = path.join(dir, 'links/app');
      fs.symlinkSync(path.join(root, 'packages/app'), project);
      const worktree = path.join(project, '.worktrees/task/one');
      git(project, 'worktree', 'add', '-q', '-b', 'task/one', worktree);
      return { root, project, worktree };
    }

    it('is deleted', async () => {
      const { root, project, worktree } = linkedProject();

      await removeWorktree(project, 'task/one', true, worktree);

      expect(fs.existsSync(worktree)).toBe(false);
      expect(branches(root)).toBe('main');
    });

    it('stays when it is locked', async () => {
      const { root, project, worktree } = linkedProject();
      git(root, 'worktree', 'lock', worktree);

      await expect(removeWorktree(project, 'task/one', true, worktree)).rejects.toThrow('locked');

      expect(fs.existsSync(worktree)).toBe(true);
      expect(branches(root)).toBe('main\ntask/one');
    });
  });

  it('is deleted when the project is itself a worktree', async () => {
    const root = makeRepo('a');
    const project = path.join(dir, 'project');
    git(root, 'worktree', 'add', '-q', '-b', 'project', project);
    const { worktree } = addWorktree(project);

    await removeWorktree(project, 'task/one', true, worktree);

    expect(fs.existsSync(worktree)).toBe(false);
    expect(branches(root)).toBe('main\nproject');
  });
});

it('deletes a folder that is in no repository', async () => {
  const root = makeRepo('a');
  const folder = path.join(dir, 'loose', 'one');
  fs.mkdirSync(folder, { recursive: true });

  await removeWorktree(root, 'task/one', true, folder);

  expect(fs.existsSync(folder)).toBe(false);
});

// Integration tests against real git: closing, merging, updating and reading a task whose
// worktree belongs to another repository than the one its project is linked to now.
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { IPC } from './channels.js';
import {
  checkMergeStatus,
  mergeBaseIntoTask,
  mergeTask,
  rebaseTask,
  removeWorktree,
} from './git.js';
import { breakGitFile, tempFolder } from './merge-test-helpers.js';
import { registerGitHandlers } from './register-git.js';
import { deleteTask } from './tasks.js';
import { relocateWorktrees } from './worktree-relink.js';

type Handler = (event: unknown, args: Record<string, unknown>) => unknown;
const handlers = vi.hoisted(() => new Map<string, Handler>());
vi.mock('electron', () => ({
  ipcMain: { handle: (channel: string, handler: Handler) => handlers.set(channel, handler) },
}));

let base: string;
let dir: string;

beforeAll(() => {
  base = tempFolder('worktree-owner-it-');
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

/** As `relinked`, with `a` in a folder of `b`. */
function relinkedFromInside(folder = 'vendor') {
  const b = makeRepo('b');
  git(b, 'branch', 'task/one');
  fs.mkdirSync(path.join(b, folder), { recursive: true });
  const a = makeRepo(path.join('b', folder, 'a'));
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
    ['its .git file is broken', (worktree: string) => breakGitFile(path.join(worktree, '.git'))],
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

  it('keeps the branch of the same name when nothing is left of the other repository', async () => {
    const { a, b, worktree } = relinked();
    fs.renameSync(a, path.join(dir, 'moved'));

    await expect(removeWorktree(b, 'task/one', true, worktree)).rejects.toThrow(
      `No repository was found for the task's worktree (${worktree}), and its project (${b}) ` +
        'does not list it as its own, so nothing was deleted. To take the task out of the app ' +
        `and leave ${worktree} and its branch as they are, close it and choose “Remove from app”.`,
    );
    expect(branches(b)).toBe('main\ntask/one');

    // Nothing to delete, so nothing to refuse.
    await removeWorktree(b, 'task/one', false, worktree);
    expect(branches(b)).toBe('main\ntask/one');
  });

  it.each<[string, string, (a: string) => void]>([
    ['was deleted', 'vendor', (a) => fs.rmSync(a, { recursive: true })],
    ['moved away', 'vendor', (a) => fs.renameSync(a, path.join(dir, 'moved'))],
    [
      'was deleted from a worktree of the project',
      '.worktrees/task/two/vendor',
      (a) => fs.rmSync(a, { recursive: true }),
    ],
  ])(
    'keeps the branch of the same name when the other repository lay in the project and %s',
    async (_what, folder, lose) => {
      const { a, b, worktree } = relinkedFromInside(folder);
      lose(a);

      await expect(removeWorktree(b, 'task/one', true, worktree)).rejects.toThrow(
        `No repository was found for the task's worktree (${worktree}), and its project (${b}) ` +
          'does not list it as its own, so nothing was deleted. To take the task out of the app ' +
          `and leave ${worktree} and its branch as they are, close it and choose “Remove from app”.`,
      );
      expect(branches(b)).toBe('main\ntask/one');
    },
  );

  it.each<[string, (worktree: string) => void]>([
    ['', () => undefined],
    [', and so is its .git file', (worktree) => fs.rmSync(path.join(worktree, '.git'))],
  ])('stays when the git dir of a repository in the project is gone%s', async (_what, arrange) => {
    const { a, b, worktree, notes } = relinkedFromInside();
    fs.rmSync(path.join(a, '.git'), { recursive: true });
    arrange(worktree);

    await expect(removeWorktree(b, 'task/one', true, worktree)).rejects.toThrow(
      'does not list it as its own',
    );
    expect(fs.readFileSync(notes, 'utf8')).toBe('mine\n');
    expect(branches(b)).toBe('main\ntask/one');
  });

  it.each([
    ['with its branch', true],
    ['without its branch', false],
  ])('stays when its repository moved away from it, closed %s', async (_how, deleteBranch) => {
    const a = makeRepo('a');
    const b = makeRepo('b');
    git(b, 'branch', 'task/one');
    const worktree = path.join(dir, 'elsewhere');
    git(a, 'worktree', 'add', '-q', '-b', 'task/one', worktree);
    const notes = path.join(worktree, 'notes.txt');
    fs.writeFileSync(notes, 'mine\n');
    fs.renameSync(a, path.join(dir, 'moved'));

    await expect(removeWorktree(b, 'task/one', deleteBranch, worktree)).rejects.toThrow(
      'does not list it as its own',
    );
    expect(fs.readFileSync(notes, 'utf8')).toBe('mine\n');
    expect(branches(b)).toBe('main\ntask/one');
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
    ['has a broken .git file', (_root, worktree) => breakGitFile(path.join(worktree, '.git'))],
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

  it.each([
    ['is still where it was', 'elsewhere'],
    ['moved along, and the task has its old place', 'a/.worktrees/task/one'],
  ])('is deleted with its branch when the repository moved and it %s', async (_what, place) => {
    const root = makeRepo('a');
    const worktree = path.join(dir, place);
    git(root, 'worktree', 'add', '-q', '-b', 'task/one', worktree);
    const moved = path.join(dir, 'moved');
    fs.renameSync(root, moved);

    await removeWorktree(moved, 'task/one', true, worktree);

    expect(fs.existsSync(worktree)).toBe(false);
    expect(branches(moved)).toBe('main');
  });

  it.each([
    ['the project', () => path.join(dir, 'a', '.worktrees', 'task', 'one')],
    ['a folder outside the project', () => path.join(dir, 'elsewhere')],
    ['a folder in another repository', () => path.join(makeRepo('outer'), 'elsewhere')],
    [
      'a folder that is reached through a link',
      () => {
        fs.mkdirSync(path.join(dir, 'disk'));
        fs.symlinkSync(path.join(dir, 'disk'), path.join(dir, 'alias'));
        return path.join(dir, 'alias', 'group', 'elsewhere');
      },
    ],
  ])('loses its branch when it is gone from %s', async (_where, place) => {
    const root = makeRepo('a');
    const worktree = place();
    git(root, 'worktree', 'add', '-q', '-b', 'task/one', worktree);
    fs.rmSync(worktree, { recursive: true });

    await removeWorktree(root, 'task/one', true, worktree);

    expect(branches(root)).toBe('main');
  });

  it.each<[string, () => { project: string; worktree: string }]>([
    [
      'the project',
      () => {
        const project = makeRepo('a');
        return { project, worktree: addWorktree(project).worktree };
      },
    ],
    [
      'a project that is a folder of its repository',
      () => {
        const project = path.join(makeRepo('a'), 'packages/app');
        fs.mkdirSync(project, { recursive: true });
        return { project, worktree: addWorktree(project).worktree };
      },
    ],
    [
      'a project that is itself a worktree',
      () => {
        const project = path.join(makeRepo('a'), '.worktrees/project');
        git(path.join(dir, 'a'), 'worktree', 'add', '-q', '--detach', project);
        return { project, worktree: addWorktree(project).worktree };
      },
    ],
    [
      'a project that is reached through a link',
      () => {
        const root = makeRepo('a');
        addWorktree(root);
        const project = path.join(dir, 'alias');
        fs.symlinkSync(root, project);
        return { project, worktree: path.join(project, '.worktrees/task/one') };
      },
    ],
    [
      'a project that was linked again through a link',
      () => {
        const root = makeRepo('a');
        const project = path.join(dir, 'alias');
        fs.symlinkSync(root, project);
        return { project, worktree: addWorktree(root).worktree };
      },
    ],
    [
      'a project that keeps its worktrees on another disk',
      () => {
        const project = makeRepo('a');
        fs.mkdirSync(path.join(dir, 'disk'));
        fs.symlinkSync(path.join(dir, 'disk'), path.join(project, '.worktrees'));
        return { project, worktree: addWorktree(project).worktree };
      },
    ],
  ])('loses its branch when it is gone from %s and git forgot it', async (_where, arrange) => {
    const { project, worktree } = arrange();
    fs.rmSync(worktree, { recursive: true });
    git(project, 'worktree', 'prune');
    expect(branches(project)).toContain('task/one');

    await removeWorktree(project, 'task/one', true, worktree);

    expect(branches(project)).not.toContain('task/one');
  });

  describe('in a folder of the repository that was the project before', () => {
    function relinkedToRoot() {
      const root = makeRepo('a');
      const before = path.join(root, 'packages/app');
      fs.mkdirSync(before, { recursive: true });
      return { root, ...addWorktree(before) };
    }

    it('is deleted with its branch', async () => {
      const { root, worktree } = relinkedToRoot();

      await removeWorktree(root, 'task/one', true, worktree);

      expect(fs.existsSync(worktree)).toBe(false);
      expect(branches(root)).toBe('main');
    });

    it('loses its branch when it is gone', async () => {
      const { root, worktree } = relinkedToRoot();
      fs.rmSync(worktree, { recursive: true });

      await removeWorktree(root, 'task/one', true, worktree);

      expect(branches(root)).toBe('main');
    });

    // Nothing tells it from one of a repository that was in that folder and is gone.
    it('keeps its branch when it is gone and git forgot it', async () => {
      const { root, worktree } = relinkedToRoot();
      fs.rmSync(worktree, { recursive: true });
      git(root, 'worktree', 'prune');

      await expect(removeWorktree(root, 'task/one', true, worktree)).rejects.toThrow(
        'choose “Remove from app”',
      );
      expect(branches(root)).toBe('main\ntask/one');
    });
  });

  it('is deleted with its branch when it is outside the project and has no .git file', async () => {
    const root = makeRepo('a');
    const worktree = path.join(dir, 'elsewhere');
    git(root, 'worktree', 'add', '-q', '-b', 'task/one', worktree);
    fs.rmSync(path.join(worktree, '.git'));

    await removeWorktree(root, 'task/one', true, worktree);

    expect(fs.existsSync(worktree)).toBe(false);
    expect(branches(root)).toBe('main');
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

it('keeps the branch of the same name when it deletes a folder that is in no repository', async () => {
  const root = makeRepo('a');
  git(root, 'branch', 'task/one');
  const folder = path.join(dir, 'loose', 'one');
  fs.mkdirSync(folder, { recursive: true });

  await removeWorktree(root, 'task/one', true, folder);

  expect(fs.existsSync(folder)).toBe(false);
  expect(branches(root)).toBe('main\ntask/one');
});

/** Commits a file named after its text, and returns the commit. */
function commit(cwd: string, name: string): string {
  fs.writeFileSync(path.join(cwd, name), `${name}\n`);
  git(cwd, 'add', name);
  git(cwd, 'commit', '-q', '-m', `add ${name}`);
  return git(cwd, 'rev-parse', 'HEAD');
}

/** As `relinked`, with a commit on the task's branch of each repository. */
function relinkedWithWork() {
  const both = relinked();
  commit(both.worktree, 'work-of-a');
  git(both.b, 'checkout', '-q', 'task/one');
  commit(both.b, 'work-of-b');
  git(both.b, 'checkout', '-q', 'main');
  // An edit that a merge would have to set aside.
  fs.writeFileSync(path.join(both.b, 'edit.txt'), 'mine\n');
  return both;
}

/** All that a merge could change: the refs, where HEAD is, the files and the worktrees. */
const stateOf = (root: string) =>
  [
    ['for-each-ref'],
    ['symbolic-ref', 'HEAD'],
    ['status', '--porcelain', '--untracked-files=all'],
    ['worktree', 'list', '--porcelain'],
    ['stash', 'list'],
  ].map((args) => git(root, ...args));

describe('merging a task', () => {
  const merge = (root: string, worktree: string, squash = false, cleanup = false) =>
    mergeTask(root, 'task/one', squash, null, cleanup, 'main', worktree, undefined, true);

  it.each([
    ['a merge', false, false],
    ['a squash merge', true, false],
    ['a merge that cleans up', false, true],
  ])('refuses %s into another repository and changes neither', async (_what, squash, cleanup) => {
    const { a, b, worktree, notes } = relinkedWithWork();
    const before = [stateOf(a), stateOf(b), stateOf(worktree)];

    await expect(merge(b, worktree, squash, cleanup)).rejects.toThrow(
      'belongs to another repository',
    );

    expect([stateOf(a), stateOf(b), stateOf(worktree)]).toEqual(before);
    expect(fs.existsSync(path.join(b, 'work-of-b'))).toBe(false);
    expect(fs.readFileSync(notes, 'utf8')).toBe('mine\n');
  });

  it('refuses when the other repository has no such branch', async () => {
    const a = makeRepo('a');
    const b = makeRepo('b');
    const { worktree } = addWorktree(a);
    commit(worktree, 'work-of-a');

    await expect(merge(b, worktree)).rejects.toThrow('belongs to another repository');
  });

  it('refuses when the worktree in the other repository is gone', async () => {
    const { b, worktree } = relinkedWithWork();
    const before = stateOf(b);
    fs.rmSync(worktree, { recursive: true });

    await expect(merge(b, worktree)).rejects.toThrow('belongs to another repository');
    expect(stateOf(b)).toEqual(before);
  });

  it('says which repositories, and what to do', async () => {
    const { a, b, worktree } = relinkedWithWork();
    await expect(merge(b, worktree)).rejects.toThrow(
      `The task's worktree belongs to another repository (${a}) than its project (${b}), ` +
        "so nothing was merged. To merge the task, change the project's folder back in the " +
        'project settings first.',
    );
  });

  it('refuses when nothing is left of the other repository', async () => {
    const { a, b, worktree } = relinkedWithWork();
    const before = stateOf(b);
    fs.renameSync(a, path.join(dir, 'moved'));

    await expect(merge(b, worktree)).rejects.toThrow(
      `No repository was found for the task's worktree (${worktree}), and its project (${b}) ` +
        'does not list it as its own, so nothing was merged. To merge the task, change the ' +
        "project's folder back in the project settings first.",
    );
    expect(stateOf(b)).toEqual(before);
  });

  it('refuses when the other repository lay in the project and is gone', async () => {
    const { a, b, worktree } = relinkedFromInside();
    git(b, 'checkout', '-q', 'task/one');
    commit(b, 'work-of-b');
    git(b, 'checkout', '-q', 'main');
    fs.rmSync(a, { recursive: true });
    const before = stateOf(b);

    await expect(merge(b, worktree)).rejects.toThrow('so nothing was merged');
    expect(stateOf(b)).toEqual(before);
  });

  it.each([
    ['on another branch', ['-b', 'other'], "the worktree is on 'other'"],
    ['on no branch', ['--detach'], 'has a detached HEAD'],
  ])('refuses while its own worktree is %s', async (_where, checkout, reason) => {
    const root = makeRepo('a');
    const { worktree } = addWorktree(root);
    git(worktree, 'checkout', '-q', ...checkout);
    const before = stateOf(root);

    await expect(merge(root, worktree)).rejects.toThrow(reason);
    expect(stateOf(root)).toEqual(before);
  });

  it.each<[string, () => { root: string; worktree: string }]>([
    [
      'where the app puts it',
      () => {
        const root = makeRepo('a');
        return { root, worktree: addWorktree(root).worktree };
      },
    ],
    [
      'imported from outside the project',
      () => {
        const root = makeRepo('a');
        const worktree = path.join(dir, 'elsewhere');
        git(root, 'worktree', 'add', '-q', '-b', 'task/one', worktree);
        return { root, worktree };
      },
    ],
    [
      'reached through a link to the project',
      () => {
        const root = makeRepo('a');
        addWorktree(root);
        const alias = path.join(dir, 'alias');
        fs.symlinkSync(root, alias);
        return { root: alias, worktree: path.join(alias, '.worktrees/task/one') };
      },
    ],
    [
      'of a project that is itself a worktree',
      () => {
        const main = makeRepo('a');
        const root = path.join(dir, 'project');
        git(main, 'checkout', '-q', '-b', 'other');
        git(main, 'worktree', 'add', '-q', root, 'main');
        return { root, worktree: addWorktree(root).worktree };
      },
    ],
  ])('merges a worktree %s', async (_where, arrange) => {
    const { root, worktree } = arrange();
    const head = commit(worktree, 'work-of-a');

    await merge(root, worktree);

    expect(git(root, 'rev-parse', 'main')).toBe(head);
    expect(fs.existsSync(path.join(root, 'work-of-a'))).toBe(true);
  });

  it('merges a worktree that moved with its project, once it is linked again', async () => {
    const old = makeRepo('a');
    const { worktree } = addWorktree(old);
    const head = commit(worktree, 'work-of-a');
    const moved = path.join(dir, 'moved');
    fs.renameSync(old, moved);
    const [found] = await relocateWorktrees(moved, [{ path: worktree, docker: false }]);
    if (!found) throw new Error('the worktree was not found again');

    await merge(moved, found);

    expect(git(moved, 'rev-parse', 'main')).toBe(head);
  });

  it('says before the merge that the worktree is in another repository', async () => {
    const { a, b, worktree } = relinkedWithWork();

    const status = await checkMergeStatus(worktree, 'main', b);
    expect(status.target_uncommitted).toEqual({
      path: a,
      files: [],
      overlap: [],
      blocked: 'repository',
    });
    expect((await checkMergeStatus(worktree, 'main', a)).target_uncommitted?.blocked).toBe(
      undefined,
    );
  });

  it.each([
    ['the project', () => path.join(dir, 'a', '.worktrees', 'task', 'one')],
    ['a folder outside the project', () => path.join(dir, 'elsewhere')],
  ])('merges the branch of its own worktree that is gone from %s', async (_where, place) => {
    const root = makeRepo('a');
    const worktree = place();
    git(root, 'worktree', 'add', '-q', '-b', 'task/one', worktree);
    const head = commit(worktree, 'work-of-a');
    fs.rmSync(worktree, { recursive: true });

    await merge(root, worktree);

    expect(git(root, 'rev-parse', 'main')).toBe(head);
  });

  it('merges its own worktree that is gone from a folder in another repository', async () => {
    const root = makeRepo('a');
    const worktree = path.join(makeRepo('outer'), 'elsewhere');
    git(root, 'worktree', 'add', '-q', '-b', 'task/one', worktree);
    const head = commit(worktree, 'work-of-a');
    fs.rmSync(worktree, { recursive: true });

    await merge(root, worktree);

    expect(git(root, 'rev-parse', 'main')).toBe(head);
  });

  it("refuses to land in a parent's worktree of another repository", async () => {
    const { a, b, worktree } = relinkedWithWork();
    const parent = path.join(dir, 'parent');
    git(a, 'branch', 'task/parent');
    git(b, 'worktree', 'add', '-q', '-b', 'task/parent', parent);
    const before = [stateOf(a), stateOf(b), stateOf(parent)];

    const landing = mergeTask(
      a,
      'task/one',
      false,
      null,
      false,
      'task/parent',
      worktree,
      parent,
      true,
    );
    await expect(landing).rejects.toThrow(
      `The merge would land in ${parent}, which belongs to another repository (${b}) than the ` +
        `project (${a}), so nothing was merged.`,
    );
    expect([stateOf(a), stateOf(b), stateOf(parent)]).toEqual(before);
    expect(fs.existsSync(path.join(parent, 'work-of-b'))).toBe(false);
  });
});

describe('pushing a task', () => {
  /** The bare repository that a project pushes to. */
  function addOrigin(root: string): string {
    const origin = `${root}-origin.git`;
    git(dir, 'init', '-q', '--bare', origin);
    git(root, 'remote', 'add', 'origin', origin);
    return origin;
  }

  async function push(projectRoot: string, worktreePath: string): Promise<void> {
    registerGitHandlers(vi.fn(), {} as Parameters<typeof registerGitHandlers>[1]);
    const onOutput = { __CHANNEL_ID__: 'push' };
    const args = { projectRoot, worktreePath, branchName: 'task/one', onOutput };
    await handlers.get(IPC.PushTask)?.(undefined, args);
  }

  it('refuses to publish the branch of another repository', async () => {
    const { a, b, worktree } = relinkedWithWork();
    const origins = [addOrigin(a), addOrigin(b)];
    const before = [stateOf(a), stateOf(b)];

    await expect(push(b, worktree)).rejects.toThrow(
      `The task's worktree belongs to another repository (${a}) than its project (${b}), ` +
        "so nothing was pushed. To push the task, change the project's folder back in the " +
        'project settings first.',
    );

    expect(origins.map(branches)).toEqual(['', '']);
    expect([stateOf(a), stateOf(b)]).toEqual(before);
  });

  it('says the same when the other repository has no such branch', async () => {
    const { worktree } = addWorktree(makeRepo('a'));
    const b = makeRepo('b');
    addOrigin(b);

    await expect(push(b, worktree)).rejects.toThrow('so nothing was pushed');
  });

  it('refuses when the other repository lay in the project and is gone', async () => {
    const { a, b, worktree } = relinkedFromInside();
    const origin = addOrigin(b);
    fs.rmSync(a, { recursive: true });

    await expect(push(b, worktree)).rejects.toThrow('so nothing was pushed');
    expect(branches(origin)).toBe('');
  });

  // The import dialog offers the main checkout then, and git does not list that as a worktree.
  it('pushes the main checkout from a project that is itself a worktree', async () => {
    const root = makeRepo('a');
    const origin = addOrigin(root);
    git(root, 'checkout', '-q', '-b', 'task/one');
    const project = path.join(dir, 'project');
    git(root, 'worktree', 'add', '-q', project, 'main');
    const head = commit(root, 'work-of-a');

    await push(project, root);

    expect(git(origin, 'rev-parse', 'task/one')).toBe(head);
  });

  // A task without a worktree sends the folder of its project.
  it('pushes from a project that is a folder of its repository', async () => {
    const root = makeRepo('a');
    const origin = addOrigin(root);
    git(root, 'checkout', '-q', '-b', 'task/one');
    const project = path.join(root, 'packages/app');
    fs.mkdirSync(project, { recursive: true });

    await push(project, project);

    expect(git(origin, 'rev-parse', 'task/one')).toBe(git(root, 'rev-parse', 'HEAD'));
  });

  it.each([
    ['where the app puts it', () => path.join(dir, 'a', '.worktrees', 'task', 'one')],
    ['imported from outside the project', () => path.join(dir, 'elsewhere')],
  ])('pushes a worktree %s', async (_where, place) => {
    const root = makeRepo('a');
    const origin = addOrigin(root);
    const worktree = place();
    git(root, 'worktree', 'add', '-q', '-b', 'task/one', worktree);
    const head = commit(worktree, 'work-of-a');

    await push(root, worktree);

    expect(git(origin, 'rev-parse', 'task/one')).toBe(head);
  });
});

it.each([
  ['rebases', rebaseTask],
  ['merges the base into', mergeBaseIntoTask],
])(
  '%s a task in the repository of its worktree, and leaves the project alone',
  async (_, update) => {
    const { a, b, worktree, notes } = relinkedWithWork();
    const base = commit(a, 'base-of-a');
    commit(b, 'base-of-b');
    const before = stateOf(b);

    await update(worktree, 'main');

    expect(git(worktree, 'merge-base', 'HEAD', 'main')).toBe(base);
    expect(fs.existsSync(path.join(worktree, 'base-of-a'))).toBe(true);
    expect(fs.existsSync(path.join(worktree, 'base-of-b'))).toBe(false);
    expect(fs.readFileSync(notes, 'utf8')).toBe('mine\n');
    expect(stateOf(b)).toEqual(before);
  },
);

describe("reading a task's changes from its branch, without its worktree", () => {
  function read(channel: IPC, projectRoot: string, worktreePath: string) {
    registerGitHandlers(vi.fn(), {} as Parameters<typeof registerGitHandlers>[1]);
    const args = { projectRoot, worktreePath, branchName: 'task/one', baseBranch: 'main' };
    return handlers.get(channel)?.(undefined, { ...args, filePath: 'work-of-a' });
  }

  it.each([
    IPC.GetChangedFilesFromBranch,
    IPC.GetAllFileDiffsFromBranch,
    IPC.GetFileDiffFromBranch,
  ])('never shows the branch of another repository (%s)', async (channel) => {
    const { a, b, worktree } = relinkedWithWork();
    fs.rmSync(worktree, { recursive: true });

    await expect(read(channel, b, worktree)).rejects.toThrow('belongs to another repository');
    expect(JSON.stringify(await read(channel, a, worktree))).toContain('work-of-a');

    fs.renameSync(a, path.join(dir, 'moved'));
    await expect(read(channel, b, worktree)).rejects.toThrow('does not list it as its own');
  });

  it('never shows the branch of the project for a repository that lay in it', async () => {
    const { a, b, worktree } = relinkedFromInside();
    fs.rmSync(a, { recursive: true });

    await expect(read(IPC.GetChangedFilesFromBranch, b, worktree)).rejects.toThrow(
      'so its changes cannot be read there',
    );
  });
});

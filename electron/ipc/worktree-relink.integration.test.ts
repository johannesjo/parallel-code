// Integration tests against real git: a project folder the user moved, renamed or copied,
// and where its task worktrees are afterwards.
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { breakGitFile, tempFolder, withGitPaths } from './merge-test-helpers.js';
import { loadSandboxedWorktrees, sandboxedWorktreeOf } from './sandboxed-worktrees.js';
import { relocateWorktrees } from './worktree-relink.js';

/**
 * While on, `git worktree repair` does what it did before Git 2.48 where it cannot write the
 * `.git` file of the first worktree: it lists those it was given at their new places, and stops.
 */
const stopsAfterListing = vi.hoisted(() => ({ on: false }));

vi.mock('./git-exec.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./git-exec.js')>();
  const exec = ((cmd: string, args: string[], opts: { cwd: string }) => {
    if (!stopsAfterListing.on || args[1] !== 'repair')
      return (real.exec as unknown as (...a: unknown[]) => unknown)(cmd, args, opts);
    for (const place of args.slice(2)) {
      const gitDir = path.join(opts.cwd, '.git/worktrees', path.basename(place));
      fs.writeFileSync(path.join(gitDir, 'gitdir'), `${place}/.git\n`);
    }
    return Promise.reject(new Error("fatal: could not open '.git' for writing"));
  }) as unknown as typeof real.exec;
  return { ...real, exec };
});

let base: string;
let dir: string;

beforeAll(() => {
  base = tempFolder('relink-it-');
});

afterAll(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(base, 'case-'));
  loadSandboxedWorktrees(path.join(dir, 'journal.json'), null);
  stopsAfterListing.on = false;
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
}

/** A repository with one commit and a worktree for each branch, where the app puts them. */
function makeRepo(name: string, branches: string[]): string {
  const root = path.join(dir, name);
  fs.mkdirSync(root);
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.email', 'test@test.local');
  git(root, 'config', 'user.name', 'Test');
  git(root, 'config', 'commit.gpgsign', 'false');
  git(root, 'commit', '-q', '--allow-empty', '-m', 'initial');
  for (const branch of branches)
    git(root, 'worktree', 'add', '-q', '-b', branch, `.worktrees/${branch}`);
  return root;
}

const host = (p: string) => ({ path: p, docker: false });

describe('relocateWorktrees', () => {
  it('finds the worktrees that moved with the project and makes git work in them', async () => {
    const old = makeRepo('old', ['task/one', 'task/two']);
    const moved = path.join(dir, 'moved');
    fs.renameSync(old, moved);

    const found = await relocateWorktrees(moved, [
      host(`${old}/.worktrees/task/one`),
      host(`${old}/.worktrees/task/two`),
    ]);

    expect(found).toEqual([`${moved}/.worktrees/task/one`, `${moved}/.worktrees/task/two`]);
    expect(git(`${moved}/.worktrees/task/one`, 'branch', '--show-current')).toBe('task/one');
    expect(git(`${moved}/.worktrees/task/two`, 'status', '--porcelain')).toBe('');
    const listed = git(moved, 'worktree', 'list', '--porcelain');
    expect(listed).toContain(`worktree ${withGitPaths(moved)}/.worktrees/task/one\n`);
    expect(listed).not.toContain(withGitPaths(old));
  });

  it('points the links to shared files at the new folder, and no others', async () => {
    const old = makeRepo('old', ['task/one']);
    const moved = path.join(dir, 'moved');
    const elsewhere = path.join(dir, 'elsewhere');
    for (const name of ['.env', 'gone']) fs.writeFileSync(path.join(old, name), `from ${name}`);
    fs.writeFileSync(elsewhere, 'from elsewhere');
    const inTask = (name: string) => path.join(moved, '.worktrees/task/one', name);
    // As createWorktree links them, but for the last one, which someone made by hand.
    for (const name of ['.env', 'gone'])
      fs.symlinkSync(path.join(old, name), path.join(old, '.worktrees/task/one', name));
    fs.symlinkSync(elsewhere, path.join(old, '.worktrees/task/one/own'));
    fs.rmSync(path.join(old, 'gone'));
    fs.renameSync(old, moved);

    await relocateWorktrees(moved, [host(`${old}/.worktrees/task/one`)]);

    expect(fs.readFileSync(inTask('.env'), 'utf8')).toBe('from .env');
    expect(fs.readlinkSync(inTask('.env'))).toBe(path.join(moved, '.env'));
    expect(fs.readlinkSync(inTask('gone'))).toBe(path.join(old, 'gone'));
    expect(fs.readlinkSync(inTask('own'))).toBe(elsewhere);
  });

  it('keeps a worktree outside the project where it is and reconnects it', async () => {
    const old = makeRepo('old', []);
    const outside = path.join(dir, 'outside');
    git(old, 'worktree', 'add', '-q', '-b', 'side', outside);
    const moved = path.join(dir, 'moved');
    fs.renameSync(old, moved);
    expect(() => git(outside, 'status')).toThrow();

    expect(await relocateWorktrees(moved, [host(outside)])).toEqual([outside]);
    expect(git(outside, 'branch', '--show-current')).toBe('side');
  });

  it('takes nothing over from a project that is still in its old place', async () => {
    const original = makeRepo('original', ['task/one']);
    const copy = path.join(dir, 'copy');
    fs.cpSync(original, copy, { recursive: true });

    expect(await relocateWorktrees(copy, [host(`${original}/.worktrees/task/one`)])).toEqual([
      null,
    ]);
    // Both still lead to the repository they led to before.
    for (const root of [original, copy])
      expect(git(`${root}/.worktrees/task/one`, 'rev-parse', '--git-common-dir')).toBe(
        withGitPaths(path.join(original, '.git')),
      );
  });

  it('leaves the worktrees of the original alone when only the copy has one of them', async () => {
    const original = makeRepo('original', ['task/one', 'task/two']);
    const copy = path.join(dir, 'copy');
    fs.cpSync(original, copy, { recursive: true });
    // Its git dir goes too, so the one in the copy leads nowhere.
    git(original, 'worktree', 'remove', '.worktrees/task/one');

    expect(
      await relocateWorktrees(copy, [
        host(`${original}/.worktrees/task/one`),
        host(`${original}/.worktrees/task/two`),
      ]),
    ).toEqual([null, null]);
    expect(git(`${original}/.worktrees/task/two`, 'rev-parse', '--git-common-dir')).toBe(
      withGitPaths(path.join(original, '.git')),
    );
  });

  it('does not give the place of a live worktree in a wrong project to a task', async () => {
    const old = makeRepo('old', []);
    const outside = path.join(dir, 'outside/same-name');
    git(old, 'worktree', 'add', '-q', '-b', 'side', outside);
    fs.renameSync(old, path.join(dir, 'moved'));
    // Git names the git dir of a worktree after its folder, so both are `same-name`.
    const wrong = makeRepo('wrong', ['task/same-name']);

    expect(await relocateWorktrees(wrong, [host(outside)])).toEqual([null]);
    expect(git(wrong, 'worktree', 'list', '--porcelain')).toContain(
      `worktree ${withGitPaths(wrong)}/.worktrees/task/same-name\n`,
    );
    expect(() => git(outside, 'status')).toThrow();
  });

  it.each([
    ['names no git dir', breakGitFile],
    ['cannot be written', (file: string) => fs.chmodSync(file, 0o444)],
    [
      'is a link',
      (file: string) => {
        fs.renameSync(file, `${file}-real`);
        fs.symlinkSync(`${file}-real`, file);
      },
    ],
  ])('finds the rest when the .git file of one worktree %s', async (_, damage) => {
    const old = makeRepo('old', ['task/one', 'task/two']);
    const moved = path.join(dir, 'moved');
    fs.renameSync(old, moved);
    damage(path.join(moved, '.worktrees/task/one/.git'));

    expect(
      await relocateWorktrees(moved, [
        host(`${old}/.worktrees/task/one`),
        host(`${old}/.worktrees/task/two`),
      ]),
    ).toEqual([null, `${moved}/.worktrees/task/two`]);
  });

  it('connects the worktrees that a Git before 2.48 lists but stops before', async () => {
    const old = makeRepo('old', ['task/one', 'task/two']);
    const moved = path.join(dir, 'moved');
    fs.renameSync(old, moved);
    stopsAfterListing.on = true;

    const found = await relocateWorktrees(moved, [
      host(`${old}/.worktrees/task/one`),
      host(`${old}/.worktrees/task/two`),
    ]);

    expect(found).toEqual([`${moved}/.worktrees/task/one`, `${moved}/.worktrees/task/two`]);
    for (const task of ['task/one', 'task/two'])
      expect(git(`${moved}/.worktrees/${task}`, 'branch', '--show-current')).toBe(task);
    // Git itself has nothing left to correct.
    expect(git(moved, 'worktree', 'repair')).toBe('');
  });

  it('writes no `.git` file through a link, which can lead out of the worktree', async () => {
    const old = makeRepo('old', ['task/one']);
    const moved = path.join(dir, 'moved');
    fs.renameSync(old, moved);
    const gitFile = path.join(moved, '.worktrees/task/one/.git');
    const elsewhere = path.join(dir, 'elsewhere');
    fs.renameSync(gitFile, elsewhere);
    fs.symlinkSync(elsewhere, gitFile);
    const before = fs.readFileSync(elsewhere, 'utf8');
    stopsAfterListing.on = true;

    expect(await relocateWorktrees(moved, [host(`${old}/.worktrees/task/one`)])).toEqual([null]);
    expect(fs.readFileSync(elsewhere, 'utf8')).toBe(before);
  });

  it('refuses a folder of the same name that is no worktree', async () => {
    const other = makeRepo('other', []);
    fs.mkdirSync(path.join(other, '.worktrees/task/one'), { recursive: true });

    expect(await relocateWorktrees(other, [host(`${dir}/gone/.worktrees/task/one`)])).toEqual([
      null,
    ]);
  });

  it('finds the rest when one worktree is gone', async () => {
    const old = makeRepo('old', ['task/one', 'task/two']);
    const moved = path.join(dir, 'moved');
    fs.renameSync(old, moved);
    fs.rmSync(path.join(moved, '.worktrees/task/one'), { recursive: true });

    expect(
      await relocateWorktrees(moved, [
        host(`${old}/.worktrees/task/one`),
        host(`${old}/.worktrees/task/two`),
      ]),
    ).toEqual([null, `${moved}/.worktrees/task/two`]);
    expect(git(`${moved}/.worktrees/task/two`, 'branch', '--show-current')).toBe('task/two');
  });

  it('writes nothing into a folder that is left in the old place', async () => {
    const old = makeRepo('old', ['task/one', 'task/two']);
    const moved = path.join(dir, 'moved');
    fs.renameSync(old, moved);
    const places = ['one', 'two'].map((name) => `${old}/.worktrees/task/${name}`);
    for (const place of places) fs.mkdirSync(place, { recursive: true });

    await relocateWorktrees(moved, places.map(host));

    expect(places.flatMap((place) => fs.readdirSync(place))).toEqual([]);
  });

  it('guards git in the new place of a worktree a container could write', async () => {
    const old = makeRepo('old', ['task/one', 'task/two']);
    const moved = path.join(dir, 'moved');
    fs.renameSync(old, moved);

    await relocateWorktrees(moved, [
      { path: `${old}/.worktrees/task/one`, docker: true },
      host(`${old}/.worktrees/task/two`),
    ]);

    const one = `${moved}/.worktrees/task/one`;
    expect(sandboxedWorktreeOf(one)).toBe(path.resolve(one));
    expect(sandboxedWorktreeOf(`${moved}/.worktrees/task/two`)).toBeNull();
  });
});

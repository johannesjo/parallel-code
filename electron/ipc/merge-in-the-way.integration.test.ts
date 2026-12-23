// Integration test against real git: something else takes the place of a file or a folder that git
// has to write, before a merge or while it runs. Whatever becomes of the merge, that must not go.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { archive, electronPath, printedInElectron } from './electron-test-helpers.js';
import { mergeBaseIntoTask, mergeTask, rebaseTask } from './git.js';
import { git, read, tempFolder, withGitPaths } from './merge-test-helpers.js';

// Each case runs git dozens of times, on machines that may be busy.
vi.setConfig({ testTimeout: 60_000 });

const BRANCH = 'task/a';

interface Repo {
  root: string;
  worktree: string;
}

type Files = Record<string, string | Buffer>;

let base: string;
beforeAll(() => {
  base = tempFolder('merge-in-the-way-it-');
});
afterAll(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

function put(dir: string, files: Files): void {
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
}

function commit(dir: string, files: Files): void {
  put(dir, files);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', Object.keys(files).join(', '));
}

/** A repository with `files`, and a task there that has `work`, on a base that has got `news`. */
function createRepo(files: Files, work: Files, news: Files): Repo {
  const root = fs.mkdtempSync(path.join(base, 'repo-'));
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.email', 'test@test.local');
  git(root, 'config', 'user.name', 'Test');
  git(root, 'config', 'commit.gpgsign', 'false');
  git(root, 'config', 'core.autocrlf', 'false');
  fs.appendFileSync(path.join(root, '.git', 'info', 'exclude'), '/.worktrees/\n');
  commit(root, { 'notes.txt': 'notes\n', ...files });
  const worktree = path.join(root, '.worktrees', 'task', 'a');
  git(root, 'worktree', 'add', '-q', '-b', BRANCH, worktree);
  commit(worktree, work);
  commit(root, news);
  return { root, worktree };
}

const squash = ({ root, worktree }: Repo) =>
  mergeTask(root, BRANCH, true, 'Squash', false, 'main', worktree, undefined, true);
const mergeBase = ({ worktree }: Repo) => mergeBaseIntoTask(worktree, 'main');
const rebase = ({ worktree }: Repo) => rebaseTask(worktree, 'main');

/** Has git refuse to go on, after `lines` of shell in the checkout it is at. */
function refuse({ root }: Repo, hook: string, lines: readonly string[] = []): void {
  const file = path.join(root, '.git', 'hooks', hook);
  fs.writeFileSync(file, ['#!/bin/sh', ...lines, 'exit 1', ''].join('\n'), { mode: 0o755 });
}

/** The contents of a file in a checkout, or else in the stash that a message names. */
function kept(dir: string, file: string, message: string): string | undefined {
  const there = read(path.join(dir, file));
  if (there !== undefined) return there;
  const [, name] = /are saved in the stash “([^”]+)”/.exec(message) ?? [];
  const stashes = git(dir, 'stash', 'list', '--format=%H %gs').split('\n');
  const stash = stashes.find((line) => name && line.endsWith(name))?.split(' ')[0];
  return stash && `${git(dir, 'show', `${stash}:${file}`)}\n`;
}

describe.concurrent('while git waits for a hook', () => {
  const files = { 'docs/a.txt': 'a\n', 'docs/b.txt': 'b\n', 'one.txt': 'one\n' };
  /** What one side brings, the hook then has something else in place of. */
  const changes = {
    ...{ 'docs/a.txt': 'changed\n', 'one.txt': 'changed\n' },
    ...{ 'added.txt': 'added\n', 'pages/new.txt': 'new\n' },
  };
  const others = { 'other.txt': 'other\n' };
  const WORK = ['docs', 'one.txt/inside.txt', 'added.txt/inside.txt', 'pages'];
  const REPLACE = WORK.flatMap((file) => {
    const [place, inside] = file.split('/');
    return [`rm -rf ${place}`, inside ? `mkdir ${place}` : ':', `echo "my ${file}" > ${file}`];
  });

  it.each<[string, string, Files, Files, keyof Repo, (repo: Repo) => Promise<unknown>]>([
    ['squashing', 'commit-msg', changes, others, 'root', squash],
    ['merging the base in', 'pre-merge-commit', others, changes, 'worktree', mergeBase],
    ['rebasing, on the base', 'post-checkout', others, changes, 'worktree', rebase],
    ['rebasing, at a commit', 'prepare-commit-msg', changes, others, 'worktree', rebase],
  ])('%s', async (_when, hook, work, news, where, start) => {
    const repo = createRepo(files, work, news);
    const dir = repo[where];
    put(dir, { 'notes.txt': 'my notes\n' });
    const state = () => [
      git(dir, 'rev-parse', '--symbolic-full-name', 'HEAD'),
      git(dir, 'rev-parse', 'HEAD'),
      // Git leaves a copy of a file beside a folder that it could not put there.
      git(dir, 'status', '--porcelain', '-uall', '--', '.', ':!*~Updated upstream'),
    ];
    const before = state();
    refuse(repo, hook, REPLACE);
    const { message } = (await start(repo).catch((err: unknown) => err)) as Error;
    for (const file of WORK) expect(kept(dir, file, message), message).toBe(`my ${file}\n`);
    expect(state()).toEqual(before);
    expect(read(path.join(dir, 'notes.txt'))).toBe('my notes\n');
  });
});

describe.concurrent('before a merge or an update, for a new file that is staged', () => {
  const work = { 'README.md': 'from the task\n' };
  const news = { 'other.txt': 'other\n' };

  it.each<[string, string, string, keyof Repo, (repo: Repo) => Promise<unknown>]>([
    ['a folder', 'plan', 'plan/work.txt', 'root', squash],
    ['a folder', 'plan', 'plan/work.txt', 'worktree', rebase],
    ['a folder', 'plan', 'plan/work.txt', 'worktree', mergeBase],
    ['a file in place of its folder', 'plan/a.txt', 'plan', 'root', squash],
    ['a file in place of its folder', 'plan/a.txt', 'plan', 'worktree', rebase],
    // Git would delete it as it puts the staged file back.
    ['an ignored file in a folder', 'plan', 'plan/work.log', 'root', squash],
    ['an ignored file in a folder', 'plan', 'plan/work.log', 'worktree', rebase],
  ])('refuses %s (%s, then %s) in the %s', async (_what, first, then, where, start) => {
    const repo = createRepo({}, work, news);
    const dir = repo[where];
    fs.appendFileSync(path.join(repo.root, '.git', 'info', 'exclude'), '*.log\n');
    put(dir, { [first]: 'staged\n', 'notes.txt': 'my notes\n' });
    git(dir, 'add', first);
    fs.rmSync(path.join(dir, 'plan'), { recursive: true });
    put(dir, { [then]: 'work\n' });
    const state = () => git(dir, 'status', '--porcelain', '-uall', '--ignored');
    const before = state();
    const { message } = (await start(repo).catch((err: unknown) => err)) as Error;
    expect(withGitPaths(message)).toBe(
      `Stage or move plan in ${withGitPaths(dir)} first: something else is staged in its place, ` +
        'and Git cannot set your changes aside and put them back like that.',
    );
    expect(state()).toBe(before);
    expect(read(path.join(dir, then))).toBe('work\n');
    expect(git(dir, 'stash', 'list')).toBe('');
  });

  it('merges a task that has such a file', async () => {
    const repo = createRepo({}, work, news);
    const { root, worktree } = repo;
    put(worktree, { plan: 'staged\n' });
    git(worktree, 'add', 'plan');
    fs.rmSync(path.join(worktree, 'plan'));
    put(worktree, { 'plan/work.txt': 'work\n' });
    const status = git(worktree, 'status', '--porcelain', '-uall');
    await mergeTask(root, BRANCH, false, null, false, 'main', worktree, undefined, true);
    expect(git(root, 'show', 'main:README.md')).toBe('from the task');
    expect(git(worktree, 'status', '--porcelain', '-uall')).toBe(status);
    expect(read(path.join(worktree, 'plan/work.txt'))).toBe('work\n');
  });
});

describe('in Electron, whose own fs takes an archive for a folder', () => {
  const electron = electronPath();

  it.skipIf(!electron)('takes archives out again with the rest of a merge', () => {
    const work = { 'app.asar': archive('2+2;'), 'new.asar': archive('3+3;') };
    const repo = createRepo({ 'app.asar': archive() }, work, { 'other.txt': 'other\n' });
    const { root, worktree } = repo;
    refuse(repo, 'commit-msg');
    const [project, folder] = [root, worktree].map((dir) => JSON.stringify(dir));
    const code = `import { mergeTask } from './git.js';
      mergeTask(${project}, '${BRANCH}', true, 'Squash', false, 'main', ${folder}, undefined, true)
        .catch((err) => console.log(process.versions.electron ? 'in Electron:' : 'elsewhere:', err.message));`;
    const said = printedInElectron(electron ?? '', code, path.join(root, '.git'));
    expect(said).toMatch(/^in Electron: Commit failed: [^“]*$/);
    expect(git(root, 'status', '--porcelain')).toBe('');
    expect(fs.readFileSync(path.join(root, 'app.asar'))).toEqual(archive());
    expect(fs.existsSync(path.join(root, 'new.asar'))).toBe(false);
  });
});

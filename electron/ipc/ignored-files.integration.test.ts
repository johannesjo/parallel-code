// Integration test against real git, which overwrites files that it ignores without a word. The app
// names them before it merges a task, updates its branch, resets the base or switches to another
// branch; see ignored-files.ts.
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import {
  checkMergeStatus,
  checkoutBranch,
  mergeBaseIntoTask,
  mergeTask,
  rebaseTask,
  resetBaseToUpstream,
} from './git.js';
import { injectSubTaskPreamble, SUB_TASK_MODE_PREAMBLE } from '../mcp/preamble.js';
import { CLAUDE_SETTINGS_PLACEHOLDER } from './git-worktree.js';
import { recoverMerges } from './merge-checkout.js';
import { newMerge, settleMerge } from './merge-journal.js';
import { git, read, tempFolder, withGitPaths } from './merge-test-helpers.js';
import { keepAlike, noteProgress } from './merge-undo.js';
import {
  forgetSandboxedWorktree,
  loadSandboxedWorktrees,
  markSandboxedCheckout,
} from './sandboxed-worktrees.js';

vi.setConfig({ testTimeout: 60_000 });

const BRANCH = 'task/a';
/** What the repository has git ignore, whoever commits such a file all the same. */
const RULES = ['/.worktrees/', '/docs/plan.md', '/data', '/vendor/', '/shared', '*.o', '*.local'];

interface Repo {
  root: string;
  worktree: string;
}

type Files = Record<string, string>;

let base: string;
beforeAll(() => {
  base = tempFolder('ignored-files-it-');
  loadSandboxedWorktrees(path.join(base, 'sandboxed-worktrees.json'), null);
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

/** Commits files, ignored or not, and with no `content` that they are gone. */
function commit(dir: string, files: Changes): void {
  for (const [name, content] of Object.entries(files)) {
    if (content === null) git(dir, 'rm', '-q', '-r', name);
    else {
      put(dir, { [name]: content });
      git(dir, 'add', '-f', '--', `./${name}`);
    }
  }
  git(dir, 'commit', '-qm', Object.keys(files).join(', '));
}

function configure(root: string): void {
  git(root, 'config', 'user.email', 'test@test.local');
  git(root, 'config', 'user.name', 'Test');
  git(root, 'config', 'commit.gpgsign', 'false');
  git(root, 'config', 'core.autocrlf', 'false');
  const rules = path.resolve(root, git(root, 'rev-parse', '--git-path', 'info/exclude'));
  fs.appendFileSync(rules, `${RULES.join('\n')}\n`);
}

function createRoot(files: Files = {}): string {
  const root = fs.mkdtempSync(path.join(base, 'repo-'));
  git(root, 'init', '-q', '-b', 'main');
  configure(root);
  commit(root, { 'notes.txt': 'notes\n', ...files });
  return root;
}

type Changes = Record<string, string | null>;

/** Adds a task that begins at `start` to a repository. */
function addTask(root: string, work: Changes, start = 'main'): Repo {
  const worktree = path.join(root, '.worktrees', 'task', 'a');
  git(root, 'worktree', 'add', '-q', '-b', BRANCH, worktree, start);
  commit(worktree, work);
  return { root, worktree };
}

/** A repository, and a task there that has `work`, on a base that has got `news`, if any. */
function createRepo(work: Changes, news?: Changes, files?: Files): Repo {
  const repo = addTask(createRoot(files), work);
  if (news) commit(repo.root, news);
  return repo;
}

/** Takes a file out of git, but leaves it in the checkout. */
function untrack(dir: string, file: string): void {
  git(dir, 'rm', '-q', '--cached', file);
  git(dir, 'commit', '-qm', `no more ${file}`);
}

const land = ({ root, worktree }: Repo, squash: boolean) =>
  mergeTask(root, BRANCH, squash, 'Squash', false, 'main', worktree, undefined, true);
const merge = (repo: Repo) => land(repo, false);
const squash = (repo: Repo) => land(repo, true);
const rebase = ({ worktree }: Repo) => rebaseTask(worktree, 'main');
const mergeBase = ({ worktree }: Repo) => mergeBaseIntoTask(worktree, 'main');

/** All that is in a checkout but for other worktrees, ignored or not, and what git has of it. */
function stateOf(dir: string) {
  const files: Record<string, string> = {};
  const list = (folder: string) => {
    for (const entry of fs.readdirSync(path.join(dir, folder), { withFileTypes: true })) {
      const name = path.posix.join(folder, entry.name);
      if (name === '.git' || name === '.worktrees') continue;
      const at = path.join(dir, name);
      if (entry.isDirectory()) list(name);
      else files[name] = entry.isSymbolicLink() ? fs.readlinkSync(at) : fs.readFileSync(at, 'utf8');
    }
  };
  list('');
  const branch = git(dir, 'rev-parse', '--symbolic-full-name', 'HEAD');
  const refs = git(dir, 'for-each-ref', '--format=%(refname) %(objectname)');
  return {
    files,
    branch,
    refs,
    index: git(dir, 'ls-files', '-s'),
    stash: git(dir, 'stash', 'list'),
  };
}

const writeHook = ({ root }: Repo, name: string, ...lines: string[]) =>
  fs.writeFileSync(path.join(root, '.git', 'hooks', name), ['#!/bin/sh', ...lines, ''].join('\n'), {
    mode: 0o755,
  });

const refusal = (what: string, dir: string, files: string) =>
  `This ${what} would overwrite files in ${withGitPaths(dir)} that Git ` +
  `${what === 'update' ? 'does not track' : 'ignores'}: ${files}. ` +
  'Git has no copy of them. Move them elsewhere first.';

/** What the app says when it refuses something. */
const saidBy = (running: Promise<unknown>) =>
  running.then(
    () => 'it was done',
    (err: unknown) => withGitPaths((err as Error).message),
  );

/** Checks that something is refused with these words, and that nothing has changed. */
async function expectRefused(repo: Repo, act: (repo: Repo) => Promise<unknown>, words: string) {
  const state = () => [stateOf(repo.root), stateOf(repo.worktree)];
  const before = state();
  const outcome = await saidBy(act(repo));
  expect(state()).toEqual(before);
  expect(outcome).toBe(words);
}

// As in other tests, Windows is left out where git is run as for a Docker task.
const itOnPosix = it.skipIf(process.platform === 'win32');

const PLAN = 'docs/plan.md';
const other = { 'other.txt': 'other\n' };
const submodule = ['-c', 'protocol.file.allow=always', 'submodule'];

describe.concurrent('a file that git ignores and the other side has committed', () => {
  it.each<[string, (repo: Repo) => Promise<unknown>, string, keyof Repo, Files, Files?]>([
    ['a merge', merge, 'merge', 'root', { [PLAN]: 'theirs\n' }],
    ['a merge behind the base', merge, 'merge', 'root', { [PLAN]: 'theirs\n' }, other],
    ['a squash', squash, 'merge', 'root', { [PLAN]: 'theirs\n' }],
    ['a squash behind the base', squash, 'merge', 'root', { [PLAN]: 'theirs\n' }, other],
    ['a rebase', rebase, 'update', 'worktree', other, { [PLAN]: 'theirs\n' }],
    ['a merge of the base', mergeBase, 'update', 'worktree', other, { [PLAN]: 'theirs\n' }],
  ])('stops %s', async (_when, act, what, where, work, news) => {
    const repo = createRepo(work, news);
    const dir = repo[where];
    put(dir, { [PLAN]: 'mine\n' });
    expect(git(dir, 'status', '--porcelain')).toBe('');
    await expectRefused(repo, act, refusal(what, dir, PLAN));

    fs.renameSync(path.join(dir, PLAN), path.join(dir, 'docs', 'plan.local'));
    await act(repo);
    expect(read(path.join(dir, PLAN))).toBe('theirs\n');
    expect(read(path.join(dir, 'docs', 'plan.local'))).toBe('mine\n');
  });

  it('stops a merge that takes the rule out', async () => {
    const repo = createRepo(other, undefined, { '.gitignore': '/secret.txt\n' });
    commit(repo.worktree, { '.gitignore': '\n', 'secret.txt': 'theirs\n' });
    put(repo.root, { 'secret.txt': 'mine\n' });
    await expectRefused(repo, merge, refusal('merge', repo.root, 'secret.txt'));
  });

  it.each([merge, squash])('stops a merge that would conflict', async (act) => {
    const repo = createRepo({ 'notes.txt': 'a\n', [PLAN]: 'theirs\n' }, { 'notes.txt': 'b\n' });
    put(repo.root, { [PLAN]: 'mine\n' });
    await expectRefused(repo, act, refusal('merge', repo.root, PLAN));
  });

  itOnPosix('stops a merge where a Docker agent can write', async () => {
    const repo = createRepo({ [PLAN]: 'theirs\n' });
    markSandboxedCheckout(repo.root);
    onTestFinished(() => forgetSandboxedWorktree(repo.root));
    put(repo.root, { [PLAN]: 'mine\n' });
    await expectRefused(repo, merge, refusal('merge', repo.root, PLAN));
  });

  it('names some of many', async () => {
    const names = Array.from({ length: 230 }, (_, i) => `many/${i + 100}.local`);
    const all = (content: string) => Object.fromEntries(names.map((name) => [name, content]));
    const repo = createRepo(all('theirs\n'));
    put(repo.root, all('mine\n'));
    const some = `${names.slice(0, 5).join(', ')} and 225 more`;
    await expectRefused(repo, merge, refusal('merge', repo.root, some));
  });

  // Git lists the folder that it keeps of it in the repository around it, not this one.
  it('stops a merge in a submodule that is opened as a project', async () => {
    const around = createRoot();
    git(around, ...submodule, 'add', '-q', createRoot(), 'lib');
    const root = path.join(around, 'lib');
    configure(root);
    const repo = addTask(root, { [PLAN]: 'theirs\n' });
    put(root, { [PLAN]: 'mine\n' });
    await expectRefused(repo, merge, refusal('merge', root, PLAN));
  });

  // Windows takes none of these.
  itOnPosix('is found by any name', async () => {
    const names = [':(top)a.local', '*.local', '[a].local', ' ä b.local', 'a\\b.local'];
    const repo = createRepo(Object.fromEntries(names.map((name) => [name, 'theirs\n'])));
    put(repo.root, Object.fromEntries(names.map((name) => [name, 'mine\n'])));
    const { target_uncommitted: target } = await checkMergeStatus(repo.worktree, 'main', repo.root);
    expect(target?.ignored?.sort()).toEqual(names.sort());
  });
});

describe.concurrent('what else is in the way', () => {
  const put1 = (files: Files) => (root: string) => put(root, files);

  it.each<[string, Files, (root: string) => void, string, Files?]>([
    ['a file in place of a folder', { 'data/a.txt': 'a\n' }, put1({ data: 'mine\n' }), 'data'],
    [
      'a folder in place of a file',
      { out: 'theirs\n' },
      put1({ 'out/a.o': 'mine\n', 'out/sub/b.o': 'mine\n' }),
      'out/',
    ],
    [
      'an ignored file in a folder that becomes a file',
      { docs: 'theirs\n' },
      put1({ 'docs/a.o': 'mine\n', 'docs/sub/b.o': 'mine\n' }),
      'docs/a.o, docs/sub/',
      { 'docs/a.txt': 'a\n' },
    ],
    [
      'a link in place of a folder',
      { 'shared/a.txt': 'theirs\n' },
      (root) =>
        fs.symlinkSync(path.join(root, '.git', 'info'), path.join(root, 'shared'), 'junction'),
      'shared',
    ],
    [
      'a file in a repository of its own',
      { 'vendor/lib.c': 'theirs\n' },
      (root) => {
        git(root, 'init', '-q', 'vendor');
        put(root, { 'vendor/lib.c': 'mine\n' });
      },
      'vendor/lib.c',
    ],
  ])('names %s', async (_what, theirs, prepare, named, files) => {
    const repo = createRepo(other, undefined, files);
    for (const name of Object.keys(theirs))
      if (fs.existsSync(path.join(repo.worktree, name))) git(repo.worktree, 'rm', '-qr', name);
    commit(repo.worktree, theirs);
    prepare(repo.root);
    expect(git(repo.root, 'status', '--porcelain')).toBe('');
    await expectRefused(repo, merge, refusal('merge', repo.root, named));
  });

  /** A task that has added a repository as a submodule. */
  function withSubmodule(name: string): Repo {
    const repo = createRepo(other);
    const lib = createRoot();
    git(repo.worktree, ...submodule, 'add', '-q', '--force', lib, name);
    git(repo.worktree, 'commit', '-qm', 'submodule');
    return repo;
  }

  it('names a file in place of a submodule, also where git is to ignore those', async () => {
    const repo = withSubmodule('data');
    git(repo.root, 'config', 'diff.ignoreSubmodules', 'all');
    put(repo.root, { data: 'mine\n' });
    await expectRefused(repo, merge, refusal('merge', repo.root, 'data'));
  });

  it('leaves the files where a submodule comes, as git does', async () => {
    const repo = withSubmodule('vendor');
    put(repo.root, { 'vendor/mine.txt': 'mine\n' });
    await merge(repo);
    expect(read(path.join(repo.root, 'vendor', 'mine.txt'))).toBe('mine\n');
  });

  it('leaves the files of a submodule that becomes a folder to git', async () => {
    const repo = withSubmodule('lib');
    await merge(repo);
    git(repo.root, ...submodule, 'update', '-q', '--init');
    git(repo.worktree, 'rm', '-q', 'lib');
    commit(repo.worktree, { 'lib/notes.txt': 'theirs\n' });
    await expect(merge(repo)).rejects.toThrow(/would be overwritten by merge:\s+lib\/notes\.txt/);
  });

  it('is found where only the index of a sparse checkout has the rule', async () => {
    const files = { '.gitignore': 'secret.txt\n', 'src/a.txt': 'a\n' };
    const repo = createRepo({ 'src/secret.txt': 'theirs\n' }, undefined, files);
    git(repo.root, 'sparse-checkout', 'set', '--no-cone', '/src/');
    put(repo.root, { 'src/secret.txt': 'mine\n' });
    await expectRefused(repo, merge, refusal('merge', repo.root, 'src/secret.txt'));
  });

  it('is found where the files of a submodule come to a sparse checkout', async () => {
    const repo = withSubmodule('lib');
    await merge(repo);
    git(repo.root, ...submodule, 'update', '-q', '--init');
    git(repo.worktree, 'rm', '-q', 'lib');
    commit(repo.worktree, { 'lib/notes.txt': 'theirs\n', 'my.local': 'theirs\n' });
    git(repo.root, 'sparse-checkout', 'set', '--no-cone', '/*');
    put(repo.root, { 'my.local': 'mine\n' });
    await expectRefused(repo, merge, refusal('merge', repo.root, 'my.local'));
  });

  it('differs, although git is told to take what it has just noted as unchanged', async () => {
    const repo = createRepo({ [PLAN]: 'theirs\n' });
    git(repo.root, 'config', 'core.ignoreStat', 'true');
    put(repo.root, { [PLAN]: 'mine\n' });
    await expectRefused(repo, merge, refusal('merge', repo.root, PLAN));
  });

  it('is a file that has more to it than a filter lets git have', async () => {
    const files = { '.gitattributes': '*.local filter=strip\n' };
    const repo = createRepo({ 'my.local': 'key=\n' }, undefined, files);
    git(repo.root, 'config', 'filter.strip.clean', 'sed s/key=.*/key=/');
    put(repo.root, { 'my.local': 'key=1\n' });
    await expectRefused(repo, merge, refusal('merge', repo.root, 'my.local'));
  });
});

describe.concurrent('a file that git comes to only on its way', () => {
  // What one side adds to a folder goes to where the other one has moved that, which git can only
  // tell since 2.38.
  it.each<[string, (repo: Repo) => Promise<unknown>, string, keyof Repo]>([
    ['a merge', merge, 'merge', 'root'],
    ['a squash', squash, 'merge', 'root'],
    ['a rebase', rebase, 'update', 'worktree'],
    ['a merge of the base', mergeBase, 'update', 'worktree'],
  ])('stops %s that writes it to a renamed folder', async (_when, act, what, where) => {
    const files = { 'docs/a.txt': 'a\nb\nc\n' };
    const repo = createRepo(other, { 'docs/new.local': 'theirs\n' }, files);
    git(repo.worktree, 'mv', 'docs', 'pages');
    git(repo.worktree, 'commit', '-qm', 'pages');
    put(repo[where], { 'pages/new.local': 'mine\n' });
    await expectRefused(repo, act, refusal(what, repo[where], 'pages/new.local'));
  });

  it.each([
    ['taken out again', ['rm', '-q', '--cached', 'my.local']],
    ['renamed', ['mv', 'my.local', 'my.txt']],
  ])('stops a rebase that writes what the task has %s', async (_how, args) => {
    const repo = createRepo({ 'my.local': 'theirs\n' }, other);
    git(repo.worktree, ...args);
    git(repo.worktree, 'commit', '-qm', 'not that');
    put(repo.worktree, { 'my.local': 'mine\n' });
    await expectRefused(repo, rebase, refusal('update', repo.worktree, 'my.local'));

    await mergeBase(repo);
    expect(read(path.join(repo.worktree, 'my.local'))).toBe('mine\n');
  });

  it('stops a rebase after which git ignores it, by a rule of the base', async () => {
    const repo = createRepo({ 'secret.txt': 'theirs\n' }, { '.gitignore': '/secret.txt\n' });
    untrack(repo.worktree, 'secret.txt');
    put(repo.worktree, { 'secret.txt': 'mine\n' });
    await expectRefused(repo, rebase, refusal('update', repo.worktree, 'secret.txt'));

    await merge(repo);
    expect(read(path.join(repo.worktree, 'secret.txt'))).toBe('mine\n');
  });

  it('stops a rebase that writes it to a renamed folder, where git ignores it by then', async () => {
    const news = { 'docs/new.txt': 'theirs\n', '.gitignore': '/pages/new.txt\n' };
    const repo = createRepo(other, news, { 'docs/a.txt': 'a\nb\nc\n' });
    git(repo.worktree, 'mv', 'docs', 'pages');
    git(repo.worktree, 'commit', '-qm', 'pages');
    put(repo.worktree, { 'pages/new.txt': 'mine\n' });
    await expectRefused(repo, rebase, refusal('update', repo.worktree, 'pages/new.txt'));
  });

  it('stops a squash that first brings the base to where the task began', async () => {
    const root = createRoot();
    commit(root, { 'my.local': 'theirs\n' });
    git(root, 'update-ref', 'refs/remotes/origin/main', 'main');
    git(root, 'reset', '-q', '--hard', 'HEAD~1');
    const repo = addTask(root, { 'my.local': null, ...other }, 'origin/main');
    put(root, { 'my.local': 'mine\n' });
    await expectRefused(repo, squash, refusal('merge', root, 'my.local'));

    await merge(repo);
    expect(read(path.join(root, 'my.local'))).toBe('mine\n');
  });

  it('stops a merge once the rebase before has brought it back', async () => {
    const repo = createRepo({ 'my.local': null }, undefined, { 'my.local': 'theirs\n' });
    commit(repo.worktree, { 'my.local': 'theirs\n', ...other });
    commit(repo.root, { 'my.local': null, 'news.txt': 'news\n' });
    put(repo.root, { 'my.local': 'mine\n' });
    const main = git(repo.root, 'rev-parse', 'main');
    const words = refusal('merge', repo.root, 'my.local');
    await expect(merge(repo).catch(({ message }) => withGitPaths(message))).resolves.toBe(words);
    expect(read(path.join(repo.root, 'my.local'))).toBe('mine\n');
    expect(git(repo.root, 'rev-parse', 'main')).toBe(main);
    expect(git(repo.root, 'status', '--porcelain')).toBe('');
  });
});

describe.concurrent('a file that is no reason to stop', () => {
  it.each<[string, (repo: Repo) => Promise<unknown>, keyof Repo, Files, Files?]>([
    ['a merge', merge, 'root', { [PLAN]: 'same\n' }],
    ['a squash', squash, 'root', { [PLAN]: 'same\n' }, other],
    ['a rebase', rebase, 'worktree', other, { [PLAN]: 'same\n' }],
    ['a merge of the base', mergeBase, 'worktree', other, { [PLAN]: 'same\n' }],
  ])('has the same contents for %s', async (_when, act, where, work, news) => {
    const repo = createRepo(work, news);
    put(repo[where], { [PLAN]: 'same\n' });
    const status = await checkMergeStatus(repo.worktree, 'main', repo.root);
    expect([status.target_uncommitted, status.ignored_overlap]).toEqual([undefined, undefined]);
    await act(repo);
    expect(read(path.join(repo[where], PLAN))).toBe('same\n');
    expect(git(repo[where], 'ls-files', PLAN)).toBe(PLAN);
  });

  it.each<[string, Files, Files]>([
    ['is empty', { 'a.local': 'theirs\n' }, { 'a.local': '' }],
    [
      'the app has put there for Claude',
      { '.claude/settings.json': '{"model":"theirs"}\n' },
      { '.claude/settings.json': CLAUDE_SETTINGS_PLACEHOLDER },
    ],
    ['is next to others', { 'many/a.local': 'theirs\n' }, { 'many/b.local': 'mine\n' }],
  ])('%s', async (_what, theirs, mine) => {
    const repo = createRepo(theirs);
    fs.appendFileSync(path.join(repo.root, '.git', 'info', 'exclude'), '/.claude/settings.json\n');
    put(repo.root, mine);
    await merge(repo);
    const now = stateOf(repo.root).files;
    expect(now).toEqual({ 'notes.txt': 'notes\n', ...mine, ...theirs });
  });

  it('has been removed on the base, and the task still has it', async () => {
    const root = createRoot({ 'old.local': 'old\n' });
    const worktree = path.join(root, '.worktrees', 'task', 'a');
    git(root, 'worktree', 'add', '-q', '-b', BRANCH, worktree);
    commit(worktree, other);
    commit(root, { 'old.local': null });
    put(root, { 'old.local': 'mine\n' });
    await squash({ root, worktree });
    expect(read(path.join(root, 'old.local'))).toBe('mine\n');
    expect(read(path.join(root, 'other.txt'))).toBe('other\n');
  });

  // Before Git 2.38, a merge cannot be tried in memory, and this one is refused.
  it('has a name that the base has since changed for the file that the task edits', async () => {
    const lines = (last: string) => `${'line\n'.repeat(9)}${last}\n`;
    const files = { 'old.local': lines('old') };
    const repo = createRepo({ 'old.local': lines('theirs') }, undefined, files);
    commit(repo.root, { 'old.local': null, 'new.txt': lines('old') });
    put(repo.root, { 'old.local': 'mine\n' });
    await merge(repo);
    expect(read(path.join(repo.root, 'old.local'))).toBe('mine\n');
    expect(read(path.join(repo.root, 'new.txt'))).toBe(lines('theirs'));
  });

  it('is in git all the same, on both sides', async () => {
    const repo = createRepo({ 'a.local': 'theirs\n' }, other, { 'a.local': 'old\n' });
    const status = await checkMergeStatus(repo.worktree, 'main', repo.root);
    expect(status.target_uncommitted).toBeUndefined();
    await merge(repo);
    expect(read(path.join(repo.root, 'a.local'))).toBe('theirs\n');
  });

  it.each([rebase, mergeBase])('has only the rules that the app gives a sub-task', async (act) => {
    const repo = createRepo(other, { 'AGENTS.md': 'project\n' });
    fs.appendFileSync(path.join(repo.root, '.git', 'info', 'exclude'), '/AGENTS.md\n');
    const { worktree } = repo;
    await injectSubTaskPreamble({
      worktreePath: worktree,
      agentCommand: 'codex',
      queue: new Map(),
    });
    expect((await checkMergeStatus(worktree, 'main')).ignored_overlap).toBeUndefined();
    await act(repo);
    expect(read(path.join(worktree, 'AGENTS.md'))).toBe(`project\n\n\n${SUB_TASK_MODE_PREAMBLE}`);
  });

  it('has been taken out of git by the task and by the base', async () => {
    const repo = createRepo({ 'old.local': null, ...other }, undefined, { 'old.local': 'old\n' });
    commit(repo.root, { 'old.local': null, 'news.txt': 'news\n' });
    put(repo.worktree, { 'old.local': 'mine\n' });
    await rebase(repo);
    expect(read(path.join(repo.worktree, 'old.local'))).toBe('mine\n');
    expect(read(path.join(repo.worktree, 'news.txt'))).toBe('news\n');
  });

  it('has been taken out of git by a task that has all of the base', async () => {
    const repo = createRepo(other, undefined, { 'my.local': 'old\n' });
    untrack(repo.worktree, 'my.local');
    put(repo.worktree, { 'my.local': 'mine\n' });
    expect((await checkMergeStatus(repo.worktree, 'main')).ignored_overlap).toBeUndefined();
    await rebase(repo);
    await merge(repo);
    expect(git(repo.root, 'log', '-1', '--format=%s')).toBe('no more my.local');
    expect(read(path.join(repo.worktree, 'my.local'))).toBe('mine\n');
  });

  // A rebase writes what each commit has, and in the end deletes it.
  it.each<[string, Files, string[]]>([
    ['added', {}, ['mine\n']],
    ['changed', { 'my.local': 'old\n' }, ['mine\n']],
    ['twice added', {}, ['first\n', 'mine\n']],
  ])('is as the task had it that has %s it and taken it out again', async (_how, files, had) => {
    const repo = createRepo(other, { 'news.txt': 'news\n' }, files);
    for (const content of had) {
      commit(repo.worktree, { 'my.local': content });
      untrack(repo.worktree, 'my.local');
    }
    const { files: before } = stateOf(repo.worktree);
    const { ignored_overlap: ignored } = await checkMergeStatus(repo.worktree, 'main');
    expect(ignored).toBeUndefined();
    await merge(repo);
    expect(git(repo.root, 'log', '--merges', 'main')).toBe('');
    expect(stateOf(repo.worktree).files).toEqual({ ...before, 'news.txt': 'news\n' });
    expect(git(repo.worktree, 'ls-files', 'my.local')).toBe('');
  });

  it('is as the task had it, which had a folder of that name before', async () => {
    const repo = createRepo({ 'data/f': 'mine\n' }, { 'news.txt': 'news\n' });
    commit(repo.worktree, { 'data/f': null });
    commit(repo.worktree, { data: 'mine\n' });
    untrack(repo.worktree, 'data');
    await rebase(repo);
    expect(read(path.join(repo.worktree, 'data'))).toBe('mine\n');
  });

  it('has other line endings, or may be run, which git does not tell apart', async () => {
    const files = { '.gitattributes': '*.local text\n' };
    const repo = createRepo({ 'a.local': 'same\n', 'b.local': 'same\n' }, undefined, files);
    put(repo.root, { 'a.local': 'same\r\n', 'b.local': 'same\n' });
    fs.chmodSync(path.join(repo.root, 'b.local'), 0o755);
    await merge(repo);
    expect(git(repo.root, 'status', '--porcelain')).toBe('');
  });

  // What git itself sets aside for a rebase does not come back staged.
  it.each<[string, (repo: Repo) => Promise<unknown>, keyof Repo, string]>([
    ['a merge', merge, 'root', 'D  my.local'],
    ['a rebase', rebase, 'worktree', ' M my.local'],
  ])('is not yet committed to be out of git, at %s', async (_when, act, where, status) => {
    const repo = createRepo(other, { 'news.txt': 'news\n' }, { 'my.local': 'old\n' });
    const dir = repo[where];
    git(dir, 'rm', '-q', '--cached', 'my.local');
    put(dir, { 'my.local': 'mine\n' });
    await act(repo);
    expect(git(dir, 'status', '--porcelain')).toBe(status);
    expect(read(path.join(dir, 'my.local'))).toBe('mine\n');
  });

  it('has the same contents, and someone deletes it once it is in git', async () => {
    const repo = createRepo(other, { [PLAN]: 'same\n' });
    put(repo.worktree, { [PLAN]: 'same\n' });
    writeHook(repo, 'post-merge', `rm ${PLAN}`);
    await mergeBase(repo);
    expect(git(repo.worktree, 'status', '--porcelain')).toBe(` D ${PLAN}`);
  });

  // Git takes the file over, and deletes it as it replays the task's commit.
  it.each<[string, string, Files]>([
    ['', 'true', { 'my/old.local': 'old\n' }],
    [
      ', and someone writes another then',
      'mkdir my; echo mine > my/old.local',
      { 'my/old.local': 'mine\n' },
    ],
    [', and someone puts a file in place of its folder then', 'echo mine > my', { my: 'mine\n' }],
  ])('is as the base still has it, but the task has not%s', async (_then, change, files) => {
    const repo = createRepo({ 'my/old.local': null }, other, { 'my/old.local': 'old\n' });
    put(repo.worktree, { 'my/old.local': 'old\n' });
    writeHook(repo, 'post-rewrite', change);
    await rebase(repo);
    expect(git(repo.worktree, 'ls-files')).toBe('notes.txt\nother.txt');
    expect(stateOf(repo.worktree).files).toEqual({ 'notes.txt': 'notes\n', ...other, ...files });
  });

  itOnPosix('has been taken out of git by a Docker task, which is replayed in memory', async () => {
    const repo = createRepo({ 'old.local': null }, other, { 'old.local': 'old\n' });
    markSandboxedCheckout(repo.worktree);
    onTestFinished(() => forgetSandboxedWorktree(repo.worktree));
    put(repo.worktree, { 'old.local': 'mine\n' });
    await rebase(repo);
    expect(git(repo.worktree, 'ls-files', 'old.local', 'other.txt')).toBe('other.txt');
    expect(read(path.join(repo.worktree, 'old.local'))).toBe('mine\n');
  });

  // Git for Windows would write through it, if it is a junction.
  it('is a link in a worktree, and what it leads to stays', async () => {
    const repo = createRepo(other, { 'shared/a.txt': 'theirs\n' });
    const shared = path.join(base, 'shared');
    put(base, { 'shared/a.txt': 'mine\n' });
    fs.symlinkSync(shared, path.join(repo.worktree, 'shared'), 'junction');
    if (process.platform === 'win32') {
      await expectRefused(repo, rebase, refusal('update', repo.worktree, 'shared'));
    } else {
      await rebase(repo);
      expect(read(path.join(repo.worktree, 'shared', 'a.txt'))).toBe('theirs\n');
    }
    expect(read(path.join(shared, 'a.txt'))).toBe('mine\n');
  });
});

describe.concurrent('while the main checkout is on another branch', () => {
  /** On a branch that has neither the task's file nor the one that the base has by now. */
  function onDev(work: Files, news?: Files, files?: Files): Repo {
    const repo = createRepo(work, news, files);
    git(repo.root, 'checkout', '-q', '-b', 'dev', 'main~0');
    if (news) git(repo.root, 'reset', '-q', '--hard', 'main~1');
    return repo;
  }

  it.each<[string, Files, Files | undefined]>([
    ['the task', { [PLAN]: 'theirs\n' }, undefined],
    ['the base', other, { [PLAN]: 'theirs\n' }],
  ])('names a file that only %s has', async (_who, work, news) => {
    const repo = onDev(work, news);
    put(repo.root, { [PLAN]: 'mine\n' });
    await expectRefused(repo, squash, refusal('merge', repo.root, PLAN));
  });

  // Git takes them over, and deletes them on the way back.
  const same = { 'base.local': 'same\n', 'task.local': 'same\n' };
  const [work, news] = [{ 'task.local': 'same\n' }, { 'base.local': 'same\n' }];

  it.each([merge, squash])('leaves those with the same contents as they are', async (act) => {
    const repo = onDev({ ...work, ...other }, news);
    put(repo.root, same);
    const before = stateOf(repo.root);
    const { target_uncommitted: target } = await checkMergeStatus(repo.worktree, 'main', repo.root);
    expect(target).toBeUndefined();
    await act(repo);
    expect(stateOf(repo.root)).toEqual({ ...before, refs: expect.any(String) });
    expect(git(repo.root, 'show', 'main:other.txt')).toBe('other');
  });

  it.each([merge, squash])('leaves them as they are when it fails', async (act) => {
    const repo = onDev({ ...work, 'notes.txt': 'a\n' }, { ...news, 'notes.txt': 'b\n' });
    put(repo.root, same);
    const before = stateOf(repo.root);
    await expect(act(repo)).rejects.toThrow('stopped on conflicts in notes.txt');
    expect(stateOf(repo.root)).toEqual(before);
  });

  it('writes them again while another git has the index locked', async () => {
    const repo = onDev({ ...work, ...other }, news);
    put(repo.root, same);
    // As the `git status` of an editor does that has seen the branch change.
    const lock = path.join(repo.root, '.git', 'index.lock');
    writeHook(
      repo,
      'post-checkout',
      '[ "$(git branch --show-current)" != dev ] || : > .git/index.lock',
    );
    await merge(repo);
    expect(fs.existsSync(lock)).toBe(true);
    expect(stateOf(repo.root).files).toEqual({ 'notes.txt': 'notes\n', ...same });
  });

  // Windows does not take those.
  itOnPosix('writes them again by any name', async () => {
    const files = { ...news, ':!b.local': 'same\n', '*.local': 'same\n' };
    const repo = onDev(other, files);
    put(repo.root, files);
    await merge(repo);
    expect(stateOf(repo.root).files).toEqual({ 'notes.txt': 'notes\n', ...files });
  });

  it('says which it could not write again', async () => {
    const repo = onDev(other, { [PLAN]: 'same\n', ...news });
    put(repo.root, { [PLAN]: 'same\n', ...news });
    writeHook(
      repo,
      'post-checkout',
      '[ "$(git branch --show-current)" != dev ] || echo mine > docs',
    );
    const { warning } = await merge(repo);
    const id = git(repo.root, 'rev-parse', '--short=7', 'main~1');
    expect(withGitPaths(warning ?? '')).toBe(
      `Git has deleted ${PLAN} in ${withGitPaths(repo.root)}, and Parallel Code could not write ` +
        `it again. Git still has it: \`git show ${id}:<file>\`.`,
    );
    expect(stateOf(repo.root).files).toEqual({ 'notes.txt': 'notes\n', docs: 'mine\n', ...news });
  });

  it('says that once', async () => {
    const root = createRoot();
    const merge = newMerge({ kind: 'merge', root, repo: root, branch: BRANCH, base: 'main' });
    onTestFinished(() => settleMerge(merge));
    merge.alike = [{ cwd: root, tree: 'HEAD', files: ['gone.local'] }];
    expect(await keepAlike(merge, root)).toContain('Git has deleted gone.local in ');
    expect(await keepAlike(merge, root)).toBeUndefined();
  });

  it('takes one that the merge changes on the base', async () => {
    const root = createRoot({ 'my.local': 'old\n' });
    const repo = addTask(root, { 'my.local': 'theirs\n' });
    git(root, 'checkout', '-q', '-b', 'dev');
    untrack(root, 'my.local');
    await merge(repo);
    expect(read(path.join(root, 'my.local'))).toBe('old\n');
    expect(git(root, 'show', 'main:my.local')).toBe('theirs');
  });

  it('names one that git ignores once an edit to its rules is set aside', async () => {
    const repo = onDev(other, { 'secret.txt': 'theirs\n' }, { '.gitignore': '/secret.txt\n' });
    put(repo.root, { 'secret.txt': 'mine\n', '.gitignore': '\n' });
    await expectRefused(repo, merge, refusal('merge', repo.root, 'secret.txt'));
  });

  itOnPosix('is found, or left as it is, where git has a link to its folder', async () => {
    const repo = onDev({ [PLAN]: 'theirs\n' });
    const gitDir = `${repo.root}.git`;
    fs.renameSync(path.join(repo.root, '.git'), gitDir);
    fs.symlinkSync(gitDir, path.join(repo.root, '.git'));
    git(repo.root, 'worktree', 'repair', repo.worktree);
    put(repo.root, { [PLAN]: 'mine\n' });
    await expectRefused(repo, merge, refusal('merge', repo.root, PLAN));
    put(repo.root, { [PLAN]: 'theirs\n' });
    await merge(repo);
    expect(read(path.join(repo.root, PLAN))).toBe('theirs\n');
  });

  it('is in a submodule, whose files stay as they are', async () => {
    const root = createRoot();
    git(root, ...submodule, 'add', '-q', createRoot(), 'lib');
    git(root, 'commit', '-qm', 'submodule');
    git(root, 'branch', 'dev');
    const lib = path.join(root, 'lib');
    configure(lib);
    commit(lib, { 'my.local': 'theirs\n' });
    git(root, 'commit', '-qam', 'more in the submodule');
    const repo = addTask(root, other);
    git(root, 'config', 'submodule.recurse', 'true');
    git(root, 'checkout', '-q', 'dev');
    put(lib, { 'my.local': 'mine\n' });
    const before = [stateOf(root).files, git(lib, 'rev-parse', 'HEAD')];
    await merge(repo);
    expect([stateOf(root).files, git(lib, 'rev-parse', 'HEAD')]).toEqual(before);
    expect(git(root, 'status', '--porcelain')).toBe('');
    expect(git(root, 'show', 'main:other.txt')).toBe('other');
  });

  it('is on a branch that has no commit yet', async () => {
    const repo = createRepo({ [PLAN]: 'theirs\n' });
    git(repo.root, 'checkout', '-q', '--orphan', 'new');
    git(repo.root, 'rm', '-q', '-r', '--cached', '.');
    put(repo.root, { [PLAN]: 'mine\n' });
    await expect(merge(repo)).rejects.toThrow(`that Git ignores: ${PLAN}. `);
    expect(read(path.join(repo.root, PLAN))).toBe('mine\n');
  });
});

describe.concurrent('a rebase that would overwrite a file in the worktree', () => {
  /** The task has taken something out again that a build writes, as it would for a rebase. */
  function withBuild(): Repo {
    const repo = createRepo({ 'out.local': 'old\n', ...other }, { 'news.txt': 'news\n' });
    untrack(repo.worktree, 'out.local');
    put(repo.worktree, { 'out.local': 'built\n' });
    return repo;
  }

  it.each<[string, (repo: Repo) => Promise<unknown>, keyof Repo, string]>([
    ['lands the task', merge, 'root', `Merge branch '${BRANCH}'`],
    [
      'brings in the base for an agent',
      ({ worktree }) => rebaseTask(worktree, 'main', { mayMerge: true }),
      'worktree',
      `Merge branch 'main' into ${BRANCH}`,
    ],
  ])('gives way to a merge commit that %s', async (_what, act, where, subject) => {
    const repo = withBuild();
    await act(repo);
    expect(git(repo[where], 'log', '-1', '--format=%s')).toBe(subject);
    expect(read(path.join(repo.worktree, 'out.local'))).toBe('built\n');
  });

  it('is named, and a merge is not', async () => {
    const { worktree } = withBuild();
    const { ignored_overlap: ignored } = await checkMergeStatus(worktree, 'main');
    expect(ignored).toEqual({ rebase: ['out.local'], merge: [] });
  });
});

describe.concurrent('a file with the same contents stays when it fails', () => {
  const same = { [PLAN]: 'same\n' };

  it.each<[string, (repo: Repo) => Promise<unknown>, keyof Repo, Files, Files]>([
    ['a merge', merge, 'root', { 'notes.txt': 'a\n', ...same }, { 'notes.txt': 'b\n' }],
    ['a squash', squash, 'root', { 'notes.txt': 'a\n', ...same }, { 'notes.txt': 'b\n' }],
    ['a rebase', rebase, 'worktree', { 'notes.txt': 'a\n' }, { 'notes.txt': 'b\n', ...same }],
    ['an update', mergeBase, 'worktree', { 'notes.txt': 'a\n' }, { 'notes.txt': 'b\n', ...same }],
  ])('%s, on a conflict', async (_when, act, where, work, news) => {
    const repo = createRepo(work, news);
    put(repo[where], same);
    const before = [stateOf(repo.root), stateOf(repo.worktree)];
    await expect(act(repo)).rejects.toThrow('stopped on conflicts in notes.txt');
    expect([stateOf(repo.root), stateOf(repo.worktree)]).toEqual(before);
  });

  it('a rebase, after the commit that has it', async () => {
    const repo = createRepo({ 'my.local': 'mine\n' }, { 'notes.txt': 'theirs\n' });
    untrack(repo.worktree, 'my.local');
    commit(repo.worktree, { 'notes.txt': 'ours\n' });
    const before = stateOf(repo.worktree);
    await expect(rebase(repo)).rejects.toThrow('stopped on conflicts in notes.txt');
    expect(stateOf(repo.worktree)).toEqual(before);
  });

  it('a squash, in a hook', async () => {
    const repo = createRepo(same);
    put(repo.root, same);
    writeHook(repo, 'commit-msg', 'echo "no such type" >&2', 'exit 1');
    const before = stateOf(repo.root);
    await expect(squash(repo)).rejects.toThrow('no such type');
    expect(stateOf(repo.root)).toEqual(before);
  });

  it.each([
    ['has changed it', `echo mine > ${PLAN}`, PLAN],
    ['has put a file in place of its folder', 'rm -r docs; echo mine > docs', 'docs'],
  ])('a squash during which someone %s, which a stash keeps', async (_what, change, saved) => {
    const repo = createRepo(same);
    put(repo.root, same);
    writeHook(repo, 'commit-msg', change, 'exit 1');
    const { files } = stateOf(repo.root);
    await expect(squash(repo)).rejects.toThrow(`Edits made meanwhile to ${saved} in `);
    expect(stateOf(repo.root).files).toEqual(files);
    expect(git(repo.root, 'show', `stash@{0}:${saved}`)).toBe('mine');
  });

  it('a rebase that someone goes on with after a crash, by which git has deleted it', async () => {
    const old = { 'a.local': 'a\n', 'b.local': 'b\nand more\n' };
    // At the conflict, it has what the task had made of the other one.
    const work = { 'a.local': null, 'b.local': 'b\n' };
    const { root, worktree } = createRepo(work, { 'notes.txt': 'theirs\n' }, old);
    commit(worktree, { 'notes.txt': 'ours\n' });
    commit(worktree, { 'b.local': null });
    put(worktree, old);
    const where = { root: worktree, repo: path.join(root, '.git'), branch: BRANCH, base: 'main' };
    const update = newMerge({ kind: 'update', ...where });
    await noteProgress(update, 'rebase', worktree, 'main');
    expect(() => git(worktree, 'rebase', 'main')).toThrow();
    expect(fs.existsSync(path.join(worktree, 'a.local'))).toBe(false);
    put(worktree, { 'notes.txt': 'resolved\n' });
    expect((await recoverMerges([update]))[0]).toContain('is unfinished in');
    const files = { 'notes.txt': 'resolved\n', 'a.local': 'a\n', 'b.local': 'b\n' };
    expect(stateOf(worktree).files).toEqual(files);
  });
});

describe.concurrent('a file under a name that both sides have changed', () => {
  const old = 'a\nb\nc\n';
  const createRenamed = () => {
    const repo = createRepo(other, undefined, { 'my.local': old });
    for (const dir of [repo.root, repo.worktree]) {
      git(dir, 'mv', 'my.local', dir === repo.root ? 'base.txt' : 'task.txt');
      git(dir, 'commit', '-qm', 'renamed');
    }
    return repo;
  };

  it.each<[string, (repo: Repo) => Promise<unknown>, Files]>([
    ['a merge', merge, { 'my.local': 'mine\n' }],
    ['a squash', squash, { 'my.local': 'mine\n' }],
    ['a merge of the base', mergeBase, { 'my.local': 'mine\n' }],
    ['a rebase', rebase, { 'my.local': 'mine\n' }],
    ['a rebase, as it was', rebase, { 'my.local': old }],
    ['a merge, as a folder', merge, { 'my.local/plan.md': 'mine\n' }],
    ['a rebase, as a folder', rebase, { 'my.local/plan.md': 'mine\n' }],
  ])('stays when that stops %s', async (_when, act, mine) => {
    const repo = createRenamed();
    for (const dir of [repo.root, repo.worktree]) put(dir, mine);
    const before = [stateOf(repo.root), stateOf(repo.worktree)];
    const words = 'stopped on conflicts in base.txt, my.local, task.txt';
    await expect(act(repo)).rejects.toThrow(words);
    expect([stateOf(repo.root), stateOf(repo.worktree)]).toEqual(before);
  });

  it('is saved if git writes there as it undoes a rebase', async () => {
    const repo = createRenamed();
    commit(repo.worktree, { 'my.local': 'again\n' });
    writeHook(repo, 'post-checkout', 'echo meanwhile > my.local');
    const saved = 'Edits made meanwhile to my.local in ';
    await expect(rebase(repo)).rejects.toThrow(saved);
    expect(read(path.join(repo.worktree, 'my.local'))).toBe('again\n');
    expect(git(repo.worktree, 'show', 'stash@{0}:my.local')).toBe('meanwhile');
  });
});

describe('the merge status', () => {
  it('names ignored files in the base checkout, next to uncommitted ones', async () => {
    const { root, worktree } = createRepo({ [PLAN]: 'theirs\n', 'notes.txt': 'theirs\n' });
    const status = async () => (await checkMergeStatus(worktree, 'main', root)).target_uncommitted;
    expect(await status()).toBeUndefined();
    put(root, { [PLAN]: 'mine\n' });
    const target = { path: withGitPaths(root), ignored: [PLAN] };
    expect(await status()).toEqual({ ...target, files: [], overlap: [] });
    put(root, { 'notes.txt': 'mine\n' });
    expect(await status()).toEqual({ ...target, files: ['notes.txt'], overlap: ['notes.txt'] });
  });

  it('names ignored files in the worktree that an update would overwrite', async () => {
    const { worktree } = createRepo(other, { [PLAN]: 'theirs\n' });
    const status = () => checkMergeStatus(worktree, 'main');
    expect((await status()).ignored_overlap).toBeUndefined();
    put(worktree, { [PLAN]: 'mine\n' });
    expect((await status()).ignored_overlap).toEqual({ rebase: [PLAN], merge: [PLAN] });
  });
});

describe('a reset of the base to its upstream', () => {
  /** A base with a commit of its own, which its upstream does not have. */
  function behindUpstream(own: Record<string, string | null>, files?: Files): string {
    const root = createRoot(files);
    git(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    git(root, 'config', 'remote.origin.url', root);
    git(root, 'config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*');
    git(root, 'branch', '-q', '--set-upstream-to=origin/main');
    commit(root, own);
    return root;
  }
  const reset = (root: string) => resetBaseToUpstream(root, 'main', git(root, 'rev-parse', 'main'));

  it('stops where it would write a file that git ignores since', async () => {
    const root = behindUpstream({ 'my.local': null }, { 'my.local': 'old\n' });
    put(root, { 'my.local': 'mine\n' });
    const before = stateOf(root);
    await expect(reset(root)).rejects.toThrow(refusal('reset', root, 'my.local'));
    expect(stateOf(root)).toEqual(before);
  });

  it('goes on where it would not', async () => {
    const root = behindUpstream(other);
    put(root, { 'my.local': 'mine\n' });
    await reset(root);
    expect(stateOf(root).files).toEqual({ 'notes.txt': 'notes\n', 'my.local': 'mine\n' });
  });
});

describe('a switch to another branch', () => {
  /** A repository on `main`, with a branch that has `my.local`, which git is to ignore. */
  function createBranch(): string {
    const root = createRoot();
    git(root, 'switch', '-q', '-c', 'other');
    commit(root, { 'my.local': 'theirs\n' });
    git(root, 'switch', '-q', 'main');
    return root;
  }

  /** Leaves the branch on these remotes only, as after a fetch. */
  function moveToRemotes(root: string, ...remotes: string[]): void {
    for (const remote of remotes) {
      git(root, 'config', `remote.${remote}.url`, root);
      git(root, 'config', `remote.${remote}.fetch`, `+refs/heads/*:refs/remotes/${remote}/*`);
      git(root, 'update-ref', `refs/remotes/${remote}/other`, 'other');
    }
    git(root, 'branch', '-q', '-D', 'other');
  }

  it.each<[string, (root: string) => void]>([
    ['here', () => undefined],
    ['on a remote only', (root) => moveToRemotes(root, 'origin')],
    ['on a remote with a slash in its name', (root) => moveToRemotes(root, 'team/fork')],
    [
      'on two remotes, one of which git prefers',
      (root) => {
        moveToRemotes(root, 'fork', 'origin');
        git(root, 'config', 'checkout.defaultRemote', 'origin');
      },
    ],
  ])('stops where the branch is %s', async (_where, arrange) => {
    const root = createBranch();
    arrange(root);
    put(root, { 'my.local': 'mine\n' });
    const before = stateOf(root);
    expect(await saidBy(checkoutBranch(root, 'other'))).toBe(
      refusal('branch switch', root, 'my.local'),
    );
    expect(stateOf(root)).toEqual(before);

    fs.renameSync(path.join(root, 'my.local'), path.join(root, 'mine.local'));
    await checkoutBranch(root, 'other');
    expect(git(root, 'branch', '--show-current')).toBe('other');
    expect(read(path.join(root, 'my.local'))).toBe('theirs\n');
    expect(read(path.join(root, 'mine.local'))).toBe('mine\n');
  });

  it('leaves edits to a file that has the name of a missing branch', async () => {
    const root = createRoot();
    put(root, { 'notes.txt': 'edited\n' });
    await expect(checkoutBranch(root, 'notes.txt')).rejects.toThrow(
      'Branch "notes.txt" does not exist, here or on a remote.',
    );
    expect(read(path.join(root, 'notes.txt'))).toBe('edited\n');
  });

  it('leaves edits to a file that has the name of a branch git may not make here', async () => {
    const root = createBranch();
    moveToRemotes(root, 'origin');
    git(root, 'config', 'checkout.guess', 'false');
    commit(root, { other: 'committed\n' });
    put(root, { other: 'edited\n' });
    await expect(checkoutBranch(root, 'other')).rejects.toThrow('invalid reference: other');
    expect(read(path.join(root, 'other'))).toBe('edited\n');
  });
});

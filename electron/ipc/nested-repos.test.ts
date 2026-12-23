import { afterEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  findNestedRepos,
  getAllFileDiffsWithNested,
  getChangedFilesWithNested,
  getFileDiffWithNested,
  getUncommittedChangedFilesWithNested,
  getUncommittedFileDiffsWithNested,
} from './nested-repos.js';
import { findNestedWork } from './nested-work.js';
import { getWorktreeStatus } from './git.js';
import { forgetSandboxedWorktree, markSandboxedWorktree } from './sandboxed-worktrees.js';

const directories: string[] = [];

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function initRepo(dir: string): void {
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-b', 'main');
  git(dir, 'config', 'user.email', 'test@example.test');
  git(dir, 'config', 'user.name', 'Test');
  git(dir, 'config', 'commit.gpgsign', 'false');
}

function commitFile(cwd: string, file: string, content: string): void {
  writeFileSync(join(cwd, file), content);
  git(cwd, 'add', file);
  git(cwd, 'commit', '-m', file);
}

/**
 * A parent repo with `api` symlinked from a sibling checkout on a feature
 * branch and `web` as a real ignored clone, as a workspace of repos looks.
 */
function workspace() {
  const root = mkdtempSync(join(tmpdir(), 'nested-repos-'));
  directories.push(root);
  const parent = join(root, 'parent');
  initRepo(parent);
  commitFile(parent, '.gitignore', 'api\nweb/\n');
  commitFile(parent, 'readme.md', 'parent\n');

  const api = join(root, 'api-checkout');
  initRepo(api);
  commitFile(api, 'server.ts', 'one\n');
  git(api, 'checkout', '-b', 'feature/login');
  commitFile(api, 'login.ts', 'login\n');
  writeFileSync(join(api, 'server.ts'), 'one\ntwo\n');
  symlinkSync(api, join(parent, 'api'));

  const web = join(parent, 'web');
  initRepo(web);
  commitFile(web, 'app.ts', 'app\n');
  writeFileSync(join(web, 'draft.ts'), 'draft\n');

  writeFileSync(join(parent, 'readme.md'), 'parent\nedited\n');
  return { parent };
}

afterEach(() => {
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('nested repositories', () => {
  it('finds untracked nested repos with their branch', async () => {
    const { parent } = workspace();
    expect(await findNestedRepos(parent)).toEqual([
      { name: 'api', branch: 'feature/login', linked: true },
      { name: 'web', branch: 'main' },
    ]);
  });

  it('ignores submodules, which the task diff already covers', async () => {
    const { parent } = workspace();
    const lib = join(parent, 'lib');
    initRepo(lib);
    commitFile(lib, 'lib.ts', 'lib\n');
    git(parent, 'add', 'lib');
    git(parent, 'commit', '-m', 'add gitlink');
    expect((await findNestedRepos(parent)).map((repo) => repo.name)).toEqual(['api', 'web']);
  });

  it('takes no folder for one that only has an empty .git folder', async () => {
    const { parent } = workspace();
    mkdirSync(join(parent, 'lib', '.git'), { recursive: true });
    writeFileSync(join(parent, 'lib', 'lib.ts'), 'lib\n');
    expect((await findNestedRepos(parent)).map((repo) => repo.name)).toEqual(['api', 'web']);
    const files = await getUncommittedChangedFilesWithNested(parent, true);
    expect(files.map((file) => file.path)).toContain('lib/lib.ts');
  });

  /** What `findNestedWork` found: a repository's folder, its commits, the paths of its files, and
   *  what is stashed there, if anything. */
  const nestedWork = async (worktree: string) =>
    (await findNestedWork(worktree)).map(({ path, work }) => [
      path,
      ...(work ? [work.commits, work.files.map((file) => file.path).join()] : [null]),
      ...(work?.stashes ? [`${work.stashes} stashed`] : []),
    ]);
  const identify = (repo: string) => {
    git(repo, 'config', 'user.email', 'test@example.test');
    git(repo, 'config', 'user.name', 'Test');
  };

  it('finds what a repository inside the worktree alone holds, at any depth', async () => {
    const { parent } = workspace();
    // Ignored and never pushed; `api` is a link to a checkout that stays.
    expect(await nestedWork(parent)).toEqual([['web', 1, 'draft.ts']]);

    // Untracked, and then a bare link in the branch: the commit is still only here.
    const app = join(parent, 'apps', 'new');
    initRepo(app);
    commitFile(app, 'a.ts', 'a\n');
    commitFile(app, 'b.ts', 'b\n');
    const both = [
      ['apps/new', 2, ''],
      ['web', 1, 'draft.ts'],
    ];
    expect(await nestedWork(parent)).toEqual(both);
    git(parent, 'add', 'apps/new');
    git(parent, 'commit', '-m', 'the agent committed it');
    expect(await nestedWork(parent)).toEqual(both);
  });

  it('finds no commit a remote has, in an empty repository, or kept by one elsewhere', async () => {
    const { parent } = workspace();
    const web = join(parent, 'web');
    const clone = join(parent, 'clone');
    git(parent, 'clone', '-q', web, clone);
    identify(clone);
    initRepo(join(parent, 'empty'));
    const tree = join(parent, 'tree');
    git(join(parent, '..', 'api-checkout'), 'worktree', 'add', '-q', '-b', 'other', tree);
    commitFile(tree, 'tree.ts', 'tree\n');
    expect(await nestedWork(parent)).toEqual([['web', 1, 'draft.ts']]);
    // Only its files go.
    writeFileSync(join(tree, 'new.ts'), 'new\n');
    expect((await nestedWork(parent))[0]).toEqual(['tree', 0, 'new.ts']);

    // Stashed work is no commit to push; those on any branch or on none are.
    git(clone, 'switch', '-q', '-c', 'feature');
    commitFile(clone, 'feature.ts', 'feature\n');
    git(clone, 'switch', '-q', '--detach', 'main');
    commitFile(clone, 'loose.ts', 'loose\n');
    writeFileSync(join(clone, 'loose.ts'), 'edited\n');
    git(clone, 'stash', '-q');
    expect((await nestedWork(parent))[0]).toEqual(['clone', 2, '', '1 stashed']);
  });

  it('finds work before the first commit, and where git does not look by itself', async () => {
    const { parent } = workspace();
    const staged = join(parent, 'staged');
    initRepo(staged);
    writeFileSync(join(staged, 'index.ts'), 'index\n');
    git(staged, 'add', '-A');
    // Both in an ignored folder: a repository of its own, and a checkout of one elsewhere that
    // is on no branch.
    writeFileSync(join(parent, '.git', 'info', 'exclude'), 'tmp/\n');
    const lib = join(parent, 'tmp', 'lib');
    initRepo(lib);
    commitFile(lib, 'lib.ts', 'lib\n');
    const tree = join(parent, 'tmp', 'tree');
    git(join(parent, '..', 'api-checkout'), 'worktree', 'add', '-q', '--detach', tree);
    commitFile(tree, 'tree.ts', 'tree\n');
    expect(await nestedWork(parent)).toEqual([
      ['staged', 0, 'index.ts'],
      ['tmp/lib', 1, ''],
      ['tmp/tree', 1, ''],
      ['web', 1, 'draft.ts'],
    ]);
  });

  it('counts a commit that was tagged here, not one that came with a tag', async () => {
    const { parent } = workspace();
    const release = ['commit', '-q', '--allow-empty', '-m', '1.0.1'];
    // Made here, as `npm version` does, and never pushed.
    const web = join(parent, 'web');
    git(web, ...release);
    git(web, 'tag', 'v1.0.1');

    // Its release is on no branch, as with a tool that tags what it built.
    const origin = join(parent, '..', 'origin');
    initRepo(origin);
    commitFile(origin, 'a.ts', 'a\n');
    git(origin, 'switch', '-q', '--detach');
    git(origin, ...release);
    git(origin, 'tag', 'v1.0.1');
    git(origin, 'switch', '-q', 'main');
    const url = pathToFileURL(origin).href;
    git(parent, 'clone', '-q', '--depth', '1', '--branch', 'v1.0.1', url, 'atTag');
    git(parent, 'clone', '-q', url, 'full');
    git(join(parent, 'full'), 'switch', '-q', '--detach', 'v1.0.1');
    expect(await nestedWork(parent)).toEqual([['web', 2, 'draft.ts']]);

    for (const clone of ['atTag', 'full'].map((name) => join(parent, name))) {
      identify(clone);
      git(clone, 'switch', '-q', '-c', 'fix');
      git(clone, ...release);
      git(clone, 'tag', 'v1.0.2');
    }
    expect(await nestedWork(parent)).toEqual([
      ['atTag', 1, ''],
      // On a branch of this clone, its tag no longer says that it came from elsewhere.
      ['full', 2, ''],
      ['web', 2, 'draft.ts'],
    ]);
  });

  it('counts a commit made on no branch, also when a tag or a fetch names it', async () => {
    const { parent } = workspace();
    const origin = join(parent, '..', 'api-checkout');
    git(origin, 'switch', '-q', '--detach');
    git(origin, 'commit', '-q', '--allow-empty', '-m', '1.0.0');
    // On no branch there either.
    git(origin, 'tag', 'v1.0.0');
    for (const [name, ...command] of [
      ['fetched', 'fetch', '-q', '.', 'HEAD'],
      ['tagged', 'tag', 'v1.0.1'],
    ]) {
      const clone = join(parent, name);
      git(parent, 'clone', '-q', pathToFileURL(origin).href, clone);
      identify(clone);
      git(clone, 'switch', '-q', '--detach', 'v1.0.0');
      expect(await nestedWork(parent)).not.toContainEqual([name, 1, '']);
      commitFile(clone, 'fix.ts', 'fix\n');
      git(clone, ...command);
      expect(await nestedWork(parent)).toContainEqual([name, 1, '']);
    }
  });

  it('counts the same whatever the settings fetch', async () => {
    const { parent } = workspace();
    const web = join(parent, 'web');
    const all = '+refs/tags/*:refs/tags/*';
    // For every repository, as well as the one that has no remote.
    const settings = join(parent, '..', 'gitconfig');
    git(parent, 'config', '--file', settings, 'remote.origin.fetch', all);
    vi.stubEnv('GIT_CONFIG_GLOBAL', settings);
    try {
      // Its commit is on a tag alone.
      git(web, 'tag', 'v1');
      git(web, 'switch', '-q', '--orphan', 'fresh');
      git(web, 'branch', '-q', '-D', 'main');
      expect(await nestedWork(parent)).toEqual([['web', 1, 'draft.ts']]);
    } finally {
      vi.unstubAllEnvs();
    }

    const clone = join(parent, 'clone');
    git(parent, 'clone', '-q', pathToFileURL(join(parent, '..', 'api-checkout')).href, clone);
    identify(clone);
    git(clone, 'config', '--add', 'remote.origin.fetch', all);
    commitFile(clone, 'a.ts', 'a\n');
    expect((await nestedWork(parent))[0]).toEqual(['clone', 1, '']);
  });

  it('knows a commit that was fetched by itself, as build tools do', async () => {
    const { parent } = workspace();
    const origin = join(parent, '..', 'api-checkout');
    const dependency = join(parent, 'dependency');
    initRepo(dependency);
    git(dependency, 'remote', 'add', 'origin', pathToFileURL(origin).href);
    const commit = git(origin, 'rev-parse', 'HEAD~1');
    git(dependency, 'fetch', '-q', '--depth', '1', 'origin', commit);
    git(dependency, 'checkout', '-q', commit);
    expect(await nestedWork(parent)).toEqual([['web', 1, 'draft.ts']]);
    commitFile(dependency, 'fix.ts', 'fix\n');
    expect((await nestedWork(parent))[0]).toEqual(['dependency', 1, '']);
  });

  it('names a repository that git cannot read', async () => {
    const { parent } = workspace();
    // Before its first commit, with names that the usual empty tree does not have.
    const staged = join(parent, 'sha256');
    mkdirSync(staged);
    git(staged, 'init', '-q', '--object-format=sha256');
    writeFileSync(join(staged, 'index.ts'), 'index\n');
    git(staged, 'add', '-A');
    writeFileSync(join(parent, 'web', '.git', 'index'), 'no index');
    // Where git finds no repository, it asks the one around it.
    initRepo(join(parent, 'broken'));
    writeFileSync(join(parent, 'broken', '.git', 'HEAD'), '');
    expect(await nestedWork(parent)).toEqual([
      ['broken', null],
      ['sha256', 0, 'index.ts'],
      ['web', null],
    ]);
  });

  it('looks inside the repositories it finds, and for a git dir that goes too', async () => {
    const { parent } = workspace();
    const web = join(parent, 'web');
    // Ignored by `web`, which so does not list it.
    commitFile(web, '.gitignore', 'vendor/\n');
    const lib = join(web, 'vendor', 'lib');
    initRepo(lib);
    commitFile(lib, 'lib.ts', 'lib\n');
    // Not ignored, which `web` lists as one untracked folder.
    initRepo(join(web, 'plugin'));
    commitFile(join(web, 'plugin'), 'plugin.ts', 'plugin\n');
    // The branches of a checkout beside its git dir, both in the worktree.
    git(parent, 'init', '-q', '--separate-git-dir', join(parent, 'app.git'), 'app');
    const app = join(parent, 'app');
    identify(app);
    commitFile(app, 'a.ts', 'a\n');
    // Its branches are those of `web`, which are counted there.
    git(web, 'worktree', 'add', '-q', '-b', 'fix', join(parent, 'web-fix'));
    expect(await nestedWork(parent)).toEqual([
      ['app', 1, ''],
      ['web', 2, 'draft.ts'],
      ['web/plugin', 1, ''],
      ['web/vendor/lib', 1, ''],
    ]);
  });

  it('runs no git in a repository a Docker agent could have made', async () => {
    const { parent } = workspace();
    const worktree = join(parent, '..', 'worktree');
    git(parent, 'worktree', 'add', '-q', '-b', 'task', worktree);
    const app = join(worktree, 'app');
    initRepo(app);
    commitFile(app, 'a.ts', 'a\n');
    markSandboxedWorktree(worktree);
    try {
      expect(await nestedWork(worktree)).toEqual([['app', null]]);
    } finally {
      forgetSandboxedWorktree(worktree);
    }
  });

  it('are no change of the worktree before a close', async () => {
    const { parent } = workspace();
    const changed = async () =>
      (await getWorktreeStatus(parent, 'main', true)).has_uncommitted_changes;
    git(parent, 'checkout', '-q', '--', 'readme.md');
    initRepo(join(parent, 'apps', 'new'));
    // Git quotes such a name.
    initRepo(join(parent, 'apps', 'café'));
    symlinkSync(join(parent, 'web'), join(parent, 'linked'));
    expect(git(parent, 'status', '--porcelain')).toContain('?? apps/');
    expect(await changed()).toBe(false);
    writeFileSync(join(parent, 'apps', 'readme.md'), 'new\n');
    expect(await changed()).toBe(true);
  });

  it('includes repos symlinked in by a link the parent commits', async () => {
    const root = mkdtempSync(join(tmpdir(), 'nested-repos-'));
    directories.push(root);
    const sibling = join(root, 'sibling');
    initRepo(sibling);
    commitFile(sibling, 'app.ts', 'app\n');
    writeFileSync(join(sibling, 'app.ts'), 'app\nedited\n');
    const parent = join(root, 'parent');
    initRepo(parent);
    symlinkSync(sibling, join(parent, 'sibling'));
    git(parent, 'add', 'sibling');
    git(parent, 'commit', '-m', 'link sibling');

    expect(await findNestedRepos(parent)).toEqual([
      { name: 'sibling', branch: 'main', linked: true },
    ]);
    expect((await getChangedFilesWithNested(parent)).map((file) => file.path)).toEqual([
      'sibling/app.ts',
    ]);
  });

  it('lists nested committed and uncommitted changes under their folder', async () => {
    const { parent } = workspace();
    const files = await getChangedFilesWithNested(parent);
    expect(files.map((file) => [file.path, file.committed])).toEqual([
      ['readme.md', false],
      ['api/login.ts', true],
      ['api/server.ts', false],
      ['web/draft.ts', false],
    ]);
  });

  it('lists only uncommitted nested changes in the uncommitted view', async () => {
    const { parent } = workspace();
    const files = await getUncommittedChangedFilesWithNested(parent);
    expect(files.map((file) => file.path)).toEqual(['readme.md', 'api/server.ts', 'web/draft.ts']);
  });

  it('prefixes nested paths in the combined diffs', async () => {
    const { parent } = workspace();
    const all = await getAllFileDiffsWithNested(parent);
    expect(all).toContain('diff --git a/readme.md b/readme.md');
    expect(all).toContain('diff --git a/api/login.ts b/api/login.ts');
    expect(all).toContain('+++ b/api/server.ts');
    expect(all).toContain('diff --git a/web/draft.ts b/web/draft.ts');

    const uncommitted = await getUncommittedFileDiffsWithNested(parent);
    expect(uncommitted).toContain('diff --git a/api/server.ts b/api/server.ts');
    expect(uncommitted).not.toContain('api/login.ts');
  });

  it('reads a nested file diff from the repo that owns it', async () => {
    const { parent } = workspace();
    const result = await getFileDiffWithNested(parent, 'api/server.ts');
    expect(result.oldContent).toBe('one\n');
    expect(result.newContent).toBe('one\ntwo\n');
  });

  it('leaves projects without nested repos unchanged', async () => {
    const root = mkdtempSync(join(tmpdir(), 'nested-repos-'));
    directories.push(root);
    initRepo(root);
    commitFile(root, 'a.ts', 'a\n');
    writeFileSync(join(root, 'a.ts'), 'a\nb\n');
    expect(await findNestedRepos(root)).toEqual([]);
    expect((await getChangedFilesWithNested(root)).map((file) => file.path)).toEqual(['a.ts']);
  });
});

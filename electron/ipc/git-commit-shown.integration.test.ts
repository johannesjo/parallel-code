import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { commitAll, getUncommittedChangedFiles } from './git.js';
import { UNSEEN_FILES_ERROR } from '../shared/commit-errors.js';
import { injectSubTaskPreamble, SUB_TASK_MODE_PREAMBLE } from '../mcp/preamble.js';

// A cloud handoff commits the worktree and pushes it: a file the user was not
// shown must not be published with it.

const directories: string[] = [];
const originalPath = process.env.PATH;

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

/** A repository with one commit, as a task's worktree may hold or link to. */
function nestedRepo(at: string): void {
  mkdirSync(at, { recursive: true });
  git(at, 'init', '-q');
  writeFileSync(join(at, 'x'), 'x\n');
  git(at, 'add', 'x');
  git(at, '-c', 'user.email=t@e.test', '-c', 'user.name=T', 'commit', '-qm', 'x');
}

/** A git on PATH that runs `script` before handing each call to the real one. */
function fakeGit(script: string): void {
  const bin = mkdtempSync(join(tmpdir(), 'fake-git-'));
  directories.push(bin);
  const realGit = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  writeFileSync(join(bin, 'git'), `#!/bin/sh\n${script}\nexec "${realGit}" "$@"\n`);
  chmodSync(join(bin, 'git'), 0o755);
  process.env.PATH = `${bin}${delimiter}${originalPath ?? ''}`;
}

function repo(): string {
  const root = mkdtempSync(join(tmpdir(), 'commit-shown-'));
  directories.push(root);
  git(root, 'init', '-b', 'main');
  git(root, 'config', 'user.email', 'test@example.test');
  git(root, 'config', 'user.name', 'Test');
  git(root, 'config', 'commit.gpgsign', 'false');
  writeFileSync(join(root, 'app.ts'), 'one\n');
  git(root, 'add', '.');
  git(root, 'commit', '-m', 'base');
  writeFileSync(join(root, 'app.ts'), 'two\n');
  writeFileSync(join(root, 'seen.ts'), 'new\n');
  return root;
}

const committed = (root: string) =>
  git(root, 'show', '--name-only', '--format=', 'HEAD').trim().split('\n').sort();

afterEach(() => {
  process.env.PATH = originalPath;
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('commitAll with the files a person saw', () => {
  it('commits the changes and the files shown', async () => {
    const root = repo();
    await commitAll(root, 'handoff', ['seen.ts']);
    expect(committed(root)).toEqual(['app.ts', 'seen.ts']);
  });

  it('refuses, staging nothing, when a file was not shown', async () => {
    const root = repo();
    writeFileSync(join(root, '.env'), 'TOKEN=1\n');
    await expect(commitAll(root, 'handoff', ['seen.ts'])).rejects.toThrow(
      `${UNSEEN_FILES_ERROR}: .env`,
    );
    expect(git(root, 'diff', '--cached', '--name-only')).toBe('');
    expect(git(root, 'log', '--format=%s', '-1').trim()).toBe('base');
  });

  it('refuses to commit the conflict markers of an unfinished merge', async () => {
    const root = repo();
    git(root, 'commit', '-am', 'ours');
    git(root, 'switch', '-c', 'theirs', 'HEAD~1');
    writeFileSync(join(root, 'app.ts'), 'three\n');
    git(root, 'commit', '-am', 'theirs');
    expect(() => git(root, 'merge', 'main')).toThrow();
    await expect(commitAll(root, 'handoff', ['app.ts', 'seen.ts'])).rejects.toThrow(
      'Resolve the merge conflicts in app.ts first',
    );
    expect(git(root, 'log', '--format=%s', '-1').trim()).toBe('theirs');
    expect(git(root, 'status', '--porcelain', '--', 'app.ts').trim()).toBe('UU app.ts');

    // Resolved by hand; git still lists the file as unmerged, as nothing staged it.
    writeFileSync(join(root, 'app.ts'), 'two and three\n');
    await commitAll(root, 'handoff', ['app.ts', 'seen.ts']);
    expect(git(root, 'show', 'HEAD:app.ts')).toBe('two and three\n');
    expect(git(root, 'rev-list', '--parents', '-1', 'HEAD').trim().split(' ')).toHaveLength(3);
  });

  it.each([
    ['of another length', 'conflict-marker-size=32', 'utf8'],
    ['in UTF-16', 'working-tree-encoding=UTF-16LE', 'utf16le'],
  ] as const)('refuses conflict markers %s', async (_, attribute, encoding) => {
    const root = repo();
    const write = (text: string) =>
      writeFileSync(join(root, 'notes.txt'), Buffer.from(text, encoding));
    const commit = (message: string) => {
      git(root, 'add', '-A');
      git(root, 'commit', '-m', message);
    };
    writeFileSync(join(root, '.gitattributes'), `notes.txt ${attribute}\n`);
    write('base\n');
    commit('files');
    git(root, 'switch', '-c', 'task');
    write('task\n');
    commit('task');
    git(root, 'switch', 'main');
    write('main\n');
    commit('main');
    git(root, 'switch', 'task');
    expect(() => git(root, 'merge', 'main')).toThrow();
    await expect(commitAll(root, 'done')).rejects.toThrow(
      'Resolve the merge conflicts in notes.txt first',
    );
  });

  it.each(['true', 'input', 'false'])(
    'does not take its own line endings for a settled conflict (core.autocrlf %s)',
    async (autocrlf) => {
      const root = repo();
      git(root, 'config', 'core.autocrlf', 'false');
      const write = (text: string) => writeFileSync(join(root, 'win.txt'), text);
      const commit = (message: string) => {
        git(root, 'add', '-A');
        git(root, 'commit', '-m', message);
      };
      write('base\r\n');
      commit('files');
      git(root, 'switch', '-c', 'task');
      write('task\r\n');
      commit('task');
      git(root, 'switch', 'main');
      rmSync(join(root, 'win.txt'));
      commit('main');
      git(root, 'switch', 'task');
      git(root, 'config', 'core.autocrlf', autocrlf);
      expect(() => git(root, 'merge', 'main')).toThrow();
      await expect(commitAll(root, 'done')).rejects.toThrow(
        'Resolve the merge conflicts in win.txt first',
      );
    },
  );

  // Git writes no markers into these. Staged as they are, they would settle the merge without a
  // word: the base's newer image lost, the file it deleted back.
  it('refuses to settle conflicts git could not mark, until someone picks a version', async () => {
    const root = repo();
    const write = (files: Record<string, string>) => {
      for (const [file, text] of Object.entries(files)) writeFileSync(join(root, file), text);
    };
    const commit = (message: string) => {
      git(root, 'add', '-A');
      git(root, 'commit', '-m', message);
    };
    write({ '.gitattributes': 'app.lock -merge\n', 'app.lock': 'base\n' });
    write({ 'logo.png': 'A\0base\n', 'kept.ts': 'base\n', 'dropped.ts': 'base\n' });
    commit('files');
    git(root, 'switch', '-c', 'task');
    write({ 'app.lock': 'task\n', 'logo.png': 'A\0task\n', 'kept.ts': 'task\n' });
    rmSync(join(root, 'dropped.ts'));
    commit('task');
    git(root, 'switch', 'main');
    write({ 'app.lock': 'main\n', 'logo.png': 'A\0main\n', 'dropped.ts': 'main\n' });
    rmSync(join(root, 'kept.ts'));
    commit('main');
    git(root, 'switch', 'task');
    expect(() => git(root, 'merge', 'main')).toThrow();

    const refusal = (files: string, them: 'it' | 'them') =>
      `Resolve the merge conflicts in ${files} first. ` +
      `To keep ${files} unchanged, stage ${them} with "git add"`;
    await expect(commitAll(root, 'done')).rejects.toThrow(
      refusal('app.lock, dropped.ts, kept.ts, logo.png', 'them'),
    );
    expect(git(root, 'log', '--format=%s', '-1').trim()).toBe('task');
    expect(git(root, 'ls-files', '-u')).not.toBe('');

    // Taking the other side, writing a file anew or deleting it settles it, staged or not.
    git(root, 'checkout', '--theirs', 'logo.png');
    write({ 'app.lock': 'both\n' });
    rmSync(join(root, 'dropped.ts'));
    await expect(commitAll(root, 'done')).rejects.toThrow(refusal('kept.ts', 'it'));
    // So does staging what git left.
    git(root, 'add', 'kept.ts');
    await commitAll(root, 'done');
    expect(git(root, 'show', 'HEAD:logo.png')).toBe('A\0main\n');
    expect(git(root, 'ls-tree', '--name-only', 'HEAD').trim().split('\n')).toEqual([
      '.gitattributes',
      'app.lock',
      'app.ts',
      'kept.ts',
      'logo.png',
      'seen.ts',
    ]);
    expect(git(root, 'rev-list', '--parents', '-1', 'HEAD').trim().split(' ')).toHaveLength(3);
  });

  // Git would store a bare link to a commit only that folder has. With the files counted as
  // committed, a merge that deletes the worktree would delete the only copy without a word.
  it.each([
    // The task's changes list a top-level repository's own files, never the folder.
    ['sibling', 'sibling/x'],
    ['libs/deep', 'libs/deep/'],
    ['libs/unseen', 'seen.ts'],
  ])('leaves the repository %s out, neither refused nor committed', async (folder, shown) => {
    const root = repo();
    mkdirSync(join(root, 'libs'));
    writeFileSync(join(root, 'libs', 'keep.ts'), 'keep\n');
    nestedRepo(join(root, folder));
    await commitAll(root, 'handoff', ['seen.ts', 'libs/keep.ts', shown]);
    expect(committed(root)).toEqual(['app.ts', 'libs/keep.ts', 'seen.ts']);
    expect(git(root, 'status', '--porcelain').trim()).toBe(`?? ${folder}/`);
  });

  it('does not mind new files that were staged and are gone again', async () => {
    const root = repo();
    mkdirSync(join(root, 'tmp'));
    writeFileSync(join(root, 'tmp', 'a.ts'), 'a\n');
    writeFileSync(join(root, 'tmp.ts'), 'tmp\n');
    git(root, 'add', '-A');
    rmSync(join(root, 'tmp.ts'));
    rmSync(join(root, 'tmp'), { recursive: true });
    writeFileSync(join(root, 'tmp'), 'now a file\n');
    await commitAll(root, 'done', ['app.ts', 'seen.ts', 'tmp']);
    expect(committed(root)).toEqual(['app.ts', 'seen.ts', 'tmp']);
  });

  it('commits without the rules the app gives a sub-task, which it keeps', async () => {
    const root = repo();
    const inject = (agentCommand: string) =>
      injectSubTaskPreamble({ worktreePath: root, agentCommand, queue: new Map() });
    writeFileSync(join(root, '.agent.md'), '');
    git(root, 'add', '.agent.md');
    git(root, 'commit', '-qm', 'an empty file');
    writeFileSync(join(root, 'AGENTS.md'), 'project\n');
    for (const agent of ['codex', 'gemini', 'copilot']) await inject(agent);
    git(root, 'add', '-A');
    await commitAll(root, 'done', ['seen.ts', 'AGENTS.md']);
    expect(committed(root)).toEqual(['AGENTS.md', 'app.ts', 'seen.ts']);
    expect(git(root, 'show', 'HEAD:AGENTS.md')).toBe('project\n');
    expect(git(root, 'show', 'HEAD:.agent.md')).toBe('');
    for (const file of ['AGENTS.md', 'GEMINI.md', '.agent.md'])
      expect(readFileSync(join(root, file), 'utf8')).toContain(SUB_TASK_MODE_PREAMBLE);
    expect(await getUncommittedChangedFiles(root)).toEqual([]);
  });

  it('leaves a repository out that is staged already, but not a submodule', async () => {
    const root = repo();
    nestedRepo(join(root, 'sibling'));
    nestedRepo(join(root, 'libs', 'deep'));
    git(root, 'add', '-A');
    // Set up where it is, it keeps its git dir, as a repository of its own does.
    nestedRepo(join(root, 'module'));
    git(root, 'submodule', 'add', '-q', 'https://e.test/module.git', './module');
    const shown = ['seen.ts', '.gitmodules', 'module', 'libs/deep'];
    await commitAll(root, 'handoff', shown);
    expect(committed(root)).toEqual(['.gitmodules', 'app.ts', 'module', 'seen.ts']);
    expect(git(root, 'status', '--porcelain').trim()).toBe('?? libs/\n?? sibling/');
  });

  it.skipIf(process.platform === 'win32')(
    'commits a link below the top level like any file, also one to a repository',
    async () => {
      const root = repo();
      const other = mkdtempSync(join(tmpdir(), 'commit-shown-other-'));
      directories.push(other);
      nestedRepo(other);
      mkdirSync(join(root, 'libs'));
      symlinkSync(other, join(root, 'libs', 'other'));
      await commitAll(root, 'handoff', ['seen.ts', 'libs/other']);
      expect(committed(root)).toEqual(['app.ts', 'libs/other', 'seen.ts']);
    },
  );

  it('answers with the paths the commit changes, both names of a moved file', async () => {
    const root = repo();
    git(root, 'mv', 'app.ts', 'moved.ts');
    expect((await commitAll(root, 'move', ['seen.ts', 'moved.ts'])).sort()).toEqual([
      'app.ts',
      'moved.ts',
      'seen.ts',
    ]);
  });

  it('says why git found nothing to commit, which it does not count as an error text', async () => {
    const root = repo();
    await commitAll(root, 'all', ['seen.ts']);
    nestedRepo(join(root, 'libs'));
    await expect(commitAll(root, 'none', ['libs/x'])).rejects.toThrow(
      /nothing added to commit but untracked files present/,
    );
  });

  it.skipIf(process.platform === 'win32')('takes a commit hook that prints a lot', async () => {
    const root = repo();
    const hook = join(root, '.git', 'hooks', 'pre-commit');
    mkdirSync(join(root, '.git', 'hooks'), { recursive: true });
    writeFileSync(hook, '#!/bin/sh\nhead -c 1500000 /dev/zero | tr "\\0" "x"\n');
    chmodSync(hook, 0o755);
    await commitAll(root, 'handoff', ['seen.ts']);
    expect(committed(root)).toEqual(['app.ts', 'seen.ts']);
  });

  it.skipIf(process.platform === 'win32')(
    'leaves a linked repository out, neither refused nor committed',
    async () => {
      const root = repo();
      const other = mkdtempSync(join(tmpdir(), 'commit-shown-other-'));
      directories.push(other);
      nestedRepo(other);
      symlinkSync(other, join(root, 'linked'));
      await commitAll(root, 'handoff', ['seen.ts']);
      expect(committed(root)).toEqual(['app.ts', 'seen.ts']);
      expect(git(root, 'status', '--porcelain', '--', 'linked').trim()).toBe('?? linked');
    },
  );

  it('refuses a new file staged before it was shown, and leaves it staged', async () => {
    const root = repo();
    writeFileSync(join(root, '.env'), 'TOKEN=1\n');
    git(root, 'add', '.env');
    await expect(commitAll(root, 'handoff', ['app.ts', 'seen.ts'])).rejects.toThrow(
      `${UNSEEN_FILES_ERROR}: .env`,
    );
    expect(git(root, 'diff', '--cached', '--name-only').trim()).toBe('.env');
    expect(git(root, 'log', '--format=%s', '-1').trim()).toBe('base');
  });

  // The fake git is a POSIX shell script.
  it.skipIf(process.platform === 'win32').each([
    ['new', false],
    ['staged once and gone since', true],
  ])('unstages and refuses a file that appears while it stages (%s)', async (_, stagedOnce) => {
    const root = repo();
    if (stagedOnce) {
      writeFileSync(join(root, 'late.txt'), 'early\n');
      git(root, 'add', 'late.txt');
      rmSync(join(root, 'late.txt'));
    }
    fakeGit('if [ "$1" = add ]; then echo late > late.txt; fi');

    await expect(commitAll(root, 'handoff', ['seen.ts'])).rejects.toThrow(
      `${UNSEEN_FILES_ERROR}: late.txt`,
    );
    process.env.PATH = originalPath;
    expect(git(root, 'status', '--porcelain', '--', 'late.txt').trim()).toBe('?? late.txt');
    expect(git(root, 'log', '--format=%s', '-1').trim()).toBe('base');
  });
  it.skipIf(process.platform === 'win32')(
    'refuses a file that appears while it stages, even when it cannot unstage it',
    async () => {
      const root = repo();
      fakeGit(
        'if [ "$1" = add ]; then echo late > late.txt; fi\nif [ "$2" = reset ]; then exit 1; fi',
      );
      await expect(commitAll(root, 'handoff', ['seen.ts'])).rejects.toThrow(
        `${UNSEEN_FILES_ERROR}: late.txt`,
      );
      process.env.PATH = originalPath;
      // Still staged, and refused again at the next try.
      expect(git(root, 'diff', '--cached', '--name-only')).toContain('late.txt');
      await expect(commitAll(root, 'handoff', ['seen.ts'])).rejects.toThrow(
        `${UNSEEN_FILES_ERROR}: late.txt`,
      );
      expect(git(root, 'log', '--format=%s', '-1').trim()).toBe('base');
    },
  );
});

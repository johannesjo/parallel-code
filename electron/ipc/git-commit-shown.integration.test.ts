import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { commitAll } from './git.js';
import { UNSEEN_FILES_ERROR } from '../shared/commit-errors.js';

// A cloud handoff commits the worktree and pushes it: a file the user was not
// shown must not be published with it.

const directories: string[] = [];
const originalPath = process.env.PATH;

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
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

describe('commitAll with the untracked files a person saw', () => {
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

  it('reads a repository shown as a folder as the folder staged', async () => {
    const root = repo();
    mkdirSync(join(root, 'nested'));
    git(join(root, 'nested'), 'init', '-q');
    writeFileSync(join(root, 'nested', 'x'), 'x\n');
    git(join(root, 'nested'), '-c', 'user.email=t@e.test', '-c', 'user.name=T', 'add', 'x');
    git(
      join(root, 'nested'),
      '-c',
      'user.email=t@e.test',
      '-c',
      'user.name=T',
      'commit',
      '-qm',
      'x',
    );
    await commitAll(root, 'handoff', ['seen.ts', 'nested/']);
    expect(committed(root)).toEqual(['app.ts', 'nested', 'seen.ts']);
  });

  // The fake git is a POSIX shell script.
  it.skipIf(process.platform === 'win32')(
    'unstages and refuses a file that appears while it stages',
    async () => {
      const root = repo();
      const bin = mkdtempSync(join(tmpdir(), 'fake-git-'));
      directories.push(bin);
      const realGit = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
      writeFileSync(
        join(bin, 'git'),
        `#!/bin/sh\nif [ "$1" = add ]; then echo late > late.txt; fi\nexec "${realGit}" "$@"\n`,
      );
      chmodSync(join(bin, 'git'), 0o755);
      process.env.PATH = `${bin}${delimiter}${originalPath ?? ''}`;

      await expect(commitAll(root, 'handoff', ['seen.ts'])).rejects.toThrow(
        `${UNSEEN_FILES_ERROR}: late.txt`,
      );
      process.env.PATH = originalPath;
      expect(git(root, 'status', '--porcelain', '--', 'late.txt').trim()).toBe('?? late.txt');
      expect(git(root, 'log', '--format=%s', '-1').trim()).toBe('base');
    },
  );
});

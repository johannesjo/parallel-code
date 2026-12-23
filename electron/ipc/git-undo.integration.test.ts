// Integration test against real git.
import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { unstash } from './git-undo.js';

const folders: string[] = [];

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trimEnd();

afterEach(() => {
  for (const folder of folders.splice(0)) fs.rmSync(folder, { recursive: true, force: true });
});

describe('unstash', () => {
  it('leaves a new file alone that is in the way of a change to a file of that name', async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'git-undo-'));
    folders.push(cwd);
    const file = path.join(cwd, 'plan.md');
    git(cwd, 'init', '-b', 'main');
    git(cwd, 'config', 'user.email', 'test@example.test');
    git(cwd, 'config', 'user.name', 'Test');
    git(cwd, 'commit', '--allow-empty', '-m', 'empty');
    git(cwd, 'checkout', '-b', 'task');
    fs.writeFileSync(file, 'committed\n');
    git(cwd, 'add', '.');
    git(cwd, 'commit', '-m', 'plan');
    fs.appendFileSync(file, 'changed\n');
    git(cwd, 'stash', 'push', '-m', 'mine');
    git(cwd, 'checkout', 'main');
    fs.writeFileSync(file, 'someone else’s\n');

    // Git before 2.35 writes its version beside the file, and calls that one a conflict.
    expect(await unstash(cwd, { message: 'mine' })).toContain('saved in the stash');

    expect(fs.readFileSync(file, 'utf8')).toBe('someone else’s\n');
    expect(git(cwd, 'status', '--porcelain')).toBe('?? plan.md');
    expect(git(cwd, 'stash', 'list', '--format=%s')).toBe('On task: mine');
  });
});

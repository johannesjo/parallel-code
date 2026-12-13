// Windows has no flag that refuses a link at open: Node leaves O_NOFOLLOW and
// O_NONBLOCK undefined there, so an open follows a link to its target. These
// run the board's link checks with both flags gone, as they are on Windows.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

vi.mock('fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('fs')>();
  const constants = {
    ...real.constants,
    O_NOFOLLOW: undefined,
    O_NONBLOCK: undefined,
  } as unknown as typeof real.constants;
  return { ...real, constants, default: { ...real, constants } };
});

const { mergeTask } = await import('./git.js');
const { readKanbanBoard } = await import('./kanban.js');

let base: string;

function run(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' });
}

beforeAll(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'board-link-'));
});

afterAll(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

/** A repo whose task branch has work to merge, and a board linked to a host file. */
function repoWithLinkedBoard(): { root: string; link: string; secret: string } {
  const root = fs.mkdtempSync(path.join(base, 'repo-'));
  run(root, ['init', '-b', 'main']);
  run(root, ['config', 'user.email', 'test@test.local']);
  run(root, ['config', 'user.name', 'Test']);
  run(root, ['config', 'commit.gpgsign', 'false']);
  fs.writeFileSync(path.join(root, 'README.md'), 'hello\n');
  run(root, ['add', '.']);
  run(root, ['commit', '-m', 'initial']);
  run(root, ['checkout', '-b', 'task/a']);
  fs.writeFileSync(path.join(root, 'feature.txt'), 'work\n');
  run(root, ['add', '.']);
  run(root, ['commit', '-m', 'work']);
  run(root, ['checkout', 'main']);
  const secret = path.join(base, `secret-${path.basename(root)}.txt`);
  fs.writeFileSync(secret, 'host secret\n');
  const link = path.join(root, 'KANBAN.md');
  fs.symlinkSync(secret, link);
  return { root, link, secret };
}

describe.skipIf(process.platform === 'win32')(
  'a linked board, with no flag to refuse links',
  () => {
    it('is not read through when the board view loads it', () => {
      const { root } = repoWithLinkedBoard();
      expect(() => readKanbanBoard(root)).toThrow(/not a regular file/);
    });

    it('stays a link through a merge, and its target never lands in the worktree', async () => {
      const { root, link, secret } = repoWithLinkedBoard();
      await mergeTask(root, 'task/a', false, null, false, 'main', undefined, undefined, true);
      expect(fs.existsSync(path.join(root, 'feature.txt'))).toBe(true);
      expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
      expect(fs.readlinkSync(link)).toBe(secret);
    });
  },
);

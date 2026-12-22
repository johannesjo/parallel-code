// Integration test against real git: a document workspace or a direct task changes the same main
// checkout a finishing task merges into. The app's own changes wait for the merge, and undoing a
// merge leaves alone what an agent or an editor wrote there meanwhile.
import { afterEach, expect, it, vi } from 'vitest';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { readAnnotations, saveAnnotation } from '../documents/annotations.js';
import { commitDocumentEdits, writeDocumentBlock } from '../documents/runs.js';
import { checkoutBranch, commitAll, mergeTask } from './git.js';
import { withRepoLock } from './git-worktree.js';

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
}

const SPEC = '# Spec\n\nOld text.\n';
const gitFile = (root: string, name: string) => path.join(root, '.git', name).replace(/\\/g, '/');

/**
 * A project whose task branch changes app.js, adds new.js and removes old.js. Its commit hook
 * holds the merge's commit until it is released, then runs `hookEnd`.
 */
function repo(hookEnd = 'exit 0'): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'repo-lock-it-'));
  roots.push(root);
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.email', 'test@test.local');
  git(root, 'config', 'user.name', 'Test');
  git(root, 'config', 'commit.gpgsign', 'false');
  fs.writeFileSync(path.join(root, 'app.js'), 'let a = 1;\n');
  fs.writeFileSync(path.join(root, 'old.js'), 'let old;\n');
  fs.writeFileSync(path.join(root, 'spec.md'), SPEC);
  fs.mkdirSync(path.join(root, '.parallel'));
  fs.writeFileSync(
    path.join(root, '.parallel', 'annotations.json'),
    '{"version":1,"annotations":[]}\n',
  );
  git(root, 'add', '.');
  git(root, 'commit', '-qm', 'Initial');
  git(root, 'branch', 'other');
  git(root, 'checkout', '-q', '-b', 'task/x');
  fs.writeFileSync(path.join(root, 'app.js'), 'let a = 2;\n');
  fs.writeFileSync(path.join(root, 'new.js'), 'let b;\n');
  fs.rmSync(path.join(root, 'old.js'));
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'Task work');
  git(root, 'checkout', '-q', 'main');
  fs.writeFileSync(
    path.join(root, '.git', 'hooks', 'pre-commit'),
    [
      '#!/bin/sh',
      `[ -e "${gitFile(root, 'held')}" ] && exit 0`,
      `: > "${gitFile(root, 'held')}"`,
      `while [ ! -e "${gitFile(root, 'release')}" ]; do sleep 0.05; done`,
      hookEnd,
      '',
    ].join('\n'),
    { mode: 0o755 },
  );
  return root;
}

/** Runs `act` while the merge waits in its commit hook, then lets both finish. */
async function duringMerge(root: string, act: () => Promise<unknown>): Promise<string> {
  const merge = mergeTask(root, 'task/x', true, 'Task X', false, 'main').then(
    () => 'merged',
    (error: Error) => error.message,
  );
  await vi.waitFor(() => expect(fs.existsSync(gitFile(root, 'held'))).toBe(true), 5000);
  const acting = act();
  // Time enough for an operation that does not wait to get in between.
  await new Promise((resolve) => setTimeout(resolve, 400));
  fs.writeFileSync(gitFile(root, 'release'), '');
  const outcome = await merge;
  await acting;
  return outcome;
}

const TASK_FILES = 'app.js, new.js, old.js';

/** Each commit on main, newest first, with the files it changed. */
function history(root: string): string[] {
  const shas = git(root, 'rev-list', 'main').split('\n').slice(0, -1);
  return shas.map((sha) => {
    const files = git(root, 'show', '--format=', '--name-only', sha).split('\n').join(', ');
    return `${git(root, 'show', '-s', '--format=%s', sha)}: ${files}`;
  });
}

const rewriteSpec = (root: string) =>
  writeDocumentBlock(root, {
    documentPath: 'spec.md',
    expectedContent: SPEC,
    startOffset: SPEC.indexOf('Old'),
    endOffset: SPEC.length,
    replacement: 'New text.\n',
  });

it('commits a document edit after the merge, without the task’s changes', async () => {
  const root = repo();
  const outcome = await duringMerge(root, () =>
    Promise.all([rewriteSpec(root), commitDocumentEdits(root)]),
  );
  expect(outcome).toBe('merged');
  expect(history(root)).toEqual(['Manual edits: spec.md', `Task X: ${TASK_FILES}`]);
});

it('keeps a document edit and a comment when the merge fails and is undone', async () => {
  const root = repo('exit 1');
  const comment = {
    id: '11111111-1111-4111-8111-111111111111',
    kind: 'note',
    anchor: {
      path: 'spec.md',
      startLine: 3,
      endLine: 3,
      quote: 'Old text.',
      prefix: '',
      suffix: '',
    },
    text: 'Too vague',
  };
  const outcome = await duringMerge(root, () =>
    Promise.all([rewriteSpec(root), saveAnnotation(root, comment)]),
  );
  expect(outcome).toContain('Commit failed');
  expect(fs.readFileSync(path.join(root, 'spec.md'), 'utf8')).toContain('New text.');
  expect(readAnnotations(root).map((a) => a.text)).toEqual(['Too vague']);
});

it('commits a direct task’s files after the merge, without the finished task’s', async () => {
  const root = repo();
  const outcome = await duringMerge(root, () => {
    fs.writeFileSync(path.join(root, 'direct.txt'), 'direct\n');
    return commitAll(root, 'Direct task');
  });
  expect(outcome).toBe('merged');
  expect(history(root)).toEqual(['Direct task: direct.txt', `Task X: ${TASK_FILES}`]);
});

it('switches branches only once the merge has landed', async () => {
  const root = repo();
  const outcome = await duringMerge(root, () => checkoutBranch(root, 'other'));
  expect(outcome).toBe('merged');
  expect(history(root)).toEqual([`Task X: ${TASK_FILES}`]);
  expect(git(root, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('other');
  expect(git(root, 'status', '--porcelain')).toBe('');
});

it.each([
  ['refuses', 'exit 1'],
  ['reformats a file and refuses', 'echo "let a = 2" > app.js; exit 1'],
  ['stages a reformatted file and refuses', 'echo "let a = 2" > app.js; git add app.js; exit 1'],
])('undoes only the merge when the commit hook %s', async (_what, hookEnd) => {
  const root = repo(hookEnd);
  // An agent working in the checkout, which takes no lock.
  const outcome = await duringMerge(root, async () => {
    fs.writeFileSync(path.join(root, 'spec.md'), 'Agent edit\n');
    fs.writeFileSync(path.join(root, 'agent.txt'), 'Agent file\n');
  });
  expect(outcome).toContain('Commit failed');
  expect(history(root)).toEqual([]);
  expect(git(root, 'status', '--porcelain').split('\n')).toEqual(['M spec.md', '?? agent.txt']);
  expect(fs.readFileSync(path.join(root, 'spec.md'), 'utf8')).toBe('Agent edit\n');
  expect(fs.readFileSync(path.join(root, 'app.js'), 'utf8')).toBe('let a = 1;\n');
  expect(fs.existsSync(gitFile(root, 'SQUASH_MSG'))).toBe(false);
});

it('runs calls for one folder in the order they were made', async () => {
  const root = repo();
  const order: number[] = [];
  const calls = Array.from({ length: 20 }, (_, i) => i);
  await Promise.all(calls.map((i) => withRepoLock(root, () => void order.push(i))));
  expect(order).toEqual(calls);
});

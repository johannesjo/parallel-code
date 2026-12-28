// Integration tests against real git: closing a task that has sub-tasks after the user linked
// its project to another folder, before the app restarted.
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { WorktreeRemoval } from '../shared/delegation-types.js';
import type { Coordinator } from './coordinator.js';
import { DelegationService } from './delegation.js';

let base: string;
let dir: string;

beforeAll(() => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'close-parent-it-')));
});

afterAll(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

beforeEach(() => {
  detachChildren.mockClear();
  dir = fs.mkdtempSync(path.join(base, 'case-'));
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
}

const WORKTREE = '.worktrees/task/one';
const branches = (root: string) => git(root, 'branch', '--list', '--format=%(refname:short)');

/** A repository whose branch `task/one` is checked out where the app puts a task's worktree. */
function makeRepo(name: string): string {
  const root = path.join(dir, name);
  fs.mkdirSync(root);
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.email', 'test@test.local');
  git(root, 'config', 'user.name', 'Test');
  git(root, 'config', 'commit.gpgsign', 'false');
  git(root, 'commit', '-q', '--allow-empty', '-m', `initial of ${name}`);
  git(root, 'worktree', 'add', '-q', '-b', 'task/one', WORKTREE);
  return root;
}

const detachChildren = vi.fn(() => ['child']);

const removalIn = (projectRoot: string, worktreeRoot = projectRoot): WorktreeRemoval => ({
  projectRoot,
  worktreePath: path.join(worktreeRoot, WORKTREE),
  deleteBranch: true,
});

async function serviceWithParent(projectRoot: string): Promise<DelegationService> {
  const coordinator = {
    detachChildren,
    deregisterCoordinator: vi.fn(),
  } as unknown as Coordinator;
  const service = new DelegationService({
    coordinator: async () => coordinator,
    currentCoordinator: () => coordinator,
    prepareParent: async () => undefined,
    sessions: () => [],
    changed: vi.fn(),
    persist: vi.fn(),
    createIndependent: vi.fn(),
    importWorktree: vi.fn(),
    confirmCrossProjectRead: vi.fn(),
    confirmCrossProjectCreate: vi.fn(),
  });
  await service.register({
    taskId: 'parent',
    name: 'Parent',
    projectId: 'project',
    projectRoot,
    worktreePath: path.join(projectRoot, WORKTREE),
    branchName: 'task/one',
    gitIsolation: 'worktree',
    agentCommand: 'claude',
    agentArgs: [],
    delegationParent: true,
  });
  return service;
}

it('deletes the worktree and branch where the project is now', async () => {
  const old = makeRepo('old');
  const service = await serviceWithParent(old);
  const moved = path.join(dir, 'moved');
  fs.renameSync(old, moved);

  await service.closeParent('parent', removalIn(moved));

  expect(fs.existsSync(path.join(moved, WORKTREE))).toBe(false);
  expect(branches(moved)).toBe('main');
});

it('deletes nothing and keeps the sub-tasks when the project is another repository now', async () => {
  const old = makeRepo('old');
  const other = makeRepo('other');
  const service = await serviceWithParent(old);
  fs.writeFileSync(path.join(old, WORKTREE, 'notes.txt'), 'uncommitted');

  await expect(service.closeParent('parent', removalIn(other, old))).rejects.toThrow(
    'belongs to another repository',
  );

  expect(fs.readFileSync(path.join(old, WORKTREE, 'notes.txt'), 'utf8')).toBe('uncommitted');
  expect(branches(old)).toBe('main\ntask/one');
  expect(branches(other)).toBe('main\ntask/one');
  expect(detachChildren).not.toHaveBeenCalled();
});

it('closes without its worktree when the user keeps it', async () => {
  const old = makeRepo('old');
  const service = await serviceWithParent(old);

  await expect(service.closeParent('parent', null)).resolves.toEqual({
    detachedChildIds: ['child'],
  });

  expect(fs.existsSync(path.join(old, WORKTREE))).toBe(true);
  expect(branches(old)).toBe('main\ntask/one');
});

it('answers null for a task that it does not know', async () => {
  const old = makeRepo('old');
  const service = await serviceWithParent(old);

  await expect(service.closeParent('unknown', removalIn(old))).resolves.toBeNull();

  expect(fs.existsSync(path.join(old, WORKTREE))).toBe(true);
});

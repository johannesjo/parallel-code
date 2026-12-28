import { execFileSync, type spawn } from 'child_process';
import { EventEmitter } from 'events';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { PassThrough } from 'stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildVerifyEnv,
  createVerificationRunner,
  validateVerifyCommand,
  VERIFY_COMMAND_MAX_LENGTH,
} from './verify.js';
import { getOwnedProcessRoots } from './process-owners.js';

const tmpDirs: string[] = [];

function tmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-verify-'));
  tmpDirs.push(dir);
  return dir;
}

/** A throwaway repo with one commit; returns its path and HEAD sha. */
function initRepo(): { repo: string; head: string } {
  const repo = tmpDir();
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: repo, stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim();
  git('init', '-q');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--allow-empty', '-q', '-m', 'init');
  return { repo, head: git('rev-parse', 'HEAD') };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const runner = () => createVerificationRunner({ shell: '/bin/sh' });

/** Alive and not a zombie: a killed orphan stays one where init never reaps it. */
function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  if (process.platform !== 'linux') return true;
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    return stat.charAt(stat.lastIndexOf(')') + 2) !== 'Z';
  } catch {
    return false;
  }
}

describe('verification runner', () => {
  it('reports a passing command with its output and no git pin outside a checkout', async () => {
    const chunks: string[] = [];
    const run = await runner().start({
      taskId: 't1',
      key: 't1',
      worktreePath: tmpDir(),
      command: 'echo hello; exit 0',
      onOutput: (chunk) => chunks.push(chunk),
    });

    expect(run).toMatchObject({
      status: 'passed',
      exitCode: 0,
      headSha: null,
      dirty: false,
      command: 'echo hello; exit 0',
    });
    expect(run.outputTail).toContain('hello');
    expect(chunks.join('')).toContain('hello');
    expect(run.finishedAt).not.toBeNull();
  });

  it('keeps a character whole when the output splits it between two writes', async () => {
    const chunks: string[] = [];
    const run = await runner().start({
      taskId: 't1',
      key: 'utf8',
      worktreePath: tmpDir(),
      // é is the two bytes \303\251: the pause has them arrive as two chunks.
      command: "printf 'caf\\303'; sleep 0.2; printf '\\251\\n'",
      onOutput: (chunk) => chunks.push(chunk),
    });

    expect(chunks.join('')).toBe('café\n');
    expect(run.outputTail).toContain('café');
  });

  it.skipIf(process.platform === 'win32')(
    'reports the result when the command leaves a server running, and stops that server',
    async () => {
      const dir = tmpDir();
      const pidFile = path.join(dir, 'server.pid');
      const run = await runner().start({
        taskId: 't1',
        key: 'leftover',
        worktreePath: dir,
        // The backgrounded server keeps the output pipes open after the shell
        // exits, and ignores SIGTERM, so only the SIGKILL that follows stops it.
        command: `sh -c 'trap "" TERM; echo $$ > ${pidFile}; exec sleep 30' & sleep 0.2; echo tests passed`,
      });

      expect(run.status).toBe('passed');
      expect(run.outputTail).toContain('tests passed');
      const pid = Number(fs.readFileSync(pidFile, 'utf8'));
      await vi.waitFor(() => expect(isRunning(pid)).toBe(false), { timeout: 6_000 });
    },
    10_000,
  );

  it('runs a low-priority command, and the processes it forks, below the rest of the task', async () => {
    const niceness = async (lowPriority: boolean) => {
      const run = await runner().start({
        taskId: 't1',
        key: 'nice',
        worktreePath: tmpDir(),
        // The forked `sh` reports its own niceness, inherited from the shell.
        command: `sh -c 'ps -o nice= -p $$'`,
        lowPriority,
      });
      expect(run.status).toBe('passed');
      return Number(run.outputTail.trim());
    };

    // On macOS the rest of the task runs lower than the app as well.
    const task = await niceness(false);
    expect(task).toBeGreaterThanOrEqual(os.getPriority());
    expect(await niceness(true)).toBeGreaterThan(task);
  });

  it.each(['dirty', 'new-head'] as const)(
    'holds queued automatic checks when the tree becomes %s',
    async (change) => {
      const { repo, head } = initRepo();
      const r = createVerificationRunner({ shell: '/bin/sh', maxConcurrent: 1 });
      let started: (() => void) | undefined;
      const ready = new Promise<void>((resolve) => {
        started = resolve;
      });
      const blocker = r.start({
        taskId: 't1',
        key: 'blocker',
        worktreePath: repo,
        command: 'echo ready; sleep 30',
        onOutput: () => started?.(),
      });
      await ready;
      const queued = r.start({
        taskId: 't1',
        key: 'evidence',
        worktreePath: repo,
        command: 'echo executed',
        expectedHeadSha: head,
      });
      if (change === 'dirty') fs.writeFileSync(path.join(repo, 'package.json'), '{}');
      else
        execFileSync(
          'git',
          ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--allow-empty', '-qm', 'next'],
          { cwd: repo, stdio: ['ignore', 'pipe', 'ignore'] },
        );
      r.cancel('blocker');
      await blocker;
      const held = await queued;
      expect(held.status).toBe('cancelled');
      expect(held.outputTail).toBe('');
      expect(held.message).toContain('worktree changed');
      const explicit = await r.start({
        taskId: 't1',
        key: 'manual',
        worktreePath: repo,
        command: 'echo explicit',
      });
      expect(explicit.status).toBe('passed');
    },
  );

  it('runs automatic checks when the expected commit is still clean', async () => {
    const { repo, head } = initRepo();
    const result = await runner().start({
      taskId: 't1',
      key: 'evidence',
      worktreePath: repo,
      command: 'echo checked',
      expectedHeadSha: head,
    });
    expect(result.status).toBe('passed');
    expect(result.outputTail).toContain('checked');
  });

  it('reports a failing command with its exit code and stderr', async () => {
    const run = await runner().start({
      taskId: 't1',
      key: 't1',
      worktreePath: tmpDir(),
      command: 'echo boom >&2; exit 3',
    });

    expect(run.status).toBe('failed');
    expect(run.exitCode).toBe(3);
    expect(run.outputTail).toContain('boom');
  });

  it('strips ANSI colour codes from the captured tail', async () => {
    const run = await runner().start({
      taskId: 't1',
      key: 't1',
      worktreePath: tmpDir(),
      command: "printf '\\033[31mred\\033[0m'",
    });

    expect(run.outputTail).toBe('red');
  });

  it('times out and kills the process tree', async () => {
    const run = await runner().start({
      taskId: 't1',
      key: 't1',
      worktreePath: tmpDir(),
      command: 'sleep 30',
      timeoutMs: 200,
    });

    expect(run.status).toBe('timed_out');
    expect(run.message).toBe('Timed out after 0 s.');
  });

  it('cancels a running command by key', async () => {
    const r = runner();
    const pending = r.start({
      key: 't1',
      taskId: 't1',
      worktreePath: tmpDir(),
      command: 'sleep 30',
    });
    await sleep(100);

    expect(r.isRunning('t1')).toBe(true);
    expect(r.cancel('t1')).toBe(true);
    const run = await pending;

    expect(run.status).toBe('cancelled');
    expect(r.isRunning('t1')).toBe(false);
    expect(r.cancel('t1')).toBe(false);
  });

  it('never starts the command of a run cancelled while git was read', async () => {
    const spawnImpl = vi.fn();
    const r = createVerificationRunner({
      shell: '/bin/sh',
      spawnImpl: spawnImpl as unknown as typeof spawn,
    });
    const pending = r.start({
      key: 't1',
      taskId: 't1',
      worktreePath: tmpDir(),
      command: 'echo never',
      // It has its slot and reads the git state next.
      onStart: () => void queueMicrotask(() => r.cancel('t1')),
    });

    expect(await pending).toMatchObject({ status: 'cancelled', exitCode: null, outputTail: '' });
    expect(spawnImpl).not.toHaveBeenCalled();
  });

  it('starting a run for the same key cancels the previous one', async () => {
    const r = runner();
    const first = r.start({ key: 't1', taskId: 't1', worktreePath: tmpDir(), command: 'sleep 30' });
    await sleep(100);
    const second = r.start({
      key: 't1',
      taskId: 't1',
      worktreePath: tmpDir(),
      command: 'echo second',
    });

    const [firstRun, secondRun] = await Promise.all([first, second]);
    expect(firstRun.status).toBe('cancelled');
    expect(secondRun.status).toBe('passed');
    expect(secondRun.outputTail).toContain('second');
  });

  it('queues runs beyond the concurrency cap in FIFO order', async () => {
    const r = createVerificationRunner({ shell: '/bin/sh', maxConcurrent: 1 });
    const order: string[] = [];
    const a = r.start({
      taskId: 't1',
      key: 'a',
      worktreePath: tmpDir(),
      command: 'sleep 0.3; echo a',
      onOutput: (chunk) => order.push(chunk.trim()),
    });
    const b = r.start({
      taskId: 't1',
      key: 'b',
      worktreePath: tmpDir(),
      command: 'echo b',
      onOutput: (chunk) => order.push(chunk.trim()),
    });

    await Promise.all([a, b]);
    expect(order).toEqual(['a', 'b']);
  });

  it('reports each start once a slot is free, with the time its result carries', async () => {
    const r = createVerificationRunner({ shell: '/bin/sh' });
    const starts: Record<string, string> = {};
    const start = (key: string, command: string) =>
      r.start({
        key,
        taskId: key,
        worktreePath: tmpDir(),
        command,
        onStart: (startedAt) => (starts[key] = startedAt),
      });
    const a = start('a', 'sleep 30');
    const b = start('b', 'sleep 30');
    const c = start('c', 'echo c');
    await sleep(100);
    expect(Object.keys(starts)).toEqual(['a', 'b']);

    r.cancel('a');
    const third = await c;
    expect(third.status).toBe('passed');
    expect(starts.c).toBe(third.startedAt);
    expect(Date.parse(starts.c)).toBeGreaterThanOrEqual(Date.parse(starts.a) + 90);

    r.cancel('b');
    await Promise.all([a, b]);
  });

  it('never reports a start for a run cancelled while queued', async () => {
    const r = createVerificationRunner({ shell: '/bin/sh', maxConcurrent: 1 });
    const onStart = vi.fn();
    const blocker = r.start({
      key: 'a',
      taskId: 't1',
      worktreePath: tmpDir(),
      command: 'sleep 30',
    });
    const queued = r.start({
      key: 'b',
      taskId: 't1',
      worktreePath: tmpDir(),
      command: 'echo never',
      onStart,
    });
    r.cancel('b');
    expect((await queued).status).toBe('cancelled');
    r.cancel('a');
    await blocker;
    expect(onStart).not.toHaveBeenCalled();
  });

  it('cancelling a queued run settles it at once, not when a slot frees up', async () => {
    const r = createVerificationRunner({ shell: '/bin/sh', maxConcurrent: 1 });
    const blocker = r.start({
      key: 'a',
      taskId: 't1',
      worktreePath: tmpDir(),
      command: 'sleep 30',
    });
    const queued = r.start({
      key: 'b',
      taskId: 't1',
      worktreePath: tmpDir(),
      command: 'echo never',
    });
    expect(r.cancel('b')).toBe(true);

    const run = await Promise.race([queued, sleep(500).then(() => 'still queued')]);
    expect(run).toMatchObject({ status: 'cancelled', outputTail: '' });

    r.cancel('a');
    await blocker;
  });

  it('cancelAll stops running and queued runs', async () => {
    const r = createVerificationRunner({ shell: '/bin/sh', maxConcurrent: 1 });
    const a = r.start({ key: 'a', taskId: 't1', worktreePath: tmpDir(), command: 'sleep 30' });
    const b = r.start({ key: 'b', taskId: 't1', worktreePath: tmpDir(), command: 'echo never' });
    await sleep(100);

    r.cancelAll();

    const runs = await Promise.all([a, b]);
    expect(runs.map((run) => run.status)).toEqual(['cancelled', 'cancelled']);
    expect(r.isRunning('a')).toBe(false);
    expect(r.isRunning('b')).toBe(false);
  });

  it("cancelPrefix stops one task's suite checks and leaves other runs alone", async () => {
    const r = runner();
    const unit = r.start({
      key: 't1:suite:unit',
      taskId: 't1',
      worktreePath: tmpDir(),
      command: 'sleep 30',
    });
    const e2e = r.start({
      key: 't1:suite:e2e',
      taskId: 't1',
      worktreePath: tmpDir(),
      command: 'sleep 30',
    });
    await sleep(100);
    expect(r.isRunning('t1:suite:e2e')).toBe(true);

    expect(r.cancelPrefix('t1:suite:')).toBe(true);
    expect(r.cancelPrefix('t1:suite:')).toBe(false);

    const runs = await Promise.all([unit, e2e]);
    expect(runs.map((run) => run.status)).toEqual(['cancelled', 'cancelled']);
  });

  it('counts the running command toward its task in the Resources panel', async () => {
    const owned = () =>
      getOwnedProcessRoots().filter((r) => r.owner.kind === 'task' && r.owner.taskId === 'own');
    const run = runner().start({
      taskId: 'own',
      key: 'own',
      worktreePath: tmpDir(),
      command: 'sleep 0.3',
    });
    await vi.waitFor(() => expect(owned()).toHaveLength(1));
    expect((await run).status).toBe('passed');
    expect(owned()).toEqual([]);
  });

  it('reports a run whose process cannot even be spawned', async () => {
    const spawnImpl = (() => {
      throw new Error('spawn ENOTDIR');
    }) as unknown as typeof spawn;

    const run = await createVerificationRunner({ shell: '/bin/sh', spawnImpl }).start({
      taskId: 't1',
      key: 't1',
      worktreePath: tmpDir(),
      command: 'true',
    });

    expect(run).toMatchObject({ status: 'error', exitCode: null, message: 'spawn ENOTDIR' });
  });

  it("runs in a Docker task's container with only the run's variables", async () => {
    const calls: { file: string; args: readonly string[]; env: unknown }[] = [];
    const spawnImpl = ((file: string, args: readonly string[], options: { env?: unknown }) => {
      calls.push({ file, args, env: options.env });
      const child = Object.assign(new EventEmitter(), {
        stdout: new PassThrough(),
        stderr: new PassThrough(),
      });
      setImmediate(() => child.emit('close', 0, null));
      return child;
    }) as unknown as typeof spawn;
    const worktreePath = tmpDir();

    const run = await createVerificationRunner({ shell: '/bin/sh', spawnImpl }).start({
      taskId: 't1',
      key: 't1',
      worktreePath,
      command: 'npm test',
      container: 'parallel-code-child',
      env: { PARALLEL_CODE_TASK_ID: 'task-1' },
    });

    expect(run.status).toBe('passed');
    expect(calls).toEqual([
      {
        file: 'docker',
        args: [
          'exec',
          '-w',
          worktreePath,
          '-e',
          'PARALLEL_CODE_TASK_ID=task-1',
          '-e',
          'NO_COLOR=1',
          '-e',
          'FORCE_COLOR=0',
          'parallel-code-child',
          'sh',
          '-c',
          'npm test',
        ],
        // The host's environment, credentials included, stays out of the container.
        env: undefined,
      },
    ]);
  });

  it.each([
    ['C:\\Windows\\System32\\cmd.exe', ['/d', '/s', '/c', '"npm test"']],
    [
      'pwsh.exe',
      [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        "$ErrorActionPreference = 'Stop'; $PSNativeCommandUseErrorActionPreference = $true\nnpm test",
      ],
    ],
  ])('runs the check through %s in its own syntax on Windows', async (shell, args) => {
    // cmd.exe given `-c` would read the closed stdin and exit 0: a pass that ran nothing.
    const calls: { file: string; args: readonly string[] }[] = [];
    const spawnImpl = ((file: string, spawnArgs: readonly string[]) => {
      calls.push({ file, args: spawnArgs });
      const child = Object.assign(new EventEmitter(), {
        stdout: new PassThrough(),
        stderr: new PassThrough(),
      });
      setImmediate(() => child.emit('close', 1, null));
      return child;
    }) as unknown as typeof spawn;

    const run = await createVerificationRunner({ shell, platform: 'win32', spawnImpl }).start({
      taskId: 't1',
      key: 't1',
      worktreePath: tmpDir(),
      command: 'npm test',
    });

    expect(run.status).toBe('failed');
    expect(calls).toEqual([{ file: shell, args }]);
  });

  it('names a missing worktree instead of blaming the shell', async () => {
    const run = await runner().start({
      taskId: 't1',
      key: 't1',
      worktreePath: path.join(tmpDir(), 'gone'),
      command: 'true',
    });

    expect(run.status).toBe('error');
    expect(run.message).toContain('Worktree directory is missing');
  });

  it('pins the run to HEAD and records a dirty tree inside a git checkout', async () => {
    const { repo, head } = initRepo();

    const clean = await runner().start({
      key: 't1',
      taskId: 't1',
      worktreePath: repo,
      command: 'true',
    });
    expect(clean).toMatchObject({ status: 'passed', headSha: head, dirty: false });

    // No commit here takes a repository inside it, so it would stay dirty for good.
    execFileSync('git', ['init', '-q', path.join(repo, 'apps', 'new')]);
    const beside = await runner().start({
      key: 't1',
      taskId: 't1',
      worktreePath: repo,
      command: 'true',
    });
    expect(beside).toMatchObject({ status: 'passed', headSha: head, dirty: false });

    fs.writeFileSync(path.join(repo, 'new.txt'), 'x');
    const dirty = await runner().start({
      key: 't1',
      taskId: 't1',
      worktreePath: repo,
      command: 'true',
    });
    expect(dirty).toMatchObject({ status: 'passed', headSha: head, dirty: true });
  });

  it('records the git state after the run so a commit during the run is visible', async () => {
    const { repo, head } = initRepo();

    const run = await runner().start({
      taskId: 't1',
      key: 't1',
      worktreePath: repo,
      command:
        'git -c user.name=t -c user.email=t@t commit --allow-empty -q -m during && echo x > late.txt',
    });

    expect(run).toMatchObject({ status: 'passed', headSha: head, dirty: false, dirtyAfter: true });
    expect(run.headShaAfter).toMatch(/^[0-9a-f]{40}$/);
    expect(run.headShaAfter).not.toBe(head);
  });

  it('keeps the HEAD pin and counts the tree as dirty when git status fails', async () => {
    const { repo, head } = initRepo();
    fs.writeFileSync(path.join(repo, '.git', 'index'), 'not an index');

    const run = await runner().start({
      key: 't1',
      taskId: 't1',
      worktreePath: repo,
      command: 'true',
    });

    expect(run).toMatchObject({ status: 'passed', headSha: head, dirty: true });
  });
});

describe('verify helpers', () => {
  it('exposes task identity to the command environment', () => {
    expect(buildVerifyEnv({ taskId: 'id-1', branchName: 'task/x', worktreePath: '/wt' })).toEqual({
      PARALLEL_CODE_TASK_ID: 'id-1',
      PARALLEL_CODE_BRANCH: 'task/x',
      PARALLEL_CODE_WORKTREE: '/wt',
    });
    expect(buildVerifyEnv({ taskId: 'id-1', worktreePath: '/wt' }).PARALLEL_CODE_BRANCH).toBe('');
  });

  it('rejects blank and oversized commands', () => {
    expect(() => validateVerifyCommand('')).toThrow('non-empty');
    expect(() => validateVerifyCommand('   ')).toThrow('non-empty');
    expect(() => validateVerifyCommand(42)).toThrow('non-empty');
    expect(() => validateVerifyCommand('x'.repeat(VERIFY_COMMAND_MAX_LENGTH + 1))).toThrow(
      'too long',
    );
    expect(() => validateVerifyCommand('npm test')).not.toThrow();
  });
});

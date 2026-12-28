import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  cancelTaskRuns,
  cardRunKey,
  runCardCheck,
  suiteRunKey,
  type CardCheckRequest,
} from './card-check.js';
import { createVerificationRunner } from './verify.js';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function worktree(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'card-check-test-'));
  dirs.push(dir);
  return dir;
}

function request(command: string, extra: Partial<CardCheckRequest> = {}): CardCheckRequest {
  return {
    key: 't1:card:todos',
    taskId: 't1',
    worktreePath: worktree(),
    command,
    mode: 'json',
    env: {},
    diff: 'diff --git a/x b/x\n+new\n',
    ...extra,
  };
}

const runner = createVerificationRunner({ shell: '/bin/sh' });

describe('runCardCheck', () => {
  it('reads the JSON a check writes to PC_OUT_FILE, past noisy output', async () => {
    const result = await runCardCheck(
      runner,
      request(
        `echo "warning: noise" >&2; echo '{"oops":' ; printf '{"count":{"value":3}}' > "$PC_OUT_FILE"`,
      ),
    );
    expect(result.run.status).toBe('passed');
    expect(result.output).toEqual({ count: { value: 3 } });
    expect(result.error).toBeUndefined();
  });

  it('hands the check its context as files, and deletes them after the run', async () => {
    const result = await runCardCheck(
      runner,
      request(
        `cat "$PC_DIFF_FILE"; cat "$PC_PREVIOUS_FILE"; echo "$PC_TASK_NAME|$PC_BASE_BRANCH"; echo "dir=$(dirname "$PC_OUT_FILE")"`,
        {
          mode: 'exit-code',
          previous: '{"count":{"value":2}}',
          env: { PC_TASK_NAME: 'Fix login', PC_BASE_BRANCH: 'main' },
        },
      ),
    );
    expect(result.run.outputTail).toContain('+new');
    expect(result.run.outputTail).toContain('{"count":{"value":2}}');
    expect(result.run.outputTail).toContain('Fix login|main');
    const dir = /dir=(.+)/.exec(result.run.outputTail)?.[1] ?? '';
    expect(dir.startsWith(os.tmpdir())).toBe(true);
    expect(fs.existsSync(dir)).toBe(false);
  });

  it('fails a JSON run whose file is missing, invalid or too large', async () => {
    const missing = await runCardCheck(runner, request('true'));
    expect(missing.error).toBe('PC_OUT_FILE missing');
    const invalid = await runCardCheck(runner, request(`echo '[1]' > "$PC_OUT_FILE"`));
    expect(invalid.error).toBe('PC_OUT_FILE must hold one JSON object');
    const big = await runCardCheck(
      runner,
      request(`head -c 70000 /dev/zero | tr '\\0' ' ' > "$PC_OUT_FILE"`),
    );
    expect(big.error).toBe('PC_OUT_FILE is larger than 64 KB');
    expect(big.output).toBeUndefined();
  });

  it('reads no file after a failed run, and none in exit-code mode', async () => {
    const failed = await runCardCheck(runner, request(`echo '{}' > "$PC_OUT_FILE"; exit 3`));
    expect(failed.run.exitCode).toBe(3);
    expect(failed.output).toBeUndefined();
    expect(failed.error).toBeUndefined();
    const plain = await runCardCheck(runner, request('true', { mode: 'exit-code' }));
    expect(plain.run.status).toBe('passed');
    expect(plain.error).toBeUndefined();
  });
});

describe('cancelTaskRuns', () => {
  it('stops a card check that was asked for just before', async () => {
    const own = createVerificationRunner({ shell: '/bin/sh' });
    const asked = request('touch ran', { key: cardRunKey('t1', 'todos'), mode: 'exit-code' });
    const check = runCardCheck(own, asked);

    cancelTaskRuns(own, 't1');

    expect((await check).run.status).toBe('cancelled');
    expect(fs.existsSync(path.join(asked.worktreePath, 'ran'))).toBe(false);
  });

  it("stops a task's verify, suite and card runs, and no other task's", async () => {
    const all = createVerificationRunner({ shell: '/bin/sh' });
    const start = (key: string) =>
      all.start({ key, taskId: 't1', worktreePath: worktree(), command: 'sleep 30' });
    const own = ['t1', suiteRunKey('t1', 'unit'), suiteRunKey('t1', 'e2e'), cardRunKey('t1', 'a')];
    const others = ['t10', suiteRunKey('t10', 'unit'), cardRunKey('t10', 'a')];
    const runs = [...own, ...others].map(start);
    try {
      cancelTaskRuns(all, 't1');

      expect(own.filter((key) => all.isRunning(key))).toEqual([]);
      expect(others.filter((key) => all.isRunning(key))).toEqual(others);
    } finally {
      all.cancelAll();
      await Promise.all(runs);
    }
  });
});

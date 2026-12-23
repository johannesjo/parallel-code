import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runScheduleCheck } from './schedule-check.js';

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-schedule-check-'));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const check = (command: string) =>
  runScheduleCheck({ projectRoot: dir, scheduleId: 'sched_00000001', taskId: 'kanban', command });

describe.skipIf(process.platform === 'win32')('runScheduleCheck', () => {
  it('runs the command in the project root and returns its output', async () => {
    fs.writeFileSync(path.join(dir, 'issues.json'), '[{"number":7}]\n');
    const run = await check('cat issues.json');
    expect(run).toMatchObject({ status: 'passed', exitCode: 0 });
    expect(run.outputTail.trim()).toBe('[{"number":7}]');
  });

  it('reports a non-zero exit', async () => {
    expect(await check('echo offline >&2; exit 3')).toMatchObject({
      status: 'failed',
      exitCode: 3,
    });
  });

  it('refuses a relative project root or an empty command before running anything', () => {
    expect(() =>
      runScheduleCheck({ projectRoot: 'repo', scheduleId: 's', taskId: 't', command: 'true' }),
    ).toThrow('projectRoot must be absolute');
    expect(() =>
      runScheduleCheck({ projectRoot: dir, scheduleId: 's', taskId: 't', command: ' ' }),
    ).toThrow('non-empty');
  });
});

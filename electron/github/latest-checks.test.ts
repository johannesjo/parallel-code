import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockExec } = vi.hoisted(() => ({ mockExec: vi.fn() }));
vi.mock('../ipc/git-exec.js', () => ({ exec: mockExec }));

import { dropReplacedRuns } from './latest-checks.js';

const PR = 'https://github.com/o/r/pull/7';

const gate = (job: number, conclusion: string, startedAt: string, run = job) => ({
  workflowName: 'E2E',
  name: 'Gate',
  status: conclusion ? 'COMPLETED' : 'IN_PROGRESS',
  conclusion,
  startedAt,
  detailsUrl: `https://github.com/o/r/actions/runs/${run}/job/${job}`,
});
const failed = gate(1, 'FAILURE', '2026-12-23T12:15:05Z');
const passed = gate(2, 'SUCCESS', '2026-12-23T13:06:08Z');
const lint = { ...gate(3, 'FAILURE', '2026-12-23T12:15:05Z'), name: 'Lint' };

/** What `gh pr checks` lists: the latest run per check, workflow and event. */
function ghLists(...runs: ReturnType<typeof gate>[]): void {
  mockExec.mockResolvedValue({
    stdout: JSON.stringify(
      runs.map((r) => ({
        name: r.name,
        workflow: r.workflowName,
        link: r.detailsUrl,
        startedAt: r.startedAt,
      })),
    ),
    stderr: '',
  });
}

describe('dropReplacedRuns', () => {
  beforeEach(() => {
    mockExec.mockReset();
  });

  it('drops a failed run that a newer run of the same check replaced', async () => {
    ghLists(passed);
    await expect(dropReplacedRuns(PR, [failed, passed])).resolves.toEqual([passed]);
  });

  it('keeps the failure when the newer run is the failed one', async () => {
    const failedLater = gate(4, 'FAILURE', '2026-12-23T14:00:00Z');
    ghLists(failedLater);
    await expect(dropReplacedRuns(PR, [passed, failedLater])).resolves.toEqual([failedLater]);
  });

  it('keeps both runs when they come from different events', async () => {
    ghLists(failed, passed);
    await expect(dropReplacedRuns(PR, [failed, passed])).resolves.toEqual([failed, passed]);
  });

  it('does not ask gh again when no check ran twice or every run passed', async () => {
    const passedBefore = gate(5, 'SUCCESS', '2026-12-23T12:00:00Z');
    await expect(dropReplacedRuns(PR, [failed, lint])).resolves.toEqual([failed, lint]);
    await expect(dropReplacedRuns(PR, [passedBefore, passed])).resolves.toHaveLength(2);
    expect(mockExec).not.toHaveBeenCalled();
  });

  it('keeps checks gh does not list, as when a push landed between the two calls', async () => {
    ghLists(gate(9, '', '2026-12-23T15:00:00Z'));
    await expect(dropReplacedRuns(PR, [failed, passed, lint])).resolves.toEqual([
      failed,
      passed,
      lint,
    ]);
  });

  it('keeps a failure when gh lists a run that started after the rollup was read', async () => {
    ghLists(passed, gate(9, '', '2026-12-23T15:00:00Z'));
    await expect(dropReplacedRuns(PR, [failed, passed])).resolves.toEqual([failed, passed]);
  });

  it('keeps a failed job beside a passed one of the same name in one workflow run', async () => {
    const twin = gate(2, 'SUCCESS', '2026-12-23T12:16:00Z', 1);
    ghLists(twin);
    await expect(dropReplacedRuns(PR, [failed, twin])).resolves.toEqual([failed, twin]);
  });

  it('keeps a failed check of another app, whose runs cannot be told apart', async () => {
    const scan = { ...failed, workflowName: '', detailsUrl: 'https://a.example/1' };
    const other = { ...passed, workflowName: '', detailsUrl: 'https://b.example/1' };
    ghLists(other);
    await expect(dropReplacedRuns(PR, [scan, other])).resolves.toEqual([scan, other]);
  });

  it('keeps a queued run that has no start time yet', async () => {
    const queued = gate(6, '', '0001-01-01T00:00:00Z');
    ghLists(passed);
    await expect(dropReplacedRuns(PR, [passed, queued])).resolves.toEqual([passed, queued]);
  });

  it('keeps every run with a gh too old to list checks as JSON', async () => {
    mockExec.mockRejectedValue(
      Object.assign(new Error('exit 1'), { stderr: 'unknown flag: --json\n\nUsage: gh pr checks' }),
    );
    await expect(dropReplacedRuns(PR, [failed, passed])).resolves.toEqual([failed, passed]);
  });

  it('fails when gh fails otherwise, so no replaced failure is reported', async () => {
    mockExec.mockRejectedValue(Object.assign(new Error('exit 1'), { stderr: 'HTTP 502' }));
    await expect(dropReplacedRuns(PR, [failed, passed])).rejects.toThrow('exit 1');
  });
});

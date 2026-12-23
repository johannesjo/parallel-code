import { exec } from '../ipc/git-exec.js';
import { warn as logWarn } from '../log.js';
import { asArray, asRecord, asString } from './gh.js';

const GH_TIMEOUT_MS = 15_000;
const GH_MAX_BUFFER = 4 * 1024 * 1024;
const GOOD_CONCLUSIONS = ['SUCCESS', 'SKIPPED', 'NEUTRAL'];

/**
 * A `statusCheckRollup` without the runs a newer run of the same check
 * replaced. GitHub lists those too when a workflow ran twice on one commit,
 * e.g. after a label or a reopened PR, but judges the PR by the latest run.
 * In doubt a run stays: a PR wrongly shown as passed would be offered for merge.
 */
export async function dropReplacedRuns(prUrl: string, rollup: unknown[]): Promise<unknown[]> {
  const repeated = repeatedChecks(rollup);
  // Leaving out one of several good runs would not change the result.
  if (repeated.every(({ runs }) => runs.every(isGood))) return rollup;
  const latest = await latestRuns(prUrl);
  if (!latest) return rollup;
  const replaced = new Set(repeated.flatMap((check) => replacedRuns(check, latest)));
  return rollup.filter((run) => !replaced.has(run));
}

interface RepeatedCheck {
  key: string;
  runs: unknown[];
}

function replacedRuns({ key, runs }: RepeatedCheck, latest: unknown[]): unknown[] {
  const listed = new Set(runs.map((run) => runKey(run, 'detailsUrl')));
  const current = latest
    .filter((run) => checkKey(run, 'workflow') === key)
    .map((run) => runKey(run, 'link'));
  // A run the rollup lacks started between the two calls; the next poll has it.
  if (current.some((run) => !listed.has(run))) return [];
  const kept = runs.filter((run) => current.includes(runKey(run, 'detailsUrl')));
  const keptRunIds = kept.map(actionsRunId);
  return runs.filter((run) => {
    const id = actionsRunId(run);
    // Jobs sharing a name within one workflow run all count, though gh lists only one.
    const isReplaceable = id !== null && !keptRunIds.includes(id) && isFinished(run);
    return isReplaceable && kept.length > 0;
  });
}

/** The checks listed more than once, each with its runs. */
function repeatedChecks(rollup: unknown[]): RepeatedCheck[] {
  const byCheck = new Map<string, unknown[]>();
  for (const run of rollup) {
    // Legacy statuses have a `context` instead, and GitHub lists only their latest.
    if (!asString(asRecord(run)?.['name'])) continue;
    const key = checkKey(run, 'workflowName');
    byCheck.set(key, [...(byCheck.get(key) ?? []), run]);
  }
  return [...byCheck].map(([key, runs]) => ({ key, runs })).filter(({ runs }) => runs.length > 1);
}

function checkKey(run: unknown, workflowField: 'workflowName' | 'workflow'): string {
  const r = asRecord(run);
  return JSON.stringify([asString(r?.[workflowField]) ?? '', asString(r?.['name']) ?? '']);
}

/** The GitHub Actions workflow run a job belongs to; null for other apps' checks. */
function actionsRunId(run: unknown): string | null {
  const url = asString(asRecord(run)?.['detailsUrl']) ?? '';
  return /\/actions\/runs\/(\d+)\//.exec(url)?.[1] ?? null;
}

function isFinished(run: unknown): boolean {
  return asString(asRecord(run)?.['status'])?.toUpperCase() === 'COMPLETED';
}

function isGood(run: unknown): boolean {
  return GOOD_CONCLUSIONS.includes(asString(asRecord(run)?.['conclusion'])?.toUpperCase() ?? '');
}

function runKey(run: unknown, urlField: 'detailsUrl' | 'link'): string {
  const r = asRecord(run);
  return JSON.stringify([asString(r?.[urlField]) ?? '', asString(r?.['startedAt']) ?? '']);
}

/**
 * The runs gh counts, or null when it is too old to list them. Asked of gh
 * because it also compares the triggering event, which the rollup leaves out:
 * a push run and a pull_request run of one workflow both count.
 */
async function latestRuns(prUrl: string): Promise<unknown[] | null> {
  try {
    const { stdout } = await exec(
      'gh',
      ['pr', 'checks', prUrl, '--json', 'name,workflow,link,startedAt'],
      { timeout: GH_TIMEOUT_MS, maxBuffer: GH_MAX_BUFFER },
    );
    return asArray(JSON.parse(stdout));
  } catch (err) {
    const stderr = asString((err as { stderr?: unknown })?.stderr) ?? '';
    if (!stderr.includes('unknown flag')) throw err;
    logWarn('github', 'gh is too old to tell replaced check runs apart');
    return null;
  }
}

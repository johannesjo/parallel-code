/**
 * A top-level task's agent tells the app, through the `request_finish` MCP tool, that
 * the task is ready to finish: merged locally, or through its pull request. The app
 * merges outside the agent's sandbox, so the agent never needs write access to the
 * main checkout. Shared by the MCP server, the remote route and the renderer.
 */

export const FINISH_REQUEST_LIMITS = {
  /** Issue numbers per list. */
  issues: 10,
  payloadBytes: 2048,
} as const;

export interface FinishRequestInput {
  /** Issues of the project's repository the merge closes, by number. */
  closes: number[];
  /** Follow-up issues the agent opened, by number. */
  followUps: number[];
  /** The user approved merging once checks pass: in this task's chat, or with "Merge when ready". */
  userApproved: boolean;
}

/** A request as the task keeps it, so an app restart does not lose it. */
export interface TaskFinishRequest extends FinishRequestInput {
  /** The commit the agent declared finished; any other HEAD makes the request stale. */
  headSha: string;
  requestedAt: number;
}

/**
 * `ready`: the card offers Merge now. `waiting`: the card waits for checks, a review or
 * GitHub first, or the user's look in the Finish dialog.
 */
export interface FinishRequestResult {
  status: 'ready' | 'waiting';
  message: string;
}

const KEYS = new Set(['closes', 'followUps', 'userApproved']);

function parseIssues(value: unknown, name: string): number[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error(`${name} must be a list of issue numbers.`);
  const numbers = new Set<number>();
  for (const item of value) {
    if (typeof item !== 'number' || !Number.isSafeInteger(item) || item < 1)
      throw new Error(`${name} must hold issue numbers such as 12, not "${String(item)}".`);
    numbers.add(item);
  }
  if (numbers.size > FINISH_REQUEST_LIMITS.issues)
    throw new Error(`${name} takes at most ${FINISH_REQUEST_LIMITS.issues} issues.`);
  return [...numbers];
}

/**
 * The request names no branch, project or task: the app derives all of them from the
 * calling session, so a task can only ask to finish itself. Throws on unknown keys so
 * a misspelt `userApproved` is not silently read as false.
 */
export function parseFinishRequest(value: unknown): FinishRequestInput {
  if (value === undefined || value === null) value = {};
  if (typeof value !== 'object' || Array.isArray(value))
    throw new Error('request_finish takes an object {closes?, followUps?, userApproved?}.');
  const record = value as Record<string, unknown>;
  const unknown = Object.keys(record).filter((key) => !KEYS.has(key));
  if (unknown.length > 0)
    throw new Error(
      `request_finish takes only closes, followUps and userApproved, not ${unknown.join(', ')}.`,
    );
  if (record.userApproved !== undefined && typeof record.userApproved !== 'boolean')
    throw new Error('userApproved must be true or false.');
  return {
    closes: parseIssues(record.closes, 'closes'),
    followUps: parseIssues(record.followUps, 'followUps'),
    userApproved: record.userApproved === true,
  };
}

/** A saved request read back; anything malformed is dropped and the agent asks again. */
export function restoreFinishRequest(value: unknown): TaskFinishRequest | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const { headSha, requestedAt, ...input } = value as Record<string, unknown>;
  if (typeof headSha !== 'string' || !/^[0-9a-f]{7,64}$/.test(headSha)) return undefined;
  if (typeof requestedAt !== 'number' || !Number.isFinite(requestedAt)) return undefined;
  try {
    return { ...parseFinishRequest(input), headSha, requestedAt };
  } catch {
    // A request saved by another version: dropping it only costs the agent a new call.
    return undefined;
  }
}

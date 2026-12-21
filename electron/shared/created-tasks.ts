// What the renderer reports about the tasks the project coordinator sees, for
// `list_created_tasks`. Shared so both sides agree on the shape; the main
// process parses the reply rather than trusting it.

export interface CreatedTaskDetail {
  taskId: string;
  name: string;
  /** The Board lane's title, such as "Needs you" or "In pull request". */
  lane: string;
  state: 'working' | 'needs_user' | 'idle';
  prUrl?: string;
  finishRequestPending: boolean;
}

const STATES: ReadonlySet<string> = new Set(['working', 'needs_user', 'idle']);

function short(value: unknown, max: number): string | undefined {
  return typeof value === 'string' && value.length <= max ? value : undefined;
}

/** Keeps well-formed entries for the asked task IDs; drops the rest. */
export function parseCreatedTaskDetails(
  raw: unknown,
  taskIds: readonly string[],
): CreatedTaskDetail[] {
  if (!Array.isArray(raw)) return [];
  const asked = new Set(taskIds);
  const result: CreatedTaskDetail[] = [];
  for (const item of raw as unknown[]) {
    if (!item || typeof item !== 'object') continue;
    const entry = item as Record<string, unknown>;
    const taskId = short(entry.taskId, 128);
    const name = short(entry.name, 500);
    const lane = short(entry.lane, 100);
    const state = short(entry.state, 20);
    if (!taskId || !asked.has(taskId) || name === undefined || !lane || !state) continue;
    if (!STATES.has(state)) continue;
    const prUrl = short(entry.prUrl, 2000);
    result.push({
      taskId,
      name,
      lane,
      state: state as CreatedTaskDetail['state'],
      ...(prUrl?.startsWith('https://') && { prUrl }),
      finishRequestPending: entry.finishRequestPending === true,
    });
  }
  return result;
}

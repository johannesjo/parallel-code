/**
 * A top-level task's agent asks the app, through the `request_merge` MCP tool, to
 * merge the task's own committed branch into its base branch. The app merges
 * outside the agent's sandbox, so the agent never needs write access to the main
 * checkout. Shared by the MCP server, the remote route and the renderer.
 */

/**
 * `waiting`: a card on the task waits for the user's click.
 * `verifying`: the project merges automatically once its verify command passes;
 * if it fails, the same card appears instead.
 */
export interface MergeRequestResult {
  status: 'waiting' | 'verifying';
  message: string;
}

/**
 * The request carries no branch, project or task: the app derives all of them from
 * the calling session, so a task can only ask for its own merge.
 */
export function parseMergeRequest(value: unknown): Record<string, never> {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length > 0)
    throw new Error("request_merge takes no arguments; it always merges this task's own branch.");
  return {};
}

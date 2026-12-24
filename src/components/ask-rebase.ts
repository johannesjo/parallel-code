import { sendPrompt, store } from '../store/store';
import type { Task } from '../store/types';
import { keepTimesSentence } from '../lib/rebase-prompt';
import type { MergeState } from './merge-state';

/** Whether the task's selected agent is running, so it can take a prompt. */
export function agentRunning(task: Task, state: MergeState): boolean {
  return task.agentIds.length > 0 && store.agents[state.selectedAgentId()]?.status === 'running';
}

/** Closes the dialog and asks the agent to rebase on the base, naming any conflicts to resolve. */
export async function askAgentToRebase(
  task: Task,
  state: MergeState,
  onDone: () => void,
): Promise<void> {
  // Read before closing the dialog, which ends its state while git is asked.
  const { id: taskId, worktreePath } = task;
  const agentId = state.selectedAgentId();
  const branch = state.baseBranchName();
  const conflicts = state.mergeStatus()?.conflicting_files ?? [];
  const ignored = state.ignoredBy('rebase');
  const prompt = conflicts.length
    ? `rebase on ${branch} branch and resolve the conflicts in ${conflicts.join(', ')}`
    : state.syncConflict()
      ? `rebase on ${branch} branch and resolve the conflicts`
      : `rebase on ${branch} branch`;
  // The agent runs git itself, which overwrites them without a word.
  const spare = ignored.length
    ? 'First move these out of the way, as git does not track them and the rebase would ' +
      `overwrite them: ${ignored.join(', ')}. Do not commit them, and tell me where they are.`
    : '';
  onDone();
  try {
    const keepTimes = await keepTimesSentence(worktreePath, branch);
    const more = [spare, keepTimes].filter(Boolean);
    await sendPrompt(taskId, agentId, more.length ? [`${prompt}.`, ...more].join(' ') : prompt);
  } catch (err) {
    console.error('Failed to send rebase prompt:', err);
  }
}

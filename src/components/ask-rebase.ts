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
  const prompt = conflicts.length
    ? `rebase on ${branch} branch and resolve the conflicts in ${conflicts.join(', ')}`
    : state.syncConflict()
      ? `rebase on ${branch} branch and resolve the conflicts`
      : `rebase on ${branch} branch`;
  onDone();
  try {
    const keepTimes = await keepTimesSentence(worktreePath, branch);
    await sendPrompt(taskId, agentId, keepTimes ? `${prompt}. ${keepTimes}` : prompt);
  } catch (err) {
    console.error('Failed to send rebase prompt:', err);
  }
}

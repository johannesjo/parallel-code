// Project chat's merge_impact: which other open tasks of the project merging a
// task it follows would newly break, checked as the Finish dialog checks it.
// The main process has already checked that Project chat follows the task; the
// renderer picks the candidates, and the main process runs the check.

import { quotableText } from '../../electron/shared/memory';
import { coordinatorFollows } from '../../electron/shared/project-page-agents';
import { checkMergeImpact, mergeImpactCandidates } from '../components/merge-impact';
import { taskPrUrl } from '../components/pr-actions';
import { store } from './core';
import { getProject } from './projects';

/** Files listed per task; the counts say how many there are. */
const MAX_FILES = 50;
const MAX_NAME = 200;

export interface ProjectChatMergeImpact {
  taskId: string;
  name: string;
  /** Where the merge lands. */
  base: string;
  /** Open tasks on the same base that were compared. */
  checked: number;
  /** Open tasks on the same base past the check's limit, not compared. */
  unchecked: number;
  /** `unknown`: the check could not run at all; `reason` says why. */
  status: 'ok' | 'unknown';
  reason?: string;
  /** Only the tasks something happens to. */
  impacts: {
    taskId: string;
    name: string;
    /** Whether Project chat follows that task too. */
    followed: boolean;
    newConflictCount: number;
    newConflicts: string[];
    uncommittedOverlapCount: number;
    uncommittedOverlap: string[];
    unknown?: string;
  }[];
}

function nameOf(taskId: string): string {
  const task = Object.hasOwn(store.tasks, taskId) ? store.tasks[taskId] : undefined;
  return quotableText(task?.name ?? '', MAX_NAME) || 'Untitled task';
}

export async function projectChatMergeImpact(
  coordinatorTaskId: string,
  taskId: string,
): Promise<ProjectChatMergeImpact> {
  const task = Object.hasOwn(store.tasks, taskId) ? store.tasks[taskId] : undefined;
  if (!task || task.closingStatus || !coordinatorFollows(coordinatorTaskId, task))
    throw new Error(
      'merge_impact checks only an open task you follow: one that list_created_tasks shows without readOnly.',
    );
  if (task.gitIsolation !== 'worktree' || !task.branchName)
    throw new Error('This task has no branch of its own to merge.');
  const projectRoot = getProject(task.projectId)?.path;
  if (!projectRoot) throw new Error('Project not found.');
  const outcome = await checkMergeImpact({
    projectRoot,
    branch: task.branchName,
    base: task.baseBranch ?? null,
    // A task with a pull request is most likely merged through it.
    viaPullRequest: Boolean(taskPrUrl(task)),
    candidates: mergeImpactCandidates(task, store.tasks),
  });
  const { result } = outcome;
  return {
    taskId,
    name: nameOf(taskId),
    base: outcome.base,
    checked: outcome.checked,
    unchecked: outcome.unchecked,
    status: result.status,
    ...(result.reason && { reason: result.reason }),
    impacts: result.impacts.map((impact) => {
      const other = Object.hasOwn(store.tasks, impact.taskId)
        ? store.tasks[impact.taskId]
        : undefined;
      return {
        taskId: impact.taskId,
        name: nameOf(impact.taskId),
        followed: !!other && coordinatorFollows(coordinatorTaskId, other),
        newConflictCount: impact.newConflicts.length,
        newConflicts: impact.newConflicts.slice(0, MAX_FILES),
        uncommittedOverlapCount: impact.uncommittedOverlap.length,
        uncommittedOverlap: impact.uncommittedOverlap.slice(0, MAX_FILES),
        ...(impact.unknown !== undefined && { unknown: impact.unknown }),
      };
    }),
  };
}

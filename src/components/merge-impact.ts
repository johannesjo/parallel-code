// Which other open tasks to check when this one merges, and how the result
// reads. The check itself runs in the main process (`git-merge-impact.ts`).

import { isHiddenAgentTaskId } from '../documents/task-id';
import type { Task } from '../store/types';
import type { MergeImpact } from '../../electron/ipc/shared-types';

export interface MergeImpactCandidateInfo {
  taskId: string;
  branch: string;
  worktreePath: string;
  /** Unset: the project's main branch. */
  baseBranch?: string;
}

/**
 * Other open worktree tasks of the same project. Sub-tasks are left out: they
 * merge into their parent's branch, which this merge does not touch.
 */
export function mergeImpactCandidates(
  task: Pick<Task, 'id' | 'projectId'>,
  tasks: Record<string, Task | undefined>,
): MergeImpactCandidateInfo[] {
  const candidates: MergeImpactCandidateInfo[] = [];
  for (const [id, other] of Object.entries(tasks)) {
    if (!other || id === task.id || isHiddenAgentTaskId(id)) continue;
    if (other.projectId !== task.projectId || other.gitIsolation !== 'worktree') continue;
    if (other.closingStatus || other.coordinatedBy || !other.branchName) continue;
    candidates.push({
      taskId: id,
      branch: other.branchName,
      worktreePath: other.worktreePath,
      ...(other.baseBranch && { baseBranch: other.baseBranch }),
    });
  }
  return candidates.sort((a, b) => a.taskId.localeCompare(b.taskId));
}

/** Candidates that land on `base`; `mainBranch` stands in for an unset base. */
export function onSameBase(
  candidates: readonly MergeImpactCandidateInfo[],
  base: string,
  mainBranch: string | undefined,
): MergeImpactCandidateInfo[] {
  return candidates.filter((candidate) => (candidate.baseBranch ?? mainBranch) === base);
}

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

export interface ImpactSentence {
  /** Before the task's name. */
  lead: string;
  /** After it. */
  tail: string;
  /** Warning colour is for real conflicts only. */
  tone: 'conflict' | 'plain' | 'muted';
}

/** One task's line: `lead`, its name, then `tail`. */
export function describeImpact(impact: MergeImpact): ImpactSentence {
  const uncommitted = impact.uncommittedOverlap.length
    ? `uncommitted changes in ${count(impact.uncommittedOverlap.length, 'file')} this changes`
    : '';
  // Its branch could not be checked, but its worktree still can be.
  if (impact.unknown !== undefined) {
    return {
      lead: '',
      tail: ` could not be checked${uncommitted && `; it has ${uncommitted}`}`,
      tone: 'muted',
    };
  }
  if (impact.newConflicts.length) {
    const conflicts = count(impact.newConflicts.length, 'new conflict');
    return {
      lead: 'Merging this gives ',
      tail: ` ${conflicts}${uncommitted && `; it also has ${uncommitted}`}`,
      tone: 'conflict',
    };
  }
  return { lead: '', tail: ` has ${uncommitted}`, tone: 'plain' };
}

/** The hover text: file names, or why the check failed. */
export function impactTitle(impact: MergeImpact): string {
  const lines: string[] = impact.unknown !== undefined ? [impact.unknown] : [];
  if (impact.newConflicts.length) lines.push('Conflicts:', ...impact.newConflicts);
  if (impact.uncommittedOverlap.length) {
    lines.push('Uncommitted, not yet checked for conflicts:', ...impact.uncommittedOverlap);
  }
  return lines.join('\n');
}

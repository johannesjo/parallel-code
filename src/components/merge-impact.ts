// Which other open tasks to check when this one merges, how to ask, and how the
// result reads. The check itself runs in the main process (`git-merge-impact.ts`),
// for the Finish dialog and for Project chat's merge_impact alike.

import { IPC } from '../../electron/ipc/channels';
import { isHiddenAgentTaskId } from '../documents/task-id';
import { invoke } from '../lib/ipc';
import type { Task } from '../store/types';
import type { MergeImpact, MergeImpactResult } from '../../electron/ipc/shared-types';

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

/** The main process refuses more; the rest go unchecked. */
const MAX_CANDIDATES = 30;

// Each project's main branch once read, so later checks leave out other bases without waiting.
const mainBranches = new Map<string, string>();

export function knownMainBranch(projectRoot: string): string | undefined {
  return mainBranches.get(projectRoot);
}

export interface MergeImpactCheck {
  projectRoot: string;
  branch: string;
  /** Null: the project's main branch. */
  base: string | null;
  viaPullRequest: boolean;
  candidates: MergeImpactCandidateInfo[];
}

export interface MergeImpactOutcome {
  base: string;
  checked: number;
  /** Tasks on the same base past the limit, said so no answer reads as all of them. */
  unchecked: number;
  result: MergeImpactResult;
}

/** Checks the candidates that land where this merge does, up to the main process's limit. */
export async function checkMergeImpact(request: MergeImpactCheck): Promise<MergeImpactOutcome> {
  const needsMain = request.base === null || request.candidates.some((c) => !c.baseBranch);
  const mainBranch = needsMain
    ? await invoke<string>(IPC.GetMainBranch, { projectRoot: request.projectRoot })
    : undefined;
  if (mainBranch) mainBranches.set(request.projectRoot, mainBranch);
  const base = request.base ?? mainBranch ?? '';
  const onBase = onSameBase(request.candidates, base, mainBranch);
  const sharing = onBase.slice(0, MAX_CANDIDATES);
  const unchecked = onBase.length - sharing.length;
  if (!base || !sharing.length) {
    return { base, checked: 0, unchecked: 0, result: { status: 'ok', impacts: [] } };
  }
  const result = await invoke<MergeImpactResult>(IPC.GetMergeImpact, {
    projectRoot: request.projectRoot,
    branchName: request.branch,
    baseBranch: base,
    viaPullRequest: request.viaPullRequest,
    candidates: sharing.map(({ taskId, branch, worktreePath }) => ({
      taskId,
      branch,
      worktreePath,
    })),
  });
  return { base, checked: sharing.length, unchecked, result };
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

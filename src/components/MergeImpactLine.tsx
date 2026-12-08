import { For, Match, Show, Switch, createMemo, createResource } from 'solid-js';
import { IPC } from '../../electron/ipc/channels';
import type { MergeImpactResult } from '../../electron/ipc/shared-types';
import { invoke } from '../lib/ipc';
import { errMessage } from '../lib/log';
import { theme } from '../lib/theme';
import { store } from '../store/core';
import { getProject } from '../store/store';
import type { Task } from '../store/types';
import { AlertIcon } from './icons';
import {
  describeImpact,
  impactTitle,
  mergeImpactCandidates,
  onSameBase,
  type MergeImpactCandidateInfo,
} from './merge-impact';

/** The main process refuses more; the rest go unchecked. */
const MAX_CANDIDATES = 30;

/** Each project's main branch once read, so later opens leave out other bases without waiting. */
const knownMainBranch = new Map<string, string>();

interface ImpactRequest {
  projectRoot: string;
  branch: string;
  /** Null: the project's main branch. */
  base: string | null;
  viaPullRequest: boolean;
  candidates: MergeImpactCandidateInfo[];
}

interface ImpactOutcome {
  base: string;
  checked: number;
  /** Tasks on the same base past the limit, said so no line reads as all of them. */
  unchecked: number;
  result: MergeImpactResult;
}

async function checkImpact(key: string): Promise<ImpactOutcome> {
  const request = JSON.parse(key) as ImpactRequest;
  const needsMain = request.base === null || request.candidates.some((c) => !c.baseBranch);
  const mainBranch = needsMain
    ? await invoke<string>(IPC.GetMainBranch, { projectRoot: request.projectRoot })
    : undefined;
  if (mainBranch) knownMainBranch.set(request.projectRoot, mainBranch);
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

const notChecked = (count: number) =>
  `${count} more open task${count === 1 ? ' was' : 's were'} not checked.`;

const lineStyle = { 'min-height': '18px', 'line-height': '18px' };

/**
 * Which other open tasks merging this one would newly break, checked each time
 * the dialog opens. Says "no conflicting files", never "safe": a clean textual
 * merge can still break the build. The first line holds its place while the
 * check runs, so nothing below it jumps.
 */
export function MergeImpactLine(props: {
  task: Task;
  open: boolean;
  /** Where the merge lands; unset is the project's main branch. */
  base: string | undefined;
  viaPullRequest: boolean;
}) {
  const projectRoot = () => getProject(props.task.projectId)?.path;
  /**
   * Candidates that may land where this merge does, judged before any check
   * runs, so the line never shows "Checking…" only to vanish. A base known on
   * both sides decides it; an unset one is the main branch, known once read.
   * A sub-task merging into its parent lands on a task branch, never the main one.
   */
  const candidates = createMemo(() => {
    if (props.task.gitIsolation !== 'worktree') return [];
    const all = mergeImpactCandidates(props.task, store.tasks);
    const root = projectRoot();
    const main = root ? knownMainBranch.get(root) : undefined;
    const landsOn = props.base ?? main;
    const onTaskBranch =
      props.base !== undefined &&
      Object.values(store.tasks).some((other) => other?.branchName === props.base);
    return all.filter((candidate) => {
      const target = candidate.baseBranch ?? main;
      if (target !== undefined && landsOn !== undefined) return target === landsOn;
      return !(candidate.baseBranch === undefined && onTaskBranch);
    });
  });
  // A string, so an unrelated store update yields an equal key and no new check.
  const requestKey = () => {
    if (!props.open || !candidates().length) return null;
    const projectRoot = getProject(props.task.projectId)?.path;
    if (!projectRoot || !props.task.branchName) return null;
    return JSON.stringify({
      projectRoot,
      branch: props.task.branchName,
      base: props.base ?? null,
      viaPullRequest: props.viaPullRequest,
      candidates: candidates(),
    } satisfies ImpactRequest);
  };
  const [outcome] = createResource(requestKey, checkImpact);
  // Reading an errored resource throws.
  const loaded = () => (outcome.error || outcome.loading ? undefined : outcome());
  const taskName = (taskId: string) => store.tasks[taskId]?.name ?? 'another task';
  const muted = { ...lineStyle, color: theme.fgMuted };

  return (
    <Show when={candidates().length > 0 && !(loaded()?.checked === 0)}>
      <div class="merge-impact" style={{ 'margin-bottom': '20px', 'font-size': '13px' }}>
        <Switch fallback={<div style={muted}>Checking other open tasks for conflicts…</div>}>
          {/* Solid keeps the last error while the next check runs; that one is checking. */}
          <Match when={!outcome.loading && (outcome.error as unknown)}>
            {(error) => (
              <div style={muted} title={errMessage(error())}>
                Could not check other open tasks for conflicts.
              </div>
            )}
          </Match>
          <Match when={loaded()?.result.status === 'unknown' && loaded()}>
            {(done) => (
              <div style={muted}>Other open tasks not checked: {done().result.reason}.</div>
            )}
          </Match>
          <Match when={loaded()?.result.impacts.length === 0 && loaded()}>
            {(done) => (
              <div style={muted}>
                No conflicting files with the {done().checked} other open task
                {done().checked === 1 ? '' : 's'} on {done().base}.
                {done().unchecked ? ` ${notChecked(done().unchecked)}` : ''}
              </div>
            )}
          </Match>
          <Match when={loaded()}>
            {(done) => (
              <>
                <For each={done().result.impacts}>
                  {(impact) => {
                    const sentence = describeImpact(impact);
                    const color =
                      sentence.tone === 'conflict'
                        ? theme.warning
                        : sentence.tone === 'muted'
                          ? theme.fgMuted
                          : theme.fg;
                    return (
                      <div style={{ ...lineStyle, color }} title={impactTitle(impact)}>
                        <Show when={sentence.tone === 'conflict'}>
                          <AlertIcon size={13} style={{ 'vertical-align': '-2px' }} />{' '}
                        </Show>
                        {sentence.lead}
                        <strong>{taskName(impact.taskId)}</strong>
                        {sentence.tail}
                      </div>
                    );
                  }}
                </For>
                <Show when={done().unchecked}>
                  <div style={muted}>{notChecked(done().unchecked)}</div>
                </Show>
              </>
            )}
          </Match>
        </Switch>
      </div>
    </Show>
  );
}

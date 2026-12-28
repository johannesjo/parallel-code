import { For, Match, Show, Switch, createMemo, createResource } from 'solid-js';
import { errMessage } from '../lib/log';
import { theme } from '../lib/theme';
import { store } from '../store/core';
import { getProject } from '../store/store';
import type { Task } from '../store/types';
import { AlertIcon } from './icons';
import {
  checkMergeImpact,
  describeImpact,
  impactTitle,
  knownMainBranch,
  mergeImpactCandidates,
  type MergeImpactCheck,
} from '../lib/merge-impact';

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
    const main = root ? knownMainBranch(root) : undefined;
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
    } satisfies MergeImpactCheck);
  };
  const [outcome] = createResource(requestKey, (key) =>
    checkMergeImpact(JSON.parse(key) as MergeImpactCheck),
  );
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

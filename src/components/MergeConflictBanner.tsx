import { For, Show } from 'solid-js';
import { ignoredFilesNote } from '../../electron/shared/file-list';
import { bannerStyle, theme } from '../lib/theme';
import type { Task } from '../store/types';
import { overlapText } from '../lib/readiness-line';
import type { BaseSync, MergeState } from './merge-state';
import { GitBranchIcon, GitMergeIcon, SparkleIcon } from './icons';
import { agentRunning, askAgentToRebase } from './ask-rebase';
import { BaseSyncLine, syncLabel } from './BaseSyncLine';

// Neutral even with conflicts: the banner carries the urgency, and full-strength
// text, not an accent fill, marks the suggested route.
export const buttonStyle = (suggested: boolean, disabled = false) => ({
  padding: '5px 12px',
  background: theme.bgInput,
  border: `1px solid ${theme.border}`,
  'border-radius': 'var(--radius-md)',
  color: suggested ? theme.fg : theme.fgMuted,
  cursor: disabled ? 'not-allowed' : 'pointer',
  'font-size': '12px',
  'font-weight': suggested ? '500' : 'normal',
  'white-space': 'nowrap',
  opacity: disabled ? '0.5' : '1',
});

/**
 * Base moved on: offers to bring it in by rebase, by a merge commit, or by
 * asking the agent. With conflicts, or after an attempt stopped on them, the agent is
 * the suggested route.
 */
export function MergeConflictBanner(props: { task: Task; state: MergeState; onDone: () => void }) {
  const base = () => props.state.baseBranchName();
  // Other uncommitted changes are stashed and put back around the sync.
  const overlap = () => props.state.uncommittedOverlap();
  const isIgnoredInWay = (kind: BaseSync) => props.state.ignoredBy(kind).length > 0;
  // Undefined when the overlap is unknown: then neither overlap line shows.
  const baseOverlap = () =>
    props.state.hasConflicts() ? undefined : props.state.mergeStatus()?.overlapping_files;
  // What a merge would overwrite, a rebase would too.
  const inTheWay = () => overlap().length > 0 || isIgnoredInWay('rebase');
  const mergeOnly = () => isIgnoredInWay('rebase') && !isIgnoredInWay('merge');
  const blocked = (kind: BaseSync) =>
    props.state.worktreeBusy() || overlap().length > 0 || isIgnoredInWay(kind);
  const blockedTitle = (kind: BaseSync) => {
    if (overlap().length) return `Commit or stash your changes before you ${kind}`;
    return isIgnoredInWay(kind) ? `Move the files in the way before you ${kind}` : undefined;
  };
  const canAsk = () => agentRunning(props.task, props.state);
  // Conflicts, a stopped attempt, or files in the way need the full banner; else one quiet line.
  const needsAttention = () =>
    props.state.hasConflicts() || props.state.syncConflict() !== null || inTheWay();
  const agentSuggested = () => props.state.hasConflicts() || props.state.syncConflict() !== null;
  // The merge check found no conflicts, so a single merge commit should go through
  // where replaying the branch commit by commit did not. A check that could not run
  // found nothing either way.
  const mergeInstead = () =>
    props.state.syncConflict() === 'rebase' &&
    !props.state.hasConflicts() &&
    !props.state.mergeStatus()?.conflicts_unknown;
  const askAgent = () => void askAgentToRebase(props.task, props.state, props.onDone);

  // Hidden while the status reloads after a sync, which outdates it. A commit does not.
  const outdated = () => props.state.mergeStatus.loading && !props.state.committing();

  return (
    <Show when={!outdated() && props.state.mergeStatus()}>
      {(status) => (
        <Show when={status().main_ahead_count > 0}>
          <Show
            when={needsAttention()}
            fallback={
              <BaseSyncLine
                task={props.task}
                state={props.state}
                aheadCount={status().main_ahead_count}
                agentRunning={canAsk()}
                onAskAgent={askAgent}
              />
            }
          >
            <div
              style={{
                // A base that moved on is routine; only conflicts need attention now.
                ...(props.state.hasConflicts()
                  ? bannerStyle(theme.error)
                  : {
                      padding: '8px 12px',
                      'border-radius': 'var(--radius-md)',
                      border: `1px solid ${theme.border}`,
                    }),
                'margin-bottom': '28px',
                'font-size': '13px',
              }}
            >
              <div style={{ 'font-weight': props.state.hasConflicts() ? '600' : 'normal' }}>
                <Show
                  when={props.state.hasConflicts()}
                  fallback={
                    <>
                      {base()} has {status().main_ahead_count} new commit
                      {status().main_ahead_count > 1 ? 's' : ''}.
                      {/* Nothing to act on without overlap, so it stays on the heading's line. */}
                      <Show when={baseOverlap()?.length === 0}>
                        <span style={{ color: theme.fgMuted }}>
                          {" No overlap with this branch's files."}
                        </span>
                      </Show>
                    </>
                  }
                >
                  Conflicts with {base()} in {status().conflicting_files.length} file
                  {status().conflicting_files.length > 1 ? 's' : ''}:
                </Show>
              </div>
              <Show when={props.state.hasConflicts()}>
                {/* Capped so a long list does not push the dialog's content out of view. */}
                <ul
                  style={{
                    margin: '4px 0 0',
                    'padding-left': '20px',
                    'max-height': '96px',
                    'overflow-y': 'auto',
                  }}
                >
                  <For each={status().conflicting_files}>{(f) => <li>{f}</li>}</For>
                </ul>
              </Show>
              {/* Checks on this branch never saw those commits; overlap is where that matters. */}
              <Show when={baseOverlap()?.length}>
                <div style={{ 'margin-top': '4px', color: theme.fgMuted }}>
                  {overlapText(baseOverlap() ?? [], status().main_ahead_count)}
                </div>
              </Show>
              <Show when={overlap().length > 0}>
                <div style={{ 'margin-top': '4px' }}>
                  Commit or stash your changes to {overlap().join(', ')} first: {base()} changed
                  them too.
                </div>
              </Show>
              <Show when={isIgnoredInWay('rebase')}>
                <div style={{ 'margin-top': '4px', 'overflow-wrap': 'anywhere' }}>
                  {ignoredFilesNote(
                    mergeOnly() ? 'rebase' : 'update',
                    props.task.worktreePath,
                    props.state.ignoredBy('rebase'),
                  )}
                  {mergeOnly() && ' A merge leaves them alone.'}
                </div>
              </Show>
              <div
                style={{
                  'margin-top': '8px',
                  display: 'flex',
                  'flex-wrap': 'wrap',
                  'align-items': 'center',
                  gap: '6px',
                }}
              >
                <button
                  class="btn-with-icon"
                  type="button"
                  disabled={blocked('rebase')}
                  onClick={() => void props.state.syncWithBase('rebase')}
                  title={
                    blockedTitle('rebase') ?? `Replay this branch's commits on top of ${base()}`
                  }
                  style={buttonStyle(!agentSuggested() && !mergeOnly(), blocked('rebase'))}
                >
                  <GitBranchIcon size={12} />
                  {syncLabel(props.state, 'rebase') ?? 'Rebase'}
                </button>
                <button
                  class="btn-with-icon"
                  type="button"
                  disabled={blocked('merge')}
                  onClick={() => void props.state.syncWithBase('merge')}
                  title={
                    blockedTitle('merge') ??
                    `Add a merge commit that brings ${base()} into this branch; history stays as it is`
                  }
                  style={buttonStyle(!agentSuggested() && mergeOnly(), blocked('merge'))}
                >
                  <GitMergeIcon size={12} />
                  {syncLabel(props.state, 'merge') ?? 'Merge'}
                </button>
                <Show when={canAsk()}>
                  <button
                    class="btn-with-icon"
                    type="button"
                    disabled={props.state.worktreeBusy()}
                    onClick={askAgent}
                    title="Close the dialog and ask the agent to rebase"
                    style={buttonStyle(agentSuggested(), props.state.worktreeBusy())}
                  >
                    <SparkleIcon size={12} />
                    Rebase with AI
                  </button>
                </Show>
              </div>
              <Show when={props.state.syncError()}>
                <div style={{ 'margin-top': '6px', color: theme.error }}>
                  {props.state.syncError()}
                  <Show when={mergeInstead()}>
                    {` Merge ${base()} into the branch instead${canAsk() ? ', or rebase with AI' : ''}.`}
                  </Show>
                </div>
              </Show>
            </div>
          </Show>
        </Show>
      )}
    </Show>
  );
}

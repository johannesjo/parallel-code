import { Show } from 'solid-js';
import { summarizeUncommitted, uncommittedLabel } from '../../electron/shared/uncommitted-work';
import { useDialogHold } from '../lib/dialog-stack';
import { bannerStyle, theme } from '../lib/theme';
import type { Task } from '../store/types';
import { AskToCommit } from './AskToCommit';
import { buttonStyle } from './MergeConflictBanner';
import { StableLabel } from './StableLabel';
import type { MergeState, Uncommitted } from './merge-state';

/** Which merge the dialog offers; none is left once the work is `merged`. */
export type FinishMode = 'local' | 'pr' | 'merged';

/** What is not committed, what follows from it, and the ways to commit it. */
export function UncommittedNotice(props: {
  task: Task;
  state: MergeState;
  /** Empty when they could not be listed. */
  uncommitted: Uncommitted;
  mode: FinishMode;
  onDone: () => void;
}) {
  let commitButton: HTMLButtonElement | undefined;
  let messageField: HTMLInputElement | undefined;
  const suggestedMessage = () => props.task.name;
  useDialogHold(() => {
    const message = props.state.commitMessage();
    return message !== null && message !== suggestedMessage();
  });
  const count = () => props.uncommitted.files.length;
  const committable = () => props.uncommitted.committable.length;
  const busy = () => props.state.worktreeBusy() || props.state.merging();
  const label = () =>
    count()
      ? uncommittedLabel(summarizeUncommitted(props.uncommitted.files))
      : 'Uncommitted changes in the worktree';
  const consequence = () => {
    const they = count() === 1 ? 'It is' : 'They are';
    if (props.mode === 'merged' || props.state.alreadyLanded())
      return `${they} not in ${props.state.baseBranchName()}.`;
    if (!props.state.hasCommittedChangesToMerge()) return 'Nothing to merge yet.';
    const lost = props.mode === 'local' && props.state.removesWorktree();
    return `${they} not part of this merge${lost ? ' and will be deleted with the worktree' : ''}.`;
  };

  return (
    <div
      style={{
        ...bannerStyle(theme.warning),
        'margin-bottom': '12px',
        'font-size': '13px',
        'overflow-wrap': 'anywhere',
      }}
    >
      <div>{label()}.</div>
      {/* A line of its own, so it can follow the options below without moving anything. */}
      <div>{consequence()}</div>
      {/* On another branch than the task's, a commit would not reach this merge. */}
      <Show when={!props.state.hasBranchMismatch()}>
        <Show
          when={props.state.commitMessage() !== null}
          fallback={
            <AskToCommit task={props.task} onDone={props.onDone}>
              <Show when={committable()}>
                <button
                  ref={commitButton}
                  type="button"
                  disabled={busy()}
                  onClick={() => {
                    props.state.setCommitMessage(suggestedMessage());
                    messageField?.focus();
                    messageField?.select();
                  }}
                  style={buttonStyle(!props.task.agentIds[0], busy())}
                >
                  Commit {committable()} file{committable() === 1 ? '' : 's'}…
                </button>
              </Show>
            </AskToCommit>
          }
        >
          <CommitForm
            fieldRef={(field) => (messageField = field)}
            state={props.state}
            message={props.state.commitMessage() ?? ''}
            onCancel={() => {
              props.state.setCommitMessage(null);
              commitButton?.focus();
            }}
          />
        </Show>
      </Show>
      <Show when={props.state.commitError()}>
        {(error) => (
          <div
            role="alert"
            style={{
              'margin-top': '8px',
              color: theme.error,
              opacity: props.state.committing() ? '0.5' : '1',
              // A hook can print a lot: it scrolls here instead of pushing the rest away.
              'white-space': 'pre-wrap',
              'max-height': '120px',
              'overflow-y': 'auto',
            }}
          >
            {`Commit failed:${error().includes('\n') ? '\n' : ' '}${error()}`}
          </div>
        )}
      </Show>
    </div>
  );
}

/** The commit message, in place of the buttons it came from and as tall. */
function CommitForm(props: {
  fieldRef: (field: HTMLInputElement) => void;
  state: MergeState;
  message: string;
  onCancel: () => void;
}) {
  const disabled = () =>
    !props.message.trim() || props.state.worktreeBusy() || props.state.merging();
  return (
    <form
      style={{ display: 'flex', gap: '8px', 'margin-top': '8px' }}
      onSubmit={(e) => {
        e.preventDefault();
        if (disabled()) return;
        const dialog = e.currentTarget.closest<HTMLElement>('[role="dialog"]');
        void props.state.commitUncommitted(props.message.trim()).then(() => {
          // This form goes once its files are committed; the keyboard stays in the dialog.
          if (document.activeElement === document.body) dialog?.focus();
        });
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.isComposing) return;
        // Taken here, so the dialog stays open. A commit that runs needs the message for the
        // next try, should it fail.
        e.preventDefault();
        if (!props.state.committing()) props.onCancel();
      }}
    >
      <input
        ref={(field) => props.fieldRef(field)}
        type="text"
        class="input-field"
        aria-label="Commit message"
        placeholder="Commit message"
        value={props.message}
        // Not disabled, which would drop the focus and with it the next try after a failure.
        readOnly={props.state.committing()}
        onInput={(e) => props.state.setCommitMessage(e.currentTarget.value)}
        style={{
          flex: '1',
          'min-width': '0',
          padding: '5px 10px',
          background: theme.bgInput,
          border: `1px solid ${theme.border}`,
          'border-radius': 'var(--radius-md)',
          color: theme.fg,
          'font-size': '12px',
        }}
      />
      <button
        class="btn-with-icon"
        type="submit"
        disabled={disabled()}
        style={buttonStyle(true, disabled())}
      >
        <StableLabel
          text={props.state.committing() ? 'Committing…' : 'Commit'}
          reserve="Committing…"
        />
      </button>
      <button
        type="button"
        disabled={props.state.committing()}
        onClick={() => props.onCancel()}
        style={buttonStyle(false, props.state.committing())}
      >
        Cancel
      </button>
    </form>
  );
}

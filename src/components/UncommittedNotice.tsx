import { Show, createSignal, onMount, untrack } from 'solid-js';
import type { ChangedFile } from '../ipc/types';
import { summarizeUncommitted, uncommittedLabel } from '../lib/claude-cloud';
import { useDialogHold } from '../lib/dialog-stack';
import { bannerStyle, theme } from '../lib/theme';
import type { Task } from '../store/types';
import { AskToCommit } from './AskToCommit';
import { buttonStyle } from './MergeConflictBanner';
import { StableLabel } from './StableLabel';
import type { MergeState } from './merge-state';

/** Which merge the dialog offers; none is left once the work is `merged`. */
export type FinishMode = 'local' | 'pr' | 'merged';

/** What is not committed, what follows from it, and the ways to commit it. */
export function UncommittedNotice(props: {
  task: Task;
  state: MergeState;
  /** Empty when they could not be listed. */
  files: ChangedFile[];
  mode: FinishMode;
  onDone: () => void;
}) {
  const [writing, setWriting] = createSignal(false);
  let commitButton: HTMLButtonElement | undefined;
  const count = () => props.files.length;
  const busy = () => props.state.worktreeBusy() || props.state.merging();
  const label = () =>
    count()
      ? uncommittedLabel(summarizeUncommitted(props.files))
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
          when={writing()}
          fallback={
            <AskToCommit task={props.task} onDone={props.onDone}>
              <Show when={count()}>
                <button
                  ref={commitButton}
                  type="button"
                  disabled={busy()}
                  onClick={() => setWriting(true)}
                  style={buttonStyle(!props.task.agentIds[0], busy())}
                >
                  Commit {count()} file{count() === 1 ? '' : 's'}…
                </button>
              </Show>
            </AskToCommit>
          }
        >
          <CommitForm
            state={props.state}
            initialMessage={props.task.name}
            onCancel={() => {
              setWriting(false);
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
function CommitForm(props: { state: MergeState; initialMessage: string; onCancel: () => void }) {
  const initial = untrack(() => props.initialMessage);
  const [message, setMessage] = createSignal(initial);
  useDialogHold(() => message() !== initial);
  let field: HTMLInputElement | undefined;
  onMount(() => {
    field?.focus();
    field?.select();
  });
  const disabled = () => !message().trim() || props.state.worktreeBusy() || props.state.merging();
  return (
    <form
      style={{ display: 'flex', gap: '8px', 'margin-top': '8px' }}
      onSubmit={(e) => {
        e.preventDefault();
        if (disabled()) return;
        const dialog = e.currentTarget.closest<HTMLElement>('[role="dialog"]');
        void props.state.commitUncommitted(message().trim()).then(() => {
          // This form goes once its files are committed; the keyboard stays in the dialog.
          if (document.activeElement === document.body) dialog?.focus();
        });
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.isComposing) return;
        // Taken here, so the dialog stays open.
        e.preventDefault();
        props.onCancel();
      }}
    >
      <input
        ref={field}
        type="text"
        class="input-field"
        aria-label="Commit message"
        placeholder="Commit message"
        value={message()}
        // Not disabled, which would drop the focus and with it the next try after a failure.
        readOnly={props.state.committing()}
        onInput={(e) => setMessage(e.currentTarget.value)}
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

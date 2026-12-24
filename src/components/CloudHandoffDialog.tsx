import { Show, createEffect, createSignal, createUniqueId, on } from 'solid-js';
import { uncommittedLabel } from '../../electron/shared/uncommitted-work';
import { errMessage } from '../lib/log';
import {
  type CloudHandoffFacts,
  cloudHandoffPrompt,
  cloudHandoffPromptFor,
  commitForCloudHandoff,
  commitsByDefault,
  loadCloudHandoffFacts,
  NewFilesSinceShownError,
  startCloudSession,
} from '../store/store';
import { theme } from '../lib/theme';
import type { Task } from '../store/types';
import { ConfirmDialog } from './ConfirmDialog';
import { ClaudeIcon } from './icons';
import { messageFieldStyle } from './MergeSection';
import { createPushRun } from './push-run';

interface CloudHandoffDialogProps {
  open: boolean;
  task: Task;
  /** Shows the task, where the cloud session's terminal opens. */
  showTask: () => void;
  onDone: () => void;
}

/**
 * Confirms a cloud handoff: optionally commits the uncommitted changes and pushes
 * the branch, since the cloud clones it from GitHub, then runs `claude --cloud` in a
 * new task terminal. The prompt carries what the repository cannot tell the cloud
 * session: the task's goal, the latest instructions and the state of the branch.
 */
export function CloudHandoffDialog(props: CloudHandoffDialogProps) {
  const promptId = createUniqueId();
  const [prompt, setPrompt] = createSignal('');
  const [push, setPush] = createSignal(true);
  const [facts, setFacts] = createSignal<CloudHandoffFacts>();
  const [commit, setCommit] = createSignal(true);
  const [committing, setCommitting] = createSignal(false);
  const [commitError, setCommitError] = createSignal('');
  // Set once the user types in the prompt; from then on the dialog never rewrites it.
  const [promptEdited, setPromptEdited] = createSignal(false);
  const pushRun = createPushRun({
    get task() {
      return props.task;
    },
    onStart: () => undefined,
    onDone: () => undefined,
  });
  const canPush = () => props.task.gitIsolation === 'worktree';
  const busy = () => committing() || pushRun.pushing();
  /** Uncommitted changes the push would leave behind unless committed first. */
  const uncommitted = () => {
    const changes = facts()?.uncommitted;
    return canPush() && push() && changes?.count ? changes : undefined;
  };
  const commitsChanges = () => !!uncommitted() && commit();
  // Each opening is one attempt; a commit or push that outlives its attempt starts nothing.
  let attempt = 0;

  // Only opening refills the prompt; task updates while it is open keep the user's edits.
  createEffect(
    on(
      () => props.open,
      (open) => {
        attempt++;
        if (!open) return;
        const mine = attempt;
        setFacts(undefined);
        setPromptEdited(false);
        setCommit(true);
        setCommitError('');
        setPrompt(cloudHandoffPromptFor(props.task));
        pushRun.reset();
        void loadCloudHandoffFacts(props.task).then((loaded) => {
          if (mine !== attempt) return;
          setCommit(commitsByDefault(loaded.uncommitted));
          setFacts(loaded);
        });
      },
    ),
  );

  // The prompt says whether uncommitted changes stay behind, so it follows the
  // checkboxes until the user edits it.
  createEffect(() => {
    const loaded = facts();
    if (!loaded || promptEdited()) return;
    const changes = loaded.uncommitted.count > 0;
    const leftBehind = changes && !(canPush() && push() && commit());
    setPrompt(cloudHandoffPrompt(loaded, leftBehind));
  });

  async function confirm(): Promise<void> {
    // Before the facts arrive, the dialog cannot tell what the push would leave behind.
    if (busy() || !facts()) return;
    const mine = attempt;
    setCommitError('');
    if (commitsChanges()) {
      setCommitting(true);
      try {
        await commitForCloudHandoff(props.task, facts()?.shownPaths ?? []);
      } catch (err) {
        setCommitError(errMessage(err));
        // Show the new files, with the commit unticked again as for any new files.
        if (err instanceof NewFilesSinceShownError) {
          const loaded = await loadCloudHandoffFacts(props.task);
          if (mine !== attempt) return;
          setCommit(commitsByDefault(loaded.uncommitted));
          setFacts(loaded);
        }
        return;
      } finally {
        setCommitting(false);
      }
      // Committed: a retry after a failed push must not try again.
      setFacts(
        (current) => current && { ...current, uncommitted: { count: 0, untracked: 0, paths: [] } },
      );
      if (mine !== attempt) return;
    }
    if (canPush() && push() && !(await pushRun.start())) return;
    // Cancelled while the push ran: the branch is pushed, but nothing starts.
    if (mine !== attempt) return;
    startCloudSession(props.task.id, prompt());
    props.showTask();
    props.onDone();
  }

  return (
    <ConfirmDialog
      open={props.open}
      title="Continue in cloud"
      titleIcon={<ClaudeIcon size={16} />}
      width="520px"
      // Closing during the push means the session never starts.
      closeOnBackdrop={!promptEdited() && !busy()}
      confirmLabel="Start cloud session"
      confirmLoading={busy()}
      confirmDisabled={!prompt().trim() || busy() || !facts()}
      autoFocusCancel={false}
      message={
        <div style={{ display: 'flex', 'flex-direction': 'column', gap: '10px' }}>
          <p style={{ margin: '0' }}>
            Starts a Claude Code session on claude.ai from <code>{props.task.branchName}</code>.
            When it clones from GitHub, only pushed commits reach it. Without a remote or the Claude
            GitHub App, Claude Code uploads the local repository instead, including uncommitted
            changes to tracked files. The local agent keeps running. The task keeps the session's
            link, so its menu can open the session or bring it back here.
          </p>
          <label for={promptId} style={{ 'font-size': '12px', color: theme.fgMuted }}>
            Prompt for the cloud session
          </label>
          <textarea
            id={promptId}
            value={prompt()}
            rows={6}
            disabled={busy()}
            onInput={(e) => {
              setPromptEdited(true);
              setPrompt(e.currentTarget.value);
            }}
            style={{ ...messageFieldStyle, resize: 'vertical' }}
          />
          <Show when={canPush()}>
            <label style={{ display: 'flex', gap: '8px', 'align-items': 'center' }}>
              <input
                type="checkbox"
                checked={push()}
                disabled={busy()}
                onChange={(e) => setPush(e.currentTarget.checked)}
              />
              Push {props.task.branchName} to origin first
            </label>
          </Show>
          {/* Reserved while the branch is read and when Push is unticked, so the
              buttons below do not move under the pointer. */}
          <Show when={canPush()}>
            <label
              style={{
                display: 'flex',
                gap: '8px',
                'align-items': 'center',
                visibility: uncommitted() ? 'visible' : 'hidden',
              }}
            >
              <input
                type="checkbox"
                checked={commit()}
                disabled={busy() || !uncommitted()}
                onChange={(e) => setCommit(e.currentTarget.checked)}
              />
              Commit {uncommittedLabel(uncommitted() ?? { count: 0, paths: [] })} first
            </label>
          </Show>
          {/* Reserved, so a failed push does not move the fields above. */}
          <p
            role="alert"
            style={{
              margin: '0',
              'min-height': '18px',
              'font-size': '12px',
              color: theme.error,
              visibility: pushRun.error() || commitError() ? 'visible' : 'hidden',
            }}
          >
            {commitError() ? `Commit failed: ${commitError()}` : `Push failed: ${pushRun.error()}`}
          </p>
        </div>
      }
      onConfirm={() => void confirm()}
      onCancel={props.onDone}
    />
  );
}

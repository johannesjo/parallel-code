import { Show, createEffect, createSignal, createUniqueId, on } from 'solid-js';
import { IPC } from '../../electron/ipc/channels';
import { invoke } from '../lib/ipc';
import { errMessage, warn as logWarn } from '../lib/log';
import {
  cloudHandoffPromptFor,
  cloudHandoffPromptWithGit,
  hasUncommittedChanges,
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
 * Confirms a cloud handoff: optionally pushes the branch, since the cloud
 * clones it from GitHub, then runs `claude --cloud` in a new task terminal.
 */
export function CloudHandoffDialog(props: CloudHandoffDialogProps) {
  const promptId = createUniqueId();
  const [prompt, setPrompt] = createSignal('');
  const [push, setPush] = createSignal(true);
  const [uncommitted, setUncommitted] = createSignal(false);
  const [commitWip, setCommitWip] = createSignal(true);
  const [commitError, setCommitError] = createSignal('');
  // The prompt is refilled with git facts once read, unless the user already edited it.
  let promptEdited = false;
  const pushRun = createPushRun({
    get task() {
      return props.task;
    },
    onStart: () => undefined,
    onDone: () => undefined,
  });
  const canPush = () => props.task.gitIsolation === 'worktree';
  // Each opening is one attempt; a push that outlives its attempt starts nothing.
  let attempt = 0;

  // Only opening refills the prompt; task updates while it is open keep the user's edits.
  createEffect(
    on(
      () => props.open,
      (open) => {
        attempt++;
        if (!open) return;
        const mine = attempt;
        promptEdited = false;
        setUncommitted(false);
        setCommitWip(true);
        setCommitError('');
        setPrompt(cloudHandoffPromptFor(props.task));
        pushRun.reset();
        void (async () => {
          const dirty = await hasUncommittedChanges(props.task);
          const full = await cloudHandoffPromptWithGit(props.task, { uncommitted: dirty });
          if (mine !== attempt) return;
          setUncommitted(dirty);
          if (!promptEdited) setPrompt(full);
        })().catch((err: unknown) =>
          logWarn('cloud-handoff', 'Reading branch facts failed', { err: String(err) }),
        );
      },
    ),
  );

  async function confirm(): Promise<void> {
    const mine = attempt;
    setCommitError('');
    if (canPush() && push() && uncommitted() && commitWip()) {
      try {
        await invoke(IPC.CommitAll, {
          worktreePath: props.task.worktreePath,
          message: 'wip: hand off to cloud',
        });
        setUncommitted(false);
      } catch (err) {
        setCommitError(errMessage(err));
        return;
      }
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
      confirmLabel="Start cloud session"
      confirmLoading={pushRun.pushing()}
      confirmDisabled={!prompt().trim() || pushRun.pushing()}
      autoFocusCancel={false}
      message={
        <div style={{ display: 'flex', 'flex-direction': 'column', gap: '10px' }}>
          <p style={{ margin: '0' }}>
            Starts a Claude Code session on claude.ai from <code>{props.task.branchName}</code>.
            When it clones from GitHub, only pushed commits reach it. Without a remote or the Claude
            GitHub App, Claude Code uploads the local repository instead, including uncommitted
            changes to tracked files. The local agent keeps running.
          </p>
          <label for={promptId} style={{ 'font-size': '12px', color: theme.fgMuted }}>
            Prompt for the cloud session
          </label>
          <textarea
            id={promptId}
            value={prompt()}
            rows={6}
            disabled={pushRun.pushing()}
            onInput={(e) => {
              promptEdited = true;
              setPrompt(e.currentTarget.value);
            }}
            style={{ ...messageFieldStyle, resize: 'vertical' }}
          />
          <Show when={canPush()}>
            <label style={{ display: 'flex', gap: '8px', 'align-items': 'center' }}>
              <input
                type="checkbox"
                checked={push()}
                disabled={pushRun.pushing()}
                onChange={(e) => setPush(e.currentTarget.checked)}
              />
              Push {props.task.branchName} to origin first
            </label>
          </Show>
          <Show when={canPush() && push() && uncommitted()}>
            <label style={{ display: 'flex', gap: '8px', 'align-items': 'center' }}>
              <input
                type="checkbox"
                checked={commitWip()}
                disabled={pushRun.pushing()}
                onChange={(e) => setCommitWip(e.currentTarget.checked)}
              />
              Commit uncommitted changes as a WIP commit so they reach the cloud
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

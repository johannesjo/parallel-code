import { Show, createResource } from 'solid-js';
import { invoke } from '../lib/ipc';
import { IPC } from '../../electron/ipc/channels';
import { armSpCompletion, closeTask, getProject, getCoordinatorCloseWarning } from '../store/store';
import { store } from '../store/core';
import { boardSidePanelOpen } from '../store/project-pages';
import { closeSidePanel } from './BoardSidePanel';
import { ConfirmDialog } from './ConfirmDialog';
import { RetroButton, closeRetroPrompt } from './RetroButton';
import { theme, bannerStyle } from '../lib/theme';
import type { Task } from '../store/types';
import type { WorktreeStatus } from '../ipc/types';

interface CloseTaskDialogProps {
  open: boolean;
  task: Task;
  onDone: () => void;
}

export function shouldDisableCloseTaskConfirm(
  task: Pick<Task, 'gitIsolation' | 'externalWorktree'>,
  worktreeStatusLoading: boolean,
): boolean {
  return worktreeStatusLoading && task.gitIsolation === 'worktree' && !task.externalWorktree;
}

/**
 * Closes the task without asking; callers have already confirmed or checked it is safe.
 * With a `mergedHead` it stays open if it turns out to hold more than that commit.
 */
export function closeTaskNow(taskId: string, kind: 'merged' | 'closed', mergedHead?: string): void {
  // The board's side panel goes at once; the card shows the teardown.
  if (boardSidePanelOpen() && store.activeTaskId === taskId) closeSidePanel();
  armSpCompletion(taskId, { kind });
  void closeTask(taskId, { mergedHead });
}

export function CloseTaskDialog(props: CloseTaskDialogProps) {
  const [worktreeStatus] = createResource(
    () =>
      props.open && props.task.gitIsolation === 'worktree' && !props.task.externalWorktree
        ? {
            worktreePath: props.task.worktreePath,
            baseBranch: props.task.baseBranch,
            forTaskClose: true,
          }
        : null,
    (args) => invoke<WorktreeStatus>(IPC.GetWorktreeStatus, args),
  );
  // Reading an errored resource throws; such a check counts as unreadable instead.
  const status = () => (worktreeStatus.error ? undefined : worktreeStatus());
  const unreadable = () => Boolean(worktreeStatus.error) || status()?.unreadable === true;
  const hasCommitsToLose = () => status()?.has_commits_ahead ?? status()?.has_committed_changes;
  const confirmWaitingForStatus = () =>
    shouldDisableCloseTaskConfirm(props.task, worktreeStatus.loading);
  const deletesWorktree = () =>
    props.task.gitIsolation === 'worktree' && !props.task.externalWorktree;
  const agentRunning = () => {
    const id = props.task.agentIds[0];
    return !!id && store.agents[id]?.status === 'running';
  };

  return (
    <ConfirmDialog
      open={props.open}
      title="Close task"
      message={
        <div>
          <Show when={getCoordinatorCloseWarning(props.task.id)}>
            {(warning) => (
              <div
                style={{
                  'margin-bottom': '12px',
                  'font-size': '12px',
                  color: theme.warning,
                  background: `color-mix(in srgb, ${theme.warning} 8%, transparent)`,
                  padding: '8px 12px',
                  'border-radius': 'var(--radius-md)',
                  border: `1px solid color-mix(in srgb, ${theme.warning} 20%, transparent)`,
                  'font-weight': '600',
                }}
              >
                {warning()}
              </div>
            )}
          </Show>
          <Show when={props.task.closeSuggestion}>
            {(suggestion) => (
              <p style={{ margin: '0 0 12px' }}>
                The coordinator suggested closing this task: {suggestion().reason}
              </p>
            )}
          </Show>
          <Show when={props.task.gitIsolation !== 'worktree'}>
            <p style={{ margin: '0' }}>
              This will stop all running agents and shells for this task. No git operations will be
              performed.
            </p>
          </Show>
          <Show when={props.task.gitIsolation === 'worktree'}>
            <Show
              when={
                !props.task.externalWorktree &&
                (status()?.has_uncommitted_changes || hasCommitsToLose() || unreadable())
              }
            >
              <div
                style={{
                  'margin-bottom': '12px',
                  display: 'flex',
                  'flex-direction': 'column',
                  gap: '8px',
                }}
              >
                <Show when={unreadable()}>
                  <div
                    style={{
                      ...bannerStyle(theme.warning),
                      'font-size': '13px',
                      'font-weight': '600',
                    }}
                  >
                    Warning: Git could not check this worktree for uncommitted changes or unmerged
                    commits.
                  </div>
                </Show>
                <Show when={status()?.has_uncommitted_changes}>
                  <div
                    style={{
                      ...bannerStyle(theme.warning),
                      'font-size': '13px',
                      'font-weight': '600',
                    }}
                  >
                    Warning: There are uncommitted changes that will be permanently lost.
                  </div>
                </Show>
                <Show when={hasCommitsToLose()}>
                  <div
                    style={{
                      ...bannerStyle(theme.warning),
                      'font-size': '13px',
                      'font-weight': '600',
                    }}
                  >
                    Warning: This branch has commits outside the history of{' '}
                    {status()?.base_branch ?? 'its base branch'}.
                  </div>
                </Show>
              </div>
            </Show>
            {(() => {
              const project = getProject(props.task.projectId);
              const willDeleteBranch = props.task.externalWorktree
                ? false
                : (project?.deleteBranchOnClose ?? true);
              return (
                <>
                  <p style={{ margin: '0 0 8px' }}>
                    {props.task.externalWorktree
                      ? 'This will stop all running agents and shells and remove the imported task from Parallel Code. The existing git worktree will be left untouched.'
                      : willDeleteBranch
                        ? 'This action cannot be undone. The following will be permanently deleted:'
                        : 'The worktree will be removed but the branch will be kept:'}
                  </p>
                  <Show when={!props.task.externalWorktree}>
                    <ul
                      style={{
                        margin: '0',
                        'padding-left': '20px',
                        display: 'flex',
                        'flex-direction': 'column',
                        gap: '4px',
                      }}
                    >
                      <Show when={willDeleteBranch}>
                        <li>
                          Local feature branch <strong>{props.task.branchName}</strong>
                        </li>
                      </Show>
                      <li>
                        Worktree at <strong>{props.task.worktreePath}</strong>
                      </li>
                      <Show when={!willDeleteBranch}>
                        <li style={{ color: theme.fgMuted }}>
                          Branch <strong>{props.task.branchName}</strong> will be kept
                        </li>
                      </Show>
                    </ul>
                  </Show>
                </>
              );
            })()}
          </Show>
          {/* Abandoned sessions are where the most time was lost, and they never reach Finish. */}
          <Show when={agentRunning()}>
            <div style={{ 'margin-top': '16px' }}>
              <RetroButton
                task={props.task}
                prompt={closeRetroPrompt(deletesWorktree())}
                // The retro happens in the agent's session, so the task stays open.
                onSent={() => props.onDone()}
              />
            </div>
          </Show>
        </div>
      }
      confirmLabel={
        props.task.gitIsolation !== 'worktree' || props.task.externalWorktree ? 'Close' : 'Delete'
      }
      // Don't allow deleting before the dirty-worktree check resolves — the
      // uncommitted/unmerged warnings above only render once it has.
      confirmDisabled={confirmWaitingForStatus()}
      confirmLoading={confirmWaitingForStatus()}
      danger={props.task.gitIsolation === 'worktree' && !props.task.externalWorktree}
      onConfirm={() => {
        props.onDone();
        closeTaskNow(props.task.id, 'closed');
      }}
      onCancel={() => props.onDone()}
    />
  );
}

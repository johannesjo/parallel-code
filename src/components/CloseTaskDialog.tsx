import { For, Show, createResource } from 'solid-js';
import { armSpCompletion, closeTask, getProject, getCoordinatorCloseWarning } from '../store/store';
import { store } from '../store/core';
import { armLibraryOutcome } from '../store/library';
import { boardSidePanelOpen } from '../store/project-pages';
import { closeStartsNotice } from '../store/task-suggestions';
import { readCloseLosses } from '../store/task-close-losses';
import { closeSidePanel } from './BoardSidePanel';
import { ConfirmDialog } from './ConfirmDialog';
import { RetroButton, closeRetroPrompt } from './RetroButton';
import { theme, bannerStyle } from '../lib/theme';
import type { Task } from '../store/types';

interface CloseTaskDialogProps {
  open: boolean;
  task: Task;
  onDone: () => void;
}

export function shouldDisableCloseTaskConfirm(
  task: Pick<Task, 'gitIsolation' | 'externalWorktree'>,
  lossesLoading: boolean,
): boolean {
  return lossesLoading && task.gitIsolation === 'worktree' && !task.externalWorktree;
}

/**
 * Closes the task without asking; callers have already confirmed or checked it is safe.
 * With a `mergedHead` it stays open if it turns out to hold more than that commit.
 */
export function closeTaskNow(
  taskId: string,
  kind: 'merged' | 'closed',
  mergedHead?: string,
): Promise<void> {
  // The board's side panel goes at once; the card shows the teardown.
  if (boardSidePanelOpen() && store.activeTaskId === taskId) closeSidePanel();
  armSpCompletion(taskId, { kind });
  if (kind === 'merged') armLibraryOutcome(taskId, 'merged');
  return closeTask(taskId, { mergedHead });
}

export function CloseTaskDialog(props: CloseTaskDialogProps) {
  const deletesWorktree = () =>
    props.task.gitIsolation === 'worktree' && !props.task.externalWorktree;
  const [losses] = createResource(
    () => props.open && deletesWorktree() && props.task,
    readCloseLosses,
  );
  const confirmWaitingForLosses = () => shouldDisableCloseTaskConfirm(props.task, losses.loading);
  const agentRunning = () => {
    const id = props.task.agentIds[0];
    return !!id && store.agents[id]?.status === 'running';
  };

  return (
    <ConfirmDialog
      open={props.open}
      title="Close task"
      message={
        // Paths and branch names have no spaces to break at; the dialog must not scroll sideways.
        <div style={{ 'overflow-wrap': 'anywhere' }}>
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
                  border: `1px solid var(--tint-border, color-mix(in srgb, ${theme.warning} 20%, transparent))`,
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
            <Show when={deletesWorktree() && losses()?.length}>
              <div
                style={{
                  'margin-bottom': '12px',
                  display: 'flex',
                  'flex-direction': 'column',
                  gap: '8px',
                }}
              >
                <For each={losses()}>
                  {(loss) => (
                    <div
                      style={{
                        ...bannerStyle(theme.warning),
                        'font-size': '13px',
                        'font-weight': '600',
                      }}
                    >
                      Warning: {loss}
                    </div>
                  )}
                </For>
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
          <Show when={closeStartsNotice(props.task)}>
            {(notice) => <p style={{ margin: '12px 0 0' }}>{notice()}</p>}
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
      confirmLabel={deletesWorktree() ? 'Close and delete' : 'Close'}
      // Don't allow deleting before the check resolves — the
      // uncommitted/unmerged warnings above only render once it has.
      confirmDisabled={confirmWaitingForLosses()}
      confirmLoading={confirmWaitingForLosses()}
      danger={deletesWorktree()}
      onConfirm={() => {
        props.onDone();
        void closeTaskNow(props.task.id, 'closed');
      }}
      onCancel={() => props.onDone()}
    />
  );
}

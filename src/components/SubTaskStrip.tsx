import './Delegation.css';
import { For, Show, createMemo, createSignal, createUniqueId } from 'solid-js';
import { store, getTaskDotStatus, showNotification } from '../store/store';
import { agentThreads, openThread } from '../store/agent-threads';
import { getChildAttentionSummary } from '../store/sidebar-attention';
import { invoke } from '../lib/ipc';
import { errMessage } from '../lib/log';
import { IPC } from '../../electron/ipc/channels';
import { StatusDot, getDotTooltip } from './StatusDot';
import { getTaskAttentionState } from '../store/taskStatus';
import { theme } from '../lib/theme';
import { sf } from '../lib/fontScale';
import { MCPLogDialog } from './MCPLogDialog';
import { ChevronDownIcon, ChevronRightIcon, StopIcon } from './icons';

interface SubTaskStripProps {
  coordinatorTaskId: string;
}

export function SubTaskStrip(props: SubTaskStripProps) {
  const [showLogs, setShowLogs] = createSignal(false);
  const summary = createMemo(() => getChildAttentionSummary(props.coordinatorTaskId));

  // Archived (collapsed) children live in the sidebar's archived group, not here.
  const subTasks = createMemo(() => agentThreads(props.coordinatorTaskId));

  // `urgent` tones get a tinted chip; plain merged work stays neutral.
  const taskTone = (
    task: (typeof store.tasks)[string],
  ): { color: string; label: string; urgent: boolean; detail?: string } | null => {
    if (task.landingState === 'landed_pending_review') {
      return { color: theme.warning, label: 'Merged · review pending', urgent: true };
    }
    if (task.landingState === 'reviewed') {
      return { color: theme.success, label: 'Merged', urgent: false };
    }
    if (
      task.landingState === 'landed_cleanup_failed' ||
      task.landingState === 'landing_escalated'
    ) {
      return {
        color: theme.warning,
        label:
          task.landingState === 'landed_cleanup_failed'
            ? 'Merged · cleanup failed'
            : 'Merge needs attention',
        urgent: true,
      };
    }
    if (task.landingState === 'landing_failed') {
      return { color: theme.error, label: 'Merge failed', urgent: true };
    }
    // Not urgent: nothing is lost by leaving it open until the user gets to it.
    if (task.closeSuggestion)
      return {
        color: theme.fgSubtle,
        label: 'Close suggested',
        urgent: false,
        detail: task.closeSuggestion.reason,
      };
    if (task.signalDoneReceived)
      return {
        color: theme.warning,
        label: task.integrationPolicy === 'review' ? 'Awaiting review' : 'Work complete',
        urgent: true,
      };
    return null;
  };

  // Wrapped rows keep every subtask visible in narrow columns; the toggle lets
  // a long list give its height back to the terminal.
  const [expanded, setExpanded] = createSignal(true);
  const listId = createUniqueId();

  return (
    <>
      <Show when={showLogs()}>
        <MCPLogDialog onClose={() => setShowLogs(false)} />
      </Show>
      <Show when={subTasks().length > 0 || summary() || store.verboseLogging}>
        <div
          class="subtask-strip"
          style={{ background: theme.bgInput, 'border-bottom': `1px solid ${theme.border}` }}
        >
          <div class="subtask-strip-header">
            <Show when={subTasks().length > 0}>
              <button
                class="subtask-strip-toggle"
                aria-expanded={expanded()}
                aria-controls={listId}
                onClick={(e) => {
                  e.stopPropagation();
                  setExpanded((v) => !v);
                }}
              >
                <Show when={expanded()} fallback={<ChevronRightIcon size={12} />}>
                  <ChevronDownIcon size={12} />
                </Show>
                Subtasks ({subTasks().length})
              </button>
            </Show>
            <Show when={summary()}>
              {(text) => <span class="subtask-strip-summary">{text()}</span>}
            </Show>
            <Show when={store.verboseLogging}>
              <button
                class="subtask-strip-logs"
                onClick={() => setShowLogs(true)}
                title="View MCP logs"
              >
                MCP logs
              </button>
            </Show>
          </div>
          {/* Stays mounted while collapsed so the toggle's aria-controls resolves. */}
          <Show when={subTasks().length > 0}>
            <ul id={listId} class="subtask-strip-list" hidden={!expanded()}>
              <For each={subTasks()}>
                {(task) => {
                  const tone = () => taskTone(task);
                  return (
                    <li class="subtask-strip-item">
                      <button
                        class="subtask-chip"
                        data-keeps-task-in-background
                        onClick={(e) => {
                          e.stopPropagation();
                          openThread(task.id);
                        }}
                        title={`${task.name} — ${tone()?.label ?? getDotTooltip(getTaskDotStatus(task.id), getTaskAttentionState(task.id), task.id)}${tone()?.detail ? `: ${tone()?.detail}` : ''}`}
                        data-urgent={tone()?.urgent ? '' : undefined}
                        style={{ '--tone': tone()?.color, 'font-size': sf(11) }}
                      >
                        <Show
                          when={tone()}
                          fallback={
                            <StatusDot
                              status={getTaskDotStatus(task.id)}
                              attention={getTaskAttentionState(task.id)}
                              taskId={task.id}
                              size="sm"
                            />
                          }
                        >
                          {(t) => (
                            <span style={{ color: t().color, display: 'inline-flex' }}>
                              <span aria-hidden="true">●</span>
                            </span>
                          )}
                        </Show>
                        <span class="subtask-name">{task.name}</span>
                        <span
                          class="subtask-status"
                          style={{ color: tone()?.color ?? theme.fgSubtle }}
                        >
                          {tone()?.label ??
                            getDotTooltip(
                              getTaskDotStatus(task.id),
                              getTaskAttentionState(task.id),
                              task.id,
                            ).split(' — ')[0]}
                        </span>
                      </button>
                      <Show
                        when={task.agentIds.some((id) => store.agents[id]?.status === 'running')}
                      >
                        <button
                          class="subtask-stop"
                          title={`Stop ${task.name}; keep its worktree`}
                          aria-label={`Stop ${task.name}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            void Promise.all(
                              task.agentIds.map((agentId) => invoke(IPC.KillAgent, { agentId })),
                            ).catch((error: unknown) =>
                              showNotification(errMessage(error), { tone: 'error' }),
                            );
                          }}
                        >
                          <StopIcon size={12} />
                        </button>
                      </Show>
                    </li>
                  );
                }}
              </For>
            </ul>
          </Show>
        </div>
      </Show>
    </>
  );
}

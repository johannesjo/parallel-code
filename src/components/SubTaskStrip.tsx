import './Delegation.css';
import { For, Show, createMemo, createSignal, createUniqueId, onMount } from 'solid-js';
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
import { Dialog } from './Dialog';
import { ChevronDownIcon, ChevronRightIcon, CloseIcon, StopIcon, SyncIcon } from './icons';

interface SubTaskStripProps {
  /** Its threads are listed: see isThreadOf. */
  coordinatorTaskId: string;
  /** Names the list; Project chat's tasks are not its subtasks. */
  label?: string;
}

interface MCPLogEntry {
  level: 'info' | 'error';
  msg: string;
  ts: number;
}

function MCPLogModal(props: { onClose: () => void }) {
  const [logs, setLogs] = createSignal<MCPLogEntry[]>([]);
  const [loading, setLoading] = createSignal(true);
  const [loadError, setLoadError] = createSignal('');
  const titleId = createUniqueId();

  // A failed read must end the loading state, or the modal says Loading… for good.
  function loadLogs(): void {
    setLoading(true);
    setLoadError('');
    invoke<MCPLogEntry[]>(IPC.GetMCPLogs)
      .then(setLogs)
      .catch((err: unknown) => setLoadError(errMessage(err)))
      .finally(() => setLoading(false));
  }

  onMount(loadLogs);

  return (
    <Dialog
      open={true}
      onClose={props.onClose}
      width="680px"
      labelledBy={titleId}
      panelStyle={{
        background: theme.bgElevated,
        'border-radius': 'var(--radius-md)',
        padding: '16px',
        'max-height': '60vh',
        gap: '8px',
      }}
    >
      <div style={{ display: 'flex', 'justify-content': 'space-between', 'align-items': 'center' }}>
        <span id={titleId} style={{ 'font-size': sf(12), 'font-weight': '600', color: theme.fg }}>
          MCP logs
        </span>
        <button
          class="icon-btn"
          style={{
            background: 'none',
            border: 'none',
            cursor: 'pointer',
            color: theme.fgSubtle,
            'font-size': sf(14),
          }}
          onClick={() => props.onClose()}
        >
          <CloseIcon size={14} />
        </button>
      </div>
      <div
        style={{
          'overflow-y': 'auto',
          'font-family': "'JetBrains Mono', monospace",
          'font-size': sf(11),
          background: theme.bgInput,
          'border-radius': 'var(--radius-xs)',
          padding: '8px',
          flex: '1',
          'min-height': '0',
        }}
      >
        <Show when={!loading()} fallback={<span style={{ color: theme.fgSubtle }}>Loading…</span>}>
          <Show when={loadError()}>
            <div role="alert" style={{ color: theme.error, 'margin-bottom': '6px' }}>
              Could not load MCP logs: {loadError()}
            </div>
          </Show>
          <Show
            when={logs().length > 0 || loadError()}
            fallback={<span style={{ color: theme.fgSubtle }}>No MCP log entries yet.</span>}
          >
            <For each={logs()}>
              {(entry) => (
                <div
                  style={{
                    color: entry.level === 'error' ? theme.error : theme.fgMuted,
                    'margin-bottom': '2px',
                  }}
                >
                  <span style={{ color: theme.fgSubtle }}>
                    {new Date(entry.ts).toLocaleTimeString()}{' '}
                  </span>
                  <span style={{ color: entry.level === 'error' ? theme.error : theme.fg }}>
                    [{entry.level}]{' '}
                  </span>
                  {entry.msg}
                </div>
              )}
            </For>
          </Show>
        </Show>
      </div>
      <div style={{ 'font-size': sf(11), color: theme.fgSubtle }}>
        Showing last 200 entries. Refresh to reload.
        <button
          class="btn-with-icon"
          style={{
            'margin-left': '8px',
            background: 'none',
            border: `1px solid ${theme.border}`,
            cursor: 'pointer',
            color: theme.fgMuted,
            'font-size': sf(11),
            'border-radius': 'var(--radius-xs)',
            padding: '1px 6px',
          }}
          onClick={loadLogs}
        >
          <SyncIcon size={12} />
          Refresh
        </button>
      </div>
    </Dialog>
  );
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
        <MCPLogModal onClose={() => setShowLogs(false)} />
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
                {props.label ?? 'Subtasks'} ({subTasks().length})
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

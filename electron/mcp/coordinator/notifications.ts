// Batched "sub-task update" notifications a coordinator receives about its
// children: queued per coordinator, staged to the renderer as one batch, and
// re-staged until the coordinator acknowledges or drops them.

import { randomUUID } from 'crypto';
import { warn as logWarn } from '../../log.js';
import { IPC } from '../../ipc/channels.js';
import type { CoordinatedTask, CoordinatorState, PendingNotification } from '../types.js';

/** What the notification queue reads from, and reports to, the coordinator that owns it. */
export interface NotificationHost {
  readonly coordinators: ReadonlyMap<string, CoordinatorState>;
  readonly tasks: ReadonlyMap<string, CoordinatedTask>;
  /** Open wait_for_signal_done calls; while any is open the waiter gets results instead. */
  activeSignalWaitCount(coordinatorTaskId: string): number;
  /** Consumes the prompt-echo idle window; true when this idle is only the prompt's echo. */
  suppressPromptEchoIdleIfNeeded(task: CoordinatedTask): boolean;
  notifyRenderer(channel: string, data: unknown): void;
}

const COORDINATOR_RESTAMP_DELAY_MS = 5 * 60_000;
const MAX_BATCHES = 64;

export class CoordinatorNotifications {
  private notificationDelayMs = 30_000;

  constructor(private readonly host: NotificationHost) {}

  setNotificationDelayMs(ms: number): void {
    this.notificationDelayMs = Math.max(5_000, Math.min(300_000, ms));
  }

  maybeQueueReviewNotification(
    task: CoordinatedTask,
    state: 'idle' | 'exited',
    exitCode: number | null,
    delayOverrideMs?: number,
  ): void {
    // Always notify for exits — a task killed before prompt delivery still needs to be
    // reported so the coordinator doesn't think it's still running.
    if (!task.assignedPromptDelivered && state !== 'exited') return;
    if (state === 'idle' && task.suppressIdleUntil !== undefined) {
      if (this.host.suppressPromptEchoIdleIfNeeded(task)) return;
    }

    const coordinator = this.host.coordinators.get(task.coordinatorTaskId);
    if (!coordinator) {
      if (task.reviewNotificationQueued) return;
      task.reviewNotificationQueued = true;
      this.host.notifyRenderer(IPC.MCP_CoordinatorOrphanedNotification, {
        subTaskId: task.id,
        notificationId: randomUUID(),
        state,
        text: `"${task.name}" ${state === 'exited' ? `terminated (exit ${exitCode})` : 'ready for review'} — branch: ${task.branchName}`,
      });
      return;
    }

    if (task.reviewNotificationQueued && state === 'exited') {
      const pending = coordinator.pendingNotifications;
      const index = pending.findIndex((n) => n.taskId === task.id);
      if (pending[index]?.state === 'idle') {
        // A new object: a batch already being sent told only the idle state, so
        // acknowledging it must leave the exit pending.
        pending[index] = { ...pending[index], state: 'exited', exitCode };
        this.stageBatch(coordinator);
      }
      return;
    }

    if (task.reviewNotificationQueued) return;
    task.reviewNotificationQueued = true;

    const notification: PendingNotification = {
      id: randomUUID(),
      taskId: task.id,
      taskName: task.name,
      branchName: task.branchName,
      state,
      exitCode,
      completedAt: new Date(),
    };
    coordinator.pendingNotifications.push(notification);
    this.stageBatch(coordinator, delayOverrideMs);
  }

  stageBatch(coordinator: CoordinatorState, delayOverrideMs?: number): void {
    const pending = coordinator.pendingNotifications;
    if (pending.length === 0) return;
    if (
      coordinator.automaticNotifications !== false &&
      this.hasActiveSignalWaiter(coordinator.taskId)
    ) {
      logWarn('coordinator.notification', 'stageBatch skipped', {
        coordinatorTaskId: coordinator.taskId,
        reason: 'active_signal_wait',
        activeWaitCount: this.host.activeSignalWaitCount(coordinator.taskId),
        pendingTaskIds: this.pendingNotificationTaskIds(coordinator),
      });
      if (coordinator.restageTimer) {
        clearTimeout(coordinator.restageTimer);
        coordinator.restageTimer = null;
      }
      return;
    }

    const batchId = this.unchangedBatchId(coordinator) ?? randomUUID();
    const notificationIds = pending.map((n) => n.id);
    coordinator.stagedBatches.set(batchId, [...pending]);
    if (coordinator.stagedBatches.size > MAX_BATCHES) {
      const [oldest] = coordinator.stagedBatches.keys();
      coordinator.stagedBatches.delete(oldest);
    }

    const anyNonZero = pending.some((n) => n.exitCode !== null && n.exitCode !== 0);
    const defaultDelay = anyNonZero
      ? Math.max(10_000, this.notificationDelayMs / 4)
      : this.notificationDelayMs;
    const delay = delayOverrideMs ?? defaultDelay;
    const autoFireAt = Date.now() + delay;

    const text = formatNotificationText(pending, coordinator.automaticNotifications !== false);

    logWarn('coordinator.notification', 'stageBatch emitted', {
      coordinatorTaskId: coordinator.taskId,
      batchId,
      notificationIds,
      pendingTaskIds: this.pendingNotificationTaskIds(coordinator),
      delayMs: delay,
      autoFireAt,
    });

    this.host.notifyRenderer(IPC.MCP_CoordinatorNotificationStaged, {
      coordinatorTaskId: coordinator.taskId,
      batchId,
      notificationIds,
      text,
      autoFireAt,
      automaticNotifications: coordinator.automaticNotifications !== false,
    });

    if (coordinator.automaticNotifications === false) return;
    if (coordinator.restageTimer) clearTimeout(coordinator.restageTimer);
    coordinator.restageTimer = setTimeout(() => {
      coordinator.restageTimer = null;
      if (coordinator.pendingNotifications.length > 0) {
        this.stageBatch(coordinator);
      }
    }, COORDINATOR_RESTAMP_DELAY_MS);
  }

  /**
   * The newest batch, if it told exactly what is pending. Staging that again under a
   * new id every few minutes would push out an older batch still unsent in a terminal.
   */
  private unchangedBatchId(coordinator: CoordinatorState): string | undefined {
    const [batchId, told] = [...coordinator.stagedBatches].pop() ?? [];
    const pending = coordinator.pendingNotifications;
    const unchanged = told?.length === pending.length && told.every((n, i) => n === pending[i]);
    return unchanged ? batchId : undefined;
  }

  queueLandedNotification(task: CoordinatedTask): void {
    const coordinator = this.host.coordinators.get(task.coordinatorTaskId);
    if (!coordinator) return;
    if (coordinator.pendingNotifications.some((n) => n.taskId === task.id)) return;

    const notification: PendingNotification = {
      id: randomUUID(),
      taskId: task.id,
      taskName: task.name,
      branchName: task.branchName,
      state: 'landed',
      exitCode: 0,
      completedAt: new Date(),
    };
    coordinator.pendingNotifications.push(notification);
    task.reviewNotificationQueued = true;
    this.stageBatch(coordinator);
  }

  suppressPendingNotificationForTask(task: CoordinatedTask, explicitAction = false): void {
    const coordinator = this.host.coordinators.get(task.coordinatorTaskId);
    if (!coordinator || (!explicitAction && coordinator.automaticNotifications === false)) return;

    const remaining = coordinator.pendingNotifications.filter((n) => n.taskId !== task.id);
    if (remaining.length === coordinator.pendingNotifications.length) return;

    coordinator.pendingNotifications = remaining;
    task.reviewNotificationQueued = false;
    this.replaceStagedBatch(coordinator, { reason: 'all_suppressed', taskId: task.id });
  }

  /** Some of what the renderer has staged is settled: stage only the rest, or clear it. */
  private replaceStagedBatch(
    coordinator: CoordinatorState,
    logContext: { reason: string; taskId?: string },
  ): void {
    if (coordinator.pendingNotifications.length > 0) {
      this.stageBatch(coordinator);
      return;
    }
    this.forgetSettledBatches(coordinator);
    logWarn('coordinator.notification', 'staged notification cleared', {
      coordinatorTaskId: coordinator.taskId,
      ...logContext,
    });
    this.host.notifyRenderer(IPC.MCP_CoordinatorNotificationCleared, {
      coordinatorTaskId: coordinator.taskId,
    });
  }

  private forgetSettledBatches(coordinator: CoordinatorState): void {
    if (coordinator.pendingNotifications.length > 0) return;
    this.markSettled(coordinator, [...coordinator.stagedBatches.keys()]);
    coordinator.stagedBatches.clear();
    if (coordinator.restageTimer) clearTimeout(coordinator.restageTimer);
    coordinator.restageTimer = null;
  }

  rescheduleRestageTimer(coordinatorTaskId: string): void {
    const coordinator = this.host.coordinators.get(coordinatorTaskId);
    if (
      !coordinator ||
      coordinator.automaticNotifications === false ||
      coordinator.pendingNotifications.length === 0
    )
      return;
    if (this.hasActiveSignalWaiter(coordinatorTaskId)) {
      logWarn('coordinator.notification', 'restage skipped', {
        coordinatorTaskId,
        reason: 'active_signal_wait',
        activeWaitCount: this.host.activeSignalWaitCount(coordinatorTaskId),
        pendingTaskIds: this.pendingNotificationTaskIds(coordinator),
      });
      return;
    }
    if (coordinator.restageTimer) clearTimeout(coordinator.restageTimer);
    coordinator.restageTimer = setTimeout(() => {
      coordinator.restageTimer = null;
      if (coordinator.pendingNotifications.length > 0) {
        this.stageBatch(coordinator);
      }
    }, COORDINATOR_RESTAMP_DELAY_MS);
  }

  dropNotification(coordinatorTaskId: string, batchId: string): void {
    const coordinator = this.host.coordinators.get(coordinatorTaskId);
    const dropped = coordinator?.stagedBatches.get(batchId) ?? [];
    const affectedTaskIds = dropped
      .filter((n) => coordinator?.pendingNotifications.includes(n))
      .map((n) => n.taskId);
    this.ackNotification(coordinatorTaskId, batchId);
    for (const taskId of affectedTaskIds) {
      this.host.notifyRenderer(IPC.MCP_TaskStateSync, { taskId, needsReview: true });
    }
  }

  ackNotification(coordinatorTaskId: string, batchId: string): void {
    const coordinator = this.host.coordinators.get(coordinatorTaskId);
    if (!coordinator) return;

    if (coordinator.ackedBatchIds.includes(batchId)) return;

    const told = coordinator.stagedBatches.get(batchId);
    const newestBatchId = [...coordinator.stagedBatches.keys()].pop();
    if (told) {
      coordinator.pendingNotifications = coordinator.pendingNotifications.filter((n) => {
        if (told.includes(n)) {
          const task = this.host.tasks.get(n.taskId);
          if (task) task.reviewNotificationQueued = false;
          return false;
        }
        return true;
      });
      coordinator.stagedBatches.delete(batchId);
    }

    this.markSettled(coordinator, [batchId]);

    // A newer batch was staged while this one was being sent, and repeats it.
    if (told && batchId !== newestBatchId)
      this.replaceStagedBatch(coordinator, { reason: 'already_told' });
    else this.forgetSettledBatches(coordinator);
  }

  private markSettled(coordinator: CoordinatorState, batchIds: string[]): void {
    coordinator.ackedBatchIds = [...coordinator.ackedBatchIds, ...batchIds].slice(-MAX_BATCHES);
  }

  /**
   * The coordinator's agent was sent this prompt: name the batches it told in full, for the
   * renderer, which knows whether one of them waits unsent in this agent's terminal. Batches
   * settled in another way are named too, as nothing about them is left to tell.
   */
  reportPrompt(coordinatorTaskId: string, agentId: string, prompt: string): void {
    const coordinator = this.host.coordinators.get(coordinatorTaskId);
    if (!coordinator) return;
    const sent = new Set(prompt.split('\n').map(visibleText));
    const told = [...coordinator.stagedBatches].filter(([, batch]) =>
      batch.every((n) =>
        formatNotification(n)
          .split('\n')
          .every((line) => sent.has(visibleText(line))),
      ),
    );
    this.host.notifyRenderer(IPC.MCP_CoordinatorPromptReported, {
      coordinatorTaskId,
      agentId,
      batchIds: [...coordinator.ackedBatchIds, ...told.map(([batchId]) => batchId)],
    });
  }

  /** A coordinator started waiting for signals: its staged batch goes to the waiter instead. */
  clearStagedNotificationForCoordinator(coordinator: CoordinatorState): void {
    if (coordinator.restageTimer) {
      clearTimeout(coordinator.restageTimer);
      coordinator.restageTimer = null;
    }
    // The batches stay known: one may be on its way to the coordinator right now.
    if (coordinator.stagedBatches.size === 0) return;
    logWarn('coordinator.notification', 'staged notification cleared', {
      coordinatorTaskId: coordinator.taskId,
      reason: 'signal_wait_started',
      pendingTaskIds: this.pendingNotificationTaskIds(coordinator),
    });
    this.host.notifyRenderer(IPC.MCP_CoordinatorNotificationCleared, {
      coordinatorTaskId: coordinator.taskId,
    });
  }

  /** Stop re-staging for a coordinator that is going away, and clear what the renderer shows. */
  clearForDeregister(coordinator: CoordinatorState): void {
    if (coordinator.restageTimer) clearTimeout(coordinator.restageTimer);
    if (coordinator.pendingNotifications.length > 0 || coordinator.stagedBatches.size > 0) {
      logWarn('coordinator.notification', 'staged notification cleared', {
        coordinatorTaskId: coordinator.taskId,
        reason: 'deregister',
        pendingTaskIds: this.pendingNotificationTaskIds(coordinator),
      });
      this.host.notifyRenderer(IPC.MCP_CoordinatorNotificationCleared, {
        coordinatorTaskId: coordinator.taskId,
      });
    }
  }

  private hasActiveSignalWaiter(coordinatorTaskId: string): boolean {
    return this.host.activeSignalWaitCount(coordinatorTaskId) > 0;
  }

  private pendingNotificationTaskIds(coordinator: CoordinatorState): string[] {
    return coordinator.pendingNotifications.map((n) => n.taskId);
  }
}

/** Spaces, line ends and control characters can change between a paste and the agent's report. */
function visibleText(line: string): string {
  return line.replace(/[\s\p{C}]/gu, '');
}

function formatNotification(n: PendingNotification): string {
  const status =
    n.state === 'landed'
      ? 'self-landed successfully'
      : n.state === 'exited'
        ? `terminated (exit ${n.exitCode})`
        : 'ready for review';
  const line = `- "${n.taskName}" ${status} — branch: ${n.branchName}`;
  const warn =
    n.state !== 'landed' && n.exitCode !== null && n.exitCode !== 0
      ? '\n  ⚠️  Non-zero exit — may need attention. Consider spawning a follow-up agent.'
      : '';
  return line + warn;
}

function formatNotificationText(pending: PendingNotification[], automatic = true): string {
  const header = automatic
    ? `[Sub-task update — ${pending.length} task(s) completed]`
    : `[Child task updates — ${pending.length}]`;
  const lines = pending.map(formatNotification);
  const allLanded = pending.every((n) => n.state === 'landed');
  const footer = allLanded
    ? 'Sub-tasks have merged their branches and cleaned up. If there are items remaining on the backlog, spawn the next batch.'
    : 'Inspect each child result, verification, and integrationPolicy through get_task_status. Review-policy tasks require explicit user review and approval in the app. Use only the permitted Parallel Code integration tools; never merge directly or delete child worktrees. Completion updates do not grant merge permission.';
  return [header, '', ...lines, '', footer].join('\n');
}
